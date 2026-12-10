// Evolution step 13 (Task 4, S13-R2): the screening step: chunks of the reserve in the idle tick, its cap, the daily limit, the
// capability flag. The ids here are synthetic (t501..t534); no test reads evolve/bench/reserve.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SCREENING, screeningKnown, screeningState, screeningStep, SCREENING_TEXTS, STEP_SCREENING_REASONS } from './screen.ts';
import { codePins, PINNED, resolvePool, rulesSha256 } from './steps/rules.ts';
import type { StepRules } from '../../shared/contracts/src/evolve-steps.ts';
import { REJUDGE_QUIET_MS } from './rejudge.ts';
import { MISSION_CLAIMABLE, parseTaskSet } from './bench.ts';
import type { BenchTask, BenchTaskSet } from './bench.ts';
import type { HistoryEntry, RunnerEffects } from './loop.ts';
import { POPULATION } from './population.ts';
import type { StepStateAnswer } from './stepcli.ts';

const SECRET = ['sk', 'ant', 'oat01', randomBytes(24).toString('base64url')].join('-');
const BASE = 'b'.repeat(40);
const RBASE = `5630c7c9dd89${'a'.repeat(28)}`;
const NOW = Date.parse('2026-12-05T10:00:00Z');
const DAY = 86_400_000;

const task = (id: string, split: 'train' | 'holdout' = 'train'): BenchTask => ({
  id, missions: [`M-${id.slice(1)}`], request: `Rebuild ${id}.`, revertPatch: `diff --git a/web/src/${id}.ts b/web/src/${id}.ts\n`,
  judgeTests: [`web/scripts/api-${id}.mjs`], judgeFiles: { [`web/scripts/api-${id}.mjs`]: `// judge of ${id}\n` }, hiddenTests: [], split,
});
const RIDS = Array.from({ length: 34 }, (_, i) => `t${501 + i}`);
const SET = (version: 2 | 3 | 4 | 5 = 3): BenchTaskSet => ({ benchBase: BASE, built: 'x', tasks: [task('t1'), task('t2', 'holdout')], skipped: [], dropTests: [], ...(version ? { version } : {}) });
const RESERVE = (base = RBASE, version = 3) => ({ benchBase: base, built: 'r', version, tasks: RIDS.map((id) => task(id)), skipped: [], dropTests: [] });
const SETTINGS = { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false, paused: false, pauseReason: null,
  updatedAt: null, updatedBy: null, selfImproveEnabled: true, benchCyclesPerDay: 1, lastRollbackAt: null };
const ACTIVE = { version: 2, engineerGuidance: 'Read the callers first.', ideaGuidance: 'i' };

type Counts = { tasks: { taskId: string; solved: number; of: number }[]; seconds: number };
type Plan = {
  screening?: boolean;
  reserve?: unknown;
  /** step 14 (S14-R2): reserve-v<k>.json by k (absent: the file is missing) */
  oldReserves?: Record<number, unknown>;
  counts?: () => Counts;
  countsThrows?: string;
  history?: HistoryEntry[];
  active?: typeof ACTIVE | null;
  secrets?: string[];
  /** the Guard's answer: 'error' (a Guard fault: the run ends error), else every judge test passes */
  guard?: 'error';
  /** before the n-th claimable check */
  claimable?: (n: number) => boolean;
  /** bench-end throws (the run's end line is never written; the server row stays running) */
  benchEndThrows?: boolean;
  /** step 15: the step-state answer (absent: stepState is not expected and throws) */
  stepState?: StepStateAnswer;
  /** step 15: the step's runs as the DB holds them (batch null = an unstamped screen run on the base); the fake counts them as bench-task-counts does */
  stepRuns?: StepRun[];
  /** step 15: step-event throws */
  stepEventThrows?: boolean;
};
type StepRun = { batch: 'A' | 'B' | null; secs: number; today?: boolean; results: [string, boolean][] };

