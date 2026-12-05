// Step 13 (S13-R3): the v4 selection, a pure committed script (fixed before any screening result exists).
//   node evolve/bench/reselect.ts --v3 <file> --reserve <file> --counts <file> --base <40-hex> --out <file>
// Candidates: v3's train tasks and the reserve. p~ = (solved + 1) / (of + 2); info = p~ (1 - p~); a task is "varying" when 0 < solved < of.
// Order: the varying tasks first by information (descending), then the rest by information; ties by position in seededOrder of the sorted
// candidate ids (SPLIT_SEED). Train = the first 16; holdout = v3's holdout tasks, unchanged. Every error text is fixed: no task id, task
// text, check name or rate is ever printed. The counts file ({id: {solved, of}}) stays in the controller's scratch.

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
  // exact rational information: info = (s + 1)(of - s + 1) / (of + 2)^2, so equal information is equal exactly
  const info = new Map<string, { num: number; den: number; varying: boolean }>();
  for (const t of cands) {
    const c = Object.hasOwn(o.counts, t.id) ? o.counts[t.id] : undefined;
    if (c === undefined) throw new SelectError('a candidate has no counts');
    if (!Number.isInteger(c.solved) || !Number.isInteger(c.of) || c.solved < 0 || c.of < 0 || c.solved > c.of) throw new SelectError('a candidate has bad counts');
    info.set(t.id, { num: (c.solved + 1) * (c.of - c.solved + 1), den: (c.of + 2) ** 2, varying: c.solved > 0 && c.solved < c.of });
  }
  const pos = new Map(seededOrder([...seen].filter((id) => info.has(id)).sort().map((id) => ({ id })), o.seed ?? SPLIT_SEED).map((x, i) => [x.id, i]));
  const ranked = [...cands].sort((a, b) => {
    const x = info.get(a.id)!;
    const y = info.get(b.id)!;
    if (x.varying !== y.varying) return x.varying ? -1 : 1;
    const d = y.num * x.den - x.num * y.den; // descending information
    return d !== 0 ? Math.sign(d) : pos.get(a.id)! - pos.get(b.id)!;
  });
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

/** `train` is for tests only (the CLI's size is 16) */
export type Io = { out?: (s: string) => void; err?: (s: string) => void; now?: () => number; train?: number };

export async function main(argv: string[], io: Io = {}): Promise<number> {
  const out = io.out ?? ((s: string) => { process.stdout.write(s); });
  const err = io.err ?? ((s: string) => { process.stderr.write(s); });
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
