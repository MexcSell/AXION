// Evolution step 16 (Task 4, S16-R3, R6, R1 "the screening phases' ends"): screening from a build pool (the step's pool file, a run of source `pool`),
// schema 2 reserve pools, and batchStatus. Synthetic ids only (t921..t932); the pool file and the pins live in temp dirs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { batchStatus, screeningState, screeningStep, SCREENING_TEXTS } from './screen.ts';
import { checkPool, codePins, PINNED, rulesSha256 } from './steps/rules.ts';
import { POOL_CHANGED, POOL_UNUSABLE } from './bench.ts';
import type { BenchTask, BenchTaskSet } from './bench.ts';
import type { HistoryEntry, RunnerEffects } from './loop.ts';
import type { StepStateAnswer } from './stepcli.ts';
import type { StepRules2 } from '../../shared/contracts/src/evolve-steps.ts';

const SECRET = 'sk-ant-oat01-fixture-secret-for-the-redaction-0123456789abcdef';
const PBASE = 'e'.repeat(40);
const SBASE = 'b'.repeat(40);
const RBASE = `5630c7c9dd89${'a'.repeat(28)}`;
const NOW = Date.parse('2026-12-12T10:00:00Z');
const STEP_N = 916;
const PER = 30 * 60;
const IDS = Array.from({ length: 12 }, (_, i) => `t${921 + i}`);
const SETTINGS = { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false, paused: false, pauseReason: null,
  updatedAt: null, updatedBy: null, selfImproveEnabled: true, benchCyclesPerDay: 1, lastRollbackAt: null };
const ACTIVE = { version: 2, engineerGuidance: 'Read the callers first.', ideaGuidance: 'i' };

const task = (id: string, split: 'train' | 'holdout' = 'train'): BenchTask => ({
  id, missions: [`M-${id.slice(1)}`], request: `Rebuild ${id}.`, revertPatch: `diff --git a/web/src/${id}.ts b/web/src/${id}.ts\n`,
  judgeTests: [`web/scripts/api-${id}.mjs`], judgeFiles: { [`web/scripts/api-${id}.mjs`]: `// judge of ${id}\n` }, hiddenTests: [], split,
});
const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const poolSet = (o: { base?: string; ids?: string[]; version?: number; split?: 'train' | 'holdout' } = {}): BenchTaskSet =>
  ({ version: (o.version ?? 3) as 3, benchBase: o.base ?? PBASE, built: 'p', tasks: (o.ids ?? IDS).map((id) => task(id, o.split ?? 'train')), skipped: [], dropTests: ['server/test/x-drop.test.ts'] });
const SET5: BenchTaskSet = { version: 5, benchBase: SBASE, built: 'x', tasks: [task('t911'), task('t912', 'holdout')], skipped: [], dropTests: [] };

type StepRun = { id?: string; batch: 'A' | 'B' | null; state?: 'running' | 'done' | 'stopped' | 'error'; secs: number; today?: boolean; results: [string, boolean, number?][] };
type Plan = {
  /** what fx.stepPool answers (default: the file written by the tree); a function answers per call */
  pool?: (n: number) => { raw: unknown; sha256: string } | null;
  stepState: StepStateAnswer;
  stepRuns?: StepRun[];
  history?: HistoryEntry[];
  reserve?: unknown;
};

