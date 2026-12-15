// Evolution step 15 (S15-R2): the runner's side of a step's rules. The rules name the pool by selector (a reserve file and version, minus the
// task set of a version and its splits); this module resolves it against the bench files of one tree (the installed copy, or a test's temp
// dir), compares the result with the rules' hash and count, and pins the code a binding function uses (git blob shas). Anti-gaming: ids live in
// memory only; no text here quotes an id, a file's content or a check name, and the hash of sorted ids reveals none. The installed runner has no
// shared/ (install.sh ships evolve/ only): values come from the host copies in stepcli.ts.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { canonicalJson } from '../stepcli.ts';
import type { AnyStepRules, StepPoolBuild, StepRules, StepRules2 } from '../../../shared/contracts/src/evolve-steps.ts';

/**
 * the modules a binding function uses (S15-R2), repo-relative; F2's screening and F3 refuse to run while any blob differs from the frozen pin. Step 16
 * (S16-R3, ruling B): the build and its pool (build-tasks.ts, reserve.ts poolOf, the seeded order behind the splits and the selection, F2's build, its
 * unit and its trial root), the plan module and F6's result text
 */
export const PINNED: readonly string[] = [
  'evolve/runner/screen.ts', 'evolve/runner/calibrate.ts', 'evolve/runner/steps/f3-calibrate.ts', 'evolve/runner/steps/select.ts', 'evolve/runner/steps/rules.ts',
  'evolve/bench/build-tasks.ts', 'evolve/bench/reserve.ts', 'evolve/bench/seeded.ts', 'evolve/runner/steps/seeded.ts', 'evolve/runner/steps/f2-build.ts', 'evolve/runner/steps/unit.ts',
  'evolve/runner/steps/trial.ts', 'evolve/runner/steps/plan.ts', 'evolve/runner/steps/f6-release.ts',
];

/** fixed texts: no id, no path of a bench file and no content ever reaches an error */
export const POOL_UNREADABLE = 'the pool cannot be resolved (a bench file is missing, unreadable or of another version)';
export const PIN_UNREADABLE = 'a pinned module cannot be read';

