// Evolution step 16 (S16-R1, R3, R4): the plan of a frozen step advances itself in the early part of the step tick (steps/tick.ts), with no command from
// anyone: build → batchA → batchB → select → report → ready (the phases the frozen plan names, in that order). The runner is the only one that works out
// a phase's state (phaseViews, pure) and writes it as `plan` marks (start, done, failed, ready); the server and the web read the marks and never
// recompute them. Every decision is taken from the store (step-state, the step's events) and from systemd and docker, never from a memory of this
// process: a runner that restarts at any point resumes, or shows `failed` with a fixed reason (Review Focus 1). Filing is exactly-once by the request key
// (step, phase, attempt) and a mark by the plan-event key (step, phase, attempt, mark): the answer `existed` is a success. A mark is always written before
// the request it answers is finished, so a refused request always has its `failed` mark (Retry stays possible).
// planTick does at most one action per tick, in this order: (1) the trial root of an ended step; (2) the owner's stop; (3) a claimed plan request (F2: its
// end, its unit's liveness and heartbeat, the pool pin; an in-process one a restart interrupted); (4) the oldest pending plan request (F2: the unit, the
// trial root first; `plan`: the start mark; F3 select and F6 result in process); (5) the next phase's attempt 1 (the screening phases write `start`);
// (6) the end of a running screening batch (screen.ts batchStatus); (7) `ready`, once. It answers `served` only when it wrote or ran something, so a step
// that waits (a build running, a batch screening) never starves the rest of the runner.
// The boundary: a unit's arguments, a path and a ref come from the step number and the attempt (integers) only; no request value reaches a shell.
// Anti-gaming: every reason, mark and log line is a fixed text with a phase name, an attempt or a count at most; no id, text or per-task number.
// A rejection from systemd or docker (unitActive, trialLeftovers, removeTrialLeftovers) is never read as "gone" or "clean": the action waits a tick.
// Import cycle: selfimprove.ts → tick.ts → this module → screen.ts → selfimprove.ts. No imported binding is used at the top level here.

import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import type { Proc } from '../effects.ts';
import { realProc } from '../effects.ts';
import { runnerPaths } from '../config.ts';
import { onceADay } from '../oneoff.ts';
import { batchStatus } from '../screen.ts';
import type { BatchStatus, GoverningStep } from '../screen.ts';
import { checkStepSummary, parseStepRequest, STEP_ATTEMPTS, STEP_PHASES, STEP_PLAN_MARKS, STEP_WAITING_ON } from '../stepcli.ts';
import type { StepEventRow, StepStateAnswer } from '../stepcli.ts';
import type { StepEventDto, StepEventFn, StepPhase, StepPlanMark, StepRequestParams, StepRules2, StepSummary, StepWaitingOn } from '../../../shared/contracts/src/evolve-steps.ts';
import { buildPoolFile, buildPoolOf } from './rules.ts';
import { selectPhase } from './select.ts';
import { runResult } from './f6-release.ts';
import { buildUnitBusy, heartbeatAgeMs, installedCli, removeTrialLeftovers, startBuildUnit, stopBuildUnit, trialLeftovers, unitActive } from './unit.ts';
import { ensureTrialRoot, removeTrialRoot, TRIAL_BASE } from './trial.ts';

/** a request of the plan as step-state answers it (Task 3): one that carries a phase and an attempt, in any state */
export type PlanRequest = StepStateAnswer['planRequests'][number];
/** a phase as the runner works it out: its state, the attempt that state is of (0: none yet) and the fixed reason of a failure */
export type PhaseView = { phase: StepPhase; state: 'todo' | 'running' | 'done' | 'failed'; attempt: number; reason: string | null };
/** what phaseViews reads of an event (a StepEventDto is one; the runner maps step-events' rows, whose `kind` is the DTO's `fn`) */
export type PlanEvent = Pick<StepEventDto, 'fn' | 'at' | 'summary'>;

/** S16-R4: a build's heartbeat older than this, while its unit is still active, means the build stopped without finishing */
export const HEARTBEAT_STALE_MS = 15 * 60_000;
/** S16-R4: at most this many build starts per step per UTC day (counted from the stored build `start` marks) */
export const BUILD_STARTS_PER_DAY = 2;

/** the fixed reasons a phase fails with (each at most 80 characters: an event summary's string cap) and the reasons a request is finished with */
export const PLAN_REASONS = {
  stoppedWithout: 'the build stopped without finishing',
  stopped: 'stopped by the owner',
  noPool: 'the build ended without a pool',
  left: 'trial images or containers are left after the build',
  poolUnreadable: 'the pool file cannot be read as a pool',
  pinRefused: 'the pool pin was refused',
  poolDiffers: 'the pool file differs from its pin',
  pins: 'a code pin differs from the installed tree',
  rules: 'the rules hash differs from the stored version',
  trialRoot: 'the trial root could not be set up',
  unitBusy: 'another build unit runs on this host',
  unitFailed: 'the build unit could not be started',
  pinned: 'the pool is pinned already, so the build does not run again',
  invalid: 'the request is not valid for the plan',
  notInPlan: 'the phase is not in the frozen plan',
  selectFailed: 'the selection refused or failed; see its event',
  reportFailed: 'the result text was not written; see the step events',
  threw: 'the phase stopped with an error',
  restarted: 'the runner restarted while serving it',
  refused: 'the phase request was refused',
  notRunning: 'the build is not running',
  noPlan: 'the step has no frozen plan',
  requestEnded: 'the phase request ended without a result',
} as const;

