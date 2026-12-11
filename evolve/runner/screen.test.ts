// Evolution step 13 (Task 4, S13-R2): the screening step: chunks of the reserve in the idle tick, its cap, the daily limit, the
// capability flag. The ids here are synthetic (t501..t534); no test reads evolve/bench/reserve.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SCREENING, screeningKnown, screeningState, screeningStep, SCREENING_TEXTS, STEP_SCREENING_REASONS } from './screen.ts';
import { codePins, PINNED, resolvePool, rulesSha256 } from './steps/rules.ts';
import type { StepRules } from '../../shared/contracts/src/evolve-steps.ts';
import { REJUDGE_QUIET_MS } from './rejudge.ts';
import { MISSION_CLAIMABLE, parseTaskSet, STEP_CHUNK_TASKS_MAX, STEP_TASK_CEILING_SECONDS } from './bench.ts';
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
  /** the Guard's answer: 'error' (a Guard fault: the run ends error), 'busy' (always busy: waited for), else every judge test passes */
  guard?: 'error' | 'busy';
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
  /** step 15: each engineer call takes this long (default 60 s); `hang` resolves `crashed` at that engineer call (1-based) and never returns (a restart) */
  engineerMs?: number;
  /** step 15 (fix round 2): SIGTERM arrives during this engineer call (1-based): it returns early, cut off, and the runner is stopping */
  sigtermAt?: number;
  /** step 15 (fix round 2): the commit of the engineer's tree throws */
  commitThrows?: boolean;
  /** step 15 (fix round 2): bench-end refuses (the run is not running any more) */
  benchEndRefuses?: boolean;
  /** step 15 (fix round 2): settings over SETTINGS */
  settings?: Record<string, unknown>;
  hang?: { at: number; crashed: () => void };
};
/**
 * a run as the DB holds it: batch null = an unstamped screen run on the base; state done by default; `today` false = started on another UTC day (else
 * `startedAt`, or now); results [task, solved, engineer seconds?]
 */
type StepRun = { id?: string; batch: 'A' | 'B' | null; state?: 'running' | 'done' | 'stopped' | 'error'; secs: number; today?: boolean; startedAt?: number; results: [string, boolean, number?][] };

