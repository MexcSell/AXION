// The replay benchmark's task builder (evolution step 4, Task 5, spec §6.3 and §11 S4-R13/S4-R16). Run by Claude Code, once,
// on the bench base B (never by the runner, never by an agent):
//
//   AXION_GUARD_ROOT=<trial root> node evolve/bench/build-tasks.ts --repo <trial root>/repo.git --base <B> \
//     --requests evolve/bench/requests.json --out evolve/bench/tasks.json [--missions M-138,M-139,…] [--guard-cli <path>]
//
// P9: only with a trial Guard (`node <worktree>/evolve/guard/cli.ts test`, AXION_GUARD_ROOT = the trial root, whose repo.git
// is --repo); the live root /srv/axion-evolve is refused. P8: the request texts come from --requests ({"M-n": text}), which
// the controller reads from the live DB read-only (runner commits carry only a cut title).
//
// For each candidate mission (its commit is the one whose subject starts `evolve(M-n):` in B's history):
//   - its files are split by fileKind (C5): tests (web/scripts/*.mjs other than _*.mjs, server/test/**/*.test.ts), helpers
//     (web/scripts/_*.mjs, other server/test/** files: never reverted, never judged) and product files (everything else);
//   - the judge = its added or changed test files that exist at B, with their content at B (G1 fixed them, S4-R13);
//   - the revert = its product diff reversed and applied 3-way to B in a temporary index. When that conflicts, the mission and
//     every later candidate that shares a product file with it are reverted as one stack (newest first) and become one task
//     with the requests joined in order and the union of their tests as the judge (S4-R13).
// Then the Guard decides (`axion-guard test`, the results from its history `test` end event, P3): one run of B with every
// judge test (a judge test that fails on B is dropped, S4-R13), and one run per task of the reverted tree (pushed as
// incoming/bench-build-<task>). A task is kept only if its revert applies, at least one judge test fails on the reverted tree,
// and every kept judge test passes on B. Every skipped mission is written with why. The split: 70% train, 30% holdout, by a
// seeded shuffle (seed 0x5eed4) of the task ids in sorted order. The refs are deleted afterwards.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileKind, judgeArgs, TASK_ID_RE, testResultsOf } from '../runner/bench.ts';
import type { BenchTask, BenchTaskSet } from '../runner/bench.ts';

/** the candidate missions (spec §6.3) */
export const CANDIDATES = ['M-138', 'M-139', 'M-140', 'M-142', ...Array.from({ length: 10 }, (_, i) => `M-${147 + i}`), 'M-158', 'M-159', 'M-160'];
export const SPLIT_SEED = 0x5eed4;
export const TRAIN_SHARE = 0.7;
export const BUILD_REF_PREFIX = 'incoming/bench-build-';
const LIVE_ROOT = '/srv/axion-evolve';
/** no task text may carry a credential marker (tasks.json is committed; Global Constraints) */
const MARKERS = ['sk-ant-', 'CLAUDE_CODE_OAUTH', '-----BEGIN'];
const BUSY_WAIT_MS = 60_000;
const BUSY_MAX_MS = 30 * 60_000;

export type JudgeAnswer = { kind: 'ok'; results: Map<string, boolean> } | { kind: 'error'; text: string };
/** `axion-guard test <ref>` with these judge tests (repo paths) for the commit `sha` the ref points at */
export type JudgeRun = (ref: string, sha: string, judge: string[]) => Promise<JudgeAnswer>;

type GitResult = { code: number; stdout: string; stderr: string };
const GIT_ENV = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1',
  GIT_AUTHOR_NAME: 'axion bench builder', GIT_AUTHOR_EMAIL: 'evolve@axion.invalid', GIT_COMMITTER_NAME: 'axion bench builder', GIT_COMMITTER_EMAIL: 'evolve@axion.invalid',
};

