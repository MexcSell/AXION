// Evolution step 15 (S15-R4, R10): the pure helpers of a step's selection, pinned at the freeze (rules.ts PINNED). Batch A runs each pool task up
// to `maxResults` results, stopping early at `earlyStopSame` results when every one is the same; the pick takes the tasks whose batch A rate lies
// within [pickLow, pickHigh] (inclusive); after batch B, the controller ranks a v6 candidate with v6Candidate. Counts in, ids out: nothing here
// logs, writes or names anything (the callers keep ids in memory; anti-gaming).

import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AnyStepRules, StepRules, StepRules2 } from '../../../shared/contracts/src/evolve-steps.ts';
import { seededOrder, SPLIT_SEED } from '../../bench/seeded.ts';
import { BAR_SETS, calibrationTable } from '../calibrate.ts';
import type { Calibration, CalibrationRow, SimActive } from '../calibrate.ts';
import { parseTaskSet } from '../bench.ts';
import { runnerPaths } from '../config.ts';
import type { RunnerEffects } from '../loop.ts';
import { parseStepRules } from '../stepcli.ts';
import { checkPins, checkPool, resolveBuildPool, resolvePool, rulesSha256 } from './rules.ts';
import { scrubSummary, stepScrubber } from './scrub.ts';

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

/**
 * S16-R1, R6: a task is screened in batch A once it has at least `earlyStopSame` results (a full task and an early-stopped one both have). A batch A
 * that the total cap ended leaves the others `unscreened`: they are never picked, and batch B never waits for them. One rule for the selection
 * (selectCandidate) and for the plan's end of batch B (screen.ts batchStatus).
 */