function world(plan: Plan = {}) {
  const history: HistoryEntry[] = [...(plan.history ?? [])];
  const logs: string[] = [];
  const calls: string[] = [];
  const prepared: string[] = [];
  const starts: { benchBase: string; purpose: string; strategyVersion: number; split: string; step?: { number: number; rulesSha256: string; batch: string } }[] = [];
  const events: { number: number; fn: string; actor: string; summary: Record<string, unknown>; textMd: string | null }[] = [];
  let now = NOW;
  let checks = 0;
  let engineerCalls = 0;
  let stopping = false;
  const ends: { runId: string; state: string; engineerSeconds: number }[] = [];
  const reserveTasks = (): BenchTask[] => { try { return parseTaskSet(plan.reserve === undefined ? RESERVE() : plan.reserve).tasks; } catch { return []; } };
  const missions = {
    async halted() { return { halted: false }; },
    async config() { calls.push('config'); return { settings: { ...SETTINGS, ...(plan.settings ?? {}) }, revertRequests: [], queuedIdeas: 0, population: true, sequential: true, ...(plan.screening === false ? {} : { screening: true }) }; },
    async claimable() { return { claimable: plan.claimable?.(checks++) ?? (checks++, false) }; },
    async strategyActive() { calls.push('strategyActive'); return plan.active === undefined ? ACTIVE : plan.active; },
    async benchTaskCounts(q: { benchBase: string; purpose: string; step?: { number: number; batch: 'A' | 'B'; includeUnstamped: boolean } }) {
      if (q.step) {
        // step 15: as the server counts (the stamped runs of the batch, plus the unstamped ones when asked; seconds of every stamped run)
        const st = q.step;
        calls.push(`benchTaskCounts:${q.benchBase.slice(0, 12)}:${q.purpose}:${st.batch}:${st.includeUnstamped}`);
        if (plan.countsThrows !== undefined) throw new Error(plan.countsThrows);
        assert.ok(st.batch === 'A' || !st.includeUnstamped, 'the server refuses unstamped runs for batch B');
        const runs = plan.stepRuns ?? [];
        const per = new Map<string, { solved: number; of: number }>();
        const ended = (r: StepRun) => (r.state ?? 'done') === 'done' || r.state === 'stopped';
        for (const r of runs.filter((x) => ended(x) && (x.batch === st.batch || (st.includeUnstamped && x.batch === null)))) {
          for (const [id, ok] of r.results) { const c = per.get(id) ?? { solved: 0, of: 0 }; c.of++; if (ok) c.solved++; per.set(id, c); }
        }
        const stamped = runs.filter((x) => x.batch !== null);
        const secsOf = (r: StepRun) => Math.max(r.secs, r.results.reduce((n, x) => n + (x[2] ?? 0), 0));
        const day = (t: number) => new Date(t).toISOString().slice(0, 10);
        const isToday = (r: StepRun) => (r.startedAt !== undefined ? day(r.startedAt) === day(now) : r.today !== false);
        return { tasks: [...per].sort(([a], [b]) => a.localeCompare(b)).map(([taskId, c]) => ({ taskId, ...c })),
          seconds: stamped.reduce((n, r) => n + secsOf(r), 0), secondsToday: stamped.filter(isToday).reduce((n, r) => n + secsOf(r), 0),
          running: stamped.filter((r) => r.state === 'running').map((r) => ({ id: r.id ?? 'b20261205000000-000000', startedAt: new Date(r.startedAt ?? now).toISOString(), seconds: secsOf(r),
            solved: r.results.filter((x) => x[1]).length, total: r.results.length })) };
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
    async benchStart(b: (typeof starts)[number] & { id: string }) {
      calls.push('benchStart'); starts.push(b);
      // step 15: a stamped run becomes a running row of the fake DB
      if (b.step && plan.stepRuns) plan.stepRuns.push({ id: b.id, batch: b.step.batch as 'A' | 'B', state: 'running', secs: 0, startedAt: now, results: [] });
      return { ok: true };
    },
    async benchResult(r: { runId: string; taskId: string; solved: boolean; engineerSeconds: number }) {
      plan.stepRuns?.find((x) => x.id === r.runId)?.results.push([r.taskId, r.solved, r.engineerSeconds]);
      return { ok: true };
    },
    async benchEnd(e: { runId: string; state: 'done' | 'stopped' | 'error'; engineerSeconds: number }) {
      calls.push('benchEnd'); if (plan.benchEndThrows) throw new Error('bench-end failed: t503');
      ends.push({ runId: e.runId, state: e.state, engineerSeconds: e.engineerSeconds });
      if (plan.benchEndRefuses) return { ok: false, refusal: { error: 'run_not_running' } };
      const row = plan.stepRuns?.find((x) => x.id === e.runId);
      if (row) { row.state = e.state === 'done' ? 'done' : e.state === 'stopped' ? 'stopped' : 'error'; row.secs = e.engineerSeconds; }
      return { ok: true };
    },
  };
  const fx = {
    missions,
    async secrets() { return plan.secrets ?? [SECRET]; },
    async benchTasks() { return SET(); },
    async benchTasksOld(k: number) { return k === 1 ? { ...SET(), version: undefined } : { ...SET(k as 2 | 3 | 4), benchBase: 'c'.repeat(40) }; },
    async benchReserve() { return plan.reserve === undefined ? RESERVE() : plan.reserve; },
    async benchReserveOld(k: number) { return plan.oldReserves?.[k] ?? null; },
    stopping: () => stopping,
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
    async engineer() {
      engineerCalls++;
      if (plan.hang && engineerCalls === plan.hang.at) { plan.hang.crashed(); return new Promise(() => {}); }
      if (plan.sigtermAt === engineerCalls) { now += 5_000; stopping = true; return { ok: false, report: null, timedOut: false, error: 'killed' }; }
      now += plan.engineerMs ?? 60_000;
      return { ok: true, report: '{"goal":"x"}', timedOut: false };
    },
    async commit() { if (plan.commitThrows) throw new Error('git commit failed: t905'); return 'c'.repeat(40); },
    async diff() { return { text: 'diff --git a/web/src/x.ts b/web/src/x.ts\n--- a/web/src/x.ts\n+++ b/web/src/x.ts\n@@ -1 +1,2 @@\n x\n+export const y = 1;\n', files: [{ path: 'web/src/x.ts', status: 'M' as const }], stat: '' }; },
    async importObjects() {},
    async typecheck() { return { ok: true, ran: true, log: '' }; },
    async benchJudgeCommit() { return 'f'.repeat(40); },
    async setRef() {},
    async deleteRef() {},
    async guardTest(ref: string) {
      if (plan.guard === 'error') return { kind: 'error' as const, text: 'the Guard is down' };
      if (plan.guard === 'busy') return { kind: 'busy' as const };
      const t = /-(t\d+)$/.exec(ref)![1];
      return { kind: 'ok' as const, results: new Map(reserveTasks().find((x) => x.id === t)!.judgeTests.map((p) => [p, true])) };
    },
    async benchRemove() {},
  } as unknown as RunnerEffects;
  return { fx, history, logs, calls, prepared, starts, events, ends, advance: (ms: number) => { now += ms; }, now: () => now, engineerCalls: () => engineerCalls };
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
/** the per-task engineer cap under SETTINGS (30 engineer-minutes, 45 wall: bench.ts benchCapMs) */
const PER = 30 * 60;
const HOUR = 3_600_000;

/** a tree with evolve/bench (the synthetic reserve and set) and every pinned module; the rules and pins frozen from it; a steps dir */
function stepTree(o: { countEarlierScreen?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'screen-step-'));
  const stepsDir = mkdtempSync(join(tmpdir(), 'screen-steps-'));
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
  const answer = (over: Partial<{ state: 'draft' | 'frozen' | 'closed'; rules: StepRules; codePins: Record<string, string>; sha256: string }> = {}): StepStateAnswer => ({
    step: { number: STEP_N, state: over.state ?? 'frozen', title: 'Step', goal: 'Goal', designMd: '# d', designState: 'published', golive: null },
    rules: { version: 1, rules: over.rules ?? rules, sha256: over.sha256 ?? sha, codePins: over.codePins ?? codePins(root) },
    requests: [],
  });
  return { root, stepsDir, rules, sha, answer, poolCount: pool.count, opts: { steps: true, root, stepsDir } };
}
/** `n` results of each id (solved `s` of them), as one run per result (batch `batch`) */
const results = (batch: 'A' | 'B' | null, o: Record<string, [number, number]>, secs = 0): StepRun[] => {
  const max = Math.max(0, ...Object.values(o).map(([, n]) => n));
  return Array.from({ length: max }, (_, k) => ({ batch, secs, results: Object.entries(o).filter(([, [, n]]) => k < n).map(([id, [s]]) => [id, k < s] as [string, boolean]) }));
};
const allAt = (ids: string[], s: number, n: number): Record<string, [number, number]> => Object.fromEntries(ids.map((id) => [id, [s, n] as [number, number]]));
const stepIdsAbsent = (w: ReturnType<typeof world>) => {
  const out = JSON.stringify([w.logs.filter((l) => !l.startsWith('bench run ') && !l.startsWith('bench: ')), w.history.filter((e) => e.event !== 'bench'), w.events]);
  for (const id of SIDS) assert.ok(!out.includes(id), `an id in a log, a line or an event: ${out.slice(0, 300)}`);
};
const screeningOf = async (w: ReturnType<typeof world>, t: ReturnType<typeof stepTree>) => {
  const s = await screeningState(w.fx, SET(5), t.opts);
  assert.equal(s.kind, 'step');
  return s.kind === 'step' ? s : null as never;
};

test('S15-R4: the pool is 26 tasks; a fresh step opens batch A with the first 8 pool tasks, stamped {number, rulesSha256, batch A}, on the rules\' base', async () => {
  const t = stepTree();
  assert.equal(t.poolCount, 26);
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: [] });
  assert.deepEqual(await screeningState(w.fx, SET(5), t.opts), { kind: 'step', number: STEP_N, rulesSha256: t.sha, base: RBASE, screening: { kind: 'open', batch: 'A', chunk: POOL.slice(0, 8) },
    seconds: 0, secondsToday: 0, capMin: 600, dailyCapMin: 240, orphans: [] });
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'ran');
  assert.deepEqual(w.prepared, POOL.slice(0, 8));
  assert.deepEqual(w.starts.map((s) => [s.benchBase, s.purpose, s.split, s.step]), [[RBASE, 'screen', 'train', { number: STEP_N, rulesSha256: t.sha, batch: 'A' }]]);
  assert.ok(w.calls.includes(`benchTaskCounts:${RBASE.slice(0, 12)}:screen:A:true`), w.calls.join(','));
  assert.ok(!w.calls.some((c) => c === `benchTaskCounts:${RBASE.slice(0, 12)}:screen`), 'no unfiltered count read');
  // the start line carries the run's budget (8 tasks at the per-task cap) for a restart
  assert.deepEqual(w.history.find((e) => e.outcome === 'start')?.stepRun, { number: STEP_N, batch: 'A', tasks: 8, capSeconds: PER });
  assert.deepEqual(w.events, []);
  stepIdsAbsent(w);
});

