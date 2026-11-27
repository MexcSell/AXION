import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { runCli, IDEA_LIMITS as CLI_IDEA_LIMITS, isCanonicalArea as cliIsCanonicalArea } from '../src/cli/evolve-missions.ts';
import { approve, once } from '../../evolve/runner/loop.ts';
import type { ChangeRow as HostChangeRow, CliConfig, CliSignals, DeployAnswer, EvolveRunnerStatus as HostRunnerStatus, HistoryEntry, MissionCli, RunnerEffects, WriteResult } from '../../evolve/runner/loop.ts';
import type { IdeaInfo as HostIdeaInfo, Mission } from '../../evolve/runner/prompts.ts';
import { IDEA_LIMITS as HOST_IDEA_LIMITS, isCanonicalArea as hostIsCanonicalArea } from '../../evolve/runner/ideas.ts';
import type { WorkshopRun } from '../../evolve/runner/workshop.ts';
import type { IdeaInfo } from '../../web/src/data/types.ts';
import type { DbSettings } from '../../evolve/runner/limits.ts';
import type { ChurnEntry } from '../../evolve/runner/churn.ts';
import type { EngineerResult } from '../../evolve/runner/workshop.ts';
import type { ChangeRow } from '../src/evolve-loop/store.ts';
import type { EvolveRunnerStatus, EvolveSettings } from '../../shared/contracts/src/evolve-loop.ts';

// D7 (step 3): the runner's host copies of the CLI's shapes are the same types (tsc fails here when one side drifts)
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _pins: [Same<HostChangeRow, ChangeRow>, Same<HostRunnerStatus, EvolveRunnerStatus>, Same<DbSettings, EvolveSettings>, Same<HostIdeaInfo, IdeaInfo>] = [true, true, true, true];
void _pins;

// Evolution step 2 fix wave, M12: the runner's real loop (evolve/runner/loop.ts) writes every progress and finish body it
// builds through the REAL mission CLI (runCli, its zod schemas, the state machine) against this file's schema. Everything
// else the loop needs (git, the Workshop, the typecheck, the Guard) is a small fake. If the runner's bodies and the CLI's
// schemas drift apart, a write here is refused (exit 2) and the runner's `write` throws: these tests fail.
let t: TestApp;
let n = 0;
const key = () => ({ 'idempotency-key': 'evo2fw-' + Date.now() + '-' + n++ });
let A: Awaited<ReturnType<typeof withAdmin>>;

beforeEach(async () => {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  A = await withAdmin(t.app);
});
afterEach(async () => { await t?.close(); t = undefined as never; });

const BASE = 'b'.repeat(40);
const shaOf = (k: number) => String(k).repeat(40);
const SECRET = 'fw2-secret-' + 'q'.repeat(24);
const diffOf = (file: string, added: string[]) =>
  [`diff --git a/${file} b/${file}`, 'index 1111111..2222222 100644', `--- a/${file}`, `+++ b/${file}`,
    `@@ -1,1 +1,${added.length + 1} @@`, ' ctx', ...added.map((l) => `+${l}`), ''].join('\n');

