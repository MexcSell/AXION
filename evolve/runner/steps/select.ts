// Evolution step 15 (S15-R4, R10): the pure helpers of a step's selection, pinned at the freeze (rules.ts PINNED). Batch A runs each pool task up
// to `maxResults` results, stopping early at `earlyStopSame` results when every one is the same; the pick takes the tasks whose batch A rate lies
// within [pickLow, pickHigh] (inclusive); after batch B, the controller ranks a v6 candidate with v6Candidate. Counts in, ids out: nothing here
// logs, writes or names anything (the callers keep ids in memory; anti-gaming).

import type { StepRules } from '../../../shared/contracts/src/evolve-steps.ts';

/** a task's results so far: s solved of n */
export type TaskCounts = Map<string, { s: number; n: number }>;

/**
 * Batch A's state of each task (in the map's order): `full` at maxResults results or more; `stopped` at earlyStopSame results or more when all are the
 * same (all solved or all failed); `open` otherwise (it needs more results).
 */
export function batchAState(counts: TaskCounts, r: StepRules['screening']): { open: string[]; stopped: string[]; full: string[] } {
  const out = { open: [] as string[], stopped: [] as string[], full: [] as string[] };
  for (const [id, { s, n }] of counts) {
    if (n >= r.maxResults) out.full.push(id);
    else if (n >= r.earlyStopSame && (s === 0 || s === n)) out.stopped.push(id);
    else out.open.push(id);
  }
  return out;
}

/** the picked tasks (in the map's order): at least one result and pickLow <= s/n <= pickHigh, both bounds inclusive */
export function pickA(counts: TaskCounts, r: StepRules['select']): string[] {
  const out: string[] = [];
  for (const [id, { s, n }] of counts) {
    if (n <= 0) continue;
    const rate = s / n;
    if (rate >= r.pickLow && rate <= r.pickHigh) out.push(id);
  }
  return out;
}

/** two distances from 0.5 closer than this are a tie (rates are small fractions: 0.3 and 0.7 must tie) */
const TIE = 1e-9;

/**
 * The v6 candidate's train split (S15-R10): `prev` (v5's train tasks with their rates on v5's first runs) and `confirmed` (the picked tasks with their
 * batch B rates), ranked by |rate - 0.5| (the closest to one half first); ties go to `prev`'s tasks first, then the seeded order (`seedOrder` returns
 * the ids it is given in its seeded order). The first `trainSize` are the train split, with their rates. An id in both lists counts once, as `prev`'s.
 */
export function v6Candidate(prev: { id: string; rate: number }[], confirmed: { id: string; rate: number }[], trainSize: number,
  seedOrder: (ids: string[]) => string[]): { train: string[]; rates: number[] } {
  const seen = new Set<string>();
  const all: { id: string; rate: number; fromPrev: boolean }[] = [];
  for (const [list, fromPrev] of [[prev, true], [confirmed, false]] as const) {
    for (const t of list) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      all.push({ id: t.id, rate: t.rate, fromPrev });
    }
  }
  const order = new Map(seedOrder(all.map((t) => t.id)).map((id, i) => [id, i]));
  const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  const ranked = [...all].sort((a, b) => {
    const d = Math.abs(a.rate - 0.5) - Math.abs(b.rate - 0.5);
    if (Math.abs(d) > TIE) return d;
    if (a.fromPrev !== b.fromPrev) return a.fromPrev ? -1 : 1;
    return rank(a.id) - rank(b.id);
  });
  const top = ranked.slice(0, Math.max(0, trainSize));
  return { train: top.map((t) => t.id), rates: top.map((t) => t.rate) };
}