test('S15-R10: early stop: 6 of 6 the same stops, 5 of 6 goes on to 9; the fewest results first; chunks stay at most 8', async () => {
  const t = stepTree();
  const at9 = allAt(POOL, 4, 9);
  const plan = (o: Record<string, [number, number]>) => world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: results('A', { ...at9, ...o }) });
  const chunk = async (w: ReturnType<typeof world>) => (await screeningOf(w, t)).screening;
  // all solved at 6, all failed at 6: stopped; 5 of 6: open
  assert.deepEqual(await chunk(plan({ t905: [6, 6], t906: [0, 6], t907: [5, 6] })), { kind: 'open', batch: 'A', chunk: ['t907'] });
  // 5 of 8 still open; at 9 it is full (every task 4 of 9 then: all picked, so batch B opens)
  assert.deepEqual(await chunk(plan({ t907: [5, 8] })), { kind: 'open', batch: 'A', chunk: ['t907'] });
  assert.deepEqual(await chunk(plan({ t907: [5, 9] })), { kind: 'open', batch: 'B', chunk: POOL.slice(0, 8) });
  // the fewest first (ties in pool order), at most 8
  const w = plan({ ...allAt(POOL.slice(0, 12), 1, 4), t930: [0, 3], t920: [1, 5] });
  assert.deepEqual(await chunk(w), { kind: 'open', batch: 'A', chunk: ['t930', ...POOL.slice(0, 7)] });
});

test('S15-R10: the earlier unstamped screen results count for batch A only when countEarlierScreen is set', async () => {
  // 3 unstamped results per task (step 14's) and 3 stamped A results: 6 of 6 the same stops with the earlier ones counted, is open without them
  for (const [earlier, want] of [[true, 'done'], [false, 'open']] as const) {
    const t = stepTree({ countEarlierScreen: earlier });
    const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: [...results(null, allAt(POOL, 3, 3)), ...results('A', allAt(POOL, 3, 3))] });
    const s = await screeningOf(w, t);
    assert.ok(w.calls.includes(`benchTaskCounts:${RBASE.slice(0, 12)}:screen:A:${earlier}`), w.calls.join(','));
    if (want === 'open') assert.deepEqual(s.screening, { kind: 'open', batch: 'A', chunk: POOL.slice(0, 8) });
    else assert.equal(s.screening.kind, 'done', 'all stopped at 6 of 6, none picked');
  }
});

test('S15-R10: batch B waits for A, takes only the picked tasks (0.2..0.85) and counts only stamped B runs (it never asks for unstamped ones)', async () => {
  const t = stepTree();
  // A: t905 5/9 (0.56 picked), t906 2/9 (0.22 picked), t907 8/9 (0.89 not), t908 open at 5/6, every other task 9/9 (full, rate 1: not picked)
  const a = { ...allAt(POOL, 9, 9), t905: [5, 9], t906: [2, 9], t907: [8, 9] } as Record<string, [number, number]>;
  const wait = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: results('A', { ...a, t908: [5, 6] }) });
  assert.equal(await screeningStep(wait.fx, SET(5), t.opts), 'ran');
  assert.deepEqual(wait.starts.map((s) => s.step?.batch), ['A']);
  assert.deepEqual(wait.prepared, ['t908']);
  assert.ok(!wait.calls.some((c) => c.includes(':B:')), 'no B count while A is open');
  // A complete: B is the picked tasks with fewer than 6 B results; unstamped runs and A runs are not B's
  const runs = [...results('A', a), ...results(null, allAt(['t905', 't906'], 1, 6)), ...results('B', { t905: [3, 6], t906: [1, 2] })];
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: runs });
  assert.deepEqual((await screeningOf(w, t)).screening, { kind: 'open', batch: 'B', chunk: ['t906'] });
  assert.ok(w.calls.includes(`benchTaskCounts:${RBASE.slice(0, 12)}:screen:B:false`), w.calls.join(','));
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'ran');
  assert.deepEqual(w.starts.map((x) => x.step), [{ number: STEP_N, rulesSha256: t.sha, batch: 'B' }]);
  assert.deepEqual(w.prepared, ['t906']);
  // every picked task has 6 B results: done, nothing runs, one fixed line
  const done = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: [...results('A', a), ...results('B', { t905: [3, 6], t906: [1, 6] })] });
  assert.equal(await screeningStep(done.fx, SET(5), t.opts), 'none');
  assert.deepEqual([done.starts, done.logs], [[], [SCREENING_TEXTS.stepDone]]);
  for (const x of [wait, w, done]) stepIdsAbsent(x);
});

