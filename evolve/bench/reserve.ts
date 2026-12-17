// Step 13 (S13-R1): the reserve transform, a pure committed script (fixed before any screening result exists).
//   node evolve/bench/reserve.ts --qualified <file> --tasks <tasks.json> --base <40-hex> --out <file>
// The step 12 build's qualifying-tasks file ({version: 3, benchBase, dropTests, qualifying: [task without split]}) minus every id in
// the current task set, in file order, each `split: 'train'`, on base `--base`; version 3, skipped []. The result is checked with
// parseTaskSet. Every error text is fixed: no task id, task text, check name or rate is ever printed.
// Step 14 (S14-R1, S14-R2): reserveNext, the second form (--next), see below.
// Step 16 (S16-R3): poolOf, the third form (--pool), see below.

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseTaskSet } from '../runner/bench.ts';
import type { BenchTaskSet } from '../runner/bench.ts';

/** an error whose text is fixed (safe to print) */
export class ReserveError extends Error {}
export class UsageError extends Error {}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const sameSet = (a: string[], b: string[]) => new Set(a).size === new Set(b).size && a.every((x) => new Set(b).has(x));

export function reserveOf(qualified: unknown, current: BenchTaskSet, o: { benchBase: string; built: string }): BenchTaskSet {
  if (!isRec(qualified) || qualified.version !== 3 || !Array.isArray(qualified.qualifying) || !Array.isArray(qualified.dropTests)) throw new ReserveError('the qualified file is not a version 3 qualifying-tasks file');
  if (qualified.benchBase !== current.benchBase) throw new ReserveError('the qualified file and the task set have different bench bases');
  const drop = qualified.dropTests as unknown[];
  if (!drop.every((p) => typeof p === 'string') || !sameSet(drop as string[], current.dropTests)) throw new ReserveError('the qualified file and the task set have different drop lists');
  const have = new Set(current.tasks.map((t) => t.id));
  const tasks = (qualified.qualifying as unknown[]).filter((t) => !(isRec(t) && typeof t.id === 'string' && have.has(t.id))).map((t) => (isRec(t) ? { ...t, split: 'train' } : t));
  try {
    return parseTaskSet({ version: 3, benchBase: o.benchBase, built: o.built, tasks, skipped: [], dropTests: drop });
  } catch {
    throw new ReserveError('the reserve is not a valid task set');
  }
}

// ---- Step 14 (S14-R1, S14-R2): the reserve v2 transform ----
//   node evolve/bench/reserve.ts --next --qualified <file> --tasks <tasks.json> --old <comma list of files> --cut <n> --base <40-hex> --out <file>
// The qualified file ({version: 3, benchBase, dropTests, qualifying: [task without split]}) is the step 14 build's. A task's id follows
// from its mission set, so a qualifying task whose id is in the current set (prev) is that task rebuilt: it is not in the reserve and is
// counted. Any other task is kept only when some mission number is above `cut` (the step 12 build's highest candidate mission), in
// file order, each `split: 'train'`; the others are counted as left out. A kept id found in any older set (`old`) throws.
// The qualified file's benchBase is not compared with prev's (different bases by design). Counts only are ever printed.

const missionNo = (m: string) => Number(m.slice(2));

export function reserveNext(qualified: unknown, prev: BenchTaskSet, old: readonly BenchTaskSet[],
  o: { benchBase: string; built: string; cut: number }): { reserve: BenchTaskSet; rebuilt: number; leftOutOld: number } {
  if (!isRec(qualified) || qualified.version !== 3 || !Array.isArray(qualified.qualifying) || !Array.isArray(qualified.dropTests)) throw new ReserveError('the qualified file is not a version 3 qualifying-tasks file');
  if (!Number.isInteger(o.cut) || o.cut < 0) throw new ReserveError('the cut is not a mission number');
  const drop = qualified.dropTests as unknown[];
  if (!drop.every((p) => typeof p === 'string')) throw new ReserveError('the qualified file has a bad drop list');
  const inPrev = new Set(prev.tasks.map((t) => t.id));
  const inOld = new Set(old.flatMap((s) => s.tasks.map((t) => t.id)));
  const tasks: unknown[] = [];
  let rebuilt = 0;
  let leftOutOld = 0;
  for (const t of qualified.qualifying as unknown[]) {
    if (!isRec(t) || typeof t.id !== 'string' || !Array.isArray(t.missions) || !t.missions.every((m) => typeof m === 'string' && /^M-\d{1,9}$/.test(m))) throw new ReserveError('the qualified file has a task that is not valid');
    if (inPrev.has(t.id)) { rebuilt += 1; continue; }
    if (!(t.missions as string[]).some((m) => missionNo(m) > o.cut)) { leftOutOld += 1; continue; }
    if (inOld.has(t.id)) throw new ReserveError('a new task has the id of a task of an older set');
    tasks.push({ ...t, split: 'train' });
  }
  let reserve: BenchTaskSet;
  try {
    reserve = parseTaskSet({ version: prev.version, benchBase: o.benchBase, built: o.built, tasks, skipped: [], dropTests: drop });
  } catch {
    throw new ReserveError('the reserve is not a valid task set');
  }
  return { reserve, rebuilt, leftOutOld };
}

