// Step 13 (S13-R3): the v4 selection, a pure committed script (fixed before any screening result exists).
//   node evolve/bench/reselect.ts --v3 <file> --reserve <file> --counts <file> --base <40-hex> --out <file>
// Candidates: v3's train tasks and the reserve. p~ = (solved + 1) / (of + 2); info = p~ (1 - p~); a task is "varying" when 0 < solved < of.
// Order: the varying tasks first by information (descending), then the rest by information; ties by position in seededOrder of the sorted
// candidate ids (SPLIT_SEED). Train = the first 16; holdout = v3's holdout tasks, unchanged. Every error text is fixed: no task id, task
// text, check name or rate is ever printed. The counts file ({id: {solved, of}}) stays in the controller's scratch.
// Step 14 (S14-R4): selectNext, the second form (--next), see below.

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseTaskSet } from '../runner/bench.ts';
import type { BenchTask, BenchTaskSet } from '../runner/bench.ts';
import { seededOrder, SPLIT_SEED } from './build-tasks.ts';

export class SelectError extends Error {}
export class UsageError extends Error {}

export const LEFT_OUT = 'left out: less informative';
const TRAIN = 16;

export type Counts = Record<string, { solved: number; of: number }>;
/** `rawV3Tasks`: v3's `tasks` array as read from the file (parseTaskSet rebuilds each task's key order); its holdout objects are written as they are */
export type SelectOptions = { v3: BenchTaskSet; reserve: BenchTaskSet; counts: Counts; benchBase: string; built: string; train?: number; seed?: number; rawV3Tasks?: unknown[] };

type Info = { num: number; den: number; varying: boolean };

/** a task's counts as exact rational information, or why they cannot be used */
function infoOf(counts: Counts, id: string): Info | 'none' | 'bad' {
  const c = Object.hasOwn(counts, id) ? counts[id] : undefined;
  if (c === undefined) return 'none';
  if (!Number.isInteger(c.solved) || !Number.isInteger(c.of) || c.solved < 0 || c.of < 0 || c.solved > c.of) return 'bad';
  // exact rational information: info = (s + 1)(of - s + 1) / (of + 2)^2, so equal information is equal exactly
  return { num: (c.solved + 1) * (c.of - c.solved + 1), den: (c.of + 2) ** 2, varying: c.solved > 0 && c.solved < c.of };
}

/**
 * Step 13's rule (S13-R3), shared by selectV4 and selectNext: the varying candidates first by information (descending), then the
 * rest by information; ties by position in seededOrder of the sorted candidate ids. The candidates' ids are distinct (callers check).
 */
function rankByInformation(cands: readonly BenchTask[], counts: Counts, seed: number): { info: Map<string, Info>; ranked: BenchTask[] } {
  const info = new Map<string, Info>();
  for (const t of cands) {
    const i = infoOf(counts, t.id);
    if (i === 'none') throw new SelectError('a candidate has no counts');
    if (i === 'bad') throw new SelectError('a candidate has bad counts');
    info.set(t.id, i);
  }
  const pos = new Map(seededOrder([...info.keys()].sort().map((id) => ({ id })), seed).map((x, i) => [x.id, i]));
  const ranked = [...cands].sort((a, b) => {
    const x = info.get(a.id)!;
    const y = info.get(b.id)!;
    if (x.varying !== y.varying) return x.varying ? -1 : 1;
    const d = y.num * x.den - x.num * y.den; // descending information
    return d !== 0 ? Math.sign(d) : pos.get(a.id)! - pos.get(b.id)!;
  });
  return { info, ranked };
}