function world(plan: Plan) {
  const history: HistoryEntry[] = [...(plan.history ?? [])];
  const logs: string[] = [];
  const calls: string[] = [];
  const prepared: string[] = [];
  const starts: { benchBase: string; purpose: string; split: string; step?: { number: number; rulesSha256: string; batch: string } }[] = [];
  const events: { number: number; fn: string; actor: string; summary: Record<string, unknown>; textMd: string | null }[] = [];
  let now = NOW;
  const missions = {
    async halted() { return { halted: false }; },
    async config() { calls.push('config'); return { settings: SETTINGS, revertRequests: [], queuedIdeas: 0, population: true, sequential: true, screening: true }; },
    async claimable() { return { claimable: false }; },
    async strategyActive() { return ACTIVE; },
    async benchTaskCounts(q: { benchBase: string; purpose: string; step?: { number: number; batch: 'A' | 'B'; includeUnstamped: boolean } }) {
      assert.ok(q.step, 'a step 16 screening always counts by step');
      calls.push(`benchTaskCounts:${q.benchBase.slice(0, 12)}:${q.step.batch}`);
      const runs = plan.stepRuns ?? [];
      const per = new Map<string, { solved: number; of: number }>();
      const ended = (r: StepRun) => (r.state ?? 'done') === 'done' || r.state === 'stopped';
      for (const r of runs.filter((x) => ended(x) && x.batch === q.step!.batch)) {
        for (const [id, ok] of r.results) { const c = per.get(id) ?? { solved: 0, of: 0 }; c.of++; if (ok) c.solved++; per.set(id, c); }
      }
      const stamped = runs.filter((x) => x.batch !== null);
      const secsOf = (r: StepRun) => Math.max(r.secs, r.results.reduce((n, x) => n + (x[2] ?? 0), 0));
      return { tasks: [...per].sort(([a], [b]) => a.localeCompare(b)).map(([taskId, c]) => ({ taskId, ...c })),
        seconds: stamped.reduce((n, r) => n + secsOf(r), 0), secondsToday: stamped.filter((r) => r.today !== false).reduce((n, r) => n + secsOf(r), 0),
        running: stamped.filter((r) => r.state === 'running').map((r) => ({ id: r.id ?? 'b20261212000000-000000', startedAt: new Date(now).toISOString(), seconds: secsOf(r),
          solved: r.results.filter((x) => x[1]).length, total: r.results.length })) };
    },
    async stepState() { calls.push('stepState'); return structuredClone(plan.stepState); },
    async stepEvent(e: (typeof events)[number]) { calls.push('stepEvent'); events.push(e); return { ok: true }; },
    async benchCountToday() { return 0; },
    async benchStart(b: (typeof starts)[number] & { id: string }) { calls.push('benchStart'); starts.push(b); return { ok: true }; },
    async benchResult() { return { ok: true }; },
    async benchEnd() { return { ok: true }; },
  };
  const fx = {
    missions,
    async secrets() { return [SECRET]; },
    async benchTasks() { return SET5; },
    async benchTasksOld() { return null; },
    async benchReserve() { calls.push('benchReserve'); return plan.reserve ?? null; },
    async benchReserveOld() { return null; },
    async stepPool(n: number) { calls.push(`stepPool:${n}`); return plan.pool ? plan.pool(n) : null; },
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
      const t = /-(t\d+)$/.exec(ref)![1];
      return { kind: 'ok' as const, results: new Map(task(t).judgeTests.map((p) => [p, true])) };
    },
    async benchRemove() {},
  } as unknown as RunnerEffects;
  return { fx, history, logs, calls, prepared, starts, events, advance: (ms: number) => { now += ms; } };
}

/** the installed tree (every pinned module; no reserve file), the steps dir, the pool file (bytes), and the rules of a build step: unpinned (version 1) and pinned (version 2) */
function tree(o: { ids?: string[]; countEarlierScreen?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'screen16-'));
  const stepsDir = mkdtempSync(join(tmpdir(), 'screen16-steps-'));
  for (const p of PINNED) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), `// ${p}\n`); }
  const bytes = Buffer.from(`${JSON.stringify(poolSet({ ids: o.ids }), null, 1)}\n`);
  const ids = [...(o.ids ?? IDS)].sort();
  const screening = { maxResults: 9, earlyStopSame: 6, countEarlierScreen: o.countEarlierScreen ?? false, batchBResults: 6, capMin: 600, dailyCapMin: 240 };
  const draft: StepRules2 = {
    schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB'] },
    pool: { source: 'build', build: { base: PBASE, missionFrom: 900, missionTo: 950, excludeCommitted: true, maxCandidates: 50 } },
    screening, select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 8, powerBound: 0.5, currentSet: { version: 5, base: SBASE } }, calibration: { trainRuns: 16 }, reviews: { perDay: 0 },
  };
  const pinned: StepRules2 = structuredClone(draft);
  Object.assign(pinned.pool, { poolSha256: sha256(ids.join('\n')), poolCount: ids.length, poolFileSha256: sha256(bytes) });
  const file = { raw: JSON.parse(bytes.toString('utf8')) as unknown, sha256: sha256(bytes) };
  const answer = (rules: StepRules2 = pinned, over: { sha256?: string; codePins?: Record<string, string> } = {}): StepStateAnswer => ({
    step: { number: STEP_N, state: 'frozen', title: 'Step', goal: 'Goal', designMd: '# d', designState: 'published', golive: null },
    rules: { version: rules === draft ? 1 : 2, rules: rules as never, sha256: over.sha256 ?? rulesSha256(rules), codePins: over.codePins ?? codePins(root) },
    requests: [], claimed: [],
  });
  return { root, stepsDir, bytes, ids, draft, pinned, file, answer, opts: { steps: true, root, stepsDir } };
}
const stepOf = (rules: StepRules2) => ({ number: STEP_N, rules, frozenAt: '2026-12-11T00:00:00.000Z' });
const results = (batch: 'A' | 'B', o: Record<string, [number, number]>, secs = 0): StepRun[] => {
  const max = Math.max(0, ...Object.values(o).map(([, n]) => n));
  return Array.from({ length: max }, (_, k) => ({ batch, secs, results: Object.entries(o).filter(([, [, n]]) => k < n).map(([id, [s]]) => [id, k < s] as [string, boolean]) }));
};
const allAt = (ids: string[], s: number, n: number): Record<string, [number, number]> => Object.fromEntries(ids.map((id) => [id, [s, n] as [number, number]]));
const noIds = (w: ReturnType<typeof world>) => {
  const out = JSON.stringify([w.logs.filter((l) => !l.startsWith('bench run ') && !l.startsWith('bench: ')), w.history.filter((e) => e.event !== 'bench'), w.events]);
  for (const id of IDS) assert.ok(!out.includes(id), `an id in a log, a line or an event: ${out.slice(0, 300)}`);
  assert.ok(!out.includes('api-t92'), out);
};

