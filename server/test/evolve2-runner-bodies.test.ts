import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { runCli, IDEA_LIMITS as CLI_IDEA_LIMITS, isCanonicalArea as cliIsCanonicalArea } from '../src/cli/evolve-missions.ts';
import { approve, once } from '../../evolve/runner/loop.ts';
import type { ChangeRow as HostChangeRow, CliConfig, CliSignals, DeployAnswer, EvolveRunnerStatus as HostRunnerStatus, HistoryEntry, MissionCli, RevertResult, RunnerEffects, WriteResult } from '../../evolve/runner/loop.ts';
import type { IdeaInfo as HostIdeaInfo, Mission } from '../../evolve/runner/prompts.ts';
import { IDEA_LIMITS as HOST_IDEA_LIMITS, isCanonicalArea as hostIsCanonicalArea } from '../../evolve/runner/ideas.ts';
import type { WorkshopRun } from '../../evolve/runner/workshop.ts';
import type { IdeaInfo } from '../../web/src/data/types.ts';
import type { DbSettings } from '../../evolve/runner/limits.ts';
import type { ChurnEntry } from '../../evolve/runner/churn.ts';
import type { EngineerResult } from '../../evolve/runner/workshop.ts';
import { benchRunOf, evidenceOf, populationMembersOf, strategyOfCli, strategyRowsOf } from '../../evolve/runner/effects.ts';
import { oneOffStep, selfImproveTick } from '../../evolve/runner/selfimprove.ts';
import { parseTaskSet } from '../../evolve/runner/bench.ts';
import { SEQUENTIAL, barText } from '../../evolve/runner/calibrate.ts';
import { HOST_LIMITS } from '../../evolve/runner/limits.ts';
import { closeLeftoverBenchRuns, runBench } from '../../evolve/runner/bench.ts';
import type { BenchTask, GuardTestAnswer } from '../../evolve/runner/bench.ts';
import type { ChangeRow } from '../src/evolve-loop/store.ts';
import type { EvolveOutcomeRecord, EvolveRunnerStatus, EvolveSettings } from '../../shared/contracts/src/evolve-loop.ts';
import type { MeasureAnswer, MissionOutcome } from '../../evolve/runner/outcome-tick.ts';
import type { OutcomeRecord } from '../../evolve/runner/outcome.ts';
import { loadJourneyContract } from '../../evolve/runner/prompts.ts';
import { contractMarkers } from '../../evolve/guard/measure-types.ts';
import type { JourneyRun, MeasureMetrics } from '../../evolve/guard/measure-types.ts';