export function selectV4(o: SelectOptions): { set: BenchTaskSet; observedVarying: number; v3ObservedVarying: number } {
  const train = o.train ?? TRAIN;
  if (!Number.isInteger(train) || train < 1) throw new SelectError('the train size is not a positive integer');
  const v3Train = o.v3.tasks.filter((t) => t.split === 'train');
  const cands = [...v3Train, ...o.reserve.tasks];
  const seen = new Set<string>();
  for (const t of [...cands, ...o.v3.tasks.filter((t) => t.split !== 'train')]) {
    if (seen.has(t.id)) throw new SelectError('a task id is repeated among the candidates and the holdout');
    seen.add(t.id);
  }
  if (cands.length < train) throw new SelectError('there are fewer candidates than the train size');
  const { info, ranked } = rankByInformation(cands, o.counts, o.seed ?? SPLIT_SEED);
  const chosen: BenchTask[] = ranked.slice(0, train).map((t) => ({ ...t, split: 'train' as const }));
  const chosenIds = new Set(chosen.map((t) => t.id));
  // S13-R3: the holdout is v3's, byte for byte: the raw objects when given (same order and ids as v3.tasks), else v3's parsed tasks
  const raw = o.rawV3Tasks;
  if (raw !== undefined && (raw.length !== o.v3.tasks.length || raw.some((r, i) => (r as { id?: unknown } | null)?.id !== o.v3.tasks[i].id))) throw new SelectError('the raw v3 tasks do not match the parsed v3 tasks');
  const holdout = o.v3.tasks.map((t, i) => (t.split === 'holdout' ? (raw?.[i] as BenchTask | undefined) ?? t : null)).filter((t): t is BenchTask => t !== null);
  const candMissions = new Set(cands.flatMap((t) => t.missions));
  const keep = o.v3.skipped.filter((s) => !candMissions.has(s.mission));
  const chosenMissions = new Set(chosen.flatMap((t) => t.missions));
  const out = [...keep];
  const have = new Set(keep.map((s) => s.mission));
  for (const t of ranked) {
    if (chosenIds.has(t.id)) continue;
    for (const m of t.missions) if (!chosenMissions.has(m) && !have.has(m)) { have.add(m); out.push({ mission: m, why: LEFT_OUT }); }
  }
  const draft = { version: 4, benchBase: o.benchBase, built: o.built, tasks: [...chosen, ...holdout], skipped: out, dropTests: o.v3.dropTests };
  let set: BenchTaskSet;
  try { set = { ...parseTaskSet(draft), tasks: draft.tasks }; } catch { throw new SelectError('the v4 set is not a valid task set'); }
  const varying = (ts: BenchTask[]) => ts.filter((t) => info.get(t.id)!.varying).length;
  return { set, observedVarying: varying(chosen), v3ObservedVarying: varying(v3Train) };
}

// ---- Step 14 (S14-R4): the v5 selection, generalized from v3/v4 to v<n-1>/v<n> ----
//   node evolve/bench/reselect.ts --next --prev <tasks-v4.json> --qualified <file> --reserve <file> --old <comma list> --counts <file> --base <40-hex> --out <file>
// `prev` is the current set (v<n-1>); `qualified` the build's qualifying-tasks file ({version: 3, benchBase, dropTests, qualifying});
// `reserve` reserveNext's reserve (version n-1); `old` every older set and reserve. A qualified task whose id is a prev task's is
// that task rebuilt: it takes the qualified content with prev's id and split. A prev task with no qualified task did not requalify
// and is dropped. Train candidates: prev's rebuilt train tasks (counts by their id) and the reserve's tasks (counts by theirs),
// ranked by step 13's rule (rankByInformation); train is the first `train`. Holdout: prev's rebuilt holdout tasks in prev's order,
// then the shortfall from the reserve tasks not chosen for train, in seededOrder of those tasks, skipping any task that holds a
// train mission of prev, of a set in `old` or of the new train. Fewer than `holdout` → throws. The set is version n, on
// `benchBase`, with the qualified file's dropTests; `skipped` keeps prev's entries of no candidate and no chosen task, and adds
// LEFT_OUT once per mission of each candidate left out. `old` must be complete (checkOldComplete), no mission may be in two tasks of the
// output, and the CLI writes --out only when nextShips (the too-few rule) says the set ships. Every error text is fixed: no task id, task text, check name or rate.