test('S16-R3: a pinned build step starts a `pool` run: the pool file\'s tasks, on build.base, stamped with the step, the first 8 in sorted order', async () => {
  const t = tree();
  const w = world({ stepState: t.answer(), pool: () => t.file, stepRuns: [] });
  const s = await screeningState(w.fx, SET5, t.opts);
  assert.deepEqual(s, { kind: 'step', number: STEP_N, rulesSha256: rulesSha256(t.pinned), base: PBASE, poolFile: t.file.sha256, capMin: 600, dailyCapMin: 240,
    screening: { kind: 'open', batch: 'A', chunk: t.ids.slice(0, 8) }, seconds: 0, secondsToday: 0, orphans: [] });
  assert.equal(await screeningStep(w.fx, SET5, t.opts), 'ran');
  assert.deepEqual(w.prepared, t.ids.slice(0, 8));
  assert.deepEqual(w.starts.map((x) => [x.benchBase, x.purpose, x.split, x.step]), [[PBASE, 'screen', 'train', { number: STEP_N, rulesSha256: rulesSha256(t.pinned), batch: 'A' }]]);
  // never the reserve, never the step 14 counts (unfiltered by step): the world's benchTaskCounts asserts a step filter on every call
  assert.ok(!w.calls.includes('benchReserve'), w.calls.join(','));
  assert.ok(w.calls.includes('stepPool:916'));
  assert.deepEqual(w.events, []);
  noIds(w);
});

test('S16-R3: a build step that is not pinned yet is silent: off, no pool read, no count, no run, no event; a schema 2 step never takes step 14\'s reserve path', async () => {
  const t = tree();
  // the world holds a version 5 set and a reserve step 14 would screen from: it must stay untouched
  const w = world({ stepState: t.answer(t.draft), pool: () => t.file, stepRuns: [], reserve: { ...poolSet({ base: RBASE }), version: 4 } });
  assert.deepEqual(await screeningState(w.fx, SET5, t.opts), { kind: 'off' });
  assert.equal(await screeningStep(w.fx, SET5, t.opts), 'none');
  assert.deepEqual([w.starts, w.events, w.logs, w.prepared], [[], [], [], []]);
  assert.deepEqual(w.calls.filter((c) => c !== 'stepState'), []);
});