function world(plan: Plan = {}) {
  const history: HistoryEntry[] = [...(plan.history ?? [])];
  const logs: string[] = [];
  const calls: string[] = [];
  const prepared: string[] = [];
  const starts: { benchBase: string; purpose: string; strategyVersion: number; split: string; step?: { number: number; rulesSha256: string; batch: string } }[] = [];
  const events: { number: number; fn: string; actor: string; summary: Record<string, unknown>; textMd: string | null }[] = [];
  let now = NOW;
  let checks = 0;
  const reserveTasks = (): BenchTask[] => { try { return parseTaskSet(plan.reserve === undefined ? RESERVE() : plan.reserve).tasks; } catch { return []; } };
  const missions = {
    async halted() { return { halted: false }; },
    async config() { calls.push('config'); return { settings: SETTINGS, revertRequests: [], queuedIdeas: 0, population: true, sequential: true, ...(plan.screening === false ? {} : { screening: true }) }; },
    async claimable() { return { claimable: plan.claimable?.(checks++) ?? (checks++, false) }; },
    async strategyActive() { calls.push('strategyActive'); return plan.active === undefined ? ACTIVE : plan.active; },
    async benchTaskCounts(q: { benchBase: string; purpose: string; step?: { number: number; batch: 'A' | 'B'; includeUnstamped: boolean } }) {
      if (q.step) {
        // step 15: as the server counts (the stamped runs of the batch, plus the unstamped ones when asked; seconds of every stamped run)
        const st = q.step;
        calls.push(`benchTaskCounts:${q.benchBase.slice(0, 12)}:${q.purpose}:${st.batch}:${st.includeUnstamped}`);
        if (plan.countsThrows !== undefined) throw new Error(plan.countsThrows);
        const runs = plan.stepRuns ?? [];
        const per = new Map<string, { solved: number; of: number }>();
        for (const r of runs.filter((x) => x.batch === st.batch || (st.includeUnstamped && x.batch === null))) {
          for (const [id, ok] of r.results) { const c = per.get(id) ?? { solved: 0, of: 0 }; c.of++; if (ok) c.solved++; per.set(id, c); }
        }
        const stamped = runs.filter((x) => x.batch !== null);
        return { tasks: [...per].sort(([a], [b]) => a.localeCompare(b)).map(([taskId, c]) => ({ taskId, ...c })),
          seconds: stamped.reduce((n, r) => n + r.secs, 0), secondsToday: stamped.filter((r) => r.today !== false).reduce((n, r) => n + r.secs, 0) };
      }
      calls.push(`benchTaskCounts:${q.benchBase.slice(0, 12)}:${q.purpose}`);
      if (plan.countsThrows !== undefined) throw new Error(plan.countsThrows);
      return plan.counts?.() ?? { tasks: [], seconds: 0 };
    },
    async stepState() {
      calls.push('stepState');
      if (plan.stepState === undefined) throw new Error('step-state is not expected');
      return structuredClone(plan.stepState);
    },
    async stepEvent(e: (typeof events)[number]) {
      calls.push('stepEvent');
      if (plan.stepEventThrows) throw new Error('step-event failed: t905');
      events.push(e);
      return { ok: true };
    },
    async benchCountToday() { calls.push('benchCountToday'); return 0; },
    async benchStart(b: (typeof starts)[number]) { calls.push('benchStart'); starts.push(b); return { ok: true }; },
    async benchResult() { return { ok: true }; },
    async benchEnd() { calls.push('benchEnd'); if (plan.benchEndThrows) throw new Error('bench-end failed: t503'); return { ok: true }; },
  };
  const fx = {
    missions,
    async secrets() { return plan.secrets ?? [SECRET]; },
    async benchTasks() { return SET(); },
    async benchTasksOld(k: number) { return k === 1 ? { ...SET(), version: undefined } : { ...SET(k as 2 | 3 | 4), benchBase: 'c'.repeat(40) }; },
    async benchReserve() { return plan.reserve === undefined ? RESERVE() : plan.reserve; },
    async benchReserveOld(k: number) { return plan.oldReserves?.[k] ?? null; },
    stopping: () => false,
    async paused() { return null; },
    async approveWaiting() { return null; },
    async quotaPause() { return null; },
    async writeQuotaPause() {},
    async clearQuotaPause() {},
    async readHistory() { return history.map((e) => ({ ...e })); },
    async appendHistory(e: Omit<HistoryEntry, 'at'>) { history.push({ at: new Date(now).toISOString(), ...e }); },
    now: () => now,
    async sleep(ms: number) { now += ms; },
    log(m: string) { logs.push(m); },
    async benchPrepare(o: { run: string; task: string }) { prepared.push(o.task); return { changeDir: `/bench/${o.run}/${o.task}`, sha: 'a'.repeat(40) }; },
    async engineer() { now += 60_000; return { ok: true, report: '{"goal":"x"}', timedOut: false }; },
    async commit() { return 'c'.repeat(40); },
    async diff() { return { text: 'diff --git a/web/src/x.ts b/web/src/x.ts\n--- a/web/src/x.ts\n+++ b/web/src/x.ts\n@@ -1 +1,2 @@\n x\n+export const y = 1;\n', files: [{ path: 'web/src/x.ts', status: 'M' as const }], stat: '' }; },
    async importObjects() {},
    async typecheck() { return { ok: true, ran: true, log: '' }; },
    async benchJudgeCommit() { return 'f'.repeat(40); },
    async setRef() {},
    async deleteRef() {},
    async guardTest(ref: string) {
      if (plan.guard === 'error') return { kind: 'error' as const, text: 'the Guard is down' };
      const t = /-(t\d+)$/.exec(ref)![1];
      return { kind: 'ok' as const, results: new Map(reserveTasks().find((x) => x.id === t)!.judgeTests.map((p) => [p, true])) };
    },
    async benchRemove() {},
  } as unknown as RunnerEffects;
  return { fx, history, logs, calls, prepared, starts, events, advance: (ms: number) => { now += ms; } };
}

/** no reserve id or judge path in any log line or history line but the bench's own (bench.ts writes those: `bench run …`, event bench) */
const noIds = (w: ReturnType<typeof world>) => {
  const out = JSON.stringify([w.logs.filter((l) => !l.startsWith('bench run ') && !l.startsWith('bench: ')), w.history.filter((e) => e.event !== 'bench')]);
  for (const id of RIDS) assert.ok(!out.includes(id), `${id} in a log or line: ${out}`);
  assert.ok(!out.includes('api-t5'), out);
};
const counts = (of: Record<string, number>, seconds = 0): () => Counts => () => ({ tasks: Object.entries(of).map(([taskId, n]) => ({ taskId, solved: 0, of: n })), seconds });
/** the history lines of `n` screen runs that ended `outcome` today (S7-R12) */
const screenRuns = (n: number, outcome: 'stopped' | 'error', reason = 'the Guard is down'): HistoryEntry[] => Array.from({ length: n }, (_, i) => [
  { at: new Date(NOW - (3 - i) * 3_600_000).toISOString(), event: 'bench' as const, run: `b2026120507000${i}-sssss${i}`, outcome: 'start', purpose: 'screen', split: 'train', reason: `8 tasks on ${RBASE.slice(0, 12)}` },
  { at: new Date(NOW - (3 - i) * 3_600_000 + 60_000).toISOString(), event: 'bench' as const, run: `b2026120507000${i}-sssss${i}`, outcome, reason },
]).flat();

test('S13-R2: the constants and the fixed texts', () => {
  assert.deepEqual(SCREENING, { resultsPerTask: 3, chunkMax: 8, capMin: 200 });
  assert.equal(SCREENING_TEXTS.noFlag, 'screening: the live image has no screening (config screening: true is missing)');
  assert.equal(SCREENING_TEXTS.wait, 'screening: waits for tomorrow: 2 screening runs stopped or failed today (S7-R12)');
  assert.equal(POPULATION.stoppedPerPurposePerDay, 2, 'the wait text names the limit');
});

