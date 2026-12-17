// Step 4 (Task 5): the replay benchmark's runs (bench.ts) on a fake runner, and its real effects (effects.ts: the prepared
// commit and tree, the judge commit, `axion-guard test` read from the Guard's history) on a temporary root with real git.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { APPROVE_WAITING, benchStopReason, CHECK_NAMES_LINE, RESERVE_UNUSABLE, TASK_SET_UNUSABLE, closeLeftoverBenchRuns, judgeArgs, MANUAL_BENCH_PER_DAY, missionText, MISSION_CLAIMABLE, parseTaskSet, runBench } from './bench.ts';
import { HANG_GUARD_MS } from './limits.ts';
import { parseTestEnd } from './proof.ts';
import type { BenchTask, GuardTestAnswer } from './bench.ts';
import type { CliConfig, HistoryEntry, RunnerEffects, WriteResult } from './loop.ts';
import type { EngineerResult } from './workshop.ts';
import { benchRunOf, makeEffects, realProc } from './effects.ts';
import type { EffectsOptions, Proc } from './effects.ts';
import type { Exec } from './workshop.ts';
import { runnerPaths, TIMING } from './config.ts';
import { main, benchLine } from './cli.ts';

const isRoot = process.getuid?.() === 0;

/**
 * S4-R30 (I5): no test can reach the host's docker through these effects: the Workshop Exec throws, `docker` through proc throws
 * unless the test fakes it (dockerFake), and the prefix is the test one (Global Constraints: axion-t4-).
 */
const NO_EXEC: Exec = { async run(cmd) { throw new Error(`real Exec in a test (${cmd})`); }, async sleep() {} };
const NO_DOCKER: Proc = async (cmd, args, po) => { if (cmd === 'docker') throw new Error('real docker in a test'); return realProc(cmd, args, po); };
/** step 4.1 (F5): never the installed /usr/local/bin/axion-guard: a test that runs the Guard passes its own fake script */
const NO_GUARD_BIN = join(tmpdir(), 'axion-t4-no-such-guard', 'axion-guard');
function testEffects(o: EffectsOptions): ReturnType<typeof makeEffects> {
  return makeEffects({ ...o, proc: o.proc ?? NO_DOCKER, exec: o.exec ?? NO_EXEC, prefix: o.prefix ?? 'axion-t4', guardBin: o.guardBin ?? NO_GUARD_BIN });
}
const SECRET = ['sk', 'ant', 'oat01', randomBytes(24).toString('base64url')].join('-');
const BASE = 'b'.repeat(40);
const RBASE = 'd'.repeat(40);
const NOW = Date.parse('2026-11-29T10:00:00Z');

const task = (id: string, split: 'train' | 'holdout' = 'train', judge = [`web/scripts/api-${id}.mjs`]): BenchTask => ({
  id, missions: [`M-${id.slice(1)}`], request: `Rebuild ${id}.`, revertPatch: `diff --git a/web/src/${id}.ts b/web/src/${id}.ts\n`,
  judgeTests: judge, judgeFiles: Object.fromEntries(judge.map((p) => [p, `// judge of ${id}\n`])), hiddenTests: [`web/scripts/api-${id}-hidden.mjs`], split,
});
const SETTINGS = { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false, paused: false, pauseReason: null,
  updatedAt: null, updatedBy: null, selfImproveEnabled: true, benchCyclesPerDay: 1, lastRollbackAt: null };

type Plan = {
  tasks?: BenchTask[];
  /** step 13 (S13-R2): the reserve file's tasks (benchReserve answers a v3 set on RBASE with them; absent = no file) */
  reserve?: BenchTask[];
  /** step 13: what benchReserve answers instead (a torn file: it throws) */
  reserveRaw?: () => unknown;
  /** before the n-th stop check (0 = before bench-start): claimable? */
  claimable?: (n: number) => boolean;
  claimsToday?: number;
  countToday?: number;
  benchStart?: () => WriteResult;
  engineer?: (task: string) => EngineerResult;
  diff?: (task: string) => { text: string; files: { path: string; status: 'A' | 'M' | 'D' | 'R' }[]; stat: string };
  typecheck?: (task: string) => boolean;
  guard?: (task: string, call: number) => GuardTestAnswer;
  commitThrows?: boolean;
  diffThrows?: boolean;
  typecheckRan?: boolean;
  paused?: (n: number) => string | null;
  /** S11-R2: before the n-th stop check: is an approve waiting? */
  approveWaiting?: (n: number) => boolean;
  revertRequests?: number;
  /** the Settings the CLI answers before the n-th claimable check (m1) */
  settings?: (n: number) => Partial<Omit<typeof SETTINGS, 'pauseReason'> & { pauseReason: string | null }>;
};

function fakeBench(plan: Plan = {}) {
  const history: HistoryEntry[] = [];
  const calls: { cmd: string; body?: unknown }[] = [];
  const refs = new Map<string, string>();
  const removed: unknown[] = [];
  let now = NOW;
  let checks = 0;
  let quota: { until: number; reason: string } | null = null;
  const guardCalls: { ref: string; scripts: string[]; serverTests: string[]; approve?: unknown; base?: string }[] = [];
  const taskOf = (dir: string) => dir.split('/').at(-1)!;
  const tasks = plan.tasks ?? [task('t1'), task('t2'), task('t3', 'holdout')];
  const cfg = (): CliConfig => ({ settings: SETTINGS, revertRequests: Array.from({ length: plan.revertRequests ?? 0 }, () => ({ mission: 'M-1', commit: 'c'.repeat(40), by: 'u' })), queuedIdeas: 0 });
  const missions = {
    async halted() { calls.push({ cmd: 'halted' }); return { halted: false }; },
    async config() { return { ...cfg(), settings: { ...SETTINGS, ...plan.settings?.(checks) } }; },
    async claimable() { calls.push({ cmd: 'claimable' }); return { claimable: plan.claimable?.(checks++) ?? (checks++, false) }; },
    async benchCountToday(purpose: string) { calls.push({ cmd: 'bench-count-today', body: { purpose } }); return plan.countToday ?? 0; },
    async benchStart(b: unknown) { calls.push({ cmd: 'bench-start', body: b }); return plan.benchStart?.() ?? { ok: true }; },
    async benchResult(r: unknown) { calls.push({ cmd: 'bench-result', body: r }); return { ok: true }; },
    async benchEnd(e: unknown) { calls.push({ cmd: 'bench-end', body: e }); return { ok: true }; },
  };
  const fx = {
    missions,
    async secrets() { return [SECRET]; },
    async benchTasksOld() { return null; },
    async benchReserveOld() { return null; },
    async benchReserve() {
      if (plan.reserveRaw) return plan.reserveRaw();
      return plan.reserve ? { benchBase: RBASE, built: 'r', tasks: plan.reserve, skipped: [], dropTests: ['web/scripts/api-rskipped.mjs'], version: 3 } : null;
    },
    async benchTasks() { return { benchBase: BASE, built: 'x', tasks, skipped: [], dropTests: ['web/scripts/api-skipped.mjs'] }; },
    async killWorkers() { calls.push({ cmd: 'kill-workers' }); return []; },
    stopping: () => false,
    async paused() { return plan.paused?.(checks) ?? null; },
    async approveWaiting() { return plan.approveWaiting?.(checks) ? { mission: 'M-1', pid: process.pid, since: new Date(now).toISOString() } : null; },
    async quotaPause() { return quota; },
    async writeQuotaPause(until: number, reason: string) { quota = { until, reason }; },
    async clearQuotaPause() { quota = null; },
    async readHistory() {
      const day = new Date(now).toISOString();
      return [...Array.from({ length: plan.claimsToday ?? 0 }, (): HistoryEntry => ({ at: day, event: 'claim', mission: 'M-9' })), ...history.map((e) => ({ ...e }))];
    },
    async appendHistory(e: Omit<HistoryEntry, 'at'>) { history.push({ at: new Date(now).toISOString(), ...e }); },
    now: () => now,
    async sleep(ms: number) { now += ms; },
    log() {},
    async benchPrepare(o: { run: string; task: string; base: string; drop: string[] }) {
      calls.push({ cmd: 'prepare', body: o });
      return { changeDir: `/bench/${o.run}/${o.task}`, sha: `${o.task.length}`.padEnd(40, 'a') };
    },
    async engineer(o: { changeDir: string; mission: { id: string; title: string; text: string }; guidance?: string; capMs: number; noEngineerLimit?: true }) {
      calls.push({ cmd: 'engineer', body: { id: o.mission.id, title: o.mission.title, text: o.mission.text, guidance: o.guidance, capMs: o.capMs, ...('noEngineerLimit' in o ? { noEngineerLimit: o.noEngineerLimit } : {}) } });
      now += 90_000;
      return plan.engineer?.(taskOf(o.changeDir)) ?? { ok: true, report: '{"goal":"x"}', timedOut: false };
    },
    async commit(o: { changeDir: string }) { if (plan.commitThrows) throw new Error('the tree contains a .git entry'); return taskOf(o.changeDir).replace(/\D/g, '').padEnd(40, 'e'); },
    async diff(dir: string, base: string) {
      calls.push({ cmd: 'diff', body: { base } });
      if (plan.diffThrows) throw new Error('the diff is larger than 8388608 bytes');
      return plan.diff?.(taskOf(dir)) ?? { text: 'diff --git a/web/src/x.ts b/web/src/x.ts\n--- a/web/src/x.ts\n+++ b/web/src/x.ts\n@@ -1 +1,2 @@\n x\n+export const y = 1;\n', files: [{ path: 'web/src/x.ts', status: 'M' as const }], stat: '' };
    },
    async importObjects() {},
    async typecheck(o: { changeDir: string }) {
      const ran = plan.typecheckRan ?? true;
      return { ok: ran && (plan.typecheck?.(taskOf(o.changeDir)) ?? true), ran, log: ran ? 'tsc' : 'the typecheck did not finish: docker: daemon gone' };
    },
    async benchJudgeCommit(o: { parent: string; files: Record<string, string>; remove: string[] }) { calls.push({ cmd: 'judge-commit', body: o.files }); calls.push({ cmd: 'judge-remove', body: o.remove }); return 'f'.repeat(40); },
    async setRef(ref: string, sha: string) { refs.set(ref, sha); },
    async deleteRef(ref: string) { refs.delete(ref); },
    async guardTest(ref: string, scripts: string[], serverTests: string[], approve?: unknown, base?: string) {
      guardCalls.push({ ref, scripts, serverTests, approve, base });
      assert.ok(refs.has(ref), 'the judge ref exists while the Guard tests it');
      const t = /-(t\d+)$/.exec(ref)![1];
      return plan.guard?.(t, guardCalls.length) ?? { kind: 'ok', results: new Map([...tasks, ...(plan.reserve ?? [])].find((x) => x.id === t)!.judgeTests.map((p) => [p, true])) };
    },
    async benchRemove(o?: unknown) { removed.push(o ?? 'all'); },
  } as unknown as RunnerEffects;
  return { fx, history, calls, refs, removed, guardCalls, quota: () => quota };
}

const STRATEGY = { version: 3, engineerGuidance: `Prefer small diffs. ${SECRET}` };
const ends = (calls: { cmd: string; body?: unknown }[]) => calls.filter((c) => c.cmd === 'bench-end').map((c) => c.body as Record<string, unknown>);
const results = (calls: { cmd: string; body?: unknown }[]) => calls.filter((c) => c.cmd === 'bench-result').map((c) => c.body as Record<string, unknown>);