const KNOWN_REASONS: readonly string[] = Object.values(PLAN_REASONS);

const BATCH_REASONS: Record<'pins' | 'rules' | 'pool', string> = { pins: PLAN_REASONS.pins, rules: PLAN_REASONS.rules, pool: PLAN_REASONS.poolDiffers };

const TEXTS = {
  failed: 'plan: stopped with an error (details withheld); it runs again later',
  unit: (n: number) => `plan: step ${n}: systemd cannot say whether the build unit is active; asked again later`,
  busy: (n: number) => `plan: step ${n}: another build unit runs on this host; the build waits until it ends`,
  leftovers: (n: number) => `plan: step ${n}: docker cannot list the trial images and containers; asked again later`,
  leftoversStay: (n: number, k: number) => `plan: step ${n}: ${k} trial images and containers are still left; the build waits until they are gone`,
  dayLimit: (n: number) => `plan: step ${n}: the build has started ${BUILD_STARTS_PER_DAY} times this UTC day; the next attempt waits for the next day`,
  rootFailed: (n: number) => `plan: step ${n}: the trial root of the ended step could not be removed (details withheld); tried again later`,
  fileRefused: (n: number, word: string) => `plan: step ${n}: the next phase could not be filed (${word}); tried again later`,
  batch: (n: number) => `plan: step ${n}: the screening batch state cannot be read (details withheld); asked again later`,
  lock: (n: number) => `plan: step ${n}: the stale build lock could not be removed (details withheld); tried again later`,
  pool: (n: number) => `plan: step ${n}: the step pool file cannot be read (details withheld); select waits`,
};

/** the phase's function, and the request the plan files for its attempt (built from the phase and the attempt alone: contract words and an integer) */
function requestOf(phase: StepPhase, attempt: number): Extract<StepRequestParams, { attempt?: number }> {
  switch (phase) {
    case 'build': return { fn: 'F2', phase: 'build', attempt };
    case 'batchA': case 'batchB': return { fn: 'plan', phase, attempt };
    case 'select': return { fn: 'F3', mode: 'select', phase: 'select', attempt };
    case 'report': return { fn: 'F6', kind: 'result', phase: 'report', attempt };
  }
}

type Mark = { phase: StepPhase; attempt: number; mark: StepPlanMark; at: string; reason: string | null };
const isPhase = (x: unknown): x is StepPhase => typeof x === 'string' && (STEP_PHASES as readonly string[]).includes(x);
const isAttempt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= STEP_ATTEMPTS.min && x <= STEP_ATTEMPTS.max;
const isMark = (x: unknown): x is StepPlanMark => typeof x === 'string' && (STEP_PLAN_MARKS as readonly string[]).includes(x);

/** the plan marks among `events` (newest first as given), each with a known phase, attempt and mark */
function marksOf(events: readonly PlanEvent[]): Mark[] {
  const out: Mark[] = [];
  for (const e of events) {
    if (e.fn !== 'plan') continue;
    const s = e.summary;
    if (!isPhase(s.phase) || !isAttempt(s.attempt) || !isMark(s.mark)) continue;
    out.push({ phase: s.phase, attempt: s.attempt, mark: s.mark, at: e.at, reason: typeof s.reason === 'string' ? s.reason : null });
  }
  return out;
}

/** the newest event of `fn` whose summary has every listed value */
const eventOf = (events: readonly PlanEvent[], fn: StepEventFn, has: Record<string, unknown>): PlanEvent | undefined =>
  events.find((e) => e.fn === fn && Object.entries(has).every(([k, v]) => e.summary[k] === v));

/**
 * S16-R1: each phase of the frozen plan, in the plan's order, as the marks, the requests and the evidence say (pure; the one copy of the state machine).
 * - The marks: a phase's highest attempt with a mark is `done` (a done mark), `failed` (a failed mark, with its reason) or `running` (only a start mark).
 * - The requests: one of a later attempt that is pending or claimed makes the phase `running` at that attempt (filed, not yet started or not yet
 *   marked); a refused one with no mark is `failed` (refused).
 * - The evidence, for a phase running at attempt k (from its start mark or a claimed request; a pending one has not started):
 *   - build: F2's `end` event of attempt k that is not ok: failed (no pool); none, and the unit gone or its heartbeat stale: failed (stopped without
 *     finishing). An ok end stays `running`: the pin and the leftover check come first (planTick).
 *   - batchA, batchB: `batches` (screen.ts batchStatus): refused: failed (the word's reason); done: done; else running (a wait is not a failure).
 *   - select: the F3 select event of attempt k: refused: failed; else done. report: the F6 result event of attempt k: done.
 * `unit.heartbeatAgeMs` is the age the caller measured (null: none); `unit` is read only for a running build.
 */
