// The runner loop (evolution step 2): one owner request (an `improve` mission) becomes one change, end to end. Pure: every
// effect (mission CLI, git, Workshop, typecheck, Guard, files, clock) comes in through RunnerEffects (effects.ts).
//
// One change, under the runner lock (R24; held for the whole change):
//   kill switches → claim (`next`) → for attempt 1..3:
//     export evolve/main (one sha per attempt; the previous attempt's commit/files/report/checks/guard fields are cleared
//     from the mission, M4) → engineer (web-dev-01, Workshop) → commit built by the runner (parent = that sha) → no diff ⇒
//     failed "no change" → [once --inject-failure only: the failure commit on top] → gates on the whole diff: secret ⇒
//     failed, the scratch objects and tree deleted, nothing shown → typecheck (fail ⇒ next attempt, the errors as feedback)
//     → reviewer (tester-01; not ok ⇒ next attempt, the concerns as feedback) → protected or flags (R34: only now, after the
//     typecheck and the review passed) ⇒ needs_owner (commit held at incoming/evolve-<id>-a<n>, the reviewer's verdict and
//     the approve command in the mission) → push incoming/evolve-<id>-a<n>
//     → `axion-guard deploy` (release-01 mirrors its steps; busy ⇒ wait 60 s, retry, max 30 min) → live ⇒ completed;
//     rejected at build/checks ⇒ next attempt with the reason; rolled_back ⇒ failed (2 in a row ⇒ PAUSED); other ⇒ failed.
//     An engineer run that times out, errors or gives no report ⇒ the next attempt with the reason (R29); a container that
//     could not be confirmed gone ⇒ the change stops.
// After the Guard answered, its real outcome goes to runner-history FIRST, then the mission's finish; a finish that throws
// leaves an `unsettled` line, which the reconcile at the start of every tick (M1) settles from the Guard's history (never a
// second, other finish). An `unclear` Guard outcome also writes PAUSED (M2); exit 1 with a live record counts as live only
// when evolve/main is at the commit (M3). A refused mission write (Gone), an unsettled finish or a runner error is
// followed at once by that reconcile and `recover` (I3: the mission must not stay working/checking/deploying), recover
// only when no deploy is left open. Before claiming, an unfinished Guard deploy (state.json `deploying`) stops the tick
// like a halt (M2); the claim itself checks the run halt (`next`, M7: one container per idle tick). Step 4.1 (F5): only at
// startup, one that a host reboot provably cut off before the switch is rolled back by the runner itself (reboot.ts).
// `once --inject-failure` (Claude Code's exit demo): the injected commit is never held for approval (a hit or a Guard
// exit 3 ends the change failed, and approve refuses an injected entry), and if it ever goes live that is an alarm: the
// mission fails, PAUSED is written, the remedy (axion-guard revert) is logged.
// Kill switches (PAUSED, a run halt, a stopping runner) are checked before every step; a tripped one ends the change
// `failed` with the reason. A refused mission write (the mission left `running`: paused, canceled) stops the change at
// once and is never retried; the runner-history keeps the truth. Every text that reaches the mission is redacted with every
// form of every secret, and nothing the engineer produced (report, file names, diffstat) is shown before the gates pass.
// Step 3 (Task 7, C4): a thumbs-down revert mission (origin revert) has one attempt, no engineer and no reviewer: revert.ts
// builds it in repo.git (prepareRevert: went-live check, noop, conflict, gates), then the same typecheck, R34 hold and Guard;
// any failure ends it failed (never a next attempt). Its deploy/held lines carry `revertOf`; live → the `reverted` churn entry.
// Step 4 (Task 4, S4-R14, C6): after the reviewer accepted and before the R34 hold, a change with test files gets the proof check
// (proof.ts: every new test fails without the product files, every test file passes with them, via `axion-guard test`): refused
// or an error ⇒ the next attempt with the reason; Guard busy ⇒ wait in place (never an attempt, never a re-claim), past 30 min ⇒
// failed. Its time is Guard time (off the wall cap). Not for a revert or --inject-failure; `once --inject-vacuous` (P11) adds a
// vacuous test after the engineer and always ends failed at the proof check (never held, never deployed).
// Step 4 (Task 6, S4-R15): an idle tick or the day cap may run the day's self-improvement cycle (selfimprove.ts: propose, screen,
// bench, decide), under the same lock; its bench stops between tasks when a mission becomes claimable (C7).
// Step 5 (Task 3, S5-R1..R13): after the proof check and before the R34 hold or the Guard, the attack (attack.ts): an attacker run
// writes up to 3 attack tests, `axion-guard test --tails` runs them on the candidate, a no-tool referee judges each failure. A defect
// ⇒ the next attempt with the failing case as feedback (attempt 3 ⇒ failed); survived, invalid or error ⇒ the change goes on. Skipped
// (recorded only when `config` reports the switch, C6) for the Attacker off, a revert, --inject-failure/--inject-vacuous, a test-only
// change and a held change (S5-R9); never in approve. Attack time is off the wall cap; the usage limit hit in the attack writes the
// quota pause when the change ends (D5). After each attacked attempt the invalid-rate brake may switch the Attacker off (S5-R5).
// `once --inject-defect` (S5-R10, P7): one attempt; a line of the engineer's product code removed; it ends failed right after the
// attack (found or missed), or "not reached" before it; never held, never deployed, never requeued, every line injected.
// Step 6 (Task 4b, outcome-tick.ts; §4.1, S6-R1..R18): after the Settings pause check and before the thumbs revert and `next`, the
// outcome check measures the newest live change (`axion-guard measure`, journeys, personas for a chat change within the day's cap), records
// its verdict (runner-history, outcomes.jsonl, then the mission) and on `reverted` files a revert as `evolve-outcome` that `next` claims in
// the same tick; the brake turns the switch off after too many errors. Never on an inject run, and only when `config` reports the switch
// (C6). An idle or day-cap tick may run the daily chat check (once per UTC day). The journey gate (S6-R12): after the reserved-names
// check, a change whose web/src lacks a marker of the installed journey contract goes back to the engineer with the marker named (attempt
// 3 ⇒ failed). `once --inject-slowdown | --inject-chat-break` (S6-R11, S6-P2): the demo's commit on top of the engineer's; it goes live
// (completed `live`, never the inject_live alarm, also when settled), every line `injected` with injectKind 'outcome'; the next plain tick
// measures it and always reverts it; refused while the outcome check is off (chat-break also when today's persona runs are used up).

import { gates, loadRules, redactSecrets } from './gates.ts';
import type { GateResult } from './gates.ts';
import type { Mission } from './prompts.ts';
import type { EngineerResult, ReviewResult } from './workshop.ts';
import type { ClassifyInput } from '../guard/classify.ts';
import { AGENTS, ATTACK_LIMITS, CAPS, changeRefOf, FEEDBACK_LINES, QUOTA, REF_PREFIX, TIMING } from './config.ts';
import { effectiveLimits, HANG_GUARD_MS, HOST_LIMITS, limitText, underLimit } from './limits.ts';
import type { DbSettings, Limits } from './limits.ts';
import { areaBlocked, areasOf, blockedPatch, churnKind } from './churn.ts';
import type { ChurnEntry } from './churn.ts';
import { payloadHash, runnerStatus, scorecardRows } from './scorecard.ts';
import { ideaTick, testArea } from './ideas.ts';
import { fileRevertRequest, prepareRevert, recordReverted } from './revert.ts';
import type { IdeaInfo } from './prompts.ts';
import type { WorkshopRun } from './workshop.ts';
import type { RawSignals } from './signals.ts';
import { activeStrategy, seedAtStartup, strategySupported } from './strategy.ts';
import type { StrategyRead } from './strategy.ts';
import { needsProof, runProof, vacuousPath } from './proof.ts';
import type { GuardTestAnswer, ProofFileResult, ProofRun } from './proof.ts';
import { closeLeftoverBenchRuns } from './bench.ts';
import type { BenchCli, BenchEffects, BenchPurpose } from './bench.ts';
import { selfImproveTick } from './selfimprove.ts';
import { recoverRebootDeploy } from './reboot.ts';
import type { GuardDeploying, GuardLockInfo } from './reboot.ts';
import type { CycleScores, SelfImproveCli, SelfImproveEffects } from './selfimprove.ts';
import type { PopulationCli } from './oneoff.ts';
import type { StepCli } from './stepcli.ts';
import { attackerState, attackRecord, attackSkip, brake, BRAKE_OUTCOME, isReservedAttackName, plantCandidates, runAttack, switchNote } from './attack.ts';
import type { AttackFileLine, AttackRecord, AttackRun } from './attack.ts';
import { missingJourneyMarkers } from './outcome.ts';
import type { OutcomeRecord } from './outcome.ts';
import { chatCheckTick, outcomeState, outcomeTick, personaRunsLeft } from './outcome-tick.ts';
import type { MeasureAnswer, MissionOutcome, OutcomeDemo } from './outcome-tick.ts';
import { loadJourneyContract } from './prompts.ts';

export type Refusal = { error: string; [k: string]: unknown };
export type WriteResult = { ok: true } | { ok: false; refusal: Refusal };
type Guard = { outcome: string; failedStep?: string; reason?: string };
/** what `progress` accepts in `evolve` (Task 2: never an end state; a retried attempt is working/checking + guard) */
export type EvolvePatch = {
  state?: 'claimed' | 'working' | 'checking' | 'deploying';
  attempt?: number; commit?: string; base?: string; filesChanged?: string[]; diffStat?: string; checks?: string;
  guard?: Guard; report?: string; hits?: string[];
  /**
   * F1 (step 4.1): an injected demo run (`once --inject-failure`, `--inject-vacuous`, step 5 `--inject-defect`), sent only on such a
   * run (an older CLI refuses the key). Durable on the mission (runner-history is trimmed): `strategy-evidence` leaves the mission out.
   */
  injected?: true;
  /**
   * step 5 (S5-R12, Task 2): the attempt's attack (outcome, files, defects found, invalid files). Sent only when `config` reports
   * `attackerEnabled` (C6: an older image's strict schema refuses it); never in the clear list, overwritten by each attempt (D3).
   */
  attack?: AttackRecord;
  /**
   * step 6 (S6-P3): the outcome check's record of a live change. Never sent by `progress` or `finish` (the CLI refuses it there): only
   * `MissionCli.recordOutcome` (`outcome <M-id>`) writes it, only to a step 6 image (C6). The type is here so the host copy is pinned.
   */
  outcome?: MissionOutcome;
};
export type FinishEvolve = Omit<EvolvePatch, 'state'> & { state?: 'rejected' | 'rolled_back' | 'failed' };
/** M4: the change fields of an earlier attempt, removed from the mission at the start of each attempt */
export const ATTEMPT_FIELDS = ['commit', 'filesChanged', 'diffStat', 'report', 'checks', 'guard', 'hits'] as const;
export type ProgressBody = { by: string; text: string; evolve: EvolvePatch; clear?: (typeof ATTEMPT_FIELDS)[number][] };
/** requeue: Claude 1's usage limit (the mission stays running, `queued`, and is claimed again); noop: nothing to change */
export type FinishBody = { outcome: 'completed' | 'failed' | 'needs_owner' | 'requeue' | 'noop'; text: string; evolve: FinishEvolve };

// ---- host copies of the Task 1/2 shapes (host code does not import server code; evolve2-runner-bodies pins them, D7) ----

/** `config` (Task 2): the stored settings (null: no row → the ceilings, ideas off), thumbs-down revert requests, queued ideas */
export type CliConfig = { settings: DbSettings | null; revertRequests: { mission: string; commit: string; by: string }[]; queuedIdeas: number;
  /** step 7 (C6): the image has the population commands (bench-results, bench-usage, population-*, selection-record, bench-margin) */
  population?: boolean;
  /** step 8: the image takes repeat/rejudge runs, runs and means, and strategy-rejudge; population alone fails closed */
  sequential?: boolean;
  /** step 13 (S13-R2): the image has `bench-task-counts` (the screening step reads the per-task counts of the reserve's runs) */
  screening?: boolean;
  /** step 15 (S15-R1): the image has the step-* commands and stamps a step's run in bench-start; without it the runner never touches a step */
  steps?: boolean };
/** `signals` (Task 2): the newest run halts and improve missions (no mission text, no member data) */
export type CliSignals = {
  halts: { scope: string; target: string; halted: boolean; reason: string; at: string }[];
  missions: { id: string; title: string; origin: string; state: string | null; status: string; updatedAt: string; revertOf?: { mission: string; commit: string } }[];
};
/** a scorecard row of `sync` (the store's ChangeRow): absent optional fields are omitted, never null */
export type ChangeRow = {
  commit: string; at: string; outcome: string;
  failedStep?: string; mission?: string; origin?: string; testsPassed?: number; rollbackSeconds?: number; reason?: string;
  /** step 4 (P4): the strategy version the change's claim used (the claim line's strategyVersion) */
  strategyVersion?: number;
};
/** step 4 (Task 1's StrategyDto, the fields the runner reads): `strategy-active` */
export type CliStrategy = { version: number; engineerGuidance: string; ideaGuidance: string };
/** the runner status of `sync` (EvolveRunnerStatus in shared/contracts/src/evolve-loop.ts) */
export type EvolveRunnerStatus = {
  at: string; paused: string | null; quotaUntil: string | null; streak: number; changesToday: number;
  limits: { changesPerDay: number; wallMinutes: number; engineerMinutes: number; rollbacksToPause: number; ideasEnabled: boolean };
  blockedAreas: string[]; lastIdeaAt: string | null;
  /** step 5 (S5-R12, C2): the 7-day attack counts; sent only when `config` reports attackerEnabled (C6) */
  attacks?: { survived: number; defect: number; invalid: number; error: number; sinceDays: 7 };
  /** step 6: the 7-day outcome counts (outcomes.jsonl, demos and manual runs left out); sent only when `config` reports outcomeEnabled (C6) */
  outcomes?: { kept: number; reverted: number; error: number; skipped: number; sinceDays: 7 };
  /** step 6: the daily chat check (the newest score of each of the last 30 UTC days; the last run's answers, redacted and clipped) */
  chat?: {
    series: { day: string; score: number | null; failed: number }[];
    last: { at: string; score: number | null; failed: number;
      answers: { persona: string; turn: number; question: string; answer: string; score: number | null; failed: boolean; why: string }[] } | null;
  };
};

/**
 * server/src/cli/evolve-missions.ts through the live image (effects.ts). Exit 1 refusals come back as { ok: false }. Step 4: the
 * bench commands (Task 5, bench.ts) and the self-improvement cycle's (Task 6, selfimprove.ts).
 */
export interface MissionCli extends BenchCli, SelfImproveCli, PopulationCli, StepCli {
  /** any failure of the check itself counts as halted (fail closed); also the Settings › Evolution pause */
  halted(): Promise<{ halted: boolean; reason?: string }>;
  recover(): Promise<string[]>;
  /**
   * claims the next mission; `halted` = the run halt or the Settings pause is active (the claim checks it, M7). Step 6 (T4b-C7):
   * `revertOnly` (`next --revert-only`, only to a step 6 image, C6): a revert mission or nothing (the day-cap tick)
   */
  next(o?: { revertOnly?: boolean }): Promise<{ mission: Mission | null; halted?: string }>;
  /** M6: `file --owner <name> --text <text>` (Claude Code files an owner request) */
  file(owner: string, text: string): Promise<{ id: string }>;
  progress(id: string, body: ProgressBody): Promise<WriteResult>;
  finish(id: string, body: FinishBody): Promise<WriteResult>;
  approved(id: string): Promise<WriteResult>;
  /** step 3: Settings › Evolution and the revert requests; throws on any failure (the runner then stays paused: C2, fail closed) */
  config(): Promise<CliConfig>;
  /**
   * step 13 (S13-R2): `bench-task-counts` {benchBase, purpose}: per task the judged runs' count (`of`) and solved count, and the
   * engineer seconds of those runs; only to an image whose `config` reports screening: true
   */
  benchTaskCounts(q: { benchBase: string; purpose: BenchPurpose;
    /**
     * step 15 (S15-R4, R10): count by step and batch (the runs stamped with them; with includeUnstamped also the unstamped screen runs on the
     * base); the answer's seconds are then every stamped run of the step (all time; each the greater of its row's and its results' seconds) and
     * secondsToday those started in the UTC day (a run counts to the day it started), and `running` lists its stamped runs still running. Only to an
     * image whose config reports steps: true
     */
    step?: { number: number; batch: 'A' | 'B'; includeUnstamped: boolean } }): Promise<{ tasks: { taskId: string; solved: number; of: number }[]; seconds: number; secondsToday?: number;
      /** step 15 (with `step`): the step's stamped runs still running (each run's seconds: the greater of its row's and its results' sum) */
      running?: { id: string; startedAt: string; seconds: number; solved: number; total: number }[] }>;
  /** step 3: the scorecard rows and the runner status (throws on any failure) */
  sync(p: { changes: ChangeRow[]; runner: EvolveRunnerStatus }): Promise<void>;
  /** step 3: the Settings › Evolution pause from the host (`settings-pause`, the reason ≤ 200 on stdin as {reason}, never argv; no --by) */
  settingsPause(reason: string): Promise<void>;
  settingsResume(): Promise<void>;
  /** step 3 (Task 6): what the GM's idea call may see: run halts and the newest improve missions (no text; throws on failure) */
  signals(): Promise<CliSignals>;
  /** step 3: `file --origin idea`, the idea on stdin (the only way to set origin 'idea'); throws on failure */
  fileIdea(idea: IdeaInfo): Promise<{ id: string }>;
  /**
   * step 3 (G3): `settings-set`, the patch on stdin, no --by (the first approved administrator); throws on failure. Step 4 (Task 6):
   * also `selfImproveEnabled` (`axion-evolve self-improve --on|--off`)
   */
  settingsSet(patch: { ideasEnabled?: boolean; selfImproveEnabled?: boolean;
    /** step 5 (C1): the Attacker switch (`axion-evolve attacker --on|--off`, the brake); sent only to an image whose config reports it (C6) */
    attackerEnabled?: boolean;
    /** step 6: the outcome check (`axion-evolve outcomes --on|--off`, the brake) and the daily chat check (`chat-check --on|--off`); C6 */
    outcomeEnabled?: boolean; chatCheckEnabled?: boolean }): Promise<void>;
  /**
   * step 3 (Task 7): `file --origin revert --of <mission> --commit <sha> --by <user id>` (a thumbs-down request of `config`):
   * the new revert mission, or `exists` (revert_exists: one was filed for that commit before); any other refusal (not_live,
   * staffing_unfinished with the mission's id, …) or failure throws
   */
  fileRevert(r: { mission: string; commit: string; by: string }
    /**
     * step 6 (S6-R14): the outcome check's revert: `--by-system evolve-outcome [--why <rule>|demo]` (never a person; the CLI's first approved
     * administrator owns it). Only to a step 6 image (C6).
     */
    | { mission: string; commit: string; bySystem: 'evolve-outcome'; why?: 'broken' | 'slower' | 'console' | 'chat' | 'demo' }): Promise<{ id: string } | { exists: string }>;
  /**
   * step 4 (Task 3): `strategy-active`: the active strategy, or null when the DB holds none. Throws on any failure; a CLI that
   * does not know the command (an older live image: exit 2 usage) throws an error with `unsupported: true`.
   */
  strategyActive(): Promise<CliStrategy | null>;
  /**
   * step 4 (Task 3): `strategy-seed`, {engineerGuidance, ideaGuidance} on stdin: v1 active, only if no strategy exists. true = it
   * wrote v1 (the CLI's `seeded`), false = a strategy row existed already; throws on failure
   */
  strategySeed(g: { engineerGuidance: string; ideaGuidance: string }): Promise<boolean>;
  /**
   * step 6 (S6-P3): `outcome <M-id>`, {commit, outcome} on stdin: the outcome record of a live change (it replaces the mission's summary:
   * the reason says the change is live). A refusal (no_such_mission, not_improve, not_live) comes back as { ok: false }; anything else throws.
   */
  recordOutcome(id: string, body: { commit: string; outcome: MissionOutcome }): Promise<WriteResult>;
  /** step 6 (S6-P10): `chat-alert`, {at, score, failed} on stdin: one admins-only warning notification, deduplicated by `at`; throws on failure */
  chatAlert(a: { at: string; score: number | null; failed: number }): Promise<{ created: boolean; id: string | null }>;
}