const HOLDOUT = 8;
/** S14-R4 "if too few vary": a new set of 16 train tasks ships with at least this many observed-varying train tasks (or more than its predecessor has) */
export const NEXT_MIN_VARYING = 14;
/**
 * The too-few rule, fixed before any screening result exists: the new set ships when at least NEXT_MIN_VARYING of its train tasks
 * are observed varying (never more than `train`), or when it has more than the previous set has. 13 vs 13 does not ship.
 */
export function nextShips(observedVarying: number, prevObservedVarying: number, train = TRAIN): boolean {
  return observedVarying >= Math.min(NEXT_MIN_VARYING, train) || observedVarying > prevObservedVarying;
}

/**
 * `old` must hold exactly one set per version 1..prev-1 (v1 has no version field) and, because reserve-v<k>.json holds task set
 * version k + 2, one more set (the old reserve) for each version 3..prev-1: for the v4 -> v5 step, tasks-v1..v3 and reserve-v1.
 * A missing or extra set would silently weaken the id-collision check and the holdout fill's exclusion, so it throws.
 */
function checkOldComplete(prevVersion: number, old: readonly BenchTaskSet[]): void {
  const count = new Map<number, number>();
  for (const s of old) {
    const v = s.version === undefined ? 1 : s.version;
    count.set(v, (count.get(v) ?? 0) + 1);
  }
  let total = 0;
  for (let v = 1; v < prevVersion; v++) {
    const want = v >= 3 ? 2 : 1;
    if ((count.get(v) ?? 0) !== want) throw new SelectError('the older sets are not the sets and old reserves of every earlier version');
    total += want;
  }
  if (total !== old.length) throw new SelectError('the older sets are not the sets and old reserves of every earlier version');
}
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const sameSet = (a: readonly string[], b: readonly string[]) => new Set(a).size === new Set(b).size && a.every((x) => new Set(b).has(x));

export type NextOptions = { prev: BenchTaskSet; qualified: unknown; reserve: BenchTaskSet; old: readonly BenchTaskSet[];
  counts: Counts; benchBase: string; built: string; train?: number; holdout?: number; seed?: number };
export type NextResult = { set: BenchTaskSet; observedVarying: number; prevObservedVarying: number; replaced: number; prevDropped: number; holdoutFilled: number };