// D7 (step 3): the runner's host copies of the CLI's shapes are the same types (tsc fails here when one side drifts)
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
// step 5 (Minor 5): the host copy reads attackerEnabled as optional (absent from an older image's `config`); every other field is the same.
// step 6 (Task 4b): the two outcome switches are optional in the host copy too (absent from an older image's `config`: C6)
// step 9: benchWeeklyMinutes is optional in the host copy too (absent from an older image's `config` → 240, S9-R3)
type HostSettingsView = Omit<EvolveSettings, 'attackerEnabled' | 'outcomeEnabled' | 'chatCheckEnabled' | 'benchWeeklyMinutes'> & { attackerEnabled?: boolean; outcomeEnabled?: boolean; chatCheckEnabled?: boolean; benchWeeklyMinutes?: number };
// step 6: the mission's outcome record the runner sends (`outcome <M-id>`) is the contract's EvolveOutcomeRecord
const _pins: [Same<HostChangeRow, ChangeRow>, Same<HostRunnerStatus, EvolveRunnerStatus>, Same<DbSettings, HostSettingsView>, Same<HostIdeaInfo, IdeaInfo>,
  Same<MissionOutcome, EvolveOutcomeRecord>, Same<NonNullable<HostRunnerStatus['chat']>, NonNullable<EvolveRunnerStatus['chat']>>,
  Same<NonNullable<HostRunnerStatus['outcomes']>, NonNullable<EvolveRunnerStatus['outcomes']>>] = [true, true, true, true, true, true, true];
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
    async next(o) {
      const r = await call(['next', ...(o?.revertOnly ? ['--revert-only'] : [])]);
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
      // the CLI's output has exactly the host CliConfig's keys (step 7: population, the C6 capability flag; step 8: sequential; step 13: screening)
      expect(Object.keys(r.out).sort()).toEqual(['population', 'queuedIdeas', 'revertRequests', 'screening', 'sequential', 'settings', 'steps']);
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
    async fileRevert(q) {
      // step 6: the outcome check's revert (`--by-system evolve-outcome --why <rule>|demo`), as effects.ts builds its argv
      const r = await call(['file', '--origin', 'revert', '--of', q.mission, '--commit', q.commit,
        ...('bySystem' in q ? ['--by-system', q.bySystem, ...(q.why !== undefined ? ['--why', q.why] : [])] : ['--by', q.by])]);
      if (r.code === 0 && typeof r.out.id === 'string') return { id: r.out.id };
      if (r.code === 1 && r.out.error === 'revert_exists' && typeof r.out.id === 'string') return { exists: r.out.id };
      throw new Error(`evolve-missions file --origin revert: exit ${r.code} ${JSON.stringify(r.out)}`);
    },
    // step 6 (Task 4b): the outcome record of a live change and the chat alert, with the bodies effects.ts sends
    recordOutcome: (id, body) => write(['outcome', id], { commit: body.commit, outcome: body.outcome }),
    async chatAlert(a) {
      const r = await call(['chat-alert'], { at: a.at, score: a.score, failed: a.failed });
      if (r.code !== 0 || typeof r.out.created !== 'boolean') throw new Error(`evolve-missions chat-alert: exit ${r.code} ${JSON.stringify(r.out)}`);
      return { created: r.out.created, id: typeof r.out.id === 'string' ? r.out.id : null };
    },
    // step 4 (Task 3): the real CLI's strategy commands, as effects.ts calls them; every body is checked
    async strategyActive() {
      const r = await call(['strategy-active']);
      if (r.code === 2 && r.out.error === 'usage') throw Object.assign(new Error('evolve-missions strategy-active: unknown command'), { unsupported: true });
      if (r.code !== 0) throw new Error(`evolve-missions strategy-active: exit ${r.code} ${JSON.stringify(r.out)}`);
      return strategyOfCli(r.out);
    },
    async strategySeed(g) {
      const r = await call(['strategy-seed'], g);
      if (r.code !== 0 || typeof r.out.seeded !== 'boolean') throw new Error(`evolve-missions strategy-seed: exit ${r.code} ${JSON.stringify(r.out)}`);
      return r.out.seeded;
    },
    // step 4 (Task 5): the bench commands, with the bodies effects.ts sends
    async claimable() {
      const r = await call(['claimable']);
      if (r.code !== 0 || typeof r.out.claimable !== 'boolean') throw new Error(`evolve-missions claimable: exit ${r.code} ${JSON.stringify(r.out)}`);
      return r.out.halted === true ? { claimable: false, halted: String(r.out.reason) } : { claimable: r.out.claimable };
    },
    async strategyList() {
      const r = await call(['strategy-list']);
      if (r.code !== 0 || !Array.isArray(r.out.strategies)) throw new Error(`evolve-missions strategy-list: exit ${r.code} ${JSON.stringify(r.out)}`);
      return strategyRowsOf(r.out);
    },
    benchStart: (b) => write(['bench-start'], { id: b.id, strategyVersion: b.strategyVersion, split: b.split, benchBase: b.benchBase, purpose: b.purpose }),
    benchResult: (b) => write(['bench-result'], { runId: b.runId, taskId: b.taskId, solved: b.solved, failedStep: b.failedStep, engineerSeconds: b.engineerSeconds, filesChanged: b.filesChanged }),
    benchEnd: (b) => write(['bench-end'], { runId: b.runId, state: b.state, solved: b.solved, total: b.total, engineerSeconds: b.engineerSeconds }),
    async benchCountToday(purpose) {
      const r = await call(['bench-count-today'], { purpose });
      if (r.code !== 0 || typeof r.out.count !== 'number') throw new Error(`evolve-missions bench-count-today: exit ${r.code} ${JSON.stringify(r.out)}`);
      return r.out.count;
    },
    async benchCached(q) {
      const r = await call(['bench-cached'], q);
      if (r.code !== 0) throw new Error(`evolve-missions bench-cached: exit ${r.code} ${JSON.stringify(r.out)}`);
      return benchRunOf(r.out.run);
    },
    // step 4 (Task 6): the self-improvement cycle's commands, with the bodies effects.ts sends
    async strategyEvidence(q) {
      const r = await call(['strategy-evidence'], { since: q.since, excludeMissions: q.excludeMissions, limit: q.limit });
      if (r.code !== 0) throw new Error(`evolve-missions strategy-evidence: exit ${r.code} ${JSON.stringify(r.out)}`);
      return evidenceOf(r.out);
    },
    async strategyCandidate(c) {
      const r = await call(['strategy-candidate'], { parentVersion: c.parentVersion, engineerGuidance: c.engineerGuidance, ideaGuidance: c.ideaGuidance, rationale: c.rationale });
      if (r.code === 0 && typeof r.out.version === 'number') return { ok: true, version: r.out.version };
      if (r.code === 1 && typeof r.out.error === 'string' && r.out.error !== 'failed') return { ok: false, refusal: r.out as { error: string } };
      throw new Error(`evolve-missions strategy-candidate: exit ${r.code} ${JSON.stringify(r.out)}`);
    },
    strategyDecide: (d) => write(['strategy-decide'], { version: d.version, state: d.state, reason: d.reason, bench: d.bench }),
    // step 7 (Task 4a): the population commands, with the bodies effects.ts sends (strict schemas: a drift is exit 2 and throws here)
    async benchResults(q) {
      const r = await call(['bench-results'], { strategyVersion: q.strategyVersion, benchBase: q.benchBase, split: q.split });
      if (r.code !== 0 || !Array.isArray(r.out.runs)) throw new Error(`evolve-missions bench-results: exit ${r.code} ${JSON.stringify(r.out)}`);
      return (r.out.runs as unknown[]).map((x) => benchRunOf(x)).filter((x): x is NonNullable<typeof x> => x !== null);
    },
    async benchUsage(q) {
      const r = await call(['bench-usage'], { benchBase: q.benchBase });
      if (r.code !== 0 || typeof r.out.weekSeconds !== 'number' || typeof r.out.oneOffSeconds !== 'number' || typeof r.out.rejudgeSeconds !== 'number') throw new Error(`evolve-missions bench-usage: exit ${r.code} ${JSON.stringify(r.out)}`);
      return { weekSeconds: r.out.weekSeconds, oneOffSeconds: r.out.oneOffSeconds, rejudgeSeconds: r.out.rejudgeSeconds };
    },
    async populationList(q) {
      const r = await call(['population-list'], { benchBase: q.benchBase });
      if (r.code !== 0 || !Array.isArray(r.out.members)) throw new Error(`evolve-missions population-list: exit ${r.code} ${JSON.stringify(r.out)}`);
      return populationMembersOf(r.out.members);
    },
    populationSet: (p) => write(['population-set'], p),
    // step 8: the re-judge's body is the RejudgeBody as is (strict schema: a drift is exit 2 and throws here)
    strategyRejudge: (r) => write(['strategy-rejudge'], r),
    selectionRecord: (x) => write(['selection-record'], x),
    // step 13 (S13-R2): not exercised here (the screening step is not run by these stubs)
    async benchTaskCounts() { return { tasks: [], seconds: 0 }; },
    // step 15: not exercised here (the step commands have their own test: evolve15-step-cli.test.ts)
    ...Object.fromEntries(['stepState', 'stepCreate', 'stepFreeze', 'stepPublish', 'stepGolive', 'stepEvent', 'stepRequest', 'stepTrainRuns', 'stepRequestsText', 'stepNotify', 'stepEvents', 'stepClose', 'stepFile', 'stepPin']
      .map((k) => [k, async () => { throw new Error(`${k} is not used by these tests`); }])) as unknown as Pick<MissionCli, 'stepState' | 'stepCreate' | 'stepFreeze' | 'stepPublish' | 'stepGolive' | 'stepEvent' | 'stepRequest' | 'stepTrainRuns' | 'stepRequestsText' | 'stepNotify' | 'stepEvents' | 'stepClose' | 'stepFile' | 'stepPin'>,
    async benchMargin(q) {
      const r = await call(['bench-margin'], q);
      if (r.code !== 0 || typeof r.out.flips !== 'number') throw new Error(`evolve-missions bench-margin: exit ${r.code} ${JSON.stringify(r.out)}`);
      return { margin: r.out.margin as number | null, flips: r.out.flips };
    },
    async strategyActivate(a) {
      const r = await call(['strategy-activate'], { version: a.version });
      const v = (r.out.strategy as { version?: unknown } | undefined)?.version;
      if (r.code === 0 && typeof v === 'number') return { ok: true, version: v, retired: typeof r.out.retired === 'number' ? r.out.retired : null };
      if (r.code === 1 && typeof r.out.error === 'string' && r.out.error !== 'failed') return { ok: false, refusal: r.out as { error: string } };
      throw new Error(`evolve-missions strategy-activate: exit ${r.code} ${JSON.stringify(r.out)}`);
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
  // ---- step 3 (Task 7) ----
  /** the engineer's commit (default: shaOf(attempt)) */
  commit?: (attempt: number) => string;
  /** a diff by its base and sha (wins over `diff`): a revert's diffs are on the live commit and on the target's parent */
  diffOf?: (base: string, sha: string) => { text: string; files: { path: string; status: 'A' | 'M' | 'D' | 'R' }[]; stat: string } | undefined;
  revertCommit?: (o: { id: string; target: string; live: string; message: string }) => RevertResult;
  isAncestor?: (a: string, b: string) => boolean;
  /** evolve/main (default BASE) */
  liveSha?: () => string;
  // ---- step 4 (Task 5) ----
  benchTasks?: BenchTask[];
  /** the judge's answer for a task (default: every judge test passes) */
  guardTest?: (task: string) => GuardTestAnswer | Promise<GuardTestAnswer>;
  // ---- step 4 (Task 6) ----
  /** the GM's strategy proposal (default: one usable engineer guidance) */
  propose?: () => WorkshopRun;
  /** the judge's answer (the idea judge and the strategy screen; default: ok) */
  judge?: () => WorkshopRun;
  // ---- step 5 (final review Minor 5): the attack (the Workshop, git and the Guard are fakes; every body goes through the real CLI) ----
  attack?: {
    /** the attacker's commit on the candidate for an attempt (null: it wrote nothing) */
    commit: (attempt: number) => { text: string; files: { path: string; status: 'A' | 'M' | 'D' | 'R' }[]; stat: string } | null;
    /** the Guard's answer on the attack ref (default: every attack file passes) */
    guard?: (attempt: number, scripts: string[], serverTests: string[]) => GuardTestAnswer;
    /** the referee's answer (default: invalid) */
    referee?: (attempt: number) => WorkshopRun;
  };
  // ---- step 6 (Task 4b): the outcome check (the Guard is a fake; every mission body goes through the real CLI) ----
  /** `axion-guard measure` (default: never asked) */
  measure?: (o: { cand: string; base?: string; personas?: boolean; chatOnly?: boolean }) => MeasureAnswer;
  /** state.json's two shas (default: the newest went-live commit is active, BASE the previous one) */
  guardState?: () => { activeSha: string | null; previousSha: string | null };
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
  /** R41: the went-live record (appendHistory adds every `end` live) */
  const wentLive: { mission: string; commit: string; at: string }[] = [];
  /** step 6: outcomes.jsonl */
  const outcomes: OutcomeRecord[] = [];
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
    async appendHistory(e) {
      if (e.event === 'end' && e.outcome === 'live' && e.mission && e.commit) wentLive.push({ mission: e.mission, commit: e.commit, at: new Date(now).toISOString() });
      history.push({ at: new Date(now).toISOString(), ...e });
    },
    // ---- step 6 (Task 4b) ----
    async lastWentLive() { return wentLive.at(-1) ?? null; },
    async guardState() { return plan.guardState?.() ?? { activeSha: wentLive.at(-1)?.commit ?? BASE, previousSha: BASE }; },
    async guardMeasure(o) { if (!plan.measure) throw new Error('not in this test'); now += 300_000; return plan.measure(o); },
    async readOutcomes() { return outcomes.map((r) => JSON.parse(JSON.stringify(r)) as OutcomeRecord); },
    async appendOutcome(r) { outcomes.push(JSON.parse(JSON.stringify(r)) as OutcomeRecord); },
    async journeyMarkers() { return new Set(contractMarkers(loadJourneyContract())); },
    async injectSlowdown() { return 'd'.repeat(40); },
    async injectChatBreak() { return 'd'.repeat(40); },
    async lock() { return async () => {}; },
    // step 11: the approve marker and the replay (no approve runs in these tests)
    async approveWaiting() { return null; },
    async markApproveWaiting() {},
    async clearApproveWaiting() {},
    async replayHeld() { return { ok: false, reason: 'not used' }; },
    async sweep() { return []; },
    async killWorkers() { return []; },
    holdsLock: () => true,
    async liveSha() { return plan.liveSha?.() ?? BASE; },
    async exportTree(id, attempt) { attemptNow = attempt; return `/changes/${id}/a${attempt}`; },
    async engineer(o) { return plan.engineer?.(o.attempt) ?? { ok: true, report: `{"goal":"denser rows","changed":"web/src/a.ts","attempt":${o.attempt}}`, timedOut: false }; },
    async commit() { return plan.commit?.(attemptNow) ?? shaOf(attemptNow); },
    // step 4.1 (F1): the injected failure commit (its diff is the default one)
    async injectFailure() { return 'f'.repeat(40); },
    async diff(_dir, base, sha) { return plan.diffOf?.(base, sha) ?? plan.diff?.(attemptNow) ?? { text: diffOf('web/src/a.ts', [`export const rows = ${attemptNow};`]), files: [{ path: 'web/src/a.ts', status: 'M' }], stat: ' web/src/a.ts | 1 +' }; },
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
    // step 4.1 (F5): no unfinished deploy here, so startup never runs the Guard
    async guardDeployState() { return null; },
    async guardLock() { return null; },
    async guardRollback() { throw new Error('not in this test'); },
    async wentLive(id) { return [...wentLive].reverse().find((x) => x.mission === id)?.commit ?? null; },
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
    async judge(o) {
      if (plan.attack && o.name.includes('-referee-')) return plan.attack.referee?.(attemptNow) ?? { ok: true, text: '{"verdict": "invalid", "reason": "not asked for"}', timedOut: false };
      return plan.judge?.() ?? { ok: true, text: '{"ok": true, "concerns": []}', timedOut: false };
    },
    async revertCommit(o) { return plan.revertCommit?.(o) ?? { kind: 'noop', why: 'no revert in this test' }; },
    async isAncestor(a, b) { return plan.isAncestor?.(a, b) ?? true; },
    // step 4 (Task 4): the proof check; these diffs hold no test file, so it never runs here (guardTest below is the bench's)
    async baseWithTests() { throw new Error('not in this test'); },
    async injectVacuous() { throw new Error('not in this test'); },
    // step 5 (Task 3): the attacker. It runs only where the settings row has the Attacker on (otherwise each attempt is recorded
    // skipped through the real CLI, or nothing at all without a settings row); its Workshop run and git are fakes given by plan.attack
    async attackTree(id, attempt) { if (!plan.attack) throw new Error('not in this test'); return `/changes/${id}/a${attempt}-attack`; },
    async attacker() { if (!plan.attack) throw new Error('not in this test'); return { ok: true, text: 'wrote one attack file', timedOut: false }; },
    async attackCommit() {
      if (!plan.attack) throw new Error('not in this test');
      const d = plan.attack.commit(attemptNow);
      return d ? { sha: shaOf(9), diff: d } : null;
    },
    async removeAttackTree() {},
    async injectDefect() { throw new Error('not in this test'); },
    async restoreLine() { throw new Error('not in this test'); },
    // ---- step 4 (Task 5): the bench (git, the Guard and the trees are fakes; the CLI is real) ----
    // step 7 (S7-R14; final review F4): the rebuilt v2 set, and a tasks-v1.json beside it (here the same tasks, so the forbidden names and
    // the evidence start do not move); the step 4 path ignores both, the population path needs both (it fails closed without)
    async benchTasks() { return { benchBase: BASE, built: '2026-11-29T00:00:00Z', tasks: plan.benchTasks ?? [], skipped: [], dropTests: [], version: 2 }; },
    // step 13 (S13-R4): tasks-v1.json only (tasks.json is v2 here: the v2 + v1 path never reads another old set)
    async benchTasksOld(k: number) { return k === 1 ? { benchBase: BASE, built: '2026-11-29T00:00:00Z', tasks: plan.benchTasks ?? [], skipped: [], dropTests: [] } : null; },
    // step 13 (S13-R2): no reserve file in this test
    async benchReserve() { return null; },
    async stepPool() { return null; },
    async benchReserveOld() { return null; },
    async benchPrepare(o) { attemptNow = 1; return { changeDir: `/bench/${o.run}/${o.task}`, sha: shaOf(7) }; },
    async benchJudgeCommit() { return shaOf(8); },
    async guardTest(ref, scripts, serverTests) {
      if (plan.attack && ref.startsWith('incoming/evolve-attack-')) {
        return plan.attack.guard?.(attemptNow, scripts, serverTests) ?? { kind: 'ok', results: new Map([...scripts.map((x) => `web/scripts/${x}`), ...serverTests].map((p) => [p, true])) };
      }
      const task = /-(t[0-9-]+)$/.exec(ref)?.[1] ?? '';
      return (await plan.guardTest?.(task)) ?? { kind: 'ok', results: new Map((plan.benchTasks ?? []).find((x) => x.id === task)?.judgeTests.map((p) => [p, true]) ?? []) };
    },
    async benchRemove() {},
    // ---- step 4 (Task 6): the proposer (its tree and its Workshop run are fakes) ----
    async proposerTree(o) { return { changeDir: `/changes/${o.id}/a1`, removed: ['evolve/', 'server/test/', 'web/docs/', 'web/scripts/'], scrubbedFiles: 0 }; },
    async propose() { return plan.propose?.() ?? { ok: true, text: '{"engineerGuidance": "Read the callers of what you change first; keep the diff to the fewest files.", "rationale": "typecheck failures"}', timedOut: false }; },
  };
  return { fx, bodies, history, refs, churn, wentLive, outcomes, advance: (ms: number) => { now += ms; }, quota: () => quota };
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
    expect(cfg.out).toMatchObject({ settings: null, revertRequests: [], queuedIdeas: 0, population: true });
    const sync = f.bodies.filter((b) => b.cmd === 'sync');
    expect(sync).toHaveLength(1);
    expect(sync[0].out).toEqual({ ok: true, upserted: 1, skipped: 0 });
    const st = (await t.pool.query('select status from evolve_runner_status')).rows[0].status;
    expect(st.limits).toEqual({ changesPerDay: 48, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false });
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

  // final review Minor 5: an attacked change and the brake, with every body (evolve.attack, the status counts, settings-set) through the real CLI
  const attackFile = (id: string) => `web/scripts/attack-${id}-1.mjs`;
  const attackDiff = (id: string) => ({ text: diffOf(attackFile(id), ['console.log("the denser rows keep their titles");', 'process.exit(1);']),
    files: [{ path: attackFile(id), status: 'A' as const }], stat: '' });
  const DEFECT_VERDICT: WorkshopRun = { ok: true, text: '{"verdict": "defect", "reason": "an empty title is accepted; the mission asks to refuse it"}', timedOut: false };

  it('step 5 (Minor 5): an attacked change: a defect on attempt 1 (back to the engineer), survived on attempt 2, live; evolve.attack and the counts are accepted', async () => {
    await realMissions([]).settingsSet({ attackerEnabled: true });
    const id = await fileOne('Make the missions list denser.');
    const file = attackFile(id);
    const f = fakeRunner({ attack: {
      commit: () => attackDiff(id),
      guard: (attempt) => (attempt === 1
        ? { kind: 'ok', results: new Map([[file, false]]), tails: new Map([[file, '[untrusted output] FAIL an empty title was accepted']]) }
        : { kind: 'ok', results: new Map([[file, true]]) }),
      referee: () => DEFECT_VERDICT,
    } });
    const r = await once(f.fx, { inject: false });
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(r)).toBe('live');
    expect(r.kind === 'change' && r.outcome.attempt).toBe(2);
    // the records the runner sent: the defect of attempt 1, then attempt 2's survived (non-skipped, through the strict schema)
    const sent = f.bodies.filter((b) => b.cmd === 'progress' && (b.body as any)?.evolve?.attack).map((b) => (b.body as any).evolve.attack);
    expect(sent).toEqual([{ outcome: 'defect', files: 1, found: 1, invalid: 0, attempt: 1 }, { outcome: 'survived', files: 1, found: 0, invalid: 0, attempt: 2 }]);
    const p = await pres(id);
    expect(p.status).toBe('completed');
    expect(p.presentation.evolve).toMatchObject({ state: 'live', attack: { outcome: 'survived', files: 1, found: 0, invalid: 0, attempt: 2 } });
    // the status's 7-day counts (sync.runner.attacks) through the real sync
    const syncs = f.bodies.filter((b) => b.cmd === 'sync');
    expect(syncs.length).toBeGreaterThan(0);
    expect((syncs.at(-1)!.body as any).runner.attacks).toEqual({ survived: 1, defect: 1, invalid: 0, error: 0, sinceDays: 7 });
    expect(f.history.filter((h) => (h.event as string) === 'attack').map((h) => h.outcome)).toEqual(['defect', 'survived']);
  });

  it('step 5 (Minor 5): the brake turns the Attacker off through the real settings-set; the invalid attack never blocks the change', async () => {
    await realMissions([]).settingsSet({ attackerEnabled: true });
    const id = await fileOne('Make the missions list denser.');
    const f = fakeRunner({ attack: { commit: () => null } });
    // the switch was seen on before 7 invalid attacks (S5-R14); this change's invalid one is the 8th of 8
    const at = (s: number) => new Date(Date.parse('2026-11-27T10:00:00Z') - s * 1000).toISOString();
    f.history.push({ at: at(100), event: 'note', outcome: 'attacker_on' },
      ...Array.from({ length: 7 }, (_, i): HistoryEntry => ({ at: at(7 - i), event: 'attack', mission: `M-${300 + i}`, attempt: 1, outcome: 'invalid', reason: 'the attacker wrote no attack file (D6)' })));
    const r = await once(f.fx, { inject: false });
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(r)).toBe('live');
    expect(f.bodies.filter((b) => b.cmd === 'settings-set').map((b) => b.body)).toEqual([{ attackerEnabled: false }]);
    expect((await t.pool.query('select attacker_enabled from evolve_settings')).rows[0].attacker_enabled).toBe(false);
    expect((await pres(id)).presentation.evolve.attack).toMatchObject({ outcome: 'invalid', attempt: 1 });
    expect(f.history.find((h) => (h.event as string) === 'attack' && h.outcome === 'brake')?.reason).toMatch(/turned the Attacker off: 8 of the last 8/);
  });

  it('step 3 (Task 7): fileRevert runs against the real file --origin revert body (revert_exists on the second call)', async () => {
    const id = await fileOne('Make the missions list denser.');
    const f = fakeRunner();
    expect((await once(f.fx, { inject: false })).kind).toBe('change');
    expect((await pres(id)).presentation.evolve).toMatchObject({ state: 'live', commit: shaOf(1) });
    const m = realMissions([]);
    const req = { mission: id, commit: shaOf(1), by: A.adminId };
    const a = await m.fileRevert(req);
    expect('id' in a).toBe(true);
    const rid = 'id' in a ? a.id : '';
    expect(await m.fileRevert(req)).toEqual({ exists: rid });
    const p = await pres(rid);
    expect(p.status).toBe('running');
    expect(p.presentation).toMatchObject({ origin: 'revert', revertOf: { mission: id, commit: shaOf(1) }, filedBy: 'thumbs-down', staffing: { stage: 'working' } });
    // the host shape check accepts what the CLI's next sends back
    const n = await m.next();
    expect(n.mission).toMatchObject({ id: rid, origin: 'revert', revertOf: { mission: id, commit: shaOf(1) } });
  });

  // a change, a second one on top, a thumbs-down on the first: the revert is filed, claimed, built, typechecked and deployed
  const MISSION_AREA = 'web/src/features/mission';
  const areaDiff = (file: string, line: string) => ({ text: diffOf(file, [line]), files: [{ path: file, status: 'M' as const }], stat: ` ${file} | 1 +` });
  const C1 = '1'.repeat(40), C2 = '2'.repeat(40), C3 = '3'.repeat(40), C4 = '4'.repeat(40), PARENT = 'c'.repeat(40);
  const revertSha = (target: string) => `e${target.slice(1)}`;
  const thumbsDown = async (id: string) => expect((await A.admin.req('PUT', `/evolve/changes/${id}/thumb`, { vote: 'down' })).status).toBe(200);

  it('step 3 (Task 7): revert not the live tip → ok, Guard deploy, live, churn gets a reverted entry with the original commit\'s areas', async () => {
    let live = BASE;
    const seq = [C1, C2];
    const revertInputs: { target: string; live: string; message: string }[] = [];
    const f = fakeRunner({
      commit: () => seq[0],
      liveSha: () => live,
      diffOf: (base, sha) => (sha === C2 ? areaDiff('web/src/other/b.ts', 'export const b = 2;') : areaDiff(`${MISSION_AREA}/list.tsx`, `export const dense = ${base === PARENT && sha === C1 ? 'true' : 'false'};`)),
      revertCommit: (o) => { revertInputs.push(o); return { kind: 'ok', sha: revertSha(o.target), changeDir: `/changes/${o.id}/a1`, parent: PARENT }; },
      isAncestor: (a, b) => a === C1 && b === C2,
    });
    const idA = await fileOne('Make the missions list denser.');
    expect((await once(f.fx, { inject: false })).kind).toBe('change');
    live = seq.shift()!;
    const idB = await fileOne('Rename a label.');
    await once(f.fx, { inject: false });
    live = seq.shift()!;
    expect((await pres(idB)).presentation.evolve).toMatchObject({ state: 'live', commit: C2 });
    await thumbsDown(idA);
    const r = await once(f.fx, { inject: false });
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('live');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    const rid = r.kind === 'change' ? r.outcome.mission : '';
    expect(f.bodies.map((b) => b.cmd)).toEqual(expect.arrayContaining(['config', 'file', 'next']));
    expect(revertInputs).toEqual([{ id: rid, target: C1, live: C2, message: `This reverts commit ${C1} (owner thumbs-down on ${idA}).\n` }]);
    const p = await pres(rid);
    expect(p.status).toBe('completed');
    expect(p.presentation).toMatchObject({ origin: 'revert', revertOf: { mission: idA, commit: C1 }, evolve: { state: 'live', commit: revertSha(C1), base: C2, guard: { outcome: 'live' } } });
    expect(p.presentation.summary).toMatch(/undone \(reverted\)/);
    expect(f.churn.map((e) => [e.kind, e.mission, e.commit, e.areas])).toEqual([['reverted', idA, C1, [MISSION_AREA]]]);
    expect(f.history.find((h) => h.event === 'deploy' && h.mission === rid)?.revertOf).toMatchObject({ mission: idA, commit: C1, areas: [MISSION_AREA] });
    // the scorecard row of the revert is accepted with origin revert
    const rows = (await t.pool.query('select commit, outcome, mission_id, origin from evolve_changes order by commit')).rows;
    expect(rows).toContainEqual({ commit: revertSha(C1), outcome: 'live', mission_id: rid, origin: 'revert' });
    // the thumbs-down request is gone from config (one revert per commit)
    expect((await realMissions([]).config()).revertRequests).toEqual([]);
  });

  it('step 3 (Task 7): revert of a change already reverted → finish noop, nothing deployed', async () => {
    const f = fakeRunner({ revertCommit: () => ({ kind: 'noop', why: 'the change is already gone from the live code' }) });
    const id = await fileOne('Make the missions list denser.');
    await once(f.fx, { inject: false });
    await thumbsDown(id);
    const r = await once(f.fx, { inject: false });
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('noop');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    const rid = r.kind === 'change' ? r.outcome.mission : '';
    const p = await pres(rid);
    expect(p.status).toBe('completed');
    expect(p.presentation.evolve.state).toBe('noop');
    expect(p.presentation.summary).toMatch(/already gone from the live code/);
    expect(f.history.filter((h) => h.event === 'deploy').map((h) => h.mission)).toEqual([id]);
    expect(f.churn).toEqual([]);
  });

  it('step 3 (Task 7): two reverts plus a rolled-back change in web/src/features/mission → an idea in that area is dropped, an owner mission there still runs', async () => {
    const seq = [C1, C2, C3, C4];
    const rolledBack: DeployAnswer = { code: 1, result: { outcome: 'rolled_back', failedStep: 'watch', reason: 'watch failed' }, stderr: '' };
    const lv = (): DeployAnswer => ({ code: 0, result: { outcome: 'live' }, stderr: '' });
    const idea: HostIdeaInfo = { title: 'Collapse the files list after 20 files', goal: 'Long file lists push the change report off the screen; collapse them.',
      check: 'a web test renders 25 files and sees 20 plus a show-more button', area: [MISSION_AREA], why: 'the backlog asks for it' };
    const f = fakeRunner({
      commit: () => seq.shift()!,
      deploys: [lv(), lv(), lv(), lv(), rolledBack, lv()],
      diffOf: (_base, sha) => areaDiff(`${MISSION_AREA}/list.tsx`, `export const v = '${sha.slice(0, 4)}';`),
      revertCommit: (o) => ({ kind: 'ok', sha: revertSha(o.target), changeDir: `/changes/${o.id}/a1`, parent: PARENT }),
      idea: () => ({ ok: true, text: `<ideas>${JSON.stringify([idea])}</ideas>`, timedOut: false }),
    });
    const idA = await fileOne('Make the missions list denser.');
    await once(f.fx, { inject: false });
    const idB = await fileOne('Show the mission owner.');
    await once(f.fx, { inject: false });
    await thumbsDown(idA);
    await thumbsDown(idB);
    for (let i = 0; i < 2; i++) {
      const r = await once(f.fx, { inject: false });
      expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('live');
    }
    const idC = await fileOne('Sort the missions by owner.');
    const rc = await once(f.fx, { inject: false });
    expect(rc.kind === 'change' && rc.outcome).toMatchObject({ mission: idC, outcome: 'rolled_back' });
    expect(f.churn.map((e) => [e.kind, e.commit])).toEqual([['reverted', C1], ['reverted', C2], ['rolled_back', C3]]);
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    // ideas on, nothing queued: the GM's idea in that area is dropped (blocked), nothing filed
    await realMissions([]).settingsSet({ ideasEnabled: true });
    const ri = await once(f.fx, { inject: false });
    expect(ri.kind).toBe('idle');
    const line = f.history.filter((h) => (h.event as string) === 'idea').at(-1)!;
    expect(line.outcome).toBe('dropped');
    expect(line.reason).toMatch(/blocked area web\/src\/features\/mission/);
    // an owner mission in that area still runs (area blocking is for ideas only)
    const idD = await fileOne('Make the mission rows taller.');
    const rd = await once(f.fx, { inject: false });
    expect(rd.kind === 'change' && rd.outcome).toMatchObject({ mission: idD, outcome: 'live', commit: C4 });
    expect((await pres(idD)).presentation.evolve).toMatchObject({ state: 'live', commit: C4 });
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
  });

  // ---- step 6 (Task 4b): the outcome check through the real CLI ----
  const abSlow = (cand: string, base: string): MeasureMetrics => {
    const journeys: JourneyRun[] = [];
    for (const j of loadJourneyContract().journeys) for (const round of [1, 2, 3]) for (const side of ['base', 'cand'] as const) {
      journeys.push({ round, side, journey: j.name, ok: true, readyMs: (side === 'cand' && j.name === 'missions' ? 2600 : 1000) + round, failedRequests: 0, consoleErrors: [] });
    }
    return { v: 1, kind: 'ab', cand, base, order: [['base', 'cand'], ['cand', 'base'], ['base', 'cand']], journeys, chat: null, facts: null, seconds: 300 };
  };
  /** the worst chat check the sync must still accept: long texts, a secret, a NUL, an empty persona name, 12 answers, a huge ratio */
  const chatWorst = (cand: string): MeasureMetrics => ({ v: 1, kind: 'chat', cand, base: null, order: [], journeys: [], facts: null, seconds: 200, chat: { base: null, cand: {
    answersAsked: 12, answersCaused: 12,
    personas: ['', 'member-'.repeat(20), 'newcomer', 'owner'].map((persona, k) => ({ persona, judgeError: null, answers: ([1, 2, 3] as const).map((turn) => ({
      turn, question: `${'Which mission? '.repeat(40)}`, answer: `${SECRET} \u0000 ${'x'.repeat(900)}`, ms: 1000, failed: k === 0, score: k === 0 ? null : 1, why: `${'w'.repeat(400)}` })) })) } } });

  it('step 6: a reverted verdict writes evolve.outcome on the live mission and files the revert as evolve-outcome (claimed in the same tick); a revert is never measured on its mission; a worst-case chat check syncs and alerts once', async () => {
    let live = BASE;
    const f = fakeRunner({
      commit: () => C1,
      liveSha: () => live,
      guardState: () => ({ activeSha: live, previousSha: live === C1 ? BASE : C1 }),
      measure: (o) => ({ kind: 'ok', metrics: o.chatOnly ? chatWorst(o.cand) : abSlow(o.cand, o.base!) }),
      revertCommit: (o) => ({ kind: 'ok', sha: revertSha(o.target), changeDir: `/changes/${o.id}/a1`, parent: PARENT }),
      isAncestor: () => true,
    });
    await realMissions([]).settingsSet({ outcomeEnabled: true, chatCheckEnabled: false });
    const idA = await fileOne('Make the missions list denser.');
    expect((await once(f.fx, { inject: false })).kind).toBe('change');
    live = C1;
    const r = await once(f.fx, { inject: false });
    expect(f.bodies.filter((b) => b.code !== 0), JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toEqual([]);
    expect(r.kind === 'change' && r.outcome.outcome).toBe('live');
    const rid = r.kind === 'change' ? r.outcome.mission : '';
    expect(rid).not.toBe(idA);
    const pA = await pres(idA);
    expect(pA.status).toBe('completed');
    expect(pA.presentation.evolve).toMatchObject({ state: 'live', commit: C1, outcome: { verdict: 'reverted', rule: 'slower', journey: 'missions', revert: { mission: rid } } });
    expect(pA.presentation.summary).toMatch(/^Outcome check: reverted \(slower\)\. Live as 111111111111; a revert is filed \(M-\d+\): journey missions is slower/);
    const pR = await pres(rid);
    expect(pR.status).toBe('completed');
    expect(pR.presentation).toMatchObject({ origin: 'revert', revertOf: { mission: idA, commit: C1 }, filedBy: 'evolve-outcome', evolve: { state: 'live', commit: revertSha(C1) } });
    expect((await t.pool.query('select requested_by from evolve_reverts where commit = $1', [C1])).rows).toEqual([{ requested_by: 'evolve-outcome' }]);
    expect(f.bodies.find((b) => b.cmd === 'file')?.body).toBeUndefined();
    // the next tick: the revert went live; it is recorded skipped, never on its mission (T5-M3); the daily chat check runs
    live = revertSha(C1);
    await realMissions([]).settingsSet({ chatCheckEnabled: true });
    const n0 = f.bodies.length;
    expect((await once(f.fx, { inject: false })).kind).toBe('idle');
    const later = f.bodies.slice(n0);
    expect(later.filter((b) => b.code !== 0)).toEqual([]);
    expect(later.some((b) => b.cmd === 'outcome')).toBe(false);
    expect((await pres(rid)).presentation.evolve.outcome).toBeUndefined();
    expect(f.outcomes.filter((x) => x.kind === 'change').map((x) => [x.mission, x.verdict])).toEqual([[idA, 'reverted'], [rid, 'skipped']]);
    // the chat alert (score 1.x, 3 failed) is one notification; the sync with the worst-case chat status is accepted
    expect(later.filter((b) => b.cmd === 'chat-alert').map((b) => (b.out as { created: boolean }).created)).toEqual([true]);
    const sync = later.filter((b) => b.cmd === 'sync').at(-1)!;
    expect(sync.out).toMatchObject({ ok: true });
    const runner = (sync.body as { runner: EvolveRunnerStatus }).runner;
    expect(runner.outcomes).toEqual({ kept: 0, reverted: 1, error: 0, skipped: 1, sinceDays: 7 });
    expect(runner.chat?.last?.answers).toHaveLength(9);
    expect(JSON.stringify(runner)).not.toContain(SECRET);
    const notes = (await t.pool.query(`select title from notifications where category = 'evolution' and title = 'Chat quality needs a look'`)).rows;
    expect(notes).toHaveLength(1);
    // the same UTC day: no second chat check, no second alert
    const n1 = f.bodies.length;
    await once(f.fx, { inject: false });
    expect(f.bodies.slice(n1).some((b) => b.cmd === 'chat-alert')).toBe(false);
  });

  it('T4b-C7: at the day cap the outcome check\'s revert is claimed through the real next --revert-only; the queued owner mission is not', async () => {
    let live = BASE;
    const f = fakeRunner({
      commit: () => C1, liveSha: () => live, guardState: () => ({ activeSha: live, previousSha: live === C1 ? BASE : C1 }),
      measure: (o) => ({ kind: 'ok', metrics: abSlow(o.cand, o.base!) }),
      revertCommit: (o) => ({ kind: 'ok', sha: revertSha(o.target), changeDir: `/changes/${o.id}/a1`, parent: PARENT }), isAncestor: () => true,
    });
    await realMissions([]).settingsSet({ outcomeEnabled: true, changesPerDay: 1 } as never);
    const idA = await fileOne('Make the missions list denser.');
    expect((await once(f.fx, { inject: false })).kind).toBe('change');
    live = C1;
    const idB = await fileOne('Rename a label.');
    const r = await once(f.fx, { inject: false });
    expect(f.bodies.filter((b) => b.code !== 0), JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toEqual([]);
    expect(r.kind === 'change' && r.outcome.outcome).toBe('live');
    const rid = r.kind === 'change' ? r.outcome.mission : '';
    expect((await pres(rid)).presentation).toMatchObject({ origin: 'revert', revertOf: { mission: idA, commit: C1 }, evolve: { state: 'live' } });
    expect(f.bodies.filter((b) => b.cmd === 'next').map((b) => b.out)).toContainEqual(expect.objectContaining({ mission: expect.objectContaining({ id: rid }) }));
    expect((await pres(idB)).presentation.evolve).toBeUndefined();
    // still capped: the next tick claims nothing new (the revert's claim did not count, A's did)
    expect((await once(f.fx, { inject: false })).kind).toBe('cap');
    expect((await pres(idB)).presentation.evolve).toBeUndefined();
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

describe('step 4 (Task 3): the strategy through the real mission CLI', () => {
  it('an empty table is seeded with v1 at startup; the claim line and the synced row carry strategyVersion 1; every body is accepted', async () => {
    const id = await fileOne('Make the missions list denser.');
    const f = fakeRunner();
    const r = await once(f.fx, { inject: false });
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('live');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(f.bodies.filter((b) => b.cmd === 'strategy-seed')).toHaveLength(1);
    expect(f.history.find((h) => h.event === 'claim' && h.mission === id)?.strategyVersion).toBe(1);
    const sync = f.bodies.filter((b) => b.cmd === 'sync').at(-1)!;
    expect((sync.body as { changes: { mission?: string; strategyVersion?: number }[] }).changes.find((c) => c.mission === id)?.strategyVersion).toBe(1);
    expect((sync.out as { skipped?: number }).skipped ?? 0).toBe(0);
  });
});

describe('step 4 (Task 5): the replay benchmark through the real mission CLI', () => {
  const task = (id: string): BenchTask => ({ id, missions: [`M-${id.slice(1)}`], request: `Rebuild ${id}.`, revertPatch: 'diff --git a/web/src/a.ts b/web/src/a.ts\n',
    judgeTests: [`web/scripts/api-${id}.mjs`], judgeFiles: { [`web/scripts/api-${id}.mjs`]: '// judge\n' }, hiddenTests: [], split: 'train' });
  const seed = async () => {
    const r = await runCli(['strategy-seed'], { pool: t.pool, stdin: async () => JSON.stringify({ engineerGuidance: 'Small diffs.', ideaGuidance: 'Small ideas.' }) });
    expect(r.code, JSON.stringify(r.out)).toBe(0);
  };
  const runs = async () => (await t.pool.query('select id, state, purpose, split, solved, total, engineer_seconds from evolve_bench_runs order by started_at, id')).rows;

  it('a manual train run: bench-start, bench-result per task and bench-end done are accepted; a third manual run of the day is refused (S4-R11, S4-R23)', async () => {
    await seed();
    const f = fakeRunner({ benchTasks: [task('t1'), task('t2'), task('t3')], guardTest: (tk) => (tk === 't3' ? { kind: 'build', text: 'vite failed' }
      : { kind: 'ok', results: new Map([[`web/scripts/api-${tk}.mjs`, tk === 't1']]) }) });
    const s = (await f.fx.missions.strategyList()).find((x) => x.version === 1)!;
    const r = await runBench(f.fx, { strategy: s, split: 'train', purpose: 'manual' });
    expect(r.kind, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('done');
    expect(r.kind === 'done' && [r.solved, r.total]).toEqual([1, 3]);
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(f.bodies.filter((b) => b.cmd.startsWith('bench-')).map((b) => b.cmd)).toEqual(['bench-count-today', 'bench-start', 'bench-result', 'bench-result', 'bench-result', 'bench-end']);
    const rows = await runs();
    expect(rows).toMatchObject([{ state: 'done', purpose: 'manual', split: 'train', solved: 1, total: 3 }]);
    const res = (await t.pool.query('select task_id, solved, failed_step from evolve_bench_results order by task_id')).rows;
    expect(res).toEqual([{ task_id: 't1', solved: true, failed_step: null }, { task_id: 't2', solved: false, failed_step: 'judge' }, { task_id: 't3', solved: false, failed_step: 'build' }]);
    // bench-cached's answer parses (a train run: with its per-task results; the store does not filter by purpose)
    const cached = await f.fx.missions.benchCached({ strategyVersion: 1, split: 'train', benchBase: BASE });
    expect(cached).toMatchObject({ state: 'done', purpose: 'manual', solved: 1, total: 3 });
    expect(cached?.results?.map((x) => [x.taskId, x.solved])).toEqual([['t1', true], ['t2', false], ['t3', false]]);
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    // the second run of the day is fine, the third is refused before anything starts
    expect((await runBench(f.fx, { strategy: s, split: 'train', purpose: 'manual' })).kind).toBe('done');
    const third = await runBench(f.fx, { strategy: s, split: 'train', purpose: 'manual' });
    expect(third.kind === 'error' && third.text).toMatch(/^cap: 2 manual bench runs today/);
    expect(await runs()).toHaveLength(2);
  });

  it('bench stops between tasks when a mission is claimable: the run row ends stopped (never done); leftovers are ended stopped at start (M14)', async () => {
    await seed();
    // m1: a cycle's run goes on only while self-improvement is on
    const on = await runCli(['settings-set'], { pool: t.pool, stdin: async () => JSON.stringify({ selfImproveEnabled: true }) });
    expect(on.code, JSON.stringify(on.out)).toBe(0);
    let filed = false;
    const f = fakeRunner({ benchTasks: [task('t1'), task('t2')], guardTest: async (tk) => {
      if (!filed) { filed = true; await fileOne('A real owner request arrives during the bench.'); }
      return { kind: 'ok', results: new Map([[`web/scripts/api-${tk}.mjs`, true]]) };
    } });
    const r = await runBench(f.fx, { strategy: { version: 1, engineerGuidance: 'Small diffs.' }, split: 'train', purpose: 'cycle' });
    expect(r).toEqual({ kind: 'stopped' });
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(await runs()).toMatchObject([{ state: 'stopped', purpose: 'cycle', solved: 1, total: 1 }]);
    // the real mission is claimable now, and the next tick claims it (the bench lines in history change nothing there)
    expect((await runCli(['claimable'], { pool: t.pool })).out).toEqual({ claimable: true });
    const next = await once(f.fx, { inject: false });
    expect(next.kind === 'change' && next.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('live');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(f.history.filter((h) => h.event === 'claim')).toHaveLength(1);

    // a run an earlier runner left running (its start line, no end line): ended stopped at the next start
    const g = fakeRunner();
    const id = 'b20261127100000-abcdef';
    const st = await runCli(['bench-start'], { pool: t.pool, stdin: async () => JSON.stringify({ id, strategyVersion: 1, split: 'holdout', benchBase: BASE, purpose: 'cycle' }) });
    expect(st.code, JSON.stringify(st.out)).toBe(0);
    await g.fx.appendHistory({ event: 'bench', run: id, outcome: 'start' });
    expect(await closeLeftoverBenchRuns(g.fx)).toEqual([id]);
    expect(g.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect((await t.pool.query('select state from evolve_bench_runs where id = $1', [id])).rows).toEqual([{ state: 'stopped' }]);
  });
});

describe('step 4 (Task 6): the self-improvement cycle through the real mission CLI', () => {
  const task = (id: string, split: 'train' | 'holdout'): BenchTask => ({ id, missions: [`M-${id.slice(1)}`], request: `Rebuild ${id}.`, revertPatch: 'diff --git a/web/src/a.ts b/web/src/a.ts\n',
    judgeTests: [`web/scripts/api-${id}.mjs`], judgeFiles: { [`web/scripts/api-${id}.mjs`]: '// judge\n' }, hiddenTests: [], split });
  const cli = async (argv: string[], body?: unknown) => {
    const r = await runCli(argv, { pool: t.pool, stdin: async () => (body === undefined ? '' : JSON.stringify(body)) });
    expect(r.code, JSON.stringify(r.out)).toBe(0);
    return r.out;
  };
  const strategies = async () => (await t.pool.query('select version, state, parent_version, proposed_by from evolve_strategies order by version')).rows;
  /** the step 4 cycle: the config of an image without the population commands (C6) */
  const step4 = (c: CliConfig): CliConfig => ({ ...c, population: undefined });
  /** v1 solves t1 only; every other version solves every task (the version of the run going on: the last bench-start body) */
  const byVersion = (f: { bodies: { cmd: string; body: unknown }[] }) => async (tk: string): Promise<GuardTestAnswer> => {
    const v = (f.bodies.filter((b) => b.cmd === 'bench-start').at(-1)!.body as { strategyVersion: number }).strategyVersion;
    return { kind: 'ok', results: new Map([[`web/scripts/api-${tk}.mjs`, v !== 1 || tk === 't1']]) };
  };

  // step 7 (Task 4b, S7-R8): this image's strategy-decide needs bench.againstVersion to promote, which only the population path
  // sends (an older image's strict schema refuses the key, so the step 4 path never sends it: C6). Promote, rollback and the
  // cooling-off at the decision therefore run here on the population path, the one this image takes (config population: true).
  it('promote, rollback, and a cooling-off at the decision (the population path): every body (one-off, draw, evidence, candidate, bench, decide with againstVersion, pool, activate) is accepted', async () => {
    await cli(['strategy-seed'], { engineerGuidance: 'Small diffs.', ideaGuidance: 'Small ideas.' });
    await cli(['settings-set'], { selfImproveEnabled: true, benchCyclesPerDay: 2 });
    const texts = ['Read the callers of what you change first; keep the diff to the fewest files.', 'Plan the change as a short list first, then run the typecheck after every file you touch.'];
    let proposals = 0;
    const plan: Parameters<typeof fakeRunner>[0] = { benchTasks: [task('t1', 'train'), task('t2', 'train'), task('t4', 'train'), task('t3', 'holdout')],
      propose: () => ({ ok: true, text: JSON.stringify({ engineerGuidance: texts[proposals++ % texts.length], rationale: 'typecheck failures' }), timedOut: false }) };
    const f = fakeRunner(plan);
    plan.guardTest = byVersion(f);
    const cfg = await f.fx.missions.config();
    expect(cfg.population).toBe(true);
    // the one-off work first (A/A twice, the margin, the active's holdout, the pool), one run per tick, never the day's cycle
    const oneOff: unknown[] = [];
    let r = await selfImproveTick(f.fx, HOST_LIMITS, cfg);
    for (let i = 0; i < 6 && r?.outcome === 'one-off'; i++) { oneOff.push(r.oneOff); r = await selfImproveTick(f.fx, HOST_LIMITS, cfg); }
    expect(oneOff).toEqual(['ran', 'ran', 'ran']);
    // then the cycle: v1 (1 of 3 on train, its A/A mean 1.0) is the only pool member; the child solves 3 of 3 (+2 after run 1: a repeat
    // run on the informative tasks follows, 2 of 2: mean 3.0 over 2 runs, +2, under the run-2 pass bar (step 12): a third run, 2 of 2:
    // mean 3.0 over 3 runs, +2 → the train part passes) → promoted (step 8's sequential rule)
    expect(r, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toEqual({ kind: 'self-improve', outcome: 'promoted', version: 2 });
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(f.bodies.find((b) => b.cmd === 'strategy-evidence')?.body).toEqual({ since: '2026-11-29T00:00:00.000Z', excludeMissions: ['M-1', 'M-2', 'M-3', 'M-4', 'M-141', 'M-145', 'M-146', 'M-173'], limit: 30 });
    expect(f.bodies.find((b) => b.cmd === 'selection-record')?.body).toMatchObject({ benchBase: BASE, chosenVersion: 1, neighbours: [], weights: [{ version: 1, fitness: 1 / 3 }] });
    const decide = f.bodies.filter((b) => b.cmd === 'strategy-decide').at(-1)!.body as { state: string; bench: { againstVersion?: number; runs?: number; meanSolved?: number; againstMean?: number } };
    expect([decide.state, decide.bench.againstVersion]).toEqual(['active', 1]);
    // step 8: the decision's bench carries the runs and both means (the store's schema accepts them)
    expect([decide.bench.runs, decide.bench.meanSolved, decide.bench.againstMean]).toEqual([3, 3, 1]);
    expect(await strategies()).toEqual([{ version: 1, state: 'retired', parent_version: null, proposed_by: 'seed' }, { version: 2, state: 'active', parent_version: 1, proposed_by: 'gm' }]);
    const runs = (await t.pool.query('select strategy_version, split, state, purpose, solved, total from evolve_bench_runs order by started_at, id')).rows;
    expect(runs).toEqual([
      { strategy_version: 1, split: 'train', state: 'done', purpose: 'aa', solved: 1, total: 3 }, { strategy_version: 1, split: 'train', state: 'done', purpose: 'aa', solved: 1, total: 3 },
      { strategy_version: 1, split: 'holdout', state: 'done', purpose: 'seed', solved: 0, total: 1 },
      { strategy_version: 2, split: 'train', state: 'done', purpose: 'cycle', solved: 3, total: 3 }, { strategy_version: 2, split: 'train', state: 'done', purpose: 'repeat', solved: 2, total: 2 },
      { strategy_version: 2, split: 'train', state: 'done', purpose: 'repeat', solved: 2, total: 2 },
      { strategy_version: 2, split: 'holdout', state: 'done', purpose: 'cycle', solved: 1, total: 1 }]);
    const v2 = (await f.fx.missions.strategyList()).find((s) => s.version === 2)!;
    expect(v2.bench).toMatchObject({ trainSolved: 3, trainTotal: 3, holdoutSolved: 1, holdoutTotal: 1, engineerSeconds: 0 });
    // the store kept the runs and both means of the decision's bench
    expect((await t.pool.query('select bench from evolve_strategies where version = 2')).rows[0].bench).toMatchObject({ runs: 3, meanSolved: 3, againstMean: 1, againstVersion: 1 });
    expect(v2.decisionReason).toBe(`promoted: mean 3.0 over 3 runs vs 1.0 (${barText(SEQUENTIAL.pass3)} needed); holdout 1 vs 0, engineer 0 vs 0 min`);
    // the promoted child joined the pool as the active; the old active stays
    const pool = async () => ((await cli(['population-list'], { benchBase: BASE })).members as { version: number; inPool: boolean }[]).map((m) => [m.version, m.inPool]);
    expect(await pool()).toEqual([[1, true], [2, true]]);
    // the rollback (strategy rollback 1): v1 active again; the next tick's trigger sees the cooling-off: no run, no candidate, no decision
    expect(await f.fx.missions.strategyActivate({ version: 1 })).toEqual({ ok: true, version: 1, retired: 2 });
    const cooled = await f.fx.missions.config();
    expect(typeof cooled.settings?.lastRollbackAt).toBe('string');
    const before = f.bodies.length;
    expect(await selfImproveTick(f.fx, HOST_LIMITS, cooled)).toBeNull();
    expect(f.bodies.slice(before).filter((b) => ['bench-start', 'strategy-candidate', 'strategy-decide', 'strategy-evidence', 'population-set'].includes(b.cmd))).toEqual([]);
    // a rollback the cycle did not see (its config read before it): the CLI refuses the promotion (cooling_off) → skipped, the
    // candidate refused; the active's train result is its A/A runs (never re-run) and its holdout the cached one
    f.advance(60_000);
    const raced = await selfImproveTick(f.fx, HOST_LIMITS, cfg);
    expect(raced, JSON.stringify(f.bodies.filter((b) => b.code !== 0 && b.cmd !== 'strategy-decide'))).toEqual({ kind: 'self-improve', outcome: 'skipped', version: 3 });
    expect(f.bodies.filter((b) => b.code !== 0).map((b) => [b.cmd, (b.out as { error?: string }).error])).toEqual([['strategy-decide', 'cooling_off']]);
    const chosen = (f.bodies.filter((b) => b.cmd === 'selection-record').at(-1)!.body as { chosenVersion: number }).chosenVersion;
    expect(await strategies()).toMatchObject([{ version: 1, state: 'active' }, { version: 2, state: 'retired' }, { version: 3, state: 'refused', parent_version: chosen }]);
    expect((await t.pool.query('select count(*)::int as n from evolve_bench_runs where strategy_version = 1')).rows[0].n).toBe(3);
    const lines = f.history.filter((h) => h.event === 'self-improve');
    expect(lines.map((h) => h.outcome)).toEqual(['start', 'promoted', 'start', 'skipped']);
    expect(lines.every((h) => /^[0-9a-f]{64}$/.test(String(h.evidenceSha256)) && typeof h.evidenceBytes === 'number' && Array.isArray(h.selection?.versions))).toBe(true);
    const sel = (await t.pool.query('select chosen_version from evolve_selections order by at')).rows.map((x) => x.chosen_version);
    expect(sel).toEqual([1, chosen]);
  });

  it('step 4.1 (F1): an --inject-failure run\'s bodies (evolve.injected) are accepted; strategy-evidence leaves its mission out even with no exclude list', async () => {
    const inj = await fileOne('Injected demo change.');
    const f = fakeRunner({ deploys: [{ code: 1, result: { outcome: 'rolled_back', failedStep: 'watch', reason: 'watch failed' }, stderr: '' }] });
    const r = await once(f.fx, { inject: true });
    expect(r.kind === 'change' && r.outcome.outcome, JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toBe('rolled_back');
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect((await pres(inj)).presentation.evolve).toMatchObject({ state: 'rolled_back', injected: true });
    const plain = await fileOne('A real change.');
    const g = fakeRunner();
    g.advance(3_600_000);
    expect((await once(g.fx, { inject: false })).kind).toBe('change');
    expect((await pres(plain)).presentation.evolve.injected).toBeUndefined();
    const ev = await cli(['strategy-evidence'], { since: '2000-01-01T00:00:00.000Z', excludeMissions: [], limit: 30 });
    expect((ev.missions as { id: string }[]).map((m) => m.id)).toEqual([plain]);
    // the runner's own filter (runner-history) names it as well
    const { injectedMissions } = await import('../../evolve/runner/selfimprove.ts');
    expect(injectedMissions(f.history)).toEqual([inj]);
  });

  it('a screened-out candidate is refused with no bench run; the leftover candidate of a stopped cycle is refused by the next', async () => {
    await cli(['strategy-seed'], { engineerGuidance: 'Small diffs.', ideaGuidance: 'Small ideas.' });
    await cli(['settings-set'], { selfImproveEnabled: true, benchCyclesPerDay: 2 });
    const f = fakeRunner({ benchTasks: [task('t1', 'train'), task('t3', 'holdout')], propose: () => ({ ok: true, text: '{"engineerGuidance": "When the task is M-1, start from the ledger.", "rationale": "r"}', timedOut: false }) });
    const r = await selfImproveTick(f.fx, HOST_LIMITS, step4(await f.fx.missions.config()));
    expect(r).toEqual({ kind: 'self-improve', outcome: 'screened_out', version: 2 });
    expect(f.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(f.bodies.some((b) => b.cmd === 'bench-start')).toBe(false);
    expect(await strategies()).toMatchObject([{ version: 1, state: 'active' }, { version: 2, state: 'refused' }]);
    // a candidate left by an earlier cycle (written here directly): refused at the next cycle's start
    await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: 'Left over.', ideaGuidance: 'Small ideas.', rationale: 'r' });
    f.advance(60_000);
    const g = fakeRunner({ benchTasks: [task('t1', 'train'), task('t3', 'holdout')], judge: () => ({ ok: true, text: '{"ok": false, "reason": "not plausible"}', timedOut: false }) });
    expect((await selfImproveTick(g.fx, HOST_LIMITS, step4(await g.fx.missions.config())))?.outcome).toBe('screened_out');
    expect(g.bodies.filter((b) => b.code !== 0)).toEqual([]);
    expect(await strategies()).toMatchObject([{ version: 1, state: 'active' }, { version: 2, state: 'refused' }, { version: 3, state: 'refused' }, { version: 4, state: 'refused' }]);
  });

  it('step 7 (Task 4a): the one-off go-live work through the real CLI: A/A twice, the margin, a seed, the holdout, the pool (every body accepted)', async () => {
    await cli(['strategy-seed'], { engineerGuidance: 'Small diffs.', ideaGuidance: 'Small ideas.' });
    await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: 'Small diffs, and read every caller first.', ideaGuidance: 'Small ideas.', rationale: 'r' });
    await cli(['strategy-decide'], { version: 2, state: 'refused', reason: 'refused: train 1 vs 2', bench: null });
    await cli(['settings-set'], { selfImproveEnabled: true, benchCyclesPerDay: 1 });
    const f = fakeRunner({ benchTasks: [task('t1', 'train'), task('t2', 'train'), task('t3', 'holdout')] });
    const cfg = await f.fx.missions.config();
    expect(cfg.population).toBe(true);
    // the tick routes to the one-off work on a step 7 image
    expect(await selfImproveTick(f.fx, HOST_LIMITS, cfg)).toEqual({ kind: 'self-improve', outcome: 'one-off', oneOff: 'ran' });
    const set = parseTaskSet(await f.fx.benchTasks());
    const steps: string[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await oneOffStep(f.fx, set);
      steps.push(r);
      if (r === 'done') break;
    }
    expect(steps).toEqual(['ran', 'ran', 'ran', 'done']);
    expect(f.bodies.filter((b) => b.code !== 0), JSON.stringify(f.bodies.filter((b) => b.code !== 0))).toEqual([]);
    const runs = (await t.pool.query('select strategy_version, split, state, purpose, solved, total from evolve_bench_runs order by started_at, id')).rows;
    expect(runs).toEqual([
      { strategy_version: 1, split: 'train', state: 'done', purpose: 'aa', solved: 2, total: 2 }, { strategy_version: 1, split: 'train', state: 'done', purpose: 'aa', solved: 2, total: 2 },
      { strategy_version: 2, split: 'train', state: 'done', purpose: 'seed', solved: 2, total: 2 }, { strategy_version: 1, split: 'holdout', state: 'done', purpose: 'seed', solved: 1, total: 1 }]);
    expect(await cli(['bench-margin'], { benchBase: BASE })).toEqual({ margin: 2, flips: 0 });
    const members = (await cli(['population-list'], { benchBase: BASE })).members as { version: number; inPool: boolean; fitness: number; trainSolved: number; trainTotal: number; novelty: number }[];
    expect(members.map((m) => [m.version, m.inPool, m.fitness, m.trainSolved, m.trainTotal])).toEqual([[1, true, 1, 2, 2], [2, true, 1, 2, 2]]);
    expect(members.every((m) => typeof m.novelty === 'number' && m.novelty >= 0 && m.novelty <= 1)).toBe(true);
    expect(await cli(['bench-usage'], { benchBase: BASE })).toMatchObject({ weekSeconds: 0 });
    // one-off lines, never a self-improve line (not the day's cycle)
    expect(f.history.filter((h) => h.event === 'population').map((h) => h.outcome)).toEqual(['margin', 'joined', 'joined', 'done']);
    expect(f.history.some((h) => h.event === 'self-improve')).toBe(false);
  });
});