export const USAGE_NEXT = 'usage: node evolve/bench/reserve.ts --next --qualified <file> --tasks <tasks.json> --old <comma list of files> --cut <n> --base <40-hex> --out <file>';

export function parseNextArgs(argv: string[]): { qualified: string; tasks: string; old: string[]; cut: number; base: string; out: string } {
  const o: Record<string, string> = {};
  const keys = ['--qualified', '--tasks', '--old', '--cut', '--base', '--out'];
  if (argv[0] !== '--next') throw new UsageError('unknown or repeated option');
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i];
    if (!keys.includes(k) || argv[i + 1] === undefined || k in o) throw new UsageError('unknown or repeated option');
    o[k] = argv[i + 1];
  }
  for (const k of keys) if (o[k] === undefined || o[k] === '') throw new UsageError(`${k} is required`);
  if (!/^[0-9a-f]{40}$/.test(o['--base'])) throw new UsageError('--base must be a full 40-hex commit id');
  if (!/^\d{1,9}$/.test(o['--cut'])) throw new UsageError('--cut must be a mission number');
  const old = o['--old'].split(',');
  if (old.some((f) => f === '')) throw new UsageError('--old must be a comma list of files');
  return { qualified: o['--qualified'], tasks: o['--tasks'], old, cut: Number(o['--cut']), base: o['--base'], out: o['--out'] };
}

async function mainNext(argv: string[], out: (s: string) => void, err: (s: string) => void, io: Io): Promise<number> {
  let a: ReturnType<typeof parseNextArgs>;
  try { a = parseNextArgs(argv); } catch (e) {
    err(`reserve: ${e instanceof UsageError ? e.message : 'bad arguments'}\n${USAGE_NEXT}\n`);
    return 2;
  }
  try {
    let qualified: unknown;
    let prev: BenchTaskSet;
    let old: BenchTaskSet[];
    try { qualified = JSON.parse(readFileSync(a.qualified, 'utf8')); } catch { throw new ReserveError('the qualified file cannot be read'); }
    try { prev = parseTaskSet(JSON.parse(readFileSync(a.tasks, 'utf8'))); } catch { throw new ReserveError('the task set cannot be read'); }
    try { old = a.old.map((f) => parseTaskSet(JSON.parse(readFileSync(f, 'utf8')))); } catch { throw new ReserveError('an older task set cannot be read'); }
    const r = reserveNext(qualified, prev, old, { benchBase: a.base, built: new Date(io.now?.() ?? Date.now()).toISOString(), cut: a.cut });
    try { writeFileSync(a.out, `${JSON.stringify(r.reserve, null, 1)}\n`); } catch { throw new ReserveError('the output file cannot be written'); }
    out(`${JSON.stringify({ out: a.out, tasks: r.reserve.tasks.length, rebuilt: r.rebuilt, leftOutOld: r.leftOutOld })}\n`);
    return 0;
  } catch (e) {
    err(`reserve: ${e instanceof ReserveError ? e.message : 'failed'}\n`);
    return 1;
  }
}

// ---- Step 16 (S16-R3): the pool a step's build produces ----
//   node evolve/bench/reserve.ts --pool --qualified <file> --base <40-hex> --out <file>
// The step's build (build-tasks.ts --qualified-only) writes the qualified file ({version: 3, benchBase, dropTests, qualifying: [task without split]});
// every qualifying task, in file order, each `split: 'train'`, becomes the step's pool file: a task set of version 3 on `--base` (which must be the
// qualified file's own base: the pool is built and screened on the one commit), skipped [], the drop list as the file has it. It is checked with
// parseTaskSet (a duplicate id, a task of a bad shape or a pool of no task throws). Every error text is fixed: no id, text, check name or rate.

export function poolOf(qualified: unknown, o: { benchBase: string; built: string }): BenchTaskSet {
  if (!isRec(qualified) || qualified.version !== 3 || !Array.isArray(qualified.qualifying) || !Array.isArray(qualified.dropTests)) throw new ReserveError('the qualified file is not a version 3 qualifying-tasks file');
  if (qualified.benchBase !== o.benchBase) throw new ReserveError('the qualified file and the pool have different bench bases');
  const drop = qualified.dropTests as unknown[];
  if (!drop.every((p) => typeof p === 'string')) throw new ReserveError('the qualified file has a bad drop list');
  if (qualified.qualifying.length === 0) throw new ReserveError('the qualified file holds no task');
  const tasks = (qualified.qualifying as unknown[]).map((t) => (isRec(t) ? { ...t, split: 'train' } : t));
  try {
    return parseTaskSet({ version: 3, benchBase: o.benchBase, built: o.built, tasks, skipped: [], dropTests: drop });
  } catch {
    throw new ReserveError('the pool is not a valid task set');
  }
}