export function phaseViews(rules: StepRules2, events: readonly PlanEvent[], requests: readonly PlanRequest[], batches: Partial<Record<'A' | 'B', BatchStatus>>,
  unit: { active: boolean; heartbeatAgeMs: number | null }): PhaseView[] {
  const marks = marksOf(events);
  return rules.plan.phases.map((phase): PhaseView => {
    const mine = marks.filter((m) => m.phase === phase && m.mark !== 'ready');
    const attempt = mine.reduce((a, m) => Math.max(a, m.attempt), 0);
    const at = mine.filter((m) => m.attempt === attempt);
    let view: PhaseView = { phase, state: 'todo', attempt, reason: null };
    const done = at.find((m) => m.mark === 'done'), failed = at.find((m) => m.mark === 'failed');
    if (done) view = { phase, state: 'done', attempt, reason: null };
    else if (failed) view = { phase, state: 'failed', attempt, reason: failed.reason };
    else if (at.length > 0) view = { phase, state: 'running', attempt, reason: null };
    let started = view.state === 'running';
    const later = requests.filter((q) => q.phase === phase && q.attempt > attempt).sort((a, b) => b.attempt - a.attempt)[0];
    if (later && (later.state === 'pending' || later.state === 'claimed')) {
      view = { phase, state: 'running', attempt: later.attempt, reason: null };
      started = later.state === 'claimed';
    } else if (later && later.state === 'refused') view = { phase, state: 'failed', attempt: later.attempt, reason: PLAN_REASONS.refused };
    if (view.state !== 'running' || !started) return view;
    const k = view.attempt;
    const fail = (reason: string): PhaseView => ({ phase, state: 'failed', attempt: k, reason });
    switch (phase) {
      case 'build': {
        const end = eventOf(events, 'F2', { stage: 'end', attempt: k });
        if (end) return end.summary.ok === true ? view : fail(PLAN_REASONS.noPool);
        if (!unit.active || (unit.heartbeatAgeMs !== null && unit.heartbeatAgeMs > HEARTBEAT_STALE_MS)) return fail(PLAN_REASONS.stoppedWithout);
        return view;
      }
      case 'batchA': case 'batchB': {
        const b = batches[phase === 'batchA' ? 'A' : 'B'];
        if (b?.refused) return fail(BATCH_REASONS[b.refused]);
        return b?.done ? { ...view, state: 'done' } : view;
      }
      case 'select': {
        const e = eventOf(events, 'F3', { kind: 'select', attempt: k });
        if (!e) return view;
        return e.summary.refused === true ? fail(PLAN_REASONS.selectFailed) : { ...view, state: 'done' };
      }
      case 'report':
        return eventOf(events, 'F6', { kind: 'result', phase: 'report', attempt: k }) ? { ...view, state: 'done' } : view;
    }
  });
}

/**
 * where the installed tree, the steps' directories, the trial roots, the live repository and the installed cli.ts are, the program runner (systemctl,
 * systemd-run, docker, git) and the in-process functions; tests pass their own, production none
 */
export type PlanDeps = {
  proc?: Proc; root?: string; stepsDir?: string; trialBase?: string; liveRepo?: string; cli?: string;
  select?: (fx: RunnerEffects, n: number, attempt: number) => Promise<number>;
  result?: (fx: RunnerEffects, n: number, attempt: number) => Promise<number>;
  batch?: (fx: RunnerEffects, step: GoverningStep, batch: 'A' | 'B') => Promise<BatchStatus>;
};

const dayOf = (t: number): string => new Date(t).toISOString().slice(0, 10);
/** a CLI refusal word, or `refused` (it goes into a log line) */
const word = (x: unknown): string => (typeof x === 'string' && /^[a-z_]{1,40}$/.test(x) ? x : 'refused');
const installedRoot = (): string => fileURLToPath(new URL('../../..', import.meta.url));

/** the step's events of one kind as phaseViews reads them (newest first); throws when they cannot be read (the tick then waits) */
async function eventsOf(fx: RunnerEffects, n: number, kind: StepEventFn): Promise<PlanEvent[]> {
  return (await fx.missions.stepEvents({ number: n, kind })).events.map((e: StepEventRow): PlanEvent => ({ fn: e.kind, at: e.at, summary: e.summary }));
}

/** a refusal the tick reads as "wait a tick" (a rejection of systemd or docker): nothing more is done in this tick */
class Wait extends Error {}

/**
 * S16-R1..R4: the plan's part of the early tick, at most one action. `s` is the tick's own step-state read. Answers `served` when it wrote or ran
 * something, else `none` (the tick then goes on with the unphased requests). Never throws: an error is one fixed line a day and `none`.
 */
export async function planTick(fx: RunnerEffects, s: StepStateAnswer, deps: PlanDeps = {}): Promise<'none' | 'served'> {
  try {
    return await tick(fx, s, deps);
  } catch (e) {
    if (!(e instanceof Wait)) onceADay(fx, 'plan-tick-failed', TEXTS.failed);
    return 'none';
  }
}

