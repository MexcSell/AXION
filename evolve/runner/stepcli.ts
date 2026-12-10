// Evolution step 15 (S15-R1, R2, R11): what the runner needs from the mission CLI's step-* commands (server/src/cli/evolve-missions.ts; effects.ts
// implements them, MissionCli extends this). Used only against an image whose `config` answers `steps: true` (C6: an older image has none).
// The shapes come from the contract (shared/contracts/src/evolve-steps.ts) as TYPES ONLY: the installed runner is `git archive evolve` (install.sh),
// so `shared/` does not exist next to it and a value import from there would stop the whole runner at start. What the wrappers need at run time is
// copied below (host copies, pinned to the contract by server/test/evolve15-step-cli.test.ts). The wrappers re-check every answer field by field, and
// a refusal (exit 1 with an error code) comes back as { ok: false }, anything else throws. Anti-gaming: nothing here names a task id; `stepTrainRuns` answers 0/1
// lists in one fixed order, and `stepRequestsText` is the only call that returns text (redacted by the CLI).

import type { StepActor, StepDesignState, StepEventFn, StepFunction, StepRules, StepState, StepSummary } from '../../shared/contracts/src/evolve-steps.ts';
import type { Refusal } from './loop.ts';

// ---- host copies of the contract's constants and its summary check (no import from shared/ at run time; see the header) ----
export const STEP_FUNCTION_NAMES = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] as const;
export const STEP_STATE_NAMES = ['draft', 'frozen', 'closed', 'abandoned'] as const;
export const STEP_DESIGN_STATE_NAMES = ['pending-scrub', 'published'] as const;
/** the limits of an event summary (STEP_SUMMARY_LIMITS) */
export const STEP_SUMMARY_BOUNDS = { keys: 40, key: 40, string: 80, array: 500 } as const;
const SUMMARY_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
/** A copy of an event summary (aggregates only, S15-R9: numbers, booleans, strings of at most 80 characters, number lists of at most 500, plain keys); throws a fixed text otherwise. */
export function checkStepSummary(x: unknown): StepSummary {
  const L = STEP_SUMMARY_BOUNDS;
  const bad = () => new Error('The step event summary is not valid.');
  if (Object.prototype.toString.call(x) !== '[object Object]') throw bad();
  const entries = Object.entries(x as Record<string, unknown>);
  if (entries.length > L.keys) throw bad();
  const out: StepSummary = {};
  for (const [k, v] of entries) {
    if (k.length > L.key || !SUMMARY_KEY.test(k)) throw bad();
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    else if (typeof v === 'string' && v.length <= L.string) out[k] = v;
    else if (Array.isArray(v) && v.length <= L.array && v.every((n) => typeof n === 'number' && Number.isFinite(n))) out[k] = [...(v as number[])];
    else throw bad();
  }
  return out;
}

/** `step-state`: a step's golive record (set by `step-golive`, CLI only): the controller's git dir and incoming ref */
export type StepGoliveRecord = { gitDir: string; incomingRef: string };
/**
 * a pending request: `params` as stored (the function name apart). The step functions re-check `{fn, ...params}` against the allow-list (the
 * contract's parseStepRequest, S15-R1; it needs a host copy, as shared/ is not installed) before they act, and refuse a request that does not pass
 */
export type StepPendingRequest = { id: string; fn: StepFunction; params: Record<string, unknown>; requestedBy: string; at: string };
/** `step-state`: the newest step that is a draft or frozen, its highest rules version (with the code pins) and its pending requests, oldest first */
export type StepStateAnswer = {
  step: { number: number; state: StepState; title: string; goal: string; designMd: string | null; designState: StepDesignState; golive: StepGoliveRecord | null } | null;
  rules: { version: number; rules: StepRules; sha256: string; codePins: Record<string, string> } | null;
  requests: StepPendingRequest[];
};
export type StepOk<T extends object = object> = ({ ok: true } & T) | { ok: false; refusal: Refusal };

export interface StepCli {
  stepState(): Promise<StepStateAnswer>;
  /** the controller's draft (the text was scrubbed locally first; stored `published`); refusal: step_exists */
  stepCreate(b: { number: number; title: string; goal: string; designMd: string }): Promise<StepOk>;
  /**
   * the next rules version with its code pins (never empty); `by` = a user id (the owner whose site request the runner serves), default the first
   * administrator. Refusals: no_such_step, step_closed, design_pending, unchanged, rules_final, no_such_user, user_not_admin, conflict
   */
  stepFreeze(b: { number: number; rules: StepRules; codePins: Record<string, string>; by?: string }): Promise<StepOk<{ version: number; sha256: string; previous: string | null }>>;
  /** the scrubbed text of a `pending-scrub` draft (and its title and goal, when given); refusals: no_such_step, not_pending */
  stepPublish(b: { number: number; designMd: string; title?: string; goal?: string }): Promise<StepOk>;
  /** CLI only (S15-R7); refusals: no_such_step, step_abandoned */
  stepGolive(b: { number: number; gitDir: string; incomingRef: string }): Promise<StepOk>;
  /** one event; the summary is aggregates only (checked here and by the CLI); refusal: no_such_step */
  stepEvent(b: { number: number; fn: StepEventFn; actor: StepActor; summary: StepSummary; textMd: string | null }): Promise<StepOk>;
  /** pending → claimed | refused, claimed → done | refused; the answer carries the request (its `requestedBy` is the owner of an F1 request); refusals: no_such_request, bad_transition */
  stepRequest(b: { id: string; state: 'claimed' | 'done' | 'refused'; reason?: string }): Promise<StepOk<{ id: string; state: string; fn: StepFunction; params: Record<string, unknown>; requestedBy: string }>>;
  /** F3's input: the first n complete full-set train runs of the base, oldest first; `solved` is a 0/1 list in one fixed task order (the same length for every run) */
  stepTrainRuns(q: { base: string; n: number }): Promise<{ id: string; purpose: string; strategyVersion: number; engineerSeconds: number; solved: (0 | 1)[] }[]>;
  /** F2's input: the redacted request text of each named mission whose change went live (an id that is not live is left out) */
  stepRequestsText(q: { missions: string[] }): Promise<Record<string, string>>;
  /** S15-R11: one owner-only notification per `key` (route /evolve?tab=steps); `created` false = this key was sent before */
  stepNotify(n: { key: string; title: string; body: string }): Promise<{ created: boolean; id: string | null }>;
}