/** one line of runner-history.jsonl: outcomes and pointers only, never a diff, a report or a secret */
export type HistoryEntry = {
  at: string;
  /** retry: the Guard rejected an attempt at build/checks and the change goes on (closes that attempt's deploy line);
   *  unsettled: the Guard answered and the end line was written, but the mission's finish threw: reopens the deploy for
   *  the next start's reconcile (`since` = when that deploy started) */
  event: 'claim' | 'deploy' | 'retry' | 'held' | 'end' | 'unsettled' | 'pause' | 'resume' | 'note'
    /** step 3: one GM idea call (ideas.ts), its outcome (filed, none, dropped, judged_out, error, quota) and the filed mission */
    | 'idea'
    /** step 4 (Task 4): one proof check of an attempt (proof.ts): outcome passed, refused, error or busy, and per-file results */
    | 'proof'
    /** step 4 (Task 5): a bench run's start (outcome start), each task (task, outcome solved|unsolved) and its end (done|stopped|error) */
    | 'bench'
    /**
     * step 4 (Task 6): a self-improvement cycle (selfimprove.ts): `start` (before the GM's call: the evidence's hash and length, the
     * removed tree paths), then one end line (promoted, refused, screened_out, stopped, skipped or error) with the version and the
     * aggregate scores. P7: the day cap counts the distinct `cycle` ids of a UTC day.
     */
    | 'self-improve'
    /**
     * step 4.1 (F5): at startup the runner ran `axion-guard rollback` for an unfinished deploy a host reboot cut off (reboot.ts):
     * `guardRollback`, the deploy's `sha` and `step`, outcome rolled_back (state.json cleared) or error (the halt stays)
     */
    | 'recover'
    /**
     * step 5 (attack.ts): one attempt's attack: outcome survived, defect, invalid, error, skipped (with the reason) or stopped, its
     * per-file results (`attackFiles`), `uncounted` when the brake does not count it (D6); or the brake's own line (outcome `brake`)
     */
    | 'attack'
    /**
     * step 6 (outcome-tick.ts): one outcome check of a live change (outcome kept, reverted, error or skipped, with `rule`, the reason and
     * `uncounted`), the revert it filed (outcome revert_filed, `revertMission`), the brake (outcome brake) or a daily chat check (outcome chat)
     */
    | 'outcome'
    /**
     * step 7 (oneoff.ts): the one-off go-live work on a bench base (`base`): the margin from the A/A runs (outcome margin, `margin`,
     * `flips`), a pool join (outcome joined, `version`, the aggregate counts), its end at the one-off cap (outcome ended) and its
     * completion (outcome done); and the quota courtesy skip of a self-improvement tick (outcome courtesy, once per UTC day), and the owner's line that ends it early
     * (outcome courtesy-cleared, S7-R22, `axion-evolve self-improve --clear-courtesy`).
     * Task 4b (popcycle.ts): a cycle's pool changes (outcome joined or left, `version`, `cycle`). Never counted as a cycle (P7),
     * never a per-task result
     */
    | 'population'
    /**
     * step 11 (S11-R3): approve replayed the held commit (`from`, on `base`) onto the live commit (`live`): the replayed commit
     * (`to` = `commit`) at its own ref (`ref`), with the git patch id both sides share (`patchId`). Written before the mission's `approved`
     */
    | 'replayed';
  /** step 11 (S11-R3), on a replayed line: the held commit that was replayed, the replayed commit (also `commit`), the live commit it is on */
  from?: string; to?: string; live?: string;
  /** step 7, on a population line: the promotion margin M and the A/A flips behind it */
  margin?: number; flips?: number;
  /**
   * step 6 (S6-P2): on every line of an outcome demo (`once --inject-slowdown | --inject-chat-break`), next to `injected: true`: the demo
   * is allowed to go live (never the inject_live alarm) and is always reverted after its measurement
   */
  injectKind?: 'outcome';
  demo?: OutcomeDemo;
  /** step 6, on an outcome line: the rule that reverted the change, and the revert mission it filed */
  rule?: string; revertMission?: string;
  /** step 6 (review I1), on an outcome line (a change's verdict, or `manual`): the run used a persona A/B slot of the day's cap */
  personas?: boolean;
  /** step 5, on an attack line: each attack file's result (paths, ran/pass, the referee's verdict and short reason; never a tail) */
  attackFiles?: AttackFileLine[];
  /** step 5 (D6, D5): an attack error the brake does not count (an attacker timeout, needs_owner, the usage limit, a Guard busy past its wait) */
  uncounted?: true;
  /** step 4.1 (F5), on a recover line */
  guardRollback?: boolean; sha?: string; step?: string;
  /**
   * step 15 (S15-R4, fix round 1 C1), on a step-stamped bench run's start line: its step, batch, chunk size and per-task engineer cap (seconds), so a
   * run a restart cuts off is ended at its full budget (tasks x cap: closeLeftoverBenchRuns and the step's screening)
   */
  stepRun?: { number: number; batch: 'A' | 'B'; tasks: number; capSeconds: number };
  mission?: string; attempt?: number; commit?: string; base?: string; ref?: string;
  /** an end's outcome (live, rolled_back, rejected, failed, needs_owner, stopped, gone, error, inject_live, requeued, settled, …) */
  outcome?: string; reason?: string; injected?: boolean; by?: string; since?: string;
  /** step 3, on claim/deploy/held lines: `git patch-id --stable` of the engineer's diff, its areas (churn.ts), the mission's origin */
  patchId?: string; areas?: string[]; origin?: string;
  /**
   * step 3 (Task 7), on a revert's deploy/held lines: the reverted change (its mission and commit), its own patch id (its diff on
   * its parent) and areas: the `reverted` churn entry whoever sees the revert go live writes (runChange, approve, settle)
   */
  revertOf?: { mission: string; commit: string; patchId: string; areas: string[] };
  /**
   * step 4 (P4), on a claim line: the version of the strategy whose guidance the change's engineer got (a version read from the
   * DB, now or earlier in this process). Absent for a revert (no engineer) and when no version was ever read (the seed text).
   */
  strategyVersion?: number;
  /** step 4 (Task 4), on a proof line: each test file's result without the change's product files (base) and with it (cand) */
  results?: ProofFileResult[];
  /** step 4 (Task 5), on bench lines: the run id, the task, the split, the purpose, the counts and engineer seconds */
  run?: string; task?: string; split?: string; purpose?: string; solved?: number; total?: number; seconds?: number;
  /** step 8: a `population` line `rejudge`/`rejudge-ended` (runs, mean), and a `self-improve` end line's repeat runs (`repeatRuns`) */
  runs?: number; mean?: number; repeatRuns?: number;
  /**
   * step 4 (Task 6, S4-R10), on self-improve lines: the cycle id, the sha256 and byte length of the evidence block the proposer
   * got, the paths removed from its tree, the candidate's version and the aggregate scores (never per-task results)
   */
  cycle?: string; evidenceSha256?: string; evidenceBytes?: number; removedPaths?: string[]; version?: number; scores?: CycleScores;
  /** step 4 (S4-R30, I4), on self-improve lines: the proposer tree's text files in which a forbidden name was rewritten to [task] */
  scrubbedFiles?: number;
  /**
   * step 7 (§5.4 step 1), on a population cycle's self-improve lines: the parent draw: the pool's versions, their weights (same
   * order), the seed (the cycle id) and the chosen version. Nothing else (no fitness, novelty or per-task data)
   */
  selection?: { versions: number[]; weights: number[]; seed: string; chosen: number };
};
export type GuardStep = { step: string; event: 'start' | 'end'; ok?: boolean; detail?: string };
export type GuardResult = { outcome: string; failedStep?: string; reason?: string; image?: string; hits?: string[]; base?: string };
/**
 * `axion-guard deploy`: exit 0 live, 1 rejected/rolled back/error, 2 usage, 3 needs owner, 4 busy. `result` is the first JSON
 * line of its stdout: display only (a candidate's test output can reach the Guard's output). `recorded` is the Guard's own
 * history.jsonl outcome for this sha since this deploy started (deployMirrored fills it): with the exit code, the authority.
 */
export type DeployAnswer = { code: number; result: GuardResult | null; stderr: string; recorded?: GuardResult | null;
  /** M3: evolve/main is at the deployed commit after the Guard ended (read only for exit 1 with a live record) */
  mainAtSha?: boolean };
export type Diff = { text: string; files: ClassifyInput[]; stat: string };
/**
 * step 3 (Task 7): a revert built in repo.git (effects.ts revertCommit): ok (the commit on live, an empty change directory, the
 * target's resolved parent), noop (the tree is live's already), conflict (the files), refused (a merge or a root commit)
 */
export type RevertResult = { kind: 'ok'; sha: string; changeDir: string; parent: string } | { kind: 'noop'; why: string }
  | { kind: 'conflict'; files: string[] } | { kind: 'refused'; why: string };
/** step 11 (S11-R3): a held commit replayed onto the live commit (effects.ts replayHeld); `reason`: fixed wording and counts only */
export type ReplayResult = { ok: true; sha: string; heldPatchId: string; replayedPatchId: string } | { ok: false; reason: string };

/** Step 4: the bench's host effects are in BenchEffects (Task 5, bench.ts), the proposer's in SelfImproveEffects (Task 6, selfimprove.ts). */
export interface RunnerEffects extends BenchEffects, SelfImproveEffects {
  /** step 13 (S13-R4): evolve/bench/tasks-v<k>.json (k >= 1; tasks-v1.json has no version) of the runner's own installed copy, parsed JSON; null when the file is missing */
  benchTasksOld(k: number): Promise<unknown | null>;
  /**
   * step 14 (S14-R2): evolve/bench/reserve-v<k>.json (1 <= k <= 99; it holds task set version k + 2) of the runner's own installed
   * copy, parsed JSON; null when the file is missing
   */
  benchReserveOld(k: number): Promise<unknown | null>;
  missions: MissionCli;
  /** the values of secrets/*.env (≥ 12 characters), read now; empty = refuse to work */
  secrets(): Promise<string[]>;
  /** the PAUSED file's text, or null */
  paused(): Promise<string | null>;
  writePaused(reason: string): Promise<void>;
  clearPaused(): Promise<boolean>;
  /**
   * step 11 (S11-R2): APPROVE-WAITING in the runner root: an `axion-evolve approve` is waiting for the runner lock. null = none, or one that does
   * not count (unreadable, a dead pid, older than 3 h; such a file is removed here). It only makes the runner idle; it never authorizes anything.
   */
  approveWaiting(): Promise<{ mission: string; pid: number; since: string } | null>;
  markApproveWaiting(m: { mission: string; pid: number; since: string }): Promise<void>;
  /** removes the marker only when it names `pid` (never another approve's) */
  clearApproveWaiting(pid: number): Promise<void>;
  readHistory(): Promise<HistoryEntry[]>;
  appendHistory(e: Omit<HistoryEntry, 'at'>): Promise<void>;
  /** the runner lock (R24); null = another runner process (an approve) holds it */
  lock(): Promise<(() => Promise<void>) | null>;
  /** at start, under the lock: leftovers of a killed runner (containers, change trees) */
  sweep(): Promise<string[]>;
  /** removes the runner's Workshop and typecheck containers now (never the Guard); on a stop signal and ExecStopPost */
  killWorkers(): Promise<string[]>;
  /** this process holds runner.lock now (its stop handler removes the Workshop containers only then: they are its own) */
  holdsLock(): boolean;
  /** evolve/main in the Guard's repository */
  liveSha(): Promise<string>;
  /** `git archive <base>` into <changeDir>/tree, owned by the Workshop user axion-ws (R31); returns changeDir */
  exportTree(id: string, attempt: number, base: string): Promise<string>;
  /**
   * `capMs` (step 3): the effective cap of this run: min(the DB's engineer minutes, the change's remaining wall time), ≥ 60 s. Step 9
   * (S9-R4b): `noEngineerLimit` when engineerMinutes is 0: the Workshop clamps to the 4 h hang guard instead of the host 30 min
   */
  engineer(o: { changeDir: string; mission: Mission; attempt: number; feedback?: string; capMs: number; noEngineerLimit?: true;
    /** step 4 (Task 3): the active strategy's engineer guidance (capGuidance'd), appended after the fixed prompt */
    guidance?: string }): Promise<EngineerResult>;
  /** the tree as a commit on `parent` (scratch objects, hooks off); null when the tree equals the parent's */
  commit(o: { changeDir: string; parent: string; message: string }): Promise<string | null>;
  /** `once --inject-failure` only: a commit on `parent` that fails the Guard's watch */
  injectFailure(o: { changeDir: string; parent: string }): Promise<string>;
  diff(changeDir: string, base: string, sha: string): Promise<Diff>;
  /** after the secret gate passed: the scratch objects into the Guard's repository */
  importObjects(changeDir: string, base: string, sha: string): Promise<void>;
  typecheck(o: { changeDir: string; sha: string; name: string }): Promise<{ ok: boolean; log: string;
    /** step 4 (S4-R27): false = tsc never ran (docker, the copy, a timeout): not the change's fault */
    ran?: boolean }>;
  reviewer(o: { mission: Mission; diff: string; attempt: number }): Promise<ReviewResult>;
  resolveRef(ref: string): Promise<string | null>;
  setRef(ref: string, sha: string): Promise<void>;
  deleteRef(ref: string): Promise<void>;
  removeChange(id: string): Promise<void>;
  /** runs the Guard; `onStep` gets its history.jsonl step lines for `sha` while it runs */
  deploy(o: { ref: string; sha: string; approve?: { sha: string; base: string } }, onStep: (s: GuardStep) => void): Promise<DeployAnswer>;
  /** the Guard's recorded outcome for `sha` (history.jsonl, at or after `since`), or null */
  guardOutcome(sha: string, since?: string): Promise<GuardResult | null>;
  /** a live axion-guard holds the Guard lock */
  guardBusy(): Promise<boolean>;
  /**
   * R41: the commit of this mission's change that went live, from the durable went-live record (appendHistory adds a line
   * for every `end` with outcome live; never trimmed), or null.
   */
  wentLive(mission: string): Promise<string | null>;
  /** M2: state.json's unfinished deploy (`deploying`), as a reason; null = none. An unreadable state.json is a reason too. */
  guardDeploying(): Promise<string | null>;
  /** step 4.1 (F5): state.json's `deploying` as it stands; null = none; throws when state.json cannot be read or trusted */
  guardDeployState(): Promise<GuardDeploying | null>;
  /** step 4.1 (F5): the Guard's lock file (pid, its boot id, this boot's id, whether the pid is alive); null = no lock file; throws when unreadable */
  guardLock(): Promise<GuardLockInfo | null>;
  /** step 4.1 (F5): `axion-guard rollback` (argv only, started like a deploy); its exit code and the tail of its output */
  guardRollback(): Promise<{ code: number; text: string }>;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(msg: string): void;
  /** SIGTERM/SIGINT seen */
  stopping(): boolean;
  // ---- step 3 ----
  /** QUOTA-PAUSE.json (B8): Claude 1's usage limit pauses the runner until `until`; null = none. An unreadable file is a pause. */
  quotaPause(): Promise<{ until: number; reason: string } | null>;
  writeQuotaPause(until: number, reason: string): Promise<void>;
  clearQuotaPause(): Promise<void>;
  /** churn.jsonl (append-only, never trimmed) */
  readChurn(): Promise<ChurnEntry[]>;
  appendChurn(e: Omit<ChurnEntry, 'at'>): Promise<void>;
  /** `git patch-id --stable` of a diff (on stdin): its first field, 40 hex */
  patchId(diff: string): Promise<string>;
  /** the Guard's history.jsonl lines (the last 4 MB), parsed; for the scorecard */
  guardLines(): Promise<unknown[]>;
  /** scorecard.json (mode 600): the payload the runner syncs */
  writeScorecard(p: { changes: ChangeRow[]; runner: EvolveRunnerStatus }): Promise<void>;
  // ---- step 3 (Task 6): the GM's idea call ----
  /** the raw signals (signals.ts): the Guard's and the runner's history, the active slot's log, BACKLOG.md of the tree, the CLI's `signals` */
  rawSignals(changeDir: string): Promise<RawSignals>;
  /** the GM's idea call: a read-only Workshop run on <changeDir>/tree (workshop.ts runIdea) */
  idea(o: { changeDir: string; prompt: string }): Promise<WorkshopRun>;
  /** the idea judge (tester-01): no tools, no mount (workshop.ts runJudge); step 5 (C7): `capMs`, the attack's referee (2 min) */
  judge(o: { prompt: string; name: string; capMs?: number }): Promise<WorkshopRun>;
  /** step 15 (S15-R6): the step reviewer, a Workshop model call with no tools (workshop.ts runStepReviewer); absent in a fake that does not need it */
  stepReview?(prompt: string): Promise<WorkshopRun>;
  // ---- step 3 (Task 7): the thumbs-down revert ----
  /**
   * the revert of `target` on `live` in the bare repo.git, no worktree: `git merge-tree --write-tree --merge-base=<target>
   * <live> <target^>` and `commit-tree <tree> -p <live>` (author and committer axion-evolve revert); the message is
   * `Revert "<target subject>"`, a blank line, then `message`. ok: <changes>/<id>/a1 is created empty.
   */
  revertCommit(o: { id: string; target: string; live: string; message: string }): Promise<RevertResult>;
  /** `git merge-base --is-ancestor a b` */
  isAncestor(a: string, b: string): Promise<boolean>;
  // ---- step 11 (S11-R3): approve replays the approved patch onto a moved evolve/main ----
  /**
   * `cherry-pick --no-edit <commit>` in a throw-away worktree of repo.git checked out at `onto` (no conflict resolution, no hooks,
   * no rerere). Both patch ids from git now: `git diff <base> <commit> | git patch-id --stable` and `git diff <onto> <sha> | git
   * patch-id --stable`. ok only for a clean pick with equal ids; only then is `ref` created (create-only: an existing ref is a
   * failure). The worktree is always removed (also on a conflict or an error).
   */
  replayHeld(o: { commit: string; base: string; onto: string; ref: string }): Promise<ReplayResult>;
  // ---- step 4 (Task 4): the proof check (proof.ts); guardTest is the bench's too (Task 5, bench.ts) ----
  /**
   * `axion-guard test <ref> [--scripts a.mjs,…] [--server-tests server/test/x.test.ts,…]` (Task 2); `scripts` are plain names in
   * web/scripts/ (a web/scripts/ prefix is dropped; a _helper is refused). ok: exit 0 and the Guard's history `test` end event
   * (ok:true) for the ref's commit, read from the offset taken before the start, results keyed by repo path (P3: never stdout);
   * busy: exit 4; build: exit 1 with failedStep 'build' on that end event (S4-R27: the bench's unsolved('build')); error:
   * anything else (exit 3: needsOwner, S4-R25; a shrunk history or another sha fails closed). `approve` (S4-R25, only after the
   * owner's approval): `--approve <sha> --approve-base <base>`. `base` (S4-R34, the bench's judge runs only): `--base <sha>`, the
   * Guard classifies against that commit (it must be live or an ancestor of live); never together with `approve`.
   */
  guardTest(ref: string, scripts: string[], serverTests: string[], approve?: { sha: string; base: string }, base?: string,
    /** step 5 (D2): `--tails`, the failing files' output tails (the attack only) */
    opt?: { tails?: boolean }): Promise<GuardTestAnswer>;
  /** a commit in repo.git on `base`: the base tree with `paths` as in `cand` (a path absent in `cand` is left out) */
  baseWithTests(base: string, cand: string, paths: string[]): Promise<string>;
  /** P11, `once --inject-vacuous` only: a commit on `parent` adding web/scripts/inject-vacuous-<mission>.mjs, which exits 0 */
  injectVacuous(o: { changeDir: string; parent: string; mission: string }): Promise<string>;
  // ---- step 5 (Task 3): the attacker (attack.ts) ----
  /** C8: `git archive <sha>` (the candidate) into <changes>/<id>/a<n>-attack/tree, owned by axion-ws; returns that change dir */
  attackTree(id: string, attempt: number, sha: string): Promise<string>;
  /** the attacker (workshop.ts runAttacker) on <changeDir>/tree: Read, Glob, Grep, Write to the attack paths only; 10 min */
  attacker(o: { changeDir: string; mission: Mission; attempt: number; diff: string; ownTests: string[] }): Promise<WorkshopRun>;
  /**
   * P6: the attacker's tree as a commit on `parent` (the candidate; scratch objects in <changeDir>, nothing in repo.git yet) and its
   * diff on `parent`; `drop`: attack files removed from the tree first (a flagged one is never committed). null: nothing changed.
   */
  attackCommit(o: { changeDir: string; parent: string; drop?: string[] }): Promise<{ sha: string; diff: Diff } | null>;
  /** removes <changes>/<id>/a<n>-attack (the attacker's tree and its scratch objects) */
  removeAttackTree(id: string, attempt: number): Promise<void>;
  /** S5-R10, `once --inject-defect` only: a commit on `parent` with line `line` (exactly `text`) of `file` removed from the tree */
  injectDefect(o: { changeDir: string; parent: string; file: string; line: number; text: string }): Promise<string>;
  /** exit check (M-188): puts a removed candidate line back into the engineer's tree (its planted commit failed the typecheck) */
  restoreLine(o: { changeDir: string; file: string; line: number; text: string }): Promise<void>;
  // ---- step 6 (Task 4b): the outcome check (outcome-tick.ts) ----
  /**
   * `axion-guard measure <cand> (--base <sha> [--personas] | --chat-only)`, started detached like guardTest; argv holds only shas and flags.
   * ok: exit 0 and the Guard's history `measure` end event (ok:true, well-formed metrics of `cand`, the kind and base asked for), read from
   * the offset taken before the start (never stdout); failed: exit 1 with an ok:false end event; busy: exit 4; error: anything else.
   */
  guardMeasure(o: { cand: string; base?: string; personas?: boolean; chatOnly?: boolean }): Promise<MeasureAnswer>;
  /** state.json's activeSha and previousSha; null = no state.json; throws when it cannot be read or trusted */
  guardState(): Promise<{ activeSha: string | null; previousSha: string | null } | null>;
  /** outcomes.jsonl (S6-P4), oldest first; a torn or unknown line is skipped; no file = []; throws on any other read error */
  readOutcomes(): Promise<OutcomeRecord[]>;
  /** appends one record (mode 600; the file keeps the newest OUTCOMES_KEEP lines) */
  appendOutcome(r: OutcomeRecord): Promise<void>;
  /** R41's went-live record: its newest line (the change that went live last), or null; throws when it cannot be read */
  lastWentLive(): Promise<{ at: string; mission: string; commit: string } | null>;
  /** S6-R12: every data-journey marker in <changeDir>/tree/web/src/**\/*.{ts,tsx} (plain directories and regular files only, bounded) */
  journeyMarkers(changeDir: string): Promise<Set<string>>;
  /** S6-R11, `once --inject-slowdown` only: a commit on `parent` delaying GET /api/v1/missions by 1.5 s in lock mode (server/src/app.ts) */
  injectSlowdown(o: { changeDir: string; parent: string }): Promise<string>;
  /** S6-R11, `once --inject-chat-break` only: a commit on `parent` cutting the company context out of the GM's answers (company-context.ts) */
  injectChatBreak(o: { changeDir: string; parent: string }): Promise<string>;
}