async function tick(fx: RunnerEffects, s: StepStateAnswer, deps: PlanDeps): Promise<'none' | 'served'> {
  const trialBase = deps.trialBase ?? TRIAL_BASE;
  // (1) S16-R4, builder check I1: the trial root of a step that has ended (closed or abandoned), one a tick
  for (const n of s.ended ?? []) {
    if (!Number.isInteger(n) || n < 1 || n > 9999 || !existsSync(join(trialBase, String(n)))) continue;
    try { await removeTrialRoot(n, trialBase); } catch { onceADay(fx, `plan-trial-root-${n}`, TEXTS.rootFailed(n)); continue; }
    fx.log(`plan: step ${n}: the trial root of the ended step is removed`);
    return 'served';
  }
  const step = s.step, stored = s.rules;
  if (!step || step.state !== 'frozen' || !stored || stored.rules.schema !== 2) {
    // a request of the plan (a phase, or a stop) on a step without a frozen plan (a draft, schema 1): refused unclaimed, one a tick, so none sits forever
    const q = s.requests.find((x) => (x.phase !== null && x.phase !== undefined) || x.fn === 'stop');
    if (!q) return 'none';
    const r = await fx.missions.stepRequest({ id: q.id, state: 'refused', reason: PLAN_REASONS.noPlan });
    fx.log(`plan: a ${q.fn} request is refused: the step has no frozen plan${r.ok ? '' : ` (${word(r.refusal.error)})`}`);
    return r.ok ? 'served' : 'none';
  }
  const plan = new Plan(fx, s, step.number, stored.rules, deps, trialBase);
  return plan.run();
}

class Plan {
  readonly fx: RunnerEffects;
  readonly s: StepStateAnswer;
  readonly n: number;
  readonly rules: StepRules2;
  readonly deps: PlanDeps;
  readonly trialBase: string;
  readonly proc: Proc;
  readonly now: number;
  readonly stepDir: string;
  readonly requests: PlanRequest[];
  planEvents: PlanEvent[] = [];
  marks: Mark[] = [];

  constructor(fx: RunnerEffects, s: StepStateAnswer, n: number, rules: StepRules2, deps: PlanDeps, trialBase: string) {
    this.fx = fx; this.s = s; this.n = n; this.rules = rules; this.deps = deps; this.trialBase = trialBase;
    this.proc = deps.proc ?? realProc;
    this.now = fx.now();
    this.stepDir = join(deps.stepsDir ?? join(runnerPaths().root, 'steps'), String(n));
    this.requests = [...(s.planRequests ?? [])];
  }

  async run(): Promise<'none' | 'served'> {
    this.planEvents = await eventsOf(this.fx, this.n, 'plan');
    this.marks = marksOf(this.planEvents);
    const r2 = await this.stop();
    if (r2 !== null) return r2;
    const claimed = this.requests.find((q) => q.state === 'claimed' && this.rules.plan.phases.includes(q.phase));
    if (claimed) return this.claimed(claimed);
    const pending = this.s.requests.find((q) => q.phase !== null && q.phase !== undefined);
    if (pending) {
      const r4 = await this.pending(pending);
      if (r4 !== null) return r4;
    }
    return this.advance();
  }

  // ---- the marks and the requests ----

  /** one plan mark; `existed` (written before a restart) is a success; a refusal throws (the action stops before its request is finished) */
  async mark(phase: StepPhase, attempt: number, mark: StepPlanMark, waitingOn: StepWaitingOn, extra: { reason?: string; counts?: Record<string, number | boolean> } = {}): Promise<void> {
    if (!(STEP_WAITING_ON as readonly string[]).includes(waitingOn)) throw new Error('plan: not a waitingOn value');
    const summary: StepSummary = checkStepSummary({ phase, attempt, mark, waitingOn, ...(extra.reason !== undefined ? { reason: extra.reason } : {}), ...(extra.counts ?? {}) });
    const r = await this.fx.missions.stepEvent({ number: this.n, fn: 'plan', actor: 'runner', summary, textMd: null });
    if (!r.ok) throw new Error('plan: a mark was refused');
    this.fx.log(`plan: step ${this.n}: ${phase} attempt ${attempt}: ${mark}${r.existed ? ' (written before)' : ''}${extra.reason !== undefined ? ` (${extra.reason})` : ''}`);
  }

  /** a request finished: done (reason null) or refused; a request already finished (bad_transition: before a restart) is fine */
  async finish(id: string, what: string, reason: string | null): Promise<void> {
    const r = await this.fx.missions.stepRequest(reason === null ? { id, state: 'done' } : { id, state: 'refused', reason });
    this.fx.log(`plan: step ${this.n}: a ${what} request ${reason === null ? 'is done' : 'is refused'}${r.ok ? '' : ` (${word(r.refusal.error)})`}`);
  }

  /** the `failed` mark of an attempt (the owner may retry: waitingOn owner-retry, also at the cap, where only abandon remains), then the request refused */
  async fail(phase: StepPhase, attempt: number, reason: string, id: string | null, what: string, counts?: Record<string, number | boolean>): Promise<'served'> {
    await this.mark(phase, attempt, 'failed', 'owner-retry', { reason, ...(counts ? { counts } : {}) });
    if (id !== null) await this.finish(id, what, reason);
    return 'served';
  }

  // ---- systemd and docker: a rejection waits a tick ----

