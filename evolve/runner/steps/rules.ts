// Evolution step 15 (S15-R2): the runner's side of a step's rules. The rules name the pool by selector (a reserve file and version, minus the
// task set of a version and its splits); this module resolves it against the bench files of one tree (the installed copy, or a test's temp
// dir), compares the result with the rules' hash and count, and pins the code a binding function uses (git blob shas). Anti-gaming: ids live in
// memory only; no text here quotes an id, a file's content or a check name, and the hash of sorted ids reveals none. The installed runner has no
// shared/ (install.sh ships evolve/ only): values come from the host copies in stepcli.ts.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { canonicalJson } from '../stepcli.ts';
import type { StepRules } from '../../../shared/contracts/src/evolve-steps.ts';

/** the modules a binding function uses (S15-R2), repo-relative; F2's screening and F3 refuse to run while any blob differs from the frozen pin */
export const PINNED: readonly string[] = [
  'evolve/runner/screen.ts', 'evolve/runner/calibrate.ts', 'evolve/runner/steps/f3-calibrate.ts', 'evolve/runner/steps/select.ts', 'evolve/runner/steps/rules.ts',
];

/** fixed texts: no id, no path of a bench file and no content ever reaches an error */
export const POOL_UNREADABLE = 'the pool cannot be resolved (a bench file is missing, unreadable or of another version)';
export const PIN_UNREADABLE = 'a pinned module cannot be read';

/** sha256 of the rules' canonical JSON (sorted keys, no spaces): the rules hash of a version */
export function rulesSha256(r: StepRules): string {
  return createHash('sha256').update(canonicalJson(r)).digest('hex');
}

type SetFile = { version: number; benchBase: string; tasks: { id: string; split: string }[] };

/** the committed file of `kind` (`tasks` or `reserve`) whose `version` field is `version`: <kind>.json first, then <kind>-v1.json … <kind>-v30.json (a file without a version is 1) */
function loadVersioned(root: string, kind: 'tasks' | 'reserve', version: number): SetFile {
  const dir = join(root, 'evolve', 'bench');
  const names = [`${kind}.json`, ...Array.from({ length: 30 }, (_, i) => `${kind}-v${i + 1}.json`)];
  for (const n of names) {
    const f = join(dir, n);
    if (!existsSync(f)) continue;
    let v: unknown;
    try { v = JSON.parse(readFileSync(f, 'utf8')); } catch { throw new Error(POOL_UNREADABLE); }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error(POOL_UNREADABLE);
    const o = v as Record<string, unknown>;
    const ver = o.version === undefined ? 1 : o.version;
    if (ver !== version) continue;
    if (typeof o.benchBase !== 'string' || !Array.isArray(o.tasks)) throw new Error(POOL_UNREADABLE);
    const tasks = (o.tasks as unknown[]).map((t) => {
      const r = t as Record<string, unknown> | null;
      if (r === null || typeof r !== 'object' || typeof r.id !== 'string' || r.id === '' || typeof r.split !== 'string') throw new Error(POOL_UNREADABLE);
      return { id: r.id, split: r.split };
    });
    return { version: ver, benchBase: o.benchBase, tasks };
  }
  throw new Error(POOL_UNREADABLE);
}

/**
 * The pool of a rules object under `root` (a tree with evolve/bench/): every task of the reserve of `reserveVersion` that is not in the
 * excluded task set's named splits. `ids` (sorted) stay in memory; `sha256` is the hash of the sorted ids joined by "\n" (nothing after the last).
 * Throws POOL_UNREADABLE (a fixed text) when a file is missing, unreadable or of another version.
 */
export function resolvePool(r: StepRules, root: string): { ids: string[]; sha256: string; count: number } {
  const reserve = loadVersioned(root, 'reserve', r.pool.reserveVersion);
  const excl = loadVersioned(root, 'tasks', r.pool.excludeSet.version);
  const out = new Set(excl.tasks.filter((t) => (r.pool.excludeSet.splits as string[]).includes(t.split)).map((t) => t.id));
  const ids = [...new Set(reserve.tasks.map((t) => t.id).filter((id) => !out.has(id)))].sort();
  return { ids, sha256: createHash('sha256').update(ids.join('\n')).digest('hex'), count: ids.length };
}

/** 'ok' when the pool resolves to the rules' hash and count (and the reserve's base is the rules' base); anything else, an unreadable file too, is 'pool-changed' */
export function checkPool(r: StepRules, root: string): 'ok' | 'pool-changed' {
  try {
    const p = resolvePool(r, root);
    if (p.sha256 !== r.pool.poolSha256 || p.count !== r.pool.poolCount) return 'pool-changed';
    return loadVersioned(root, 'reserve', r.pool.reserveVersion).benchBase === r.pool.benchBase ? 'ok' : 'pool-changed';
  } catch { return 'pool-changed'; }
}

/** the git blob sha of a file's bytes (what `git hash-object <file>` prints, no filters) */
function blobSha(buf: Buffer): string {
  return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

/** a repo-relative path that stays under root (no absolute path, no `..` segment) */
const safeRel = (p: string): boolean => !isAbsolute(p) && !p.includes('\0') && normalize(p) === p && !p.split('/').some((s) => s === '..' || s === '.' || s === '');

/** the git blob sha of every PINNED file under `root`; throws PIN_UNREADABLE (a fixed text) when one cannot be read */
export function codePins(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of PINNED) {
    try { out[p] = blobSha(readFileSync(join(root, p))); } catch { throw new Error(PIN_UNREADABLE); }
  }
  return out;
}

/** the paths whose blob differs from the pin: each pinned path (a file that cannot be read differs) and each PINNED path the pins lack; sorted; [] = ok */
export function checkPins(pins: Record<string, string>, root: string): string[] {
  const bad = new Set<string>();
  for (const p of PINNED) if (!Object.hasOwn(pins, p)) bad.add(p);
  for (const [p, sha] of Object.entries(pins)) {
    if (!safeRel(p)) { bad.add(p); continue; }
    try { if (blobSha(readFileSync(join(root, p))) !== sha) bad.add(p); } catch { bad.add(p); }
  }
  return [...bad].sort();
}