test('S13-R2: a 34-task reserve with no counts → a chunk of the first 8 in file order, run with the active on the reserve base', async () => {
  const w = world();
  assert.deepEqual(await screeningState(w.fx, SET()), { kind: 'open', base: RBASE, chunk: RIDS.slice(0, 8), k: 0, n: 34, seconds: 0 });
  assert.equal(await screeningStep(w.fx, SET()), 'ran');
  assert.deepEqual(w.prepared, RIDS.slice(0, 8));
  assert.deepEqual(w.starts.map((s) => [s.benchBase, s.purpose, s.strategyVersion, s.split]), [[RBASE, 'screen', 2, 'train']]);
  assert.ok(w.calls.includes(`benchTaskCounts:${RBASE.slice(0, 12)}:screen`));
  assert.equal(screeningKnown(w.fx, BASE), null, 'a run is never remembered as none');
  noIds(w);
});

test('S13-R2: the chunk: tasks with fewer than 3 results, the fewest first (ties: file order), at most 8; k = Σ min(of, 3)', async () => {
  // all but 2 at 3 results → a chunk of those 2
  const of: Record<string, number> = Object.fromEntries(RIDS.map((id) => [id, 3]));
  of.t520 = 1; of.t507 = 2;
  const w = world({ counts: counts(of, 600) });
  assert.deepEqual(await screeningState(w.fx, SET()), { kind: 'open', base: RBASE, chunk: ['t520', 't507'], k: 32 * 3 + 1 + 2, n: 34, seconds: 600 });
  assert.equal(await screeningStep(w.fx, SET()), 'ran');
  // runBench runs the chunk's tasks in the reserve's order
  assert.deepEqual(w.prepared, ['t507', 't520']);
  // the fewest first, ties in file order; a count over 3 counts 3; an id outside the reserve counts nothing
  const g = world({ counts: counts({ t501: 2, t502: 1, t503: 5, t999: 3 }) });
  const s = await screeningState(g.fx, SET());
  assert.equal(s.kind, 'open');
  if (s.kind !== 'open') return;
  assert.deepEqual(s.chunk, [...RIDS.slice(3, 11)]);
  assert.equal(s.k, 2 + 1 + 3);
  const h = world({ counts: counts(Object.fromEntries(RIDS.slice(0, 30).map((id) => [id, 1]))) });
  const s2 = await screeningState(h.fx, SET());
  assert.deepEqual(s2.kind === 'open' ? s2.chunk : null, [...RIDS.slice(30), ...RIDS.slice(0, 4)]);
  noIds(w);
});

test('S13-R2: the cap: 12 000 seconds → done and no run; 11 999 → a run; every task at 3 results → done', async () => {
  const w = world({ counts: counts({ t501: 1 }, 12_000) });
  assert.deepEqual(await screeningState(w.fx, SET()), { kind: 'done', base: RBASE, k: 1, n: 34, seconds: 12_000 });
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.deepEqual(w.starts, []);
  assert.equal(screeningKnown(w.fx, BASE), 'none');
  const g = world({ counts: counts({ t501: 1 }, 11_999) });
  assert.equal(await screeningStep(g.fx, SET()), 'ran');
  assert.equal(g.starts.length, 1);
  const all = world({ counts: counts(Object.fromEntries(RIDS.map((id) => [id, 3])), 60) });
  assert.deepEqual(await screeningState(all.fx, SET()), { kind: 'done', base: RBASE, k: 102, n: 34, seconds: 60 });
  assert.equal(await screeningStep(all.fx, SET()), 'none');
  assert.deepEqual(all.starts, []);
  for (const x of [w, g, all]) noIds(x);
});

test('S13-R2: config without screening → off, no CLI count read, one log line a day; the memo holds for the quiet window', async () => {
  const w = world({ screening: false });
  assert.deepEqual(await screeningState(w.fx, SET()), { kind: 'off' });
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.ok(!w.calls.some((c) => c.startsWith('benchTaskCounts')), w.calls.join(','));
  assert.deepEqual(w.starts, []);
  assert.equal(screeningKnown(w.fx, BASE), 'none');
  w.advance(REJUDGE_QUIET_MS - 1);
  assert.equal(screeningKnown(w.fx, BASE), 'none');
  w.advance(1);
  assert.equal(screeningKnown(w.fx, BASE), null);
  // later the same UTC day: no second line; the next day: one more
  w.advance(3_600_000);
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.deepEqual(w.logs, ['screening: the live image has no screening (config screening: true is missing)']);
  w.advance(DAY);
  await screeningStep(w.fx, SET());
  assert.equal(w.logs.length, 2);
  // screeningState itself writes no log (the population CLI line shares it)
  const g = world({ screening: false });
  await screeningState(g.fx, SET());
  assert.deepEqual(g.logs, []);
  assert.deepEqual(w.history, []);
});

test('S13-R2, S14-R3: off when the reserve is not of the set\'s version, missing or unusable, or its base equals the set\'s; no count read, no run', async () => {
  const cases: [string, Plan, BenchTaskSet][] = [
    ['set version 4', {}, SET(4)],
    ['set version 2', {}, SET(2)],
    ['the reserve base equals the set\'s', { reserve: RESERVE(BASE) }, SET()],
    ['no reserve', { reserve: null }, SET()],
    ['an unusable reserve', { reserve: { benchBase: 'nope', tasks: [{ id: 't501' }] } }, SET()],
    ['a reserve of version 2', { reserve: { ...RESERVE(), version: 2 } }, SET()],
  ];
  for (const [name, plan, set] of cases) {
    const w = world(plan);
    assert.deepEqual(await screeningState(w.fx, set), { kind: 'off' }, name);
    assert.equal(await screeningStep(w.fx, set), 'none', name);
    assert.ok(!w.calls.some((c) => c.startsWith('benchTaskCounts')), name);
    assert.deepEqual([w.starts, w.history, w.logs], [[], [], []], name);
    assert.equal(screeningKnown(w.fx, set.benchBase), 'none', name);
  }
});