export function screenedA(c: { n: number }, r: StepRules['screening']): boolean {
  return c.n >= r.earlyStopSame;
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

// ---- evolution step 16 (S16-R5): the selection as a function ----

/** the mid-rate tasks the v6 candidate needs (S16-R5; the shortage the event reports) */
export const MID_NEEDED = 12;

export type SelectInput = {
  /** the current set's train rates, in the order of its sorted train ids (the CLI's order) */
  currentRates: number[];
  /** each pool task's batch A counts; `of` 0 = not screened */
  batchA: { solved: number; of: number }[];
  /** batch B counts of the tasks that have them, keyed by the task's index in `batchA` */
  batchB: Map<number, { solved: number; of: number }>;
  rules: StepRules2;
  /** reserved for the seeded order: the ids' seed (SPLIT_SEED) */
  seed: number;
  /** the ids the seeded tie-break orders: batch A's tasks and the current set's (default: synthetic ones in index order); never in an output */
  ids?: { batchA?: string[]; current?: string[] };
};
export type SelectSummary = { kind: 'select'; pool: number; aAlways: number; aNever: number; aMid: number; unscreened: number; bConfirmed: number;
  constant: number; plus015aa: number; plus015rj: number; plus030aa: number; plus030rj: number; minus015aa: number; minus015rj: number; ships: boolean; midFound: number; midNeeded: number };

const synth = (prefix: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(6, '0')}`);

/**
 * The step 15 controller's selection and power simulation, pure. Batch A's pick (rate within [pickLow, pickHigh]) and batch B's confirmation (the
 * same band) feed v6Candidate (the current set's tasks with their rates and the confirmed ones with their batch B rates, ranked by |rate - 0.5|, ties:
 * the current set first, then seededOrder(seed)), `trainSize` tasks; the candidate is simulated at the installed bar set (a) against both shapes of the
 * active, with its rates sorted ascending, `calibration.trainRuns` results behind a current task's rate and `batchBResults` behind a confirmed one's.
 * `chosen` = the confirmed tasks that made the candidate (indexes into batchA, in batchA's order); `kept` = the current set's tasks that did (indexes
 * into currentRates). `ships` = the +0.15 pass share reaches `powerBound` on both shapes. No id is read or written here.
 */
export function selectCandidate(i: SelectInput): { summary: SelectSummary; chosen: number[]; kept: number[] } {
  const r = i.rules;
  const S = r.select;
  const aIds = i.ids?.batchA ?? synth('a', i.batchA.length), cIds = i.ids?.current ?? synth('c', i.currentRates.length);
  // only batch A's screened tasks are picked (screenedA: the same rule as batchStatus's end of batch B); the others count as unscreened
  const screened = (t: { of: number }) => screenedA({ n: t.of }, r.screening);
  const counts: TaskCounts = new Map(i.batchA.flatMap((t, k) => (screened(t) ? [[aIds[k]!, { s: t.solved, n: t.of }] as const] : [])));
  const picked = pickA(counts, S);
  const bCounts: TaskCounts = new Map();
  i.batchB.forEach((t, k) => { if (aIds[k] !== undefined) bCounts.set(aIds[k]!, { s: t.solved, n: t.of }); });
  const confirmed = pickA(bCounts, S).filter((id) => picked.includes(id));
  const bRate = (id: string) => { const c = bCounts.get(id)!; return c.s / c.n; };
  const prev = i.currentRates.map((rate, k) => ({ id: cIds[k]!, rate }));
  const order = (ids: string[]) => seededOrder(ids.map((id) => ({ id })), i.seed).map((x) => x.id);
  const cand = v6Candidate(prev, confirmed.map((id) => ({ id, rate: bRate(id) })), S.trainSize, order);
  const confirmedSet = new Set(confirmed);
  const inCand = new Set(cand.train);
  // the candidate's tasks with the results behind each rate, then sorted by rate (the calibration's order); the current set first on equal rates
  const rows = cand.train.map((id, k) => ({ rate: cand.rates[k]!, runs: confirmedSet.has(id) && !cIds.includes(id) ? r.screening.batchBResults : r.calibration.trainRuns, fromB: confirmedSet.has(id) && !cIds.includes(id) }));
  rows.sort((a, b) => a.rate - b.rate || Number(a.fromB) - Number(b.fromB));
  const cal: Calibration = { benchBase: 'b'.repeat(40), runs: r.calibration.trainRuns, rates: rows.map((x) => x.rate), minutesPerTask: 1, runsPerRate: rows.map((x) => x.runs) };
  const table = (active: SimActive): CalibrationRow[] => calibrationTable(cal, { bars: BAR_SETS[0]!, active });
  const at = (rows2: CalibrationRow[], child: string): number => rows2.find((x) => x.child === child)!.pass;
  const aa = table('aa'), rj = table('rejudged');
  const plus015aa = at(aa, '+0.15 per task'), plus015rj = at(rj, '+0.15 per task');
  const summary: SelectSummary = {
    kind: 'select', pool: i.batchA.length,
    aAlways: i.batchA.filter((t) => screened(t) && t.solved === t.of).length,
    aNever: i.batchA.filter((t) => screened(t) && t.solved === 0).length,
    aMid: picked.length, unscreened: i.batchA.filter((t) => !screened(t)).length, bConfirmed: confirmed.length,
    constant: cand.rates.filter((x) => x === 0 || x === 1).length,
    plus015aa, plus015rj, plus030aa: at(aa, '+0.30 per task'), plus030rj: at(rj, '+0.30 per task'),
    minus015aa: at(aa, '-0.15 per task'), minus015rj: at(rj, '-0.15 per task'),
    ships: plus015aa >= S.powerBound && plus015rj >= S.powerBound,
    midFound: confirmed.length, midNeeded: MID_NEEDED,
  };
  const chosen = aIds.map((id, k) => (inCand.has(id) && confirmedSet.has(id) ? k : -1)).filter((k) => k >= 0);
  const kept = cIds.map((id, k) => (inCand.has(id) ? k : -1)).filter((k) => k >= 0);
  return { summary, chosen, kept };
}

/** the fixed texts of the select phase's refusals (no id, no count of a task) */
export const SELECT_REASONS = {
  noStep: 'the step is not the governing step',
  notFrozen: 'the step is not frozen',
  notPlan: 'the step has no schema 2 rules',
  currentSet: 'the installed task set is not the current set of the rules',
  currentRuns: 'fewer complete train runs of the current set than the rules ask',
  currentWidth: 'the runs of the current set do not match its train tasks',
  pool: 'the pool cannot be read',
  eventStored: 'the select event was not stored',
  rules: 'the rules hash differs from the stored version',
  pins: 'a code pin differs from the installed tree',
} as const;

/** where the tree is that the installed task set and the code pins are read from, and where the steps' directories are (the candidate file; tests pass
 *  temp dirs; the tick passes neither). A build pool's file is read through fx.stepPool, as screening reads it */
export type SelectDeps = { root?: string; stepsDir?: string };
const installedRoot = (): string => fileURLToPath(new URL('../../..', import.meta.url));

/**
 * S16-R5, F3 in `mode: 'select'`: reads the step's rules, the installed tasks.json (it must be the rules' `select.currentSet`), the current set's
 * train rates (its first `calibration.trainRuns` complete runs, one rate per train task in sorted id order), batch A's and batch B's counts of the pool,
 * runs `selectCandidate`, writes one F3 event (kind select, aggregates only) and, when it ships, `<step dir>/v6-candidate.json` (the ids, mode 0600,
 * removed again when the event is not stored). A refusal is one event and exit 1. Anti-gaming: ids stay in memory and in the candidate file.
 */
export async function selectPhase(fx: RunnerEffects, n: number, attempt: number, deps: SelectDeps = {}): Promise<number> {
  const root = deps.root ?? installedRoot();
  const stepsDir = deps.stepsDir ?? join(runnerPaths().root, 'steps');
  const tag = `axion-evolve step run F3 select (step ${n}, attempt ${attempt})`;
  const s = await fx.missions.stepState();
  if (!s.step || s.step.number !== n) { console.error(`${tag}: refused: ${SELECT_REASONS.noStep}`); return 1; }
  const scrub = stepScrubber(root, stepsDir);
  const event = async (summary: Record<string, unknown>, textMd: string | null): Promise<boolean> => {
    // the attempt tells the plan which attempt of the select phase this event answers (a retry never takes an earlier attempt's event)
    const checked = scrubSummary({ ...summary, attempt }, scrub);
    if (checked === null) throw new Error('the F3 event summary is not valid');
    return (await fx.missions.stepEvent({ number: n, fn: 'F3', actor: 'runner', summary: checked, textMd: textMd === null ? null : scrub(textMd) })).ok;
  };
  const refuse = async (reason: string): Promise<number> => {
    const stored = await event({ kind: 'select', refused: true, reason }, null);
    console.error(`${tag}: refused: ${reason}${stored ? '' : ' (the event was not stored)'}`);
    return 1;
  };
  if (s.step.state !== 'frozen' || !s.rules) return refuse(SELECT_REASONS.notFrozen);
  const raw = s.rules.rules as unknown;
  if ((raw as { schema?: unknown } | null)?.schema !== 2) return refuse(SELECT_REASONS.notPlan);
  // final review I-2: the checks screening makes, in its order (screen.ts readStepPool), before anything is read: the stored rules parse (the frozen form,
  // else the pinned one: the runner's pin of a build pool) and hash to the stored sha256, and every code pin holds (select.ts and calibrate.ts are pinned
  // because the selection depends on them); then, below, the pool is the pinned one
  let parsed: AnyStepRules;
  try { try { parsed = parseStepRules(raw, 'frozen'); } catch { parsed = parseStepRules(raw, 'pinned'); } } catch { return refuse(SELECT_REASONS.rules); }
  if (parsed.schema !== 2 || rulesSha256(parsed) !== s.rules.sha256) return refuse(SELECT_REASONS.rules);
  const rules: StepRules2 = parsed;
  if (checkPins(s.rules.codePins, root).length > 0) return refuse(SELECT_REASONS.pins);
  const cs = rules.select.currentSet;
  // the installed task set must be the rules' current set; the unreadable file is the same refusal (a fixed text)
  let train: string[];
  try {
    const f = join(root, 'evolve', 'bench', 'tasks.json');
    const set = parseTaskSet(JSON.parse(readFileSync(f, 'utf8')));
    if ((set.version ?? 1) !== cs.version || set.benchBase !== cs.base) return refuse(SELECT_REASONS.currentSet);
    train = set.tasks.filter((t) => t.split === 'train').map((t) => t.id).sort();
  } catch { return refuse(SELECT_REASONS.currentSet); }
  const need = rules.calibration.trainRuns;
  const runs = await fx.missions.stepTrainRuns({ base: cs.base, n: need });
  if (runs.length < need) return refuse(SELECT_REASONS.currentRuns);
  const use = runs.slice(0, need);
  if (use.some((r) => r.solved.length !== train.length) || train.length === 0) return refuse(SELECT_REASONS.currentWidth);
  const currentRates = train.map((_, t) => use.reduce((sum, r) => sum + r.solved[t]!, 0) / need);

  // the pool, read as screening reads it (final review I-2): a build pool's tasks are the step's pool file (fx.stepPool, the all-train task set the build
  // wrote), which must give the pinned ids' hash, count and file hash (resolveBuildPool; an unpinned build pool has no pool yet); a reserve pool's resolve
  // from the committed files to the frozen hash and count (checkPool). Any mismatch, or a file that cannot be read, is the `pool` refusal
  const dir = join(stepsDir, String(n));
  let ids: string[];
  let base: string;
  try {
    if (rules.pool.source === 'build') {
      base = rules.pool.build.base;
      const file = await fx.stepPool(n);
      if (file === null) return refuse(SELECT_REASONS.pool);
      ids = resolveBuildPool(rules, file).ids;
    } else {
      base = rules.pool.benchBase;
      if (checkPool(rules, root) !== 'ok') return refuse(SELECT_REASONS.pool);
      ids = resolvePool(rules as unknown as StepRules, root).ids;
    }
    if (ids.length === 0) return refuse(SELECT_REASONS.pool);
  } catch { return refuse(SELECT_REASONS.pool); }
  const read = async (batch: 'A' | 'B', includeUnstamped: boolean) => {
    const c = await fx.missions.benchTaskCounts({ benchBase: base, purpose: 'screen', step: { number: n, batch, includeUnstamped } });
    return new Map(c.tasks.map((t) => [t.taskId, { solved: t.solved, of: t.of }]));
  };
  const a = await read('A', rules.screening.countEarlierScreen);
  const b = await read('B', false);
  const batchA = ids.map((id) => a.get(id) ?? { solved: 0, of: 0 });
  const batchB = new Map<number, { solved: number; of: number }>();
  ids.forEach((id, k) => { const t = b.get(id); if (t !== undefined && t.of > 0) batchB.set(k, t); });

  const r = selectCandidate({ currentRates, batchA, batchB, rules, seed: SPLIT_SEED, ids: { batchA: ids, current: train } });
  const m = r.summary;
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const text = [
    `Selection (attempt ${attempt}): ${m.pool} pool tasks; batch A: ${m.aAlways} always solved, ${m.aNever} never solved, ${m.aMid} mid, ${m.unscreened} unscreened; batch B confirmed ${m.bConfirmed}.`,
    `Candidate: ${m.constant} constant tasks; mid tasks found ${m.midFound} of ${m.midNeeded} needed.`,
    '',
    '| shape | -0.15 | +0.15 | +0.30 |', '| --- | --- | --- | --- |',
    `| active A/A | ${pct(m.minus015aa)} | ${pct(m.plus015aa)} | ${pct(m.plus030aa)} |`,
    `| active re-judged | ${pct(m.minus015rj)} | ${pct(m.plus015rj)} | ${pct(m.plus030rj)} |`,
    '', m.ships ? 'A v6 candidate waits for its code go-live.' : 'The candidate does not reach the power bound; nothing ships.',
  ].join('\n');

  // no candidate file stays behind without its event
  const file = join(dir, 'v6-candidate.json');
  let stored = false;
  try {
    if (m.ships) {
      const keptIds = [...r.kept.map((k) => train[k]!), ...r.chosen.map((k) => ids[k]!)].sort();
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(file, `${JSON.stringify({ train: keptIds }, null, 2)}\n`, { mode: 0o600 });
      await chmod(file, 0o600);
    }
    stored = await event({ ...m }, text);
  } finally { if (!stored && m.ships) await rm(file, { force: true }); }
  if (!stored) { console.error(`${tag}: ${SELECT_REASONS.eventStored}`); return 1; }
  console.log(`${tag}: ${m.pool} pool tasks, ${m.bConfirmed} confirmed, ${m.constant} constant, ships ${m.ships}`);
  return 0;
}
