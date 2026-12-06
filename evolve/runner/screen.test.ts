// Evolution step 13 (Task 4, S13-R2): the screening step: chunks of the reserve in the idle tick, its cap, the daily limit, the
// capability flag. The ids here are synthetic (t501..t534); no test reads evolve/bench/reserve.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { SCREENING, screeningKnown, screeningState, screeningStep, SCREENING_TEXTS } from './screen.ts';
import { REJUDGE_QUIET_MS } from './rejudge.ts';
import { MISSION_CLAIMABLE, parseTaskSet } from './bench.ts';
import type { BenchTask, BenchTaskSet } from './bench.ts';
import type { HistoryEntry, RunnerEffects } from './loop.ts';
import { POPULATION } from './population.ts';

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
};

function world(plan: Plan = {}) {
  const history: HistoryEntry[] = [...(plan.history ?? [])];
  const logs: string[] = [];
  const calls: string[] = [];
  const prepared: string[] = [];
  const starts: { benchBase: string; purpose: string; strategyVersion: number; split: string }[] = [];
  let now = NOW;
  let checks = 0;
  const reserveTasks = (): BenchTask[] => { try { return parseTaskSet(plan.reserve === undefined ? RESERVE() : plan.reserve).tasks; } catch { return []; } };
  const missions = {
    async halted() { return { halted: false }; },
    async config() { calls.push('config'); return { settings: SETTINGS, revertRequests: [], queuedIdeas: 0, population: true, sequential: true, ...(plan.screening === false ? {} : { screening: true }) }; },
    async claimable() { return { claimable: plan.claimable?.(checks++) ?? (checks++, false) }; },
    async strategyActive() { calls.push('strategyActive'); return plan.active === undefined ? ACTIVE : plan.active; },
    async benchTaskCounts(q: { benchBase: string; purpose: string }) {
      calls.push(`benchTaskCounts:${q.benchBase.slice(0, 12)}:${q.purpose}`);
      if (plan.countsThrows !== undefined) throw new Error(plan.countsThrows);
      return plan.counts?.() ?? { tasks: [], seconds: 0 };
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
  return { fx, history, logs, calls, prepared, starts, advance: (ms: number) => { now += ms; } };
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

const RESERVE_V3 = () => ({ ...RESERVE('c'.repeat(40)), tasks: [task('t401')] });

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