/** the mission CLI in-process: exit 0 → ok, exit 1 → a refusal, anything else (exit 2 = a body the schema refused) throws */
function realMissions(bodies: { cmd: string; body: unknown; code: number; out: unknown }[]): MissionCli {
  const call = async (argv: string[], body?: unknown) => {
    const r = await runCli(argv, { pool: t.pool, stdin: async () => (body === undefined ? '' : JSON.stringify(body)) });
    bodies.push({ cmd: argv[0], body, code: r.code, out: r.out });
    return r;
  };
  const write = async (argv: string[], body?: unknown): Promise<WriteResult> => {
    const r = await call(argv, body);
    if (r.code === 0) return { ok: true };
    if (r.code === 1 && typeof r.out.error === 'string' && r.out.error !== 'failed') return { ok: false, refusal: r.out as { error: string } };
    throw new Error(`evolve-missions ${argv[0]}: exit ${r.code} ${JSON.stringify(r.out)}`);
  };
  return {
    async halted() { const r = await call(['halted']); return { halted: r.out.halted === true, ...(typeof r.out.reason === 'string' ? { reason: r.out.reason } : {}) }; },
    async recover() { const r = await call(['recover']); return (r.out.recovered as string[]) ?? []; },
    async next() {
      const r = await call(['next']);
      if (r.out.halted === true) return { mission: null, halted: String(r.out.reason) };
      const m = r.out.mission as Mission | null;
      return { mission: m };
    },
    async file(owner, text) { const r = await call(['file', '--owner', owner, '--text', text]); return { id: String(r.out.id) }; },
    progress: (id, body) => write(['progress', id], body),
    finish: (id, body) => write(['finish', id], body),
    approved: (id) => write(['approved', id]),
    async config() {
      const r = await call(['config']);
      if (r.code !== 0) throw new Error(`evolve-missions config: exit ${r.code} ${JSON.stringify(r.out)}`);
      // the CLI's output has exactly the host CliConfig's keys
      expect(Object.keys(r.out).sort()).toEqual(['queuedIdeas', 'revertRequests', 'settings']);
      return r.out as unknown as CliConfig;
    },
    async sync(p) {
      const r = await call(['sync'], p);
      if (r.code !== 0 || r.out.ok !== true) throw new Error(`evolve-missions sync: exit ${r.code} ${JSON.stringify(r.out)}`);
    },
    async settingsPause(reason) {
      const r = await call(['settings-pause'], { reason });
      if (r.code !== 0) throw new Error(`evolve-missions settings-pause: exit ${r.code} ${JSON.stringify(r.out)}`);
    },
    async settingsResume() {
      const r = await call(['settings-resume']);
      if (r.code !== 0) throw new Error(`evolve-missions settings-resume: exit ${r.code} ${JSON.stringify(r.out)}`);
    },
    async signals() {
      const r = await call(['signals']);
      if (r.code !== 0) throw new Error(`evolve-missions signals: exit ${r.code} ${JSON.stringify(r.out)}`);
      expect(Object.keys(r.out).sort()).toEqual(['halts', 'missions']);
      return r.out as unknown as CliSignals;
    },
    async fileIdea(idea) {
      const r = await call(['file', '--origin', 'idea'], idea);
      if (r.code !== 0 || typeof r.out.id !== 'string') throw new Error(`evolve-missions file --origin idea: exit ${r.code} ${JSON.stringify(r.out)}`);
      return { id: r.out.id };
    },
    async settingsSet(patch) {
      const r = await call(['settings-set'], patch);
      if (r.code !== 0) throw new Error(`evolve-missions settings-set: exit ${r.code} ${JSON.stringify(r.out)}`);
    },
  };
}

type Plan = {
  reviewer?: (attempt: number) => { ok: boolean; concerns: string[] };
  diff?: (attempt: number) => { text: string; files: { path: string; status: 'A' | 'M' | 'D' | 'R' }[]; stat: string };
  deploys?: DeployAnswer[];
  /** runs after each mission write (e.g. to pause the mission through the API) */
  afterWrite?: (cmd: string, body: any) => Promise<void>;
  engineer?: (attempt: number) => EngineerResult;
  /** the GM's idea call (step 3, Task 6) */
  idea?: () => WorkshopRun;
};