test('a train run: every train task engineered, gated, typechecked and judged; done with the counts; refs and trees removed', async () => {
  const f = fakeBench({ guard: (t) => ({ kind: 'ok', results: new Map([[`web/scripts/api-${t}.mjs`, t === 't1']]) }) });
  const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.equal(r.kind, 'done');
  if (r.kind !== 'done') return;
  assert.deepEqual([r.solved, r.total, r.engineerSeconds], [1, 2, 180]);
  assert.deepEqual([...r.perTask], [['t1', true], ['t2', false]]);
  const start = f.calls.find((c) => c.cmd === 'bench-start')!.body as Record<string, unknown>;
  assert.deepEqual({ ...start, id: 'x' }, { id: 'x', strategyVersion: 3, split: 'train', benchBase: BASE, purpose: 'cycle' });
  assert.match(String(start.id), /^b20261129100000-[0-9a-f]{6}$/);
  assert.deepEqual(results(f.calls).map((b) => ({ ...b, runId: 'x' })), [
    { runId: 'x', taskId: 't1', solved: true, failedStep: null, engineerSeconds: 90, filesChanged: 1 },
    { runId: 'x', taskId: 't2', solved: false, failedStep: 'judge', engineerSeconds: 90, filesChanged: 1 },
  ]);
  assert.deepEqual(ends(f.calls).map((b) => ({ ...b, runId: 'x' })), [{ runId: 'x', state: 'done', solved: 1, total: 2, engineerSeconds: 180 }]);
  // the engineer: the synthetic mission B-<task>, the task's request, the strategy's guidance redacted (capGuidance)
  const eng = f.calls.filter((c) => c.cmd === 'engineer').map((c) => c.body as Record<string, unknown>);
  assert.deepEqual(eng.map((e) => [e.id, e.text]), [['B-t1', 'Rebuild t1.'], ['B-t2', 'Rebuild t2.']]);
  assert.ok(eng.every((e) => String(e.guidance).startsWith('Prefer small diffs.') && !String(e.guidance).includes(SECRET)));
  assert.equal(eng[0].capMs, 30 * 60_000);
  // the judge: browser scripts by name, at incoming/evolve-bench-<run>-<task>; the ref deleted after; the judge files on top
  assert.deepEqual(f.guardCalls.map((g) => [g.ref.replace(String(start.id), 'R'), g.scripts, g.serverTests]),
    [['incoming/evolve-bench-R-t1', ['api-t1.mjs'], []], ['incoming/evolve-bench-R-t2', ['api-t2.mjs'], []]]);
  assert.equal(f.refs.size, 0);
  // S4-R34: classified against the bench base (--base), never with an approval
  assert.deepEqual(f.guardCalls.map((g) => [g.approve, g.base]), [[undefined, BASE], [undefined, BASE]]);
  assert.deepEqual(f.calls.filter((c) => c.cmd === 'judge-commit').map((c) => c.body), [{ 'web/scripts/api-t1.mjs': '// judge of t1\n' }, { 'web/scripts/api-t2.mjs': '// judge of t2\n' }]);
  // C8: the gates see only the engineer's work: the diff base is the prepared commit, never the bench base
  assert.ok(f.calls.filter((c) => c.cmd === 'diff').every((c) => (c.body as { base: string }).base !== BASE));
  // S4-R26: every task's judge and hidden tests (both splits) and the set's dropTests leave every tree
  const all = ['web/scripts/api-skipped.mjs', 'web/scripts/api-t1-hidden.mjs', 'web/scripts/api-t1.mjs', 'web/scripts/api-t2-hidden.mjs', 'web/scripts/api-t2.mjs', 'web/scripts/api-t3-hidden.mjs', 'web/scripts/api-t3.mjs'];
  assert.deepEqual(f.calls.filter((c) => c.cmd === 'prepare').map((c) => (c.body as { drop: string[] }).drop), [all, all]);
  // S4-R34: the judge commit takes every removed path out again (the drop list, web/docs/, evolve/bench/, the e2e list)
  const rm = [...all, 'web/docs', 'evolve/bench', 'evolve/e2e-scripts.txt'];
  assert.deepEqual(f.calls.filter((c) => c.cmd === 'judge-remove').map((c) => c.body), [rm, rm]);
  // every task tree removed, then the run's directory
  assert.deepEqual(f.removed.map((x) => (typeof x === 'object' && x && 'task' in x ? (x as { task: string }).task : 'run')), ['t1', 't2', 'run']);
  // history: bench lines only (never claim/deploy/end with B-* ids: the day cap, signals and the scorecard read those)
  assert.ok(f.history.every((e) => e.event === 'bench' && e.mission === undefined));
  assert.deepEqual(f.history.map((e) => e.outcome), ['start', 'solved', 'unsolved', 'done']);
  assert.ok(!JSON.stringify(f.history).includes(SECRET));
});

