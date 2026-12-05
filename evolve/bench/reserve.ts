// Step 13 (S13-R1): the reserve transform, a pure committed script (fixed before any screening result exists).
//   node evolve/bench/reserve.ts --qualified <file> --tasks <tasks.json> --base <40-hex> --out <file>
// The step 12 build's qualifying-tasks file ({version: 3, benchBase, dropTests, qualifying: [task without split]}) minus every id in
// the current task set, in file order, each `split: 'train'`, on base `--base`; version 3, skipped []. The result is checked with
// parseTaskSet. Every error text is fixed: no task id, task text, check name or rate is ever printed.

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