export type ChangeOutcome = {
  mission: string;
  /** inject_live: the injected failure went live (an alarm, never a success) */
  outcome: 'live' | 'needs_owner' | 'rejected' | 'rolled_back' | 'failed' | 'stopped' | 'gone' | 'error' | 'inject_live'
    /** step 3 (B8): Claude 1's usage limit; the mission was requeued and the runner paused until the limit resets */
    | 'requeued'
    /** step 3 (Task 7): a revert with nothing to undo (finish noop) */
    | 'noop';
  attempt: number; commit?: string; reason: string;
  /** the mission may still show the change in flight (a refused write, a finish that threw, a runner error): settle it now */
  settle?: true;
};
export type TickResult =
  | { kind: 'busy' } | { kind: 'paused'; reason: string } | { kind: 'halted'; reason: string }
  | { kind: 'cap'; count: number } | { kind: 'idle' } | { kind: 'change'; outcome: ChangeOutcome };

class Stop extends Error {}
/** startup could not settle a deploy (the Guard still runs after the reconcile cap): neither reconcile nor recover now */
export class StillDeploying extends Error {}
class Gone extends Error {
  refusal: Refusal;
  constructor(r: Refusal) { super(`mission write refused: ${r.error}`); this.refusal = r; }
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,40}$/;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const short = (sha: string) => sha.slice(0, 12);
export const refName = (id: string, attempt: number) => `${REF_PREFIX}${id}-a${attempt}`;
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** the mission CLI refuses NUL and lone surrogates (exit 2): replace them, never fail a write over a cut log */
export const storable = (s: string) => s.replace(/\u0000/g, '�').replace(LONE, '�');
export const lastLines = (s: string, n = FEEDBACK_LINES) => s.replace(/\s+$/, '').split('\n').slice(-n).join('\n');

/**
 * UTC-day claims in the runner's own history (the day cap). Step 6 (ruling T4b-C7): a revert's claim (origin 'revert') is exempt from the
 * cap: it lowers risk, so a day with reverts still allows the full number of new changes
 */
export function claimsToday(h: HistoryEntry[], now: number): number {
  const day = new Date(now).toISOString().slice(0, 10);
  return h.filter((e) => e.event === 'claim' && e.origin !== 'revert' && typeof e.at === 'string' && e.at.slice(0, 10) === day).length;
}

/**
 * Consecutive rolled-back changes, newest first: counts change ends that went through a slot switch (live or rolled_back)
 * until a live one or a `resume`; ends that never reached the watch (failed, rejected, needs_owner, gone) are skipped.
 */
export function rollbackStreak(h: HistoryEntry[]): number {
  let n = 0;
  for (let i = h.length - 1; i >= 0; i--) {
    const e = h[i];
    if (e.event === 'resume') break;
    if (e.event !== 'end') continue;
    if (e.outcome === 'live') break;
    if (e.outcome === 'rolled_back') n++;
  }
  return n;
}

function deepRedact<T>(v: T, red: (s: string) => string): T {
  if (typeof v === 'string') return red(v) as T;
  if (Array.isArray(v)) return v.map((x) => deepRedact(x, red)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepRedact(x, red)])) as T;
  return v;
}

/** the mission writes of one change, redacted; a refusal marks the mission gone (no write is ever retried) */
function writer(fx: RunnerEffects, id: string, secrets: string[]) {
  const red = (s: string) => storable(redactSecrets(s, secrets));
  const w = {
    gone: null as Refusal | null,
    red,
    async say(by: string, text: string, evolve: EvolvePatch, clear?: ProgressBody['clear']): Promise<void> {
      if (w.gone) throw new Gone(w.gone);
      const r = await fx.missions.progress(id, { by, text: red(text), evolve: deepRedact(evolve, red), ...(clear ? { clear } : {}) });
      if (!r.ok) {
        w.gone = r.refusal;
        fx.log(`${id}: progress refused (${r.refusal.error}); the change stops here`);
        throw new Gone(r.refusal);
      }
    },
    /** the end of the change; a refusal is logged (the history keeps the outcome) */
    async finish(outcome: FinishBody['outcome'], text: string, evolve: FinishEvolve): Promise<boolean> {
      if (w.gone) return false;
      const r = await fx.missions.finish(id, { outcome, text: red(text), evolve: deepRedact(evolve, red) });
      if (!r.ok) { w.gone = r.refusal; fx.log(`${id}: finish refused (${r.refusal.error})`); return false; }
      return true;
    },
  };
  return w;
}

const isoOf = (t: number) => { try { return new Date(t).toISOString(); } catch { return String(t); } };

/**
 * Step 3 (B8): the quota pause's reason while it lasts. An expired one is removed with one `note` line ("quota pause ended"),
 * never a `resume` line (a quota pause is not the owner's resume: the rollback streak goes on) and never touching PAUSED.
 */
export async function quotaReason(fx: RunnerEffects): Promise<string | null> {
  const q = await fx.quotaPause();
  if (q === null) return null;
  if (q.until > fx.now()) return `Claude 1's usage limit was reached: paused until ${isoOf(q.until)} (${q.reason.slice(0, 120)})`;
  await fx.clearQuotaPause();
  await fx.appendHistory({ event: 'note', reason: 'quota pause ended' });
  fx.log(`the quota pause ended (it lasted until ${isoOf(q.until)})`);
  return null;
}

/**
 * Every pause source, in order (C2): stopping → PAUSED → the quota pause → the run halt or the Settings › Evolution pause (`halted`).
 * `ignorePaused` (step 9, `axion-evolve outcome --now`): PAUSED is not a stop (measuring is not new work); every other source still is.
 */
export async function stopReason(fx: RunnerEffects, o: { ignorePaused?: boolean } = {}): Promise<string | null> {
  if (fx.stopping()) return 'the runner is stopping';
  const p = o.ignorePaused ? null : await fx.paused();
  if (p !== null) return `the runner is paused (PAUSED: ${p.trim().slice(0, 200)})`;
  const q = await quotaReason(fx);
  if (q !== null) return q;
  const h = await fx.missions.halted();
  if (h.halted) return `a run halt is active (${h.reason ?? 'halted'})`;
  return null;
}

/**
 * Step 3: a churn entry for a Guard answer that is the change's own fault (churn.ts), never for an injected run, never twice for
 * the same commit and kind, never without a patch id (an old history line). A failure here is logged; the change goes on.
 */
async function recordChurn(fx: RunnerEffects, e: { outcome: string; failedStep?: string; mission: string; commit: string; patchId?: string; areas?: string[]; injected?: boolean }): Promise<void> {
  if (e.injected) return;
  const kind = churnKind(e.outcome, e.failedStep);
  if (kind === null || !e.patchId) return;
  try {
    if ((await fx.readChurn()).some((x) => x.commit === e.commit && x.kind === kind)) return;
    await fx.appendChurn({ kind, mission: e.mission, commit: e.commit, patchId: e.patchId, areas: e.areas ?? [] });
  } catch (x) {
    fx.log(`churn entry for ${e.mission} (${short(e.commit)}) not written: ${msg(x).slice(0, 200)}`);
  }
}

type DeployCtx = { fx: RunnerEffects; w: ReturnType<typeof writer>; id: string; attempt: number };

/** the Guard, with busy retries and its steps mirrored into the mission by release-01 */
async function deployMirrored(c: DeployCtx, o: { ref: string; sha: string; approve?: { sha: string; base: string } }): Promise<DeployAnswer> {
  const { fx, w } = c;
  const t0 = fx.now();
  const since = new Date(t0).toISOString();
  let chain: Promise<void> = Promise.resolve();
  const onStep = (s: GuardStep) => {
    const what = s.event === 'start' ? 'started' : s.ok === false ? 'failed' : 'passed';
    const text = `Guard: ${s.step} ${what}${s.detail ? `: ${s.detail}` : ''}`;
    chain = chain.then(() => w.say(AGENTS.release, text, { state: 'deploying', attempt: c.attempt })).catch(() => { /* gone: logged by say */ });
  };
  let saidBusy = false;
  for (;;) {
    const a = await fx.deploy(o, onStep);
    await chain;
    // the decision's authority: the Guard's own outcome record for this sha, written after this deploy started
    if (a.code !== 4) {
      const recorded = await fx.guardOutcome(o.sha, since).catch(() => null);
      // M3: exit 1 with a live record (e.g. the Guard failed after its record): live only when evolve/main is at the commit
      const mainAtSha = a.code === 1 && recorded?.outcome === 'live' ? await fx.liveSha().then((x) => x === o.sha, () => false) : undefined;
      return { ...a, recorded, ...(mainAtSha !== undefined ? { mainAtSha } : {}) };
    }
    if (fx.now() - t0 + TIMING.busyWaitMs > TIMING.busyMaxMs) {
      return { code: 4, result: null, stderr: `the Guard stayed busy for ${Math.round(TIMING.busyMaxMs / 60_000)} min (another deploy held its lock)` };
    }
    if (!saidBusy && !w.gone) {
      await w.say(AGENTS.release, `The Guard is busy (another deploy holds its lock); trying again every ${TIMING.busyWaitMs / 1000} s for up to ${TIMING.busyMaxMs / 60_000} min.`, { state: 'deploying', attempt: c.attempt });
      saidBusy = true;
    }
    await fx.sleep(TIMING.busyWaitMs);
    const why = await stopReason(fx);
    if (why) throw new Stop(`${why} (while waiting for the busy Guard)`);
  }
}

const unclearText = (a: DeployAnswer) => `the Guard's outcome is unclear (exit ${a.code}, its history records ${a.recorded?.outcome ?? 'no outcome'} for this commit since the deploy started); treated as failed, never live`;
const guardText = (a: DeployAnswer) => {
  if (guardKind(a) === 'unclear') return `${unclearText(a)}: ${lastLines(a.stderr, 10)}`;
  const r = a.recorded ?? a.result;
  if (!r) return `the Guard gave no result (exit ${a.code}): ${lastLines(a.stderr, 10)}`;
  return `${r.outcome}${r.failedStep ? ` at ${r.failedStep}` : ''}${r.reason ? `: ${r.reason}` : ''}`;
};
/** display fields: the history record first, the stdout line only as a fallback; the outcome is the decided one */
const guardInfo = (a: DeployAnswer): Guard => {
  const k = guardKind(a);
  const r = a.recorded ?? a.result;
  return {
    outcome: k,
    ...(r?.failedStep ? { failedStep: r.failedStep } : {}),
    reason: (k === 'unclear' ? unclearText(a) : r?.reason ?? lastLines(a.stderr, 20)).slice(-3900),
  };
};


/**
 * The Guard's outcome: its exit code AND its own history.jsonl record (`recorded`) must agree. live only with exit 0 and a
 * live record (or exit 1, a live record and evolve/main at the commit: M3); needs_owner only with exit 3; rejected/rolled_back
 * only with exit 1. Anything else (a disagreement, no record, an exit 2) is `unclear`, which is handled as failed and never
 * as live, and pauses the runner (M2). The stdout line never decides.
 */
function guardKind(a: DeployAnswer): 'live' | 'rolled_back' | 'rejected' | 'needs_owner' | 'busy' | 'unclear' {
  if (a.code === 4) return 'busy';
  const rec = a.recorded?.outcome;
  if (a.code === 0 && rec === 'live') return 'live';
  // M3: the tie-break of exit 1 with a live record is evolve/main: at the commit → live (never reported failed)
  if (a.code === 1 && rec === 'live' && a.mainAtSha === true) return 'live';
  if (a.code === 3 && rec === 'needs_owner') return 'needs_owner';
  if (a.code === 1 && (rec === 'rejected' || rec === 'rolled_back')) return rec;
  return 'unclear';
}

/** P11: the end of an `once --inject-vacuous` run (it always ends failed at the proof check: never held, never deployed) */
function vacuousText(pr: ProofRun, file: string): string {
  const tail = 'An injected run is never held or deployed; nothing was deployed.';
  if (pr.kind === 'refused' && pr.results.some((r) => r.file === file && r.base === true)) {
    return `inject-vacuous run: the proof check refused the injected vacuous test ${file}, as it must:\n${pr.feedback}\n${tail}`;
  }
  const what = pr.kind === 'refused' ? `it refused the change, but not for that test: ${pr.feedback}` : pr.kind === 'error' || pr.kind === 'busy' ? `it could not run: ${pr.text}` : `it answered ${pr.kind}`;
  return `inject-vacuous run: the proof check did NOT refuse the injected vacuous test ${file} (${what}). ${tail}`;
}

const SECRET_TEXT = 'The change was refused before anything was pushed: it contained a secret value or a credential marker. '
  + 'The tree and the commit were deleted; nothing from it is shown.';

/** the text of the inject alarm (the injected failure went live) */
export const injectAlarmText = (sha: string, id: string) => `ALARM: the injected failure commit ${sha} of ${id} went LIVE: the Guard's watch `
  + 'did not roll it back, so evolve/main carries the 503 health hook of `axion-evolve once --inject-failure`. The runner paused itself. '
  + 'Remedy: axion-guard revert (back to the previous commit), check axion-guard status, then axion-evolve resume.';

async function raiseAlarm(fx: RunnerEffects, sha: string, id: string): Promise<void> {
  const t = injectAlarmText(sha, id);
  await fx.writePaused(t);
  await fx.appendHistory({ event: 'pause', mission: id, reason: t.slice(0, 300) });
  fx.log(t);
}

/** M2: an unclear Guard outcome pauses the runner (someone must look at axion-guard status before the next change) */
async function pauseUnclear(fx: RunnerEffects, id: string, a: DeployAnswer, red: (s: string) => string): Promise<void> {
  const why = red(`${unclearText(a)} (mission ${id}, at ${new Date(fx.now()).toISOString()}). Check axion-guard status and history, then: axion-evolve resume`);
  await fx.writePaused(why);
  await fx.appendHistory({ event: 'pause', mission: id, reason: why.slice(0, 300) });
  fx.log(why);
}

/**
 * `limit` (step 3): the rollbacks in a row before the pause in force (Settings › Evolution min()'d with the ceiling). Returns the
 * reason when it wrote PAUSED, else null. Step 9 (S9-R2): null (a stored 0) → the runner never pauses itself for rollbacks.
 */
async function pauseOnStreak(fx: RunnerEffects, id: string, limit: number | null): Promise<string | null> {
  if (limit === null || underLimit(rollbackStreak(await fx.readHistory()), limit)) return null;
  const why = `${limit} consecutive changes were rolled back (last: ${id}); paused by the runner at ${new Date(fx.now()).toISOString()}. `
    + 'Remove with: axion-evolve resume';
  await fx.writePaused(why);
  await fx.appendHistory({ event: 'pause', reason: why });
  fx.log(why);
  return why;
}

/**
 * Fix round 1, I1 (C2): before a claim or an approve, the streak is compared with the limit in force. A rollback settled with a
 * looser limit (startup's host value, unreadable settings) or a setting lowered meanwhile must not let the next change start.
 */
async function streakPause(fx: RunnerEffects, h: HistoryEntry[], limit: number | null): Promise<string | null> {
  if (underLimit(rollbackStreak(h), limit)) return null;
  const last = [...h].reverse().find((e) => e.event === 'end' && e.outcome === 'rolled_back');
  return pauseOnStreak(fx, last?.mission ?? '?', limit);
}

type Deployed = { ref: string; sha: string; base: string; since: string };

/**
 * One claimed mission, start to end. Never throws (a runner error ends the mission `failed`, unless the Guard had answered).
 * Step 3: `limits` are the limits in force for this tick: the wall cap (claim → Guard handoff) is checked at every checkpoint,
 * the engineer gets min(engineer minutes, remaining wall) (≥ 60 s); Claude 1's usage limit requeues the mission (B8); an
 * engineer diff identical (git patch-id) to a churn entry goes back to the engineer; the Guard's answer records churn.
 */