test('S16-R3: the file\'s sha is checked at every chunk: a changed, missing or unreadable pool file is refused (`pool`), runs nothing and writes one F2 event', async () => {
  const t = tree();
  const flipped = { raw: t.file.raw, sha256: 'f'.repeat(64) };
  const other = JSON.parse(JSON.stringify(t.file.raw)) as { tasks: unknown[] };
  other.tasks.pop(); // another file, with its own hash: the pin still differs
  const cases: [string, () => { raw: unknown; sha256: string } | null][] = [
    ['sha differs', () => flipped],
    ['missing', () => null],
    ['other content', () => ({ raw: other, sha256: sha256(JSON.stringify(other)) })],
    ['base differs', () => ({ raw: { ...(t.file.raw as object), benchBase: 'd'.repeat(40) }, sha256: t.file.sha256 })],
    ['not a task set', () => ({ raw: { nope: 1 }, sha256: t.file.sha256 })],
    ['holdout tasks', () => ({ raw: { ...(t.file.raw as object), tasks: (t.file.raw as { tasks: { split: string }[] }).tasks.map((x) => ({ ...x, split: 'holdout' })) }, sha256: t.file.sha256 })],
  ];
  for (const [name, pool] of cases) {
    // (the day's marker of a refusal event is kept in the steps dir: a fresh one for each case)
    const opts = { ...t.opts, stepsDir: mkdtempSync(join(tmpdir(), 'screen16-steps-')) };
    const w = world({ stepState: t.answer(), pool, stepRuns: [] });
    const s = await screeningState(w.fx, SET5, opts);
    assert.equal(s.kind === 'step' && s.screening.kind === 'refused' && s.screening.reason, 'pool', name);
    assert.equal(await screeningStep(w.fx, SET5, opts), 'none', name);
    assert.deepEqual([w.starts, w.prepared], [[], []], name);
    assert.deepEqual(w.events.map((e) => [e.fn, e.actor, e.summary]), [['F2', 'runner', { refused: 'pool' }]], name);
    assert.ok(!w.calls.some((c) => c.startsWith('benchTaskCounts')), `${name}: no count read on a refusal`);
    assert.deepEqual(w.logs, [SCREENING_TEXTS.stepPool], name);
    noIds(w);
  }
  // a stepPool that throws is the same refusal
  const w = world({ stepState: t.answer(), pool: () => { throw new Error('t921 is torn'); } });
  assert.equal(await screeningStep(w.fx, SET5, t.opts), 'none');
  assert.deepEqual(w.starts, []);
  noIds(w);
});

test('final review M8: an IO error reading the pool file waits (no refusal event, nothing runs, read again later); a file that is not JSON still refuses', async () => {
  const t = tree();
  const io = () => { throw Object.assign(new Error('EIO: t921 cannot be read'), { transient: true }); };
  const opts = { ...t.opts, stepsDir: mkdtempSync(join(tmpdir(), 'screen16-steps-')) };
  const w = world({ stepState: t.answer(), pool: io, stepRuns: [] });
  await assert.rejects(() => screeningState(w.fx, SET5, opts), (e: Error) => !e.message.includes('t921'));
  assert.equal(await screeningStep(w.fx, SET5, opts), 'none');
  assert.deepEqual([w.starts, w.prepared, w.events], [[], [], []], 'a wait: no run, no refusal event');
  assert.deepEqual(w.logs, [SCREENING_TEXTS.unread]);
  assert.ok(!w.calls.some((c) => c.startsWith('benchTaskCounts')));
  // the plan's batchStatus rejects too: the plan waits a tick and spends no attempt (plan.ts advance)
  const b = world({ stepState: t.answer(), pool: io, stepRuns: [] });
  await assert.rejects(() => batchStatus(b.fx, stepOf(t.pinned), 'A', t.opts));
  // the next read that works screens again
  const ok = world({ stepState: t.answer(), pool: () => t.file, stepRuns: [] });
  assert.equal(await screeningStep(ok.fx, SET5, opts), 'ran');
  // a throw without the IO mark (the file is not JSON) is the file's content: a refusal, and batchStatus refuses
  const torn = () => { throw new Error('the step pool file is not valid JSON'); };
  const r = world({ stepState: t.answer(), pool: torn, stepRuns: [] });
  const s = await screeningState(r.fx, SET5, { ...t.opts, stepsDir: mkdtempSync(join(tmpdir(), 'screen16-steps-')) });
  assert.equal(s.kind === 'step' && s.screening.kind === 'refused' && s.screening.reason, 'pool');
  const rb = world({ stepState: t.answer(), pool: torn, stepRuns: [] });
  assert.equal((await batchStatus(rb.fx, stepOf(t.pinned), 'A', t.opts)).refused, 'pool');
  noIds(w);
});

test('Task 4 minor: a build step\'s run takes source `pool` and the pinned file hash from the rules', async () => {
  const t = tree();
  const w = world({ stepState: t.answer(), pool: () => t.file, stepRuns: [] });
  const s = await screeningState(w.fx, SET5, t.opts);
  assert.equal(s.kind === 'step' && s.poolFile, (t.pinned.pool as { poolFileSha256: string }).poolFileSha256);
  const before = w.calls.filter((c) => c === 'stepPool:916').length;
  assert.equal(await screeningStep(w.fx, SET5, t.opts), 'ran');
  assert.ok(!w.calls.includes('benchReserve'), 'never the reserve');
  // the step's check and the run's own read (runBench compares it with the pinned hash it was given): two reads
  assert.equal(w.calls.filter((c) => c === 'stepPool:916').length - before, 2);
});