function fakeRunner(plan: Plan = {}) {
  const history: HistoryEntry[] = [];
  const bodies: { cmd: string; body: unknown; code: number; out: unknown }[] = [];
  const refs: Record<string, string> = {};
  const recorded: Record<string, DeployAnswer['result']> = {};
  const deploys = [...(plan.deploys ?? [])];
  const missions = realMissions(bodies);
  const wrapped: MissionCli = {
    ...missions,
    async progress(id, body) { const r = await missions.progress(id, body); await plan.afterWrite?.('progress', body); return r; },
    async finish(id, body) { const r = await missions.finish(id, body); await plan.afterWrite?.('finish', body); return r; },
  };
  let attemptNow = 0;
  let now = Date.parse('2026-11-27T10:00:00Z');
  let paused: string | null = null;
  let quota: { until: number; reason: string } | null = null;
  const churn: ChurnEntry[] = [];
  /** the Guard's history.jsonl: each deploy adds its checks and outcome lines */
  const guard: unknown[] = [];
  let pid = 0;
  const fx: RunnerEffects = {
    missions: wrapped,
    async secrets() { return [SECRET]; },
    async paused() { return paused; },
    async writePaused(r) { paused = r; },
    async clearPaused() { const was = paused !== null; paused = null; return was; },
    async readHistory() { return history.map((e) => ({ ...e })); },
    async appendHistory(e) { history.push({ at: new Date(now).toISOString(), ...e }); },
    async lock() { return async () => {}; },
    async sweep() { return []; },
    async killWorkers() { return []; },
    holdsLock: () => true,
    async liveSha() { return BASE; },
    async exportTree(id, attempt) { attemptNow = attempt; return `/changes/${id}/a${attempt}`; },
    async engineer(o) { return plan.engineer?.(o.attempt) ?? { ok: true, report: `{"goal":"denser rows","changed":"web/src/a.ts","attempt":${o.attempt}}`, timedOut: false }; },
    async commit() { return shaOf(attemptNow); },
    async injectFailure() { throw new Error('not in this test'); },
    async diff() { return plan.diff?.(attemptNow) ?? { text: diffOf('web/src/a.ts', [`export const rows = ${attemptNow};`]), files: [{ path: 'web/src/a.ts', status: 'M' }], stat: ' web/src/a.ts | 1 +' }; },
    async importObjects() {},
    async typecheck() { return { ok: true, log: '' }; },
    async reviewer() { return plan.reviewer?.(attemptNow) ?? { ok: true, concerns: [] }; },
    async resolveRef(ref) { return refs[ref] ?? null; },
    async setRef(ref, sha) { refs[ref] = sha; },
    async deleteRef(ref) { delete refs[ref]; },
    async removeChange() {},
    async deploy(o, onStep) {
      const a = deploys.shift() ?? { code: 0, result: { outcome: 'live' }, stderr: '' };
      onStep({ step: 'build', event: 'start' });
      onStep({ step: 'build', event: 'end', ok: true, detail: 'axion-app:x' });
      recorded[o.sha] = a.result;
      const at = new Date(now).toISOString();
      guard.push({ at, sha: o.sha, step: 'checks', event: 'end', ok: true, detail: 'passed 4878 (baseline 4822)' });
      if (a.result?.outcome === 'rolled_back') guard.push({ at: new Date(now - 130_000).toISOString(), sha: o.sha, step: 'switch', event: 'end', ok: true });
      if (a.result) guard.push({ at, sha: o.sha, step: 'record', event: 'outcome', ...a.result });
      return a;
    },
    async guardOutcome(sha) { return recorded[sha] ?? null; },
    async guardBusy() { return false; },
    async guardDeploying() { return null; },
    async wentLive() { return null; },
    now: () => now,
    async sleep(ms) { now += ms; },
    log() {},
    stopping: () => false,
    async quotaPause() { return quota; },
    async writeQuotaPause(until, reason) { quota = { until, reason }; },
    async clearQuotaPause() { quota = null; },
    async readChurn() { return churn.map((e) => ({ ...e })); },
    async appendChurn(e) { churn.push({ at: new Date(now).toISOString(), ...e }); },
    async patchId() { return (++pid).toString(16).padStart(40, '0'); },
    async guardLines() { return guard.map((l) => ({ ...(l as object) })); },
    async writeScorecard() {},
    async rawSignals() { return { guard: guard.map((l) => ({ ...(l as object) })), runner: history.map((e) => ({ ...e })), logs: '', backlog: '', cli: await wrapped.signals() }; },
    async idea() { return plan.idea?.() ?? { ok: true, text: '<ideas>[]</ideas>', timedOut: false }; },
    async judge() { return { ok: true, text: '{"ok": true, "concerns": []}', timedOut: false }; },
  };
  return { fx, bodies, history, refs, advance: (ms: number) => { now += ms; }, quota: () => quota };
}

const pres = async (id: string) => (await t.pool.query('select status, presentation from missions where id=$1', [id])).rows[0] as { status: string; presentation: Record<string, any> };
const fileOne = async (text: string) => {
  const r = await runCli(['file', '--owner', 'Luca', '--text', text], { pool: t.pool });
  expect(r.code, JSON.stringify(r.out)).toBe(0);
  return String(r.out.id);
};