export async function runChange(fx: RunnerEffects, m: Mission, opts: { inject: boolean; limits: Limits;
  /** step 4 (Task 3): the strategy read at the claim (one read per change: every attempt gets the same guidance) */
  strategy?: StrategyRead;
  /** P11 (Task 4): `once --inject-vacuous`: a vacuous test on top of the engineer's commit; the proof must refuse it (never deployed) */
  vacuous?: boolean;
  /**
   * step 5 (S5-R10, P7): `once --inject-defect`: one attempt; a line of the engineer's product code removed after the engineer; the
   * change ends failed right after the attack (found: `defect`, else `missed`), or "not reached" before it. Never held or deployed.
   */
  defect?: boolean;
  /** step 5: the Attacker switch as `config` reported it at the claim (absent: unsupported and off) */
  attacker?: { supported: boolean; enabled: boolean };
  /**
   * step 6 (S6-R11, S6-P2): `once --inject-slowdown | --inject-chat-break`: the demo's commit on top of the engineer's; every line injected
   * with injectKind 'outcome'. Going live is its expected path (completed `live`, never the inject_live alarm, its went-live record written);
   * the outcome check measures it at the next tick and always reverts it. Never held, never requeued, no churn.
   */
  outcomeDemo?: OutcomeDemo }): Promise<ChangeOutcome> {
  const t0 = fx.now();
  const lim = opts.limits;
  /** the change's wall: the limit in force, or (step 9, S9-R4b: wallMinutes 0) the host hang guard */
  const wallMs = lim.wallMs ?? HANG_GUARD_MS;
  /** M3: the Guard's time (deploys and busy waits) is not the runner's work: excluded from the wall clock */
  let guardMs = 0;
  const elapsed = () => fx.now() - t0 - guardMs;
  const secrets = await fx.secrets().catch(() => [] as string[]);
  const w = writer(fx, m.id, secrets);
  const red = w.red;
  let attempt = 1;
  let commit: string | undefined;
  let heldRef: string | null = null;
  /** the Guard gave this change its final answer: from here on nothing may finish the mission with another outcome */
  let answered = false;
  /** a finish threw after the Guard answered (an `unsettled` line): the tick settles it right after (I3) */
  let unsettled = false;
  const pushed: string[] = [];
  /** step 3 (Task 7): a thumbs-down revert (one attempt, no engineer, no reviewer; never injected: the tick passes inject false) */
  const isRevert = m.origin === 'revert';
  /** C12: every injected demo run (--inject-failure, --inject-vacuous, --inject-defect; step 6: the outcome demos) */
  const injected = opts.inject || opts.vacuous === true || opts.defect === true || opts.outcomeDemo !== undefined;
  /** S6-P2: an outcome demo's lines carry the kind and the demo next to `injected: true` */
  const mark = injected ? { injected: true, ...(opts.outcomeDemo ? { injectKind: 'outcome' as const, demo: opts.outcomeDemo } : {}) } : {};
  const demoName = opts.vacuous ? 'inject-vacuous' : opts.defect ? 'inject-defect' : opts.outcomeDemo ? `inject-${opts.outcomeDemo}` : 'inject-failure';
  /** P7: an --inject-defect run has one attempt */
  const maxAttempts = isRevert || opts.defect ? 1 : CAPS.attempts;
  /**
   * the Attacker switch as the claim read it; final review Minor 1: read again for every attempt (attackerNow), so a switch-off or the
   * brake while the change is in flight stops the attacks of its later attempts. C6 stays the claim's: an image without the switch at
   * the claim gets no step 5 field all change long
   */
  let atk = opts.attacker ?? { supported: false, enabled: false };
  /** the brake turned the Attacker off during this change: off for its remaining attempts, whatever a later read says */
  let braked = false;
  const attackerNow = async (): Promise<void> => {
    if (braked) { atk = { ...atk, enabled: false }; return; }
    if (!atk.supported) return;
    try {
      atk = attackerState(await fx.missions.config());
    } catch (e) {
      fx.log(`${m.id}: the Attacker switch could not be read again for attempt ${attempt} (the last state read stands): ${red(msg(e)).slice(0, 200)}`);
    }
  };
  /** P7: the --inject-defect attack was reached (an exit before it ends failed "not reached") */
  let attackReached = false;
  /** D5: the usage limit hit during the attack; written when the change ends (a quota pause now would stop the good change at the next checkpoint) */
  let quotaAfter: { until: number; reason: string } | null = null;
  const notReached = (text: string) => (opts.defect && !attackReached
    ? `inject-defect run: the attack was not reached, so the planted defect was never tested. ${text}` : text);
  const hist = (e: Omit<HistoryEntry, 'at'>) => fx.appendHistory({ mission: m.id, ...e, ...mark });
  /** the end line (the truth), then the pause rule */
  const done = async (o: ChangeOutcome): Promise<ChangeOutcome> => {
    const reason = red(o.reason).slice(0, 300);
    await hist({ event: 'end', attempt: o.attempt, outcome: o.outcome, ...(o.commit ? { commit: o.commit } : {}), reason });
    if (o.outcome === 'rolled_back') await pauseOnStreak(fx, m.id, lim.rollbacksToPause);
    return { ...o, reason };
  };
  /** the end line first, then the mission's finish; after a Guard answer a finish that throws leaves an `unsettled` line */
  const end = async (outcome: FinishBody['outcome'], kind: ChangeOutcome['outcome'], text0: string, evolve: FinishEvolve, deployed?: Deployed): Promise<ChangeOutcome> => {
    const text = outcome === 'failed' ? notReached(text0) : text0;
    const r = await done({ mission: m.id, outcome: kind, attempt, ...(evolve.commit ? { commit: evolve.commit } : {}), reason: text.split('\n')[0] });
    try {
      // a refused finish (the mission was paused or canceled meanwhile) leaves the change in flight: recover ends it (I3)
      if (!(await w.finish(outcome, text, { attempt, ...evolve }))) unsettled = true;
    } catch (e) {
      fx.log(`${m.id}: finish ${outcome} failed (${red(msg(e)).slice(0, 200)}); ${deployed ? 'the next start settles it from the Guard\'s history' : 'recover at the next start ends it'}`);
      if (deployed) { await hist({ event: 'unsettled', attempt, ref: deployed.ref, commit: deployed.sha, base: deployed.base, since: deployed.since }); unsettled = true; }
      else unsettled = true; // no finish reached the mission: recover ends it (I3)
    }
    return unsettled ? { ...r, settle: true as const } : r;
  };
  const checkpoint = async (before: string) => {
    const why = await stopReason(fx);
    if (why) throw new Stop(`Stopped before ${before}: ${why}.`);
    // step 9 (S9-R4b): no wall-time limit set (a stored 0) → the host hang guard
    if (elapsed() >= wallMs) {
      throw new Stop(lim.wallMs === null ? `Stopped: the change hit the ${HANG_GUARD_MS / 3_600_000} h hang guard (no wall-time limit is set) before ${before}.`
        : `Stopped: the change hit its wall cap of ${Math.round(wallMs / 60_000)} min before ${before}.`);
    }
  };
  /**
   * B8: Claude 1's usage limit. The quota pause is written first (the next tick is paused until `until`), then the mission is
   * requeued (finish requeue: it stays running and is claimed again), at most QUOTA.maxRequeues times; the next one fails it.
   */
  const requeue = async (who: string, until: number): Promise<ChangeOutcome> => {
    const why = `Claude 1's usage limit was reached (${who}, ${m.id} attempt ${attempt})`;
    await fx.writeQuotaPause(until, why);
    fx.log(`${why}; the runner pauses until ${isoOf(until)}`);
    // P7: an --inject-defect run is never requeued (claimed again it would run unplanted, as a normal change); step 6: nor an outcome demo
    if (opts.defect || opts.outcomeDemo) return await end('failed', 'failed', `${why}. Nothing was committed or deployed.`, { state: 'failed' });
    // I2: the budget restarts after the mission's newest other end (e.g. a Retry after "reached 4 times"); a settled line is no end
    let n = 1;
    const h = await fx.readHistory();
    for (let i = h.length - 1; i >= 0; i--) {
      const e = h[i];
      if (e.event !== 'end' || e.mission !== m.id || e.outcome === 'settled') continue;
      if (e.outcome !== 'requeued') break;
      n++;
    }
    if (n > QUOTA.maxRequeues) {
      return await end('failed', 'failed', `Claude 1's usage limit was reached ${n} times while this mission ran; it is not requeued again. `
        + 'Nothing was deployed. Retry the mission once the limit has reset.', { state: 'failed' });
    }
    return await end('requeue', 'requeued', `${why}. Nothing was committed or deployed; the runner pauses until ${isoOf(until)} and this mission `
      + `is claimed again then (requeue ${n} of ${QUOTA.maxRequeues}).`, {});
  };

  try {
    if (secrets.length === 0) return await end('failed', 'error', 'The runner could not read its secrets (secrets/*.env); it refuses to work without redaction.', { state: 'failed' });
    let feedback: string | undefined;
    let lastRejected: { text: string; evolve: FinishEvolve } | null = null;
    /** S5-R10: the line `--inject-defect` removed (attempt 1, its only attempt) */
    let planted: { file: string; line: number; text: string } | null = null;
    let plantedSha: string | null = null;
    /** S6-R12: the installed journey contract, read once per change (an unreadable one fails the change: fail closed); never for a revert */
    const contract = isRevert ? null : loadJourneyContract();
    for (attempt = 1; attempt <= maxAttempts; attempt++) {
      await checkpoint(`attempt ${attempt}`);
      let changeDir: string, base: string, sha: string, d: Diff, g: GateResult, message: string, engDiff: string, patchId: string, areas: string[];
      let report: string | undefined;
      let revertOf: HistoryEntry['revertOf'];
      if (isRevert) {
        // step 3 (Task 7): the runner builds the revert itself in repo.git (revert.ts): no engineer, no reviewer, one attempt; no
        // importObjects (commit-tree wrote into repo.git; the empty change directory has no scratch objects: F14)
        const p = await prepareRevert(fx, m, { secrets, say: w.say, clear: [...ATTEMPT_FIELDS] });
        if (p.kind === 'end') return await end(p.outcome, p.outcome, p.text, p.evolve);
        ({ changeDir, base, sha, d, g, message, patchId, areas, revertOf } = p);
        engDiff = d.text;
      } else {
        base = await fx.liveSha();
        await w.say(AGENTS.gm, attempt === 1
          ? `The GM handed the change to ${AGENTS.engineer} (attempt 1 of ${CAPS.attempts}, on evolve/main ${short(base)}).`
          : `Attempt ${attempt} of ${CAPS.attempts}: back to ${AGENTS.engineer} with the feedback (on evolve/main ${short(base)}).`,
        { state: 'working', attempt, base, ...(injected ? { injected: true as const } : {}) }, [...ATTEMPT_FIELDS]);
        changeDir = await fx.exportTree(m.id, attempt, base);

        // ---- engineer (nothing it produced is shown before the gates) ----
        // step 9 (S9-R4b): a limit not set (a stored 0) is the host hang guard here, never Infinity
        const capMs = Math.max(60_000, Math.min(lim.engineerMs ?? HANG_GUARD_MS, wallMs - elapsed()));
        const guidance = opts.strategy?.engineerGuidance;
        const eng = await fx.engineer({ changeDir, mission: m, attempt, capMs, ...(lim.engineerMs === null ? { noEngineerLimit: true as const } : {}),
          ...(feedback !== undefined ? { feedback } : {}), ...(guidance ? { guidance } : {}) });
        if (eng.containerAlive) {
          if (eng.quota) await fx.writeQuotaPause(eng.quota.until, `Claude 1's usage limit was reached (the engineer, ${m.id} attempt ${attempt})`);
          return await end('failed', 'failed', `The engineer's container could not be confirmed gone, so its tree was not used (nothing committed): ${eng.error ?? ''}`, { state: 'failed' });
        }
        // B8: before R29 and before any checkpoint (which would see the quota pause and stop the change instead)
        if (eng.quota) return await requeue('the engineer', eng.quota.until);
        if (!eng.ok) {
          // R29: a timeout, a CLI error or a missing report is retried within the attempt cap, with the reason as feedback
          const why = eng.timedOut
            ? `The engineer's run of attempt ${attempt} hit the ${Math.round(capMs / 60_000)} min wall cap and was stopped; nothing was committed.`
            : `The engineer's run of attempt ${attempt} did not finish properly (${red(eng.error ?? 'no report')}); nothing was committed.`;
          feedback = `${why} Start again on a fresh tree: make a smaller, focused change and end your answer with the <report> block.`;
          lastRejected = { text: why, evolve: { state: 'failed' } };
          if (attempt < maxAttempts) { await w.say(AGENTS.gm, `${why} Back to ${AGENTS.engineer}.`, { state: 'working', attempt }); continue; }
          break;
        }
        await w.say(AGENTS.engineer, `${AGENTS.engineer} finished attempt ${attempt}; the runner builds the commit and runs the diff gates.`, { state: 'checking', attempt });

        // ---- commit + gates ----
        await checkpoint('the commit');
        message = `evolve(${m.id}): ${m.title.replace(/\s+/g, ' ').trim().slice(0, 60)}\n\nAttempt ${attempt}, written by ${AGENTS.engineer} in the Workshop.\n`;
        const engSha = await fx.commit({ changeDir, parent: base, message });
        if (engSha === null) return await end('failed', 'failed', 'No change: the engineer changed no file, so nothing was committed or deployed.', { state: 'failed', base });
        if (opts.defect) {
          // S5-R10 (C11): the planted defect: the last added code line of a product file of the engineer's commit, removed
          const ed = await fx.diff(changeDir, base, engSha);
          const cands = plantCandidates(ed.text, ed.files, ATTACK_LIMITS.plantTries);
          if (cands.length === 0) {
            return await end('failed', 'failed', 'The engineer\'s change has no added code line in a product file to plant a defect in. Nothing was deployed.', { state: 'failed', base });
          }
          // exit check (M-185…M-188): a removal that fails the typecheck never reaches the attack, so each planted commit but the
          // last candidate is type-checked; one that fails gets its line back and the line before is tried. The last candidate is
          // kept as it is: the normal typecheck below reports it (and an engineer change that does not compile at all)
          for (const [i, c] of cands.entries()) {
            await checkpoint('the planted defect');
            const s = await fx.injectDefect({ changeDir, parent: engSha, ...c });
            if (i < cands.length - 1) {
              const tc = await fx.typecheck({ changeDir, sha: s, name: `${m.id}-p${i + 1}` });
              if (!tc.ok && tc.ran !== false) {
                fx.log(`${m.id}: inject-defect: removing ${c.file}:${c.line} fails the typecheck; the line goes back and the one before is tried`);
                await fx.restoreLine({ changeDir, ...c });
                continue;
              }
            }
            planted = c;
            plantedSha = s;
            break;
          }
          fx.log(`${m.id}: inject-defect: removing ${planted!.file}:${planted!.line} of the engineer's commit`);
        }
        sha = opts.inject ? await fx.injectFailure({ changeDir, parent: engSha })
          : opts.vacuous ? await fx.injectVacuous({ changeDir, parent: engSha, mission: m.id })
            : opts.outcomeDemo === 'slowdown' ? await fx.injectSlowdown({ changeDir, parent: engSha })
              : opts.outcomeDemo === 'chat-break' ? await fx.injectChatBreak({ changeDir, parent: engSha })
                : planted && plantedSha ? plantedSha : engSha;
        d = await fx.diff(changeDir, base, sha);
        g = gates({ diff: d.text, files: d.files, secrets, report: eng.report, message });
        if (g.secretHits.length > 0) {
          await fx.removeChange(m.id);
          fx.log(`${m.id}: secret gate hit (${g.secretHits.length}); tree and scratch objects deleted`);
          return await end('failed', 'failed', SECRET_TEXT, { state: 'failed' });
        }
        // ---- M4 (step 5): the attack file names are the attacker's; an engineer file there goes back to the engineer ----
        const reserved = d.files.filter((f) => !f.status.startsWith('D') && isReservedAttackName(f.path)).map((f) => f.path);
        if (reserved.length > 0) {
          const text = `The engineer's change of attempt ${attempt} adds ${reserved.slice(0, 3).map((x) => JSON.stringify(x).slice(0, 120)).join(', ')}: the names `
            + 'web/scripts/attack-*.mjs and server/test/attack-*.test.ts are reserved for the attacker; give the test another name.';
          feedback = text;
          lastRejected = { text, evolve: { state: 'rejected', base } };
          if (attempt < maxAttempts) { await w.say(AGENTS.reviewer, `${text} Back to the engineer.`, { state: 'working', attempt }); continue; }
          break;
        }
        // ---- S6-R12 (step 6): every journey marker of the contract stays in web/src; a change that drops one goes back at once ----
        const missing = missingJourneyMarkers(contract!, await fx.journeyMarkers(changeDir));
        if (missing.length > 0) {
          const text = `The engineer's change of attempt ${attempt} removes or renames ${missing.length === 1 ? 'the journey marker' : `${missing.length} journey markers`} `
            + `${missing.slice(0, 10).map((x) => `data-journey="${x}"`).join(', ')} in web/src. The outcome check's journeys (evolve/outcomes/journey-contract.json) `
            + 'need every marker: keep each on the element that shows when its page or step is ready.';
          feedback = text;
          lastRejected = { text, evolve: { state: 'rejected', base } };
          if (attempt < maxAttempts) { await w.say(AGENTS.reviewer, `${text} Back to the engineer.`, { state: 'working', attempt }); continue; }
          break;
        }
        // ---- anti-churn: the engineer's diff must not be a patch the Guard already refused, rolled back or that was reverted ----
        engDiff = sha === engSha ? d.text : (await fx.diff(changeDir, base, engSha)).text;
        patchId = '';
        try { patchId = await fx.patchId(engDiff); } catch (e) { fx.log(`${m.id}: git patch-id failed (${red(msg(e)).slice(0, 200)}); the anti-churn check is skipped for this attempt`); }
        areas = areasOf(d.files);
        let churn: ChurnEntry[] | null = null;
        try { churn = await fx.readChurn(); } catch (e) { fx.log(`${m.id}: the anti-churn record cannot be read (${red(msg(e)).slice(0, 200)})`); }
        const same = blockedPatch(churn ?? [], patchId);
        if (same) {
          const text = `The engineer's change of attempt ${attempt} is identical (git patch-id) to the ${same.kind} change ${short(same.commit)} of ${same.mission}; make a different change.`;
          feedback = text;
          lastRejected = { text, evolve: { state: 'rejected', base } };
          if (attempt < maxAttempts) { await w.say(AGENTS.reviewer, `${text} Back to the engineer.`, { state: 'working', attempt }); continue; }
          break;
        }
        // S3-R12 (I1): an idea may not change a directory anti-churn blocks, checked on the diff the engineer really made (the
        // declared area was checked at the pick only, ideas.ts); new test files (S3-R8, testArea) are not areas. No next attempt:
        // the idea itself is the problem. An unreadable churn record fails an idea closed.
        if (m.origin === 'idea') {
          if (churn === null) {
            return await end('failed', 'failed', 'The anti-churn record cannot be read, so the areas this idea changed cannot be checked; an idea is not deployed without that check. Nothing was deployed.', { state: 'failed', base });
          }
          const rules = loadRules();
          const ab = areaBlocked(churn, areasOf(d.files.filter((f) => !(f.status === 'A' && testArea(f.path, rules)))));
          if (ab !== null) {
            return await end('failed', 'failed', `The change touches ${ab}, blocked by anti-churn (changed and reverted or rolled back twice); an idea may not change it. Nothing was deployed.`, { state: 'failed', base });
          }
        }
        report = eng.report;
        await fx.importObjects(changeDir, base, sha);
      }
      const tags = { ...(patchId ? { patchId } : {}), areas, origin: m.origin, ...(revertOf ? { revertOf } : {}) };
      commit = sha;
      const files = d.files.map((f) => (f.oldPath ? `${f.status} ${f.oldPath} -> ${f.path}` : `${f.status} ${f.path}`));
      const shown = { attempt, commit: sha, base, filesChanged: files, diffStat: d.stat, ...(report !== undefined ? { report } : {}) };
      /** who reports the gates and the typecheck: the reviewer's desk, or the GM for a revert (it has no reviewer) */
      const checker = isRevert ? AGENTS.gm : AGENTS.reviewer;
      const hits = [...g.protectedHits.map((p) => `protected: ${p}`), ...g.flags.map((f) => `flag: ${f}`)];
      if (hits.length > 0 && injected) {
        return await end('failed', 'failed', `${demoName} run: the engineer's change needs the owner (${hits.length}: ${hits.slice(0, 5).join('; ')}). `
          + 'An injected commit is never held for approval, so nothing was kept or deployed.', { ...shown, state: 'failed', hits });
      }
      const n = `${files.length} file${files.length === 1 ? '' : 's'}`;
      await w.say(checker, hits.length > 0
        ? `Diff gates: no secret (${n}), but ${hits.length} hit${hits.length === 1 ? '' : 's'} (protected paths or flags): the change needs the owner's approval once the typecheck ${isRevert ? 'passes' : 'and the review pass'}. Typecheck next.`
        : `Diff gates passed (${n}, no protected path, no flag, no secret). Typecheck next.`,
      { state: 'checking', ...shown, ...(hits.length ? { hits } : {}) });

      // ---- typecheck (agent code runs only here: no network, no token) ----
      await checkpoint('the typecheck');
      const tc = await fx.typecheck({ changeDir, sha, name: `${m.id}-a${attempt}` });
      if (!tc.ok) {
        const errors = lastLines(red(tc.log));
        const text = `The typecheck (tsc --noEmit, server and web) failed on attempt ${attempt}.`;
        feedback = `${text} The last ${FEEDBACK_LINES} lines:\n${errors}`;
        lastRejected = { text: feedback, evolve: { state: 'rejected', commit: sha, base, checks: errors } };
        if (attempt < maxAttempts) { await w.say(AGENTS.reviewer, `${text} Back to the engineer.`, { state: 'working', attempt, checks: errors }); continue; }
        break;
      }
      await w.say(checker, `Typecheck passed (server and web). ${isRevert ? 'A revert has no reviewer: the Guard next.' : 'The reviewer reads the diff.'}`, { state: 'checking', attempt, checks: 'typecheck: server ok, web ok' });

      // ---- reviewer (the engineer's diff; an injected failure commit is not the engineer's work); a revert has none ----
      let verdict = 'A revert has no reviewer: it restores the code the reverted change replaced, on top of the live code.';
      if (!isRevert) {
        await checkpoint('the review');
        const rv = await fx.reviewer({ mission: m, diff: engDiff, attempt });
        if (rv.quota) return await requeue('the reviewer', rv.quota.until);
        if (!rv.ok) {
          const concerns = rv.concerns.length ? rv.concerns : ['(no reason given)'];
          const text = `The reviewer (${AGENTS.reviewer}) did not accept attempt ${attempt}:\n${concerns.map((x) => `- ${x}`).join('\n')}`;
          feedback = text;
          lastRejected = { text, evolve: { state: 'rejected', commit: sha, base } };
          if (attempt < maxAttempts) { await w.say(AGENTS.reviewer, `${text}\nBack to the engineer.`, { state: 'working', attempt }); continue; }
          break;
        }
        verdict = `The reviewer (${AGENTS.reviewer}) accepted the change.${rv.concerns.length ? ` Notes: ${rv.concerns.join('; ')}` : ''}`;
        await w.say(AGENTS.reviewer, verdict, { state: 'checking', attempt });
      }

      // ---- step 4 (S4-R14, C6): the proof check, before the R34 hold and the Guard; never for a revert or --inject-failure ----
      // S4-R25: a change the gates hit (protected paths or flags) is never built before the owner's approval: it is held below
      // unproven, and `approve` proves it (with the approval flags) before its deploy
      if (!isRevert && !opts.inject && hits.length === 0 && needsProof(d.files)) {
        await checkpoint('the proof check');
        const g0 = fx.now();
        let pr: ProofRun;
        try {
          // the Guard's error text can carry candidate output: its `reason` is redacted like every other history reason
          pr = await runProof(fx, { mission: m.id, attempt, base, sha, files: d.files, stop: () => stopReason(fx),
            hist: (e) => hist({ ...e, ...(e.reason ? { reason: red(e.reason).slice(0, 300) } : {}) }),
            say: (text) => w.say(AGENTS.reviewer, text, { state: 'checking', attempt }) });
        } finally { guardMs += fx.now() - g0; } // Guard time: excluded from the wall cap (S3-R5)
        if (pr.kind === 'stopped') throw new Stop(`Stopped during the proof check: ${pr.why} (while waiting for the busy Guard).`);
        if (opts.vacuous) return await end('failed', 'failed', vacuousText(pr, vacuousPath(m.id)), { ...shown, state: 'failed' });
        if (pr.kind === 'busy') return await end('failed', 'failed', `${pr.text} Nothing was deployed.`, { ...shown, state: 'failed' });
        if (pr.kind === 'refused' || pr.kind === 'error') {
          const text = pr.kind === 'refused' ? `The proof check did not accept attempt ${attempt}:\n${red(pr.feedback)}`
            : `The proof check could not run on attempt ${attempt}: ${red(pr.text)}`;
          feedback = text;
          lastRejected = { text, evolve: { state: pr.kind === 'refused' ? 'rejected' : 'failed', commit: sha, base } };
          if (attempt < maxAttempts) { await w.say(AGENTS.reviewer, `${text}\nBack to the engineer.`, { state: 'working', attempt }); continue; }
          break;
        }
        if (pr.kind === 'ok') await w.say(AGENTS.reviewer, pr.text, { state: 'checking', attempt });
      }

      // ---- step 5 (S5-R1): the attack, after the proof and before the R34 hold or the Guard; never blocks a good change (S5-R4) ----
      await attackerNow();
      const skip = attackSkip({ enabled: atk.enabled, revert: isRevert, demo: opts.inject || opts.vacuous === true || opts.outcomeDemo !== undefined, held: hits.length > 0, files: d.files });
      if (skip !== null) {
        // C6: recorded (history and mission) only when the live image's config reports the switch: an older image or no settings row
        // (step 5 not live) leaves no trace at all
        if (atk.supported) {
          await hist({ event: 'attack', attempt, commit: sha, base, outcome: 'skipped', reason: skip });
          await w.say(checker, `No attack on this change: ${skip}.`, { state: 'checking', attempt, attack: { outcome: 'skipped', files: 0, found: 0, invalid: 0, attempt } });
        }
        // M1 (P7): a skipped attack on a demo run (e.g. the planted removal left a test-only change) is "not reached", never missed
        if (opts.defect) return await end('failed', 'failed', `The attack was skipped (${skip}). An injected run is never held or deployed; nothing was deployed.`, { ...shown, state: 'failed' });
      } else {
        await checkpoint('the attack');
        attackReached = true;
        const a0 = fx.now();
        let ar: AttackRun;
        try {
          ar = await runAttack(fx, { mission: m, attempt, base, sha, diff: d.text, files: d.files, secrets, stop: () => stopReason(fx),
            hist: (e) => hist({ ...e, ...(e.reason ? { reason: red(e.reason).slice(0, 300) } : {}) }),
            say: (text) => w.say(AGENTS.reviewer, text, { state: 'checking', attempt }) });
        } finally { guardMs += fx.now() - a0; } // attack time: off the wall cap, like the Guard's and the proof's (S5-R3)
        if (ar.stopped !== undefined) throw new Stop(`Stopped during the attack: ${ar.stopped}.`);
        if (ar.quota) {
          fx.log(`${m.id}: Claude 1's usage limit was reached during the attack; the quota pause is written when this change ends (D5)`);
          quotaAfter = { until: ar.quota.until, reason: `Claude 1's usage limit was reached (the attacker or its referee, ${m.id} attempt ${attempt})` };
        }
        const recOf = (o?: AttackRecord['outcome']) => (atk.supported ? { attack: attackRecord(ar, attempt, o) } : {});
        const summary = attackSummary(ar, attempt);
        if (opts.defect) {
          // S5-R10: the demo ends here, failed, whatever the attack found; never held, never deployed
          const found = ar.outcome === 'defect';
          await w.say(AGENTS.reviewer, summary, { state: 'checking', attempt, ...recOf(found ? 'defect' : 'missed') });
          const text = found
            ? `inject-defect run: found: the attacker found the planted defect (the removed line ${planted?.file}:${planted?.line}) and the referee called it a defect.\n${summary}`
            : `inject-defect run: missed: the planted defect (the removed line ${planted?.file}:${planted?.line}) was not found; the attack ended ${ar.outcome}.\n${summary}`;
          return await end('failed', 'failed', `${text}\nAn injected run is never held or deployed; nothing was deployed.`, { ...shown, state: 'failed' });
        }
        if (await applyBrake(fx, red)) braked = true;
        if (ar.outcome === 'defect') {
          feedback = ar.feedback;
          lastRejected = { text: summary, evolve: { state: 'rejected', commit: sha, base } };
          if (attempt < maxAttempts) { await w.say(AGENTS.reviewer, `${summary}\nBack to the engineer.`, { state: 'working', attempt, ...recOf() }); continue; }
          await w.say(AGENTS.reviewer, summary, { state: 'checking', attempt, ...recOf() });
          break;
        }
        await w.say(AGENTS.reviewer, summary, { state: 'checking', attempt, ...recOf() });
      }

      // ---- R34: a protected or flagged change is held only after the typecheck and the review passed ----
      if (hits.length > 0) {
        const ref = refName(m.id, attempt);
        await fx.setRef(ref, sha);
        heldRef = ref;
        await hist({ event: 'held', attempt, ref, commit: sha, base, ...tags });
        const text = [
          `This change needs the owner's approval: it touches protected paths or raised flags (${hits.length}):`,
          ...hits.slice(0, 40).map((h) => `- ${h}`),
          `The typecheck passed (server and web). ${verdict}`,
          `Nothing was deployed. The commit ${short(sha)} is kept at ${ref} on evolve/main ${short(base)}.`,
          `To deploy it (Claude Code or the owner only): axion-evolve approve ${m.id}`,
        ].join('\n');
        return await end('needs_owner', 'needs_owner', text, { ...shown, hits, checks: 'typecheck: server ok, web ok' });
      }

      // ---- the Guard ----
      await checkpoint('the deploy');
      const ref = refName(m.id, attempt);
      await fx.setRef(ref, sha);
      pushed.push(ref);
      const since = new Date(fx.now()).toISOString();
      await hist({ event: 'deploy', attempt, ref, commit: sha, base, since, ...tags });
      await w.say(AGENTS.release, `Handed ${ref} (${short(sha)}) to the Guard: axion-guard deploy ${ref}.`, { state: 'deploying', attempt });
      const g0 = fx.now();
      let a: DeployAnswer;
      try { a = await deployMirrored({ fx, w, id: m.id, attempt }, { ref, sha }); } finally { guardMs += fx.now() - g0; }
      answered = true;
      const deployed: Deployed = { ref, sha, base, since };
      const kind = guardKind(a);
      const gi = guardInfo(a);
      // decisions and the fields they use come from the Guard's history record only
      const r = a.recorded ?? null;
      // step 3: a rejection at a step of the change's own (build, checks, boot, start, smoke) or a rollback is churn
      await recordChurn(fx, { outcome: kind, failedStep: r?.failedStep, mission: m.id, commit: sha, patchId, areas, injected: opts.inject || opts.outcomeDemo !== undefined });
      // step 3 (C4): a revert that went live counts as `reverted` for that change's areas (before any finish: the truth first)
      if (kind === 'live' && !opts.inject) await recordReverted(fx, revertOf);
      if (w.gone) {
        // the mission refused a write while the Guard ran: record what the Guard really did, write nothing more
        const real: ChangeOutcome['outcome'] = kind === 'live' && opts.inject ? 'inject_live' : kind === 'busy' || kind === 'unclear' ? 'failed' : kind;
        const o = await done({ mission: m.id, outcome: real, attempt, commit: sha, reason: `the Guard answered ${guardText(a)}; the mission refused writes (${w.gone.error})` });
        if (real === 'inject_live') await raiseAlarm(fx, sha, m.id);
        if (kind === 'unclear') await pauseUnclear(fx, m.id, a, red);
        return { ...o, settle: true };
      }
      if (kind === 'live') {
        if (opts.inject) {
          const o = await end('failed', 'inject_live', injectAlarmText(sha, m.id), { ...shown, state: 'failed', guard: gi }, deployed);
          await raiseAlarm(fx, sha, m.id);
          return o;
        }
        const undone = revertOf ? ` The change ${short(revertOf.commit)} of ${revertOf.mission} is undone (reverted).` : '';
        // S6-R11: an outcome demo going live is its expected path (no alarm); the outcome check measures it next and always reverts it
        const demoText = opts.outcomeDemo ? ` This is the ${opts.outcomeDemo} outcome demo (once --inject-${opts.outcomeDemo}): the outcome check measures it at the next tick and then reverts it, whatever it finds.` : '';
        return await end('completed', 'live', `Live: ${short(sha)} passed the Guard (build, checks, boot, smoke, switch, watch) and evolve/main is at it.${undone}${demoText}`, { ...shown, guard: gi }, deployed);
      }
      if (kind === 'needs_owner') {
        const gh = r?.hits ?? [];
        if (opts.inject) {
          return await end('failed', 'failed', `inject-failure run: the Guard asks for the owner's approval (protected paths: ${gh.join(', ') || '?'}). `
            + 'An injected commit is never held for approval, so nothing was kept or deployed.', { ...shown, state: 'failed', guard: gi }, deployed);
        }
        pushed.pop();
        heldRef = ref;
        await hist({ event: 'held', attempt, ref, commit: sha, base, ...tags });
        return await end('needs_owner', 'needs_owner', [`The Guard asks for the owner's approval (protected paths: ${gh.join(', ') || '?'}). Nothing was deployed.`,
          `The commit ${short(sha)} is kept at ${ref}. To deploy it (Claude Code or the owner only): axion-evolve approve ${m.id}`].join('\n'),
        { ...shown, hits: gh.map((h) => `protected: ${h}`), guard: gi }, deployed);
      }
      if (kind === 'rolled_back') {
        return await end('failed', 'rolled_back', `Rolled back: the Guard switched to ${short(sha)}, then ${r?.failedStep ?? 'a step'} failed and the previous version is live again (${r?.reason ?? ''}).`, { ...shown, state: 'rolled_back', guard: gi }, deployed);
      }
      // a revert has no next attempt: any rejection ends it failed below (C4)
      if (kind === 'rejected' && !isRevert && (r?.failedStep === 'build' || r?.failedStep === 'checks')) {
        const text = `The Guard rejected attempt ${attempt} at ${r.failedStep}.`;
        feedback = `${text} Its reason (the Guard keeps only the tail of the failing log):\n${lastLines(red(r.reason ?? ''))}`;
        lastRejected = { text: feedback, evolve: { ...shown, state: 'rejected', guard: gi } };
        await fx.deleteRef(ref);
        pushed.pop();
        await hist({ event: 'retry', attempt, commit: sha, outcome: 'rejected', reason: `${r.failedStep}`.slice(0, 40) });
        answered = false; // the change goes on
        if (attempt < maxAttempts) { await w.say(AGENTS.release, `${text} Back to the engineer with the reason.`, { state: 'working', attempt, guard: gi }); continue; }
        break;
      }
      const why = kind === 'busy' ? gi.reason ?? 'busy' : guardText(a);
      const o = await end('failed', kind === 'rejected' ? 'rejected' : 'failed', `The Guard did not deploy the change: ${why}${isRevert ? '\nA revert gets one attempt: it is not retried and no engineer fixes it.' : ''}`, { ...shown, state: kind === 'rejected' ? 'rejected' : 'failed', guard: gi }, deployed);
      if (kind === 'unclear') await pauseUnclear(fx, m.id, a, red);
      return o;
    }
    attempt = Math.min(attempt, maxAttempts);
    const last = lastRejected ?? { text: 'no attempt passed', evolve: {} };
    const kind = last.evolve.state === 'failed' ? 'failed' : 'rejected';
    if (isRevert) {
      return await end('failed', kind, `The revert did not pass: ${last.text}\nA revert gets one attempt: it is not retried and no engineer fixes it. Nothing was deployed.`, { ...last.evolve, state: kind });
    }
    if (opts.defect) return await end('failed', kind, `${last.text}\nAn injected run gets one attempt; nothing was deployed.`, { ...last.evolve, state: kind });
    return await end('failed', kind, `Failed after ${CAPS.attempts} attempts. The last one: ${last.text}`, { ...last.evolve, state: kind });
  } catch (e) {
    if (e instanceof Gone) {
      const o = await done({ mission: m.id, outcome: 'gone', attempt, ...(commit ? { commit } : {}), reason: `the mission left running (${e.refusal.error}${typeof e.refusal.status === 'string' ? `: ${e.refusal.status}` : ''}); the change stopped` });
      return { ...o, settle: true };
    }
    if (e instanceof Stop) {
      e.message = notReached(e.message);
      const ok = await w.finish('failed', e.message, { attempt, state: 'failed' }).catch((x) => { fx.log(`${m.id}: finish failed: ${red(msg(x))}`); return false; });
      const o = await done({ mission: m.id, outcome: 'stopped', attempt, reason: e.message });
      return ok ? o : { ...o, settle: true };
    }
    const text = notReached(`The runner hit an error and stopped this change: ${red(msg(e)).slice(0, 500)}`);
    fx.log(`${m.id}: ${text}`);
    if (answered) {
      // never a second, different finish after the Guard answered: the next start reconciles from the Guard's history
      fx.log(`${m.id}: the Guard had already answered; the reconcile right after settles the mission from the Guard's history`);
      return { mission: m.id, outcome: 'error', attempt, ...(commit ? { commit } : {}), reason: text.slice(0, 300), settle: true };
    }
    await w.finish('failed', text, { attempt, state: 'failed' }).catch((x) => fx.log(`${m.id}: finish failed: ${red(msg(x))}`));
    const o = await done({ mission: m.id, outcome: 'error', attempt, reason: text }).catch(() => ({ mission: m.id, outcome: 'error' as const, attempt, reason: text.slice(0, 300) }));
    return { ...o, settle: true };
  } finally {
    for (const ref of pushed) if (ref !== heldRef) await fx.deleteRef(ref).catch((x) => fx.log(`deleteRef ${ref}: ${msg(x)}`));
    await fx.removeChange(m.id).catch((x) => fx.log(`removeChange ${m.id}: ${msg(x)}`));
    // D5: the attack's quota pause, now that nothing of this change needs a checkpoint any more (never shortens a later one)
    if (quotaAfter) {
      const q = quotaAfter;
      await (async () => {
        const cur = await fx.quotaPause().catch(() => null);
        if (!cur || cur.until < q.until) await fx.writeQuotaPause(q.until, q.reason);
      })().catch((x) => fx.log(`${m.id}: the quota pause could not be written: ${msg(x)}`));
    }
  }
}