test('fix round 1 (I1): a chunk takes floor(room / per-task cap) tasks, room = the smaller of what is left of 600 and of 240 today; none fits → capped or daily-cap', async () => {
  const t = stepTree();
  const at = async (runs: StepRun[]) => {
    const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: runs });
    return { w, s: await screeningOf(w, t) };
  };
  // room 239 minutes today → 7 tasks at a 30-minute cap
  let r = await at([{ batch: 'A', secs: 60, results: [] }]);
  assert.deepEqual(r.s.screening, { kind: 'open', batch: 'A', chunk: POOL.slice(0, 7) });
  assert.equal(await screeningStep(r.w.fx, SET(5), t.opts), 'ran');
  assert.equal(r.w.prepared.length, 7);
  // room 29 minutes today → none: daily-cap, nothing runs, one line
  r = await at([{ batch: 'A', secs: (240 - 29) * 60, results: [] }]);
  assert.deepEqual(r.s.screening, { kind: 'daily-cap', reason: STEP_SCREENING_REASONS.dailyCap });
  assert.equal(await screeningStep(r.w.fx, SET(5), t.opts), 'none');
  assert.deepEqual([r.w.starts, r.w.logs], [[], [SCREENING_TEXTS.stepDailyCap]]);
  // exactly one task's room today: 1 task
  r = await at([{ batch: 'A', secs: (240 - 30) * 60, results: [] }]);
  assert.deepEqual(r.s.screening, { kind: 'open', batch: 'A', chunk: POOL.slice(0, 1) });
  // the total: 600 * 60 - 1 seconds used on earlier days → capped (not a run); 90 minutes left → 3 tasks
  r = await at([{ batch: 'A', secs: 600 * 60 - 1, today: false, results: [] }]);
  assert.deepEqual(r.s.screening, { kind: 'capped', reason: STEP_SCREENING_REASONS.capped });
  assert.equal(await screeningStep(r.w.fx, SET(5), t.opts), 'none');
  assert.deepEqual([r.w.starts, r.w.logs], [[], [SCREENING_TEXTS.stepCapped]]);
  r = await at([{ batch: 'A', secs: 510 * 60, today: false, results: [] }]);
  assert.deepEqual(r.s.screening, { kind: 'open', batch: 'A', chunk: POOL.slice(0, 3) });
  // A and B both count toward the total; unstamped runs never count toward a cap
  r = await at([{ batch: 'A', secs: 300 * 60, today: false, results: [] }, { batch: 'B', secs: 290 * 60, today: false, results: [] }]);
  assert.equal(r.s.screening.kind, 'capped');
  r = await at([{ batch: null, secs: 10_000 * 60, results: [] }]);
  assert.deepEqual(r.s.screening, { kind: 'open', batch: 'A', chunk: POOL.slice(0, 8) });
  // a stamped run counts as the greater of its row's seconds and its results' (the server's sum): 0 on the row, 211 minutes in its results → room 29
  r = await at([{ batch: 'A', state: 'stopped', secs: 0, results: [['t905', true, 100 * 60], ['t906', false, 111 * 60]] }]);
  assert.equal(r.s.screening.kind, 'daily-cap');
});

test('fix round 1 (I1): a run counts to the UTC day it started: one that started yesterday at 23:50 leaves today\'s cap whole', async () => {
  const t = stepTree();
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: [{ batch: 'A', secs: 240 * 60, startedAt: Date.parse('2026-12-04T23:50:00Z'), results: [] }] });
  const s = await screeningOf(w, t);
  assert.deepEqual([s.seconds, s.secondsToday, s.screening], [240 * 60, 0, { kind: 'open', batch: 'A', chunk: POOL.slice(0, 8) }]);
  // the same run seen the day it started: that day is full
  w.advance(-(NOW - Date.parse('2026-12-04T23:55:00Z')));
  assert.equal((await screeningOf(w, t)).screening.kind, 'daily-cap');
});

test('fix round 1 (C1): a stamped run a restart left running counts at its full budget, blocks new chunks and is ended stopped at that budget', async () => {
  const t = stepTree();
  const RUN = 'b20261205080000-aaaaaa';
  // its start line (5 tasks at the 30-minute cap) and 2 recorded results (2 x 20 minutes); started at 08:00, before this process first read (10:00)
  const start: HistoryEntry = { at: '2026-12-05T08:00:00.000Z', event: 'bench', run: RUN, outcome: 'start', purpose: 'screen', split: 'train', reason: `5 tasks on ${RBASE.slice(0, 12)}`,
    stepRun: { number: STEP_N, batch: 'A', tasks: 5, capSeconds: PER } };
  const db: StepRun[] = [{ id: RUN, batch: 'A', state: 'running', secs: 0, startedAt: Date.parse('2026-12-05T08:00:00Z'), results: [['t905', true, 1200], ['t906', false, 1200]] }];
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db, history: [start] });
  const s = await screeningOf(w, t);
  assert.deepEqual([s.screening, s.seconds, s.secondsToday, s.orphans], [{ kind: 'busy', reason: STEP_SCREENING_REASONS.busy }, 5 * PER, 5 * PER,
    [{ id: RUN, solved: 1, total: 2, budget: 5 * PER }]]);
  assert.deepEqual(w.history.length, 1, 'screeningState writes nothing');
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
  assert.deepEqual(w.starts, [], 'no new chunk while it runs');
  assert.deepEqual([db[0].state, db[0].secs], ['stopped', 5 * PER]);
  const end = w.history.at(-1)!;
  assert.deepEqual([end.run, end.outcome, end.seconds], [RUN, 'stopped', 5 * PER]);
  assert.ok(w.logs.includes(SCREENING_TEXTS.stepBusy), w.logs.join('\n'));
  // the next read: ended, counted at its budget (150 minutes today: room 90 → 3 tasks); its 2 recorded results count now (the fewest first)
  w.advance(REJUDGE_QUIET_MS);
  assert.deepEqual((await screeningOf(w, t)).screening, { kind: 'open', batch: 'A', chunk: ['t907', 't908', 't909'] });
  stepIdsAbsent(w);
});