test('S16-R3: a pool file that changes after the screening\'s own check starts nothing (runBench checks the same read that gives it the tasks)', async () => {
  const t = tree();
  let reads = 0;
  // the first read (the screening's check) is the pinned file; every later one is another file
  const w = world({ stepState: t.answer(), stepRuns: [], pool: () => (reads++ === 0 ? t.file : { raw: t.file.raw, sha256: 'f'.repeat(64) }) });
  assert.equal(await screeningStep(w.fx, SET5, t.opts), 'error');
  assert.deepEqual([w.starts, w.prepared], [[], []]);
  assert.equal(reads, 2);
  noIds(w);
});

test('S16-R3: rules hash and code pins are refused for a build pool too (`rules`, `pins`), before the pool is read', async () => {
  const t = tree();
  for (const [reason, answer] of [['rules', t.answer(t.pinned, { sha256: '0'.repeat(64) })], ['pins', t.answer(t.pinned, { codePins: { ...codePins(t.root), [PINNED[0]]: '1'.repeat(40) } })]] as const) {
    const opts = { ...t.opts, stepsDir: mkdtempSync(join(tmpdir(), 'screen16-steps-')) };
    const w = world({ stepState: answer, pool: () => t.file, stepRuns: [] });
    const s = await screeningState(w.fx, SET5, opts);
    assert.equal(s.kind === 'step' && s.screening.kind === 'refused' && s.screening.reason, reason);
    assert.ok(!w.calls.includes('stepPool:916'), 'no pool read before the hash and the pins agree');
    assert.equal(await screeningStep(w.fx, SET5, opts), 'none');
    assert.deepEqual(w.events.map((e) => e.summary), [{ refused: reason }]);
  }
});

test('S16-R3: the caps and batch B are the rules\': a pool run on batch B counts only stamped B results (unstamped runs never count: countEarlierScreen is false)', async () => {
  const t = tree();
  const picked = t.ids.slice(0, 3);
  const a = { ...allAt(t.ids, 9, 9), ...allAt(picked, 4, 9) };
  const w = world({ stepState: t.answer(), pool: () => t.file, stepRuns: [...results('A', a), { batch: null, secs: 99_999, results: [] }] });
  const s = await screeningState(w.fx, SET5, t.opts);
  assert.equal(s.kind === 'step' && s.screening.kind, 'open');
  assert.deepEqual(s.kind === 'step' && s.screening.kind === 'open' ? [s.screening.batch, s.screening.chunk] : null, ['B', picked]);
  assert.equal(await screeningStep(w.fx, SET5, t.opts), 'ran');
  assert.deepEqual(w.starts.map((x) => x.step?.batch), ['B']);
  assert.ok(w.calls.includes(`benchTaskCounts:${PBASE.slice(0, 12)}:A`) && w.calls.includes(`benchTaskCounts:${PBASE.slice(0, 12)}:B`), w.calls.join(','));
});

test('S16-R3: a schema 2 step with a reserve pool screens like step 15\'s (from the reserve, stamped, source reserve)', async () => {
  const t = tree();
  const R = Array.from({ length: 10 }, (_, i) => `t${941 + i}`);
  mkdirSync(join(t.root, 'evolve', 'bench'), { recursive: true });
  writeFileSync(join(t.root, 'evolve', 'bench', 'reserve.json'), JSON.stringify({ version: 4, benchBase: RBASE, built: 'r', tasks: R.map((id) => task(id)), skipped: [], dropTests: [] }));
  writeFileSync(join(t.root, 'evolve', 'bench', 'tasks.json'), JSON.stringify({ version: 5, benchBase: SBASE, tasks: [{ id: 't941', split: 'train' }, { id: 't942', split: 'holdout' }] }));
  const rules: StepRules2 = { ...structuredClone(t.draft), plan: { kind: 'measure', phases: ['batchA'] },
    pool: { source: 'reserve', reserveFile: 'reserve.json', reserveVersion: 4, benchBase: RBASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: '0'.repeat(64), poolCount: 8 } };
  const ids = R.slice(2);
  Object.assign(rules.pool, { poolSha256: sha256(ids.join('\n')), poolCount: 8 });
  assert.equal(checkPool(rules, t.root), 'ok');
  const w = world({ stepState: t.answer(rules), reserve: { version: 4, benchBase: RBASE, built: 'r', tasks: R.map((id) => task(id)), skipped: [], dropTests: [] }, stepRuns: [] });
  const s = await screeningState(w.fx, SET5, t.opts);
  assert.deepEqual(s.kind === 'step' ? [s.base, s.poolFile, s.screening] : null, [RBASE, undefined, { kind: 'open', batch: 'A', chunk: ids }]);
  assert.equal(await screeningStep(w.fx, SET5, t.opts), 'ran');
  assert.deepEqual(w.starts.map((x) => [x.benchBase, x.step?.batch]), [[RBASE, 'A']]);
  assert.ok(!w.calls.some((c) => c.startsWith('stepPool')), 'a reserve pool never reads the step pool file');
});