  async active(attempt: number): Promise<boolean> {
    try { return await unitActive(this.proc, this.n, attempt); } catch { onceADay(this.fx, `plan-unit-${this.n}`, TEXTS.unit(this.n)); throw new Wait(); }
  }
  async left(remove: boolean): Promise<number> {
    try { return await (remove ? removeTrialLeftovers : trialLeftovers)(this.proc, this.n); } catch { onceADay(this.fx, `plan-leftovers-${this.n}`, TEXTS.leftovers(this.n)); throw new Wait(); }
  }

  // ---- (2) the owner's stop (S16-R4) ----

  async stop(): Promise<'none' | 'served' | null> {
    const pending = this.s.requests.find((q) => q.fn === 'stop');
    const held = pending ? null : (this.s.claimed ?? []).find((q) => q.fn === 'stop');
    if (!pending && !held) return null;
    const id = (pending ?? held)!.id;
    if (pending) {
      const c = await this.fx.missions.stepRequest({ id, state: 'claimed' });
      if (!c.ok) { this.fx.log(`plan: step ${this.n}: a stop request could not be claimed (${word(c.refusal.error)})`); return 'none'; }
    }
    const f2 = this.requests.find((q) => q.fn === 'F2' && q.phase === 'build' && q.state === 'claimed');
    if (!f2) {
      // nothing runs: a stop served before a restart is done (its failed mark is the build's newest), else there was nothing to stop (a build that ended
      // on its own is never failed by a late stop)
      const top = this.marks.filter((m) => m.phase === 'build' && m.mark !== 'ready').sort((a, b) => b.attempt - a.attempt)[0];
      await this.finish(id, 'stop', top?.mark === 'failed' && top.reason === PLAN_REASONS.stopped ? null : PLAN_REASONS.notRunning);
      return 'served';
    }
    const k = f2.attempt;
    // systemd first, the end after: a unit writes its end before it exits, so the end read once the unit is gone is complete (review I-1)
    if (await this.active(k)) {
      // systemctl stop: SIGTERM, the build's cleanup and its end event (up to TimeoutStopSec); a unit still there is asked again next tick
      await stopBuildUnit(this.proc, this.n, k);
      if (await this.active(k)) return pending ? 'served' : 'none';
    }
    // an ok end from before the stop was filed (a pending stop: its filing time; a held one: its claim, the latest it can have been filed) is the build's
    // own end: a late stop never fails it, and the pin (3) follows. An end after the filing is the owner's stop: it wins (equal times: the build's end).
    // A time that does not parse (either one) proves nothing about the order: the owner's stop wins (final review, Task 8 minor)
    const end = eventOf(await eventsOf(this.fx, this.n, 'F2'), 'F2', { stage: 'end', attempt: k });
    const filed = Date.parse(pending ? pending.at : held!.claimedAt);
    const endAt = end ? Date.parse(end.at) : NaN;
    if (end?.summary.ok === true && Number.isFinite(endAt) && Number.isFinite(filed) && endAt <= filed) {
      await this.finish(id, 'stop', PLAN_REASONS.notRunning);
      return 'served';
    }
    const left = await this.left(true);
    await this.fail('build', k, PLAN_REASONS.stopped, f2.id, 'F2', { left });
    await this.finish(id, 'stop', null);
    return 'served';
  }

  // ---- (3) a claimed request of the plan ----

  async claimed(q: PlanRequest): Promise<'none' | 'served'> {
    const k = q.attempt;
    const at = this.marks.filter((m) => m.phase === q.phase && m.attempt === k);
    // a restart between the mark and the request's end: the mark is the answer
    const done = at.find((m) => m.mark === 'done'), failed = at.find((m) => m.mark === 'failed');
    if (done) { await this.finish(q.id, q.fn, null); return 'served'; }
    if (failed) { await this.finish(q.id, q.fn, failed.reason !== null && KNOWN_REASONS.includes(failed.reason) ? failed.reason : PLAN_REASONS.refused); return 'served'; }
    if (q.phase === 'build') return this.build(q);
    // an in-process request is never in flight when a tick starts (one tick at a time): a claimed one was cut short by a restart
    if (q.phase === 'batchA' || q.phase === 'batchB') {
      await this.mark(q.phase, k, 'start', 'runner');
      await this.finish(q.id, q.fn, null);
      return 'served';
    }
    const events = q.phase === 'select' ? await eventsOf(this.fx, this.n, 'F3') : await eventsOf(this.fx, this.n, 'F6');
    const v = phaseViews(this.rules, [...this.planEvents, ...events], this.requests, {}, { active: false, heartbeatAgeMs: null }).find((x) => x.phase === q.phase)!;
    if (v.state === 'done') {
      await this.mark(q.phase, k, 'done', 'runner');
      await this.finish(q.id, q.fn, null);
      return 'served';
    }
    return this.fail(q.phase, k, v.state === 'failed' && v.reason !== null ? v.reason : PLAN_REASONS.restarted, q.id, q.fn);
  }