test('S13-R2 (S7-R12): 2 screen runs errored today → none with one log line a day, and a third tick starts nothing; tomorrow it runs', async () => {
  const w = world({ history: screenRuns(2, 'error') });
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.deepEqual(w.starts, []);
  assert.deepEqual(w.logs, ['screening: waits for tomorrow: 2 screening runs stopped or failed today (S7-R12)']);
  assert.equal(screeningKnown(w.fx, BASE), 'none');
  // one is not enough
  const g = world({ history: screenRuns(1, 'stopped') });
  assert.equal(await screeningStep(g.fx, SET()), 'ran');
  // the next UTC day
  w.advance(DAY);
  assert.equal(await screeningStep(w.fx, SET()), 'ran');
  noIds(w);
});

test('S13-R2 (S10-R7, S11-R2): a stop for a claimable mission or a waiting approve does not count; other purposes keep counting', async () => {
  const claim = screenRuns(2, 'stopped', `before task 2 of 8: ${MISSION_CLAIMABLE}`);
  const w = world({ history: claim });
  assert.equal(await screeningStep(w.fx, SET()), 'ran');
  const { stoppedToday } = await import('./oneoff.ts');
  assert.equal(stoppedToday(claim, 'screen', NOW), 0);
  const asRejudge = claim.map((e) => (e.purpose === 'screen' ? { ...e, purpose: 'rejudge' } : e));
  assert.equal(stoppedToday(asRejudge, 'rejudge', NOW), 2, 'a re-judge run keeps counting every stop');
  const asAA = claim.map((e) => (e.purpose === 'screen' ? { ...e, purpose: 'aa' } : e));
  assert.equal(stoppedToday(asAA, 'aa', NOW), 2);
  const asCycle = claim.map((e) => (e.purpose === 'screen' ? { ...e, purpose: 'cycle' } : e));
  assert.equal(stoppedToday(asCycle, 'cycle', NOW), 0);
});

test('S13-R2: stopped and error runs come back from runBench as the step\'s result (no error text in a log)', async () => {
  // a mission claimable before task 2: the run stops between tasks
  const s = world({ claimable: (n) => n >= 2 });
  assert.equal(await screeningStep(s.fx, SET()), 'stopped');
  assert.equal(s.starts.length, 1);
  assert.equal(screeningKnown(s.fx, BASE), null);
  // a Guard fault: the run ends error
  const e = world({ guard: 'error' });
  assert.equal(await screeningStep(e.fx, SET()), 'error');
  assert.equal(e.starts.length, 1);
  assert.ok(!e.logs.some((l) => l.startsWith('screening') && l.includes('Guard is down')), e.logs.join('\n'));
  assert.equal(screeningKnown(e.fx, BASE), null);
  for (const x of [s, e]) noIds(x);
});

test('S13-R2: a run that fails before it starts (no start line) holds screening for the UTC day: error once, then none; tomorrow it tries again', async () => {
  const w = world({ secrets: [] });
  assert.equal(await screeningStep(w.fx, SET()), 'error');
  assert.deepEqual(w.starts, []);
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.equal(screeningKnown(w.fx, BASE), 'none');
  assert.deepEqual(w.logs.filter((l) => l.startsWith('screening')), [SCREENING_TEXTS.notStarted]);
  w.advance(DAY);
  assert.equal(await screeningStep(w.fx, SET()), 'error');
  assert.equal(w.logs.filter((l) => l.startsWith('screening')).length, 2);
  noIds(w);
});

test('S13-R2: a failing read never throws: none, one fixed log line a day with no error text; no active strategy likewise', async () => {
  const PLANTED = 'bench-task-counts failed: t517 api-t517.mjs "Reserve only phrase"';
  const w = world({ countsThrows: PLANTED });
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.deepEqual(w.logs, [SCREENING_TEXTS.unread]);
  assert.ok(!w.logs.join('\n').includes('t517') && !w.logs.join('\n').includes('Reserve only'));
  assert.deepEqual(w.starts, []);
  // a config that throws, a reserve read that throws
  const c = world();
  (c.fx.missions as unknown as { config: () => Promise<never> }).config = async () => { throw new Error('config: t517'); };
  assert.equal(await screeningStep(c.fx, SET()), 'none');
  assert.deepEqual(c.logs, [SCREENING_TEXTS.unread]);
  await assert.rejects(screeningState(c.fx, SET()));
  // no active strategy
  const n = world({ active: null });
  assert.equal(await screeningStep(n.fx, SET()), 'none');
  assert.deepEqual([n.starts, n.logs], [[], [SCREENING_TEXTS.noActive]]);
  for (const x of [w, c, n]) noIds(x);
  // the fixed texts name nothing
  for (const t of Object.values(SCREENING_TEXTS)) if (typeof t === 'string') assert.ok(!/t\d{3}/.test(t), t);
});

// ---- fix round 1 ----