/** the mission line of an attack (short: the full feedback goes to the engineer only) */
function attackSummary(ar: AttackRun, attempt: number): string {
  const n = ar.files.length;
  const files = `${n} attack file${n === 1 ? '' : 's'}`;
  if (ar.outcome === 'defect') {
    const f = ar.files.filter((x) => x.verdict === 'defect');
    return `The attacker found a defect in attempt ${attempt} (${files}): ${f.map((x) => `${x.path} (referee: ${(x.reason ?? '').slice(0, 300)})`).join('; ')}`;
  }
  if (ar.outcome === 'survived') return `The change survived the attack (${files}; none showed a defect). The attack files are thrown away.`;
  if (ar.outcome === 'invalid') return `The attack was invalid (${files}): ${ar.reason}. The change goes on.`;
  return `The attack could not give a result: ${ar.reason}. The change goes on (an attack error never blocks a change).`;
}

/**
 * S5-R5: after each attacked attempt (never an injected one), the brake. When it fires: `settings-set {attackerEnabled: false}`, then
 * its history line with why (the window's new start, D4). A failure is logged, never the change's fault; the next attack tries again.
 * true = the switch was turned off (the change's later attempts are not attacked, Minor 1).
 */
async function applyBrake(fx: RunnerEffects, red: (s: string) => string): Promise<boolean> {
  let off = false;
  try {
    const b = brake(await fx.readHistory());
    if (!b.off) return false;
    await fx.missions.settingsSet({ attackerEnabled: false });
    off = true;
    const why = `the invalid-rate brake turned the Attacker off: ${b.why}. Switch it on again in Settings › Evolution or with: axion-evolve attacker --on`;
    await fx.appendHistory({ event: 'attack', outcome: BRAKE_OUTCOME, reason: why.slice(0, 300) });
    fx.log(why);
    return true;
  } catch (e) {
    fx.log(off ? `the attack brake turned the Attacker off, but its history line was not written: ${red(msg(e)).slice(0, 200)}`
      : `the attack brake could not turn the Attacker off (tried again after the next attack): ${red(msg(e)).slice(0, 200)}`);
    // Minor 1: the switch is off once settings-set took it (even if the history line failed): the change's later attempts are not attacked
    return off;
  }
}

/** approve reads the held change's diff from repo.git (no change directory: no scratch objects; the diff writes nothing there) */
const APPROVE_DIFF_DIR = '/nonexistent/axion-evolve-approve';

/**
 * S4-R25 (b): `axion-evolve approve` proves a held change with test files after the owner's approval and before the deploy, with
 * the approval flags (a revert has no proof). null = proven or nothing to prove: the deploy goes on. Otherwise the answer to return:
 * refused → the change ends failed with the feedback (no engineer attempt after an approval); error, busy past 30 min → nothing
 * deployed, the change stays held and the mission waits for the approval again (the same command works again); a stop → failed;
 * a refused mission write → gone.
 */