  /** S16-R4: the claimed F2 of attempt k: its end, its unit and its heartbeat; the pool pin; every end path removes the trial leftovers first */
  async build(q: PlanRequest): Promise<'none' | 'served'> {
    const k = q.attempt;
    // systemd first, the events after (review I-1): a unit writes its end before it exits, so events read once it is known gone hold its end
    const active = await this.active(k);
    // the heartbeat only once the unit is active; a beat older than this attempt's claim (the previous attempt's file) counts as none: the age is
    // measured from the claim (or the start mark) until the new run beats
    let age: number | null = null;
    if (active) {
      const claimedAt = (this.s.claimed ?? []).find((c) => c.id === q.id)?.claimedAt;
      const start = this.marks.find((m) => m.phase === 'build' && m.attempt === k && m.mark === 'start')?.at;
      const ref = Date.parse(claimedAt ?? start ?? q.at);
      const beat = heartbeatAgeMs(this.stepDir, this.now);
      const since = Number.isFinite(ref) ? this.now - ref : 0;
      age = beat === null ? since : Math.min(beat, since);
    }
    const stale = age !== null && age > HEARTBEAT_STALE_MS;
    if (active && !stale) return 'none'; // the build runs (or writes its last lines): wait
    // a unit still active here is stale (no beat for 15 minutes, or an ok end whose unit lingers): it is stopped first, and asked again next tick if it stays
    if (active) {
      await stopBuildUnit(this.proc, this.n, k);
      if (await this.active(k)) return 'none';
    }
    const f2 = await eventsOf(this.fx, this.n, 'F2');
    const v = phaseViews(this.rules, [...this.planEvents, ...f2], this.requests, {}, { active: false, heartbeatAgeMs: age }).find((x) => x.phase === 'build')!;
    if (v.state === 'failed') {
      // a stale unit the runner stopped ends without its pool (its end, if it wrote one, is the stop's): the build stopped without finishing
      const left = await this.left(true);
      return this.fail('build', k, active ? PLAN_REASONS.stoppedWithout : v.reason ?? PLAN_REASONS.stoppedWithout, q.id, 'F2', { left });
    }
    // the end says ok and the unit is gone: nothing may be left, then the pin (S16-R3), then done
    const end = eventOf(f2, 'F2', { stage: 'end', attempt: k })!;
    const left = await this.left(true);
    if (left > 0) return this.fail('build', k, PLAN_REASONS.left, q.id, 'F2', { left });
    const b = buildPoolOf(this.rules)!;
    let file: { raw: unknown; sha256: string } | null;
    try { file = await this.fx.stepPool(this.n); } catch { file = null; }
    let pool: ReturnType<typeof buildPoolFile>;
    try { if (file === null) throw new Error('none'); pool = buildPoolFile(b, file); } catch { return this.fail('build', k, PLAN_REASONS.poolUnreadable, q.id, 'F2'); }
    // the end's count must be the file's (F2 ends ok only when they are equal): a file that differs changed after the end, or is another attempt's
    if (typeof end.summary.qualified === 'number' && end.summary.qualified !== pool.count) return this.fail('build', k, PLAN_REASONS.poolUnreadable, q.id, 'F2');
    if (b.poolFileSha256 === undefined) {
      // version 2 = version 1 plus exactly the three pin fields (step-pin checks it, and the trigger again); one stepPool read gives both hashes
      const pinned: StepRules2 = { ...this.rules, pool: { ...b, poolSha256: pool.sha256, poolCount: pool.count, poolFileSha256: pool.fileSha256 } };
      const r = await this.fx.missions.stepPin({ number: this.n, rules: pinned });
      if (!r.ok) {
        if (r.refusal.error === 'already_pinned') { this.fx.log(`plan: step ${this.n}: the pool was pinned before; read again next tick`); return 'none'; }
        return this.fail('build', k, PLAN_REASONS.pinRefused, q.id, 'F2');
      }
      this.fx.log(`plan: step ${this.n}: the pool is pinned as rules version ${r.version} (${pool.count} tasks)`);
    } else if (b.poolSha256 !== pool.sha256 || b.poolCount !== pool.count || b.poolFileSha256 !== pool.fileSha256) {
      return this.fail('build', k, PLAN_REASONS.poolDiffers, q.id, 'F2');
    }
    const qualified = typeof end.summary.qualified === 'number' ? end.summary.qualified : pool.count;
    await this.mark('build', k, 'done', 'runner', { counts: { qualified, poolCount: pool.count } });
    await this.finish(q.id, 'F2', null);
    return 'served';
  }

  // ---- (4) a pending request of the plan ----