test('fix round 1: started runs with no end line (bench-end throws) count toward the daily limit: the third step starts nothing and logs the wait once', async () => {
  const w = world({ benchEndThrows: true });
  assert.equal(await screeningStep(w.fx, SET()), 'error');
  assert.equal(await screeningStep(w.fx, SET()), 'error');
  assert.equal(w.starts.length, 2);
  // no end line: stoppedToday alone sees nothing
  const { stoppedToday } = await import('./oneoff.ts');
  assert.equal(stoppedToday(w.history, 'screen', NOW), 0);
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  w.advance(REJUDGE_QUIET_MS);
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.equal(w.starts.length, 2, 'the third step starts nothing');
  assert.deepEqual(w.logs.filter((l) => l.startsWith('screening')), [SCREENING_TEXTS.wait]);
  // the next UTC day it runs again
  w.advance(DAY);
  assert.equal(await screeningStep(w.fx, SET()), 'error');
  assert.equal(w.starts.length, 3);
  noIds(w);
  // a run with its end line is stoppedToday's alone (never counted twice): one stopped run in history + one here → the third still runs
  const g = world({ history: screenRuns(1, 'error'), guard: 'error' });
  assert.equal(await screeningStep(g.fx, SET()), 'error');
  assert.equal(stoppedToday(g.history, 'screen', NOW + 600_000), 2);
  assert.equal(await screeningStep(g.fx, SET()), 'none');
  assert.equal(g.starts.length, 1);
  // a claimable stop with its end line is still not counted (S10-R7)
  // (each run checks before it starts and before each task: a mission claimable before every run's task 2)
  const c = world({ claimable: (n) => n % 3 === 2 });
  assert.equal(await screeningStep(c.fx, SET()), 'stopped');
  assert.equal(await screeningStep(c.fx, SET()), 'stopped');
  assert.equal(await screeningStep(c.fx, SET()), 'stopped');
  assert.equal(c.starts.length, 3);
});

test('fix round 1: a known none asks nothing (no config, no file, no count read) and does not extend the memo; a v4 set with a v3 reserve reads no config', async () => {
  const w = world({ counts: counts({}, 12_000) });
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  const n = w.calls.length;
  let files = 0;
  const fx = w.fx as unknown as Record<string, unknown>;
  for (const k of ['benchReserve', 'benchTasksOld', 'readHistory']) { const f0 = fx[k] as (...a: unknown[]) => unknown; fx[k] = (...a: unknown[]) => { files++; return f0(...a); }; }
  w.advance(REJUDGE_QUIET_MS - 1);
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.deepEqual([w.calls.length, files], [n, 0]);
  // the memo was not extended by the hit
  w.advance(1);
  assert.equal(screeningKnown(w.fx, BASE), null);
  assert.equal(await screeningStep(w.fx, SET()), 'none');
  assert.ok(w.calls.length > n, 'after the window the state is read again');
  // a v4 set with step 13's reserve (version 3): off with no CLI call (step 14, S14-R3: the pairing is read from the files), remembered
  const v = world();
  assert.equal(await screeningStep(v.fx, SET(4)), 'none');
  assert.deepEqual(await screeningState(v.fx, SET(4)), { kind: 'off' });
  assert.deepEqual(v.calls, []);
  assert.equal(screeningKnown(v.fx, BASE), 'none');
});

// ---- step 14 (S14-R3): screening pairs the reserve with its set version (reserve.version === set.version), read before any CLI call ----

const RESERVE_V3 = () => ({ ...RESERVE('c'.repeat(40)), tasks: [task('t941')] });

test('S14-R3: a v4 set with a version-4 reserve on another base (and reserve-v1 of version 3) → open: a chunk of the reserve runs on its base', async () => {
  const w = world({ reserve: RESERVE(RBASE, 4), oldReserves: { 1: RESERVE_V3() } });
  assert.deepEqual(await screeningState(w.fx, SET(4)), { kind: 'open', base: RBASE, chunk: RIDS.slice(0, 8), k: 0, n: 34, seconds: 0 });
  assert.equal(await screeningStep(w.fx, SET(4)), 'ran');
  assert.deepEqual(w.starts.map((s) => [s.benchBase, s.purpose, s.split]), [[RBASE, 'screen', 'train']]);
  assert.deepEqual(w.prepared, RIDS.slice(0, 8));
  noIds(w);
  // the version-4 reserve on the set's own base: off (the base check stays)
  const same = world({ reserve: RESERVE(BASE, 4), oldReserves: { 1: RESERVE_V3() } });
  assert.deepEqual(await screeningState(same.fx, SET(4)), { kind: 'off' });
  assert.ok(!same.calls.some((c) => c.startsWith('benchTaskCounts')), same.calls.join(','));
  // no reserve-v1 beside a version-4 reserve: the files are unusable, off
  const noOld = world({ reserve: RESERVE(RBASE, 4) });
  assert.deepEqual(await screeningState(noOld.fx, SET(4)), { kind: 'off' });
  assert.deepEqual(noOld.calls, []);
});

test('S14-R3: off by version (a v4 set with a version-3 reserve, a v5 set with a version-4 reserve, a v3 set with a version-4 reserve): no CLI call at all, no count read, no run', async () => {
  const cases: [string, Plan, BenchTaskSet][] = [
    ['v4 set, version-3 reserve', { reserve: RESERVE(RBASE, 3) }, SET(4)],
    ['v5 set, version-4 reserve', { reserve: RESERVE(RBASE, 4), oldReserves: { 1: RESERVE_V3() } }, SET(5)],
    ['v3 set, version-4 reserve', { reserve: RESERVE(RBASE, 4), oldReserves: { 1: RESERVE_V3() } }, SET(3)],
  ];
  for (const [name, plan, set] of cases) {
    const w = world(plan);
    assert.deepEqual(await screeningState(w.fx, set), { kind: 'off' }, name);
    assert.equal(await screeningStep(w.fx, set), 'none', name);
    assert.deepEqual(w.calls, [], `${name}: ${w.calls.join(',')}`);
    assert.deepEqual([w.starts, w.history, w.logs], [[], [], []], name);
    assert.equal(screeningKnown(w.fx, set.benchBase), 'none', name);
  }
});

// ---- step 15 (S15-R4, R10): screening under a frozen step's rules (synthetic 9xx ids, a temp tree for the pool and the pins) ----

const SIDS = Array.from({ length: 30 }, (_, i) => `t${901 + i}`);
/** the pool: the reserve minus the excluded set's 4 tasks (t901..t904) → 26 tasks, t905..t930, in this (sorted) order */
const POOL = SIDS.slice(4);
const STEP_RESERVE = () => ({ ...RESERVE(RBASE, 4), tasks: SIDS.map((id) => task(id)) });
const STEP_N = 915;