async function approveProof(fx: RunnerEffects, w: ReturnType<typeof writer>, o: { id: string; attempt: number; live: string;
  held: { ref: string; commit: string; base: string; origin?: string; revertOf?: HistoryEntry['revertOf'] }; tags: Partial<HistoryEntry> }):
  Promise<{ code: number; message: string; settle: boolean } | null> {
  const { id, attempt, held } = o;
  if (held.revertOf || held.origin === 'revert') return null;
  const endLine = (outcome: string, reason: string) => fx.appendHistory({ event: 'end', mission: id, attempt, ref: held.ref, commit: held.commit, outcome, reason: w.red(reason).slice(0, 300), by: 'approve' });
  let pr: ProofRun;
  try {
    const d = await fx.diff(APPROVE_DIFF_DIR, held.base, held.commit);
    if (!needsProof(d.files)) return null;
    pr = await runProof(fx, { mission: id, attempt, base: held.base, sha: held.commit, files: d.files, approveBase: o.live, stop: () => stopReason(fx),
      hist: (e) => fx.appendHistory({ mission: id, ...e, by: 'approve', ...(e.reason ? { reason: w.red(e.reason).slice(0, 300) } : {}) }),
      say: (text) => w.say(AGENTS.reviewer, text, { state: 'deploying', attempt }) });
  } catch (e) {
    if (!w.gone) throw e;
    await endLine('gone', `mission write refused: ${w.gone.error}`);
    return { code: 1, message: `the mission refused a write during the proof check (${w.gone.error}); nothing deployed`, settle: true };
  }
  if (pr.kind === 'ok' || pr.kind === 'skipped') {
    if (pr.kind === 'ok') await w.say(AGENTS.reviewer, pr.text, { state: 'deploying', attempt }).catch(() => { /* w.gone: the deploy's say sees it */ });
    return null;
  }
  const fin = async (outcome: FinishBody['outcome'], text: string, evolve: FinishEvolve) => !(await w.finish(outcome, text, evolve).catch((e) => {
    fx.log(`${id}: finish ${outcome} failed (${w.red(msg(e)).slice(0, 200)})`); return false;
  }));
  if (pr.kind === 'refused') {
    const text = `The proof check did not accept the approved change ${short(held.commit)}:\n${pr.feedback}\nNothing was deployed. A change is not sent back to the engineer after the owner's approval: Retry the mission for a fresh change.`;
    await endLine('rejected', text);
    const settle = await fin('failed', text, { attempt, commit: held.commit, base: held.base, state: 'rejected' });
    await fx.deleteRef(held.ref).catch(() => {});
    return { code: 1, message: w.red(text.split('\n')[0]), settle };
  }
  if (pr.kind === 'stopped') {
    const text = `Stopped during the proof check of the approved change: ${pr.why}. Nothing was deployed.`;
    const settle = await fin('failed', text, { attempt, state: 'failed' });
    await endLine('stopped', text);
    return { code: 1, message: w.red(text), settle };
  }
  // error or busy: not the change's fault; it stays held for another approve
  const text = `The proof check of the approved change could not run (${pr.text}); nothing was deployed. The change ${short(held.commit)} stays held at ${held.ref}. To try again: axion-evolve approve ${id}`;
  await endLine(pr.kind, text);
  await fx.appendHistory({ event: 'held', mission: id, attempt, ref: held.ref, commit: held.commit, base: held.base, ...o.tags });
  const settle = await fin('needs_owner', text, { attempt, commit: held.commit, base: held.base });
  return { code: pr.kind === 'busy' ? 4 : 1, message: w.red(text), settle };
}

/**
 * Deploys left open: a `deploy` line with no later `end`/`retry` for its mission (a killed runner, or a runner error after
 * the Guard answered), or an `unsettled` line (the Guard answered, the end line was written, the mission's finish threw).
 */
function openDeploys(h: HistoryEntry[]): HistoryEntry[] {
  const open = new Map<string, HistoryEntry>();
  for (const e of h) {
    if (!e.mission) continue;
    if (e.event === 'deploy' || e.event === 'unsettled') open.set(e.mission, e);
    else if (e.event === 'end' || e.event === 'retry') open.delete(e.mission);
  }
  return [...open.values()];
}

type Settled = { pending: boolean; settled: number; stopped: boolean };

/**
 * Settles every open deploy with the Guard's recorded outcome (the end line first, then the mission's finish; a finish
 * that throws again leaves a new `unsettled` line). Reads runner-history only when nothing is open (M1: no container, no
 * secret read). `wait`: while a Guard still runs, wait for it (startup; StillDeploying past the cap); otherwise return
 * pending at once (a tick). Then, with `recover`, `recover` fails whatever is still in flight, but only when no deploy is
 * left open (the mission must not be failed while the Guard's answer is still to be written).
 */
async function settle(fx: RunnerEffects, o: { wait: boolean; recover: boolean; /** step 3: the rollbacks-to-pause in force, read only when needed */ limit: () => Promise<number | null> }): Promise<Settled> {
  const res: Settled = { pending: false, settled: 0, stopped: false };
  const open = openDeploys(await fx.readHistory());
  let secrets: string[] = [];
  if (open.length > 0) {
    secrets = await fx.secrets().catch(() => [] as string[]);
    if (secrets.length === 0) throw new Error('the secrets (secrets/*.env) cannot be read; the runner refuses to write anything unredacted');
  }
  for (const d of open) {
    if (!d.mission || !d.commit) continue;
    const t0 = fx.now();
    while (await fx.guardBusy()) {
      if (fx.stopping()) return { ...res, stopped: true };
      if (!o.wait) return { ...res, pending: true };
      if (fx.now() - t0 > TIMING.reconcileMaxMs) {
        throw new StillDeploying(`the Guard is still deploying after ${Math.round(TIMING.reconcileMaxMs / 3_600_000)} h (commit ${d.commit} of ${d.mission}); `
          + 'nothing was reconciled or recovered now. See axion-guard status; start the runner again later.');
      }
      fx.log(`waiting for the Guard (deploy of ${d.commit} for ${d.mission} by an earlier runner)`);
      await fx.sleep(TIMING.pollMs);
    }
    if (fx.stopping()) return { ...res, stopped: true };
    const out = await fx.guardOutcome(d.commit, d.since ?? d.at);
    const w = writer(fx, d.mission, secrets);
    const note = ' (settled from the Guard\'s history)';
    const evolve = { attempt: d.attempt ?? 1, commit: d.commit, ...(d.base ? { base: d.base } : {}) };
    const gi = out ? { outcome: out.outcome, ...(out.failedStep ? { failedStep: out.failedStep } : {}), reason: out.reason ?? '' } : undefined;
    let outcome = 'interrupted';
    let fin: [FinishBody['outcome'], string, FinishEvolve] | null = null;
    // S6-P2: an outcome demo going live is its expected path (live, never the alarm); every other injected live run is the alarm
    const demoLine = d.injected === true && d.injectKind === 'outcome';
    const marks = d.injected ? { injected: true, ...(demoLine ? { injectKind: 'outcome' as const, ...(d.demo ? { demo: d.demo } : {}) } : {}) } : {};
    if (out?.outcome === 'live' && d.injected && !demoLine) { outcome = 'inject_live'; fin = ['failed', `${injectAlarmText(d.commit, d.mission)}${note}`, { ...evolve, state: 'failed', guard: gi }]; }
    else if (out?.outcome === 'live') { outcome = 'live'; fin = ['completed', `Live: ${short(d.commit)}${note}.`, { ...evolve, guard: gi }]; }
    else if (out?.outcome === 'rolled_back') { outcome = 'rolled_back'; fin = ['failed', `Rolled back at ${out.failedStep ?? '?'}: ${out.reason ?? ''}${note}`, { ...evolve, state: 'rolled_back', guard: gi }]; }
    else if (out?.outcome === 'rejected') { outcome = 'rejected'; fin = ['failed', `The Guard rejected it at ${out.failedStep ?? '?'}: ${out.reason ?? ''}${note}`, { ...evolve, state: 'rejected', guard: gi }]; }
    else if (out?.outcome === 'needs_owner' && d.ref && !d.injected) {
      outcome = 'needs_owner';
      fin = ['needs_owner', `The Guard asks for the owner's approval${note}. To deploy it: axion-evolve approve ${d.mission}`, { ...evolve, hits: (out.hits ?? []).map((x) => `protected: ${x}`) }];
    } else if (out?.outcome === 'needs_owner') { outcome = 'failed'; fin = ['failed', `inject-failure run: the Guard asked for the owner's approval; an injected commit is never held${note}.`, { ...evolve, state: 'failed', guard: gi }]; }
    const unsettled = d.event === 'unsettled';
    if (unsettled) {
      // N3: already ended once (its outcome, held line, streak, alarm and ref were handled then): only the mission's finish
      // is missing. A finish that fails again writes nothing (the line stays open, the history does not grow).
      if (fin) {
        try {
          await w.finish(fin[0], fin[1], fin[2]);
        } catch (e) {
          fx.log(`${d.mission}: finish during reconcile failed again (${w.red(msg(e)).slice(0, 200)}); it stays unsettled and the next tick tries again`);
          continue;
        }
      }
      await fx.appendHistory({ event: 'end', mission: d.mission, attempt: d.attempt, commit: d.commit, outcome: 'settled',
        ...marks, reason: `reconcile: ${out ? out.outcome : 'no Guard outcome recorded (recover fails it)'}` });
      if (outcome !== 'needs_owner' && d.ref) await fx.deleteRef(d.ref).catch(() => {});
      res.settled++;
      continue;
    }
    // a deploy line: the truth first (the end line closes it), then the mission's finish
    await fx.appendHistory({ event: 'end', mission: d.mission, attempt: d.attempt, commit: d.commit, outcome,
      ...marks, reason: `reconcile: ${out ? out.outcome : 'no Guard outcome recorded (recover fails it)'}` });
    let closed = true;
    if (fin) {
      try {
        await w.finish(fin[0], fin[1], fin[2]);
      } catch (e) {
        fx.log(`${d.mission}: finish during reconcile failed (${w.red(msg(e)).slice(0, 200)}); the next tick tries again`);
        await fx.appendHistory({ event: 'unsettled', mission: d.mission, attempt: d.attempt, ref: d.ref, commit: d.commit, base: d.base, since: d.since ?? d.at, ...marks });
        closed = false;
      }
    }
    const tags = { ...(d.patchId ? { patchId: d.patchId } : {}), ...(d.areas ? { areas: d.areas } : {}), ...(d.origin ? { origin: d.origin } : {}),
      ...(d.revertOf ? { revertOf: d.revertOf } : {}) };
    if (outcome === 'needs_owner') await fx.appendHistory({ event: 'held', mission: d.mission, attempt: d.attempt, ref: d.ref, commit: d.commit, base: d.base, ...tags });
    else if (d.ref) await fx.deleteRef(d.ref).catch(() => {});
    // step 3: churn from the deploy line's patch id and areas (a deploy line only: an unsettled one was recorded when it ended)
    if (out && (outcome === 'rolled_back' || outcome === 'rejected')) {
      await recordChurn(fx, { outcome, failedStep: out.failedStep, mission: d.mission, commit: d.commit, patchId: d.patchId, areas: d.areas, injected: d.injected });
    }
    // step 3 (C4): a revert settled as live counts as `reverted` (from its deploy line's revertOf)
    if (outcome === 'live' && !d.injected) await recordReverted(fx, d.revertOf);
    if (outcome === 'rolled_back') await pauseOnStreak(fx, d.mission, await o.limit());
    if (outcome === 'inject_live') await raiseAlarm(fx, d.commit, d.mission);
    // N3: counted only when really closed (a finish that threw leaves it open as unsettled)
    if (closed) res.settled++;
  }
  if (fx.stopping()) return { ...res, stopped: true };
  if (o.recover) {
    if (openDeploys(await fx.readHistory()).length > 0) {
      fx.log('recover skipped: a deploy is still open (its finish failed again); the next tick settles it first');
      return res;
    }
    const rec = await fx.missions.recover();
    if (rec.length) {
      fx.log(`recovered (failed as interrupted): ${rec.join(', ')}`);
      await fx.appendHistory({ event: 'note', reason: `recover: ${rec.join(', ')}`.slice(0, 300) });
    }
    // N4: a recover that was owed (an earlier one threw) is done now
    if (recoverPending(await fx.readHistory())) await fx.appendHistory({ event: 'note', outcome: RECOVERED, reason: 'the owed recover ran' });
  }
  return res;
}

/** N4: a recover is owed (the one after a change threw) until a later `recovered` note */
const RECOVER_PENDING = 'recover_pending';
const RECOVERED = 'recovered';
function recoverPending(h: HistoryEntry[]): boolean {
  const last = [...h].reverse().find((e) => e.event === 'note' && (e.outcome === RECOVER_PENDING || e.outcome === RECOVERED));
  return last?.outcome === RECOVER_PENDING;
}

/**
 * I3: settle now (reconcile, then recover when nothing is left open), while the caller still holds runner.lock. A settle that
 * throws leaves a `recover_pending` note (once), so the next tick recovers even when nothing is open then (N4).
 */
async function settleNow(fx: RunnerEffects, id: string, limit: () => Promise<number | null>): Promise<void> {
  if (fx.stopping()) return;
  try {
    await settle(fx, { wait: false, recover: true, limit });
  } catch (e) {
    fx.log(`settling after ${id} failed: ${msg(e).slice(0, 300)}; recover is owed and the next tick runs it`);
    const h = await fx.readHistory().catch(() => [] as HistoryEntry[]);
    if (!recoverPending(h)) await fx.appendHistory({ event: 'note', mission: id, outcome: RECOVER_PENDING, reason: 'the settle after this change failed; recover owed' }).catch(() => {});
  }
}

/** the newest end line of a mission's change (a reconcile's `settled` line is not an outcome) */
function lastEnd(h: HistoryEntry[], id: string): HistoryEntry | undefined {
  return [...h].reverse().find((e) => e.mission === id && e.event === 'end' && e.outcome !== 'settled');
}

/** the last successful sync's payload hash and the last limits read, per runner (F10; never a module global) */
const syncState = new WeakMap<RunnerEffects, { hash?: string; limits?: Limits;
  /** step 5 (C6): the last `config` reported the Attacker switch: only then does the status carry `attacks` */
  attacks?: boolean;
  /** step 6 (C6): the last `config` reported the outcome switch: only then does the status carry `outcomes` and `chat` */
  outcomes?: boolean }>();

/**
 * F10: the scorecard rows (the Guard's history) and the runner status, sent with the mission CLI's `sync` only when the payload
 * (without `runner.at`) changed since the last successful sync. `reason`: the tick's pause or halt (a halt is never read again
 * here: no extra container per tick); PAUSED and the quota pause are read now, so a change that tripped either reports it at
 * once. A sync failure is logged and retried at the next tick; it never changes the tick's result. No secrets: no sync.
 */
async function syncIfChanged(fx: RunnerEffects, limits: Limits | null, reason: string | null, attacks?: boolean, outcomes?: boolean): Promise<void> {
  const st = syncState.get(fx) ?? {};
  syncState.set(fx, st);
  if (limits) st.limits = limits;
  if (attacks !== undefined) st.attacks = attacks;
  if (outcomes !== undefined) st.outcomes = outcomes;
  let secrets: string[] = [];
  try {
    secrets = await fx.secrets().catch(() => [] as string[]);
    if (secrets.length === 0) { fx.log('scorecard sync skipped: the secrets cannot be read, so nothing could be redacted'); return; }
    const now = fx.now();
    const history = await fx.readHistory();
    const q = await fx.quotaPause();
    const quotaUntil = q !== null && q.until > now ? q.until : null;
    const hostPause = await fx.paused();
    const paused = reason ?? (hostPause !== null ? `the runner is paused (PAUSED: ${hostPause.trim()})` : null)
      ?? (quotaUntil !== null ? `Claude 1's usage limit was reached: paused until ${isoOf(quotaUntil)}` : null);
    // step 6 (C6): the outcome records only for an image whose config reports the switch; unreadable → the status leaves them out
    const records = st.outcomes === true ? await fx.readOutcomes().catch((e: unknown) => { fx.log(`outcomes.jsonl cannot be read for the status: ${msg(e).slice(0, 200)}`); return null; }) : null;
    const payload = {
      changes: scorecardRows(await fx.guardLines(), history, secrets, { strategyVersion: strategySupported(fx) }),
      runner: runnerStatus({ now, paused, quotaUntil, history, limits: st.limits ?? HOST_LIMITS, churn: await fx.readChurn(), secrets, attacks: st.attacks === true,
        ...(records !== null ? { outcomes: records } : {}) }),
    };
    const hash = payloadHash(payload);
    if (hash === st.hash) return;
    await fx.writeScorecard(payload);
    await fx.missions.sync(payload);
    st.hash = hash;
  } catch (e) {
    fx.log(`scorecard sync failed (retried at the next tick): ${storable(redactSecrets(msg(e), secrets)).slice(0, 300)}`);
  }
}

/** a promise memo: one `config` call per tick at most, whoever asks first (settle's streak limit or the claim) */
function memo<T>(f: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => (p ??= f());
}

/**
 * The combined order after Tasks 5–7: settle (M1 reconcile) → PAUSED → the quota pause → an open deploy / M2 unfinished Guard
 * deploy → `config` (unreadable → paused, C2) → effectiveLimits (and the streak) → the day cap → the Settings › Evolution pause
 * (halted, nothing filed or claimed: F17) → one revert request filed (revert.ts, Task 7) → `next` (reverts first; the run halt,
 * M7) → the change; or, when `next` is idle → one GM idea (ideas.ts, Task 6) → `next` once more → the change or idle; then I3
 * settle. Step 4 (Task 6, S4-R15): the day cap, and an idle tick (ideas off, or an idea round that filed nothing; step 9, S9-R9: or no idea round due), may run the
 * day's self-improvement cycle (selfimprove.ts) before the tick returns `cap` or `idle`. Step 6 (Task 4b): right after the Settings pause
 * check, the outcome check of the newest live change (outcome-tick.ts; never on an inject run; the pauses are read again after a
 * measurement), so the revert it files is claimed by `next` in the same tick; the day cap and an idle tick run the daily chat check before
 * the self-improvement cycle; an outcome demo is refused (before the claim) while the outcome check is off. Every result ends with the scorecard sync (syncIfChanged, Task 5). The caller holds the runner lock. `cadence`: the
 * 30-min idea cadence applies (`run`; `once` ignores it, G5).
 */
async function tickLocked(fx: RunnerEffects, inject: boolean, cadence: boolean, vacuous = false, defect = false, outcomeDemo?: OutcomeDemo): Promise<TickResult> {
  const t: { limits: Limits | null; attacks?: boolean; outcomes?: boolean } = { limits: null };
  // P11: an inject-vacuous run is an inject run for the tick (no idea round, no revert filed); step 5 (C12): so is --inject-defect;
  // step 6: so are the outcome demos (no outcome check, no chat check, no revert filed: the claimed mission is the demo's)
  const r = await tickBody(fx, inject || vacuous || defect || outcomeDemo !== undefined, cadence, t, vacuous, defect, outcomeDemo);
  if (!fx.stopping()) await syncIfChanged(fx, t.limits, r.kind === 'paused' || r.kind === 'halted' ? r.reason : null, t.attacks, t.outcomes);
  return r;
}