test('fix round 1 (C1): a running run of this process (after its first read, within twice its budget) blocks but is not ended; past that it is; no start line counts 8 tasks', async () => {
  const t = stepTree();
  const db: StepRun[] = [];
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db });
  assert.equal((await screeningOf(w, t)).screening.kind, 'open'); // the first read
  w.advance(60_000);
  const RUN = 'b20261205100100-bbbbbb';
  db.push({ id: RUN, batch: 'A', state: 'running', secs: 0, startedAt: w.now(), results: [] });
  let s = await screeningOf(w, t);
  // no start line in this history: 8 tasks at today's cap
  assert.deepEqual([s.screening.kind, s.seconds, s.orphans], ['busy', 8 * PER, []]);
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
  assert.deepEqual([db[0].state, w.starts], ['running', []]);
  // older than twice its budget: left behind, ended
  w.advance(2 * 8 * PER * 1000 + REJUDGE_QUIET_MS);
  s = await screeningOf(w, t);
  assert.deepEqual(s.orphans.map((o) => o.id), [RUN]);
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
  assert.deepEqual([db[0].state, db[0].secs], ['stopped', 8 * PER]);
});

test('fix round 1 (C1): the startup sweep ends a stamped run at its budget too (closeLeftoverBenchRuns)', async () => {
  const { closeLeftoverBenchRuns } = await import('./bench.ts');
  const RUN = 'b20261205080000-cccccc';
  const db: StepRun[] = [{ id: RUN, batch: 'B', state: 'running', secs: 0, startedAt: Date.parse('2026-12-05T08:00:00Z'), results: [] }];
  const w = world({ stepRuns: db, history: [
    { at: '2026-12-05T08:00:00.000Z', event: 'bench', run: RUN, outcome: 'start', purpose: 'screen', split: 'train', reason: 'x', stepRun: { number: STEP_N, batch: 'B', tasks: 3, capSeconds: PER } },
    { at: '2026-12-05T08:30:00.000Z', event: 'bench', run: RUN, task: 't905', outcome: 'solved', seconds: 1700 },
    // an unstamped run keeps what its lines recorded
    { at: '2026-12-05T08:00:00.000Z', event: 'bench', run: 'b20261205080000-dddddd', outcome: 'start', purpose: 'screen', split: 'train', reason: 'x' },
    { at: '2026-12-05T08:30:00.000Z', event: 'bench', run: 'b20261205080000-dddddd', task: 't501', outcome: 'solved', seconds: 1700 },
  ] });
  assert.deepEqual(await closeLeftoverBenchRuns(w.fx), [RUN, 'b20261205080000-dddddd']);
  assert.deepEqual([db[0].state, db[0].secs], ['stopped', 3 * PER]);
  assert.deepEqual(w.history.filter((e) => e.outcome === 'stopped').map((e) => [e.run, e.seconds]), [[RUN, 3 * PER], ['b20261205080000-dddddd', 1700]]);
});

test('fix round 1 (C1): a restart loop (every chunk cut off by a restart, with and without the startup sweep) never goes past either cap', async () => {
  const { closeLeftoverBenchRuns } = await import('./bench.ts');
  const t = stepTree();
  const db: StepRun[] = [];
  let history: HistoryEntry[] = [];
  let spent = 0; // engineer seconds really used (a cut-off task at its full cap)
  for (let i = 0; i < 40; i++) {
    let crashed!: () => void;
    const crash = new Promise<'crashed'>((r) => { crashed = () => r('crashed'); });
    const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db, history, engineerMs: PER * 1000, hang: { at: 3, crashed } });
    w.advance(i * 5 * HOUR);
    if (i % 2 === 0) await closeLeftoverBenchRuns(w.fx);
    for (let k = 0; k < 3; k++) {
      const r = await Promise.race([screeningStep(w.fx, SET(5), t.opts), crash]);
      if (r === 'crashed') break;
      w.advance(REJUDGE_QUIET_MS);
    }
    spent += w.engineerCalls() * PER;
    history = w.history;
  }
  const secsOf = (r: StepRun) => Math.max(r.secs, r.results.reduce((n, x) => n + (x[2] ?? 0), 0));
  const charged = db.reduce((n, r) => n + secsOf(r), 0);
  const perDay = new Map<string, number>();
  for (const r of db) { const d = new Date(r.startedAt!).toISOString().slice(0, 10); perDay.set(d, (perDay.get(d) ?? 0) + secsOf(r)); }
  assert.ok(db.length >= 3, `chunks started: ${db.length}`);
  assert.ok(db.every((r) => r.state === 'stopped'), 'every cut-off run was ended');
  assert.ok(spent <= charged, `spent ${spent} > charged ${charged}`);
  assert.ok(charged <= 600 * 60, `charged ${charged}`);
  for (const [d, n] of perDay) assert.ok(n <= 240 * 60, `${d}: ${n}`);
  assert.equal(charged, 600 * 60, 'the loop used the whole total cap, no more');
});