/** a tree with evolve/bench (the synthetic reserve and set) and every pinned module; the rules and pins frozen from it */
function stepTree(o: { countEarlierScreen?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'screen-step-'));
  mkdirSync(join(root, 'evolve', 'bench'), { recursive: true });
  writeFileSync(join(root, 'evolve', 'bench', 'reserve.json'), JSON.stringify(STEP_RESERVE()));
  writeFileSync(join(root, 'evolve', 'bench', 'tasks.json'), JSON.stringify({ version: 5, benchBase: BASE, tasks: SIDS.slice(0, 4).map((id, i) => ({ id, split: i < 3 ? 'train' : 'holdout' })) }));
  for (const p of PINNED) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), `// ${p}\n`); }
  const rules: StepRules = {
    schema: 1,
    pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: RBASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: '0'.repeat(64), poolCount: 1 },
    screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: o.countEarlierScreen ?? true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
    select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
    calibration: { trainRuns: 16 },
    reviews: { perDay: 3 },
  };
  const pool = resolvePool(rules, root);
  rules.pool.poolSha256 = pool.sha256;
  rules.pool.poolCount = pool.count;
  const sha = rulesSha256(rules);
  const answer = (over: Partial<{ state: 'draft' | 'frozen' | 'closed'; rules: StepRules; codePins: Record<string, string> }> = {}): StepStateAnswer => ({
    step: { number: STEP_N, state: over.state ?? 'frozen', title: 'Step', goal: 'Goal', designMd: '# d', designState: 'published', golive: null },
    rules: { version: 1, rules: over.rules ?? rules, sha256: sha, codePins: over.codePins ?? codePins(root) },
    requests: [],
  });
  return { root, rules, sha, answer, poolCount: pool.count };
}
/** `n` results of each id (solved `s` of them), as one run per result (batch `batch`) */
const results = (batch: 'A' | 'B' | null, o: Record<string, [number, number]>, secs = 60): StepRun[] => {
  const max = Math.max(0, ...Object.values(o).map(([, n]) => n));
  return Array.from({ length: max }, (_, k) => ({ batch, secs, results: Object.entries(o).filter(([, [, n]]) => k < n).map(([id, [s]]) => [id, k < s] as [string, boolean]) }));
};
const allAt = (ids: string[], s: number, n: number): Record<string, [number, number]> => Object.fromEntries(ids.map((id) => [id, [s, n] as [number, number]]));
const stepIdsAbsent = (w: ReturnType<typeof world>) => {
  const out = JSON.stringify([w.logs.filter((l) => !l.startsWith('bench run ') && !l.startsWith('bench: ')), w.history.filter((e) => e.event !== 'bench'), w.events]);
  for (const id of SIDS) assert.ok(!out.includes(id), `an id in a log, a line or an event: ${out.slice(0, 300)}`);
};

test('S15-R4: the pool is 26 tasks; a fresh step opens batch A with the first 8 pool tasks, stamped {number, rulesSha256, batch A}, on the rules\' base', async () => {
  const t = stepTree();
  assert.equal(t.poolCount, 26);
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer() });
  const st = await screeningState(w.fx, SET(5), { steps: true, root: t.root });
  assert.deepEqual(st, { kind: 'step', number: STEP_N, rulesSha256: t.sha, base: RBASE, screening: { kind: 'open', batch: 'A', chunk: POOL.slice(0, 8) }, seconds: 0, secondsToday: 0 });
  assert.equal(await screeningStep(w.fx, SET(5), { steps: true, root: t.root }), 'ran');
  assert.deepEqual(w.prepared, POOL.slice(0, 8));
  assert.deepEqual(w.starts.map((s) => [s.benchBase, s.purpose, s.split, s.step]), [[RBASE, 'screen', 'train', { number: STEP_N, rulesSha256: t.sha, batch: 'A' }]]);
  assert.ok(w.calls.includes(`benchTaskCounts:${RBASE.slice(0, 12)}:screen:A:true`), w.calls.join(','));
  assert.ok(!w.calls.some((c) => c === `benchTaskCounts:${RBASE.slice(0, 12)}:screen`), 'no unfiltered count read');
  assert.deepEqual(w.events, []);
  stepIdsAbsent(w);
});

test('S15-R10: early stop: 6 of 6 the same stops, 5 of 6 goes on to 9; the fewest results first; chunks stay at most 8', async () => {
  const t = stepTree();
  const at9 = allAt(POOL, 4, 9);
  const plan = (o: Record<string, [number, number]>) => world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: results('A', { ...at9, ...o }) });
  const chunk = async (w: ReturnType<typeof world>) => { const s = await screeningState(w.fx, SET(5), { steps: true, root: t.root }); return s.kind === 'step' ? s.screening : null; };
  // all solved at 6, all failed at 6: stopped; 5 of 6: open
  assert.deepEqual(await chunk(plan({ t905: [6, 6], t906: [0, 6], t907: [5, 6] })), { kind: 'open', batch: 'A', chunk: ['t907'] });
  // 5 of 8 still open; at 9 it is full (then nothing of A is open)
  assert.deepEqual(await chunk(plan({ t907: [5, 8] })), { kind: 'open', batch: 'A', chunk: ['t907'] });
  // (every task 4 of 9 then: all picked, so batch B opens)
  assert.deepEqual(await chunk(plan({ t907: [5, 9] })), { kind: 'open', batch: 'B', chunk: POOL.slice(0, 8) });
  // the fewest first (ties in pool order), at most 8
  const w = plan({ ...allAt(POOL.slice(0, 12), 1, 4), t930: [0, 3], t920: [1, 5] });
  assert.deepEqual(await chunk(w), { kind: 'open', batch: 'A', chunk: ['t930', ...POOL.slice(0, 7)] });
});