describe('the runner loop through the real mission CLI (M12: bodies and schemas cannot drift)', () => {
  it('a reviewer retry then live: every progress/finish body is accepted; attempt 2 starts with attempt 1\'s change fields cleared (M4)', async () => {
    const id = await fileOne('Make the missions list denser.');
    const seenAtAttempt2: Record<string, unknown>[] = [];
    const f = fakeRunner({
      reviewer: (a) => (a === 1 ? { ok: false, concerns: ['no test for the new density'] } : { ok: true, concerns: [] }),
      afterWrite: async (cmd, body) => { if (cmd === 'progress' && body.clear && body.evolve.attempt === 2) seenAtAttempt2.push((await pres(id)).presentation.evolve); },
    });
    const r = await once(f.fx, { inject: false });
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('live');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(f.bodies.filter((b) => b.cmd === 'progress').length).toBeGreaterThan(8);
    const m = await pres(id);
    expect(m.status).toBe('completed');
    expect(m.presentation.evolve).toMatchObject({ state: 'live', attempt: 2, commit: shaOf(2), base: BASE, guard: { outcome: 'live' } });
    expect(m.presentation.evolve.report).toContain('"attempt":2');
    // M4: right after attempt 2's first write nothing of attempt 1's commit, files, report or checks is left
    expect(seenAtAttempt2).toHaveLength(1);
    for (const k of ['commit', 'filesChanged', 'diffStat', 'report', 'checks', 'guard', 'hits']) expect(seenAtAttempt2[0][k], k).toBeUndefined();
    expect(seenAtAttempt2[0]).toMatchObject({ state: 'working', attempt: 2, base: BASE });
    const log = (m.presentation.staffing.log as { by: string; text: string }[]).map((x) => x.by);
    expect(log).toEqual(expect.arrayContaining(['gm', 'web-dev-01', 'tester-01', 'release-01']));
    expect(JSON.stringify(m.presentation)).not.toContain(SECRET);
  });

  it('a protected change (R34: typechecked and reviewed first) waits for the owner; approve deploys it and completes the mission', async () => {
    const id = await fileOne('Tighten the Guard check.');
    const f = fakeRunner({
      diff: () => ({ text: diffOf('evolve/guard/x.ts', ['export const x = 1;']), files: [{ path: 'evolve/guard/x.ts', status: 'A' }], stat: ' evolve/guard/x.ts | 1 +' }),
      reviewer: () => ({ ok: true, concerns: ['touches the Guard: the owner decides'] }),
    });
    const r = await once(f.fx, { inject: false });
    expect(r.kind === 'change' && r.outcome.outcome).toBe('needs_owner');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    let m = await pres(id);
    expect(m.status).toBe('waiting_approval');
    expect(m.presentation.evolve).toMatchObject({ state: 'needs_owner', commit: shaOf(1), hits: ['protected: evolve/guard/x.ts'] });
    expect(m.presentation.summary).toContain('reviewer (tester-01) accepted the change. Notes: touches the Guard');
    expect(m.presentation.summary).toContain(`axion-evolve approve ${id}`);
    const a = await approve(f.fx, id);
    expect(a.code, a.message).toBe(0);
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    m = await pres(id);
    expect(m.status).toBe('completed');
    expect(m.presentation.evolve).toMatchObject({ state: 'live', commit: shaOf(1) });
  });

  it('three Guard rejections at checks end the mission failed (state rejected) with the reason; a rolled-back deploy ends rolled_back', async () => {
    const id = await fileOne('Add a filter.');
    const rej = (): DeployAnswer => ({ code: 1, result: { outcome: 'rejected', failedStep: 'checks', reason: 'checks failed: 2 failed\nFAIL x.test.ts' }, stderr: '' });
    const f = fakeRunner({ deploys: [rej(), rej(), rej()] });
    await once(f.fx, { inject: false });
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    const m = await pres(id);
    expect(m.status).toBe('failed');
    expect(m.presentation.evolve).toMatchObject({ state: 'rejected', attempt: 3, guard: { outcome: 'rejected', failedStep: 'checks' } });
    const id2 = await fileOne('Add a sort.');
    const g = fakeRunner({ deploys: [{ code: 1, result: { outcome: 'rolled_back', failedStep: 'watch', reason: 'watch failed' }, stderr: '' }] });
    g.advance(3_600_000); // its commit shaOf(1) is f's first one: another outcome time, another scorecard row
    await once(g.fx, { inject: false });
    expect(g.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect((await pres(id2)).presentation.evolve).toMatchObject({ state: 'rolled_back', guard: { outcome: 'rolled_back', failedStep: 'watch' } });
    // step 3 (F9/D7): every synced row (failedStep, reason, rollbackSeconds) is accepted by the real sync, none skipped
    const syncs = [...f.bodies, ...g.bodies].filter((b) => b.cmd === 'sync');
    expect(syncs.length).toBe(2);
    for (const b of syncs) expect(b.out).toMatchObject({ ok: true, skipped: 0 });
    const rows = (await t.pool.query('select outcome, failed_step, reason, rollback_seconds, mission_id from evolve_changes order by outcome_at, commit')).rows;
    expect(rows.filter((r) => r.outcome === 'rejected')).toHaveLength(3);
    expect(rows.find((r) => r.outcome === 'rolled_back')).toMatchObject({ failed_step: 'watch', reason: 'watch failed', rollback_seconds: 130, mission_id: id2 });
  });

  it('I3: the owner pauses the mission mid-change → the next write is refused, the change stops and recover marks it failed (not left working)', async () => {
    const id = await fileOne('Rename a label.');
    let paused = false;
    const f = fakeRunner({
      afterWrite: async (cmd, body) => {
        if (!paused && cmd === 'progress' && body.by === 'tester-01') {
          paused = true;
          expect((await A.admin.req('POST', `/missions/${id}/actions/pause`, {}, key())).status).toBe(200);
        }
      },
    });
    const r = await once(f.fx, { inject: false });
    expect(r.kind === 'change' && r.outcome.outcome).toBe('gone');
    const m = await pres(id);
    expect(m.status).toBe('paused');
    expect(m.presentation.evolve.state).toBe('failed');
    expect(f.bodies.some((b) => b.cmd === 'progress' && b.code === 1)).toBe(true);
    expect(f.bodies.filter((b) => b.cmd === 'recover').length).toBe(2);
  });

  it('step 3: once and approve run against the real config/sync bodies (no settings row → host limits, ideas off); every synced row is accepted', async () => {
    const id = await fileOne('Make the missions list denser.');
    const f = fakeRunner();
    const r = await once(f.fx, { inject: false });
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('live');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    const cfg = f.bodies.find((b) => b.cmd === 'config')!;
    expect(cfg.out).toMatchObject({ settings: null, revertRequests: [], queuedIdeas: 0 });
    const sync = f.bodies.filter((b) => b.cmd === 'sync');
    expect(sync).toHaveLength(1);
    expect(sync[0].out).toEqual({ ok: true, upserted: 1, skipped: 0 });
    const st = (await t.pool.query('select status from evolve_runner_status')).rows[0].status;
    expect(st.limits).toEqual({ changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false });
    expect(st).toMatchObject({ paused: null, quotaUntil: null, changesToday: 1, streak: 0 });
    const row = (await t.pool.query('select commit, outcome, mission_id, origin, tests_passed from evolve_changes')).rows;
    expect(row).toEqual([{ commit: shaOf(1), outcome: 'live', mission_id: id, origin: 'owner', tests_passed: 4878 }]);
    // approve: a held protected change, the settings read through the real config body
    const id2 = await fileOne('Tighten the Guard check.');
    const g = fakeRunner({ diff: () => ({ text: diffOf('evolve/guard/x.ts', ['export const x = 1;']), files: [{ path: 'evolve/guard/x.ts', status: 'A' }], stat: '' }) });
    await once(g.fx, { inject: false });
    const a = await approve(g.fx, id2);
    expect(a.code, a.message).toBe(0);
    expect(g.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(g.bodies.filter((b) => b.cmd === 'config').length).toBe(2);
  });

  it('step 3: finish requeue and noop bodies accept what the runner sends; a requeued mission is claimed again', async () => {
    const id = await fileOne('Add a filter.');
    const until = Date.parse('2026-11-27T12:00:00Z');
    const f = fakeRunner({ engineer: () => ({ ok: false, report: '', timedOut: false, error: 'CLI error', quota: { until } }) });
    const r = await once(f.fx, { inject: false });
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('requeued');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(f.quota()?.until).toBe(until);
    let m = await pres(id);
    expect(m.status).toBe('running');
    expect(m.presentation.evolve.state).toBe('queued');
    const n = await runCli(['next'], { pool: t.pool });
    expect((n.out.mission as { id: string }).id).toBe(id);
    const missions = realMissions([]);
    expect(await missions.finish(id, { outcome: 'noop', text: 'Nothing to change: the revert target is already gone.', evolve: { attempt: 1 } })).toEqual({ ok: true });
    m = await pres(id);
    expect(m.status).toBe('completed');
    expect(m.presentation.evolve.state).toBe('noop');
  });

  it('step 3: settings-pause from the host halts the claim (the reason on stdin, no --by); settings-resume lifts it', async () => {
    await fileOne('Rename a label.');
    const f = fakeRunner();
    await f.fx.missions.settingsPause('C7 proof');
    const h = await f.fx.missions.halted();
    expect(h.halted).toBe(true);
    expect(h.reason).toMatch(/^paused in Settings › Evolution by .+: C7 proof$/);
    const r = await once(f.fx, { inject: false });
    expect(r).toMatchObject({ kind: 'halted' });
    expect(f.bodies.filter((b) => b.cmd === 'sync').at(-1)!.out).toMatchObject({ ok: true, skipped: 0 });
    expect((await t.pool.query('select status from evolve_runner_status')).rows[0].status.paused).toMatch(/C7 proof/);
    await f.fx.missions.settingsResume();
    expect((await f.fx.missions.halted()).halted).toBe(false);
    expect((await once(f.fx, { inject: false })).kind).toBe('change');
  });

  it('step 3 (Task 6, D7): the host IDEA_LIMITS (and isCanonicalArea) equal the CLI\'s; an idea at the maximum lengths is filed by the real body', async () => {
    expect(HOST_IDEA_LIMITS).toEqual(CLI_IDEA_LIMITS);
    for (const a of ['**', '*', '.', '/', './x', 'a//b', 'a/../b', 'web/src/', 'web src', 'x'.repeat(121), '', 'web', 'web/src/features/mission', '@x/y+z_w-v.ts']) {
      expect(hostIsCanonicalArea(a), a).toBe(cliIsCanonicalArea(a));
    }
    // an idea at the maximum lengths is accepted by the real `file --origin idea`
    const L = HOST_IDEA_LIMITS;
    const max: HostIdeaInfo = { title: 'T'.repeat(L.title.max), goal: 'G'.repeat(L.goal.max), check: 'C'.repeat(L.check.max), why: 'W'.repeat(L.why.max),
      area: Array.from({ length: L.area.max }, (_, i) => `web/src/a${i}/${'p'.repeat(L.area.entryMax - 12)}`) };
    expect(max.area.every((a) => a.length <= L.area.entryMax && hostIsCanonicalArea(a))).toBe(true);
    const { id: maxId } = await realMissions([]).fileIdea(max);
    expect((await pres(maxId)).presentation).toMatchObject({ origin: 'idea', idea: max, filedBy: 'gm' });
  });

  it('step 3 (Task 6): fileIdea and signals run against the real bodies: once with ideas on and no owner mission files the GM\'s idea, then claims and runs it', async () => {
    const m = realMissions([]);
    // ideas on through the real settings-set; once: no owner mission → signals → the GM's idea → filed → claimed and live
    await m.settingsSet({ ideasEnabled: true });
    const idea: HostIdeaInfo = { title: 'Collapse the files list after 20 files', goal: 'Long file lists push the change report off the screen; collapse them.',
      check: 'a web test renders 25 files and sees 20 plus a show-more button', area: ['web/src/features/mission'], why: 'the backlog asks for it' };
    const f = fakeRunner({ idea: () => ({ ok: true, text: `<ideas>${JSON.stringify([idea])}</ideas>`, timedOut: false }) });
    const r = await once(f.fx, { inject: false });
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('live');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    const cmds = f.bodies.map((b) => b.cmd);
    expect(cmds.indexOf('signals')).toBeGreaterThan(-1);
    expect(cmds.indexOf('file')).toBeGreaterThan(cmds.indexOf('signals'));
    const sig = f.bodies.find((b) => b.cmd === 'signals')!.out as CliSignals;
    for (const x of sig.missions) expect(Object.keys(x).every((k) => ['id', 'title', 'origin', 'state', 'status', 'updatedAt', 'revertOf'].includes(k))).toBe(true);
    const id = r.kind === 'change' ? r.outcome.mission : '';
    const p = await pres(id);
    expect(p.status).toBe('completed');
    expect(p.presentation).toMatchObject({ origin: 'idea', idea, filedBy: 'gm', evolve: { state: 'live' } });
    expect(f.history.find((h) => (h.event as string) === 'idea')).toMatchObject({ outcome: 'filed', mission: id });
    expect(f.history.find((h) => h.event === 'claim')).toMatchObject({ mission: id, origin: 'idea' });
  });

  it('a body the CLI would refuse (an unknown evolve key) is exit 2, so drift is loud', async () => {
    const id = await fileOne('Anything.');
    await runCli(['next'], { pool: t.pool });
    const bad = await runCli(['progress', id], { pool: t.pool, stdin: async () => JSON.stringify({ by: 'gm', text: 'x', evolve: { state: 'working', nope: 1 } }) });
    expect(bad.code).toBe(2);
    const badClear = await runCli(['progress', id], { pool: t.pool, stdin: async () => JSON.stringify({ by: 'gm', text: 'x', evolve: { state: 'working' }, clear: ['state'] }) });
    expect(badClear.code).toBe(2);
  });
});