export function selectNext(o: NextOptions): NextResult {
  const train = o.train ?? TRAIN;
  const holdoutSize = o.holdout ?? HOLDOUT;
  const seed = o.seed ?? SPLIT_SEED;
  if (!Number.isInteger(train) || train < 1) throw new SelectError('the train size is not a positive integer');
  if (!Number.isInteger(holdoutSize) || holdoutSize < 1) throw new SelectError('the holdout size is not a positive integer');
  if (!Number.isInteger(o.prev.version)) throw new SelectError('the previous set has no version');
  checkOldComplete(o.prev.version as number, o.old);
  if (!/^[0-9a-f]{40}$/.test(o.benchBase)) throw new SelectError('the bench base is not a 40-hex commit id');
  const q = o.qualified;
  if (!isRec(q) || q.version !== 3 || !Array.isArray(q.qualifying) || !Array.isArray(q.dropTests)) throw new SelectError('the qualified file is not a version 3 qualifying-tasks file');
  const drop = q.dropTests as unknown[];
  if (!drop.every((p) => typeof p === 'string')) throw new SelectError('the qualified file has a bad drop list');
  if (o.reserve.version !== o.prev.version) throw new SelectError('the reserve is not of the previous set\'s version');
  if (!sameSet(o.reserve.dropTests, drop as string[])) throw new SelectError('the reserve and the qualified file have different drop lists');
  const byId = new Map<string, Record<string, unknown>>();
  for (const t of q.qualifying as unknown[]) {
    if (!isRec(t) || typeof t.id !== 'string') throw new SelectError('the qualified file has a task that is not valid');
    if (byId.has(t.id)) throw new SelectError('the qualified file repeats a task id');
    byId.set(t.id, t);
  }
  // a prev task rebuilt: the qualified content, prev's id and split (null: it did not requalify)
  const rebuild = (t: BenchTask): BenchTask | null => {
    const r = byId.get(t.id);
    if (r === undefined) return null;
    let x: BenchTask;
    try { x = parseTaskSet({ benchBase: o.benchBase, tasks: [{ ...r, id: t.id, split: t.split }], skipped: [], dropTests: [] }).tasks[0]; } catch { throw new SelectError('the qualified file has a task that is not valid'); }
    if (!sameSet(x.missions, t.missions)) throw new SelectError('a rebuilt task has other missions than the previous set\'s task');
    return x;
  };
  const prevTrain = o.prev.tasks.filter((t) => t.split === 'train');
  const prevHoldout = o.prev.tasks.filter((t) => t.split !== 'train');
  const cands = [...prevTrain.map(rebuild).filter((t): t is BenchTask => t !== null), ...o.reserve.tasks];
  const keptHoldout = prevHoldout.map(rebuild).filter((t): t is BenchTask => t !== null);
  // every prev id (either split, requalified or not) and every reserve id once: a reserve task never takes a prev task's counts
  const seen = new Set<string>();
  for (const t of [...o.prev.tasks, ...o.reserve.tasks]) {
    if (seen.has(t.id)) throw new SelectError('a task id is repeated among the previous set and the reserve');
    seen.add(t.id);
  }
  if (cands.length < train) throw new SelectError('there are fewer candidates than the train size');
  const { info, ranked } = rankByInformation(cands, o.counts, seed);
  // prev's train tasks over the same counts (a task that did not requalify too: every one ran in prev's train runs)
  let prevObservedVarying = 0;
  for (const t of prevTrain) {
    const i = infoOf(o.counts, t.id);
    if (i === 'none') throw new SelectError('a train task of the previous set has no counts');
    if (i === 'bad') throw new SelectError('a train task of the previous set has bad counts');
    if (i.varying) prevObservedVarying += 1;
  }
  const chosen: BenchTask[] = ranked.slice(0, train).map((t) => ({ ...t, split: 'train' as const }));
  const chosenIds = new Set(chosen.map((t) => t.id));
  // the holdout fill: a train mission of prev, of any older set or reserve, or of the new train is never holdout
  const trainMissions = new Set([...prevTrain, ...o.old.flatMap((s) => s.tasks.filter((t) => t.split === 'train')), ...chosen].flatMap((t) => t.missions));
  const need = holdoutSize - keptHoldout.length;
  if (need < 0) throw new SelectError('the previous set has more holdout tasks than the holdout size');
  const fillable = seededOrder(o.reserve.tasks.filter((t) => !chosenIds.has(t.id)), seed).filter((t) => !t.missions.some((m) => trainMissions.has(m)));
  if (fillable.length < need) throw new SelectError('too few reserve tasks can fill the holdout');
  const fills: BenchTask[] = fillable.slice(0, need).map((t) => ({ ...t, split: 'holdout' as const }));
  const tasks = [...chosen, ...keptHoldout, ...fills];
  // one task per mission over the whole output (train and holdout together): a mismatched reserve must not put a mission in both splits
  const seenMissions = new Set<string>();
  for (const m of tasks.flatMap((t) => t.missions)) {
    if (seenMissions.has(m)) throw new SelectError('a mission is in more than one task of the new set');
    seenMissions.add(m);
  }
  const taken = new Set(tasks.map((t) => t.id));
  const takenMissions = new Set(tasks.flatMap((t) => t.missions));
  const candMissions = new Set(cands.flatMap((t) => t.missions));
  const keep = o.prev.skipped.filter((s) => !candMissions.has(s.mission) && !takenMissions.has(s.mission));
  const skipped = [...keep];
  const have = new Set(keep.map((s) => s.mission));
  for (const t of ranked) {
    if (taken.has(t.id)) continue;
    for (const m of t.missions) if (!takenMissions.has(m) && !have.has(m)) { have.add(m); skipped.push({ mission: m, why: LEFT_OUT }); }
  }
  const version = (o.prev.version as number) + 1;
  let set: BenchTaskSet;
  try { set = parseTaskSet({ version, benchBase: o.benchBase, built: o.built, tasks, skipped, dropTests: drop }); } catch { throw new SelectError('the new set is not a valid task set'); }
  if (set.version !== version) throw new SelectError('the new set is not a valid task set');
  return {
    set, observedVarying: chosen.filter((t) => info.get(t.id)!.varying).length, prevObservedVarying,
    replaced: prevTrain.filter((t) => !chosenIds.has(t.id)).length, prevDropped: o.prev.tasks.filter((t) => !byId.has(t.id)).length, holdoutFilled: fills.length,
  };
}