test('S15-R10: the earlier unstamped screen results count for batch A only when countEarlierScreen is set', async () => {
  // 3 unstamped results per task (step 14's) and 3 stamped A results: 6 of 6 the same stops with the earlier ones counted, is open without them
  for (const [earlier, want] of [[true, 'stopped'], [false, 'open']] as const) {
    const t = stepTree({ countEarlierScreen: earlier });
    const runs = [...results(null, allAt(POOL, 3, 3)), ...results('A', allAt(POOL, 3, 3))];
    const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: runs });
    const s = await screeningState(w.fx, SET(5), { steps: true, root: t.root });
    assert.ok(w.calls.includes(`benchTaskCounts:${RBASE.slice(0, 12)}:screen:A:${earlier}`), w.calls.join(','));
    if (want === 'open') assert.deepEqual(s.kind === 'step' ? s.screening : null, { kind: 'open', batch: 'A', chunk: POOL.slice(0, 8) });
    else assert.deepEqual(s.kind === 'step' ? s.screening.kind : null, 'done', 'all stopped at 6 of 6, none picked');
  }
});

test('S15-R10: batch B waits for A, takes only the picked tasks (0.2..0.85) and counts only stamped B runs', async () => {
  const t = stepTree();
  // A: t905 5/9 (0.56 picked), t906 2/9 (0.22 picked), t907 8/9 (0.89 not), t908 open at 5/6, every other task 9/9 (full, rate 1: not picked)
  const a = { ...allAt(POOL, 9, 9), t905: [5, 9], t906: [2, 9], t907: [8, 9] } as Record<string, [number, number]>;
  const wait = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: results('A', { ...a, t908: [5, 6] }) });
  assert.equal(await screeningStep(wait.fx, SET(5), { steps: true, root: t.root }), 'ran');
  assert.deepEqual(wait.starts.map((s) => s.step?.batch), ['A']);
  assert.deepEqual(wait.prepared, ['t908']);
  assert.ok(!wait.calls.some((c) => c.endsWith(':B:false')), 'no B count while A is open');
  // A complete: B is the picked tasks with fewer than 6 B results; unstamped runs and A runs are not B's
  const runs = [...results('A', a), ...results(null, allAt(['t905', 't906'], 1, 6)), ...results('B', { t905: [3, 6], t906: [1, 2] })];
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: runs });
  const s = await screeningState(w.fx, SET(5), { steps: true, root: t.root });
  assert.deepEqual(s.kind === 'step' ? s.screening : null, { kind: 'open', batch: 'B', chunk: ['t906'] });
  assert.ok(w.calls.includes(`benchTaskCounts:${RBASE.slice(0, 12)}:screen:B:false`), w.calls.join(','));
  assert.equal(await screeningStep(w.fx, SET(5), { steps: true, root: t.root }), 'ran');
  assert.deepEqual(w.starts.map((x) => x.step), [{ number: STEP_N, rulesSha256: t.sha, batch: 'B' }]);
  assert.deepEqual(w.prepared, ['t906']);
  // every picked task has 6 B results: done, nothing runs, one fixed line
  const done = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: [...results('A', a), ...results('B', { t905: [3, 6], t906: [1, 6] })] });
  assert.equal(await screeningStep(done.fx, SET(5), { steps: true, root: t.root }), 'none');
  assert.deepEqual([done.starts, done.logs], [[], [SCREENING_TEXTS.stepDone]]);
  for (const x of [wait, w, done]) stepIdsAbsent(x);
});

test('S15-R10: the caps stop new chunks: 600 engineer-minutes over the step\'s stamped runs, 240 in the UTC day', async () => {
  const t = stepTree();
  const run = (runs: StepRun[]) => world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: runs });
  const total = run([{ batch: 'A', secs: 600 * 60, today: false, results: [] }]);
  const s = await screeningState(total.fx, SET(5), { steps: true, root: t.root });
  assert.deepEqual(s.kind === 'step' ? [s.screening.kind, s.seconds, s.secondsToday] : null, ['capped', 36_000, 0]);
  assert.equal(await screeningStep(total.fx, SET(5), { steps: true, root: t.root }), 'none');
  assert.deepEqual([total.starts, total.logs], [[], [SCREENING_TEXTS.stepCapped]]);
  // the B runs count toward the cap too
  const both = run([{ batch: 'A', secs: 300 * 60, today: false, results: [] }, { batch: 'B', secs: 300 * 60, today: false, results: [] }]);
  assert.equal(await screeningStep(both.fx, SET(5), { steps: true, root: t.root }), 'none');
  const under = run([{ batch: 'A', secs: 600 * 60 - 1, today: false, results: [] }]);
  assert.equal(await screeningStep(under.fx, SET(5), { steps: true, root: t.root }), 'ran');
  const day = run([{ batch: 'A', secs: 240 * 60, results: [] }]);
  const d = await screeningState(day.fx, SET(5), { steps: true, root: t.root });
  assert.equal(d.kind === 'step' ? d.screening.kind : null, 'daily-cap');
  assert.equal(await screeningStep(day.fx, SET(5), { steps: true, root: t.root }), 'none');
  assert.deepEqual([day.starts, day.logs], [[], [SCREENING_TEXTS.stepDailyCap]]);
  const dayUnder = run([{ batch: 'A', secs: 240 * 60 - 1, results: [] }]);
  assert.equal(await screeningStep(dayUnder.fx, SET(5), { steps: true, root: t.root }), 'ran');
  // unstamped runs never count toward a cap
  const old = run([{ batch: null, secs: 10_000 * 60, results: [] }]);
  assert.equal(await screeningStep(old.fx, SET(5), { steps: true, root: t.root }), 'ran');
});