  /** null: the request waits (a limit of the build), the later actions may run */
  async pending(q: StepStateAnswer['requests'][number]): Promise<'none' | 'served' | null> {
    const phase = q.phase!, k = q.attempt!;
    if (!this.rules.plan.phases.includes(phase)) { await this.finish(q.id, q.fn, PLAN_REASONS.notInPlan); return 'served'; }
    const p = this.parse(q.fn, q.params, phase, k);
    if (p === null) return this.fail(phase, k, PLAN_REASONS.invalid, q.id, q.fn);
    if (p.fn === 'F2') {
      if (buildPoolOf(this.rules)?.poolFileSha256 !== undefined) return this.fail('build', k, PLAN_REASONS.pinned, q.id, 'F2');
      // the limits hold before the claim, so no attempt is spent on them: 2 build starts a UTC day; nothing of the step's trial prefix left
      const today = this.marks.filter((m) => m.phase === 'build' && m.mark === 'start' && dayOf(Date.parse(m.at)) === dayOf(this.now)).length;
      if (today >= BUILD_STARTS_PER_DAY) { onceADay(this.fx, `plan-day-${this.n}`, TEXTS.dayLimit(this.n)); return null; }
      // one build unit on the host: another one (any step's) is a wait, not a failed attempt; a rejection waits a tick
      let busy: boolean;
      try { busy = await buildUnitBusy(this.proc); } catch { onceADay(this.fx, `plan-unit-${this.n}`, TEXTS.unit(this.n)); throw new Wait(); }
      if (busy) { onceADay(this.fx, `plan-busy-${this.n}`, TEXTS.busy(this.n)); return null; }
      // final review M2: no build unit runs on the host (systemd said so just now), so no F2 holds the step's f2.lock: one left behind (a SIGKILL, an OOM or a
      // power loss mid-build; its pid may be reused since) is stale and would refuse every attempt. A removal that fails waits a tick.
      try { rmSync(join(this.stepDir, 'f2.lock'), { force: true }); } catch { onceADay(this.fx, `plan-lock-${this.n}`, TEXTS.lock(this.n)); throw new Wait(); }
      if ((await this.left(false)) > 0) {
        const still = await this.left(true);
        if (still > 0) { onceADay(this.fx, `plan-left-${this.n}`, TEXTS.leftoversStay(this.n, still)); return 'none'; }
        this.fx.log(`plan: step ${this.n}: the trial images and containers left from before are removed; the build starts next tick`);
        return 'served';
      }
    }
    // final review (M8, at select): select reads the build pool once and refuses it on any error; a read that fails for a while (an IO error, the
    // `transient` mark of stepPool) is a wait before the claim, so no attempt is spent on it. A missing or torn file goes on: select refuses it (`pool`)
    if (p.fn === 'F3' && this.rules.pool.source === 'build') {
      try { await this.fx.stepPool(this.n); } catch (e) {
        if ((e as { transient?: unknown } | null)?.transient === true) { onceADay(this.fx, `plan-pool-${this.n}`, TEXTS.pool(this.n)); return null; }
      }
    }
    const c = await this.fx.missions.stepRequest({ id: q.id, state: 'claimed' });
    if (!c.ok) { this.fx.log(`plan: step ${this.n}: a ${q.fn} request could not be claimed (${word(c.refusal.error)}); nothing ran`); return 'none'; }
    // what runs is what the claim answered (the row under its lock), checked again
    if (c.fn !== q.fn || this.parse(c.fn, c.params, phase, k) === null) return this.fail(phase, k, PLAN_REASONS.invalid, q.id, q.fn);
    // the start mark before anything runs: a restart from here on finds the claim (3), and the day's starts are never undercounted
    await this.mark(phase, k, 'start', 'runner');
    switch (p.fn) {
      case 'F2': {
        const root = await ensureTrialRoot(this.proc, this.n, this.deps.liveRepo ?? runnerPaths().repo, this.trialBase);
        if (root !== 'ok') return this.fail('build', k, PLAN_REASONS.trialRoot, q.id, 'F2');
        const st = await startBuildUnit(this.proc, { n: this.n, attempt: k, cli: this.deps.cli ?? installedCli() });
        if (st === 'busy') return this.fail('build', k, PLAN_REASONS.unitBusy, q.id, 'F2');
        // a start that answered badly (a timeout, an exit code) may still have started the unit: systemd says (a rejection waits: the claim is read next tick)
        if (st === 'failed' && !(await this.active(k))) return this.fail('build', k, PLAN_REASONS.unitFailed, q.id, 'F2');
        this.fx.log(`plan: step ${this.n}: build attempt ${k}: its unit is started`);
        return 'served';
      }
      case 'plan':
        await this.finish(q.id, 'plan', null);
        return 'served';
      case 'F3': case 'F6': {
        let code: number | 'threw';
        try {
          code = p.fn === 'F3'
            ? await (this.deps.select ?? ((fx, n, a) => selectPhase(fx, n, a, { root: this.deps.root, stepsDir: this.deps.stepsDir })))(this.fx, this.n, k)
            : await (this.deps.result ?? ((fx, n, a) => runResult(fx, n, a, () => {}, () => {}, { root: this.deps.root, stepsDir: this.deps.stepsDir })))(this.fx, this.n, k);
        } catch { code = 'threw'; }
        if (code !== 0) return this.fail(phase, k, code === 'threw' ? PLAN_REASONS.threw : p.fn === 'F3' ? PLAN_REASONS.selectFailed : PLAN_REASONS.reportFailed, q.id, p.fn);
        await this.mark(phase, k, 'done', 'runner');
        await this.finish(q.id, p.fn, null);
        return 'served';
      }
    }
    return 'none';
  }

  /** the request as the allow-list reads it, and it must be the phase's own form at the row's phase and attempt; null otherwise */
  parse(fn: string, params: Record<string, unknown>, phase: StepPhase, attempt: number): StepRequestParams | null {
    if (Object.hasOwn(params, 'fn')) return null;
    let p: StepRequestParams;
    try { p = parseStepRequest({ ...params, fn }); } catch { return null; }
    const want = requestOf(phase, attempt);
    return p.fn === want.fn && (p as { phase?: unknown }).phase === phase && (p as { attempt?: unknown }).attempt === attempt ? p : null;
  }

  // ---- (5) the next phase, (6) a running batch, (7) ready ----