test('S15-R2: a pin, pool or rules-hash mismatch runs nothing (no count read) and writes one F2 event a UTC day, kept on disk across a restart', async () => {
  const t = stepTree();
  const pins = codePins(t.root);
  writeFileSync(join(t.root, PINNED[0]), '// changed\n');
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer({ codePins: pins }) });
  assert.deepEqual(await screeningState(w.fx, SET(5), t.opts), { kind: 'step', number: STEP_N, rulesSha256: t.sha, base: RBASE, screening: { kind: 'refused', reason: 'pins' },
    seconds: null, secondsToday: null, capMin: 600, dailyCapMin: 240, orphans: [] });
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
  w.advance(REJUDGE_QUIET_MS);
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
  assert.deepEqual(w.events, [{ number: STEP_N, fn: 'F2', actor: 'runner', summary: { refused: 'pins' }, textMd: null }]);
  assert.deepEqual([w.starts, w.logs], [[], [SCREENING_TEXTS.stepPins]]);
  assert.ok(!w.calls.some((c) => c.startsWith('benchTaskCounts')), w.calls.join(','));
  // the marker: <stepsDir>/<n>/screening-refused-pins, mode 600 in a 700 directory, holding the day
  const marker = join(t.stepsDir, String(STEP_N), 'screening-refused-pins');
  assert.equal(readFileSync(marker, 'utf8'), '2026-12-05\n');
  assert.equal(statSync(marker).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(marker)).mode & 0o777, 0o700);
  // a restart the same day (a new process): no second event
  const again = world({ reserve: STEP_RESERVE(), stepState: t.answer({ codePins: pins }) });
  again.advance(2 * HOUR);
  assert.equal(await screeningStep(again.fx, SET(5), t.opts), 'none');
  assert.deepEqual(again.events, []);
  // the next UTC day: one more
  w.advance(DAY);
  await screeningStep(w.fx, SET(5), t.opts);
  assert.equal(w.events.length, 2);
  assert.equal(readFileSync(marker, 'utf8'), '2026-12-06\n');
  // empty pins
  const e = world({ reserve: STEP_RESERVE(), stepState: t.answer({ codePins: {} }) });
  const te = stepTree();
  assert.equal(await screeningStep(e.fx, SET(5), { ...t.opts, stepsDir: te.stepsDir }), 'none');
  assert.deepEqual(e.events.map((x) => x.summary), [{ refused: 'pins' }]);
  // a pool whose hash differs; a reserve run that is not the pool's (another version)
  const t2 = stepTree();
  const p = world({ reserve: STEP_RESERVE(), stepState: t2.answer({ rules: { ...t2.rules, pool: { ...t2.rules.pool, poolSha256: 'f'.repeat(64) } }, sha256: rulesSha256({ ...t2.rules, pool: { ...t2.rules.pool, poolSha256: 'f'.repeat(64) } }) }) });
  assert.equal(await screeningStep(p.fx, SET(5), t2.opts), 'none');
  assert.deepEqual([p.events.map((x) => x.summary), p.starts, p.logs], [[{ refused: 'pool' }], [], [SCREENING_TEXTS.stepPool]]);
  const t3 = stepTree();
  const r = world({ reserve: { ...STEP_RESERVE(), version: 5 }, stepState: t3.answer() });
  assert.equal(await screeningStep(r.fx, SET(5), t3.opts), 'none');
  assert.deepEqual(r.events.map((x) => x.summary), [{ refused: 'pool' }]);
  // M4: rules that do not hash to the frozen sha256 (the stamp) are refused before anything is read
  const t4 = stepTree();
  const h = world({ reserve: STEP_RESERVE(), stepState: t4.answer({ sha256: 'e'.repeat(64) }) });
  assert.deepEqual((await screeningOf(h, t4)).screening, { kind: 'refused', reason: 'rules' });
  assert.equal(await screeningStep(h.fx, SET(5), t4.opts), 'none');
  assert.deepEqual([h.events.map((x) => x.summary), h.starts, h.logs], [[{ refused: 'rules' }], [], [SCREENING_TEXTS.stepRules]]);
  // a failing event write is tried again at the next read, and never logged with its text; no marker is written for it
  const t5 = stepTree();
  writeFileSync(join(t5.root, PINNED[1]), '// changed\n');
  const f = world({ reserve: STEP_RESERVE(), stepState: t5.answer({ codePins: pins }), stepEventThrows: true });
  assert.equal(await screeningStep(f.fx, SET(5), t5.opts), 'none');
  f.advance(REJUDGE_QUIET_MS);
  await screeningStep(f.fx, SET(5), t5.opts);
  assert.equal(f.calls.filter((c) => c === 'stepEvent').length, 2);
  assert.deepEqual(f.logs, [SCREENING_TEXTS.stepPins]);
  assert.ok(!existsSync(join(t5.stepsDir, String(STEP_N), 'screening-refused-pins')));
  for (const x of [w, again, e, p, r, h, f]) stepIdsAbsent(x);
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
    assert.deepEqual(await screeningState(w.fx, SET(5), t.opts), { kind: 'off' }, name);
    assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none', name);
    assert.deepEqual(w.calls.filter((c) => c !== 'stepState'), [], `${name}: ${w.calls.join(',')}`);
    assert.deepEqual([w.starts, w.events, w.logs], [[], [], []], name);
    // the pairing still opens a v4 set with its version-4 reserve
    const p = world({ ...v4, stepState: answer });
    assert.deepEqual(await screeningState(p.fx, SET(4), t.opts), { kind: 'open', base: RBASE, chunk: RIDS.slice(0, 8), k: 0, n: 34, seconds: 0 }, name);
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
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
  assert.deepEqual(w.logs, [SCREENING_TEXTS.unread]);
  // rules that do not parse
  const bad = world({ reserve: STEP_RESERVE(), stepState: t.answer({ rules: { ...t.rules, screening: { ...t.rules.screening, maxResults: 99 } } }) });
  assert.equal(await screeningStep(bad.fx, SET(5), t.opts), 'none');
  assert.deepEqual([bad.logs, bad.starts], [[SCREENING_TEXTS.unread], []]);
  for (const x of [w, bad]) stepIdsAbsent(x);
  for (const v of [...Object.values(SCREENING_TEXTS), ...Object.values(STEP_SCREENING_REASONS)]) assert.ok(!/t\d{3}/.test(v), v);
});

// ---- fix round 2 (N1, N2, N3, N5): a stamped run's task in flight is charged on every exit; the host ceiling sizes and bounds ----