test('S15-R2: a pin mismatch runs nothing (no count read) and writes one F2 event a UTC day; empty pins and a pool mismatch likewise', async () => {
  const t = stepTree();
  const pins = codePins(t.root);
  writeFileSync(join(t.root, PINNED[0]), '// changed\n');
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer({ codePins: pins }) });
  const s = await screeningState(w.fx, SET(5), { steps: true, root: t.root });
  assert.deepEqual(s, { kind: 'step', number: STEP_N, rulesSha256: t.sha, base: RBASE, screening: { kind: 'refused', reason: 'pins' }, seconds: null, secondsToday: null });
  assert.equal(await screeningStep(w.fx, SET(5), { steps: true, root: t.root }), 'none');
  w.advance(REJUDGE_QUIET_MS);
  assert.equal(await screeningStep(w.fx, SET(5), { steps: true, root: t.root }), 'none');
  assert.deepEqual(w.events, [{ number: STEP_N, fn: 'F2', actor: 'runner', summary: { refused: 'pins' }, textMd: null }]);
  assert.deepEqual([w.starts, w.logs], [[], [SCREENING_TEXTS.stepPins]]);
  assert.ok(!w.calls.some((c) => c.startsWith('benchTaskCounts')), w.calls.join(','));
  w.advance(DAY);
  await screeningStep(w.fx, SET(5), { steps: true, root: t.root });
  assert.equal(w.events.length, 2, 'the next UTC day: one more');
  // empty pins
  const e = world({ reserve: STEP_RESERVE(), stepState: t.answer({ codePins: {} }) });
  assert.equal(await screeningStep(e.fx, SET(5), { steps: true, root: t.root }), 'none');
  assert.deepEqual(e.events.map((x) => x.summary), [{ refused: 'pins' }]);
  // a pool whose hash differs; a reserve run that is not the pool's (another version)
  const t2 = stepTree();
  const p = world({ reserve: STEP_RESERVE(), stepState: t2.answer({ rules: { ...t2.rules, pool: { ...t2.rules.pool, poolSha256: 'f'.repeat(64) } } }) });
  assert.equal(await screeningStep(p.fx, SET(5), { steps: true, root: t2.root }), 'none');
  assert.deepEqual([p.events.map((x) => x.summary), p.starts, p.logs], [[{ refused: 'pool' }], [], [SCREENING_TEXTS.stepPool]]);
  const r = world({ reserve: { ...STEP_RESERVE(), version: 5 }, stepState: t2.answer() });
  assert.equal(await screeningStep(r.fx, SET(5), { steps: true, root: t2.root }), 'none');
  assert.deepEqual(r.events.map((x) => x.summary), [{ refused: 'pool' }]);
  // a failing event write is tried again at the next read, and never logged with its text
  const f = world({ reserve: STEP_RESERVE(), stepState: t.answer({ codePins: pins }), stepEventThrows: true });
  assert.equal(await screeningStep(f.fx, SET(5), { steps: true, root: t.root }), 'none');
  f.advance(REJUDGE_QUIET_MS);
  await screeningStep(f.fx, SET(5), { steps: true, root: t.root });
  assert.equal(f.calls.filter((c) => c === 'stepEvent').length, 2);
  assert.deepEqual(f.logs, [SCREENING_TEXTS.stepPins]);
  for (const x of [w, e, p, r, f]) stepIdsAbsent(x);
});

test('S15-R4: without a governing step the path is step 14\'s: a v5 set with a version-4 reserve is off; step-state is asked only when the config reports steps', async () => {
  const t = stepTree();
  const v4 = { reserve: RESERVE(RBASE, 4), oldReserves: { 1: RESERVE_V3() } };
  const cases: [string, StepStateAnswer][] = [
    ['no step', { step: null, rules: null, requests: [] }],
    ['a draft', t.answer({ state: 'draft' })],
    ['frozen without rules', { ...t.answer(), rules: null }],
  ];
  for (const [name, answer] of cases) {
    const w = world({ ...v4, stepState: answer });
    assert.deepEqual(await screeningState(w.fx, SET(5), { steps: true, root: t.root }), { kind: 'off' }, name);
    assert.equal(await screeningStep(w.fx, SET(5), { steps: true, root: t.root }), 'none', name);
    assert.deepEqual(w.calls.filter((c) => c !== 'stepState'), [], `${name}: ${w.calls.join(',')}`);
    assert.deepEqual([w.starts, w.events, w.logs], [[], [], []], name);
    // the pairing still opens a v4 set with its version-4 reserve
    const p = world({ ...v4, stepState: answer });
    assert.deepEqual(await screeningState(p.fx, SET(4), { steps: true, root: t.root }), { kind: 'open', base: RBASE, chunk: RIDS.slice(0, 8), k: 0, n: 34, seconds: 0 }, name);
  }
  // a frozen step, but no steps in the config: step-state is never asked (an older image), the v5 set stays off
  const o = world({ ...v4, stepState: t.answer() });
  assert.deepEqual(await screeningState(o.fx, SET(5)), { kind: 'off' });
  assert.equal(await screeningStep(o.fx, SET(5)), 'none');
  assert.deepEqual(o.calls, []);
});

test('S15-R4: a governing step\'s unreadable state is none with the fixed unread line (no error text)', async () => {
  const t = stepTree();
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), countsThrows: 'bench-task-counts failed: t905' });
  assert.equal(await screeningStep(w.fx, SET(5), { steps: true, root: t.root }), 'none');
  assert.deepEqual(w.logs, [SCREENING_TEXTS.unread]);
  // rules that do not parse
  const bad = world({ reserve: STEP_RESERVE(), stepState: t.answer({ rules: { ...t.rules, screening: { ...t.rules.screening, maxResults: 99 } } }) });
  assert.equal(await screeningStep(bad.fx, SET(5), { steps: true, root: t.root }), 'none');
  assert.deepEqual([bad.logs, bad.starts], [[SCREENING_TEXTS.unread], []]);
  for (const x of [w, bad]) stepIdsAbsent(x);
  for (const v of [...Object.values(SCREENING_TEXTS), ...Object.values(STEP_SCREENING_REASONS)]) assert.ok(!/t\d{3}/.test(v), v);
});