test('bench stops between tasks when a mission is claimable: state stopped, never done; under the day cap only (C7)', async () => {
  // check 0 = before bench-start, 1 = before t1, 2 = before t2: a mission is filed while t1 runs
  const f = fakeBench({ claimable: (n) => n >= 2 });
  const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.deepEqual(r, { kind: 'stopped' });
  assert.equal(results(f.calls).length, 1);
  assert.deepEqual(ends(f.calls).map((e) => [e.state, e.solved, e.total]), [['stopped', 1, 1]]);
  assert.ok(!ends(f.calls).some((e) => e.state === 'done'));
  assert.equal(f.calls.filter((c) => c.cmd === 'engineer').length, 1);
  assert.equal(f.history.at(-1)!.outcome, 'stopped');
  assert.match(String(f.history.at(-1)!.reason), /before task 2 of \d+: a mission is claimable/);

  // the same claimable mission with the day cap reached: nothing could be claimed today, so the bench goes on (the cap path)
  const g = fakeBench({ claimable: () => true, claimsToday: 12 });
  assert.equal((await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' })).kind, 'done');

  // claimable before the start: no run row (and no manual slot) is taken
  const h = fakeBench({ claimable: () => true });
  assert.deepEqual(await runBench(h.fx, { strategy: STRATEGY, split: 'train', purpose: 'manual' }), { kind: 'stopped' });
  assert.ok(!h.calls.some((c) => c.cmd === 'bench-start'));

  // a thumbs-down request listed in config is no stop (one the runner cannot file stays listed); PAUSED between tasks is
  const i = fakeBench({ revertRequests: 1 });
  assert.equal((await runBench(i.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' })).kind, 'done');
  const j = fakeBench({ paused: (n) => (n >= 2 ? 'paused by the owner' : null) });
  assert.equal((await runBench(j.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' })).kind, 'stopped');
  assert.deepEqual(ends(j.calls).map((e) => e.state), ['stopped']);
});

test('S10-R8: the stop reason names "task i of n", never a task id; S10-R7: the claimable phrase is the exported constant', async () => {
  const f = fakeBench({ claimable: (n) => n >= 2 });
  await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  const reason = String(f.history.at(-1)!.reason);
  assert.match(reason, /^stopped before task \d+ of \d+: /);
  assert.ok(reason.includes(MISSION_CLAIMABLE), reason);
  const ids = results(f.calls).map((r) => String(r.taskId));
  assert.ok(ids.length > 0 && !ids.some((id) => reason.includes(id)), `no task id in: ${reason}`);
});

test('S11-R2: an approve waiting stops a bench between tasks ("task i of n", no task id, the APPROVE_WAITING phrase); before the start it is not started and takes no run', async () => {
  const f = fakeBench({ approveWaiting: (n) => n >= 2 });
  assert.deepEqual(await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' }), { kind: 'stopped' });
  const reason = String(f.history.at(-1)!.reason);
  assert.match(reason, /^stopped before task \d+ of \d+: /);
  assert.ok(reason.includes(APPROVE_WAITING), reason);
  assert.ok(!/M-1/.test(reason), 'no mission id either');
  assert.ok(results(f.calls).length > 0, 'it ran at least one task first');
  const ids = results(f.calls).map((r) => String(r.taskId));
  assert.ok(!ids.some((id) => reason.includes(id)), `no task id in: ${reason}`);
  assert.deepEqual(ends(f.calls).map((e) => e.state), ['stopped']);
  // a waiting approve at the start: not started, no bench-start, no run row
  const g = fakeBench({ approveWaiting: () => true });
  assert.match(String(await benchStopReason(g.fx, 'manual')), new RegExp(APPROVE_WAITING));
  assert.deepEqual(await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'manual' }), { kind: 'stopped' });
  assert.ok(!g.calls.some((c) => c.cmd === 'bench-start'));
  // no day cap exemption: a capped day does not hide it
  const h = fakeBench({ approveWaiting: () => true, claimsToday: 500 });
  assert.match(String(await benchStopReason(h.fx)), new RegExp(APPROVE_WAITING));
});

test('F4: a bench waiting for a busy Guard yields to an approve: stopped in the task ("while waiting for the busy Guard", the APPROVE_WAITING phrase, no task id or mission), no second Guard call', async () => {
  let waiting = false;
  const f = fakeBench({ approveWaiting: () => waiting, guard: () => { waiting = true; return { kind: 'busy' }; } });
  assert.deepEqual(await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' }), { kind: 'stopped' });
  const reason = String(f.history.at(-1)!.reason);
  assert.match(reason, /^stopped in task 1 of \d+: /);
  assert.ok(reason.includes(APPROVE_WAITING) && reason.includes('(while waiting for the busy Guard)'), reason);
  assert.ok(!/M-1|\bt1\b/.test(reason), reason);
  assert.equal(f.guardCalls.length, 1, 'the wait ended at the first check; the Guard was not asked again');
  assert.deepEqual(ends(f.calls).map((e) => e.state), ['stopped']);
  assert.equal(results(f.calls).length, 0);
});

test('S10-R8/F1/F2 (final review): a quota pause reason, a stop reason, an error reason and the returned error text name "task i of n", never a task id of the fixture set', async () => {
  const ids = ['t1', 't2'];
  const noId = (text: string, what: string) => assert.ok(!ids.some((id) => new RegExp(`\\b${id}\\b`).test(text)), `${what}: ${text}`);
  // the usage limit in task 2: the pause reason (reaches the Settings page and `axion-evolve status`) and the stopped line
  const q = fakeBench({ engineer: (t) => (t === 't2' ? { ok: false, report: '', timedOut: false, quota: { until: NOW + 3_600_000 } } : { ok: true, report: 'r', timedOut: false }) });
  await runBench(q.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.equal(q.quota()?.reason, "Claude 1's usage limit was reached (the engineer, a bench task)");
  noId(String(q.quota()?.reason), 'the quota pause reason');
  const stop = String(q.history.at(-1)!.reason);
  assert.match(stop, /^stopped in task 2 of \d+: /);
  noId(stop, 'the stopped reason');
  // the runner stopping inside task 1
  const s = fakeBench();
  (s.fx as unknown as { stopping: () => boolean }).stopping = () => s.calls.some((c) => c.cmd === 'engineer');
  assert.deepEqual(await runBench(s.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' }), { kind: 'stopped' });
  assert.match(String(s.history.at(-1)!.reason), /^stopped in task 1 of \d+: the runner is stopping/);
  // an infrastructure error in task 2: the end line and the returned text
  const e = fakeBench({ guard: (t) => (t === 't2' ? { kind: 'error', text: 'docker daemon gone' } : { kind: 'ok', results: new Map([[`web/scripts/api-${t}.mjs`, true]]) }) });
  const r = await runBench(e.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.equal(r.kind, 'error');
  const text = r.kind === 'error' ? r.text : '';
  assert.match(text, /^task 2 of \d+: /);
  noId(text, 'the returned error text');
  const line = String(e.history.at(-1)!.reason);
  assert.match(line, /^task 2 of \d+: /);
  noId(line, 'the error end line');
  // every reason of every history line of those runs (the per-task lines carry `task:` by design and no reason with an id)
  for (const h of [...q.history, ...s.history, ...e.history]) noId(String(h.reason ?? ''), `history ${h.outcome}`);
});

test('step 9 (Review Focus 3): changesPerDay 0 (no limit): a claimable mission stops the bench whatever today\'s claim count; 12 set and reached: it goes on', async () => {
  const f = fakeBench({ claimable: () => true, claimsToday: 500, settings: () => ({ changesPerDay: 0 }) });
  assert.match(String(await benchStopReason(f.fx)), /a mission is claimable/);
  assert.deepEqual(await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' }), { kind: 'stopped' });
  assert.ok(!f.calls.some((c) => c.cmd === 'bench-start'));
  const g = fakeBench({ claimable: (n) => n >= 2, settings: () => ({ changesPerDay: 0 }) });
  assert.deepEqual(await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' }), { kind: 'stopped' });
  assert.match(String(g.history.at(-1)!.reason), /before task 2 of \d+: a mission is claimable/);
  // nothing claimable, no limit: no stop
  assert.equal(await benchStopReason(fakeBench({ settings: () => ({ changesPerDay: 0 }) }).fx), null);
  // a negative stored number: the settings cannot be read (a stop, fail closed)
  assert.match(String(await benchStopReason(fakeBench({ settings: () => ({ changesPerDay: -1 }) }).fx)), /settings cannot be read/);
});

test('step 9 (controller ruling): a bench task\'s cap never follows a 0 up: the host 30 min (comparable with the base\'s recorded runs), never the hang guard', async () => {
  const capOf = async (st: Partial<typeof SETTINGS>) => {
    const f = fakeBench({ settings: () => st });
    assert.equal((await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' })).kind, 'done', JSON.stringify(st));
    const eng = f.calls.filter((c) => c.cmd === 'engineer').map((c) => c.body as { capMs: number; noEngineerLimit?: true });
    assert.ok(eng.every((e) => !('noEngineerLimit' in e)), 'the Workshop keeps its 30-min clamp for bench runs');
    return eng.map((e) => e.capMs);
  };
  assert.deepEqual(await capOf({ engineerMinutes: 0, wallMinutes: 0 }), [30 * 60_000, 30 * 60_000]);
  assert.deepEqual(await capOf({ engineerMinutes: 0 }), [30 * 60_000, 30 * 60_000]);
  assert.deepEqual(await capOf({ wallMinutes: 0 }), [30 * 60_000, 30 * 60_000]);
  assert.deepEqual(await capOf({ engineerMinutes: 10, wallMinutes: 20 }), [10 * 60_000, 10 * 60_000]);
  assert.deepEqual(await capOf({ engineerMinutes: 0, wallMinutes: 20 }), [20 * 60_000, 20 * 60_000], 'a set wall still tightens it');
  assert.ok(![30, 10, 20].some((m) => m * 60_000 === HANG_GUARD_MS));
});

test('m1: switching self-improvement off, or the Settings pause, between tasks stops a cycle\'s run (stopped, never done); a manual run ignores the switch', async () => {
  // claimable check 0 = before bench-start, 1 = before t1, 2 = before t2
  const f = fakeBench({ settings: (n) => (n >= 2 ? { selfImproveEnabled: false } : {}) });
  assert.deepEqual(await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' }), { kind: 'stopped' });
  assert.deepEqual(ends(f.calls).map((e) => [e.state, e.total]), [['stopped', 1]]);
  assert.match(String(f.history.at(-1)!.reason), /before task 2 of \d+: self-improvement was switched off/);
  assert.equal(f.calls.filter((c) => c.cmd === 'engineer').length, 1);
  const p = fakeBench({ settings: (n) => (n >= 2 ? { paused: true, pauseReason: 'owner away' } : {}) });
  assert.deepEqual(await runBench(p.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' }), { kind: 'stopped' });
  assert.match(String(p.history.at(-1)!.reason), /before task 2 of \d+: paused in Settings › Evolution: owner away/);
  // an absent field (an older image's settings) is off for a cycle's run
  const a = fakeBench({ settings: () => ({ selfImproveEnabled: undefined as unknown as boolean }) });
  assert.deepEqual(await runBench(a.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' }), { kind: 'stopped' });
  const m = fakeBench({ settings: () => ({ selfImproveEnabled: false }) });
  assert.equal((await runBench(m.fx, { strategy: STRATEGY, split: 'train', purpose: 'manual' })).kind, 'done');
});

test('a gates failure counts as not solved, with failedStep gates (a flag, a protected path, a secret); the Guard never runs for it', async () => {
  const flagged = { text: 'diff --git a/web/src/x.ts b/web/src/x.ts\n--- a/web/src/x.ts\n+++ b/web/src/x.ts\n@@ -1 +1,2 @@\n x\n+await fetch("/x");\n', files: [{ path: 'web/src/x.ts', status: 'M' as const }], stat: '' };
  const prot = { text: 'diff --git a/evolve/protected.txt b/evolve/protected.txt\n--- a/evolve/protected.txt\n+++ b/evolve/protected.txt\n@@ -1 +1,2 @@\n x\n+y\n', files: [{ path: 'evolve/protected.txt', status: 'M' as const }], stat: '' };
  const secret = { text: `diff --git a/web/src/x.ts b/web/src/x.ts\n--- a/web/src/x.ts\n+++ b/web/src/x.ts\n@@ -1 +1,2 @@\n x\n+const k = '${SECRET}';\n`, files: [{ path: 'web/src/x.ts', status: 'M' as const }], stat: '' };
  const f = fakeBench({ tasks: [task('t1'), task('t2'), task('t3'), task('t4')], diff: (t) => (t === 't1' ? flagged : t === 't2' ? prot : t === 't3' ? secret : flagged), typecheck: () => true });
  const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.equal(r.kind, 'done');
  assert.deepEqual(results(f.calls).map((b) => [b.taskId, b.solved, b.failedStep]), [['t1', false, 'gates'], ['t2', false, 'gates'], ['t3', false, 'gates'], ['t4', false, 'gates']]);
  assert.equal(f.guardCalls.length, 0);
  // the secret's tree went at once (before anything else), then again in the per-task cleanup
  assert.ok(f.removed.filter((x) => JSON.stringify(x).includes('"t3"')).length >= 2);

  // a failed typecheck and an engineer that gave no report: not solved, their own step
  const g = fakeBench({ typecheck: (t) => t !== 't1', engineer: (t) => (t === 't2' ? { ok: false, report: '', timedOut: true } : { ok: true, report: 'r', timedOut: false }) });
  await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.deepEqual(results(g.calls).map((b) => [b.taskId, b.failedStep]), [['t1', 'typecheck'], ['t2', 'engineer']]);
});

test('S4-R34/S4-R36: an engineer file at a path the bench tree removed fails the gates (unsolved, failedStep gates; the Guard never runs for it), except at the task\'s own judge path', async () => {
  const at = (path: string, status: 'A' | 'M' | 'R' = 'A') => ({ text: `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+// x\n`, files: [{ path: 'web/src/x.ts', status: 'M' as const }, { path, status }], stat: '' });
  const paths = ['web/scripts/api-t2.mjs', 'web/scripts/api-t1-hidden.mjs', 'web/scripts/api-t3-hidden.mjs', 'web/scripts/api-skipped.mjs', 'web/docs/notes.md', 'evolve/bench/x.json', 'evolve/e2e-scripts.txt'];
  for (const p of paths) {
    const f = fakeBench({ tasks: [task('t1'), task('t2'), task('t3', 'holdout')], diff: (t) => (t === 't1' ? at(p, p.startsWith('web/scripts') ? 'R' : 'A') : at('web/src/y.ts', 'M')) });
    const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
    assert.equal(r.kind, 'done', p);
    assert.deepEqual(results(f.calls).map((b) => [b.taskId, b.solved, b.failedStep]), [['t1', false, 'gates'], ['t2', true, null]], p);
    assert.deepEqual(f.guardCalls.map((g) => g.ref.slice(-2)), ['t2'], p);
  }
  // S4-R36: a file at the task's own judge path is not refused: the judge commit overwrites it; it is judged (always status A:
  // the prepared tree lacks the file, so the engineer can only add it)
  for (const status of ['A'] as const) {
    const j = fakeBench({ tasks: [task('t1'), task('t2'), task('t3', 'holdout')], diff: (t) => at(`web/scripts/api-${t}.mjs`, status) });
    assert.equal((await runBench(j.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' })).kind, 'done');
    assert.deepEqual(results(j.calls).map((b) => [b.taskId, b.solved, b.failedStep]), [['t1', true, null], ['t2', true, null]], status);
    assert.deepEqual(j.guardCalls.map((g) => g.ref.slice(-2)), ['t1', 't2']);
    assert.deepEqual(j.calls.filter((c) => c.cmd === 'judge-commit').map((c) => c.body), [{ 'web/scripts/api-t1.mjs': '// judge of t1\n' }, { 'web/scripts/api-t2.mjs': '// judge of t2\n' }], 'the judge content wins');
  }
  // a deleted file is never a write; a path that only starts like a removed one is not removed
  const g = fakeBench({ diff: () => ({ ...at('web/docsx/a.md'), files: [{ path: 'web/docsx/a.md', status: 'A' as const }, { path: 'web/src/z.ts', status: 'D' as const }] }) });
  await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.deepEqual(results(g.calls).map((b) => b.solved), [true, true]);
});

test('the caps: a third manual run of the UTC day is refused before anything runs; a bench-start cap refusal too (S4-R11, S4-R23)', async () => {
  const f = fakeBench({ countToday: MANUAL_BENCH_PER_DAY });
  const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'manual' });
  assert.equal(r.kind, 'error');
  assert.match(r.kind === 'error' ? r.text : '', /^cap: 2 manual bench runs today/);
  assert.ok(!f.calls.some((c) => ['bench-start', 'engineer', 'prepare'].includes(c.cmd)));
  assert.deepEqual(f.calls.find((c) => c.cmd === 'bench-count-today')!.body, { purpose: 'manual' });
  // a cycle's run is not a manual run: never counted against that cap here
  const c = fakeBench({ countToday: 5 });
  assert.equal((await runBench(c.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' })).kind, 'done');
  assert.ok(!c.calls.some((x) => x.cmd === 'bench-count-today'));
  // the CLI's own count decides when the runner's read raced it: bench-start refuses with cap
  const g = fakeBench({ countToday: 1, benchStart: () => ({ ok: false, refusal: { error: 'cap', count: 2 } }) });
  const r2 = await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'manual' });
  assert.match(r2.kind === 'error' ? r2.text : '', /^cap: 2 manual bench runs today/);
  assert.ok(!g.calls.some((x) => x.cmd === 'engineer'));
  assert.deepEqual(g.history.map((e) => e.outcome), ['start', 'error']);
});

test('the Guard: busy is waited for in place (never a failed task); an error ends the run error (never cached zeros); quota stops', async () => {
  const f = fakeBench({ guard: (_t, n) => (n <= 2 ? { kind: 'busy' } : { kind: 'ok', results: new Map([['web/scripts/api-t1.mjs', true], ['web/scripts/api-t2.mjs', true]]) }) });
  const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.equal(r.kind === 'done' && r.solved, 2);
  assert.equal(f.guardCalls.length, 4);

  const g = fakeBench({ guard: () => ({ kind: 'error', text: 'docker build failed' }) });
  const e = await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.equal(e.kind, 'error');
  assert.match(e.kind === 'error' ? e.text : '', /docker build failed/);
  assert.deepEqual(ends(g.calls).map((x) => x.state), ['error']);
  assert.equal(results(g.calls).length, 0);

  // a result missing for a judge file is never a pass
  const m = fakeBench({ tasks: [task('t1', 'train', ['web/scripts/api-t1.mjs', 'server/test/t1.test.ts'])], guard: () => ({ kind: 'ok', results: new Map([['web/scripts/api-t1.mjs', true]]) }) });
  const mr = await runBench(m.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.equal(mr.kind === 'done' && mr.solved, 0);
  assert.deepEqual(m.guardCalls[0].serverTests, ['server/test/t1.test.ts']);

  // Claude 1's usage limit: the quota pause is written, the run stops, that task gets no result
  const q = fakeBench({ engineer: (t) => (t === 't2' ? { ok: false, report: '', timedOut: false, quota: { until: NOW + 3_600_000 } } : { ok: true, report: 'r', timedOut: false }) });
  assert.deepEqual(await runBench(q.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' }), { kind: 'stopped' });
  assert.equal(q.quota()?.until, NOW + 3_600_000);
  assert.deepEqual(results(q.calls).map((b) => b.taskId), ['t1']);
  assert.deepEqual(ends(q.calls).map((x) => [x.state, x.total]), [['stopped', 1]]);
  void TIMING;
});

test('S4-R27: infrastructure failures end the run error (never a score); a build failure of the candidate is unsolved build', async () => {
  const cases: [string, Plan][] = [
    ['engineer docker/CLI/API', { engineer: () => ({ ok: false, report: '', timedOut: false, infra: true, error: 'CLI error: error_during_execution (exit 1)' }) }],
    ['typecheck never ran', { typecheckRan: false }],
    ['commit throws', { commitThrows: true }],
    ['diff throws', { diffThrows: true }],
    ['Guard error', { guard: () => ({ kind: 'error', text: 'docker daemon gone' }) }],
  ];
  for (const [what, plan] of cases) {
    const f = fakeBench(plan);
    const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
    assert.equal(r.kind, 'error', what);
    assert.deepEqual(results(f.calls), [], what);
    assert.deepEqual(ends(f.calls).map((e) => e.state), ['error'], what);
  }
  // the engineer's own failures stay a score: a timeout, a missing report, max turns (no infra flag)
  const g = fakeBench({ engineer: (t) => (t === 't1' ? { ok: false, report: '', timedOut: true } : { ok: false, report: '', timedOut: false, error: 'no report block in the answer' }) });
  assert.equal((await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' })).kind, 'done');
  assert.deepEqual(results(g.calls).map((b) => b.failedStep), ['engineer', 'engineer']);
  // the candidate broke the Guard's image build: not solved, failedStep build; the run goes on
  const b = fakeBench({ guard: (t) => (t === 't1' ? { kind: 'build', text: 'vite: cannot resolve ./x.css' } : { kind: 'ok', results: new Map([['web/scripts/api-t2.mjs', true]]) }) });
  const br = await runBench(b.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.equal(br.kind === 'done' && br.solved, 1);
  assert.deepEqual(results(b.calls).map((x) => [x.taskId, x.failedStep]), [['t1', 'build'], ['t2', null]]);
});

test('a holdout run uses the holdout tasks only; the CLI line shows aggregates only for holdout (C9)', async () => {
  const f = fakeBench();
  const r = await runBench(f.fx, { strategy: STRATEGY, split: 'holdout', purpose: 'cycle' });
  assert.equal(r.kind === 'done' && r.total, 1);
  assert.deepEqual(results(f.calls).map((b) => b.taskId), ['t3']);
  // m5: runner-history holds no holdout task id or per-task outcome, only the running aggregate
  assert.deepEqual(f.history.map((e) => [e.outcome, e.task ?? null]), [['start', null], ['progress', null], ['done', null]]);
  assert.ok(!JSON.stringify(f.history).includes('t3'));
  assert.deepEqual(benchLine(r, 'holdout', 3), { kind: 'done', strategy: 3, split: 'holdout', solved: 1, total: 1, engineerSeconds: 90 });
  assert.deepEqual(benchLine(r, 'train', 3).perTask, { t3: true });
  // no task of the split, no task set: error, nothing started
  const n = fakeBench({ tasks: [task('t1')] });
  assert.equal((await runBench(n.fx, { strategy: STRATEGY, split: 'holdout', purpose: 'cycle' })).kind, 'error');
  assert.ok(!n.calls.some((c) => c.cmd === 'bench-start'));
});

test('M14: at start every bench run left running (start line, no end line) is ended stopped with its recorded tasks; never throws', async () => {
  const f = fakeBench();
  const at = new Date(NOW).toISOString();
  const h: HistoryEntry[] = [
    { at, event: 'bench', run: 'b20261128000000-aaaaaa', outcome: 'start' },
    { at, event: 'bench', run: 'b20261128000000-aaaaaa', task: 't1', outcome: 'solved', seconds: 40 },
    { at, event: 'bench', run: 'b20261128000000-aaaaaa', task: 't2', outcome: 'unsolved', seconds: 60 },
    { at, event: 'bench', run: 'b20261128000000-bbbbbb', outcome: 'start' },
    { at, event: 'bench', run: 'b20261128000000-bbbbbb', outcome: 'done', solved: 0, total: 0 },
    { at, event: 'bench', run: 'b20261128000000-cccccc', outcome: 'start' },
  ];
  for (const e of h) await f.fx.appendHistory(e);
  // the run whose row is gone too: refused (no_such_run) is fine, the end line still closes it
  (f.fx.missions as unknown as { benchEnd: (e: { runId: string }) => Promise<WriteResult> }).benchEnd = async (e) => {
    f.calls.push({ cmd: 'bench-end', body: e });
    return e.runId.endsWith('cccccc') ? { ok: false, refusal: { error: 'no_such_run' } } : { ok: true };
  };
  assert.deepEqual(await closeLeftoverBenchRuns(f.fx), ['b20261128000000-aaaaaa', 'b20261128000000-cccccc']);
  assert.deepEqual(ends(f.calls), [
    { runId: 'b20261128000000-aaaaaa', state: 'stopped', solved: 1, total: 2, engineerSeconds: 100 },
    { runId: 'b20261128000000-cccccc', state: 'stopped', solved: 0, total: 0, engineerSeconds: 0 },
  ]);
  // closed now: the next start does nothing
  assert.deepEqual(await closeLeftoverBenchRuns(f.fx), []);
  // an older live image's CLI (no bench commands): logged, never thrown, tried again at the next start
  const g = fakeBench();
  await g.fx.appendHistory({ event: 'bench', run: 'b20261128000000-dddddd', outcome: 'start' });
  (g.fx.missions as unknown as { benchEnd: () => Promise<never> }).benchEnd = async () => { throw new Error('exit 2 usage'); };
  assert.deepEqual(await closeLeftoverBenchRuns(g.fx), []);
  assert.equal(g.history.filter((e) => e.outcome === 'stopped').length, 0);
});

test('benchStopReason: a halt or a failing claimable check is a stop (fail closed); nothing claimable is no stop; runBench never throws', async () => {
  const f = fakeBench();
  assert.equal(await benchStopReason(f.fx), null);
  const g = fakeBench();
  (g.fx as unknown as { appendHistory: () => Promise<never> }).appendHistory = async () => { throw new Error('disk full'); };
  const r = await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.match(r.kind === 'error' ? r.text : '', /could not start: disk full/);
  (f.fx.missions as unknown as { claimable: () => Promise<unknown> }).claimable = async () => ({ claimable: false, halted: 'run halt: tests' });
  assert.match(String(await benchStopReason(f.fx)), /run halt is active/);
  (f.fx.missions as unknown as { claimable: () => Promise<unknown> }).claimable = async () => { throw new Error('exit 2'); };
  assert.match(String(await benchStopReason(f.fx)), /claimable check failed/);
});

test('helpers: judgeArgs maps repo paths to the Guard\'s arguments; parseTestEnd (the one parser, shared with the proof check) reads the newest test end event of the sha', () => {
  assert.deepEqual(judgeArgs(['web/scripts/api-a.mjs', 'server/test/x/y.test.ts']), { scripts: ['api-a.mjs'], serverTests: ['server/test/x/y.test.ts'] });
  assert.throws(() => judgeArgs(['web/scripts/_helper.mjs']));
  assert.throws(() => judgeArgs(['web/src/a.ts']));
  const sha = 'a'.repeat(40);
  const text = (ls: object[]) => ls.map((l) => JSON.stringify(l)).join('\n');
  const lines = [
    { at: '2026-11-29T09:00:00Z', sha, step: 'test', event: 'end', ok: true, results: [{ file: 'web/scripts/api-a.mjs', pass: true }] },
    { at: '2026-11-29T10:00:01Z', sha: 'c'.repeat(40), step: 'test', event: 'end', ok: true, results: [{ file: 'web/scripts/api-a.mjs', pass: true }] },
    { at: '2026-11-29T10:00:02Z', sha, step: 'test', event: 'start' },
    { at: '2026-11-29T10:00:03Z', sha, step: 'test', event: 'end', ok: true, results: [{ file: 'web/scripts/api-a.mjs', pass: false }, { file: 'web/scripts/api-a.mjs', pass: true }, { file: 'server/test/b.test.ts', pass: true }] },
  ];
  assert.deepEqual([...parseTestEnd(text(lines), sha)!.results!], [['web/scripts/api-a.mjs', false], ['server/test/b.test.ts', true]]);
  assert.equal(parseTestEnd(text(lines), 'd'.repeat(40)), null);
  // a malformed pass is no result list (fail closed); an ok:false end event carries its structured failedStep (S4-R27)
  assert.equal(parseTestEnd(text([{ sha, step: 'test', event: 'end', ok: true, results: [{ file: 'web/scripts/api-a.mjs', pass: 'yes' }] }]), sha)!.results, null);
  assert.equal(parseTestEnd(text([{ sha, step: 'test', event: 'end', ok: false, failedStep: 'build', detail: 'vite' }]), sha)!.failedStep, 'build');
  assert.throws(() => parseTaskSet({ benchBase: BASE, tasks: [{ ...task('t1'), judgeTests: ['web/src/a.ts'] }] }), /judgeTests/);
  assert.throws(() => parseTaskSet({ benchBase: BASE, tasks: [{ ...task('t1'), id: 'x.y' }] }), /id/);
});

test('step 12 (S12-R5): parseTaskSet accepts version 3 and keeps a task\'s checkNames; a bad checkNames or version 5 refuses (version 4: step 13) the set', () => {
  const v3 = parseTaskSet({ benchBase: BASE, built: 'x', version: 3, tasks: [{ ...task('t1'), checkNames: ['data-a', 'Feed not synced'] }, task('t2')], skipped: [], dropTests: [] });
  assert.equal(v3.version, 3);
  assert.deepEqual(v3.tasks[0].checkNames, ['data-a', 'Feed not synced']);
  assert.ok(!('checkNames' in v3.tasks[1]), 'a task without names has no checkNames key');
  // v2 and v1 parse as before (no checkNames key, version 2 or absent)
  const v2 = parseTaskSet({ benchBase: BASE, version: 2, tasks: [task('t1')] });
  assert.equal(v2.version, 2);
  assert.ok(!('checkNames' in v2.tasks[0]));
  assert.ok(!('version' in parseTaskSet({ benchBase: BASE, tasks: [task('t1')] })));
  assert.ok(!('version' in parseTaskSet({ benchBase: BASE, version: 1, tasks: [task('t1')] })));
  for (const bad of [[''], 'data-a', [1], ['data-a', ''], {}]) {
    assert.throws(() => parseTaskSet({ benchBase: BASE, version: 3, tasks: [{ ...task('t1'), checkNames: bad }] }), /checkNames/, JSON.stringify(bad));
  }
  // the error never echoes the names
  assert.throws(() => parseTaskSet({ benchBase: BASE, version: 3, tasks: [{ ...task('t1'), checkNames: ['data-secret-name', ''] }] }), (e: Error) => !e.message.includes('data-secret-name'));
  assert.throws(() => parseTaskSet({ benchBase: BASE, version: 6, tasks: [task('t1')] }), /version/);
});

test('step 12 (S12-R5, fix round 1): a torn or unusable tasks.json ends the bench error with a fixed text: no parse error, no planted id or name', async () => {
  assert.equal(TASK_SET_UNUSABLE, 'no usable task set (tasks.json cannot be read or parsed)');
  const torn = async () => { throw new Error('Unexpected token \'d\', "{"tasks": data-x-y t300}" is not valid JSON'); };
  const unusable = async () => ({ benchBase: BASE, version: 3, tasks: [{ id: 't300', missions: ['M-300'] }] });
  for (const benchTasks of [torn, unusable]) {
    const f = fakeBench();
    const logs: string[] = [];
    Object.assign(f.fx, { benchTasks, log: (m: string) => logs.push(m) });
    const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
    assert.deepEqual(r, { kind: 'error', text: TASK_SET_UNUSABLE });
    assert.ok(!f.calls.some((c) => c.cmd === 'bench-start'));
    const out = JSON.stringify([r, logs, f.history]);
    for (const x of ['t300', 'data-x-y', 'not valid JSON']) assert.ok(!out.includes(x), x);
  }
});

test('step 12 (S12-R1): missionText is the request, then the one fixed line with each name in backticks when the task has names', () => {
  assert.equal(CHECK_NAMES_LINE, 'Use these exact names: ');
  const t = task('t1');
  assert.equal(missionText(t), 'Rebuild t1.');
  assert.equal(missionText({ ...t, checkNames: [] }), 'Rebuild t1.');
  assert.equal(missionText({ ...t, checkNames: ['data-a', 'Feed not synced'] }), 'Rebuild t1.\n\nUse these exact names: `data-a`, `Feed not synced`.');
  assert.equal(missionText({ ...t, checkNames: ['data-a'] }), 'Rebuild t1.\n\nUse these exact names: `data-a`.');
});

test('step 12 (S12-R1): the bench engineer\'s mission text carries the names line; its title stays the request', async () => {
  const f = fakeBench({ tasks: [{ ...task('t1'), checkNames: ['data-a', 'Feed not synced'] }, task('t2'), task('t3', 'holdout')] });
  const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' });
  assert.equal(r.kind, 'done');
  const eng = f.calls.filter((c) => c.cmd === 'engineer').map((c) => c.body as Record<string, unknown>);
  assert.deepEqual(eng.map((e) => [e.id, e.title, e.text]), [
    ['B-t1', 'Rebuild t1.', 'Rebuild t1.\n\nUse these exact names: `data-a`, `Feed not synced`.'],
    ['B-t2', 'Rebuild t2.', 'Rebuild t2.'],
  ]);
  // the names reach no history line
  assert.ok(!JSON.stringify(f.history).includes('data-a') && !JSON.stringify(f.history).includes('Feed not synced'));
});

test('step 13 (S13-R4): benchTasksOld(k) reads tasks-v<k>.json (parsed) through benchOldFile and answers null when the file is missing; a torn file throws', async () => {
  const root = mkdtempSync(join(tmpdir(), 'axion-t13-old-'));
  const proc: Proc = async () => ({ code: 0, stdout: '', stderr: '', truncated: false });
  const mk = (file: (k: number) => string) => testEffects({ paths: runnerPaths({ AXION_GUARD_ROOT: root }), proc, log: () => {}, uidGid: '999:999', workerIds: '64999:64998', benchOldFile: file });
  assert.equal(await mk((k) => join(root, `missing-${k}.json`)).benchTasksOld(3), null);
  writeFileSync(join(root, 'v3.json'), JSON.stringify({ benchBase: 'a'.repeat(40), version: 3, tasks: [] }));
  const seen: number[] = [];
  assert.deepEqual(await mk((k) => { seen.push(k); return join(root, 'v3.json'); }).benchTasksOld(3), { benchBase: 'a'.repeat(40), version: 3, tasks: [] });
  assert.deepEqual(seen, [3]);
  writeFileSync(join(root, 'torn.json'), '{"benchBase');
  await assert.rejects(() => mk(() => join(root, 'torn.json')).benchTasksOld(2));
  // only a plain version number names a file
  for (const k of [0, -1, 1.5, 100, Number.NaN]) await assert.rejects(() => mk((x) => join(root, `v${x}.json`)).benchTasksOld(k), /invalid old task set version/, String(k));
});

// ---- the real effects (git in a temporary root; no Docker) ----

const GENV = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', HOME: '/nonexistent', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (gitDir: string, args: string[], input?: string) => {
  const r = spawnSync('git', ['--git-dir', gitDir, ...args], { encoding: 'utf8', input, env: GENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** a root whose repo.git holds B (product, a judge script, a server test, a helper, evolve/bench) and a revert patch of web/src/a.ts */
function realWorld(o: { guardBin?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'evolve-bench-'));
  const repo = join(root, 'repo.git');
  git(repo, ['init', '-q', '--bare']);
  const src = join(root, 'src');
  const files: Record<string, string> = {
    'web/src/a.ts': 'export const a = 1;\nexport const FEATURE = true;\n',
    'web/scripts/api-a.mjs': '// the judge of a\n',
    'web/scripts/_helper.mjs': 'export const h = 1;\n',
    'server/test/a.test.ts': '// a server judge\n',
    'server/test/helpers.ts': 'export {};\n',
    'evolve/bench/tasks.json': '{"secret":"the task set"}\n',
    'web/docs/evolve/step3-review.md': 'M-148: the fix is the aria-live region in LedgerTab\n',
    'evolve/e2e-scripts.txt': '# (M-151)\napi-a.mjs\napi-other-task.mjs\n',
    'web/scripts/api-other-task.mjs': '// another task\'s judge\n',
    'web/scripts/api-a-hidden.mjs': '// a hidden test of this task\n',
  };
  for (const [p, c] of Object.entries(files)) { mkdirSync(join(src, p, '..'), { recursive: true }); writeFileSync(join(src, p), c); }
  const env = { ...GENV, GIT_DIR: repo, GIT_WORK_TREE: src, GIT_INDEX_FILE: join(root, 'idx') };
  for (const a of [['add', '-A'], ['commit', '-q', '-m', 'B']]) assert.equal(spawnSync('git', a, { env, encoding: 'utf8' }).status, 0);
  const base = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['update-ref', 'refs/heads/evolve/main', base]);
  const revertPatch = 'diff --git a/web/src/a.ts b/web/src/a.ts\n--- a/web/src/a.ts\n+++ b/web/src/a.ts\n@@ -1,2 +1 @@\n export const a = 1;\n-export const FEATURE = true;\n';
  mkdirSync(join(root, 'secrets'), { mode: 0o700 });
  writeFileSync(join(root, 'secrets', 'workshop.env'), `CLAUDE_CODE_OAUTH_TOKEN=${SECRET}\n`, { mode: 0o600 });
  const paths = runnerPaths({ AXION_GUARD_ROOT: root });
  const tasksFile = join(root, 'tasks.json');
  // never the host's Docker: `sweep` would remove the live runner's containers (docker ps answers nothing here)
  const proc: Proc = async (cmd, args, po = {}) => (cmd === 'docker' ? { code: 0, stdout: '', stderr: '', truncated: false } : realProc(cmd, args, po));
  const fx = testEffects({ paths, proc, log: () => {}, uidGid: '999:999', workerIds: '64999:64998', benchTasksFile: tasksFile, ...(o.guardBin ? { guardBin: o.guardBin } : {}) });
  return { root, repo, base, revertPatch, fx, paths, tasksFile };
}

test('the engineer tree lacks the judge files and evolve/bench: the prepared commit (C8) is B + the revert − the judge files − evolve/bench/ − evolve/e2e-scripts.txt', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = realWorld();
  const run = 'b20261129100000-abcdef';
  const p = await w.fx.benchPrepare({ run, task: 't7', base: w.base, revertPatch: w.revertPatch,
    drop: ['server/test/a.test.ts', 'web/scripts/api-a-hidden.mjs', 'web/scripts/api-a.mjs', 'web/scripts/api-other-task.mjs'] });
  assert.equal(p.changeDir, join(w.root, 'bench', run, 't7'));
  const tree = join(p.changeDir, 'tree');
  assert.ok(!existsSync(join(tree, 'web', 'scripts', 'api-a.mjs')), 'no browser judge file');
  assert.ok(!existsSync(join(tree, 'server', 'test', 'a.test.ts')), 'no server judge file');
  assert.ok(!existsSync(join(tree, 'evolve', 'bench')), 'no evolve/bench/');
  assert.ok(!existsSync(join(tree, 'web', 'docs')), 'no web/docs/ (S4-R26: the past fixes are described there)');
  assert.ok(!existsSync(join(tree, 'evolve', 'e2e-scripts.txt')), 'no evolve/e2e-scripts.txt (m3: it names the judge scripts)');
  assert.ok(!existsSync(join(tree, 'web', 'scripts', 'api-other-task.mjs')), 'no other task\'s judge');
  assert.ok(!existsSync(join(tree, 'web', 'scripts', 'api-a-hidden.mjs')), 'no hidden test');
  assert.ok(!existsSync(join(tree, '.git')));
  assert.equal(readFileSync(join(tree, 'web', 'src', 'a.ts'), 'utf8'), 'export const a = 1;\n', 'the revert is applied');
  assert.ok(existsSync(join(tree, 'web', 'scripts', '_helper.mjs')) && existsSync(join(tree, 'server', 'test', 'helpers.ts')), 'helpers stay (C5)');
  assert.equal(statSync(join(tree, 'web', 'src', 'a.ts')).uid, 64999);
  assert.equal(statSync(join(w.root, 'bench')).mode & 0o777, 0o700);
  // nothing entered repo.git yet: the prepared commit lives in the scratch objects; its parent is B
  assert.notEqual(spawnSync('git', ['--git-dir', w.repo, 'cat-file', '-e', p.sha], { env: GENV }).status, 0);

  // the engineer's work on top of it: the diff (what the gates see) holds only that work, never the revert or the removals
  writeFileSync(join(tree, 'web', 'src', 'a.ts'), 'export const a = 1;\nexport const FEATURE = 2;\n');
  mkdirSync(join(tree, 'web', 'scripts'), { recursive: true });
  writeFileSync(join(tree, 'web', 'scripts', 'api-a.mjs'), '// the engineer\'s own test at the judge\'s path\n');
  const sha = await w.fx.commit({ changeDir: p.changeDir, parent: p.sha, message: 'evolve(B-t7): x\n' });
  assert.ok(sha);
  const d = await w.fx.diff(p.changeDir, p.sha, sha!);
  assert.deepEqual(d.files.map((f) => f.path).sort(), ['web/scripts/api-a.mjs', 'web/src/a.ts']);
  await w.fx.importObjects(p.changeDir, w.base, sha!);
  assert.equal(git(w.repo, ['rev-parse', `${sha}^^`]), w.base);

  // the judge commit: the judge files laid on top, overwriting the engineer's file at that path
  const remove = ['server/test/a.test.ts', 'web/scripts/api-a-hidden.mjs', 'web/scripts/api-a.mjs', 'web/scripts/api-other-task.mjs', 'web/docs', 'evolve/bench', 'evolve/e2e-scripts.txt'];
  const judged = await w.fx.benchJudgeCommit({ changeDir: p.changeDir, parent: sha!, files: { 'web/scripts/api-a.mjs': '// the judge of a\n', 'server/test/a.test.ts': '// a server judge\n' }, remove, message: 'judge\n' });
  assert.equal(git(w.repo, ['show', `${judged}:web/scripts/api-a.mjs`]), '// the judge of a');
  assert.equal(git(w.repo, ['show', `${judged}:server/test/a.test.ts`]), '// a server judge');
  assert.equal(git(w.repo, ['show', `${judged}:web/src/a.ts`]), 'export const a = 1;\nexport const FEATURE = 2;');
  assert.equal(git(w.repo, ['rev-parse', `${judged}^`]), sha);
  await assert.rejects(w.fx.benchJudgeCommit({ changeDir: p.changeDir, parent: sha!, files: { 'web/src/a.ts': 'x' }, remove: [], message: 'm\n' }), /not a judge test path/);
  await assert.rejects(w.fx.benchJudgeCommit({ changeDir: p.changeDir, parent: sha!, files: {}, remove: ['web/src'], message: 'm\n' }), /not a path a bench tree removes/);
  // S4-R34: engineer files at removed paths (another task's judge, a hidden test, web/docs/, evolve/bench/, the e2e list) are
  // taken out of the judge commit; the tree keeps the prepared shape (the gates refuse such a change before this anyway)
  for (const [f, c] of [['web/scripts/api-other-task.mjs', 'x'], ['web/scripts/api-a-hidden.mjs', 'x'], ['web/docs/evolve/step3-review.md', 'x'], ['evolve/bench/tasks.json', 'x'], ['evolve/e2e-scripts.txt', 'x']]) {
    mkdirSync(join(tree, f, '..'), { recursive: true });
    writeFileSync(join(tree, f), c);
  }
  const sha2 = await w.fx.commit({ changeDir: p.changeDir, parent: sha!, message: 'evolve(B-t7): y\n' });
  await w.fx.importObjects(p.changeDir, w.base, sha2!);
  const judged2 = await w.fx.benchJudgeCommit({ changeDir: p.changeDir, parent: sha2!, files: { 'web/scripts/api-a.mjs': '// the judge of a\n', 'server/test/a.test.ts': '// a server judge\n' }, remove, message: 'judge\n' });
  assert.deepEqual(git(w.repo, ['ls-tree', '-r', '--name-only', judged2]).split('\n').sort(),
    ['server/test/a.test.ts', 'server/test/helpers.ts', 'web/scripts/_helper.mjs', 'web/scripts/api-a.mjs', 'web/src/a.ts']);
  await assert.rejects(w.fx.benchPrepare({ run: '../x', task: 't7', base: w.base, revertPatch: '', drop: [] }), /invalid bench run/);

  // removal: one task, one run, and the startup sweep takes whatever is left under <root>/bench
  await w.fx.benchRemove({ run, task: 't7' });
  assert.ok(!existsSync(p.changeDir));
  await w.fx.benchPrepare({ run, task: 't8', base: w.base, revertPatch: w.revertPatch, drop: [] });
  // m4: a killed run's ref goes with the sweep, and with benchRemove() (the manual bench's preamble); other refs stay
  git(w.repo, ['update-ref', `refs/heads/incoming/evolve-bench-${run}-t8`, w.base]);
  git(w.repo, ['update-ref', 'refs/heads/incoming/evolve-M-1-a1', w.base]);
  const swept = await w.fx.sweep();
  assert.ok(swept.includes(join(w.root, 'bench', run)));
  assert.ok(swept.includes(`refs/heads/incoming/evolve-bench-${run}-t8`));
  assert.equal(git(w.repo, ['for-each-ref', '--format=%(refname)', 'refs/heads/incoming/']), 'refs/heads/incoming/evolve-M-1-a1');
  git(w.repo, ['update-ref', `refs/heads/incoming/evolve-bench-${run}-t9`, w.base]);
  await w.fx.benchRemove();
  assert.equal(git(w.repo, ['for-each-ref', '--format=%(refname)', 'refs/heads/incoming/']), 'refs/heads/incoming/evolve-M-1-a1');
  assert.deepEqual(readdirSync(join(w.root, 'bench')), []);
});

test('guardTest: axion-guard test <ref> with names and paths; exit 4 busy; the results only from the history test end event (P3)', async () => {
  const root0 = mkdtempSync(join(tmpdir(), 'evolve-bench-g-'));
  const bin = join(root0, 'fake-guard.mjs');
  const mode = join(root0, 'mode');
  const argvFile = join(root0, 'argv.json');
  // the fake writes the end event for the ref's sha (read from a file the test sets) unless told not to
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));
const m = readFileSync(${JSON.stringify(mode)}, 'utf8').trim().split(' ');
if (m[0] === 'busy') process.exit(4);
if (m[0] === 'fail') { console.error('the build failed'); process.exit(1); }
if (m[0] === 'build') { appendFileSync(process.env.HIST, JSON.stringify({ at: new Date().toISOString(), sha: m[1], step: 'test', event: 'end', ok: false, failedStep: 'build', detail: 'vite: cannot resolve ./x.css' }) + '\\n'); console.error('{"failedStep":"checks"}'); process.exit(1); }
if (m[0] === 'infra') { appendFileSync(process.env.HIST, JSON.stringify({ at: new Date().toISOString(), sha: m[1], step: 'test', event: 'end', ok: false, detail: 'build failed: the candidate broke it (only a text)' }) + '\\n'); process.exit(1); }
console.log(JSON.stringify({ sha: m[1], results: [{ file: 'web/scripts/api-a.mjs', kind: 'script', pass: false }], ok: false }));
if (m[0] === 'shrink') { writeFileSync(process.env.HIST, JSON.stringify({ sha: m[1], step: 'test', event: 'end', ok: true, results: [] }) + '\\n'); process.exit(0); }
if (m[0] === 'ok') appendFileSync(process.env.HIST, JSON.stringify({ at: new Date().toISOString(), sha: m[1], step: 'test', event: 'end', ok: true, results: [{ file: 'web/scripts/api-a.mjs', kind: 'script', pass: true, seconds: 3 }, { file: 'server/test/a.test.ts', kind: 'server', pass: false, seconds: 9 }] }) + '\\n');
`);
  chmodSync(bin, 0o755);
  const w = realWorld({ guardBin: bin });
  process.env.HIST = join(w.root, 'history.jsonl');
  const ref = 'incoming/evolve-bench-b20261129100000-abcdef-t1';
  git(w.repo, ['update-ref', `refs/heads/${ref}`, w.base]);
  writeFileSync(mode, `ok ${w.base}`);
  // an older end event for the same sha is never taken
  appendFileSync(join(w.root, 'history.jsonl'), `${JSON.stringify({ at: '2026-01-01T00:00:00Z', sha: w.base, step: 'test', event: 'end', results: [{ file: 'web/scripts/api-a.mjs', pass: false }] })}\n`);
  const a = await w.fx.guardTest(ref, ['api-a.mjs'], ['server/test/a.test.ts']);
  assert.equal(a.kind, 'ok');
  assert.deepEqual(a.kind === 'ok' ? [...a.results] : null, [['web/scripts/api-a.mjs', true], ['server/test/a.test.ts', false]], 'from the history, not the stdout line');
  assert.deepEqual(JSON.parse(readFileSync(argvFile, 'utf8')), ['test', ref, '--scripts', 'api-a.mjs', '--server-tests', 'server/test/a.test.ts']);
  // S4-R34: the bench's base goes as --base; never together with an approval
  await w.fx.guardTest(ref, ['api-a.mjs'], [], undefined, w.base);
  assert.deepEqual(JSON.parse(readFileSync(argvFile, 'utf8')), ['test', ref, '--scripts', 'api-a.mjs', '--base', w.base]);
  writeFileSync(argvFile, 'untouched');
  for (const [ap, b] of [[undefined, 'main'], [{ sha: w.base, base: w.base }, w.base]] as const) {
    assert.equal((await w.fx.guardTest(ref, ['api-a.mjs'], [], ap, b)).kind, 'error');
  }
  assert.equal(readFileSync(argvFile, 'utf8'), 'untouched', 'refused before the Guard ran');
  // a repo path is taken as its script name (Task 4 may pass either)
  await w.fx.guardTest(ref, ['web/scripts/api-a.mjs'], []);
  assert.deepEqual(JSON.parse(readFileSync(argvFile, 'utf8')), ['test', ref, '--scripts', 'api-a.mjs']);
  writeFileSync(mode, 'busy');
  assert.deepEqual(await w.fx.guardTest(ref, ['api-a.mjs'], []), { kind: 'busy' });
  writeFileSync(mode, 'fail');
  const f = await w.fx.guardTest(ref, ['api-a.mjs'], []);
  assert.equal(f.kind, 'error');
  assert.match(f.kind === 'error' ? f.text : '', /exited 1: the build failed/);
  // S4-R27: only the end event's structured failedStep 'build' makes a build failure; a detail text or stderr never does
  writeFileSync(mode, `build ${w.base}`);
  assert.deepEqual(await w.fx.guardTest(ref, ['api-a.mjs'], []), { kind: 'build', text: 'vite: cannot resolve ./x.css' });
  writeFileSync(mode, `infra ${w.base}`);
  assert.equal((await w.fx.guardTest(ref, ['api-a.mjs'], [])).kind, 'error');
  writeFileSync(mode, `silent ${w.base}`);
  const s = await w.fx.guardTest(ref, ['api-a.mjs'], []);
  assert.match(s.kind === 'error' ? s.text : '', /no test end event/);
  // a stale offset (the history shrank during the run) fails closed, even with an ok end line of the sha
  writeFileSync(mode, `shrink ${w.base}`);
  const sh = await w.fx.guardTest(ref, ['api-a.mjs'], []);
  assert.match(sh.kind === 'error' ? sh.text : '', /history shrank/);
  assert.equal((await w.fx.guardTest('incoming/evolve-bench-b20261129100000-abcdef-t9', ['api-a.mjs'], [])).kind, 'error');
  // refused before the Guard runs (an error, never a throw: both callers handle error)
  writeFileSync(argvFile, 'untouched');
  for (const [s, t] of [[['../x.mjs'], []], [['_helper.mjs'], []], [[], ['server/test/../x.test.ts']]] as [string[], string[]][]) {
    const r = await w.fx.guardTest(ref, s, t);
    assert.match(r.kind === 'error' ? r.text : '', /not a browser test script|not a server test/);
  }
  assert.equal(readFileSync(argvFile, 'utf8'), 'untouched', 'the Guard never ran');
  assert.deepEqual(readdirSync(join(w.root, 'runner-guard')), []);
  delete process.env.HIST;
});

test('axion-evolve bench: usage, the runner lock (exit 4), an unknown version (exit 1), a stopped run exits 5', async () => {
  const errs: string[] = [];
  assert.equal(await main(['bench'], { err: (s) => errs.push(s), out: () => {} }), 2);
  assert.equal(await main(['bench', '--strategy', 'x'], { err: () => {}, out: () => {} }), 2);
  assert.equal(await main(['bench', '--strategy', '2', '--split', 'all'], { err: () => {}, out: () => {} }), 2);
  const f = fakeBench({ claimable: () => true });
  const fx = f.fx as unknown as Record<string, unknown>;
  let locked = false;
  fx.lock = async () => (locked ? null : (locked = true, async () => { locked = false; }));
  fx.holdsLock = () => locked;
  (fx.missions as Record<string, unknown>).strategyList = async () => [{ version: 2, engineerGuidance: 'g', ideaGuidance: 'i', state: 'candidate' }];
  const outs: string[] = [];
  const deps = { effects: () => f.fx, noSignals: true, out: (s: string) => outs.push(s), err: (s: string) => errs.push(s), env: { AXION_GUARD_ROOT: '/tmp/x' } };
  assert.equal(await main(['bench', '--strategy', '9'], deps), 1);
  assert.match(errs.at(-1)!, /no strategy v9/);
  assert.equal(await main(['bench', '--strategy', '2', '--split', 'holdout'], deps), 5);
  assert.deepEqual(JSON.parse(outs.at(-1)!), { strategy: 2, split: 'holdout', kind: 'stopped' });
  assert.ok(f.removed.includes('all'), 'leftover bench trees are removed first');
  assert.ok(f.calls.some((c) => c.cmd === 'kill-workers'), 'and a killed bench\'s Workshop containers (m6)');
  locked = true;
  assert.equal(await main(['bench', '--strategy', '2'], deps), 4);
});

test('step 7 (S13-R4): the shipped copies next to the runner: benchTasksOld(1) is the step 4 set, benchTasksOld(2) the step 7 set', async () => {
  const root = mkdtempSync(join(tmpdir(), 'axion-t7t-v1-'));
  const proc: Proc = async () => ({ code: 0, stdout: '', stderr: '', truncated: false });
  const fx = testEffects({ paths: runnerPaths({ AXION_GUARD_ROOT: root }), proc, log: () => {}, uidGid: '999:999', workerIds: '64999:64998' });
  assert.equal(parseTaskSet(await fx.benchTasksOld(1)).benchBase, '0f0c0de3a9933e0f4743e05b47d778c4125073f9');
  assert.equal(parseTaskSet(await fx.benchTasksOld(2)).version, 2);
  assert.equal(await fx.benchTasksOld(9), null);
});

test('step 14 (S14-R2): the shipped copies next to the runner: benchReserveOld(1) is the step 13 reserve (version 3), benchReserve() the step 14 reserve (version 4)', async () => {
  // the default paths, not an option: a typo in reserve-v<k>.json would fail closed after go-live 1 (final review, T2 Minor 1)
  const root = mkdtempSync(join(tmpdir(), 'axion-t14t-rv-'));
  const proc: Proc = async () => ({ code: 0, stdout: '', stderr: '', truncated: false });
  const fx = testEffects({ paths: runnerPaths({ AXION_GUARD_ROOT: root }), proc, log: () => {}, uidGid: '999:999', workerIds: '64999:64998' });
  assert.equal(parseTaskSet(await fx.benchReserveOld(1)).version, 3);
  assert.equal(parseTaskSet(await fx.benchReserve()).version, 4);
  assert.equal(await fx.benchReserveOld(2), null);
});

// ---- step 7 (Task 4a): purposes aa and seed, racing ----

test('step 7: racing ends raced-out and records it (bench-end raced-out with the judged count, outcome total = train total)', async () => {
  // 4 train tasks, none solved; the active solved 4 of 4: the bar is min(ceil(0.5 × 4), 4 − 2) = 2
  const tasks = [task('t1'), task('t2'), task('t3'), task('t4'), task('t5', 'holdout')];
  const f = fakeBench({ tasks, guard: (t) => ({ kind: 'ok', results: new Map([[`web/scripts/api-${t}.mjs`, false]]) }) });
  const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle', race: { trainTotal: 4, activeSolved: 4 } });
  // after t1: 0 + 3 ≥ 2, after t2: 0 + 2 ≥ 2, after t3: 0 + 1 < 2 → raced out; t4 never runs
  assert.equal(r.kind, 'raced-out');
  if (r.kind !== 'raced-out') return;
  assert.deepEqual([r.solved, r.total, r.engineerSeconds], [0, 4, 270]);
  assert.deepEqual([...r.perTask], [['t1', false], ['t2', false], ['t3', false]]);
  assert.match(String(r.run), /^b20261129100000-[0-9a-f]{6}$/);
  assert.equal(f.calls.filter((c) => c.cmd === 'engineer').length, 3);
  assert.deepEqual(ends(f.calls).map((e) => [e.state, e.solved, e.total, e.engineerSeconds]), [['raced-out', 0, 3, 270]]);
  const end = f.history.at(-1)!;
  assert.equal(end.outcome, 'raced-out');
  // the reason holds counts only (never a task id)
  assert.match(String(end.reason), /raced out: 0 solved with 1 left can no longer reach 2 of 4/);
  assert.ok(!/t\d/.test(String(end.reason)), String(end.reason));
  // M14: a raced-out end closes the run (no leftover to sweep)
  assert.deepEqual(await closeLeftoverBenchRuns(f.fx), []);
  // solving keeps the run going: the same tasks all solved run to done
  const g = fakeBench({ tasks });
  assert.equal((await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle', race: { trainTotal: 4, activeSolved: 4 } })).kind, 'done');
  // an active with 2 or fewer solved never races a child out
  const h = fakeBench({ tasks, guard: (t) => ({ kind: 'ok', results: new Map([[`web/scripts/api-${t}.mjs`, false]]) }) });
  assert.equal((await runBench(h.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle', race: { trainTotal: 4, activeSolved: 2 } })).kind, 'done');
  // no race: never raced out
  const i = fakeBench({ tasks, guard: (t) => ({ kind: 'ok', results: new Map([[`web/scripts/api-${t}.mjs`, false]]) }) });
  assert.equal((await runBench(i.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle' })).kind, 'done');
  // 4a review M5: a race applies only to a child's train run (purpose cycle): never to aa, seed or manual runs, never to a holdout
  for (const purpose of ['aa', 'seed', 'manual'] as const) {
    const j = fakeBench({ tasks, guard: (t) => ({ kind: 'ok', results: new Map([[`web/scripts/api-${t}.mjs`, false]]) }) });
    assert.equal((await runBench(j.fx, { strategy: STRATEGY, split: 'train', purpose, race: { trainTotal: 4, activeSolved: 4 } })).kind, 'done', purpose);
  }
});

test('4a review M1: runBench reports a start through onStart once its start line is written (a run stopped before that never started)', async () => {
  let started: string[] = [];
  const g = fakeBench({ settings: () => ({ selfImproveEnabled: false }) });
  assert.deepEqual(await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle', onStart: (run) => { started.push(run); } }), { kind: 'stopped' });
  assert.deepEqual(started, []);
  const f = fakeBench({});
  assert.equal((await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'cycle', onStart: (run) => { started.push(run); } })).kind, 'done');
  assert.equal(started.length, 1);
  assert.equal(started[0], (f.calls.find((c) => c.cmd === 'bench-start')!.body as { id: string }).id);
  started = [];
  const h = fakeBench({ countToday: 2 });
  await runBench(h.fx, { strategy: STRATEGY, split: 'train', purpose: 'manual', onStart: (run) => { started.push(run); } });
  assert.deepEqual(started, [], 'the manual cap refuses before any start line');
});

test('step 7: aa and seed stop like cycle when self-improvement is off (stopped, never done); they never take the manual cap', async () => {
  for (const purpose of ['aa', 'seed'] as const) {
    const f = fakeBench({ settings: (n) => (n >= 2 ? { selfImproveEnabled: false } : {}) });
    assert.deepEqual(await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose }), { kind: 'stopped' }, purpose);
    assert.deepEqual(ends(f.calls).map((e) => [e.state, e.total]), [['stopped', 1]]);
    assert.match(String(f.history.at(-1)!.reason), /before task 2 of \d+: self-improvement was switched off/);
    assert.equal(f.history[0].purpose, purpose);
    assert.equal((f.calls.find((c) => c.cmd === 'bench-start')!.body as { purpose: string }).purpose, purpose);
    // off before the start: no run row
    const g = fakeBench({ settings: () => ({ selfImproveEnabled: false }) });
    assert.deepEqual(await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose }), { kind: 'stopped' });
    assert.ok(!g.calls.some((c) => c.cmd === 'bench-start'));
    // the manual cap (two manual runs today) is not theirs
    const h = fakeBench({ countToday: 2 });
    assert.equal((await runBench(h.fx, { strategy: STRATEGY, split: 'holdout', purpose })).kind, 'done');
    assert.ok(!h.calls.some((c) => c.cmd === 'bench-count-today'));
    assert.match(String(await benchStopReason(g.fx, purpose)), /self-improvement was switched off/);
  }
});

test('step 7: benchRunOf reads aa and seed runs and the raced-out state (bench-cached and bench-results answers)', () => {
  const row = { id: 'b20261202100000-abcdef', strategyVersion: 2, split: 'train', benchBase: BASE, state: 'done', purpose: 'aa', solved: 1, total: 2, engineerSeconds: 60,
    startedAt: '2026-12-02T10:00:00.000Z', endedAt: '2026-12-02T10:30:00.000Z', results: [{ taskId: 't1', solved: true, failedStep: null, engineerSeconds: 30, filesChanged: 1 }] };
  assert.equal(benchRunOf(row)?.purpose, 'aa');
  assert.equal(benchRunOf({ ...row, purpose: 'seed', state: 'raced-out' })?.state, 'raced-out');
  assert.throws(() => benchRunOf({ ...row, purpose: 'other' }), /unexpected run/);
  // step 8: bench-results also answers repeat and rejudge runs (the mean score reads them); none of them may make the read throw
  for (const purpose of ['repeat', 'rejudge'] as const) assert.equal(benchRunOf({ ...row, purpose })?.purpose, purpose);
});

test('step 8 (S8-R15): a task subset runs only those train tasks; the run\'s total is the subset size', async () => {
  const f = fakeBench({ tasks: [task('t1'), task('t2'), task('t3'), task('t4', 'holdout')], guard: (t) => ({ kind: 'ok', results: new Map([[`web/scripts/api-${t}.mjs`, t === 't3']]) }) });
  const r = await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose: 'repeat', tasks: ['t3', 't1'] });
  assert.equal(r.kind, 'done', r.kind === 'error' ? r.text : '');
  if (r.kind !== 'done') return;
  assert.deepEqual([r.solved, r.total], [1, 2]);
  assert.deepEqual([...r.perTask], [['t1', false], ['t3', true]]);
  assert.deepEqual(ends(f.calls).map((b) => [b.state, b.solved, b.total]), [['done', 1, 2]]);
  assert.equal(results(f.calls).length, 2);
  assert.equal((f.calls.find((c) => c.cmd === 'bench-start')!.body as { purpose: string }).purpose, 'repeat');
  assert.deepEqual(f.calls.filter((c) => c.cmd === 'engineer').map((c) => (c.body as { id: string }).id), ['B-t1', 'B-t3']);
  // the bench's own lines: start, one per task, the end
  assert.deepEqual(f.history.map((e) => e.outcome), ['start', 'unsolved', 'solved', 'done']);
  assert.match(String(f.history[0].reason), /^2 tasks on /);
  // a rejudge run takes the same subset
  const g = fakeBench({ tasks: [task('t1'), task('t2'), task('t3')] });
  const s = await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose: 'rejudge', tasks: ['t2'] });
  assert.deepEqual(s.kind === 'done' ? s.total : null, 1);
});

test('step 8 (S8-R15): a subset is refused before bench-start for purpose cycle, for split holdout, when empty, or with an unknown id', async () => {
  const tasks = [task('t1'), task('t2'), task('t4', 'holdout')];
  const cases: { split: 'train' | 'holdout'; purpose: 'cycle' | 'repeat' | 'rejudge' | 'manual'; tasks: string[] }[] = [
    { split: 'train', purpose: 'cycle', tasks: ['t1'] },
    { split: 'train', purpose: 'manual', tasks: ['t1'] },
    { split: 'holdout', purpose: 'repeat', tasks: ['t4'] },
    { split: 'train', purpose: 'repeat', tasks: [] },
    { split: 'train', purpose: 'rejudge', tasks: ['t1', 'unknown-task'] },
    { split: 'train', purpose: 'repeat', tasks: ['t4'] },
  ];
  for (const c of cases) {
    const f = fakeBench({ tasks });
    const r = await runBench(f.fx, { strategy: STRATEGY, split: c.split, purpose: c.purpose, tasks: c.tasks });
    assert.equal(r.kind, 'error', JSON.stringify(c));
    const text = r.kind === 'error' ? r.text : '';
    for (const id of ['t1', 't2', 't4', 'unknown-task']) assert.ok(!text.includes(id), `${JSON.stringify(c)}: ${text}`);
    assert.ok(!f.calls.some((x) => x.cmd === 'bench-start' || x.cmd === 'engineer'), JSON.stringify(c));
    assert.deepEqual(f.history, [], JSON.stringify(c));
  }
});

test('step 8: repeat and rejudge stop like cycle when self-improvement is off (stopped, never done); they never take the manual cap', async () => {
  for (const purpose of ['repeat', 'rejudge'] as const) {
    const f = fakeBench({ settings: (n) => (n >= 2 ? { selfImproveEnabled: false } : {}) });
    assert.deepEqual(await runBench(f.fx, { strategy: STRATEGY, split: 'train', purpose }), { kind: 'stopped' }, purpose);
    assert.deepEqual(ends(f.calls).map((e) => [e.state, e.total]), [['stopped', 1]]);
    assert.match(String(f.history.at(-1)!.reason), /before task 2 of \d+: self-improvement was switched off/);
    assert.equal((f.calls.find((c) => c.cmd === 'bench-start')!.body as { purpose: string }).purpose, purpose);
    const g = fakeBench({ settings: () => ({ selfImproveEnabled: false }) });
    assert.deepEqual(await runBench(g.fx, { strategy: STRATEGY, split: 'train', purpose }), { kind: 'stopped' });
    assert.ok(!g.calls.some((c) => c.cmd === 'bench-start' || c.cmd === 'bench-count-today'));
    assert.match(String(await benchStopReason(g.fx, purpose)), /self-improvement was switched off/);
  }
});

// ---- step 13 (S13-R2, S13-R4): the reserve, purpose screen, version 4 ----

const RES = [task('t101'), task('t102')];
const SCREEN = { strategy: STRATEGY, split: 'train', purpose: 'screen', source: 'reserve', tasks: ['t101', 't102'] } as const;

test('step 13 (S13-R2): a screen run takes the reserve and a subset; the reserve is for a screen run only (fixed texts, before bench-start, no run row)', async () => {
  const cases: [Parameters<typeof runBench>[1], string][] = [
    [{ strategy: STRATEGY, split: 'train', purpose: 'screen', tasks: ['t101'] }, 'a screening run takes the reserve'],
    [{ strategy: STRATEGY, split: 'train', purpose: 'repeat', source: 'reserve', tasks: ['t1'] }, 'the reserve is only for a screening run'],
    [{ strategy: STRATEGY, split: 'train', purpose: 'cycle', source: 'reserve' }, 'the reserve is only for a screening run'],
    [{ strategy: STRATEGY, split: 'train', purpose: 'screen', source: 'reserve' }, 'a screening run takes a task subset'],
  ];
  for (const [o, text] of cases) {
    const f = fakeBench({ reserve: RES });
    assert.deepEqual(await runBench(f.fx, o), { kind: 'error', text }, text);
    assert.ok(!f.calls.some((x) => x.cmd === 'bench-start' || x.cmd === 'engineer'), text);
    assert.deepEqual(f.history, [], text);
  }
  // the subset rules still hold for a screen run (train only, a non-empty subset of the reserve's train tasks, no id in the text)
  for (const o of [{ split: 'holdout', tasks: ['t101'] }, { split: 'train', tasks: [] }, { split: 'train', tasks: ['t101', 't999'] }] as const) {
    const f = fakeBench({ reserve: RES });
    const r = await runBench(f.fx, { strategy: STRATEGY, purpose: 'screen', source: 'reserve', ...o, tasks: [...o.tasks] });
    assert.equal(r.kind, 'error', JSON.stringify(o));
    const text = r.kind === 'error' ? r.text : '';
    for (const id of ['t101', 't999']) assert.ok(!text.includes(id), text);
    assert.ok(!f.calls.some((x) => x.cmd === 'bench-start'));
    assert.deepEqual(f.history, []);
  }
});

test('step 13 (S13-R2): a screen run on the reserve starts on the reserve base, drops the union of both sets, never reads the manual cap, and judges the reserve tasks', async () => {
  const f = fakeBench({ reserve: RES, guard: (t) => ({ kind: 'ok', results: new Map([[`web/scripts/api-${t}.mjs`, t === 't101']]) }) });
  const r = await runBench(f.fx, SCREEN);
  assert.equal(r.kind, 'done', r.kind === 'error' ? r.text : '');
  if (r.kind !== 'done') return;
  assert.deepEqual([r.solved, r.total], [1, 2]);
  assert.deepEqual([...r.perTask], [['t101', true], ['t102', false]]);
  assert.equal(f.history[0].reason, `2 tasks on ${RBASE.slice(0, 12)}`);
  assert.equal(f.history[0].purpose, 'screen');
  const start = f.calls.find((c) => c.cmd === 'bench-start')!.body as Record<string, unknown>;
  assert.deepEqual({ ...start, id: 'x' }, { id: 'x', strategyVersion: 3, split: 'train', benchBase: RBASE, purpose: 'screen' });
  const union = ['web/scripts/api-rskipped.mjs', 'web/scripts/api-skipped.mjs', 'web/scripts/api-t1-hidden.mjs', 'web/scripts/api-t1.mjs', 'web/scripts/api-t101-hidden.mjs',
    'web/scripts/api-t101.mjs', 'web/scripts/api-t102-hidden.mjs', 'web/scripts/api-t102.mjs', 'web/scripts/api-t2-hidden.mjs', 'web/scripts/api-t2.mjs',
    'web/scripts/api-t3-hidden.mjs', 'web/scripts/api-t3.mjs'];
  const prep = f.calls.filter((c) => c.cmd === 'prepare').map((c) => c.body as { base: string; drop: string[] });
  assert.deepEqual(prep.map((p) => [p.base, p.drop]), [[RBASE, union], [RBASE, union]]);
  assert.ok(f.guardCalls.every((g) => g.base === RBASE));
  assert.deepEqual(f.calls.filter((c) => c.cmd === 'engineer').map((c) => (c.body as { id: string }).id), ['B-t101', 'B-t102']);
  assert.ok(!f.calls.some((c) => c.cmd === 'bench-count-today'));
  assert.deepEqual(ends(f.calls).map((b) => [b.state, b.solved, b.total]), [['done', 1, 2]]);
});

test('step 13 (S13-R2): an unusable reserve (missing, torn or malformed) is RESERVE_UNUSABLE, with no run row; the text names nothing', async () => {
  assert.equal(RESERVE_UNUSABLE, 'the reserve (reserve.json) cannot be read or parsed');
  const cases: Plan[] = [{}, { reserveRaw: () => { throw new SyntaxError('Unexpected token t101 in JSON'); } }, { reserveRaw: () => ({ benchBase: 'nope', tasks: [] }) }];
  for (const plan of cases) {
    const f = fakeBench(plan);
    assert.deepEqual(await runBench(f.fx, SCREEN), { kind: 'error', text: RESERVE_UNUSABLE });
    assert.ok(!f.calls.some((x) => x.cmd === 'bench-start'));
    assert.deepEqual(f.history, []);
  }
});

test('step 13 (S13-R2): a screen run stops like cycle when self-improvement is off (stopped, never done; never a manual slot)', async () => {
  const f = fakeBench({ reserve: RES, settings: (n) => (n >= 2 ? { selfImproveEnabled: false } : {}) });
  assert.deepEqual(await runBench(f.fx, SCREEN), { kind: 'stopped' });
  assert.deepEqual(ends(f.calls).map((e) => [e.state, e.total]), [['stopped', 1]]);
  assert.match(String(f.history.at(-1)!.reason), /before task 2 of 2: self-improvement was switched off/);
  const g = fakeBench({ reserve: RES, settings: () => ({ selfImproveEnabled: false }) });
  assert.deepEqual(await runBench(g.fx, SCREEN), { kind: 'stopped' });
  assert.ok(!g.calls.some((c) => c.cmd === 'bench-start' || c.cmd === 'bench-count-today'));
  assert.match(String(await benchStopReason(g.fx, 'screen')), /self-improvement was switched off/);
});

test('step 13 (S13-R4), step 14 (S14-R5): parseTaskSet accepts versions 4 and 5 and keeps them; 6 is refused with the fixed text', () => {
  const t = task('t1');
  const set = { benchBase: BASE, built: 'x', tasks: [t], skipped: [], dropTests: [] };
  assert.equal(parseTaskSet({ ...set, version: 5 }).version, 5);
  assert.equal(parseTaskSet({ ...set, version: 4 }).version, 4);
  assert.equal(parseTaskSet({ ...set, version: 3 }).version, 3);
  // v5 has v3's schema: the check names are kept
  assert.deepEqual(parseTaskSet({ ...set, version: 5, tasks: [{ ...t, checkNames: ['data-a'] }] }).tasks[0].checkNames, ['data-a']);
  assert.throws(() => parseTaskSet({ ...set, version: 6 }), /version is not 1, 2, 3, 4 or 5/);
});

test('step 13 (S13-R2): benchReserve reads reserve.json (parsed) and answers null when the file is missing; a torn file throws', async () => {
  const root = mkdtempSync(join(tmpdir(), 'axion-t13-rv-'));
  const proc: Proc = async () => ({ code: 0, stdout: '', stderr: '', truncated: false });
  const mk = (file: string) => testEffects({ paths: runnerPaths({ AXION_GUARD_ROOT: root }), proc, log: () => {}, uidGid: '999:999', workerIds: '64999:64998', reserveFile: file });
  assert.equal(await mk(join(root, 'missing.json')).benchReserve(), null);
  writeFileSync(join(root, 'reserve.json'), JSON.stringify({ benchBase: 'a'.repeat(40), version: 3, tasks: [] }));
  assert.deepEqual(await mk(join(root, 'reserve.json')).benchReserve(), { benchBase: 'a'.repeat(40), version: 3, tasks: [] });
  writeFileSync(join(root, 'torn.json'), '{"benchBase');
  await assert.rejects(() => mk(join(root, 'torn.json')).benchReserve());
});

test('step 16 (S16-R3): stepPool(n) reads <root>/steps/<n>/pool.json once: parsed, with the sha256 of the same bytes; null when missing; a torn file throws a fixed text; n is 1 to 9999', async () => {
  const root = mkdtempSync(join(tmpdir(), 'axion-t16-sp-'));
  const proc: Proc = async () => ({ code: 0, stdout: '', stderr: '', truncated: false });
  const fx = testEffects({ paths: runnerPaths({ AXION_GUARD_ROOT: root }), proc, log: () => {}, uidGid: '999:999', workerIds: '64999:64998' });
  assert.equal(await fx.stepPool(916), null);
  mkdirSync(join(root, 'steps', '916'), { recursive: true });
  const text = `${JSON.stringify({ benchBase: 'a'.repeat(40), version: 3, tasks: [] }, null, 1)}\n`;
  writeFileSync(join(root, 'steps', '916', 'pool.json'), text);
  assert.deepEqual(await fx.stepPool(916), { raw: { benchBase: 'a'.repeat(40), version: 3, tasks: [] }, sha256: createHash('sha256').update(text).digest('hex') });
  mkdirSync(join(root, 'steps', '917'), { recursive: true });
  writeFileSync(join(root, 'steps', '917', 'pool.json'), '{"tasks":[{"id":"t921');
  await assert.rejects(() => fx.stepPool(917), (e: Error) => e.message === 'the step pool file is not valid JSON' && (e as { transient?: unknown }).transient === undefined);
  // final review M8: a read that fails (here EISDIR) is marked transient (screening waits); the torn file above is not (a refusal)
  mkdirSync(join(root, 'steps', '918', 'pool.json'), { recursive: true });
  await assert.rejects(() => fx.stepPool(918), (e: Error) => e.message === 'the step pool file cannot be read' && (e as { transient?: unknown }).transient === true);
  for (const n of [0, 10_000, 1.5, -1]) await assert.rejects(() => fx.stepPool(n), /invalid step number/);
});

test('step 14 (S14-R2): benchReserveOld(k) reads reserve-v<k>.json (parsed) through reserveOldFile and answers null when the file is missing; a torn file throws; k is 1 to 99', async () => {
  const root = mkdtempSync(join(tmpdir(), 'axion-t14-rvo-'));
  const proc: Proc = async () => ({ code: 0, stdout: '', stderr: '', truncated: false });
  const mk = (file: (k: number) => string) => testEffects({ paths: runnerPaths({ AXION_GUARD_ROOT: root }), proc, log: () => {}, uidGid: '999:999', workerIds: '64999:64998', reserveOldFile: file });
  assert.equal(await mk((k) => join(root, `missing-${k}.json`)).benchReserveOld(1), null);
  writeFileSync(join(root, 'r1.json'), JSON.stringify({ benchBase: 'a'.repeat(40), version: 3, tasks: [] }));
  const seen: number[] = [];
  assert.deepEqual(await mk((k) => { seen.push(k); return join(root, 'r1.json'); }).benchReserveOld(1), { benchBase: 'a'.repeat(40), version: 3, tasks: [] });
  assert.deepEqual(seen, [1]);
  writeFileSync(join(root, 'torn.json'), '{"benchBase');
  await assert.rejects(() => mk(() => join(root, 'torn.json')).benchReserveOld(2));
  // only a plain version number names a file (the file name is never asked for)
  for (const k of [0, -1, 1.5, 100, Number.NaN]) {
    let asked = false;
    await assert.rejects(() => mk((x) => { asked = true; return join(root, `r${x}.json`); }).benchReserveOld(k), /^Error: invalid old reserve version$/, String(k));
    assert.equal(asked, false, String(k));
  }
  // the default: reserve-v<k>.json next to the runner (a k with no file answers null)
  assert.equal(await testEffects({ paths: runnerPaths({ AXION_GUARD_ROOT: root }), proc, log: () => {}, uidGid: '999:999', workerIds: '64999:64998' }).benchReserveOld(99), null);
});