  async advance(): Promise<'none' | 'served'> {
    const views = phaseViews(this.rules, this.planEvents, this.requests, {}, { active: true, heartbeatAgeMs: null });
    // (5) the first phase still todo whose phase before is done (the first phase: the freeze is its "before")
    const i = views.findIndex((v) => v.state === 'todo');
    if (i >= 0 && (i === 0 || views[i - 1]!.state === 'done') && !views.slice(0, i).some((v) => v.state !== 'done')) {
      const phase = views[i]!.phase;
      if (phase === 'batchA' || phase === 'batchB') { await this.mark(phase, 1, 'start', 'runner'); return 'served'; }
      const { fn, ...params } = requestOf(phase, 1);
      const r = await this.fx.missions.stepFile({ number: this.n, fn, params });
      if (!r.ok) { onceADay(this.fx, `plan-file-${this.n}`, TEXTS.fileRefused(this.n, word(r.refusal.error))); return 'none'; }
      if (r.existed) return 'none'; // filed before; step-state answers it as a request of the plan on the next read
      this.fx.log(`plan: step ${this.n}: ${phase} attempt 1 is filed`);
      return 'served';
    }
    // (6) a screening phase that runs: its end, from batchStatus (a wait is no failure, S16-R1 "the screening phases' ends")
    const run = views.find((v) => (v.phase === 'batchA' || v.phase === 'batchB') && v.state === 'running'
      && this.marks.some((m) => m.phase === v.phase && m.attempt === v.attempt && m.mark === 'start'));
    if (run) {
      const batch = run.phase === 'batchA' ? 'A' : 'B';
      const gov: GoverningStep = { number: this.n, rules: this.rules, frozenAt: this.s.rules!.frozenAt ?? '' };
      let st: BatchStatus;
      try { st = await (this.deps.batch ?? ((fx, g, x) => batchStatus(fx, g, x, { root: this.deps.root ?? installedRoot(), stepsDir: this.deps.stepsDir })))(this.fx, gov, batch); }
      catch { onceADay(this.fx, `plan-batch-${this.n}`, TEXTS.batch(this.n)); return 'none'; }
      const v = phaseViews(this.rules, this.planEvents, this.requests, { [batch]: st }, { active: true, heartbeatAgeMs: null }).find((x) => x.phase === run.phase)!;
      if (v.state === 'failed') return this.fail(run.phase, run.attempt, v.reason ?? PLAN_REASONS.refused, null, run.phase);
      if (v.state === 'done') { await this.mark(run.phase, run.attempt, 'done', 'runner', { counts: { capped: st.capped, unscreened: st.unscreened } }); return 'served'; }
      return 'none';
    }
    // final review I-1: a build, select or report that runs at attempt k from its start mark while its request at k has ended (refused or done by another
    // hand: the stale-claim refusal, a manual step-request) with no done or failed mark. Nothing would ever end it, so it fails, and Retry or Abandon is
    // possible again. A build's unit is asked first and stopped if it is still there (a rejection waits), and its trial leftovers are removed. A batch is
    // apart: its request is done at its start by design, and its end comes from batchStatus (6).
    const ended = views.find((v) => v.state === 'running' && v.phase !== 'batchA' && v.phase !== 'batchB'
      && this.marks.some((m) => m.phase === v.phase && m.attempt === v.attempt && m.mark === 'start')
      && this.requests.some((q) => q.phase === v.phase && q.attempt === v.attempt && (q.state === 'refused' || q.state === 'done'))
      && !this.requests.some((q) => q.phase === v.phase && q.attempt === v.attempt && (q.state === 'pending' || q.state === 'claimed')));
    if (ended) {
      const k = ended.attempt;
      if (ended.phase !== 'build') return this.fail(ended.phase, k, PLAN_REASONS.requestEnded, null, ended.phase);
      if (await this.active(k)) {
        await stopBuildUnit(this.proc, this.n, k);
        if (await this.active(k)) return 'none';
      }
      const left = await this.left(true);
      return this.fail('build', k, PLAN_REASONS.requestEnded, null, 'F2', { left });
    }
    // a failed phase that has no failed mark yet (a refused request the mark did not reach): the mark, so Retry can file the next attempt
    const unmarked = views.find((v) => v.state === 'failed' && !this.marks.some((m) => m.phase === v.phase && m.attempt === v.attempt && m.mark === 'failed'));
    if (unmarked) return this.fail(unmarked.phase, unmarked.attempt, unmarked.reason ?? PLAN_REASONS.refused, null, unmarked.phase);
    // (7) ready, once, after the last phase: it waits for the owner's close, or for the controller's code go-live when the selection ships
    if (views.length > 0 && views.every((v) => v.state === 'done') && !this.marks.some((m) => m.mark === 'ready')) {
      const last = views[views.length - 1]!;
      let ships = false;
      const sel = views.find((v) => v.phase === 'select');
      if (sel) ships = eventOf(await eventsOf(this.fx, this.n, 'F3'), 'F3', { kind: 'select', attempt: sel.attempt })?.summary.ships === true;
      await this.mark(last.phase, last.attempt, 'ready', ships ? 'controller' : 'owner-close');
      return 'served';
    }
    return 'none';
  }
}