test('S16-R3 (bench): a pool run needs the screen purpose, the step stamp and the pins; its texts are fixed', async () => {
  const { runBench } = await import('./bench.ts');
  const t = tree();
  const w = world({ stepState: t.answer(), pool: () => t.file, stepRuns: [] });
  const base = { strategy: { version: 2, engineerGuidance: 'g' }, split: 'train' as const };
  const stamp = { number: STEP_N, rulesSha256: 'a'.repeat(64), batch: 'A' as const };
  const pins = { fileSha256: t.file.sha256, base: PBASE };
  const texts = [
    await runBench(w.fx, { ...base, purpose: 'cycle', source: 'pool', step: stamp, pool: pins }),
    await runBench(w.fx, { ...base, purpose: 'screen', source: 'pool', tasks: [IDS[0]], pool: pins }),
    await runBench(w.fx, { ...base, purpose: 'screen', source: 'pool', tasks: [IDS[0]], step: stamp }),
    await runBench(w.fx, { ...base, purpose: 'screen', source: 'pool', tasks: [IDS[0]], step: stamp, pool: { ...pins, fileSha256: 'f'.repeat(64) } }),
    await runBench(w.fx, { ...base, purpose: 'screen', source: 'pool', tasks: [IDS[0]], step: stamp, pool: { ...pins, base: SBASE } }),
    await runBench(w.fx, { ...base, purpose: 'screen', source: 'pool', tasks: ['t999'], step: stamp, pool: pins }),
  ];
  assert.ok(texts.every((x) => x.kind === 'error'));
  const msg = texts.map((x) => (x.kind === 'error' ? x.text : ''));
  assert.equal(msg[3], POOL_CHANGED);
  assert.equal(msg[4], POOL_CHANGED);
  assert.equal(msg[5], 'the task subset names a task that is not in the train split');
  const gone = world({ stepState: t.answer(), pool: () => null });
  const none = await runBench(gone.fx, { ...base, purpose: 'screen', source: 'pool', tasks: [IDS[0]], step: stamp, pool: pins });
  assert.deepEqual(none, { kind: 'error', text: POOL_UNUSABLE });
  assert.deepEqual([w.starts, gone.starts], [[], []]);
});

// ---- batchStatus (S16-R1, R6) ----

test('batchStatus A: done when every task is full or stopped early; running while any task is open', async () => {
  const t = tree();
  const at = (a: Record<string, [number, number]>, extra: StepRun[] = []) => world({ stepState: t.answer(), pool: () => t.file, stepRuns: [...results('A', a), ...extra] });
  // 6 of 6 the same stops early; 9 results is full
  const full: Record<string, [number, number]> = { ...allAt(t.ids.slice(0, 4), 6, 6), ...allAt(t.ids.slice(4, 8), 0, 6), ...allAt(t.ids.slice(8), 4, 9) };
  assert.deepEqual(await batchStatus(at(full).fx, stepOf(t.pinned), 'A', t.opts), { batch: 'A', done: true, capped: false, waiting: null, unscreened: 0, refused: null });
  // 5 of 6 (not all the same) goes on: open
  const open = { ...full, [t.ids[0]]: [5, 6] as [number, number] };
  assert.deepEqual(await batchStatus(at(open).fx, stepOf(t.pinned), 'A', t.opts), { batch: 'A', done: false, capped: false, waiting: null, unscreened: 0, refused: null });
  // a fresh step: running
  assert.equal((await batchStatus(at({}).fx, stepOf(t.pinned), 'A', t.opts)).done, false);
  // a stamped run still running: not done, not capped (its full budget is charged, but the phase is simply running)
  const busy = at(open, [{ id: 'b20261212090000-aaaaaa', batch: 'A', state: 'running', secs: 0, results: [] }]);
  assert.deepEqual(await batchStatus(busy.fx, stepOf(t.pinned), 'A', t.opts), { batch: 'A', done: false, capped: false, waiting: null, unscreened: 0, refused: null });
});