function gitOf(repo: string) {
  const run = (args: string[], o: { input?: string; index?: string } = {}): GitResult => {
    const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', '-c', 'core.quotePath=false', '-c', 'gc.auto=0', '--git-dir', repo, ...args], {
      input: o.input ?? '', encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
      env: { ...GIT_ENV, ...(o.index ? { GIT_INDEX_FILE: o.index } : {}) },
    });
    if (r.error) throw r.error;
    return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  };
  const must = (args: string[], o: { input?: string; index?: string } = {}): string => {
    const r = run(args, o);
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${(r.stderr || r.stdout).trim().split('\n')[0] ?? `exit ${r.code}`}`);
    return r.stdout;
  };
  return { run, must };
}
type Git = ReturnType<typeof gitOf>;

const firstLine = (s: string) => s.trim().split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
const missionNo = (m: string) => Number(m.slice(2));

/** mission id → its commits on `base` (subject `evolve(M-n): …`, anchored: a `Revert "evolve(M-n) …"` is not one), oldest first */
export function missionCommits(git: Git, base: string): Map<string, { sha: string; parents: string[] }[]> {
  const out = new Map<string, { sha: string; parents: string[] }[]>();
  for (const l of git.must(['log', '--reverse', '--format=%H%x1f%P%x1f%s', base, '--']).split('\n')) {
    const [sha, parents, subject] = l.split('\x1f');
    if (!sha || subject === undefined) continue;
    const m = /^evolve\((M-\d+)\):/.exec(subject);
    if (!m) continue;
    out.set(m[1], [...(out.get(m[1]) ?? []), { sha, parents: parents.split(' ').filter(Boolean) }]);
  }
  return out;
}

/** the files a commit changed against its parent (no rename detection: a rename is a delete and an add) */
function changedFiles(git: Git, sha: string, parent: string): { status: string; path: string }[] {
  const parts = git.must(['diff', '--name-status', '-z', '--no-renames', parent, sha, '--']).split('\0');
  const out: { status: string; path: string }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) out.push({ status: parts[i], path: parts[i + 1] });
  return out;
}

const existsAt = (git: Git, rev: string, path: string) => git.run(['cat-file', '-e', `${rev}:${path}`]).code === 0;

/** a seeded PRNG (mulberry32): the split is the same on every build of the same task ids */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 70/30 by a seeded Fisher–Yates shuffle of the ids in sorted order (6 tasks → 4 train, 2 holdout) */
export function splitOf(ids: string[], seed = SPLIT_SEED): Map<string, 'train' | 'holdout'> {
  const order = [...new Set(ids)].sort();
  const rnd = prng(seed);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const train = Math.round(order.length * TRAIN_SHARE);
  return new Map(order.map((id, i) => [id, i < train ? 'train' : 'holdout']));
}

type Prepared = { mission: string; commits: { sha: string; parent: string; product: string[] }[]; product: string[]; tests: string[]; request: string };
type Pending = { id: string; missions: string[]; request: string; tree: string; revertPatch: string; judge: string[] };

/** the product revert of `commits` (applied newest first) on `base`, in a temporary index: the reverted tree and its patch */
function revertOn(git: Git, base: string, commits: Prepared['commits']): { ok: true; tree: string; patch: string } | { ok: false; why: string } {
  const dir = mkdtempSync(join(tmpdir(), 'axion-bench-build-'));
  try {
    const index = join(dir, 'index');
    git.must(['read-tree', base], { index });
    for (const c of [...commits].reverse()) {
      const patch = git.must(['diff', '--binary', '--no-renames', c.sha, c.parent, '--', ...c.product]);
      if (patch.trim() === '') continue;
      const r = git.run(['apply', '--cached', '--3way', '--binary', '-'], { index, input: patch });
      if (r.code !== 0) {
        const conflicts = [...`${r.stderr}\n${r.stdout}`.matchAll(/^U (.+)$/gm)].map((m) => m[1]);
        return { ok: false, why: conflicts.length ? `conflicts in ${conflicts.join(', ')}` : firstLine(r.stderr || r.stdout) || `git apply exit ${r.code}` };
      }
    }
    const tree = git.must(['write-tree'], { index }).trim();
    const patch = git.must(['diff', '--binary', '--no-renames', base, tree, '--']);
    if (patch.trim() === '') return { ok: false, why: 'the revert changes nothing on the bench base (the change is gone already)' };
    // the stored patch must re-apply to the base exactly (the bench applies it without --3way)
    const check = join(dir, 'check');
    git.must(['read-tree', base], { index: check });
    const a = git.run(['apply', '--cached', '--binary', '-'], { index: check, input: patch });
    if (a.code !== 0 || git.must(['write-tree'], { index: check }).trim() !== tree) return { ok: false, why: 'the revert patch does not re-apply to the bench base' };
    return { ok: true, tree, patch };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export type BuildOptions = {
  repo: string;
  base: string;
  requests: Record<string, string>;
  judge: JudgeRun;
  missions?: string[];
  log?: (m: string) => void;
  now?: () => number;
};

export async function buildTasks(o: BuildOptions): Promise<BenchTaskSet> {
  const git = gitOf(o.repo);
  const log = o.log ?? ((m: string) => { process.stderr.write(`build-tasks: ${m}\n`); });
  const base = git.must(['rev-parse', '--verify', '--end-of-options', `${o.base}^{commit}`]).trim();
  if (!/^[0-9a-f]{40}$/.test(base) || base !== o.base) throw new Error(`--base must be the full 40-hex id of a commit in ${o.repo} (got ${JSON.stringify(o.base)})`);
  const skipped: { mission: string; why: string }[] = [];
  const skip = (missions: string[], why: string) => { for (const m of missions) { skipped.push({ mission: m, why }); log(`${m}: skipped: ${why}`); } };
  const byMission = missionCommits(git, base);
  const candidates = [...new Set(o.missions ?? CANDIDATES)].sort((a, b) => missionNo(a) - missionNo(b));

  // ---- each mission on its own: commits, request, files (git only) ----
  const prepared: Prepared[] = [];
  for (const m of candidates) {
    if (!/^M-\d{1,9}$/.test(m)) { skip([m], 'not a mission id'); continue; }
    const cs = byMission.get(m) ?? [];
    if (cs.length === 0) { skip([m], `no commit "evolve(${m}): …" in the history of the bench base`); continue; }
    if (cs.some((c) => c.parents.length !== 1)) { skip([m], 'a merge commit (or a root commit) is not reverted'); continue; }
    const request = o.requests[m];
    if (typeof request !== 'string' || request.trim() === '') { skip([m], 'no request text in --requests'); continue; }
    const commits = cs.map((c) => {
      const files = changedFiles(git, c.sha, c.parents[0]);
      return { sha: c.sha, parent: c.parents[0], files, product: files.filter((f) => fileKind(f.path) === 'product').map((f) => f.path) };
    });
    const product = [...new Set(commits.flatMap((c) => c.product))];
    const tests = [...new Set(commits.flatMap((c) => c.files.filter((f) => fileKind(f.path) === 'test' && f.status !== 'D').map((f) => f.path)))]
      .filter((p) => existsAt(git, base, p));
    if (product.length === 0) { skip([m], 'no product files (a test-only change)'); continue; }
    if (tests.length === 0) { skip([m], 'no test file of its own exists at the bench base'); continue; }
    try { judgeArgs(tests); } catch (e) { skip([m], e instanceof Error ? e.message : String(e)); continue; }
    prepared.push({ mission: m, commits: commits.map(({ sha, parent, product: p }) => ({ sha, parent, product: p })), product, tests, request });
  }

  // ---- the reverts: alone first; on a conflict, as a stack with the later missions on the same files (S4-R13) ----
  const pending: Pending[] = [];
  const consumed = new Set<string>();
  for (const [i, p] of prepared.entries()) {
    if (consumed.has(p.mission)) continue;
    const alone = revertOn(git, base, p.commits);
    const stack = [p];
    let r = alone;
    if (!alone.ok) {
      const files = new Set(p.product);
      for (const q of prepared.slice(i + 1)) {
        if (consumed.has(q.mission) || !q.product.some((f) => files.has(f))) continue;
        stack.push(q);
        for (const f of q.product) files.add(f);
      }
      if (stack.length === 1) { skip([p.mission], `the revert does not apply to the bench base (${alone.why})`); continue; }
      const commits = stack.flatMap((s) => s.commits);
      r = revertOn(git, base, commits);
      if (!r.ok) {
        skip([p.mission], `the revert does not apply to the bench base (alone: ${alone.why}; as a stack with ${stack.slice(1).map((s) => s.mission).join(', ')}: ${r.why})`);
        continue;
      }
    }
    if (!r.ok) continue; // (narrowing only: a failed revert was skipped above)
    const id = `t${stack.map((s) => missionNo(s.mission)).join('-')}`;
    if (!TASK_ID_RE.test(id)) { skip(stack.map((s) => s.mission), `the task id ${id} is too long (a stack of ${stack.length})`); continue; }
    const request = stack.length === 1 ? p.request : stack.map((s) => s.request.trim()).join('\n\n---\n\n');
    const judge = [...new Set(stack.flatMap((s) => s.tests))];
    for (const s of stack) consumed.add(s.mission);
    pending.push({ id, missions: stack.map((s) => s.mission), request, tree: r.tree, revertPatch: r.patch, judge });
    log(`${id}: the revert applies (${stack.length > 1 ? `a stack of ${stack.map((s) => s.mission).join(', ')}` : p.mission}); judge ${judge.join(', ')}`);
  }

  // ---- the judge on the bench base (one Guard run for every judge test) and on each reverted tree ----
  const tasks: Omit<BenchTask, 'split'>[] = [];
  if (pending.length > 0) {
    const allJudge = [...new Set(pending.flatMap((p) => p.judge))].sort();
    const baseRef = `${BUILD_REF_PREFIX}base`;
    git.must(['update-ref', `refs/heads/${baseRef}`, base]);
    try {
      log(`the Guard tests the bench base ${base.slice(0, 12)} with ${allJudge.length} judge tests`);
      const b = await o.judge(baseRef, base, allJudge);
      if (b.kind !== 'ok') throw new Error(`the Guard test of the bench base failed: ${b.text}`);
      for (const p of pending) {
        const kept = p.judge.filter((f) => b.results.get(f) === true);
        const dropped = p.judge.filter((f) => b.results.get(f) !== true);
        if (dropped.length) log(`${p.id}: dropped (fails on the bench base or gave no result): ${dropped.join(', ')}`);
        if (kept.length === 0) { skip(p.missions, `every judge test fails on the bench base or gave no result (${dropped.join(', ')})`); continue; }
        const text = [p.request, p.revertPatch, ...kept.map((f) => git.must(['cat-file', 'blob', `${base}:${f}`]))];
        if (text.some((x) => MARKERS.some((mk) => x.includes(mk)))) { skip(p.missions, 'a credential marker in the request, the revert or a judge file'); continue; }
        const sha = git.must(['commit-tree', p.tree, '-p', base, '-F', '-'], { input: `bench build: ${p.id} reverted (${p.missions.join(', ')})\n` }).trim();
        const ref = `${BUILD_REF_PREFIX}${p.id}`;
        git.must(['update-ref', `refs/heads/${ref}`, sha]);
        let r: JudgeAnswer;
        try {
          log(`${p.id}: the Guard tests the reverted tree ${sha.slice(0, 12)}`);
          r = await o.judge(ref, sha, kept);
        } finally {
          git.run(['update-ref', '-d', `refs/heads/${ref}`]);
        }
        if (r.kind !== 'ok') { skip(p.missions, `the Guard test of the reverted tree failed: ${r.text.slice(0, 300)}`); continue; }
        const missing = kept.filter((f) => !r.results.has(f));
        if (missing.length) { skip(p.missions, `the Guard gave no result on the reverted tree for ${missing.join(', ')}`); continue; }
        const failing = kept.filter((f) => r.results.get(f) === false);
        if (failing.length === 0) { skip(p.missions, `the judge tests pass on the reverted tree, so they do not measure the change (${kept.join(', ')})`); continue; }
        const judgeFiles = Object.fromEntries(kept.map((f) => [f, git.must(['cat-file', 'blob', `${base}:${f}`])]));
        tasks.push({ id: p.id, missions: p.missions, request: p.request, revertPatch: p.revertPatch, judgeTests: kept, judgeFiles });
        log(`${p.id}: kept (fails on the reverted tree: ${failing.join(', ')})`);
      }
    } finally {
      git.run(['update-ref', '-d', `refs/heads/${baseRef}`]);
    }
  }
  const split = splitOf(tasks.map((t) => t.id));
  const out: BenchTaskSet = {
    benchBase: base,
    built: new Date(o.now?.() ?? Date.now()).toISOString(),
    tasks: tasks.sort((a, b) => a.id.localeCompare(b.id)).map((t) => ({ ...t, split: split.get(t.id)! })),
    skipped: skipped.sort((a, b) => missionNo(a.mission) - missionNo(b.mission)),
  };
  return out;
}

/**
 * The trial Guard (P9): `node <guardCli> test <ref> --scripts … --server-tests …` with AXION_GUARD_ROOT = root; busy (exit 4)
 * is waited for (60 s, at most 30 min); the results come from <root>/history.jsonl (the `test` end event of `sha` written
 * after the call started, P3), never from its stdout.
 */
export function guardJudge(o: { guardCli: string; root: string; sleep?: (ms: number) => Promise<void>; log?: (m: string) => void }): JudgeRun {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return async (ref, sha, judge) => {
    const { scripts, serverTests } = judgeArgs(judge);
    const args = [o.guardCli, 'test', ref, ...(scripts.length ? ['--scripts', scripts.join(',')] : []), ...(serverTests.length ? ['--server-tests', serverTests.join(',')] : [])];
    const t0 = Date.now();
    for (;;) {
      const since = new Date().toISOString();
      const r = await new Promise<{ code: number; err: string }>((done) => {
        const child = spawn(process.execPath, args, { env: { ...process.env, AXION_GUARD_ROOT: o.root }, stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        child.stderr.on('data', (b: Buffer) => { err = (err + b.toString('utf8')).slice(-8000); });
        child.on('error', (e) => done({ code: 1, err: e.message }));
        child.on('close', (code) => done({ code: code ?? 1, err }));
      });
      if (r.code === 4) {
        if (Date.now() - t0 + BUSY_WAIT_MS > BUSY_MAX_MS) return { kind: 'error', text: 'the Guard stayed busy for 30 min' };
        o.log?.('the Guard is busy; trying again in 60 s');
        await sleep(BUSY_WAIT_MS);
        continue;
      }
      if (r.code !== 0) return { kind: 'error', text: `axion-guard test exited ${r.code}: ${r.err.trim().split('\n').slice(-5).join(' | ').slice(0, 600)}` };
      let lines: unknown[] = [];
      try {
        lines = readFileSync(join(o.root, 'history.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l) as unknown; } catch { return null; } });
      } catch (e) {
        return { kind: 'error', text: `the Guard's history cannot be read: ${e instanceof Error ? e.message : String(e)}` };
      }
      const results = testResultsOf(lines, sha, since);
      if (!results) return { kind: 'error', text: `axion-guard test exited 0 but its history has no test end event for ${sha.slice(0, 12)}` };
      return { kind: 'ok', results };
    }
  };
}