export const USAGE_NEXT = 'usage: node evolve/bench/reselect.ts --next --prev <file> --qualified <file> --reserve <file> --old <comma list of files> --counts <file> --base <40-hex> --out <file>';

export function parseNextArgs(argv: string[]): { prev: string; qualified: string; reserve: string; old: string[]; counts: string; base: string; out: string } {
  const o: Record<string, string> = {};
  const keys = ['--prev', '--qualified', '--reserve', '--old', '--counts', '--base', '--out'];
  if (argv[0] !== '--next') throw new UsageError('unknown or repeated option');
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i];
    if (!keys.includes(k) || argv[i + 1] === undefined || k in o) throw new UsageError('unknown or repeated option');
    o[k] = argv[i + 1];
  }
  for (const k of keys) if (o[k] === undefined || o[k] === '') throw new UsageError(`${k} is required`);
  if (!/^[0-9a-f]{40}$/.test(o['--base'])) throw new UsageError('--base must be a full 40-hex commit id');
  const old = o['--old'].split(',');
  if (old.some((f) => f === '')) throw new UsageError('--old must be a comma list of files');
  return { prev: o['--prev'], qualified: o['--qualified'], reserve: o['--reserve'], old, counts: o['--counts'], base: o['--base'], out: o['--out'] };
}

async function mainNext(argv: string[], out: (s: string) => void, err: (s: string) => void, io: Io): Promise<number> {
  let a: ReturnType<typeof parseNextArgs>;
  try { a = parseNextArgs(argv); } catch (e) {
    err(`reselect: ${e instanceof UsageError ? e.message : 'bad arguments'}\n${USAGE_NEXT}\n`);
    return 2;
  }
  try {
    const read = (f: string, what: string): unknown => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { throw new SelectError(`the ${what} file cannot be read`); } };
    const taskSet = (f: string, what: string): BenchTaskSet => { try { return parseTaskSet(read(f, what)); } catch { throw new SelectError(`the ${what} file is not a valid task set`); } };
    const prev = taskSet(a.prev, 'previous set');
    const qualified = read(a.qualified, 'qualified');
    const reserve = taskSet(a.reserve, 'reserve');
    const old = a.old.map((f) => taskSet(f, 'older set'));
    const counts = read(a.counts, 'counts');
    if (!isRec(counts)) throw new SelectError('the counts file is not an object');
    const r = selectNext({ prev, qualified, reserve, old, counts: counts as Counts, benchBase: a.base, built: new Date(io.now?.() ?? Date.now()).toISOString(),
      ...(io.train !== undefined ? { train: io.train } : {}), ...(io.holdout !== undefined ? { holdout: io.holdout } : {}) });
    const t = r.set.tasks.filter((x) => x.split === 'train').length;
    out(`v${r.set.version}: ${t} train (${r.observedVarying} observed varying; v${prev.version} had ${r.prevObservedVarying}; ${r.replaced} replaced), ${r.set.tasks.length - t} holdout (${r.holdoutFilled} filled); ${r.prevDropped} of v${prev.version} did not requalify\n`);
    const ships = nextShips(r.observedVarying, r.prevObservedVarying, io.train ?? TRAIN);
    out(`ships: ${ships}\n`);
    if (!ships) throw new SelectError('the new set does not ship: too few train tasks vary and not more than the previous set has; nothing written');
    try { writeFileSync(a.out, `${JSON.stringify(r.set, null, 1)}\n`); } catch { throw new SelectError('the output file cannot be written'); }
    return 0;
  } catch (e) {
    err(`reselect: ${e instanceof SelectError ? e.message : 'failed'}\n`);
    return 1;
  }
}

