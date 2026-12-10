// Evolution step 15 (S15-R1, R2, R11): what the runner needs from the mission CLI's step-* commands (server/src/cli/evolve-missions.ts; effects.ts
// implements them, MissionCli extends this). Used only against an image whose `config` answers `steps: true` (C6: an older image has none).
// The shapes come from the contract (shared/contracts/src/evolve-steps.ts); the wrappers re-check every answer field by field, and a refusal (exit 1
// with an error code) comes back as { ok: false }, anything else throws. Anti-gaming: nothing here names a task id; `stepTrainRuns` answers 0/1
// lists in one fixed order, and `stepRequestsText` is the only call that returns text (redacted by the CLI).

import type { StepActor, StepDesignState, StepEventFn, StepFunction, StepRequestParams, StepRules, StepState, StepSummary } from '../../shared/contracts/src/evolve-steps.ts';
import type { Refusal } from './loop.ts';

/** `step-state`: a step's golive record (set by `step-golive`, CLI only): the controller's git dir and incoming ref */
export type StepGoliveRecord = { gitDir: string; incomingRef: string };
/** a pending request: `params` as stored (the function name apart), `request` = `{fn, ...params}` re-checked by parseStepRequest (null when it does not pass: refuse it) */
export type StepPendingRequest = { id: string; fn: StepFunction; params: Record<string, unknown>; request: StepRequestParams | null; requestedBy: string; at: string };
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