export const USAGE_POOL = 'usage: node evolve/bench/reserve.ts --pool --qualified <file> --base <40-hex> --out <file>';

export function parsePoolArgs(argv: string[]): { qualified: string; base: string; out: string } {
  const o: Record<string, string> = {};
  const keys = ['--qualified', '--base', '--out'];
  if (argv[0] !== '--pool') throw new UsageError('unknown or repeated option');
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i];
    if (!keys.includes(k) || argv[i + 1] === undefined || k in o) throw new UsageError('unknown or repeated option');
    o[k] = argv[i + 1];
  }
  for (const k of keys) if (o[k] === undefined || o[k] === '') throw new UsageError(`${k} is required`);
  if (!/^[0-9a-f]{40}$/.test(o['--base'])) throw new UsageError('--base must be a full 40-hex commit id');
  return { qualified: o['--qualified'], base: o['--base'], out: o['--out'] };
}

async function mainPool(argv: string[], out: (s: string) => void, err: (s: string) => void, io: Io): Promise<number> {
  let a: ReturnType<typeof parsePoolArgs>;
  try { a = parsePoolArgs(argv); } catch (e) {
    err(`reserve: ${e instanceof UsageError ? e.message : 'bad arguments'}\n${USAGE_POOL}\n`);
    return 2;
  }
  try {
    let qualified: unknown;
    try { qualified = JSON.parse(readFileSync(a.qualified, 'utf8')); } catch { throw new ReserveError('the qualified file cannot be read'); }
    const set = poolOf(qualified, { benchBase: a.base, built: new Date(io.now?.() ?? Date.now()).toISOString() });
    try { writeFileSync(a.out, `${JSON.stringify(set, null, 1)}\n`); } catch { throw new ReserveError('the output file cannot be written'); }
    out(`${JSON.stringify({ out: a.out, tasks: set.tasks.length })}\n`);
    return 0;
  } catch (e) {
    err(`reserve: ${e instanceof ReserveError ? e.message : 'failed'}\n`);
    return 1;
  }
}

export const USAGE = 'usage: node evolve/bench/reserve.ts --qualified <file> --tasks <tasks.json> --base <40-hex> --out <file>';

export function parseArgs(argv: string[]): { qualified: string; tasks: string; base: string; out: string } {
  const o: Record<string, string> = {};
  const keys = ['--qualified', '--tasks', '--base', '--out'];
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!keys.includes(k) || argv[i + 1] === undefined || k in o) throw new UsageError('unknown or repeated option');
    o[k] = argv[i + 1];
  }
  for (const k of keys) if (o[k] === undefined || o[k] === '') throw new UsageError(`${k} is required`);
  if (!/^[0-9a-f]{40}$/.test(o['--base'])) throw new UsageError('--base must be a full 40-hex commit id');
  return { qualified: o['--qualified'], tasks: o['--tasks'], base: o['--base'], out: o['--out'] };
}

export type Io = { out?: (s: string) => void; err?: (s: string) => void; now?: () => number };

export async function main(argv: string[], io: Io = {}): Promise<number> {
  const out = io.out ?? ((s: string) => { process.stdout.write(s); });
  const err = io.err ?? ((s: string) => { process.stderr.write(s); });
  if (argv.includes('--next')) return mainNext(argv, out, err, io);
  if (argv.includes('--pool')) return mainPool(argv, out, err, io);
  let a: ReturnType<typeof parseArgs>;
  try { a = parseArgs(argv); } catch (e) {
    err(`reserve: ${e instanceof UsageError ? e.message : 'bad arguments'}\n${USAGE}\n`);
    return 2;
  }
  try {
    let qualified: unknown;
    let current: BenchTaskSet;
    try { qualified = JSON.parse(readFileSync(a.qualified, 'utf8')); } catch { throw new ReserveError('the qualified file cannot be read'); }
    try { current = parseTaskSet(JSON.parse(readFileSync(a.tasks, 'utf8'))); } catch { throw new ReserveError('the task set cannot be read'); }
    const set = reserveOf(qualified, current, { benchBase: a.base, built: new Date(io.now?.() ?? Date.now()).toISOString() });
    try { writeFileSync(a.out, `${JSON.stringify(set, null, 1)}\n`); } catch { throw new ReserveError('the output file cannot be written'); }
    out(`reserve: ${set.tasks.length} tasks\n`);
    return 0;
  } catch (e) {
    err(`reserve: ${e instanceof ReserveError ? e.message : 'failed'}\n`);
    return 1;
  }
}

function isMain(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, () => { process.stderr.write('reserve: failed\n'); process.exitCode = 1; });
}