test('batchStatus A: the total cap used ends the batch done with capped and the unscreened count (tasks under the early-stop size); the daily cap and the stop limit are waits', async () => {
  const t = tree();
  // 4 tasks at 3 results (unscreened), 2 at 7 (open but not short), the rest full
  const a = { ...allAt(t.ids.slice(0, 4), 2, 3), ...allAt(t.ids.slice(4, 6), 4, 7), ...allAt(t.ids.slice(6), 4, 9) };
  const run = (secs: number, today: boolean, history: HistoryEntry[] = []) =>
    world({ stepState: t.answer(), pool: () => t.file, history, stepRuns: [...results('A', a), { batch: 'A', secs, today, results: [] }] });
  const capped = await batchStatus(run(600 * 60 - 29 * 60, false).fx, stepOf(t.pinned), 'A', t.opts);
  assert.deepEqual(capped, { batch: 'A', done: true, capped: true, waiting: null, unscreened: 4, refused: null });
  // the daily cap: 240 minutes today (30 + the 210 the run charges) leaves nothing for today, the total is not used
  const daily = await batchStatus(run(240 * 60, true).fx, stepOf(t.pinned), 'A', t.opts);
  assert.deepEqual(daily, { batch: 'A', done: false, capped: false, waiting: 'daily-cap', unscreened: 0, refused: null });
  // the stop limit: 2 stopped screening runs today
  const stopped: HistoryEntry[] = [0, 1].flatMap((i) => [
    { at: new Date(NOW - (3 - i) * 3_600_000).toISOString(), event: 'bench' as const, run: `b2026121207000${i}-sssss${i}`, outcome: 'start', purpose: 'screen', split: 'train', reason: 'x' },
    { at: new Date(NOW - (3 - i) * 3_600_000 + 60_000).toISOString(), event: 'bench' as const, run: `b2026121207000${i}-sssss${i}`, outcome: 'error', reason: 'the Guard is down' },
  ]);
  const wait = await batchStatus(run(0, true, stopped).fx, stepOf(t.pinned), 'A', t.opts);
  assert.deepEqual(wait, { batch: 'A', done: false, capped: false, waiting: 'stop-limit', unscreened: 0, refused: null });
  // one stopped run is not a wait
  assert.equal((await batchStatus(run(0, true, stopped.slice(0, 2)).fx, stepOf(t.pinned), 'A', t.opts)).waiting, null);
  // done wins over every cap: no open task, the total used: done, not capped
  const fullA = world({ stepState: t.answer(), pool: () => t.file, stepRuns: [...results('A', allAt(t.ids, 4, 9)), { batch: 'A', secs: 600 * 60, today: false, results: [] }] });
  assert.deepEqual(await batchStatus(fullA.fx, stepOf(t.pinned), 'A', t.opts), { batch: 'A', done: true, capped: false, waiting: null, unscreened: 0, refused: null });
});

test('batchStatus B: done when every picked task has its B results; the total cap ends it capped with the unconfirmed count; it waits for A', async () => {
  const t = tree();
  const picked = t.ids.slice(0, 3);
  const a = { ...allAt(t.ids, 9, 9), ...allAt(picked, 4, 9) };
  const stepB = (b: Record<string, [number, number]>, extra: StepRun[] = [], arg = a) =>
    world({ stepState: t.answer(), pool: () => t.file, stepRuns: [...results('A', arg), ...results('B', b), ...extra] });
  const done = await batchStatus(stepB(allAt(picked, 3, 6)).fx, stepOf(t.pinned), 'B', t.opts);
  assert.deepEqual(done, { batch: 'B', done: true, capped: false, waiting: null, unscreened: 0, refused: null });
  const part = await batchStatus(stepB({ ...allAt(picked, 3, 6), [picked[2]]: [1, 4] }).fx, stepOf(t.pinned), 'B', t.opts);
  assert.deepEqual(part, { batch: 'B', done: false, capped: false, waiting: null, unscreened: 0, refused: null });
  const capped = await batchStatus(stepB({ ...allAt(picked, 3, 6), [picked[2]]: [1, 4], [picked[1]]: [0, 2] }, [{ batch: 'B', secs: 600 * 60, today: false, results: [] }]).fx, stepOf(t.pinned), 'B', t.opts);
  assert.deepEqual(capped, { batch: 'B', done: true, capped: true, waiting: null, unscreened: 2, refused: null });
  const daily = await batchStatus(stepB({ [picked[0]]: [1, 2] }, [{ batch: 'B', secs: 240 * 60, results: [] }]).fx, stepOf(t.pinned), 'B', t.opts);
  assert.equal(daily.waiting, 'daily-cap');
  // nothing picked: B has nothing to confirm, done
  const none = world({ stepState: t.answer(), pool: () => t.file, stepRuns: results('A', allAt(t.ids, 9, 9)) });
  assert.equal((await batchStatus(none.fx, stepOf(t.pinned), 'B', t.opts)).done, true);
  // A still open (not capped): B is running, not done
  const aOpen = stepB(allAt(picked, 3, 6), [], { ...a, [t.ids[5]]: [2, 3] });
  assert.deepEqual(await batchStatus(aOpen.fx, stepOf(t.pinned), 'B', t.opts), { batch: 'B', done: false, capped: false, waiting: null, unscreened: 0, refused: null });
  // A ended by the total cap with open tasks: B is capped; A's unscreened task (3 results, picked by its rate) is not counted as unconfirmed
  const aCap = world({ stepState: t.answer(), pool: () => t.file, stepRuns: [...results('A', { ...a, [t.ids[5]]: [2, 3] }), { batch: 'A', secs: 600 * 60, today: false, results: [] }] });
  assert.deepEqual(await batchStatus(aCap.fx, stepOf(t.pinned), 'B', t.opts), { batch: 'B', done: true, capped: true, waiting: null, unscreened: 3, refused: null });
});