export class UsageError extends Error {}

export function parseArgs(argv: string[]): { repo: string; base: string; requests: string; out: string; missions?: string[]; guardCli?: string } {
  const o: Record<string, string> = {};
  const keys = ['--repo', '--base', '--requests', '--out', '--missions', '--guard-cli'];
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!keys.includes(k) || argv[i + 1] === undefined || k in o) throw new UsageError(`unknown or repeated option ${JSON.stringify(k)}`);
    o[k] = argv[i + 1];
  }
  for (const k of ['--repo', '--base', '--requests', '--out']) if (o[k] === undefined) throw new UsageError(`${k} is required`);
  if (!/^[0-9a-f]{40}$/.test(o['--base'])) throw new UsageError('--base must be a full 40-hex commit id');
  const missions = o['--missions']?.split(',').map((s) => s.trim()).filter(Boolean);
  if (missions && !missions.every((m) => /^M-\d{1,9}$/.test(m))) throw new UsageError('--missions takes M-<n>,M-<n>,…');
  return { repo: o['--repo'], base: o['--base'], requests: o['--requests'], out: o['--out'], ...(missions ? { missions } : {}), ...(o['--guard-cli'] ? { guardCli: o['--guard-cli'] } : {}) };
}

export const USAGE = 'usage: AXION_GUARD_ROOT=<trial root> node evolve/bench/build-tasks.ts --repo <trial root>/repo.git --base <40-hex> '
  + '--requests <requests.json> --out <tasks.json> [--missions M-1,M-2,…] [--guard-cli <evolve/guard/cli.ts>]';