test('fix round 2: the host constants: a chunk holds at most 8 tasks (screen and bench agree), the ceiling is 30 engineer-minutes', () => {
  assert.equal(STEP_CHUNK_TASKS_MAX, SCREENING.chunkMax);
  assert.equal(STEP_TASK_CEILING_SECONDS, PER);
});

test('fix round 2 (N1): a Guard error after a full engineer call charges the measured seconds to a stamped run (bench-end and the end line); a run without step charges nothing (step 14)', async () => {
  const t = stepTree();
  const db: StepRun[] = [];
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db, guard: 'error', engineerMs: 25 * 60_000 });
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'error');
  assert.deepEqual([db[0].state, db[0].secs], ['error', 1500]);
  assert.deepEqual(w.ends.map((e) => [e.state, e.engineerSeconds]), [['error', 1500]]);
  const end = w.history.filter((e) => e.event === 'bench' && e.outcome === 'error' && e.task === undefined);
  assert.deepEqual(end.map((e) => e.seconds), [1500]);
  // the same failure on step 14's unstamped path: nothing charged, as before
  const old = world({ guard: 'error', engineerMs: 25 * 60_000 });
  assert.equal(await screeningStep(old.fx, SET()), 'error');
  assert.deepEqual(old.ends.map((e) => [e.state, e.engineerSeconds]), [['error', 0]]);
});

test('fix round 2 (N1): a stop for a claimable mission while waiting for a busy Guard (exempt from S7-R12) still charges the task\'s measured seconds', async () => {
  const t = stepTree();
  const db: StepRun[] = [];
  // claimable checks: before the run and before task 1 (no), then between the busy Guard's waits (yes)
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db, guard: 'busy', claimable: (n) => n >= 2, engineerMs: 20 * 60_000 });
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'stopped');
  assert.deepEqual([db[0].state, db[0].secs], ['stopped', 1200]);
  assert.ok(String(w.history.at(-1)?.reason).includes(MISSION_CLAIMABLE), 'the stop S7-R12 exempts');
  // the next chunk sees the charge: 20 of 240 minutes today
  w.advance(REJUDGE_QUIET_MS);
  assert.deepEqual([(await screeningOf(w, t)).secondsToday], [1200]);
});

test('fix round 2 (N1): SIGTERM during the engineer call charges the host ceiling; a commit that throws after a full call charges the measured seconds', async () => {
  const t = stepTree();
  const db: StepRun[] = [];
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db, sigtermAt: 1 });
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'stopped');
  assert.deepEqual([db[0].state, db[0].secs], ['stopped', STEP_TASK_CEILING_SECONDS]);
  // without step: as before
  const old = world({ sigtermAt: 1 });
  assert.equal(await screeningStep(old.fx, SET()), 'stopped');
  assert.deepEqual(old.ends.map((e) => e.engineerSeconds), [0]);
  // the second task's commit throws after the first task's result: the first counts once, the second at its measured seconds
  const db2: StepRun[] = [];
  let commits = 0;
  const c = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db2, engineerMs: 10 * 60_000 });
  (c.fx as unknown as { commit: () => Promise<string> }).commit = async () => { if (++commits === 2) throw new Error('git commit failed: t906'); return 'c'.repeat(40); };
  assert.equal(await screeningStep(c.fx, SET(5), t.opts), 'error');
  assert.deepEqual([db2[0].state, db2[0].secs, db2[0].results.length], ['error', 1200, 1]);
  for (const x of [w, c]) stepIdsAbsent(x);
});

test('fix round 2 (N2): the chunk is sized at the host ceiling, not at a lower engineer-minutes setting', async () => {
  const t = stepTree();
  // 10 engineer-minutes in the settings: room 239 would hold 23 tasks at 10 minutes; at the ceiling it holds 7
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: [{ batch: 'A', secs: 60, results: [] }], settings: { engineerMinutes: 10 } });
  assert.deepEqual((await screeningOf(w, t)).screening, { kind: 'open', batch: 'A', chunk: POOL.slice(0, 7) });
  assert.ok(!w.calls.includes('config'), 'the step state reads no settings');
});

test('fix round 2 (N3): a malformed start line is charged at 8 tasks at the ceiling and ended (screening and the startup sweep)', async () => {
  const { closeLeftoverBenchRuns } = await import('./bench.ts');
  const t = stepTree();
  for (const bad of [{ number: STEP_N, batch: 'A', tasks: 'five', capSeconds: PER }, { number: STEP_N, batch: 'A', tasks: 3, capSeconds: Number.NaN },
    { number: STEP_N, batch: 'A', tasks: 0, capSeconds: PER }, { number: STEP_N, batch: 'A', tasks: 3, capSeconds: 99_999 }, { number: STEP_N, batch: 'A', tasks: 9, capSeconds: PER }, null]) {
    const RUN = 'b20261205080000-eeeeee';
    const start = { at: '2026-12-05T08:00:00.000Z', event: 'bench' as const, run: RUN, outcome: 'start', purpose: 'screen', split: 'train', reason: 'x', stepRun: bad as never };
    const db: StepRun[] = [{ id: RUN, batch: 'A', state: 'running', secs: 0, startedAt: Date.parse('2026-12-05T08:00:00Z'), results: [] }];
    const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db, history: [start] });
    const s = await screeningOf(w, t);
    assert.deepEqual([s.screening.kind, s.seconds, s.orphans.map((o) => o.budget)], ['busy', 8 * PER, [8 * PER]], JSON.stringify(bad));
    assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
    assert.deepEqual([db[0].state, db[0].secs], ['stopped', 8 * PER], JSON.stringify(bad));
    // the sweep finds it first
    const db2: StepRun[] = [{ ...db[0], state: 'running', secs: 0 }];
    const sw = world({ stepRuns: db2, history: [start] });
    await closeLeftoverBenchRuns(sw.fx);
    assert.deepEqual([db2[0].state, db2[0].secs], ['stopped', 8 * PER], JSON.stringify(bad));
  }
});