async function tickBody(fx: RunnerEffects, inject: boolean, cadence: boolean, t: { limits: Limits | null; attacks?: boolean; outcomes?: boolean }, vacuous = false, defect = false,
  outcomeDemo?: OutcomeDemo): Promise<TickResult> {
  const config = memo(() => fx.missions.config());
  // a rollback settled before the settings were read uses their limit; unreadable → the host ceiling (as at startup)
  const limit = async () => {
    try { return effectiveLimits((await config()).settings).rollbacksToPause; } catch { return HOST_LIMITS.rollbacksToPause; }
  };
  // M1: deploys left open (an earlier runner error, a finish that threw) are settled at the start of every tick, also
  // while PAUSED (the paths that leave one often write PAUSED too: unclear outcome, rollback streak, inject alarm)
  const s0 = await settle(fx, { wait: false, recover: false, limit });
  if (s0.stopped || fx.stopping()) return { kind: 'idle' };
  if (s0.settled > 0 || recoverPending(await fx.readHistory())) await settle(fx, { wait: false, recover: true, limit });
  const p = await fx.paused();
  if (p !== null) return { kind: 'paused', reason: p.trim() };
  const q = await quotaReason(fx);
  if (q !== null) return { kind: 'paused', reason: q };
  // step 11 (S11-R2): an `axion-evolve approve` waits for the runner lock: yield at once (runForever ticks again without sleeping after a
  // change, so only this check, before any claim, idea or cycle, guarantees the approve the lock). The marker authorizes nothing.
  const aw = await fx.approveWaiting();
  if (aw !== null) return { kind: 'halted', reason: `an approve of ${aw.mission} is waiting` };
  if (s0.pending) return { kind: 'halted', reason: 'a Guard deploy of an earlier change still runs; it is settled once the Guard ends' };
  // M2: an unfinished Guard deploy (state.json `deploying`, e.g. a killed Guard): never claim on top of it
  const dep = await fx.guardDeploying();
  if (dep !== null) return { kind: 'halted', reason: `the Guard has an unfinished deploy (${dep}); see axion-guard status (axion-guard rollback if no Guard runs)` };
  // C2: Settings › Evolution can only tighten the ceilings; settings that cannot be read (the DB is down, an older image's
  // CLI has no `config`, a value of the wrong type) keep the runner paused (fail closed)
  let limits: Limits;
  try {
    limits = effectiveLimits((await config()).settings);
  } catch (e) {
    return { kind: 'paused', reason: `the Evolution settings cannot be read (${msg(e).slice(0, 200)}); the runner stays paused until they can be read` };
  }
  t.limits = limits;
  const h = await fx.readHistory();
  const streak = await streakPause(fx, h, limits.rollbacksToPause);
  if (streak !== null) return { kind: 'paused', reason: streak };
  const count = claimsToday(h, fx.now());
  /**
   * the day cap. Step 6 (rulings C3, T4b-C7): on a step 6 image (C6: `config` reports outcomeEnabled) a capped tick goes on: the outcome
   * check measures (measuring is not new work) and a revert (the outcome check's or a thumbs-down's) is claimed with `next --revert-only`,
   * exempt from the cap; every other stop (the Settings pause, PAUSED, the quota pause, a run halt) holds as on any tick. No new change,
   * no idea round. An inject run, or an older image, ends the tick at the cap as before.
   */
  const capped = !underLimit(count, limits.changesPerDay);
  const capIdle = async (): Promise<TickResult> => {
    // step 6 (S6-P18): the day cap is an idle tick for the daily chat check too (it checks the switch, the day, the Settings pause and
    // the run halt itself); never on an inject run
    if (!inject) await chatCheckTick(fx, { cfg: await config(), now: fx.now() });
    // step 4 (Task 6, S4-R15): the day cap is an idle tick: at most one self-improvement cycle a day (selfImproveTick checks
    // the switch, the day count, the cooling-off and every pause, the Settings pause included; off → no call at all)
    await selfImproveTick(fx, limits, await config(), { inject });
    return { kind: 'cap', count };
  };
  if (capped && (inject || !outcomeState(await config()).supported)) return capIdle();
  // step 3 (Task 7, F17): the Settings › Evolution pause stops the tick here: no revert is filed and nothing is claimed (the run
  // halt stays `next`'s check, M7)
  const cfg = await config();
  const attacker = attackerState(cfg);
  t.attacks = attacker.supported;
  // S5-R14: a switch seen changing since the last recorded one is written to runner-history (durable): a switch-on (also from the
  // UI) restarts the brake's window. Never fails the tick.
  if (attacker.supported) {
    const note = switchNote(await fx.readHistory(), attacker.enabled);
    if (note) {
      await fx.appendHistory({ event: 'note', outcome: note, reason: `the Attacker was seen switched ${attacker.enabled ? 'on' : 'off'} in Settings › Evolution` })
        .catch((e: unknown) => fx.log(`the Attacker switch note was not written: ${msg(e).slice(0, 200)}`));
    }
  }
  // P7: --inject-defect is refused while the Attacker is off (or the live image has no switch), before anything is claimed
  if (defect && !attacker.enabled) {
    return { kind: 'halted', reason: `--inject-defect needs the Attacker on (${attacker.supported ? 'it is off: axion-evolve attacker --on' : 'the live image has no Attacker switch'}); nothing was claimed` };
  }
  // step 6 (C6): the status carries the outcome counts only for an image whose config reports the switch
  const oc = outcomeState(cfg);
  t.outcomes = oc.supported;
  // S6-R11: an outcome demo is refused while the outcome check is off or unknown (it would stay live unmeasured), the chat break also when
  // the day's persona A/B runs are used up (it would be measured without the personas that must find it); before anything is claimed
  if (outcomeDemo) {
    if (!oc.enabled) {
      return { kind: 'halted', reason: `--inject-${outcomeDemo} needs the outcome check on (${oc.supported ? 'it is off: axion-evolve outcomes --on' : 'the live image has no outcome check'}); nothing was claimed` };
    }
    if (outcomeDemo === 'chat-break') {
      let left: number;
      try { left = personaRunsLeft(await fx.readOutcomes(), await fx.readHistory(), fx.now()); } catch (e) {
        return { kind: 'halted', reason: `--inject-chat-break: outcomes.jsonl cannot be read (${msg(e).slice(0, 120)}), so the persona cap is unknown; nothing was claimed` };
      }
      if (left <= 0) return { kind: 'halted', reason: '--inject-chat-break: the persona A/B runs of today are used up (S6-R6), so the personas could not measure it; nothing was claimed' };
    }
  }
  if (cfg.settings?.paused) return { kind: 'halted', reason: `paused in Settings › Evolution: ${String(cfg.settings.pauseReason ?? 'no reason given').slice(0, 200)}` };
  // step 6 (§4.1, S6-R1): a change that went live is measured before new work is claimed; a revert it files is claimed by `next` below
  // in this tick (reverts sort first). Never on an inject run (the claim is the demo's; the change waits for the next plain tick).
  // I1 (final review): while a needed revert is not filed yet (`revertPending`), the tick claims only reverts, as on the day cap, so no new
  // change goes live on top of a measured-bad one; the outcome check tries the filing again at every tick (bounded, then given up)
  const ot = inject ? { measured: false, revertPending: null } : await outcomeTick(fx, { cfg });
  const pending = ot.revertPending;
  const pendingWhy = pending
    ? `the outcome check found ${pending.mission} (${pending.commit.slice(0, 12)}) worse, and its revert could not be filed yet (tried again at the next tick); only reverts are claimed until it is`
    : '';
  if (ot.measured) {
    // the measurement took minutes: the pauses are read again before anything is filed or claimed (`next` reads the run halt and the
    // Settings pause itself, M7)
    if (fx.stopping()) return { kind: 'idle' };
    const p2 = await fx.paused();
    if (p2 !== null) return { kind: 'paused', reason: p2.trim() };
    const q2 = await quotaReason(fx);
    if (q2 !== null) return { kind: 'paused', reason: q2 };
  }
  // F16: at most one thumbs-down revert request filed per tick, claimed right below (reverts sort first); never on an inject run
  if (!inject && cfg.revertRequests.length > 0) await fileRevertRequest(fx, cfg);
  // S3-R12 (m5): the went-live record decides at the claim whether a mission's change is live already; one that cannot be read
  // (not missing: ENOENT is no record) halts the tick BEFORE `next` (S3-R11: skip the tick), so a record that stays unreadable
  // never claims and fails queued missions one per tick. The real effect reads the whole file, so the id does not matter
  try { await fx.wentLive('M-0'); } catch (e) {
    return { kind: 'halted', reason: `the went-live record cannot be read (${msg(e).slice(0, 120)}); nothing is claimed until it can be read` };
  }
  const revertOnly = capped || pending !== null;
  let n = await fx.missions.next(revertOnly ? { revertOnly: true } : undefined);
  if (n.halted !== undefined) return { kind: 'halted', reason: n.halted };
  // T4b-C7: the day cap: no revert to claim → an idle tick at the cap (no idea round)
  if (capped && !n.mission) return capIdle();
  // I1: a pending revert and nothing to claim yet: no idea round, no new work
  if (pending && !n.mission) return { kind: 'halted', reason: pendingWhy };
  if (!n.mission) {
    // step 3 (S1): nothing queued → at most one GM idea (ideas.ts); a filed idea is claimed in the same tick. An idea tick that
    // files nothing is an idle tick (F13: TickResult gains no kind; `once` exits 5)
    const idea = await ideaTick(fx, limits, await config(), { inject, cadence });
    if (idea?.outcome !== 'filed') {
      // step 6 (S6-P18): an idle tick may run the daily chat check (at most once per UTC day; never on an inject run)
      if (!inject) await chatCheckTick(fx, { cfg: await config(), now: fx.now() });
      // step 4 (Task 6, S4-R15): an idle tick (ideas off, or an idea round that filed nothing) may run the day's self-improvement
      // cycle. Step 9 (S9-R9): with ideas on, also a tick with no idea round (the cadence's wait, a queued idea): a round that is due
      // still runs first (above), and a filed idea is claimed in this tick (below), never a cycle
      await selfImproveTick(fx, limits, await config(), { inject });
      return { kind: 'idle' };
    }
    n = await fx.missions.next();
    if (n.halted !== undefined) return { kind: 'halted', reason: n.halted };
  }
  const m = n.mission;
  if (!m) return { kind: 'idle' };
  if (revertOnly && m.origin !== 'revert') {
    // T4b-C7, defence in depth: a CLI that ignored --revert-only handed out new work at the cap (or, I1, while a revert is pending). It is
    // put back (finish requeue: it stays queued and is claimed again when the cap allows), with no claim line (nothing of it ran, nothing counts)
    fx.log(`${m.id} was claimed ${capped ? 'at the day cap' : 'while a needed revert waits to be filed'} although only a revert may be; it is put back (requeue)`);
    const text = capped ? `The day cap of ${limitText(limits.changesPerDay, 'changes')} is reached; this mission waits for the next UTC day.`
      : 'A measured-bad change waits for its revert; this mission waits until that revert is filed.';
    await fx.missions.finish(m.id, { outcome: 'requeue', text, evolve: {} })
      .catch((e: unknown) => fx.log(`${m.id}: putting it back failed (${msg(e).slice(0, 200)}); recover at the next start ends it`));
    return capped ? { kind: 'cap', count } : { kind: 'halted', reason: pendingWhy };
  }
  if (!ID_RE.test(m.id)) {
    fx.log(`claimed a mission with an unusable id ${JSON.stringify(m.id)}; ending it`);
    await fx.missions.finish(m.id, { outcome: 'failed', text: 'The runner cannot use this mission id.', evolve: { state: 'failed' } }).catch(() => null);
    return { kind: 'idle' };
  }
  if (m.origin === 'revert' && !m.revertOf) {
    // effects.ts dropped a revertOf that is not {M-<n>, 40-hex}: the claimed revert cannot be made (never an engineer guess)
    fx.log(`claimed the revert mission ${m.id} without a usable revertOf; ending it`);
    await fx.missions.finish(m.id, { outcome: 'failed', text: 'The runner cannot use this revert request (unusable revert: no valid mission and commit to undo).', evolve: { state: 'failed' } }).catch(() => null);
    return { kind: 'idle' };
  }
  // step 4 (Task 3, P4): one strategy read per claimed change (never for a revert: no engineer); it never throws, and a failed
  // read uses the last version read, else the seed text (Review Focus 3). Its version goes on the claim line (never EvolvePatch)
  const strategy = m.origin === 'revert' ? undefined : await activeStrategy(fx);
  // F1 (step 4.1): an inject run's claim line is marked too (a run that dies before its first marked line is still no evidence)
  await fx.appendHistory({ event: 'claim', mission: m.id, origin: m.origin, ...(strategy && strategy.source !== 'seed' ? { strategyVersion: strategy.version } : {}),
    ...(inject && m.origin !== 'revert' ? { injected: true, ...(outcomeDemo ? { injectKind: 'outcome' as const, demo: outcomeDemo } : {}) } : {}) });
  const prev = lastEnd(h, m.id);
  let liveSha: string | null;
  try {
    liveSha = prev?.outcome === 'live' && prev.commit ? prev.commit : await fx.wentLive(m.id);
  } catch (e) {
    // S3-R12 (m5): the went-live record became unreadable after the tick's probe: this mission's change may be live already, so
    // it is not made (never a second time). The claim is ended failed with an end line (no in-flight leftover; a refused finish is settled right after);
    // never requeued (a requeue would claim it again every tick). The owner's Retry claims it again
    return { kind: 'change', outcome: await endUnreadable(fx, m.id, e, limits) };
  }
  let out: ChangeOutcome;
  if (liveSha) {
    // the Guard made this mission's change live (runner-history, or the durable went-live record: R41), but the mission could
    // not be finished then (it refused writes; a finished live mission is completed and never claimed again): settle it with
    // that truth, never make it a second time
    const secrets = await fx.secrets().catch(() => [] as string[]);
    const w = writer(fx, m.id, secrets);
    const attempt = prev?.outcome === 'live' ? prev.attempt ?? 1 : 1;
    const text = `Already live: ${short(liveSha)} went live through the Guard earlier, while this mission refused writes; it is not made a second time.`;
    const okFin = secrets.length > 0 && await w.finish('completed', text, { attempt, commit: liveSha }).catch(() => false);
    out = { mission: m.id, outcome: 'live', attempt, commit: liveSha, reason: text.slice(0, 300), ...(okFin ? {} : { settle: true as const }) };
    await fx.appendHistory({ event: 'end', mission: m.id, attempt, commit: liveSha, outcome: 'settled', reason: `claimed again after live: ${okFin ? 'finished completed' : 'finish failed'}` });
  } else {
    // a revert is never injected (its lines are not marked injected: approve refuses an injected held entry, churn skips one)
    if (inject && m.origin === 'revert') fx.log(`${m.id} is a revert: --inject-failure does not apply to it; it runs as a plain revert`);
    // never the failure commit on a vacuous or a defect run (`inject` is the tick's "any demo run")
    out = await runChange(fx, m, { inject: inject && !vacuous && !defect && !outcomeDemo && m.origin !== 'revert', limits, ...(strategy ? { strategy } : {}),
      ...(vacuous && m.origin !== 'revert' ? { vacuous: true } : {}), ...(defect && m.origin !== 'revert' ? { defect: true } : {}), attacker,
      ...(outcomeDemo && m.origin !== 'revert' ? { outcomeDemo } : {}) });
  }
  // I3: a refused write, a finish that threw or a runner error: settle now (reconcile, then recover when nothing is open); N1:
  // also after the "Already live" finish failed
  if (out.settle) await settleNow(fx, m.id, async () => limits.rollbacksToPause);
  return { kind: 'change', outcome: out };
}

/** S3-R12 (m5): a claimed mission whose went-live record cannot be read: finished failed, never made, never requeued */
async function endUnreadable(fx: RunnerEffects, id: string, e: unknown, limits: Limits): Promise<ChangeOutcome> {
  const secrets = await fx.secrets().catch(() => [] as string[]);
  const red = (s: string) => storable(secrets.length ? redactSecrets(s, secrets) : s);
  const text = `The runner's went-live record cannot be read (${red(msg(e)).slice(0, 200)}), so it cannot tell whether this change is live `
    + 'already; it was not made (never a second time). Nothing was deployed. Retry the mission once the record can be read.';
  fx.log(`${id}: ${text}`);
  const okFin = secrets.length > 0 && await writer(fx, id, secrets).finish('failed', text, { attempt: 1, state: 'failed' })
    .catch((x: unknown) => { fx.log(`${id}: finish failed: ${red(msg(x)).slice(0, 200)}`); return false; });
  const reason = text.slice(0, 300);
  await fx.appendHistory({ event: 'end', mission: id, attempt: 1, outcome: 'error', reason }).catch((x: unknown) => fx.log(`${id}: history end line failed: ${red(msg(x)).slice(0, 200)}`));
  const out: ChangeOutcome = { mission: id, outcome: 'error', attempt: 1, reason, ...(okFin ? {} : { settle: true as const }) };
  if (out.settle) await settleNow(fx, id, async () => limits.rollbacksToPause);
  return out;
}

/**
 * At runner start, under the lock: remove a killed runner's leftovers; settle every open deploy with the Guard's recorded
 * outcome (waiting while a Guard still runs); then `recover` fails whatever is still in flight. A stop signal while
 * waiting returns without writing anything; a Guard still busy after the reconcile cap throws StillDeploying (nothing
 * reconciled, no recover: the mission must not be failed while the Guard may still make it live).
 */
export async function startup(fx: RunnerEffects): Promise<void> {
  const swept = await fx.sweep();
  if (swept.length) fx.log(`removed leftovers of an earlier run: ${swept.join(', ')}`);
  // step 4 (Task 5, M14): bench runs an earlier runner left running are ended `stopped` (never throws; their trees are swept)
  await closeLeftoverBenchRuns(fx);
  const secrets = await fx.secrets().catch(() => [] as string[]);
  if (secrets.length === 0) throw new Error('startup: the secrets (secrets/*.env) cannot be read; the runner refuses to write anything unredacted');
  // step 9 (S9-R2): the rollbacks-to-pause in force (a stored 0: no pause); unreadable settings → the host ceiling, as before
  await settle(fx, { wait: true, recover: true, limit: async () => {
    try { return effectiveLimits((await fx.missions.config()).settings).rollbacksToPause; } catch { return HOST_LIMITS.rollbacksToPause; }
  } });
  // step 4.1 (F5): an unfinished Guard deploy a host reboot cut off (before the switch, the lock from another boot, its pid not
  // running) is rolled back by the runner; anything else stays for the owner (the tick halts on it). After settle: the rollback's
  // outcome line must never be read as a change's own Guard answer (no rolled_back, no churn, no streak)
  if (!fx.stopping()) await recoverRebootDeploy(fx);
  // step 4 (C14): seed v1 when the DB holds no strategy (never throws; a failed seed is tried again at the next claim's read)
  if (!fx.stopping()) await seedAtStartup(fx);
}

/** `axion-evolve once`: startup and one tick under one hold of the lock */
export async function once(fx: RunnerEffects, o: { inject: boolean; /** P11: `--inject-vacuous` */ vacuous?: boolean;
  /** step 5 (S5-R10): `--inject-defect` */ defect?: boolean;
  /** step 6 (S6-R11): `--inject-slowdown` / `--inject-chat-break` */ outcomeDemo?: OutcomeDemo }): Promise<TickResult> {
  const release = await fx.lock();
  if (!release) return { kind: 'busy' };
  try {
    await startup(fx);
    if (fx.stopping()) return { kind: 'idle' };
    // G5: `once` ignores the idea cadence (back-to-back watched runs each get an idea)
    return await tickLocked(fx, o.inject, false, o.vacuous === true, o.defect === true, o.outcomeDemo);
  } finally {
    await release();
  }
}

/** `axion-evolve run` (the service): startup once, then poll. It never injects a failure. */
export async function runForever(fx: RunnerEffects, o: { maxTicks?: number } = {}): Promise<void> {
  for (;;) {
    if (fx.stopping()) return;
    const release = await fx.lock();
    if (release) {
      try { await startup(fx); } finally { await release(); }
      break;
    }
    fx.log('the runner lock is held (an approve?); waiting to start');
    await fx.sleep(TIMING.pollMs);
  }
  let last = '';
  for (let i = 0; o.maxTicks === undefined || i < o.maxTicks; i++) {
    if (fx.stopping()) return;
    let r: TickResult;
    const release = await fx.lock();
    if (!release) r = { kind: 'busy' };
    else {
      try {
        r = await tickLocked(fx, false, true);
      } catch (e) {
        const s = await fx.secrets().catch(() => [] as string[]);
        fx.log(s.length ? `tick failed: ${storable(redactSecrets(msg(e), s)).slice(0, 500)}` : 'tick failed (details withheld: the secrets to redact them with cannot be read)');
        r = { kind: 'idle' };
      } finally { await release(); }
    }
    const what = r.kind === 'change' ? `change ${r.outcome.mission}: ${r.outcome.outcome}` : r.kind === 'paused' || r.kind === 'halted' ? `${r.kind}: ${r.reason}` : r.kind;
    if (what !== last || r.kind === 'change') fx.log(what);
    last = what;
    if (r.kind !== 'change') await fx.sleep(TIMING.pollMs);
  }
}

/** step 11 (S11-R3): the replay refs of one change are <change ref>-r1 … -r<REPLAY_REFS_MAX> */
const REPLAY_REFS_MAX = 99;

/**
 * step 11 (S11-R3): evolve/main moved since the held change was built. Its commit is replayed onto `live` (effects replayHeld, a
 * throw-away worktree) and kept only when git's patch id of the replay equals the held patch's, both computed now (never only the
 * recorded patchId). The replay gets the first free ref <change ref>-r<k> and a `replayed` line, all before the mission hears of the
 * approval. A conflict, another patch id or a failed replay deploys nothing under this approval: the mission is asked to go back to the
 * queue (finish requeue) for a fresh change on the new main; when the mission API refuses that, the owner retries it from its page.
 * Every message holds fixed wording, shas and counts only (no git output; the secrets are not read yet).
 */