export async function main(argv: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  let a: ReturnType<typeof parseArgs>;
  try { a = parseArgs(argv); } catch (e) {
    process.stderr.write(`build-tasks: ${e instanceof Error ? e.message : String(e)}\n${USAGE}\n`);
    return 2;
  }
  const root = env.AXION_GUARD_ROOT?.trim();
  if (!root) { process.stderr.write(`build-tasks: AXION_GUARD_ROOT must name the trial Guard's root (P9)\n${USAGE}\n`); return 2; }
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  if (real(root) === real(LIVE_ROOT)) { process.stderr.write('build-tasks: refused: the live root /srv/axion-evolve; run it with a trial Guard only (P9)\n'); return 2; }
  if (real(a.repo) !== real(join(root, 'repo.git'))) { process.stderr.write(`build-tasks: --repo must be the trial Guard's own repository ${join(root, 'repo.git')} (it reads the refs there)\n`); return 2; }
  let requests: Record<string, string>;
  try {
    const v = JSON.parse(readFileSync(a.requests, 'utf8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.values(v).every((x) => typeof x === 'string')) throw new Error('not an object of strings');
    requests = v as Record<string, string>;
  } catch (e) {
    process.stderr.write(`build-tasks: --requests ${a.requests}: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  const guardCli = a.guardCli ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'guard', 'cli.ts');
  const log = (m: string) => { process.stderr.write(`build-tasks: ${m}\n`); };
  const set = await buildTasks({ repo: a.repo, base: a.base, requests, judge: guardJudge({ guardCli, root, log }), log, ...(a.missions ? { missions: a.missions } : {}) });
  writeFileSync(a.out, `${JSON.stringify(set, null, 1)}\n`);
  const train = set.tasks.filter((t) => t.split === 'train').length;
  process.stdout.write(`${JSON.stringify({ out: a.out, benchBase: set.benchBase, tasks: set.tasks.length, train, holdout: set.tasks.length - train, skipped: set.skipped.length })}\n`);
  return 0;
}

function isMain(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (e: unknown) => { process.stderr.write(`build-tasks: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`); process.exitCode = 1; },
  );
}