test('batchStatus: a rules-hash, code-pin or pool-file mismatch is refused (pins, rules, pool); an unpinned build step is not done; nothing is counted', async () => {
  const t = tree();
  const status = (answer: StepStateAnswer, pool: Plan['pool'] = () => t.file, rules = t.pinned) => {
    const w = world({ stepState: answer, pool, stepRuns: [] });
    return batchStatus(w.fx, stepOf(rules), 'A', t.opts).then((s) => ({ s, w }));
  };
  const ref = (refused: 'pins' | 'rules' | 'pool') => ({ batch: 'A', done: false, capped: false, waiting: null, unscreened: 0, refused });
  assert.deepEqual((await status(t.answer(t.pinned, { sha256: '0'.repeat(64) }))).s, ref('rules'));
  assert.deepEqual((await status(t.answer(t.pinned, { codePins: { ...codePins(t.root), [PINNED[1]]: '1'.repeat(40) } }))).s, ref('pins'));
  const changed = await status(t.answer(), () => ({ raw: t.file.raw, sha256: 'f'.repeat(64) }));
  assert.deepEqual(changed.s, ref('pool'));
  assert.ok(!changed.w.calls.some((c) => c.startsWith('benchTaskCounts')));
  assert.deepEqual((await status(t.answer(), () => null)).s, ref('pool'));
  // another step in the state, or rules the stored hash does not cover
  const other = t.answer();
  other.step!.number = 7;
  assert.deepEqual((await status(other)).s, ref('rules'));
  const edited = structuredClone(t.pinned);
  edited.screening.capMin = 601;
  assert.deepEqual((await status(t.answer(), () => t.file, edited)).s, ref('rules'));
  // an unpinned build step (version 1): nothing to screen yet; not refused, not done
  const draft = await status(t.answer(t.draft), () => null, t.draft);
  assert.deepEqual(draft.s, { batch: 'A', done: false, capped: false, waiting: null, unscreened: 0, refused: null });
  assert.deepEqual(draft.w.calls.filter((c) => c !== 'stepState'), []);
});

test('S16-R1: a plan that does not name a batch never screens it: batch A done with picked tasks gives a B chunk only when the plan names batchB', async () => {
  const t = tree();
  const picked = t.ids.slice(0, 3);
  const a = { ...allAt(t.ids, 9, 9), ...allAt(picked, 4, 9) };
  const withB = world({ stepState: t.answer(), pool: () => t.file, stepRuns: results('A', a) });
  const s1 = await screeningState(withB.fx, SET5, t.opts);
  assert.equal(s1.kind === 'step' && s1.screening.kind === 'open' && s1.screening.batch, 'B');
  const noB: StepRules2 = { ...structuredClone(t.pinned), plan: { kind: 'measure', phases: ['build', 'batchA'] } };
  const without = world({ stepState: t.answer(noB), pool: () => t.file, stepRuns: results('A', a) });
  const s2 = await screeningState(without.fx, SET5, t.opts);
  assert.equal(s2.kind === 'step' && s2.screening.kind, 'done', 'no batch B run for a plan without batchB');
  // a plan without batchA (and so without batchB) screens nothing from its pinned pool
  const noA: StepRules2 = { ...structuredClone(t.pinned), plan: { kind: 'measure', phases: ['build'] } };
  const none = world({ stepState: t.answer(noA), pool: () => t.file, stepRuns: [] });
  const s3 = await screeningState(none.fx, SET5, t.opts);
  assert.equal(s3.kind === 'step' && s3.screening.kind, 'done');
  assert.equal(await screeningStep(none.fx, SET5, t.opts), 'none');
  assert.deepEqual(none.starts, []);
});
