// Pure helpers of the Guard's Docker effects (effects-docker.ts): output tails, health parsing, image tags, the front
// config rendering and its atomic write, env-file reading.

import { lstat, mkdir, open, readFile, readlink, realpath, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { RunResult } from './host.ts';

export type Health = { ok?: unknown; commit?: unknown; leader?: unknown };

const CONTAINER_RE = /^[a-z0-9][a-z0-9_.-]*$/;

/** the last few non-empty lines of a failed command (docker build/BuildKit puts the reason at the end) */
export function errTail(r: RunResult, n = 5): string {
  const lines = `${r.stderr}\n${r.stdout}`.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.slice(-n).join(' | ') || `exit ${r.code}`;
}

export function parseHealth(text: string): Health | null {
  try {
    const v = JSON.parse(text) as unknown;
    return typeof v === 'object' && v !== null ? (v as Health) : null;
  } catch {
    return null;
  }
}

/** `<sha12>-<YYYYMMDDTHHMMSSZ>` */
export function imageTag(sha: string, nowMs: number): string {
  return `${sha.slice(0, 12)}-${new Date(nowMs).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`;
}

export async function readSummary(file: string): Promise<{ passed?: unknown; ok?: unknown } | null> {
  try {
    const v = JSON.parse(await readFile(file, 'utf8')) as unknown;
    return typeof v === 'object' && v !== null ? (v as { passed?: unknown; ok?: unknown }) : null;
  } catch {
    return null;
  }
}

export function renderFrontConf(template: string, container: string): string {
  if (!CONTAINER_RE.test(container)) throw new Error(`not a container name: ${JSON.stringify(container)}`);
  return template.replaceAll('{{SLOT}}', container);
}

/** tmp file in the same directory (named so nginx's conf.d/*.conf never matches it), fsync, rename, fsync the directory */
export async function writeAtomic(file: string, text: string, mode = 0o644): Promise<void> {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(file)}.${process.pid}.${Date.now()}.tmp`);
  const fh = await open(tmp, 'wx', mode);
  try {
    await fh.writeFile(text);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
  const d = await open(dir, 'r');
  try { await d.sync(); } finally { await d.close(); }
}

/** KEY=VALUE lines as `docker --env-file` reads them (no quotes, # comments); the last duplicate wins */
export function envFileValue(text: string, key: string): string | undefined {
  let v: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0 && line.slice(0, i).trim() === key) v = line.slice(i + 1);
  }
  return v;
}

/**
 * C5: every value of an env file (KEY=VALUE lines, # comments, optional `export` and surrounding quotes), plus the user:password
 * and the password (decoded too) of every value that is a URL with one: the secrets a failure tail is redacted with
 */
export function envSecretValues(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(raw.replace(/\r$/, ''));
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    if (v === '') continue;
    out.add(v);
    // by hand: WHATWG URL refuses the socket form postgresql://user:pw@/db (credentials, no host). The userinfo is what comes
    // before the first '@' and, for a password with an unencoded '@', before the last '@' of the authority as well
    const u = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)@/i.exec(v);
    const auth = u ? u[1] : '';
    for (const info of new Set([auth.split('@')[0], auth])) {
      const i = info.indexOf(':');
      if (i < 0 || i === info.length - 1) continue;
      const pw = info.slice(i + 1);
      out.add(pw);
      out.add(info);
      try { out.add(decodeURIComponent(pw)); } catch { /* not percent-encoded */ }
    }
  }
  return [...out];
}

/**
 * D1: at most `maxBytes` from the end of the regular file `<root>/<parts…>`, read as root from a directory the code under test
 * could write (the checks' /out). Refused (null) unless every directory below `root` is a real directory (no symlink), the
 * file is a regular file with one link (no symlink: O_NOFOLLOW; no FIFO or device: O_NONBLOCK, then fstat), it is the same
 * inode lstat saw, and the kernel's path of the open descriptor is exactly the expected one (a component swapped in between is
 * caught). Never throws: a refused or unreadable log is no tail, never an error of the run. `cut`: the read did not start
 * at the file's first byte.
 */
export async function readLogTail(root: string, parts: string[], maxBytes: number,
  o: { /** tests only: runs after the leaf's lstat, before the open (to stage a swap) */ afterLstat?: () => void } = {}): Promise<{ text: string; cut: boolean } | null> {
  try {
    if (parts.length === 0 || !(maxBytes > 0) || parts.some((p) => p === '' || p === '.' || p === '..' || p.includes('/') || p.includes('\0'))) return null;
    let dir = await realpath(root);
    for (const p of parts.slice(0, -1)) {
      dir = join(dir, p);
      const st = await lstat(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
    }
    const file = join(dir, parts[parts.length - 1]);
    const before = await lstat(file);
    if (before.isSymbolicLink() || !before.isFile()) return null;
    o.afterLstat?.();
    const fh = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY);
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.nlink !== 1 || st.ino !== before.ino || st.dev !== before.dev) return null;
      if ((await readlink(`/proc/self/fd/${fh.fd}`)) !== file) return null;
      const n = Math.min(st.size, maxBytes);
      const start = st.size - n;
      const buf = Buffer.alloc(n);
      let got = 0;
      while (got < n) {
        const { bytesRead } = await fh.read(buf, got, n - got, start + got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      return { text: buf.subarray(0, got).toString('utf8'), cut: start > 0 };
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

/** R31: the shells of accounts nobody can log in to */
export const NOLOGIN_SHELLS = ['/usr/sbin/nologin', '/sbin/nologin', '/bin/false', '/usr/bin/false'] as const;

/**
 * R31: why `uid` may not run a container, or null when it may: uid 0, or `getent passwd <uid>` names an account whose
 * shell is a login shell (a login user's processes could read the container's /proc/<pid>/environ and write through
 * /proc/<pid>/root). getent exit 2 (no such uid) is fine; any other failure fails closed.
 */
export function loginAccountProblem(uid: string, getent: RunResult): string | null {
  if (!/^\d{1,10}$/.test(uid)) return `not a uid: ${JSON.stringify(uid)}`;
  if (Number(uid) === 0) return 'uid 0 (root) is never used to run agent or Guard work';
  if (getent.code === 2 || (getent.code === 0 && getent.stdout.trim() === '')) return null;
  if (getent.code !== 0) return `getent passwd ${uid} failed (exit ${getent.code}); refusing (fail closed)`;
  const f = getent.stdout.split('\n')[0].trim().split(':');
  const shell = f[6] ?? '';
  if ((NOLOGIN_SHELLS as readonly string[]).includes(shell)) return null;
  return `uid ${uid} resolves to the account ${f[0] ?? '?'} with the login shell ${shell || '(none given)'}`;
}

/**
 * R31: `<uid>:<gid>` a container runs as: `who` is a user name (looked up with `id -u/-g` at run time, never hard-coded)
 * or a numeric `<uid>:<gid>` (trials: a uid that resolves to no account). Throws when the uid is 0 or a login account.
 */
export async function resolveRunAs(run: (cmd: string, args: string[]) => Promise<RunResult>, who: string): Promise<string> {
  let ids: string;
  if (/^\d{1,10}:\d{1,10}$/.test(who)) ids = who;
  else {
    const v: string[] = [];
    for (const flag of ['-u', '-g']) {
      const r = await run('id', [flag, who]);
      const x = r.stdout.trim();
      if (r.code !== 0 || !/^\d{1,10}$/.test(x)) throw new Error(`cannot look up the ${who} user (id ${flag}): ${errTail(r)}`);
      v.push(x);
    }
    ids = v.join(':');
  }
  const [uid, gid] = ids.split(':');
  const why = Number(uid) === 0 ? loginAccountProblem(uid, { code: 2, stdout: '', stderr: '' })
    : Number(gid) === 0 ? 'gid 0 (root group)' : loginAccountProblem(uid, await run('getent', ['passwd', uid]));
  if (why) throw new Error(`refusing to run a container as ${who} (${ids}): ${why}`);
  return ids;
}