/** sha256 of the rules' canonical JSON (sorted keys, no spaces): the rules hash of a version */
export function rulesSha256(r: AnyStepRules): string {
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

/** a reserve pool's selector, from schema 1 or from schema 2 with `source: 'reserve'`; null for a build pool */
function reserveSelector(r: AnyStepRules): { reserveVersion: number; benchBase: string; excludeSet: { version: number; splits: readonly string[] }; poolSha256?: string; poolCount?: number } | null {
  return r.schema === 2 && r.pool.source === 'build' ? null : (r.pool as Extract<StepRules2['pool'], { source: 'reserve' }> | StepRules['pool']);
}

/** the rules' build pool (schema 2, `source: 'build'`), else null */
export function buildPoolOf(r: AnyStepRules): StepPoolBuild | null {
  return r.schema === 2 && r.pool.source === 'build' ? r.pool : null;
}

/** the path of a step's pool file under the runner root (S16-R3): <root>/steps/<n>/pool.json */
export function stepPoolPath(root: string, step: number): string {
  return join(root, 'steps', String(step), 'pool.json');
}

/**
 * Step 16 (S16-R3): the pool of a build pool's file, checked against the rules' pins. `file` is what `fx.stepPool(n)` answers: the parsed file and the
 * sha256 of its bytes. The file must be a task set of version 3 on `build.base` with only train tasks and unique ids, and must give the pinned hash of
 * its sorted ids (the same hash as a reserve pool), its count and its file hash. Throws POOL_UNREADABLE (a fixed text; no id, no content) otherwise,
 * and for rules without the pins (an unpinned build pool has no pool yet).
 */
export function resolveBuildPool(r: AnyStepRules, file: { raw: unknown; sha256: string }): { ids: string[]; sha256: string; count: number; fileSha256: string } {
  const b = buildPoolOf(r);
  if (b === null || b.poolSha256 === undefined || b.poolCount === undefined || b.poolFileSha256 === undefined) throw new Error(POOL_UNREADABLE);
  const p = buildPoolFile(b, file);
  if (p.sha256 !== b.poolSha256 || p.count !== b.poolCount || p.fileSha256 !== b.poolFileSha256) throw new Error(POOL_UNREADABLE);
  return p;
}

/** sha256 of sorted task ids joined by "\n" (nothing after the last): the pool hash of a reserve pool and of a build pool alike (`ids` must be sorted) */
export function poolIdsSha256(ids: readonly string[]): string {
  return createHash('sha256').update(ids.join('\n')).digest('hex');
}

/**
 * Step 16 (S16-R3): a build pool's file read as the pin takes it and as the check reads it: a task set of version 3 on `build.base` with only train
 * tasks and unique ids. Returns its sorted ids, their hash (poolIdsSha256), the count and the file's sha256 (of its bytes, as `fx.stepPool` read them);
 * throws POOL_UNREADABLE (a fixed text) otherwise. The pins themselves are not compared here (resolveBuildPool does; the plan's pin writes them).
 */
export function buildPoolFile(b: StepPoolBuild, file: { raw: unknown; sha256: string }): { ids: string[]; sha256: string; count: number; fileSha256: string } {
  const o = file.raw;
  if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new Error(POOL_UNREADABLE);
  const f = o as Record<string, unknown>;
  if (f.version !== 3 || f.benchBase !== b.build.base || !Array.isArray(f.tasks) || !/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error(POOL_UNREADABLE);
  const ids = (f.tasks as unknown[]).map((t) => {
    const x = t as Record<string, unknown> | null;
    if (x === null || typeof x !== 'object' || typeof x.id !== 'string' || x.id === '' || x.split !== 'train') throw new Error(POOL_UNREADABLE);
    return x.id;
  }).sort();
  if (ids.length === 0 || new Set(ids).size !== ids.length) throw new Error(POOL_UNREADABLE);
  return { ids, sha256: poolIdsSha256(ids), count: ids.length, fileSha256: file.sha256 };
}

/** the file of a step's pool read under `<root>/steps/<n>/pool.json` (the runner root, not the installed tree), as `fx.stepPool` answers it; throws POOL_UNREADABLE */
function readStepPoolFile(root: string, step: number): { raw: unknown; sha256: string } {
  try {
    const bytes = readFileSync(stepPoolPath(root, step));
    return { raw: JSON.parse(bytes.toString('utf8')) as unknown, sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch { throw new Error(POOL_UNREADABLE); }
}

/**
 * The pool of a rules object under `root` (a tree with evolve/bench/): every task of the reserve of `reserveVersion` that is not in the
 * excluded task set's named splits. `ids` (sorted) stay in memory; `sha256` is the hash of the sorted ids joined by "\n" (nothing after the last).
 * Throws POOL_UNREADABLE (a fixed text) when a file is missing, unreadable or of another version.
 * Step 16: a build pool (schema 2) is the file `<root>/steps/<step>/pool.json` instead, with `root` the runner's root (not the installed tree) and
 * `step` its number; it needs the pins (see resolveBuildPool).
 */
export function resolvePool(r: AnyStepRules, root: string, step?: number): { ids: string[]; sha256: string; count: number } {
  const sel = reserveSelector(r);
  if (sel === null) {
    if (step === undefined) throw new Error(POOL_UNREADABLE);
    const p = resolveBuildPool(r, readStepPoolFile(root, step));
    return { ids: p.ids, sha256: p.sha256, count: p.count };
  }
  const reserve = loadVersioned(root, 'reserve', sel.reserveVersion);
  const excl = loadVersioned(root, 'tasks', sel.excludeSet.version);
  const out = new Set(excl.tasks.filter((t) => sel.excludeSet.splits.includes(t.split)).map((t) => t.id));
  const ids = [...new Set(reserve.tasks.map((t) => t.id).filter((id) => !out.has(id)))].sort();
  return { ids, sha256: poolIdsSha256(ids), count: ids.length };
}

/**
 * 'ok' when the pool resolves to the rules' hash and count (and the reserve's base is the rules' base); anything else, an unreadable file too, is
 * 'pool-changed'. A build pool (step 16) is 'ok' only when its pinned file reads, hashes and counts as the pins say (`root` = the runner root, `step` its number).
 */
export function checkPool(r: AnyStepRules, root: string, step?: number): 'ok' | 'pool-changed' {
  try {
    const sel = reserveSelector(r);
    if (sel === null) { resolvePool(r, root, step); return 'ok'; }
    const p = resolvePool(r, root);
    if (p.sha256 !== sel.poolSha256 || p.count !== sel.poolCount) return 'pool-changed';
    return loadVersioned(root, 'reserve', sel.reserveVersion).benchBase === sel.benchBase ? 'ok' : 'pool-changed';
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