async function replayOnto(fx: RunnerEffects, id: string, attempt: number, held: { ref: string; commit: string; base: string }, live: string, h: HistoryEntry[]):
  Promise<{ ok: true; ref: string; sha: string } | { ok: false; message: string }> {
  const moved = `evolve/main moved from ${held.base} to ${live} since this change was built`;
  const used = new Set(h.filter((e) => e.event === 'replayed' && e.mission === id).map((e) => e.ref));
  let ref = '';
  for (let k = 1; k <= REPLAY_REFS_MAX && !ref; k++) {
    const c = `${refName(id, attempt)}-r${k}`;
    if (!used.has(c) && (await fx.resolveRef(c)) === null) ref = c;
  }
  let why: string;
  if (!ref) why = `no free replay ref (${REPLAY_REFS_MAX} in use)`;
  else {
    let r: ReplayResult;
    try {
      r = await fx.replayHeld({ commit: held.commit, base: held.base, onto: live, ref });
    } catch (e) {
      fx.log(`approve ${id}: the replay failed (${msg(e).slice(0, 200)})`);
      r = { ok: false, reason: 'the replay could not run' };
    }
    if (r.ok && r.heldPatchId === r.replayedPatchId) {
      try {
        await fx.appendHistory({ event: 'replayed', mission: id, attempt, ref, commit: r.sha, from: held.commit, to: r.sha, base: held.base, live, patchId: r.heldPatchId, by: 'approve' });
      } catch (e) {
        fx.log(`approve ${id}: the replayed line was not written (${msg(e).slice(0, 200)})`);
        await fx.deleteRef(ref).catch(() => {});
        return { ok: false, message: `${moved}; the replay could not be recorded in runner-history; nothing changed, ${held.ref} stays held; try again: axion-evolve approve ${id}` };
      }
      fx.log(`approve ${id}: ${moved}; the approved patch was replayed onto it as ${short(r.sha)} (git patch-id equal)`);
      return { ok: true, ref, sha: r.sha };
    }
    // a replay whose id differs is not the approved patch: its ref goes at once
    if (r.ok) await fx.deleteRef(ref).catch(() => {});
    why = r.ok ? 'the replayed patch differs from the approved one (git patch-id)' : r.reason;
  }
  await fx.appendHistory({ event: 'note', mission: id, attempt, ref: held.ref, commit: held.commit, base: held.base, live, outcome: 'replay_failed', reason: why, by: 'approve' })
    .catch((e: unknown) => fx.log(`approve ${id}: the replay_failed line was not written (${msg(e).slice(0, 200)})`));
  const text = `evolve/main moved from ${short(held.base)} to ${short(live)} since this change was built and the approved patch no longer applies as it was `
    + `(${why}). Nothing was deployed; this mission goes back to the queue for a fresh change on the new main (a new approval if it is held again).`;
  let refusal: string | null = null;
  try {
    const q = await fx.missions.finish(id, { outcome: 'requeue', text, evolve: {} });
    if (!q.ok) refusal = q.refusal.error;
  } catch (e) {
    fx.log(`approve ${id}: the requeue failed (${msg(e).slice(0, 200)})`);
    refusal = 'the mission CLI failed';
  }
  const head = `${moved} and the approved patch no longer applies as it was (${why}); nothing deployed`;
  return { ok: false, message: refusal === null
    ? `${head}; the mission goes back to the queue for a fresh change (a new approval if it is held again)`
    : `${head}; the mission could not be put back in the queue (${refusal}): Retry the mission from its page` };
}

/**
 * approve's checks of the held change itself (runner-history and the ref; no mission state, no lock needed): a held line that is not an
 * injected demo run, still open (no later claim, deploy or end of it or of a replay of it), its ref at the held commit. Run once before
 * the wait (F2: nothing to approve is answered before any marker) and again under the lock.
 */
async function heldChange(fx: RunnerEffects, id: string, h: HistoryEntry[]):
  Promise<{ ok: true; held: HistoryEntry & { ref: string; commit: string; base: string } } | { ok: false; message: string }> {
  const held = [...h].reverse().find((e) => e.event === 'held' && e.mission === id);
  if (!held || !held.ref || !held.commit || !held.base) return { ok: false, message: `no change is held for ${id} (runner-history has no held entry)` };
  // C12: any injected demo run (--inject-failure, --inject-vacuous, --inject-defect) marks its lines injected
  if (held.injected) return { ok: false, message: `the held entry of ${id} comes from an injected demo run; an injected commit is never approved` };
  const later = h.slice(h.lastIndexOf(held) + 1);
  // step 11 (S11-R3): an end of a replay of this change (its ref with -r<k>), or a deploy of the mission after the held line, closes it too
  if (later.some((e) => e.mission === id && (e.event === 'claim' || e.event === 'deploy'
    || (e.event === 'end' && (e.ref === held.ref || (e.ref !== undefined && changeRefOf(e.ref) === changeRefOf(held.ref))))))) {
    return { ok: false, message: `the held change ${held.ref} of ${id} was already handled or replaced by a newer claim` };
  }
  const at = await fx.resolveRef(held.ref);
  if (at !== held.commit) return { ok: false, message: `${held.ref} is at ${at ?? 'nothing'}, not the held commit ${held.commit}; nothing deployed` };
  return { ok: true, held: held as HistoryEntry & { ref: string; commit: string; base: string } };
}

/**
 * `axion-evolve approve <mission>` (Claude Code / the owner only), under the runner lock: the change the runner holds for the
 * mission (runner-history `held`, never an injected one) must still be at its ref and on the live commit; then `approved`
 * → Guard deploy --approve <sha> --approve-base <live> → end line → finish. Exit codes: 0 live, 1 refused/failed, 2 usage,
 * 3 needs owner, 4 busy (the runner lock, or the Guard: before `approved` nothing changes; a Guard still busy after the
 * 30 min wait puts the mission back to waiting and keeps the change held, M5).
 * Step 11 (S11-R2): `o.waitMs` > 0 waits for the runner lock (retry every 5 s) with APPROVE-WAITING up, so the runner's tick yields and a bench
 * stops between tasks; a lock still held at the end is exit 4 with nothing changed. The marker is removed when the wait ends, whatever the end.
 * Step 11 (S11-R3): evolve/main moved since the change was built → the held commit is replayed onto live (replayOnto) before anything
 * else changes; the replay, the same patch by git patch-id, is then proved, deployed (--approve <replayed> --approve-base <live>) and
 * re-held as the change. Otherwise nothing is deployed and the mission is asked to go back to the queue.
 */
export async function approve(fx: RunnerEffects, id: string, o: { waitMs?: number } = {}): Promise<{ code: number; message: string }> {
  if (!ID_RE.test(id)) return { code: 2, message: `not a mission id: ${JSON.stringify(id)}` };
  let release = await fx.lock();
  if (!release) {
    const waitMs = Math.max(0, o.waitMs ?? 0);
    const busyText = 'the runner lock is held (a change, a self-improvement cycle or another approve is running; a cycle can hold it for hours: '
      + '`axion-evolve pause` ends it between bench tasks); try again later';
    if (waitMs === 0) return { code: 4, message: busyText };
    // F2: nothing held to approve (a typo, an already-handled mission, an injected demo run) is answered at once, before the marker is
    // written: the marker stops a running bench (or a counted one-off run) and a wait would be for nothing. The same checks run again
    // under the lock (the history may change while waiting). An unreadable history is not a refusal here: the locked read decides.
    try {
      const pre = await heldChange(fx, id, await fx.readHistory());
      if (!pre.ok) return { code: 1, message: pre.message };
    } catch (e) {
      fx.log(`approve ${id}: the held change could not be checked before the wait (${msg(e).slice(0, 160)}); the check under the lock decides`);
    }
    /** F1: a pause (PAUSED, golive's, or a quota pause) ends the wait: the same readers as the tick; never take the lock under a pause */
    const pausedNow = async (): Promise<{ code: number; message: string } | null> => {
      const p = await fx.paused();
      const why = p !== null ? `PAUSED: ${p.trim().slice(0, 200)}` : await quotaReason(fx);
      return why === null ? null
        : { code: 1, message: `refused: the runner is paused (${why}); nothing changed, the change stays held; approve again after it is resumed` };
    };
    const early = await pausedNow();
    if (early) return early;
    // S11-R2: wait for the lock, with the marker up so the runner's tick yields and a bench stops between tasks. The marker is removed
    // as soon as the wait ends (the lock held: no tick can run; or no lock: nothing to wait for); never left behind.
    const start = fx.now();
    const pid = process.pid;
    let marked = false;
    try {
      await fx.markApproveWaiting({ mission: id, pid, since: new Date(start).toISOString() });
      marked = true;
    } catch (e) {
      fx.log(`approve ${id}: the waiting marker was not written (${msg(e).slice(0, 160)}); waiting without it (the runner may not yield)`);
    }
    try {
      fx.log(`approve ${id}: waiting for the runner to finish its current step (a cycle can take up to an hour; Ctrl-C leaves the change held)`);
      let nextNote = start + TIMING.approveNoteMs;
      while (!release) {
        if (fx.stopping()) return { code: 4, message: `stopped while waiting for the runner lock; nothing changed, the change stays held; try again: axion-evolve approve ${id}` };
        const left = start + waitMs - fx.now();
        if (left <= 0) {
          return { code: 4, message: `the runner lock is still held; waited ${Math.round((fx.now() - start) / 60_000)} min; nothing changed, the change stays held; try again: axion-evolve approve ${id}` };
        }
        await fx.sleep(Math.min(TIMING.approvePollMs, left));
        const paused = await pausedNow();
        if (paused) return paused;
        release = await fx.lock();
        if (!release && fx.now() >= nextNote) {
          nextNote += TIMING.approveNoteMs;
          fx.log(`approve ${id}: still waiting for the runner to finish its current step (${Math.round((fx.now() - start) / 60_000)} min so far; Ctrl-C leaves the change held)`);
        }
      }
    } finally {
      if (marked) await fx.clearApproveWaiting(pid).catch((e: unknown) => fx.log(`approve ${id}: the waiting marker was not removed (${msg(e).slice(0, 160)}); the next tick removes it once this process ends`));
    }
  }
  /** I3/N2 (R41): a refused write or a finish that failed or was refused: settle and recover before the lock goes */
  let needSettle = false;
  /** step 11 (S11-R3): a replay's ref while approve has not got the mission's `approved` (a refusal or an error then removes it) */
  let unusedReplayRef: string | null = null;
  /** step 3: the limits in force (read before anything changes; unreadable → refused) */
  let limits: Limits | null = null;
  try {
    const h = await fx.readHistory();
    const hc = await heldChange(fx, id, h);
    if (!hc.ok) return { code: 1, message: hc.message };
    const held = hc.held;
    const live = await fx.liveSha();
    const attempt = held.attempt ?? 1;
    // F1: every refusal that reads no mission state comes before the replay: a paused, halted or refused approve never replays, writes no
    // history line and no ref (golive's pause is the common case), and holds the lock for milliseconds
    const why = await stopReason(fx);
    if (why) return { code: 1, message: `refused: ${why}` };
    try {
      limits = effectiveLimits((await fx.missions.config()).settings);
    } catch (e) {
      return { code: 1, message: `refused: the Evolution settings cannot be read (${msg(e).slice(0, 200)}); nothing deployed` };
    }
    const streak = await streakPause(fx, h, limits.rollbacksToPause);
    if (streak !== null) return { code: 1, message: `refused: ${streak}; nothing deployed` };
    const secrets = await fx.secrets().catch(() => [] as string[]);
    if (secrets.length === 0) return { code: 1, message: 'refused: the secrets (secrets/*.env) cannot be read, so nothing could be redacted; nothing deployed' };
    // M5: a busy Guard changes nothing (the mission stays waiting, the change stays held): exit 4, try again later (checked again right before `approved`)
    const guardBusyText = `the Guard is busy (another deploy holds its lock); nothing changed, ${held.ref} stays held; try again later: axion-evolve approve ${id}`;
    if (await fx.guardBusy()) return { code: 4, message: guardBusyText };
    /** what is proved and deployed: the held change, or (S11-R3) its replay onto the live commit (the same patch by git patch-id) */
    let dep = { ref: held.ref, commit: held.commit, base: held.base };
    let replayed = false;
    if (live !== held.base) {
      const rp = await replayOnto(fx, id, attempt, { ref: held.ref, commit: held.commit, base: held.base }, live, h);
      if (!rp.ok) return { code: 1, message: rp.message };
      dep = { ref: rp.ref, commit: rp.sha, base: live };
      replayed = true;
    }
    // a refusal or an error before the mission's `approved`: nothing changed on the mission; the replay's ref goes (finally below)
    if (replayed) unusedReplayRef = dep.ref;
    if (replayed && await fx.guardBusy()) return { code: 4, message: guardBusyText };
    const ok = await fx.missions.approved(id);
    if (!ok.ok) {
      const hint = ok.refusal.error === 'mission_not_waiting'
        ? ` (status ${String(ok.refusal.status ?? '?')}: the mission is not waiting for approval; a pause/resume may have reopened the gate, so it sits running with needs_owner and nothing deploys it)`
        : '';
      return { code: 1, message: `the mission refused the approval: ${ok.refusal.error}${hint}; nothing deployed` };
    }
    // S11-R3: from here on the replay is the change (its ref, re-held lines, end lines); the held commit's own ref is no longer needed
    unusedReplayRef = null;
    if (replayed) await fx.deleteRef(held.ref).catch(() => {});
    const w = writer(fx, id, secrets);
    const since = new Date(fx.now()).toISOString();
    const tags = { ...(held.patchId ? { patchId: held.patchId } : {}), ...(held.areas ? { areas: held.areas } : {}), ...(held.origin ? { origin: held.origin } : {}),
      ...(held.revertOf ? { revertOf: held.revertOf } : {}) };
    // S4-R25 (b): the proof check of a held change runs only now, after the owner's approval, before its deploy
    // S4-R25 (b), S11-R3: a replay is proved as itself, on the live commit
    const pa = await approveProof(fx, w, { id, attempt, held: { ...dep, origin: held.origin, revertOf: held.revertOf }, live, tags });
    if (pa) { if (pa.settle) needSettle = true; return { code: pa.code, message: pa.message }; }
    await fx.appendHistory({ event: 'deploy', mission: id, attempt, ref: dep.ref, commit: dep.commit, base: dep.base, by: 'approve', since, ...tags });
    let a: DeployAnswer;
    // a refusal here (the mission left running right after `approved`) means: deploy nothing
    const how = replayed ? `, replayed onto the live commit ${short(live)} as ${short(dep.commit)} (the same patch by git patch-id)` : '';
    await w.say(AGENTS.release, `The owner approved ${short(held.commit)}${how}; the Guard deploys it: axion-guard deploy ${dep.ref} --approve ${dep.commit} --approve-base ${live}.`, { state: 'deploying', attempt })
      .catch(() => { /* w.gone is set */ });
    if (w.gone) {
      await fx.appendHistory({ event: 'end', mission: id, attempt, ref: dep.ref, commit: dep.commit, outcome: 'gone', reason: `mission write refused: ${w.gone.error}` });
      needSettle = true;
      return { code: 1, message: `the mission refused a write right after the approval (${w.gone.error}); nothing deployed` };
    }
    try {
      a = await deployMirrored({ fx, w, id, attempt }, { ref: dep.ref, sha: dep.commit, approve: { sha: dep.commit, base: live } });
    } catch (e) {
      const text = e instanceof Stop ? e.message : `the approve stopped: ${w.red(msg(e))}`;
      const fok = await w.finish('failed', text, { attempt, state: 'failed' }).catch(() => false);
      await fx.appendHistory({ event: 'end', mission: id, attempt, ref: dep.ref, commit: dep.commit, outcome: 'stopped', reason: text.slice(0, 300) });
      if (!fok) needSettle = true;
      return { code: 1, message: text };
    }
    const gi = guardInfo(a);
    const r = a.recorded ?? null;
    const kind = guardKind(a);
    const evolve = { attempt, commit: dep.commit, base: dep.base, guard: gi };
    await recordChurn(fx, { outcome: kind, failedStep: r?.failedStep, mission: id, commit: dep.commit, patchId: held.patchId, areas: held.areas });
    // step 3 (C4): a held revert (a protected path) that the owner made live counts as `reverted` (the held line's revertOf)
    if (kind === 'live') await recordReverted(fx, held.revertOf);
    if (kind === 'busy') {
      // M5: the Guard stayed busy for the whole wait: nothing was deployed. The change stays held (its ref, a new held
      // entry after this end line) and the mission goes back to waiting for the approval, so the same command works again.
      const text = `The Guard stayed busy (another deploy held its lock for ${Math.round(TIMING.busyMaxMs / 60_000)} min); nothing was deployed. `
        + `The change ${short(dep.commit)} stays held at ${dep.ref}. To try again: axion-evolve approve ${id}`;
      await fx.appendHistory({ event: 'end', mission: id, attempt, ref: dep.ref, commit: dep.commit, outcome: 'busy', reason: text.slice(0, 300), by: 'approve' });
      await fx.appendHistory({ event: 'held', mission: id, attempt, ref: dep.ref, commit: dep.commit, base: dep.base, ...tags });
      const fok = await w.finish('needs_owner', text, { attempt, commit: dep.commit, base: dep.base, guard: gi }).catch((e) => { fx.log(`${id}: finish needs_owner failed (${w.red(msg(e)).slice(0, 200)})`); return false; });
      if (!fok) needSettle = true; // N2
      return { code: 4, message: w.red(text) };
    }
    let code = 1;
    let outcome: string = kind === 'unclear' ? 'failed' : kind;
    let fin: [FinishBody['outcome'], string, FinishEvolve];
    if (kind === 'live') {
      code = 0;
      fin = ['completed', `Live (approved by the owner): ${short(dep.commit)} passed the Guard.`, evolve];
    } else if (kind === 'needs_owner') {
      code = 3;
      fin = ['needs_owner', `The Guard still asks for the owner's approval: ${guardText(a)}\nTo try again: axion-evolve approve ${id}`, { ...evolve, hits: (r?.hits ?? []).map((x) => `protected: ${x}`) }];
    } else {
      outcome = kind === 'rolled_back' || kind === 'rejected' ? kind : 'failed';
      fin = ['failed', `The approved change did not go live: ${guardText(a)}`, { ...evolve, state: outcome === 'rolled_back' ? 'rolled_back' : outcome === 'rejected' ? 'rejected' : 'failed' }];
    }
    // the truth first, then the mission (a finish that throws leaves the deploy for the next start's reconcile)
    await fx.appendHistory({ event: 'end', mission: id, attempt, ref: dep.ref, commit: dep.commit, outcome, reason: w.red(fin[1]).slice(0, 300), by: 'approve' });
    try {
      // a refusal (a member paused the mission while the Guard ran) leaves it deploying: settled below (I3 site b)
      if (!(await w.finish(fin[0], fin[1], fin[2]))) needSettle = true;
    } catch (e) {
      fx.log(`${id}: finish failed (${w.red(msg(e)).slice(0, 200)}); settled from the Guard's history right after and at the next ticks`);
      await fx.appendHistory({ event: 'unsettled', mission: id, attempt, ref: dep.ref, commit: dep.commit, base: dep.base, since });
      needSettle = true;
    }
    // still held (after the end line, so a later approve finds it as the newest held entry)
    if (outcome === 'needs_owner') await fx.appendHistory({ event: 'held', mission: id, attempt, ref: dep.ref, commit: dep.commit, base: live, ...tags });
    else await fx.deleteRef(dep.ref).catch(() => {});
    if (outcome === 'rolled_back') await pauseOnStreak(fx, id, limits.rollbacksToPause);
    if (kind === 'unclear') await pauseUnclear(fx, id, a, w.red);
    return { code, message: w.red(fin[1].split('\n')[0]) };
  } finally {
    if (unusedReplayRef) await fx.deleteRef(unusedReplayRef).catch(() => {});
    // still under runner.lock: reconcile, then recover when nothing is open (I3 in approve, N2)
    // step 9: limits never read → the host value; a read no-limit (null) stays no limit (never `??`: null would become the host 2)
    if (needSettle) await settleNow(fx, id, async () => (limits !== null ? limits.rollbacksToPause : HOST_LIMITS.rollbacksToPause));
    await release();
  }
}