test('fix round 2 (N5): an orphan whose bench-end is refused and whose end line exists gets no second end line', async () => {
  const t = stepTree();
  const RUN = 'b20261205080000-ffffff';
  const db: StepRun[] = [{ id: RUN, batch: 'A', state: 'running', secs: 0, startedAt: Date.parse('2026-12-05T08:00:00Z'), results: [] }];
  const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db, benchEndRefuses: true, history: [
    { at: '2026-12-05T08:00:00.000Z', event: 'bench', run: RUN, outcome: 'start', purpose: 'screen', split: 'train', reason: 'x', stepRun: { number: STEP_N, batch: 'A', tasks: 2, capSeconds: PER } },
  ] });
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
  w.advance(REJUDGE_QUIET_MS);
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
  w.advance(REJUDGE_QUIET_MS);
  assert.equal(await screeningStep(w.fx, SET(5), t.opts), 'none');
  assert.equal(w.ends.length, 3, 'bench-end tried at every busy read');
  assert.equal(w.history.filter((e) => e.run === RUN && e.outcome === 'stopped').length, 1, 'one end line');
  assert.deepEqual(w.starts, []);
});

test('fix round 2 (N1): a loop of restarts and failures (a hang, a Guard error, a SIGTERM; with and without the sweep) never goes past 600 in total or 240 a UTC day', async () => {
  const { closeLeftoverBenchRuns } = await import('./bench.ts');
  const t = stepTree();
  const db: StepRun[] = [];
  let history: HistoryEntry[] = [];
  let spent = 0; // an upper bound of the engineer seconds really used: every engineer call at its full cap
  for (let i = 0; i < 90; i++) {
    let crashed!: () => void;
    const crash = new Promise<'crashed'>((r) => { crashed = () => r('crashed'); });
    const mode = [1, 2, 1, 2, 0][i % 5]; // 0 a hang (a restart), 1 a Guard error after a full call, 2 a SIGTERM during the call
    const w = world({ reserve: STEP_RESERVE(), stepState: t.answer(), stepRuns: db, history, engineerMs: PER * 1000,
      ...(mode === 0 ? { hang: { at: 2, crashed } } : mode === 1 ? { guard: 'error' as const } : { sigtermAt: 1 }) });
    w.advance(i * 5 * HOUR);
    if (i % 2 === 0) await closeLeftoverBenchRuns(w.fx);
    for (let k = 0; k < 3; k++) {
      const r = await Promise.race([screeningStep(w.fx, SET(5), t.opts), crash]);
      if (r === 'crashed') break;
      w.advance(REJUDGE_QUIET_MS);
    }
    spent += w.engineerCalls() * PER;
    history = w.history;
  }
  const secsOf = (r: StepRun) => Math.max(r.secs, r.results.reduce((n, x) => n + (x[2] ?? 0), 0));
  const charged = db.reduce((n, r) => n + secsOf(r), 0);
  const perDay = new Map<string, number>();
  for (const r of db) { const d = new Date(r.startedAt!).toISOString().slice(0, 10); perDay.set(d, (perDay.get(d) ?? 0) + secsOf(r)); }
  // every mode really ran: a Guard error (error, its task at 30 minutes), a SIGTERM (stopped, no result, the ceiling) and a restart (its budget)
  assert.ok(db.some((r) => r.state === 'error' && r.secs === PER), JSON.stringify(db.map((r) => [r.state, r.secs])));
  assert.ok(db.some((r) => r.state === 'stopped' && r.results.length === 0 && r.secs === PER), JSON.stringify(db.map((r) => [r.state, r.secs])));
  assert.ok(db.some((r) => r.state === 'stopped' && r.secs > PER), JSON.stringify(db.map((r) => [r.state, r.secs])));
  assert.ok(db.every((r) => r.state !== 'running'), 'every run was ended');
  assert.ok(spent <= charged, `spent ${spent} > charged ${charged}`);
  assert.ok(charged <= 600 * 60, `charged ${charged}`);
  for (const [d, n] of perDay) assert.ok(n <= 240 * 60, `${d}: ${n}`);
  assert.equal(charged, 600 * 60, 'the loop reached the total cap and stopped there');
});

test('S16-R3: a schema 2 governing step never falls through to the step 14 reserve run: an unpinned build pool is silent (off); a pinned one that fails its checks is refused and runs nothing', async () => {
  const build = { source: 'build', build: { base: BASE, missionFrom: 314, missionTo: 400, excludeCommitted: true, maxCandidates: 200 } };
  const rules2 = (pool: Record<string, unknown>) => ({
    schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA'] }, pool,
    screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 720, dailyCapMin: 240 },
    select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: BASE } }, calibration: { trainRuns: 16 }, reviews: { perDay: 0 },
  });
  // control: with no governing step, this very world (a version 4 set, a version 4 reserve on another base) does run the step 14 reserve
  const ctl = world({ reserve: RESERVE(RBASE, 4), oldReserves: { 1: RESERVE_V3() }, stepState: { step: null, rules: null, requests: [], claimed: [] } });
  assert.equal((await screeningState(ctl.fx, SET(4), { steps: true })).kind, 'open');
  for (const [pool, want] of [[build, 'off'], [{ ...build, poolSha256: 'c'.repeat(64), poolCount: 38, poolFileSha256: 'd'.repeat(64) }, 'refused']] as const) {
    const t = stepTree();
    const answer = t.answer();
    const w = world({ reserve: RESERVE(RBASE, 4), oldReserves: { 1: RESERVE_V3() }, stepState: { ...answer, rules: { ...answer.rules!, rules: rules2(pool) as never } } });
    const state = await screeningState(w.fx, SET(4), t.opts);
    // (the stored sha256 is not the rules' hash here: a pinned step is refused, not run; the full pinned path is in screen16.test.ts)
    assert.equal(want === 'off' ? state.kind : state.kind === 'step' ? state.screening.kind : state.kind, want);
    assert.equal(await screeningStep(w.fx, SET(4), t.opts), 'none');
    assert.deepEqual(w.starts, []);
    assert.deepEqual(w.prepared, []);
  }
});