export const USAGE = 'usage: node evolve/bench/reselect.ts --v3 <file> --reserve <file> --counts <file> --base <40-hex> --out <file>';

export function parseArgs(argv: string[]): { v3: string; reserve: string; counts: string; base: string; out: string } {
  const o: Record<string, string> = {};
  const keys = ['--v3', '--reserve', '--counts', '--base', '--out'];
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!keys.includes(k) || argv[i + 1] === undefined || k in o) throw new UsageError('unknown or repeated option');
    o[k] = argv[i + 1];
  }
  for (const k of keys) if (o[k] === undefined || o[k] === '') throw new UsageError(`${k} is required`);
  if (!/^[0-9a-f]{40}$/.test(o['--base'])) throw new UsageError('--base must be a full 40-hex commit id');
  return { v3: o['--v3'], reserve: o['--reserve'], counts: o['--counts'], base: o['--base'], out: o['--out'] };
}

/** `train` and `holdout` are for tests only (the CLI's sizes are 16 and 8) */
export type Io = { out?: (s: string) => void; err?: (s: string) => void; now?: () => number; train?: number; holdout?: number };

export async function main(argv: string[], io: Io = {}): Promise<number> {
  const out = io.out ?? ((s: string) => { process.stdout.write(s); });
  const err = io.err ?? ((s: string) => { process.stderr.write(s); });
  if (argv.includes('--next')) return mainNext(argv, out, err, io);
  let a: ReturnType<typeof parseArgs>;
  try { a = parseArgs(argv); } catch (e) {
    err(`reselect: ${e instanceof UsageError ? e.message : 'bad arguments'}\n${USAGE}\n`);
    return 2;
  }
  try {
    const read = (f: string, what: string): unknown => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { throw new SelectError(`the ${what} file cannot be read`); } };
    const taskSet = (f: string, what: string): BenchTaskSet => { try { return parseTaskSet(read(f, what)); } catch { throw new SelectError(`the ${what} file is not a valid task set`); } };
    const v3raw = read(a.v3, 'v3');
    const v3 = taskSet(a.v3, 'v3');
    const rawV3Tasks = (v3raw as { tasks: unknown[] }).tasks;
    const reserve = taskSet(a.reserve, 'reserve');
    const counts = read(a.counts, 'counts');
    if (typeof counts !== 'object' || counts === null || Array.isArray(counts)) throw new SelectError('the counts file is not an object');
    const r = selectV4({ v3, reserve, counts: counts as Counts, benchBase: a.base, built: new Date(io.now?.() ?? Date.now()).toISOString(), rawV3Tasks, ...(io.train !== undefined ? { train: io.train } : {}) });
    try { writeFileSync(a.out, `${JSON.stringify(r.set, null, 1)}\n`); } catch { throw new SelectError('the output file cannot be written'); }
    const t = r.set.tasks.filter((x) => x.split === 'train').length;
    out(`v4: ${t} train (${r.observedVarying} observed varying; v3 had ${r.v3ObservedVarying}), ${r.set.tasks.length - t} holdout\n`);
    return 0;
  } catch (e) {
    err(`reselect: ${e instanceof SelectError ? e.message : 'failed'}\n`);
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
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, () => { process.stderr.write('reselect: failed\n'); process.exitCode = 1; });
}
