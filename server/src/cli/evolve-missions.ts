/**
 * Evolution step 2: the host runner's door into AXION missions (protected: evolve/protected.txt).
 *
 *   docker run ... -w /app/server ... node --import tsx src/cli/evolve-missions.ts <command> [args]     (only DATABASE_URL is needed)
 *   (the cwd must be server/: tsx is in server/node_modules, so `--import tsx` from the repo root does not resolve)
 *
 * Prints exactly ONE JSON line on stdout. Exit 0 = ok, 1 = refused or failed (`{"error": <code>, ...}`), 2 = usage or bad input.
 *
 *   halted                         → {halted:false} | {halted:true, reason}   (run_halts: global, or class `evolution`; then the Settings pause:
 *                                    "paused in Settings › Evolution by <name>: <reason>")
 *   recover                        → {recovered: [ids]}   evolve.state claimed|working|checking|deploying → failed, "interrupted (runner restarted)"
 *   next [--revert-only]           → {mission:null} | {mission:null, halted:true, reason} | {mission:{id,title,text,criteria,owner,origin,idea?,revertOf?}}
 *                                    (step 6, T4b-C7: --revert-only claims a revert mission or nothing: a revert is exempt from the day cap)
 *                                    (claims it: evolve.state claimed, attempt 1). Order: reverts, then owner requests, then ideas (each oldest
 *                                    first); idea missions are skipped while Settings › Evolution has ideas off. The Settings pause halts like a run halt.
 *                                    A running mission whose last change ended without going live (rejected|rolled_back|failed|needs_owner|queued,
 *                                    e.g. after Retry, a pause/resume or a requeue) is claimable again: the old evolve moves into evolve.history (last 5)
 *   progress <id>   stdin {by, text, evolve, clear?}  → {ok:true, id, state}   clear: change fields of an earlier attempt removed first
 *                                                      (commit, filesChanged, diffStat, report, checks, guard, hits; the runner sends it when
 *                                                      an attempt starts, so attempt n never shows attempt n-1's commit)
 *   finish <id>     stdin {outcome, text, evolve}     → {ok:true, id, status, state}   completed: verify+complete (live); noop: verify+complete (noop);
 *                                                      failed: fail; needs_owner: requestApproval; requeue: no state action, still running (queued)
 *   approved <id>                  → {ok:true, id, status:'running', state:'deploying'}   (waiting_approval → approvalDone → running)
 *   file --owner <name> --text <text> → {id}   an `improve` mission created as POST /missions would for that administrator, staffed to the end
 *   file --origin idea   stdin IdeaInfo → {id}   the GM's idea (IDEA_LIMITS) as an improve mission of the first approved admin, staffed to the end
 *   file --origin revert --of <M-id> --commit <40-hex> --by <user id> → {id} | exit 1 {error:'not_live'} | {error:'revert_exists', id}
 *                                    a thumbs-down revert of a live change, owned by the voter (an approved admin), staffed to the end
 *   file --origin revert --of <M-id> --commit <40-hex> --by-system evolve-outcome [--why broken|slower|console|chat|demo]   (step 6, S6-R14)
 *                                    the same, filed by the outcome check: owned by the first approved admin, requested_by 'evolve-outcome', the text
 *                                    names the outcome check and never a person; audited as evolve.revert.outcome by axion-evolve. Exactly one of
 *                                    --by and --by-system (both, or another system name, is exit 2); --why only with --by-system
 *   config                         → {settings: EvolveSettings|null (null: no row), revertRequests: [{mission, commit, by}] (≤5), queuedIdeas}
 *   signals                        → {halts: [{scope, target, halted, reason, at}] (newest 5), missions: [{id, title, origin, state, status, updatedAt,
 *                                    revertOf?}] (newest 30 improve missions)}   no mission text, no member data
 *   sync            stdin {changes: ChangeRow[] (≤500), runner: EvolveRunnerStatus} → {ok:true, upserted, skipped}   a bad row is skipped and
 *                                    counted; a bad envelope is exit 2 and writes nothing
 *   settings-pause [--by <admin username>]  stdin {reason}  → {ok:true, settings}   the Settings › Evolution pause, as that admin (default: the
 *   settings-resume [--by <admin username>]                 → {ok:true, settings}   first approved admin); audited "set from the host by Claude Code"
 *   settings-set [--by <admin username>]    stdin {ideasEnabled?, changesPerDay?, wallMinutes?, engineerMinutes?, rollbacksToPause?,
 *                                                  selfImproveEnabled?, benchCyclesPerDay? (0..20), attackerEnabled? (step 5),
 *                                                  outcomeEnabled?, chatCheckEnabled? (step 6), benchWeeklyMinutes? (step 9)}
 *                                                  (step 9: each number is 0 = no limit, or within its range: S9-R1) → {ok:true, settings}
 *
 * Step 4 (strategy as data, the replay benchmark; migration 0067). Every stdin is one JSON object; unknown keys are exit 2.
 *   claimable                      → {claimable: boolean} | {claimable:false, halted:true, reason}   whether `next` would claim now; reads only
 *                                    (the runner's day cap is the runner's own check)
 *   strategy-active                → {strategy: StrategyDto | null}
 *   strategy-list                  → {strategies: StrategyDto[]}   every version, newest first (at most 500)
 *   strategy-seed      stdin {engineerGuidance, ideaGuidance} → {ok:true, seeded: boolean}   v1 active, proposed_by 'seed', only while no row exists
 *   strategy-candidate stdin {parentVersion, engineerGuidance, ideaGuidance, rationale} → {version} | exit 1 {error:'no_such_parent'}   (step 7: any existing version may be the parent)
 *                                    proposed_by 'gm', state candidate. Each slot is cut to 4,000 characters (rationale too); NUL or a lone
 *                                    surrogate is exit 2. Not redacted here: the runner redacts before it writes (C2, capGuidance)
 *   strategy-decide    stdin {version, state:'active'|'refused', reason, bench: StrategyBench|null} → {ok:true, version, state, retired: <old active>|null}
 *                                    active: the old active → retired and the candidate → active, in one transaction. Exit 1, nothing written:
 *                                    {error:'no_such_strategy'|'not_candidate'|'cooling_off'|'active_changed'|'idea_changed', reason}
 *                                    (cooling_off: a rollback less than 24 h ago, the reason starts "cooling-off:"; a refusal is never blocked)
 *                                    step 7 (S7-R8): `bench.againstVersion` (the active at bench time) is required to promote (exit 2 without it);
 *                                    active_changed when the active now is another version; idea_changed compares with the ACTIVE's idea guidance
 *                                    (the step 4 error parent_not_active is gone: the parent may be any version)
 *   strategy-activate  stdin {version, by?: <admin username>} → {ok:true, strategy, retired} | exit 1 {error:'no_such_strategy'|'already_active'|
 *                                    'never_active'|'bench_running'}   the rollback, the same rule as POST /evolve/strategies/:version/activate
 *                                    (default by: the first approved admin); audited "set from the host by Claude Code"
 *   bench-start        stdin {id, strategyVersion, split, benchBase, purpose: cycle|manual|aa|seed (step 7)|repeat|rejudge (step 8)} → {ok:true, id} | exit 1 {error:'run_exists'|'no_such_strategy'} |
 *                                    {error:'cap', count}   (a third manual run of the UTC day; S4-R11)
 *   bench-result       stdin {runId, taskId, solved, failedStep, engineerSeconds, filesChanged} → {ok:true} | exit 1 {error:'no_such_run'|'run_not_running'}
 *   bench-end          stdin {runId, state:'done'|'stopped'|'error'|'raced-out' (step 7), solved, total, engineerSeconds} → {ok:true} | exit 1 (as bench-result)
 *   bench-cached       stdin {strategyVersion, split, benchBase, maxAgeDays? (1..7, default 7)} → {run: BenchRunDto | null}   per-task results for a train run only (holdout: results null)
 *                                    the newest `done` run that ended within maxAgeDays
 *   bench-count-today  stdin {purpose} → {count}   runs of that purpose started since UTC midnight, whatever their state
 *   strategy-evidence  stdin {since: ISO, excludeMissions: M-id[], limit? (1..30, default 30)} → {missions: EvidenceMission[]}   the outcomes of
 *                                    improve missions created after `since` and not excluded (state, attempts, failed step, reviewer/proof/Guard
 *                                    lines), clipped, not redacted (the runner redacts); never one marked evolve.injected (step 4.1 F1)
 *
 * Step 5 (the attacker; migration 0068). Every new field is optional on input, so an older runner keeps working against this image:
 *   config / settings-set           settings.attackerEnabled (the Attacker switch, off by default; S5-R7, the brake S5-R5)
 *   progress / finish               evolve.attack {outcome: survived|defect|invalid|error|skipped|missed, files, found, invalid, attempt? (1..3,
 *                                    S5-R13)} (S5-R12);
 *                                    never in `clear` (each attempt overwrites it)
 *   sync                            runner.attacks? {survived, defect, invalid, error, sinceDays: 7} (the 7-day counts)
 *
 * Step 6 (the outcome check; migration 0069). Every new field is optional on input, so an older runner keeps working against this image (C6):
 *   config / settings-set           settings.outcomeEnabled, settings.chatCheckEnabled (both off by default, S6-R7; the brake S6-R6 sets outcomeEnabled false)
 *   outcome <M-id>  stdin {commit, outcome: EvolveOutcomeRecord} → {ok:true, id} | exit 1 {error:'no_such_mission'|'not_improve'|'not_live'}   (S6-P3)
 *                                    writes evolve.outcome {verdict, reason, rule?, journey?, numbers?, personas?, personasSkipped?, demo?, revert?, at} only
 *                                    on a mission whose evolve.state is live and whose evolve.commit equals `commit`; written again, it replaces the record
 *                                    (e.g. to add the revert mission once it is filed). progress and finish never take an outcome
 *   chat-alert      stdin {at: ISO, score: 0..5 | null, failed: int} → {ok:true, created, id}   (S6-P10) one admins-only warning notification (route
 *                                    /evolve) per `at`; the same `at` again creates nothing ({created:false, id: the first one's})
 *   sync                            runner.outcomes? {kept, reverted, error, skipped, sinceDays: 7} (the 7-day counts) and runner.chat? {series: [{day, score|null,
 *                                    failed}] (≤ 30), last: {at, score|null, failed, answers: [{persona, turn 1..3, question, answer, score 1..5|null, failed, why}] (≤ 9)} | null}
 *                                    (texts at most EVOLVE_CHAT_BOUNDS: question 300, answer 600, why 200, persona 40; one over is exit 2, so the runner clips first)
 *   strategy-evidence               each mission gains outcome: kept|reverted|skipped|error|null
 *
 * Step 7 (a population of strategies; migration 0070). Strict JSON on stdin like step 4; the runner uses these only when `config` answers
 * `population: true` (C6: an older image has none of them):
 *   config                          also answers population: true
 *   bench-results      stdin {strategyVersion, benchBase, split:'train'} → {runs: BenchRunDto[]}   every `done` and `raced-out` run of that version on
 *                                    that base, any age, newest first, at most 20, with the per-task results (S7-R10; bench-cached is unchanged: `done` only)
 *   bench-usage        stdin {benchBase} → {weekSeconds, oneOffSeconds}   (S7-R17) weekSeconds: engineer seconds of runs started in the last 7 days (all
 *                                    bases) that are cycle|manual in any state, or aa|seed not done; oneOffSeconds: aa|seed runs that are done on that base
 *   population-list    stdin {benchBase} → {members: PopulationMemberDto[]}   {version, inPool, joinedAt, leftAt, leftReason, fitness, novelty,
 *                                    trainSolved, trainTotal, engineerSeconds}; aggregates only (anti-gaming: never a descriptor or a per-task result)
 *   population-set     stdin {benchBase, version, inPool, reason (≤ 300), fitness? (0..1), novelty? (0..1), trainSolved?, trainTotal?, engineerSeconds?}
 *                                    → {ok:true} | exit 1 {error:'active_stays'|'no_such_strategy'}   upsert; leaving sets left_at and left_reason; the
 *                                    active strategy can never leave
 *   selection-record   stdin {id, benchBase, cycleId, seed, weights: [{version, fitness|null, novelty, weight}] (≤ 5), chosenVersion, neighbours: int[] (≤ 2)}
 *                                    → {ok:true} | exit 1 {error:'no_such_strategy'}   one parent draw; the same id again changes nothing
 *   bench-margin       stdin {benchBase, raiseTo? (2..4), flips?} → {margin: number|null, flips}   raise-only (a lower value is ignored); no raiseTo
 *                                    and no flips only reads
 *
 * Step 8 (a fair, sequential judge; migration 0071). Strict JSON like step 7; the runner's population path runs only when `config` answers both
 * `population: true` and `sequential: true` (an image with population but without sequential refuses the new values below):
 *   config                          also answers sequential: true
 *   bench-start                     purpose also repeat (a repeat run on a task subset) | rejudge (a pool member's re-judge runs)
 *   bench-cached                    only runs of a full-set purpose (cycle|manual|aa|seed; S8-R15): never a repeat or rejudge run
 *   bench-usage                     also answers rejudgeSeconds: engineer seconds of rejudge runs on that base, any state, any age (the re-judge cap);
 *                                    weekSeconds also counts repeat and rejudge runs in any state
 *   strategy-decide                 bench gains runs? (1..3), meanSolved? and againstMean? (0..100000): the sequential rule's numbers (aggregates only)
 *   population-set                  also runs? (1..1000) and meanSolved? (0..100000; refused when more than trainTotal and both are given)
 *   population-list                 each member also carries runs, meanSolved, rejudgedAt, rejudgeReason (null on an older row)
 *   strategy-rejudge   stdin {version, benchBase, againstVersion, outcome:'active'|'refused', reason (1..600, refused when longer), bench: StrategyBench}
 *                                    → {ok:true, version, outcome, retired: <old active>|null} | exit 1, nothing written: {error:'no_such_strategy'|
 *                                    'not_in_pool'|'already_rejudged'|'not_rejudgeable'|'cooling_off'|'active_changed'|'idea_changed', reason}
 *                                    (S8-R10) the one re-judge of an in-pool refused|retired member on that base (once per member per base); active: as
 *                                    strategy-decide (the old active → retired), but no cooling-off starts; refused: no state change; both record the
 *                                    row's rejudged_at and rejudge_reason; audited evolve.strategy.rejudge with the member's previous state and reason
 *
 * Step 13 (screening the reserve; migration 0073). Strict JSON like step 8; the runner screens only when `config` answers `screening: true`:
 *   config                          also answers screening: true
 *   bench-start                     purpose also screen (the active's train run on reserve tasks in an idle tick): no manual cap; never the
 *                                    population page's base, a rollback blocker while running, and not counted in bench-usage
 *   bench-task-counts  stdin {benchBase, purpose} → {tasks: [{taskId, solved, of}], seconds}   (S13-R2) per task: the train runs of that base and
 *                                    purpose in state done or stopped (error and running runs count none), ordered by taskId; seconds: the engineer
 *                                    seconds of every run of that base and purpose, any state
 *
 * Step 15 (a step's parts move into AXION; migration 0075, S15-R1, R2, R11). Strict JSON like step 13; the runner uses these only when `config`
 * answers `steps: true`. Every refusal text is fixed (never the input; anti-gaming); a contract refusal (rules, pins, summary) is exit 2:
 *   config                          also answers steps: true
 *   step-state                      → {step: {number, state, title, goal, designMd, designState, golive} | null, rules: {version, rules, sha256, codePins} | null,
 *                                    requests: [{id, fn, params, requestedBy, at}], claimed: [{id, fn, claimedAt}], pendingDraft?: {number, title, goal, designMd,
 *                                    designState}}   the GOVERNING step (review I1): the newest frozen step, else the newest draft (closed and abandoned never), its
 *                                    highest rules version, its PENDING requests, oldest first (the draft is unscrubbed text: for the runner only), and its CLAIMED
 *                                    requests, oldest claim first (ruling R9: claimedAt is the claim's time; no params, no text). A newer draft never displaces a
 *                                    frozen step (its requests wait, pending, until it governs); pendingDraft (present only when there is one) is the newest other
 *                                    draft whose design is pending-scrub, for the runner's publish only
 *   step-events     stdin {number, kind?: F1..F6|note, since?: ISO} → {events: [{id, kind, at, actor, summary}], firstAt: ISO | null} | exit 1 {error:'no_such_step'}
 *                                    read only: the step's events of that kind (all kinds when left out) at or after `since`, newest first, at most 500; the
 *                                    summaries are aggregates already (no text body is returned); firstAt is the time of the step's first event of any kind
 *   step-create     stdin {number, title (1..120), goal (1..600), designMd (1..100000)} → {ok:true, number} | exit 1 {error:'step_exists'}
 *                                    the controller's path (the runner scrubs the text locally first): the draft is stored `published`
 *   step-freeze     stdin {number, rules: StepRules, codePins: {path: 40-hex blob sha} (1..50), by?: <user id>} → {ok:true, version, sha256, previous} |
 *                                    exit 1 {error:'no_such_step'|'step_closed'|'design_pending'|'unchanged'|'rules_final'|'no_such_user'|'user_not_admin'|'conflict'|
 *                                    'build_started'}
 *                                    the next rules version and its F1 event (actor owner when `by` is given, else controller); by: an approved administrator
 *                                    (default: the first approved administrator). Empty or malformed pins are exit 2 (a version is immutable)
 *   step-publish    stdin {number, designMd, title?, goal?} → {ok:true, number} | exit 1 {error:'no_such_step'|'not_pending'}   the runner's scrubbed text
 *                                    replaces a `pending-scrub` draft (the title and goal too, when given) and the draft is `published` (S15-R3)
 *   step-close      stdin {number, outcome: closed|abandoned} → {ok:true, number, state, from} | exit 1 {error:'no_such_step'|'bad_transition'}   the controller's
 *                                    end of a step (review I1; `axion-evolve step close`): frozen → closed, draft or frozen → abandoned (forward only), with one
 *                                    `note` event (summary {state, from}, actor controller) and an audit row
 *   step-golive     stdin {number, gitDir (absolute path), incomingRef: 'evolve-step<number>'} → {ok:true, number} | exit 1 {error:'no_such_step'|'step_abandoned'}
 *                                    CLI only (no route sets it, S15-R7): the controller's git dir and incoming ref, for the golive line
 *   step-event      stdin {number, fn: F1..F6|note, actor: runner|owner|controller, summary, textMd: string|null} → {ok:true, number} | exit 1 {error:'no_such_step'}
 *                                    summary: aggregates only (numbers, booleans, strings ≤ 80, number lists ≤ 500; at most 40 plain keys), else exit 2
 *   step-request    stdin {id, state: claimed|done|refused, reason? (≤ 300)} → {ok:true, id, state, fn, params, requestedBy} | exit 1 {error:'no_such_request'|'bad_transition'}
 *                                    pending → claimed | refused; claimed → done | refused (the answer carries requested_by, for an F1 request: the owner's id)
 *   step-train-runs stdin {base: 40-hex, n: 1..32} → {runs: [{id, purpose, strategyVersion, engineerSeconds, solved: (0|1)[]}]} | exit 1 {error:'task_sets_differ'}
 *                                    the first n train runs on that base that are `done`, of a full-set purpose and complete (as many results as their total),
 *                                    oldest first; engineerSeconds is the sum of the run's per-task seconds; `solved` is one 0/1 list in ONE fixed task order
 *                                    (by task id), the same for every run: no task id is ever returned (anti-gaming)
 *   step-requests-text stdin {missions: M-id[] (≤ 500)} → {texts: {<M-id>: text}}   the request text of each named improve mission whose change went live,
 *                                    cut to 20,000 characters, then redacted (secrets and e-mail shapes, trajectory/redact.ts scrubString; the cut comes first so the scan is bounded); any other id is left out
 *   step-notify     stdin {key, title (1..120), body (1..600)} → {ok:true, created, id}   an owner-only notification (the first approved administrator;
 *                                    category evolution, route /evolve?tab=steps); one per `key`: audited as evolve.step.notify, which is what dedupes it
 *   bench-start                     also takes step: {number, rulesSha256, batch: 'A'|'B'} and stamps the run in the same insert (S15-R2); a hash that is
 *                                    not the step's highest rules version is exit 1 {error:'bad_stamp'} and writes nothing
 *   bench-task-counts               also takes step: {number, batch: 'A'|'B', includeUnstamped (batch A only; true with B is exit 2)} (S15-R4, R10):
 *                                    the counts of the base's runs of that purpose stamped with the step and batch (plus, with includeUnstamped, its
 *                                    unstamped screen runs); then seconds is the engineer seconds of every run stamped with the step (any base, batch,
 *                                    state; each run the greater of its own and its results' sum), secondsToday those started in the UTC day, and
 *                                    running: [{id, startedAt, seconds, solved, total}] its stamped runs still running; without step the answer is step 13's
 *
 * Step 16 (the plan and its phases; migration 0076, S16-R1, R3, R4, R6). Strict JSON like step 15; a step 15 runner reads every answer (extra keys only):
 *   step-state                      also answers `ended` (the numbers of the closed or abandoned steps, also when no step governs), `planRequests` (the governing
 *                                    step's requests that carry a phase, any state, oldest first: {id, fn, phase, attempt, state, reason, at}), `phase` and
 *                                    `attempt` (null without a plan) on its pending and claimed requests, and `rules.frozenAt` (version 1's time); `rules.rules` is
 *                                    schema 1 or 2
 *   step-file       stdin {number, fn, params} → {ok:true, id} | {ok:true, existed:true} | exit 1 {error:'no_such_step'|'step_closed'|'busy'}
 *                                    files the plan's request as requested_by `runner`: `{fn, ...params}` must pass the contract's allow-list (contract words, integers
 *                                    and 40-hex only) and carry a phase and an attempt; the key (step, phase, attempt) makes it exactly-once (again: existed)
 *   step-pin        stdin {number, rules} → {ok:true, version, sha256, previous} | exit 1 {error:'no_such_step'|'step_closed'|'already_pinned'|'not_build'|'differs'|
 *                                    'rules_final'|'conflict'}   the runner's pool pin, the only writer of frozen_by `runner`: `rules` (schema 2, a build pool with
 *                                    the three pin fields) equals the version before except for those fields; its code pins are copied; one F1 event by the runner
 *   step-freeze                     also stores schema 2 rules (the `frozen` form: a build pool without a pin); `by: 'runner'` is refused (no_such_user) and
 *                                    a freeze after the runner's pin is rules_final; once a build start mark exists, rules whose pool differs are build_started
 *   step-event                      also takes fn `plan` (summary phase, attempt and mark from their lists); a mark written before answers {ok:true, number,
 *                                    existed:true}
 *   step-close                      also ends every pending or claimed request of the step as refused, reason `the step ended` (ruling A)
 *   bench-task-counts               batch A's unstamped runs count only if they started before version 1's freeze; without `step` the stamped runs are left out
 *
 * Texts from the runner and the agents are stored verbatim (never interpreted), cut to fixed lengths (see CAPS). Every write takes the
 * mission row lock first (`select … for update`) and merges into the row it read; state changes use system actions only.
 * Strings are cut on a code-point boundary (never between the halves of a surrogate pair); NUL and lone surrogates are refused (exit 2),
 * since Postgres cannot store either in text or jsonb.
 *
 * Host contract (ruling R24, implemented by the runner): the run loop, `axion-evolve approve` and `recover` hold ONE host lock, so `recover`
 * never fails a change an approve is deploying. Approve order: `approved <id>` (approvalDone) → Guard deploy --approve → `finish <id>`.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { makePool, tx, type Db, type Tx } from '../db.ts';
import { advisoryXactLock } from '../locks.ts';
import { createNotification } from '../notifications/routes.ts';
import { emit } from '../events/hooks.ts';
import { audit } from '../audit.ts';
import { transition, type MissionAction, type MissionStatus } from '../missions/machine.ts';
import { createMission } from '../missions/service.ts';
import { scrubString } from '../trajectory/redact.ts';
import { staffingStep } from '../missions/staffing-sim.ts';
import { readEffectiveHalt } from '../jobs/run-halts.ts';
import { normalizeName } from '../auth/names.ts';
import { readSettings, writeSettings, setPause, upsertChanges, writeRunnerStatus, revertRequests, recordRevert, revertMission, type ChangeRow,
  activeStrategy, listStrategies, seedStrategy, insertCandidate, decideStrategy, activateStrategy, startBenchRun, recordBenchResult, endBenchRun, cachedBenchRun,
  benchRunsToday, strategyEvidence, benchResultRuns, benchUsage, benchTaskCounts, listPopulation, setPopulationMember, recordSelection, raiseMargin, rejudgeStrategy } from '../evolve-loop/store.ts';
import { freezeRules, appendStepEvent, rulesSha256 } from '../evolve-loop/steps.ts';
import { SettingsIn, PauseReason } from '../evolve-loop/schemas.ts';
import { EVOLVE_OUTCOMES, EVOLVE_ORIGINS, EVOLVE_ATTACK_OUTCOMES, EVOLVE_PAUSE_REASON_MAX, STRATEGY_SLOT_MAX, BENCH_SPLITS, BENCH_PURPOSES, BENCH_RUN_STATES, EVOLVE_MARGIN, EVOLVE_VERDICTS, EVOLVE_OUTCOME_RULES,
  EVOLVE_OUTCOME_DEMOS, EVOLVE_REVERT_WHY, EVOLVE_CHAT_BOUNDS, EVOLVE_OUTCOME_BOUNDS, EVOLVE_REJUDGE_REASON_MAX, type EvolveRunnerStatus, type EvolveSettings, type EvolveRevertWhy, type StrategyBench } from '../../../shared/contracts/src/evolve-loop.ts';
import { parseStepRules, parseStepRequest, parseCodePins, withoutPin, canonicalJson, StepInputError, STEP_RULES_INVALID, STEP_NUMBER, STEP_TEXT_LIMITS, STEP_EVENT_FNS, STEP_ACTORS,
  STEP_BATCHES, STEP_RULE_RANGES, STEP_REQUEST_FNS, STEP_REQUEST_INVALID, STEP_PHASES, STEP_PLAN_MARKS, STEP_ATTEMPTS, STEP_PIN_FIELDS, STEP_OPEN_REQUESTS_MAX,
  type StepRules, type StepRules2, type StepEventFn, type StepActor } from '../../../shared/contracts/src/evolve-steps.ts';
import type { EvolveInfo, EvolveState, IdeaInfo } from '../../../web/src/data/types.ts';

const TENANT = 't-1';
const ACTOR = 'axion-evolve';
export const CAPS = { text: 4000, by: 40, lastEvent: 200, logTail: 200, missionText: 20_000, stdinBytes: 1_000_000,
  long: 12_000, medium: 8000, short: 80, path: 400, list: 500 } as const;
/** a change in flight: what `recover` fails after a runner restart */
const IN_FLIGHT: EvolveState[] = ['claimed', 'working', 'checking', 'deploying'];
/** what `progress` may set; the end states come only from `finish` (and `approved` sets deploying after the owner's yes) */
const PROGRESS_STATES = ['claimed', 'working', 'checking', 'deploying'] as const;
/** the change is over: progress and finish refuse (`queued`: requeued, waiting to be claimed again) */
const FINISHED: EvolveState[] = ['live', 'rejected', 'rolled_back', 'needs_owner', 'failed', 'noop', 'queued'];
/** ruling R23: a running mission whose last change ended like this is claimed again as a fresh change (never `live`, never in flight) */
const RECLAIMABLE: EvolveState[] = ['rejected', 'rolled_back', 'failed', 'needs_owner', 'queued'];
const HISTORY_TAIL = 5;
const FAILABLE: MissionStatus[] = ['planning', 'running', 'waiting_approval', 'verifying'];
const RECOVER_REASON = 'interrupted (runner restarted)';

export interface CliIo { pool: Db; stdin?: () => Promise<string>; now?: () => number }
export interface CliResult { code: 0 | 1 | 2; out: Record<string, unknown> }

class Refusal extends Error { constructor(public code: 1 | 2, public out: Record<string, unknown>) { super(String(out.error)); } }
const usage = (detail: string) => new Refusal(2, { error: 'usage', detail });
const badInput = (detail: string) => new Refusal(2, { error: 'bad_input', detail: detail.slice(0, 500) });
const refuse = (out: Record<string, unknown>) => new Refusal(1, out);

/** Cut to at most n UTF-16 units without splitting a surrogate pair (a lone half cannot be stored as JSON text). */
export function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  const code = s.charCodeAt(n - 1);
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? n - 1 : n);
}
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
export const storable = (s: string) => !s.includes('\u0000') && !LONE_SURROGATE.test(s);
const str = () => z.string().refine(storable, 'contains NUL or a lone surrogate (cannot be stored)');
const cut = (n: number) => str().transform((s) => clip(s, n));
const list = z.array(cut(CAPS.path)).transform((a) => a.slice(0, CAPS.list));
const sha = z.string().regex(/^[0-9a-f]{7,64}$/, 'a lowercase hex commit id');
/**
 * An ISO time exactly as toISOString writes it, in the years 1970..9999. Postgres timestamptz refuses some 4-digit years toISOString
 * writes (year 0 → 22008), and one such row would fail the whole sync batch, so the bound is checked here (the round trip refuses
 * impossible dates such as 02-30).
 */
const isoTime = z.string().regex(/^(?:19[7-9]\d|[2-9]\d{3})-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  .refine((s) => Date.parse(s) >= 0 && new Date(s).toISOString() === s, 'an ISO time in the years 1970..9999');
const attackCount = z.number().int().min(0).max(999);
/** Partial<EvolveInfo>, field for field (`satisfies` fails tsc when a key is missing or extra); unknown keys are refused. */
const EVOLVE_SHAPE = {
  state: z.enum(PROGRESS_STATES),
  attempt: z.number().int().min(0).max(99),
  updatedAt: z.string().max(40), // always replaced by the time of the write
  commit: sha, base: sha,
  filesChanged: list, hits: list,
  diffStat: cut(CAPS.medium), checks: cut(CAPS.medium), report: cut(CAPS.long),
  guard: z.object({ outcome: cut(CAPS.short), failedStep: cut(CAPS.short).optional(), reason: cut(CAPS.text).optional() }).strict(),
  injected: z.literal(true), // step 4.1 (F1): an injected demo run; strategy-evidence leaves the mission out
  // step 5 (S5-R12): the last attacked attempt's attack. Never in ATTEMPT_FIELDS (D3: an older image's strict `clear` enum would refuse it);
  // each attempt overwrites it
  // (counts bounded loosely: a void attack may report more files than the 3 allowed, and a refused write would stop the runner's attempt;
  // S5-R13: `attempt`, optional, is the attempt the attack belongs to)
  attack: z.object({ outcome: z.enum(EVOLVE_ATTACK_OUTCOMES), files: attackCount, found: attackCount, invalid: attackCount,
    attempt: z.number().int().min(1).max(3).optional() }).strict(),
  // step 6 (S6-P3): the outcome check's record of a live change. Written only by the `outcome` command (progress and finish refuse it: ProgressEvolve)
  outcome: z.object({
    verdict: z.enum(EVOLVE_VERDICTS), reason: cut(EVOLVE_OUTCOME_BOUNDS.reason), rule: z.enum(EVOLVE_OUTCOME_RULES).optional(), journey: str().max(EVOLVE_OUTCOME_BOUNDS.journey).optional(),
    // a number that is not finite reaches JSON as null (a ratio over a zero base): it is dropped, not refused, so the record is still written
    numbers: z.record(str().max(EVOLVE_OUTCOME_BOUNDS.numberKey), z.number().nullable()).refine((o) => Object.keys(o).length <= EVOLVE_OUTCOME_BOUNDS.numbers, 'too many numbers')
      .transform((o) => Object.fromEntries(Object.entries(o).filter((e): e is [string, number] => e[1] !== null))).optional(),
    personas: z.boolean().optional(), personasSkipped: z.literal('cap').optional(), demo: z.enum(EVOLVE_OUTCOME_DEMOS).optional(),
    revert: z.object({ mission: z.string().regex(/^M-\d{1,9}$/) }).strict().optional(), at: isoTime,
  }).strict(),
} satisfies Record<Exclude<keyof EvolveInfo, 'history'>, z.ZodType>; // history is the CLI's own (a re-claim), never input
const EvolvePatch = z.object(EVOLVE_SHAPE).partial().strict();
/** what `progress` and `finish` take: no outcome (the `outcome` command alone writes it, and only on a live change) */
const ProgressEvolve = EvolvePatch.omit({ outcome: true }).strict();
// `finish` sets the end state itself (the outcome decides); a given rejected/rolled_back state of a failed change is kept
const FinishEvolve = ProgressEvolve.extend({ state: z.enum(['claimed', 'working', 'checking', 'deploying', 'rejected', 'rolled_back', 'failed', 'live', 'needs_owner']).optional() }).strict();
type _Fits = [z.infer<typeof EvolvePatch>, z.infer<typeof ProgressEvolve>, z.infer<typeof FinishEvolve>] extends [Partial<EvolveInfo>, Partial<EvolveInfo>, Partial<EvolveInfo>] ? true : never;
const _fits: _Fits = true; void _fits;
const line = (n: number) => str().min(1).transform((s) => clip(s, n));
/** the change fields of one attempt; `progress` may remove them (`clear`) when the next attempt starts */
const ATTEMPT_FIELDS = ['commit', 'filesChanged', 'diffStat', 'report', 'checks', 'guard', 'hits'] as const satisfies readonly (keyof EvolveInfo)[];
const ProgressIn = z.object({ by: line(CAPS.by), text: line(CAPS.text), evolve: ProgressEvolve, clear: z.array(z.enum(ATTEMPT_FIELDS)).max(ATTEMPT_FIELDS.length).optional() }).strict();
const FinishIn = z.object({ outcome: z.enum(['completed', 'failed', 'needs_owner', 'requeue', 'noop']), text: line(CAPS.text), evolve: FinishEvolve }).strict();
type Patch = Partial<EvolveInfo>;

async function readJson<T>(io: CliIo, schema: z.ZodType<T>): Promise<T> {
  const raw = io.stdin ? await io.stdin() : '';
  if (Buffer.byteLength(raw) > CAPS.stdinBytes) throw badInput(`stdin is larger than ${CAPS.stdinBytes} bytes`);
  let v: unknown;
  try { v = JSON.parse(raw); } catch { throw badInput('stdin is not one JSON object'); }
  const r = schema.safeParse(v);
  if (!r.success) throw badInput(r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
  return r.data;
}

const missionId = (argv: string[], cmd: string) => {
  const id = argv[1];
  if (!id) throw usage(`${cmd} <mission id>`);
  if (!/^M-\d{1,9}$/.test(id)) throw usage(`not a mission id: ${id.slice(0, 40)}`);
  return id;
};

/** The mission row with its current revision, owner and the revision's author, locked (`for update` of the mission row). */
async function lockMission(c: Tx, id: string) {
  return (await c.query(
    `select m.*, r.kind, r.title, r.text, r.criteria, r.created_by, u.role as owner_role, u.status as owner_status, u.name as owner_name, cb.role as editor_role, cb.status as editor_status
       from missions m
       join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
       join users u on u.id = m.owner_id
       left join users cb on cb.id = r.created_by
      where m.id = $1 and m.tenant_id = $2 and m.deleted_at is null
      for update of m`, [id, TENANT])).rows[0] as Record<string, any> | undefined;
}
type Row = Record<string, any>;

/** Merge one progress line into the locked row: staffing log (bounded tail), evolve, summary, lastEvent; the status may change in the same write. */
async function write(c: Tx, r: Row, o: { by: string; text: string; evolve: Patch; fresh?: boolean; clear?: readonly string[]; status?: MissionStatus; extra?: Record<string, unknown>; now: number }) {
  const p = (r.presentation ?? {}) as Record<string, any>;
  const before: Record<string, unknown> = { ...(o.fresh ? {} : p.evolve ?? {}) };
  for (const k of o.clear ?? []) delete before[k];
  const evolve = { attempt: 0, ...before, ...o.evolve, updatedAt: new Date(o.now).toISOString() } as EvolveInfo;
  const st = (p.staffing ?? { stage: 'working', joined: 0, plan: [], log: [] }) as { stage?: string; joined?: number; log?: unknown[] };
  const log = [...(st.log ?? []), { at: o.now, by: o.by, text: o.text }].slice(-CAPS.logTail);
  const lastEvent = clip(o.text.split('\n')[0], CAPS.lastEvent);
  const pres = { evolve, staffing: { ...st, log }, summary: o.text, summaryAt: o.now, lastEvent, lastEventAt: o.now, ...(o.extra ?? {}) };
  const u = await c.query(`update missions set presentation = presentation || $2::jsonb, status=$3, row_version=row_version+1, updated_at=now()
      where id=$1 and row_version=$4 and status=$5 returning id`, [r.id, JSON.stringify(pres), o.status ?? r.status, r.row_version, r.status]);
  if (!u.rowCount) throw refuse({ error: 'conflict' }); // cannot happen under the row lock; never a silent overwrite
  await emit(c, { tenantId: r.tenant_id, type: 'staffing.progressed', subject: r.id, missionId: r.id, actor: ACTOR, actorKind: 'system',
    payload: { simulated: false, stage: String(st.stage ?? 'working'), joined: Number(st.joined ?? 0), agentId: o.by, text: lastEvent, evolve: true } });
  return evolve;
}

/** System actions, in order, from the locked status (machine.ts decides every edge). */
function plan(from: MissionStatus, actions: MissionAction[]) {
  const steps: [MissionStatus, MissionAction, MissionStatus][] = [];
  let s = from;
  for (const a of actions) { const to = transition(s, a); steps.push([s, a, to]); s = to; }
  return { to: s, steps };
}
/** One audit row and one mission.stateChanged {from,to,action,by} per step; an ended mission ends its open run. */
async function recordSteps(c: Tx, r: Row, steps: [MissionStatus, MissionAction, MissionStatus][], correlationId: string) {
  for (const [from, action, to] of steps) {
    await audit(c, { tenantId: r.tenant_id, actor: ACTOR, action: `mission.${action}`, subject: r.id, result: 'ok', correlationId, detail: { from, to } });
    await emit(c, { tenantId: r.tenant_id, type: 'mission.stateChanged', subject: r.id, missionId: r.id, actor: ACTOR, actorKind: 'system', correlationId, payload: { from, to, action, by: 'system' } });
  }
  const last = steps.at(-1)?.[2];
  if (last === 'completed' || last === 'failed') await c.query(`update mission_runs set ended_at=now(), status=$2 where mission_id=$1 and ended_at is null`, [r.id, last]);
}

/** progress/finish: the mission must still be the runner's running change. Anything else stops that change (exit 1, nothing written). */
function assertRunningChange(r: Row | undefined): asserts r is Row {
  if (!r) throw refuse({ error: 'no_such_mission' });
  if (r.kind !== 'improve') throw refuse({ error: 'not_improve' });
  if (r.status !== 'running') throw refuse({ error: 'mission_not_running', status: r.status });
  const e = r.presentation?.evolve as EvolveInfo | undefined;
  if (!e) throw refuse({ error: 'not_claimed' });
  if (FINISHED.includes(e.state)) throw refuse({ error: 'change_finished', state: e.state });
}

/** The run halt, then the Settings › Evolution pause; also the settings (for `next`). An unreadable settings row throws (fails closed). */
async function haltState(db: Db | Tx): Promise<{ out: { halted: false } | { halted: true; reason: string }; settings: EvolveSettings }> {
  // the newest row of global, then class `evolution`, decides; an unreadable row counts as a halt (fails closed). No run row can have
  // an empty target (table check), so runId '' adds nothing.
  const h = await readEffectiveHalt(db, TENANT, { runId: '', taskClass: 'evolution' });
  const settings = await readSettings(db, TENANT);
  if (h.halted) return { out: { halted: true, reason: h.reason ?? 'halted' }, settings };
  if (settings.paused) {
    const name = settings.updatedBy ? (await db.query('select name from users where tenant_id=$1 and id=$2', [TENANT, settings.updatedBy])).rows[0]?.name as string | undefined : undefined;
    return { out: { halted: true, reason: `paused in Settings › Evolution by ${name ?? 'an administrator'}: ${settings.pauseReason ?? 'no reason given'}` }, settings };
  }
  return { out: { halted: false }, settings };
}
const halted = async (db: Db | Tx) => (await haltState(db)).out;

/** The mission `next` claims ($1 tenant, $2 RECLAIMABLE, $3 ideas on): reverts first, then owner requests, then ideas, oldest first. Shared with `claimable`. */
const CLAIM_SQL = `select m.id from missions m
         join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
         join users u on u.id = m.owner_id
         join users cb on cb.id = r.created_by
        where m.tenant_id = $1 and m.deleted_at is null and m.status = 'running' and r.kind = 'improve'
          and u.role = 'admin' and u.status = 'approved' and cb.role = 'admin' and cb.status = 'approved'
          and (not (m.presentation ? 'evolve') or m.presentation->'evolve'->>'state' = any($2::text[]))
          and m.presentation->'staffing'->>'stage' = 'working'
          and ($3::boolean or coalesce(m.presentation->>'origin', 'owner') <> 'idea')
        and (not $4::boolean or m.presentation->>'origin' = 'revert')
        order by case m.presentation->>'origin' when 'revert' then 0 when 'idea' then 2 else 1 end, m.created_at, m.id
        limit 1`;

async function next(argv: string[], io: CliIo) {
  // step 6 (ruling T4b-C7): `next --revert-only` claims a revert mission or nothing (the runner's day-cap tick: a revert is exempt from the cap)
  const rest = argv.slice(1);
  if (rest.length > 1 || (rest.length === 1 && rest[0] !== '--revert-only')) throw usage('next takes only --revert-only');
  const revertOnly = rest[0] === '--revert-only';
  const now = io.now?.() ?? Date.now();
  return tx(io.pool, async (c) => {
    const { out: h, settings } = await haltState(c);
    if (h.halted) return { mission: null, ...h };
    // reverts first, then owner requests, then ideas (G5), oldest first; idea missions wait while ideas are off.
    // A row another runner holds is skipped, and every clause is checked again on the locked row
    const cand = (await c.query(`${CLAIM_SQL} for update of m skip locked`, [TENANT, RECLAIMABLE, settings.ideasEnabled, revertOnly])).rows[0];
    if (!cand) return { mission: null };
    const r = await lockMission(c, cand.id);
    const p = r?.presentation ?? {};
    const prev = p.evolve as EvolveInfo | undefined;
    if (!r || r.status !== 'running' || r.kind !== 'improve' || r.owner_role !== 'admin' || r.owner_status !== 'approved' || r.editor_role !== 'admin'
      || r.editor_status !== 'approved' || (prev && !RECLAIMABLE.includes(prev.state)) || p.staffing?.stage !== 'working'
      || (!settings.ideasEnabled && p.origin === 'idea') || (revertOnly && p.origin !== 'revert')) return { mission: null };
    // a fresh change: the previous one (if any) is kept, without its own history, in a bounded tail
    const history = prev ? [...(prev.history ?? []), (({ history: _h, ...rest }) => rest)(prev)].slice(-HISTORY_TAIL) : undefined;
    await write(c, r, { by: ACTOR, text: prev ? `The runner picked up this mission again (the previous change ended ${prev.state}).` : 'The runner picked up this change.',
      evolve: { state: 'claimed', attempt: 1, ...(history ? { history } : {}) }, fresh: true, now });
    // origin lives at the top level of presentation (never in evolve, which a claim rebuilds); none = the owner's request
    return { mission: { id: r.id as string, title: r.title as string, text: r.text as string,
      criteria: ((r.criteria ?? []) as { text: string }[]).map((x) => String(x.text)), owner: r.owner_name as string,
      origin: typeof p.origin === 'string' ? p.origin : 'owner', ...(p.idea ? { idea: p.idea as IdeaInfo } : {}), ...(p.revertOf ? { revertOf: p.revertOf as { mission: string; commit: string } } : {}) } };
  });
}

async function progress(argv: string[], io: CliIo) {
  const id = missionId(argv, 'progress');
  const b = await readJson(io, ProgressIn);
  return tx(io.pool, async (c) => {
    const r = await lockMission(c, id);
    assertRunningChange(r);
    const e = await write(c, r, { by: b.by, text: b.text, evolve: b.evolve, clear: b.clear, now: io.now?.() ?? Date.now() });
    return { ok: true, id, state: e.state };
  });
}

async function finish(argv: string[], io: CliIo) {
  const id = missionId(argv, 'finish');
  const b = await readJson(io, FinishIn);
  return tx(io.pool, async (c) => {
    const r = await lockMission(c, id);
    assertRunningChange(r);
    // requeue (e.g. Claude 1's usage limit): no state action, the mission stays running and `next` claims it again; noop: nothing to change
    const state: EvolveState = b.outcome === 'completed' ? 'live' : b.outcome === 'noop' ? 'noop' : b.outcome === 'requeue' ? 'queued' : b.outcome === 'needs_owner' ? 'needs_owner'
      : b.evolve.state === 'rejected' || b.evolve.state === 'rolled_back' ? b.evolve.state : 'failed';
    const actions: MissionAction[] = b.outcome === 'completed' || b.outcome === 'noop' ? ['verify', 'complete'] : b.outcome === 'requeue' ? []
      : b.outcome === 'needs_owner' ? ['requestApproval'] : ['fail'];
    const { to, steps } = plan(r.status, actions);
    await write(c, r, { by: ACTOR, text: b.text, evolve: { ...b.evolve, state }, status: to, extra: to === 'completed' ? { progress: 100 } : undefined, now: io.now?.() ?? Date.now() });
    await recordSteps(c, r, steps, `evolve-${id}`);
    return { ok: true, id, status: to, state };
  });
}

async function approved(argv: string[], io: CliIo) {
  const id = missionId(argv, 'approved');
  return tx(io.pool, async (c) => {
    const r = await lockMission(c, id);
    if (!r) throw refuse({ error: 'no_such_mission' });
    if (r.kind !== 'improve') throw refuse({ error: 'not_improve' });
    if (r.status !== 'waiting_approval') throw refuse({ error: 'mission_not_waiting', status: r.status });
    const e = r.presentation?.evolve as EvolveInfo | undefined;
    if (e?.state !== 'needs_owner') throw refuse({ error: 'not_needs_owner', state: e?.state ?? null });
    const { to, steps } = plan(r.status, ['approvalDone']);
    await write(c, r, { by: ACTOR, text: 'The owner approved the change; it is being deployed.', evolve: { state: 'deploying' }, status: to, now: io.now?.() ?? Date.now() });
    await recordSteps(c, r, steps, `evolve-${id}`);
    return { ok: true, id, status: to, state: 'deploying' };
  });
}

async function recover(io: CliIo) {
  const ids = (await io.pool.query(`select id from missions where tenant_id=$1 and deleted_at is null and presentation->'evolve'->>'state' = any($2::text[]) order by created_at, id`,
    [TENANT, IN_FLIGHT])).rows.map((x) => x.id as string);
  const recovered: string[] = [];
  for (const id of ids) {
    // one transaction per mission: never a second mission row lock after an event was written
    const done = await tx(io.pool, async (c) => {
      const r = await lockMission(c, id);
      if (!r || !IN_FLIGHT.includes(r.presentation?.evolve?.state)) return false;
      // a paused or canceled mission has no `fail` edge: its change is marked failed and its status is left as it is
      const { to, steps } = FAILABLE.includes(r.status) ? plan(r.status, ['fail']) : { to: r.status as MissionStatus, steps: [] };
      await write(c, r, { by: ACTOR, text: RECOVER_REASON, evolve: { state: 'failed' }, status: to, now: io.now?.() ?? Date.now() });
      await recordSteps(c, r, steps, `evolve-${id}`);
      return true;
    });
    if (done) recovered.push(id);
  }
  return { recovered };
}

function flag(argv: string[], name: string) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

/** The API's staffing simulation never hears of a mission this CLI files: take its steps here, one transaction each, no delay.
 * A failed step still names the mission that now exists (exit 1, staffing_unfinished with its id). */
async function staffToEnd(io: CliIo, id: string) {
  try {
    for (let i = 0; i < 64 && await tx(io.pool, (c) => staffingStep(c, id)); i++) { /* next step */ }
  } catch (e) {
    throw refuse({ error: 'staffing_unfinished', id, code: String((e as { code?: unknown })?.code ?? (e as Error)?.name ?? 'ERROR') });
  }
  const r = (await io.pool.query('select status, presentation from missions where id=$1', [id])).rows[0];
  if (r?.status !== 'running' || r?.presentation?.staffing?.stage !== 'working') throw refuse({ error: 'staffing_unfinished', id, status: r?.status });
}

async function file(argv: string[], io: CliIo) {
  if (argv.includes('--origin')) {
    const origin = flag(argv, '--origin');
    if (origin === 'idea') return fileIdea(io);
    if (origin === 'revert') return fileRevert(argv, io);
    throw usage('file --origin idea | file --origin revert --of <mission id> --commit <40-hex> (--by <user id> | --by-system evolve-outcome [--why broken|slower|console|chat|demo])');
  }
  const owner = flag(argv, '--owner'), text = flag(argv, '--text');
  if (!owner || text === undefined) throw usage('file --owner <user name> --text <mission text>');
  if (!text.trim()) throw usage('the mission text is empty');
  if (!storable(text)) throw badInput('the mission text contains NUL or a lone surrogate');
  if (text.length > CAPS.missionText) throw badInput(`the mission text is longer than ${CAPS.missionText} characters`);
  const u = (await io.pool.query('select id, name, role, status from users where tenant_id=$1 and name_key=$2', [TENANT, normalizeName(owner).key])).rows[0];
  if (!u) throw refuse({ error: 'no_such_owner' });
  if (u.role !== 'admin' || u.status !== 'approved') throw refuse({ error: 'owner_not_admin' });
  const id = await tx(io.pool, (c) => createMission(c, { tenantId: TENANT, owner: { id: u.id, name: u.name }, text, files: [], shared: false, improve: true,
    actor: 'claude-code', actorKind: 'system', correlationId: `evolve-file-${Date.now()}`, presentation: { filedBy: 'claude-code' } }));
  await staffToEnd(io, id);
  return { id };
}

// ---- evolution step 3: ideas, reverts, settings, the scorecard sync

/** The GM's idea (Task 6 pins the host copy in evolve/runner/ideas.ts against this). */
export const IDEA_LIMITS = {
  title: { min: 8, max: 120 }, goal: { min: 20, max: 600 }, check: { min: 10, max: 400 }, why: { max: 400 },
  area: { min: 1, max: 8, entryMax: 120, pattern: '^[A-Za-z0-9_.\\/@+-]+$' },
} as const;
const AREA_RE = new RegExp(IDEA_LIMITS.area.pattern);
/** An idea's area entry: the charset above and evolve/guard/classify.ts `isCanonicalPath` (no leading `/` or `./`, no empty, `.` or `..` segment). */
export function isCanonicalArea(p: string): boolean {
  if (p.length > IDEA_LIMITS.area.entryMax || !AREA_RE.test(p) || p.startsWith('/') || p.startsWith('./')) return false;
  return p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}
const L = IDEA_LIMITS;
const IdeaIn = z.object({
  title: str().min(L.title.min).max(L.title.max), goal: str().min(L.goal.min).max(L.goal.max), check: str().min(L.check.min).max(L.check.max),
  area: z.array(z.string().refine(isCanonicalArea, 'a canonical repo path (letters, digits and _ . / @ + -)')).min(L.area.min).max(L.area.max),
  why: str().max(L.why.max),
}).strict() satisfies z.ZodType<IdeaInfo>;
const IDEA_BYLINE = { actor: 'gm', log: 'GM proposed this improvement from AXION\'s own signals (an idea, not an owner request).', lastEvent: 'Proposed by GM (idea)' };
const NOTE = 'set from the host by Claude Code';

/** The first approved administrator (oldest account): the owner of an idea, and the default `--by`. */
async function firstAdmin(db: Db) {
  const u = (await db.query(`select id, name from users where tenant_id=$1 and role='admin' and status='approved' order by created_at, id limit 1`, [TENANT])).rows[0];
  if (!u) throw refuse({ error: 'no_admin' });
  return u as { id: string; name: string };
}

async function fileIdea(io: CliIo) {
  const idea = await readJson(io, IdeaIn);
  const u = await firstAdmin(io.pool);
  const text = `${idea.goal}\n\nHow success is checked: ${idea.check}\nArea: ${idea.area.join(', ')}\nWhy (from AXION's own signals): ${idea.why}`;
  // the owner is also the revision's author (next requires an administrator's revision); the timeline and the audit name the GM
  const id = await tx(io.pool, (c) => createMission(c, { tenantId: TENANT, owner: { id: u.id, name: u.name }, text, files: [], shared: false, improve: true,
    actor: 'gm', actorKind: 'system', correlationId: `evolve-idea-${Date.now()}`, presentation: { origin: 'idea', idea, filedBy: 'gm' },
    title: idea.title, criteria: [{ text: idea.check, done: false }], byline: IDEA_BYLINE }));
  await staffToEnd(io, id);
  return { id };
}

class RevertExists extends Error {}
/** S6-R14: the one system requester the CLI accepts for a revert (`--by-system`) */
const SYSTEM_REQUESTER = 'evolve-outcome';
/** what the outcome check found, in the words of the revert mission's text (never a person) */
const WHY_TEXT: Record<EvolveRevertWhy, string> = {
  broken: 'a page that worked before no longer works',
  slower: 'a page that loaded fast before is now clearly slower',
  console: 'new browser errors appeared on a page',
  chat: 'the answers in the chat got clearly worse',
  demo: 'it is the planted change of an outcome demo, which exists to be reverted',
};
async function fileRevert(argv: string[], io: CliIo) {
  const of = flag(argv, '--of'), commit = flag(argv, '--commit'), by = flag(argv, '--by');
  const USAGE = 'file --origin revert --of <mission id> --commit <40-hex> (--by <user id> | --by-system evolve-outcome [--why broken|slower|console|chat|demo])';
  const system = argv.includes('--by-system');
  if (!of || !commit || (!by && !system)) throw usage(USAGE);
  if (system && (argv.includes('--by') || flag(argv, '--by-system') !== SYSTEM_REQUESTER)) throw usage(`--by-system takes only ${SYSTEM_REQUESTER}, and never together with --by`);
  let why: EvolveRevertWhy | undefined;
  if (argv.includes('--why')) {
    const w = flag(argv, '--why');
    if (!system || !EVOLVE_REVERT_WHY.includes(w as EvolveRevertWhy)) throw usage(`--why takes ${EVOLVE_REVERT_WHY.join('|')} and only with --by-system`);
    why = w as EvolveRevertWhy;
  }
  if (!/^M-\d{1,9}$/.test(of)) throw usage(`not a mission id: ${of.slice(0, 40)}`);
  if (!/^[0-9a-f]{40}$/.test(commit)) throw usage('--commit must be a full 40-hex commit id');
  let u: { id: string; name: string };
  if (system) u = await firstAdmin(io.pool);
  else {
    if (by!.length > 120 || !storable(by!)) throw usage('--by must be a user id');
    const v = (await io.pool.query('select id, name, role, status from users where tenant_id=$1 and id=$2', [TENANT, by])).rows[0];
    if (!v) throw refuse({ error: 'no_such_owner' });
    if (v.role !== 'admin' || v.status !== 'approved') throw refuse({ error: 'owner_not_admin' });
    u = v;
  }
  let id: string;
  try {
    id = await tx(io.pool, async (c) => {
      const r = await lockMission(c, of);
      const e = r?.presentation?.evolve as EvolveInfo | undefined;
      if (!r || r.kind !== 'improve' || e?.state !== 'live' || e.commit !== commit || r.presentation?.origin === 'revert') throw refuse({ error: 'not_live' });
      const text = system
        ? `Undo change ${commit.slice(0, 12)} of ${of} ("${r.title}"): the outcome check measured it after it went live and found that ${why ? WHY_TEXT[why] : 'it is worse than the code before it'}. The runner reverts that commit on top of the live code; the revert goes through the same checks.`
        : `Undo change ${commit.slice(0, 12)} of ${of} ("${r.title}"): ${u.name} gave it a thumbs-down. The runner reverts that commit on top of the live code; the revert goes through the same checks.`;
      const nid = await createMission(c, { tenantId: TENANT, owner: { id: u.id, name: u.name }, text, files: [], shared: false, improve: true,
        actor: ACTOR, actorKind: 'system', correlationId: `evolve-revert-${of}`,
        presentation: { origin: 'revert', revertOf: { mission: of, commit }, filedBy: system ? SYSTEM_REQUESTER : 'thumbs-down' }, title: clip(`Revert: ${r.title}`, 160) });
      // at most one revert per commit: a second request rolls this whole transaction back (the mission above included)
      if (await recordRevert(c, TENANT, { commit, ofMission: of, missionId: nid, by: system ? SYSTEM_REQUESTER : u.id }) === 'exists') throw new RevertExists();
      if (system) await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.revert.outcome', subject: nid, result: 'ok', correlationId: `evolve-revert-${of}`, detail: { of, commit, ...(why ? { why } : {}) } });
      return nid;
    });
  } catch (e) {
    if (e instanceof RevertExists) throw refuse({ error: 'revert_exists', id: await revertMission(io.pool, TENANT, commit) });
    throw e;
  }
  await staffToEnd(io, id);
  return { id };
}

/** `--by <admin username>` (an approved administrator, else exit 2) or, without it, the first approved administrator. */
async function settingsAdmin(argv: string[], io: CliIo) {
  if (!argv.includes('--by')) return firstAdmin(io.pool);
  const name = flag(argv, '--by');
  if (!name) throw usage('--by <admin username>');
  const u = (await io.pool.query('select id, name, role, status from users where tenant_id=$1 and name_key=$2', [TENANT, normalizeName(name).key])).rows[0];
  if (!u || u.role !== 'admin' || u.status !== 'approved') throw new Refusal(2, { error: 'by_not_admin' });
  return u as { id: string; name: string };
}

const PauseStdin = z.object({ reason: PauseReason.refine(storable, 'contains NUL or a lone surrogate (cannot be stored)') }).strict();

/** settings-pause / settings-resume: exactly what the Settings › Evolution button does (setPause + audit evolve.pause|resume), as that admin. */
async function settingsPause(argv: string[], io: CliIo, paused: boolean) {
  const reason = paused ? (await readJson(io, PauseStdin)).reason : null;
  const u = await settingsAdmin(argv, io);
  await tx(io.pool, async (c) => {
    await setPause(c, TENANT, paused, reason, u.id);
    await audit(c, { tenantId: TENANT, actor: u.id, action: paused ? 'evolve.pause' : 'evolve.resume', subject: 'evolve', result: 'ok', correlationId: `evolve-host-${Date.now()}`,
      detail: paused ? { reason, note: NOTE } : { note: NOTE } });
  });
  return { ok: true, settings: await readSettings(io.pool, TENANT) };
}

/** settings-set: the same patch and checks as PUT /evolve/settings (never the pause), as that admin. */
async function settingsSet(argv: string[], io: CliIo) {
  const patch = await readJson(io, SettingsIn);
  const u = await settingsAdmin(argv, io);
  await tx(io.pool, async (c) => {
    await writeSettings(c, TENANT, patch, u.id);
    await audit(c, { tenantId: TENANT, actor: u.id, action: 'evolve.settings', subject: 'evolve', result: 'ok', correlationId: `evolve-host-${Date.now()}`, detail: { ...patch, note: NOTE } });
  });
  return { ok: true, settings: await readSettings(io.pool, TENANT) };
}

async function config(io: CliIo) {
  const s = await readSettings(io.pool, TENANT);
  // queuedIdeas: the idea missions `next` could claim (S3-R12 m2: one whose staffing did not finish, a filing that stopped
  // partway, is not counted: it would stop every later idea round while `next` cannot claim it)
  const queued = (await io.pool.query(`select count(*)::int as n from missions m
      join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
     where m.tenant_id = $1 and m.deleted_at is null and m.status = 'running' and r.kind = 'improve' and m.presentation->>'origin' = 'idea'
       and (not (m.presentation ? 'evolve') or m.presentation->'evolve'->>'state' = 'queued')
       and m.presentation->'staffing'->>'stage' = 'working'`, [TENANT])).rows[0].n as number;
  // readSettings gives the defaults with updatedAt null when no row exists (a stored row always has its time)
  // step 7 (C6): `population: true` tells the runner these commands exist (it runs the step 4 cycle unchanged against an image without it);
  // step 8: `sequential: true` tells it this image takes repeat/rejudge runs, runs/means and strategy-rejudge (with population alone it fails closed)
  // step 13: `screening: true` tells it this image takes the `screen` purpose and answers bench-task-counts (without it the runner never screens)
  // step 15: `steps: true` tells it this image has the step-* commands and the stamp of bench-start (without it the runner never touches a step)
  return { settings: s.updatedAt === null ? null : s, revertRequests: await revertRequests(io.pool, TENANT, 5), queuedIdeas: queued, population: true, sequential: true, screening: true, steps: true };
}

/** What the GM's idea call may see (C1): run halts and the improve missions' titles and states; no mission text, no member data. */
async function signals(io: CliIo) {
  const halts = (await io.pool.query('select scope, target, halted, reason, created_at from run_halts where tenant_id=$1 order by id desc limit 5', [TENANT])).rows
    .map((h) => ({ scope: h.scope as string, target: h.target as string, halted: h.halted as boolean, reason: clip(String(h.reason), EVOLVE_PAUSE_REASON_MAX), at: new Date(h.created_at).toISOString() }));
  const missions = (await io.pool.query(`select m.id, r.title, m.presentation->>'origin' as origin, m.presentation->'evolve'->>'state' as state, m.status, m.updated_at,
        m.presentation->'revertOf'->>'mission' as revert_mission, m.presentation->'revertOf'->>'commit' as revert_commit
      from missions m join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
     where m.tenant_id = $1 and m.deleted_at is null and r.kind = 'improve'
     order by m.updated_at desc, m.id desc limit 30`, [TENANT])).rows
    .map((m) => ({ id: m.id as string, title: clip(String(m.title), 120), origin: (m.origin ?? 'owner') as string, state: (m.state ?? null) as string | null,
      status: m.status as string, updatedAt: new Date(m.updated_at).toISOString(),
      ...(m.revert_mission !== null && m.revert_commit !== null ? { revertOf: { mission: m.revert_mission as string, commit: m.revert_commit as string } } : {}) }));
  return { halts, missions };
}

const int4 = z.number().int().min(0).max(2 ** 31 - 1);
const ChangeRowIn = z.object({
  commit: z.string().regex(/^[0-9a-f]{40}$/), at: isoTime, outcome: z.enum(EVOLVE_OUTCOMES),
  failedStep: cut(CAPS.short).optional(), mission: z.string().max(40).regex(/^M-\d+$/).optional(), origin: z.enum(EVOLVE_ORIGINS).optional(),
  testsPassed: int4.optional(), rollbackSeconds: int4.optional(), reason: cut(300).optional(),
  strategyVersion: z.number().int().min(1).max(999_999_999).optional(), // step 4 (P4): from the runner-history claim line
}).strict() satisfies z.ZodType<ChangeRow>;
/** a UTC day as the runner's chat series writes it (YYYY-MM-DD, a real date) */
const chatDay = z.string().regex(/^\d{4}-\d\d-\d\d$/).refine((d) => { const t = Date.parse(`${d}T00:00:00.000Z`); return Number.isFinite(t) && new Date(t).toISOString().startsWith(d); }, 'a real date');
const chatCount = z.number().int().min(0).max(999);
const RunnerIn = z.object({
  at: isoTime, paused: cut(EVOLVE_PAUSE_REASON_MAX).nullable(), quotaUntil: isoTime.nullable(), streak: int4, changesToday: int4,
  limits: z.object({ changesPerDay: int4, wallMinutes: int4, engineerMinutes: int4, rollbacksToPause: int4, ideasEnabled: z.boolean() }).strict(),
  blockedAreas: list, lastIdeaAt: isoTime.nullable(),
  // step 5: the 7-day attack counts; optional, so an older runner's status is still accepted
  attacks: z.object({ survived: int4, defect: int4, invalid: int4, error: int4, sinceDays: z.literal(7) }).strict().optional(),
  // step 6: the 7-day outcome counts and the daily chat check (strict and bounded: a text over EVOLVE_CHAT_BOUNDS is refused, so the runner clips first)
  outcomes: z.object({ kept: int4, reverted: int4, error: int4, skipped: int4, sinceDays: z.literal(7) }).strict().optional(),
  chat: z.object({
    series: z.array(z.object({ day: chatDay, score: z.number().min(0).max(5).nullable(), failed: chatCount }).strict()).max(EVOLVE_CHAT_BOUNDS.series),
    last: z.object({
      at: isoTime, score: z.number().min(0).max(5).nullable(), failed: chatCount,
      answers: z.array(z.object({ persona: str().min(1).max(EVOLVE_CHAT_BOUNDS.persona), turn: z.number().int().min(1).max(3), question: str().max(EVOLVE_CHAT_BOUNDS.question),
        answer: str().max(EVOLVE_CHAT_BOUNDS.answer), score: z.number().min(1).max(5).nullable(), failed: z.boolean(), why: str().max(EVOLVE_CHAT_BOUNDS.why) }).strict()).max(EVOLVE_CHAT_BOUNDS.answers),
    }).strict().nullable(),
  }).strict().optional(),
}).strict() satisfies z.ZodType<EvolveRunnerStatus>;
const SyncIn = z.object({ changes: z.array(z.unknown()).max(500), runner: RunnerIn }).strict();

/** The runner's scorecard rows and status, in one transaction. A bad row is skipped and counted; the batch never fails on one. */
async function sync(io: CliIo) {
  const b = await readJson(io, SyncIn);
  const rows: ChangeRow[] = [];
  let skipped = 0;
  for (const x of b.changes) {
    const r = ChangeRowIn.safeParse(x);
    if (r.success) rows.push(r.data); else skipped++;
  }
  const upserted = await tx(io.pool, async (c) => {
    const n = await upsertChanges(c, TENANT, rows);
    await writeRunnerStatus(c, TENANT, b.runner);
    return n;
  });
  return { ok: true, upserted, skipped };
}

// ---- evolution step 4: the strategy, the replay benchmark, the proposer's evidence, claimable

/** S4-R11: manual bench runs per UTC day (`bench-start` refuses a third). */
export const MANUAL_BENCH_PER_DAY = 2;
/** S4-R11: the active strategy's cached scores are reused for at most this many days. */
export const BENCH_CACHE_DAYS = 7;
const version = z.number().int().min(1).max(999_999_999);
const slot = cut(STRATEGY_SLOT_MAX);
const runId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'a run id (letters, digits, _ and -; at most 64)');
const benchBase = z.string().regex(/^[0-9a-f]{40}$/, 'a full 40-hex commit id');
const SeedIn = z.object({ engineerGuidance: slot, ideaGuidance: slot }).strict();
const CandidateIn = z.object({ parentVersion: version, engineerGuidance: slot, ideaGuidance: slot, rationale: cut(STRATEGY_SLOT_MAX) }).strict();
const count = z.number().int().min(0).max(100_000);
/** step 8: a mean solved count over 1..3 runs (a multiple of 1/6, not an integer) */
const mean = z.number().min(0).max(100_000);
const BenchIn = z.object({
  benchBase, trainSolved: count, trainTotal: count, holdoutSolved: count.nullable(), holdoutTotal: count.nullable(),
  engineerSeconds: z.number().int().min(0).max(2 ** 31 - 1), runIds: z.array(runId).max(8), againstVersion: version.optional(),
  // step 8 (the sequential rule): the candidate's train runs, its mean, and the active's mean
  runs: z.number().int().min(1).max(3).optional(), meanSolved: mean.optional(), againstMean: mean.optional(),
}).strict() satisfies z.ZodType<StrategyBench>;
// step 7 (S7-R8): a promotion names the version the bench compared the candidate with (`bench.againstVersion`)
const DecideIn = z.object({ version, state: z.enum(['active', 'refused']), reason: line(600), bench: BenchIn.nullable() }).strict()
  .refine((b) => b.state !== 'active' || b.bench?.againstVersion !== undefined, { message: 'a promotion needs bench.againstVersion', path: ['bench', 'againstVersion'] });
const ActivateIn = z.object({ version, by: z.string().min(1).max(80).refine(storable).optional() }).strict();
const stepNumber = z.number().int().min(STEP_NUMBER.min).max(STEP_NUMBER.max);
// step 15 (S15-R2): the stamp of a step's run, written in the insert; the DB trigger holds the hash to the step's highest rules version
const BenchStartIn = z.object({ id: runId, strategyVersion: version, split: z.enum(BENCH_SPLITS), benchBase, purpose: z.enum(BENCH_PURPOSES),
  step: z.object({ number: stepNumber, rulesSha256: z.string().regex(/^[0-9a-f]{64}$/, 'a sha256'), batch: z.enum(STEP_BATCHES) }).strict().optional() }).strict();
const BenchResultIn = z.object({
  runId, taskId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/, 'a task id'), solved: z.boolean(), failedStep: cut(CAPS.short).nullable(),
  engineerSeconds: z.number().int().min(0).max(2 ** 31 - 1), filesChanged: z.number().int().min(0).max(100_000),
}).strict();
const BenchEndIn = z.object({ runId, state: z.enum(BENCH_RUN_STATES).exclude(['running']), solved: count, total: count, engineerSeconds: z.number().int().min(0).max(2 ** 31 - 1) }).strict()
  .refine((b) => b.solved <= b.total, 'solved is more than total');
const CachedIn = z.object({ strategyVersion: version, split: z.enum(BENCH_SPLITS), benchBase, maxAgeDays: z.number().int().min(1).max(BENCH_CACHE_DAYS).optional() }).strict();
const PurposeIn = z.object({ purpose: z.enum(BENCH_PURPOSES) }).strict();
// step 7: the population commands
const frac = z.number().min(0).max(1);
/** a text of 1..n characters that is refused (not cut) when longer: the runner clips first, as for the chat texts */
const plain = (n: number) => z.string().min(1).max(n).refine(storable, 'contains NUL or a lone surrogate (cannot be stored)');
const ResultsIn = z.object({ strategyVersion: version, benchBase, split: z.literal('train') }).strict();
const UsageIn = z.object({ benchBase }).strict();
// step 15 (S15-R4, R10): `step` counts by step and batch (the stamped runs; batch A may add the unstamped screen runs on the base) and answers secondsToday
const TaskCountsIn = z.object({ benchBase, purpose: z.enum(BENCH_PURPOSES),
  step: z.object({ number: stepNumber, batch: z.enum(STEP_BATCHES), includeUnstamped: z.boolean() }).strict()
    .refine((s) => s.batch === 'A' || !s.includeUnstamped, { message: 'batch B never counts unstamped runs', path: ['includeUnstamped'] }).optional() }).strict();
const PopulationSetIn = z.object({
  benchBase, version, inPool: z.boolean(), reason: plain(300), fitness: frac.optional(), novelty: frac.optional(), trainSolved: count.optional(), trainTotal: count.optional(),
  engineerSeconds: z.number().int().min(0).max(2 ** 31 - 1).optional(),
  runs: z.number().int().min(1).max(1000).optional(), meanSolved: mean.optional(), // step 8
}).strict().refine((b) => b.trainSolved === undefined || b.trainTotal === undefined || b.trainSolved <= b.trainTotal, 'trainSolved is more than trainTotal')
  .refine((b) => b.meanSolved === undefined || b.trainTotal === undefined || b.meanSolved <= b.trainTotal, 'meanSolved is more than trainTotal');
const SelectionIn = z.object({
  id: runId, benchBase, cycleId: plain(80), seed: plain(80),
  weights: z.array(z.object({ version, fitness: frac.nullable(), novelty: frac, weight: z.number().min(0).max(1000) }).strict()).max(5), chosenVersion: version,
  neighbours: z.array(version).max(2),
}).strict();
// step 8 (S8-R10): the re-judge's write; the reason is refused (not cut) when longer, as population-set's
const RejudgeIn = z.object({
  version, benchBase, againstVersion: version, outcome: z.enum(['active', 'refused']), reason: plain(EVOLVE_REJUDGE_REASON_MAX), bench: BenchIn,
}).strict();
const MarginIn = z.object({ benchBase, raiseTo: z.number().int().min(EVOLVE_MARGIN.min).max(EVOLVE_MARGIN.max).optional(), flips: z.number().int().min(0).max(1000).optional() }).strict();
const EvidenceIn = z.object({
  since: z.string().max(40).refine((x) => Number.isFinite(Date.parse(x)), 'an ISO time'),
  excludeMissions: z.array(z.string().regex(/^M-\d{1,9}$/)).max(CAPS.list), limit: z.number().int().min(1).max(30).optional(),
}).strict();

async function claimable(io: CliIo) {
  const { out: h, settings } = await haltState(io.pool);
  if (h.halted) return { claimable: false, ...h };
  const r = (await io.pool.query(CLAIM_SQL, [TENANT, RECLAIMABLE, settings.ideasEnabled, false])).rows[0];
  return { claimable: !!r };
}

async function strategySeed(io: CliIo) {
  const b = await readJson(io, SeedIn);
  return { ok: true, seeded: await tx(io.pool, (c) => seedStrategy(c, TENANT, b)) };
}

async function strategyCandidate(io: CliIo) {
  const b = await readJson(io, CandidateIn);
  const v = await tx(io.pool, (c) => insertCandidate(c, TENANT, { ...b, proposedBy: 'gm' }));
  if (v === null) throw refuse({ error: 'no_such_parent' });
  return { version: v };
}

async function strategyDecide(io: CliIo) {
  const b = await readJson(io, DecideIn);
  return tx(io.pool, async (c) => {
    const r = await decideStrategy(c, TENANT, { ...b, againstVersion: b.bench?.againstVersion, now: io.now?.() ?? Date.now() });
    if (r.kind === 'refused') throw refuse({ error: r.error, reason: r.reason });
    await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.strategy.decide', subject: `strategy-v${b.version}`, result: 'ok', correlationId: `evolve-strategy-${b.version}`,
      detail: { state: r.state, retired: r.retired, bench: b.bench } });
    return { ok: true, version: b.version, state: r.state, retired: r.retired };
  });
}

/** Step 8 (S8-R10): the one re-judge of a pool member; audited with the member's previous state and decision reason (a promotion overwrites them). */
async function strategyRejudge(io: CliIo) {
  const b = await readJson(io, RejudgeIn);
  return tx(io.pool, async (c) => {
    const r = await rejudgeStrategy(c, TENANT, { ...b, now: io.now?.() ?? Date.now() });
    if (r.kind === 'refused') throw refuse({ error: r.error, reason: r.reason });
    await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.strategy.rejudge', subject: `strategy-v${b.version}`, result: 'ok', correlationId: `evolve-rejudge-${b.version}`,
      detail: { outcome: r.outcome, retired: r.retired, previousState: r.previous.state, previousReason: r.previous.decisionReason, bench: b.bench } });
    return { ok: true, version: b.version, outcome: r.outcome, retired: r.retired };
  });
}

async function strategyActivate(io: CliIo) {
  const b = await readJson(io, ActivateIn);
  const u = await settingsAdmin(b.by === undefined ? [] : ['--by', b.by], io);
  return tx(io.pool, async (c) => {
    const r = await activateStrategy(c, TENANT, b.version, u);
    if (r.kind !== 'ok') throw refuse({ error: r.kind === 'unknown' ? 'no_such_strategy' : r.kind === 'busy' ? 'bench_running' : r.kind });
    await audit(c, { tenantId: TENANT, actor: u.id, action: 'evolve.strategy.activate', subject: `strategy-v${b.version}`, result: 'ok', correlationId: `evolve-host-${Date.now()}`,
      detail: { version: b.version, retired: r.retired, note: NOTE } });
    return { ok: true, strategy: r.strategy, retired: r.retired };
  });
}

async function benchStart(io: CliIo) {
  const b = await readJson(io, BenchStartIn);
  return tx(io.pool, async (c) => {
    if (b.purpose === 'manual') {
      // one manual run at a time decides the count (the runner holds its host lock anyway)
      await advisoryXactLock(c, 'evolve-bench-manual:' + TENANT);
      const n = await benchRunsToday(c, TENANT, 'manual', io.now?.() ?? Date.now());
      if (n >= MANUAL_BENCH_PER_DAY) throw refuse({ error: 'cap', count: n });
    }
    const r = await startBenchRun(c, TENANT, b);
    if (r === 'exists') throw refuse({ error: 'run_exists' });
    if (r === 'no_strategy') throw refuse({ error: 'no_such_strategy' });
    return { ok: true, id: b.id };
  }).catch((e) => {
    // step 15: the stamp trigger's refusal (a hash that is not the step's highest rules version); its text names no id
    if ((e as { code?: unknown })?.code === 'P0001' && /^evolve_bench_runs: a stamp/.test(String((e as Error).message))) throw refuse({ error: 'bad_stamp' });
    throw e;
  });
}

const runRefusal = (r: 'ok' | 'no_run' | 'not_running') => { if (r !== 'ok') throw refuse({ error: r === 'no_run' ? 'no_such_run' : 'run_not_running' }); return { ok: true }; };
async function benchResult(io: CliIo) {
  const b = await readJson(io, BenchResultIn);
  return runRefusal(await tx(io.pool, (c) => recordBenchResult(c, TENANT, b)));
}
async function benchEnd(io: CliIo) {
  const b = await readJson(io, BenchEndIn);
  return runRefusal(await tx(io.pool, (c) => endBenchRun(c, TENANT, b)));
}
async function benchCached(io: CliIo) {
  const b = await readJson(io, CachedIn);
  return { run: await cachedBenchRun(io.pool, TENANT, { ...b, maxAgeDays: b.maxAgeDays ?? BENCH_CACHE_DAYS, now: io.now?.() ?? Date.now() }) };
}
async function benchCountToday(io: CliIo) {
  const b = await readJson(io, PurposeIn);
  return { count: await benchRunsToday(io.pool, TENANT, b.purpose, io.now?.() ?? Date.now()) };
}
async function evidence(io: CliIo) {
  const b = await readJson(io, EvidenceIn);
  return { missions: await strategyEvidence(io.pool, TENANT, { since: new Date(b.since).toISOString(), exclude: b.excludeMissions, limit: b.limit ?? 30 }) };
}

// ---- evolution step 7: the population

async function benchResults(io: CliIo) {
  const b = await readJson(io, ResultsIn);
  return { runs: await benchResultRuns(io.pool, TENANT, b) };
}
async function benchUsageCmd(io: CliIo) {
  const b = await readJson(io, UsageIn);
  return benchUsage(io.pool, TENANT, { benchBase: b.benchBase, now: io.now?.() ?? Date.now() });
}
async function benchTaskCountsCmd(io: CliIo) {
  const b = await readJson(io, TaskCountsIn);
  return b.step ? benchTaskCounts(io.pool, TENANT, b, io.now?.() ?? Date.now()) : benchTaskCounts(io.pool, TENANT, b);
}
async function populationList(io: CliIo) {
  const b = await readJson(io, UsageIn);
  return { members: await listPopulation(io.pool, TENANT, b.benchBase) };
}
async function populationSet(io: CliIo) {
  const b = await readJson(io, PopulationSetIn);
  const r = await tx(io.pool, (c) => setPopulationMember(c, TENANT, b));
  if (r !== 'ok') throw refuse({ error: r });
  return { ok: true };
}
async function selectionRecord(io: CliIo) {
  const b = await readJson(io, SelectionIn);
  const r = await tx(io.pool, (c) => recordSelection(c, TENANT, b));
  if (r !== 'ok') throw refuse({ error: r });
  return { ok: true };
}
async function benchMargin(io: CliIo) {
  const b = await readJson(io, MarginIn);
  return tx(io.pool, (c) => raiseMargin(c, TENANT, b.benchBase, b));
}

// ---- evolution step 6: the outcome record of a live change, the chat alert

const OutcomeIn = z.object({ commit: sha, outcome: EVOLVE_SHAPE.outcome }).strict();
const ChatAlertIn = z.object({ at: isoTime, score: z.number().min(0).max(5).nullable(), failed: z.number().int().min(0).max(999) }).strict();

/** S6-P3: `evolve.outcome` of a live mission, only for its current commit. `progress` and `finish` refuse a finished change, so this is the one door. */
async function outcome(argv: string[], io: CliIo) {
  const id = missionId(argv, 'outcome');
  const b = await readJson(io, OutcomeIn);
  return tx(io.pool, async (c) => {
    const r = await lockMission(c, id);
    if (!r) throw refuse({ error: 'no_such_mission' });
    if (r.kind !== 'improve') throw refuse({ error: 'not_improve' });
    const e = r.presentation?.evolve as EvolveInfo | undefined;
    if (e?.state !== 'live' || e.commit !== b.commit) throw refuse({ error: 'not_live' });
    const o = b.outcome;
    await write(c, r, { by: ACTOR, text: clip(`Outcome check: ${o.verdict}${o.rule ? ` (${o.rule})` : ''}${o.reason ? `. ${o.reason}` : ''}`, CAPS.text), evolve: { outcome: o }, now: io.now?.() ?? Date.now() });
    return { ok: true, id };
  });
}

/** S6-P10: the runner cannot write notifications. One admins-only warning per `at`; the alert is audited as the runner, and that row is what dedupes. */
async function chatAlert(io: CliIo) {
  const b = await readJson(io, ChatAlertIn);
  return tx(io.pool, async (c) => {
    await advisoryXactLock(c, 'evolve-chat-alert:' + TENANT);
    const seen = (await c.query(`select detail->>'notification' as id from audit_events where tenant_id = $1 and action = 'evolve.chat.alert' and subject = $2 limit 1`, [TENANT, b.at])).rows[0];
    if (seen) return { ok: true, created: false, id: (seen.id ?? null) as string | null };
    const score = b.score === null ? 'The judge could not score the answers' : `The chat scored ${b.score.toFixed(1)} out of 5`;
    const id = await createNotification(c, { tenantId: TENANT, severity: 'warning', category: 'evolution', adminsOnly: true, route: '/evolve', title: 'Chat quality needs a look',
      body: `${score} in the daily chat check (${b.at.slice(0, 16).replace('T', ' ')} UTC), and ${b.failed} answer${b.failed === 1 ? '' : 's'} failed. The chat check only reports: it never reverts a change. Open Evolution to read the answers.` });
    await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.chat.alert', subject: b.at, result: 'ok', correlationId: `evolve-chat-alert-${b.at}`, detail: { score: b.score, failed: b.failed, notification: id } });
    return { ok: true, created: true, id };
  });
}

// ---- evolution step 15: the step tables (0075), the F3 calibration's runs, the F2 request texts, the owner notification

/** A contract refusal as exit 2 with its fixed text and its schema path (never a key or value of the input). */
function contract<T>(f: () => T): T {
  try { return f(); } catch (e) {
    if (e instanceof StepInputError) throw badInput(`${e.message} (${e.field})`);
    throw e;
  }
}
const StepCreateIn = z.object({
  number: stepNumber, title: str().min(1).max(STEP_TEXT_LIMITS.title), goal: str().min(1).max(STEP_TEXT_LIMITS.goal), designMd: str().min(1).max(STEP_TEXT_LIMITS.designMd),
}).strict();
const StepFreezeIn = z.object({ number: stepNumber, rules: z.unknown(), codePins: z.unknown(), by: z.string().min(1).max(120).refine(storable, 'not a user id').optional() }).strict();
const StepPublishIn = z.object({
  number: stepNumber, designMd: str().min(1).max(STEP_TEXT_LIMITS.designMd), title: str().min(1).max(STEP_TEXT_LIMITS.title).optional(), goal: str().min(1).max(STEP_TEXT_LIMITS.goal).optional(),
}).strict();
/** the golive path: absolute, plain characters, no `.` or `..` segment (it is only ever shown as text in the controller's line, S15-R7) */
const GOLIVE_DIR = /^\/[A-Za-z0-9_.@+-]+(\/[A-Za-z0-9_.@+-]+)*$/;
const StepGoliveIn = z.object({ number: stepNumber, gitDir: z.string().max(200).regex(GOLIVE_DIR, 'an absolute path').refine((d) => d.split('/').every((x) => x !== '.' && x !== '..'), 'an absolute path'), incomingRef: z.string().max(40) }).strict()
  .refine((b) => b.incomingRef === `evolve-step${b.number}`, { message: 'evolve-step<number>', path: ['incomingRef'] });
const StepEventIn = z.object({
  number: stepNumber, fn: z.enum(STEP_EVENT_FNS), actor: z.enum(STEP_ACTORS), summary: z.unknown(), textMd: str().max(STEP_TEXT_LIMITS.textMd).nullable(),
}).strict();
const StepCloseIn = z.object({ number: stepNumber, outcome: z.enum(['closed', 'abandoned']) }).strict();
const StepRequestIn = z.object({ id: z.string().min(1).max(80).refine(storable, 'not a request id'), state: z.enum(['claimed', 'done', 'refused']), reason: plain(STEP_TEXT_LIMITS.reason).optional() }).strict();
const TrainRunsIn = z.object({ base: benchBase, n: z.number().int().min(1).max(STEP_RULE_RANGES.trainRuns[1]) }).strict();
const RequestsTextIn = z.object({ missions: z.array(z.string().regex(/^M-\d{1,9}$/)).max(CAPS.list) }).strict();
const NotifyIn = z.object({ key: z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/, 'a key'), title: plain(120), body: plain(600) }).strict();
// review M10: `since` is a strict ISO-8601 UTC time with milliseconds (as the runner's wrapper checks; another form is bad input, exit 2)
const StepEventsIn = z.object({ number: stepNumber, kind: z.enum(STEP_EVENT_FNS).optional(), since: isoTime.optional() }).strict();
/** step-events answers at most this many events (newest first) */
const STEP_EVENTS_MAX = 500;
/** step 16: the name of the runner's pool pin (`frozen_by`, S16-R3): written by `step-pin` only; and the fixed reason of a request that a step's end refused (ruling A) */
const STEP_RUNNER_ACTOR = 'runner';
const STEP_ENDED_REASON = 'the step ended';
const StepFileIn = z.object({ number: stepNumber, fn: z.enum(STEP_REQUEST_FNS), params: z.unknown() }).strict();
const StepPinIn = z.object({ number: stepNumber, rules: z.unknown() }).strict();
const isRecord = (x: unknown): x is Record<string, unknown> => Object.prototype.toString.call(x) === '[object Object]';

const isoOf = (v: unknown) => new Date(v as string).toISOString();

async function stepState(io: CliIo) {
  // step 16 (S16-R4): the numbers of the steps that ended (closed or abandoned), so the runner removes their trial roots; answered even when no step governs
  const ended = (await io.pool.query(`select number from evolve_steps where tenant_id = $1 and state in ('closed', 'abandoned') order by number`, [TENANT])).rows.map((x) => x.number as number);
  // review I1: the governing step is the newest frozen one, else the newest draft; a newer draft never displaces a frozen step
  const s = (await io.pool.query(`select number, state, title, goal, design_md, design_state, golive from evolve_steps where tenant_id = $1 and state in ('draft', 'frozen')
      order by (state = 'frozen') desc, number desc limit 1`, [TENANT])).rows[0];
  if (!s) return { step: null, rules: null, requests: [], claimed: [], ended, planRequests: [] };
  // another draft whose design waits for the runner's scrub: published like the governing step's, but it governs nothing
  const d = (await io.pool.query(`select number, title, goal, design_md, design_state from evolve_steps where tenant_id = $1 and state = 'draft' and design_state = 'pending-scrub'
      and number <> $2 order by number desc limit 1`, [TENANT, s.number])).rows[0];
  // frozenAt is version 1's (the freeze: what bounds batch A's unstamped runs, S16-R6), not the highest version's
  const r = (await io.pool.query(`select r.version, r.rules, r.rules_sha256, r.code_pins,
        (select v1.frozen_at from evolve_step_rules v1 where v1.tenant_id = r.tenant_id and v1.step_number = r.step_number and v1.version = 1) as first_at
      from evolve_step_rules r where r.tenant_id = $1 and r.step_number = $2 order by r.version desc limit 1`, [TENANT, s.number])).rows[0];
  const q = (await io.pool.query(`select id, fn, params, requested_by, created_at, phase, attempt from evolve_step_requests where tenant_id = $1 and step_number = $2 and state = 'pending'
      order by created_at, id`, [TENANT, s.number])).rows;
  // ruling R9: the claimed requests (a claim sets updated_at), so the runner can refuse one a restart left behind; no params, no reason
  const cl = (await io.pool.query(`select id, fn, updated_at, phase, attempt from evolve_step_requests where tenant_id = $1 and step_number = $2 and state = 'claimed'
      order by updated_at, id`, [TENANT, s.number])).rows;
  // step 16 (S16-R1): every request of the plan (it carries a phase), in any state, so the runner works out a phase's state; at most 5 phases x 3 attempts
  const pl = (await io.pool.query(`select id, fn, phase, attempt, state, reason, created_at from evolve_step_requests where tenant_id = $1 and step_number = $2 and phase is not null
      order by created_at, id`, [TENANT, s.number])).rows;
  return {
    step: { number: s.number as number, state: s.state as string, title: s.title as string, goal: s.goal as string, designMd: (s.design_md ?? null) as string | null,
      designState: s.design_state as string, golive: (s.golive ?? null) as Record<string, unknown> | null },
    rules: r ? { version: r.version as number, rules: r.rules as StepRules | StepRules2, sha256: r.rules_sha256 as string, codePins: r.code_pins as Record<string, string>, frozenAt: isoOf(r.first_at) } : null,
    requests: q.map((x) => ({ id: x.id as string, fn: x.fn as string, params: x.params as Record<string, unknown>, requestedBy: x.requested_by as string, at: isoOf(x.created_at),
      phase: (x.phase ?? null) as string | null, attempt: (x.attempt ?? null) as number | null })),
    claimed: cl.map((x) => ({ id: x.id as string, fn: x.fn as string, claimedAt: isoOf(x.updated_at), phase: (x.phase ?? null) as string | null, attempt: (x.attempt ?? null) as number | null })),
    ended,
    planRequests: pl.map((x) => ({ id: x.id as string, fn: x.fn as string, phase: x.phase as string, attempt: x.attempt as number, state: x.state as string,
      reason: (x.reason ?? null) as string | null, at: isoOf(x.created_at) })),
    ...(d ? { pendingDraft: { number: d.number as number, title: d.title as string, goal: d.goal as string, designMd: (d.design_md ?? null) as string | null, designState: d.design_state as string } } : {}),
  };
}

/** Read only (the F4 model-review cap, F6's default --since): a step's events, newest first, at most STEP_EVENTS_MAX; summaries only, never a text body. */
async function stepEvents(io: CliIo) {
  const b = await readJson(io, StepEventsIn);
  if (!(await io.pool.query(`select 1 from evolve_steps where tenant_id = $1 and number = $2`, [TENANT, b.number])).rowCount) throw refuse({ error: 'no_such_step' });
  const since = b.since === undefined ? null : new Date(b.since).toISOString();
  const rows = (await io.pool.query(`select id::text as id, fn, actor, at, summary from evolve_step_events
      where tenant_id = $1 and step_number = $2 and ($3::text is null or fn = $3) and ($4::timestamptz is null or at >= $4::timestamptz)
      order by at desc, id desc limit $5`, [TENANT, b.number, b.kind ?? null, since, STEP_EVENTS_MAX])).rows;
  const first = (await io.pool.query(`select min(at) as at from evolve_step_events where tenant_id = $1 and step_number = $2`, [TENANT, b.number])).rows[0];
  return {
    events: rows.map((r) => ({ id: r.id as string, kind: r.fn as string, at: isoOf(r.at), actor: r.actor as string, summary: r.summary as Record<string, unknown> })),
    firstAt: first?.at ? isoOf(first.at) : null,
  };
}

async function stepCreate(io: CliIo) {
  const b = await readJson(io, StepCreateIn);
  return tx(io.pool, async (c) => {
    // ruling R7: the runner command scrubbed the text locally first, so the draft is stored published (only the site's PUT stores pending-scrub)
    const r = await c.query(`insert into evolve_steps (tenant_id, number, title, goal, design_md, design_state) values ($1, $2, $3, $4, $5, 'published') on conflict (tenant_id, number) do nothing`,
      [TENANT, b.number, b.title, b.goal, b.designMd]);
    if (r.rowCount !== 1) throw refuse({ error: 'step_exists' });
    await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.step.create', subject: `step-${b.number}`, result: 'ok', correlationId: `evolve-step-${b.number}`, detail: { number: b.number, designChars: b.designMd.length } });
    return { ok: true, number: b.number };
  });
}

/** A refusal of the step triggers (0075) or a version raced by another freeze, as the CLI's fixed refusal; anything else is rethrown. */
function stepDbRefusal(e: unknown): never {
  const err = e as { code?: string; message?: string };
  if (err.code === 'P0001' && /^evolve_step_rules: a bench run already carries/.test(err.message ?? '')) throw refuse({ error: 'rules_final' });
  if ((err.code === 'P0001' && /^evolve_(steps|step_rules):/.test(err.message ?? '')) || err.code === '23505') throw refuse({ error: 'conflict' });
  throw e;
}

async function stepFreeze(io: CliIo) {
  const b = await readJson(io, StepFreezeIn);
  // step 16 (S16-R1, R3): schema 2 is stored too, in the `frozen` form (a build pool carries no pin; the runner's pool pin is `step-pin`'s alone)
  const rules = contract(() => parseStepRules(b.rules));
  if (b.by === STEP_RUNNER_ACTOR) throw refuse({ error: 'no_such_user' }); // the name is the pin's alone (frozen_by 'runner', S16-R3): never a user, never taken here
  const pins = contract(() => parseCodePins(b.codePins)); // empty or malformed pins: exit 2, nothing written (a version is immutable)
  let by: string;
  if (b.by === undefined) by = (await firstAdmin(io.pool)).id;
  else {
    const u = (await io.pool.query('select id, role, status from users where tenant_id = $1 and id = $2', [TENANT, b.by])).rows[0];
    if (!u) throw refuse({ error: 'no_such_user' });
    if (u.role !== 'admin' || u.status !== 'approved') throw refuse({ error: 'user_not_admin' });
    by = u.id as string;
  }
  try {
    return await tx(io.pool, async (c) => {
      // after the runner's pool pin the rules are final, whatever else holds (the DB trigger says the same)
      await c.query(`select 1 from evolve_steps where tenant_id = $1 and number = $2 for update`, [TENANT, b.number]);
      if ((await c.query(`select 1 from evolve_step_rules where tenant_id = $1 and step_number = $2 and frozen_by = $3 limit 1`, [TENANT, b.number, STEP_RUNNER_ACTOR])).rowCount) throw refuse({ error: 'rules_final' });
      // the actor of the F1 event: the owner when the freeze serves the owner's site request (`by` given), else the controller
      const r = await freezeRules(c, TENANT, b.number, rules as StepRules, by, pins, b.by === undefined ? 'controller' : 'owner');
      // final review I-3: build_started = the build has started and these rules change its pool (freezeRules checks it under the step's lock)
      if (r.kind !== 'ok') throw refuse({ error: { unknown: 'no_such_step', closed: 'step_closed', pending: 'design_pending', unchanged: 'unchanged', building: 'build_started' }[r.kind] });
      await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.step.freeze', subject: `step-${b.number}`, result: 'ok', correlationId: `evolve-step-${b.number}`,
        detail: { number: b.number, version: r.version, rulesSha256: r.sha256, by, pins: Object.keys(pins).length } });
      return { ok: true, version: r.version, sha256: r.sha256, previous: r.previous };
    });
  } catch (e) { if (e instanceof Refusal) throw e; return stepDbRefusal(e); }
}

async function stepPublish(io: CliIo) {
  const b = await readJson(io, StepPublishIn);
  return tx(io.pool, async (c) => {
    const s = (await c.query(`select design_state from evolve_steps where tenant_id = $1 and number = $2 for update`, [TENANT, b.number])).rows[0];
    if (!s) throw refuse({ error: 'no_such_step' });
    if (s.design_state !== 'pending-scrub') throw refuse({ error: 'not_pending' });
    await c.query(`update evolve_steps set design_md = $3, title = coalesce($4, title), goal = coalesce($5, goal), design_state = 'published', updated_at = now() where tenant_id = $1 and number = $2`,
      [TENANT, b.number, b.designMd, b.title ?? null, b.goal ?? null]);
    await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.step.publish', subject: `step-${b.number}`, result: 'ok', correlationId: `evolve-step-${b.number}`, detail: { number: b.number, designChars: b.designMd.length } });
    return { ok: true, number: b.number };
  });
}

/** Review I1: the controller ends a step (forward only: frozen → closed, draft or frozen → abandoned), with one note event of aggregates and an audit row. */
async function stepClose(io: CliIo) {
  const b = await readJson(io, StepCloseIn);
  try {
    return await tx(io.pool, async (c) => {
      const s = (await c.query(`select state from evolve_steps where tenant_id = $1 and number = $2 for update`, [TENANT, b.number])).rows[0];
      if (!s) throw refuse({ error: 'no_such_step' });
      const from = s.state as string;
      if (!(from === 'frozen' || (from === 'draft' && b.outcome === 'abandoned'))) throw refuse({ error: 'bad_transition' });
      await c.query(`update evolve_steps set state = $3, updated_at = now() where tenant_id = $1 and number = $2`, [TENANT, b.number, b.outcome]);
      // step 16 (ruling A): what waited for the runner never will: every pending or claimed request of the step ends refused, in the same transaction
      await c.query(`update evolve_step_requests set state = 'refused', reason = $3, updated_at = now() where tenant_id = $1 and step_number = $2 and state in ('pending', 'claimed')`,
        [TENANT, b.number, STEP_ENDED_REASON]);
      await appendStepEvent(c, TENANT, b.number, { fn: 'note', actor: 'controller', summary: { state: b.outcome, from }, textMd: null });
      await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.step.close', subject: `step-${b.number}`, result: 'ok', correlationId: `evolve-step-${b.number}`, detail: { number: b.number, from, to: b.outcome } });
      return { ok: true, number: b.number, state: b.outcome, from };
    });
  } catch (e) { if (e instanceof Refusal) throw e; return stepDbRefusal(e); }
}

async function stepGolive(io: CliIo) {
  const b = await readJson(io, StepGoliveIn);
  return tx(io.pool, async (c) => {
    const s = (await c.query(`select state from evolve_steps where tenant_id = $1 and number = $2 for update`, [TENANT, b.number])).rows[0];
    if (!s) throw refuse({ error: 'no_such_step' });
    if (s.state === 'abandoned') throw refuse({ error: 'step_abandoned' });
    await c.query(`update evolve_steps set golive = $3::jsonb, updated_at = now() where tenant_id = $1 and number = $2`, [TENANT, b.number, JSON.stringify({ gitDir: b.gitDir, incomingRef: b.incomingRef })]);
    await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.step.golive', subject: `step-${b.number}`, result: 'ok', correlationId: `evolve-step-${b.number}`, detail: { number: b.number, incomingRef: b.incomingRef } });
    return { ok: true, number: b.number };
  });
}

/** A `plan` event's summary (S16-R1): a mark, a phase and an attempt, each from its fixed list when present (the unique key reads them as text); the rest is the aggregates check. */
function planSummary(x: unknown): void {
  const bad = () => badInput(`The step event summary is not valid. (summary)`);
  if (!isRecord(x)) return; // the aggregates check (appendStepEvent) refuses it with its own text
  if ('mark' in x && !(STEP_PLAN_MARKS as readonly unknown[]).includes(x.mark)) throw bad();
  if ('phase' in x && !(STEP_PHASES as readonly unknown[]).includes(x.phase)) throw bad();
  if ('attempt' in x && !(typeof x.attempt === 'number' && Number.isInteger(x.attempt) && x.attempt >= STEP_ATTEMPTS.min && x.attempt <= STEP_ATTEMPTS.max)) throw bad();
}

async function stepEvent(io: CliIo) {
  const b = await readJson(io, StepEventIn);
  if (b.fn === 'plan') planSummary(b.summary);
  return tx(io.pool, async (c) => {
    if (!(await c.query(`select 1 from evolve_steps where tenant_id = $1 and number = $2`, [TENANT, b.number])).rowCount) throw refuse({ error: 'no_such_step' });
    await c.query('savepoint step_event'); // a unique violation aborts the transaction: the savepoint keeps it usable for the idempotent answer
    try { await appendStepEvent(c, TENANT, b.number, { fn: b.fn as StepEventFn, actor: b.actor as StepActor, summary: b.summary, textMd: b.textMd }); } catch (e) {
      if (e instanceof StepInputError) throw badInput(`${e.message} (${e.field})`); // the summary is checked before the insert: aggregates only
      // step 16: a plan mark is written once (phase, attempt, mark): the same mark again is the answer "already there", not an error
      if (b.fn === 'plan' && (e as { code?: string }).code === '23505') { await c.query('rollback to savepoint step_event'); return { ok: true, number: b.number, existed: true }; }
      throw e;
    }
    return { ok: true, number: b.number };
  });
}

/** The requests' forward moves: a pending one is claimed or refused, a claimed one is done or refused (never back, never from done or refused). */
const REQUEST_MOVES: Record<string, string[]> = { pending: ['claimed', 'refused'], claimed: ['done', 'refused'] };
async function stepRequest(io: CliIo) {
  const b = await readJson(io, StepRequestIn);
  return tx(io.pool, async (c) => {
    const r = (await c.query(`select state, fn, params, requested_by from evolve_step_requests where tenant_id = $1 and id = $2 for update`, [TENANT, b.id])).rows[0];
    if (!r) throw refuse({ error: 'no_such_request' });
    if (!(REQUEST_MOVES[r.state as string] ?? []).includes(b.state)) throw refuse({ error: 'bad_transition' });
    await c.query(`update evolve_step_requests set state = $3, reason = $4, updated_at = now() where tenant_id = $1 and id = $2`, [TENANT, b.id, b.state, b.reason ?? null]);
    return { ok: true, id: b.id, state: b.state, fn: r.fn as string, params: r.params as Record<string, unknown>, requestedBy: r.requested_by as string };
  });
}

/**
 * Step 16 (S16-R1, R4): the plan files a phase's request as the runner. The input is the request as the contract allows it (fn and typed params: contract words,
 * integers and 40-hex only) and it must name a phase and an attempt: the unique key (step, phase, attempt) makes the filing exactly-once across restarts, and the
 * same key again answers {ok: true, existed: true}. A request without a phase is the owner's, never filed here. Refusals: no_such_step, step_closed, busy.
 */
async function stepFile(io: CliIo) {
  const b = await readJson(io, StepFileIn);
  if (!isRecord(b.params) || 'fn' in b.params) throw badInput(`${STEP_REQUEST_INVALID} (params)`);
  const req = contract(() => parseStepRequest({ ...b.params as Record<string, unknown>, fn: b.fn }));
  const { fn, ...rest } = req;
  const key = rest as { phase?: string; attempt?: number };
  if (typeof key.phase !== 'string' || typeof key.attempt !== 'number') throw badInput(`${STEP_REQUEST_INVALID} (phase)`);
  return tx(io.pool, async (c) => {
    const s = (await c.query(`select state from evolve_steps where tenant_id = $1 and number = $2 for update`, [TENANT, b.number])).rows[0];
    if (!s) throw refuse({ error: 'no_such_step' });
    if ((await c.query(`select 1 from evolve_step_requests where tenant_id = $1 and step_number = $2 and phase = $3 and attempt = $4`, [TENANT, b.number, key.phase, key.attempt])).rowCount) return { ok: true, existed: true };
    if (s.state === 'closed' || s.state === 'abandoned') throw refuse({ error: 'step_closed' });
    const open = Number((await c.query(`select count(*) as n from evolve_step_requests where tenant_id = $1 and step_number = $2 and state in ('pending', 'claimed')`, [TENANT, b.number])).rows[0].n);
    if (open >= STEP_OPEN_REQUESTS_MAX) throw refuse({ error: 'busy' });
    const id = randomUUID();
    // on conflict (the unique key, if another filing won the race): nothing is written and the answer is the same as above
    const r = await c.query(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by, phase, attempt) values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
      on conflict do nothing`, [id, TENANT, b.number, fn, JSON.stringify(rest), STEP_RUNNER_ACTOR, key.phase, key.attempt]);
    return r.rowCount === 1 ? { ok: true, id } : { ok: true, existed: true };
  });
}

/**
 * Step 16 (S16-R3): the runner's pool pin, the only writer of `frozen_by 'runner'`. The next rules version equals the version before it except for the three pin
 * fields of a build pool (checked here on the canonical JSON and again by the DB trigger); its code pins are the previous version's (a pin is not a code change).
 * Refusals: no_such_step, step_closed, already_pinned (a runner version exists), not_build (the previous version is not a build pool without pins), differs
 * (anything else changed), rules_final (a bench run carries the step). A pin that is not schema 2 with a build pool and all three pins is exit 2.
 */
async function stepPin(io: CliIo) {
  const b = await readJson(io, StepPinIn);
  const rules = contract(() => { const r = parseStepRules(b.rules, 'pinned'); if (r.schema !== 2) throw new StepInputError(STEP_RULES_INVALID, 'schema'); return r; });
  try {
    return await tx(io.pool, async (c) => {
      const s = (await c.query(`select state from evolve_steps where tenant_id = $1 and number = $2 for update`, [TENANT, b.number])).rows[0];
      if (!s) throw refuse({ error: 'no_such_step' });
      if (s.state === 'closed' || s.state === 'abandoned') throw refuse({ error: 'step_closed' });
      const rows = (await c.query(`select version, rules, rules_sha256, code_pins, frozen_by from evolve_step_rules where tenant_id = $1 and step_number = $2 order by version`, [TENANT, b.number])).rows;
      if (rows.some((x) => x.frozen_by === STEP_RUNNER_ACTOR)) throw refuse({ error: 'already_pinned' });
      const prev = rows.at(-1);
      const pool = isRecord(prev?.rules) && prev.rules.schema === 2 && isRecord(prev.rules.pool) ? prev.rules.pool : null;
      if (!prev || !pool || pool.source !== 'build' || STEP_PIN_FIELDS.some((f) => f in pool)) throw refuse({ error: 'not_build' });
      if (canonicalJson(withoutPin(rules)) !== canonicalJson(prev.rules)) throw refuse({ error: 'differs' });
      const sha = rulesSha256(rules);
      const version = (prev.version as number) + 1;
      const pins = prev.code_pins as Record<string, string>;
      await c.query(`insert into evolve_step_rules (tenant_id, step_number, version, rules, rules_sha256, code_pins, frozen_by) values ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7)`,
        [TENANT, b.number, version, JSON.stringify(rules), sha, JSON.stringify(pins), STEP_RUNNER_ACTOR]);
      const previous = prev.rules_sha256 as string;
      await appendStepEvent(c, TENANT, b.number, { fn: 'F1', actor: 'runner', textMd: null,
        summary: { version, rulesSha256: sha, pins: Object.keys(pins).length, previousSha256: previous, pinned: true, poolCount: (rules.pool as { poolCount: number }).poolCount } });
      await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.step.pin', subject: `step-${b.number}`, result: 'ok', correlationId: `evolve-step-${b.number}`,
        detail: { number: b.number, version, rulesSha256: sha } });
      return { ok: true, version, sha256: sha, previous };
    });
  } catch (e) { if (e instanceof Refusal) throw e; return stepDbRefusal(e); }
}

/** The run kinds that cover the whole task set (FULL_SET_PURPOSES of the contracts, as in bench-cached): a repeat, rejudge or screen run covers a subset. */
const FULL_SET = ['cycle', 'manual', 'aa', 'seed'];
/**
 * F3's input (S15-R5, ruling R5): the first n train runs of the base, oldest first, each `done`, of a full-set purpose and complete (as many results as the
 * run's total). `solved` is a 0/1 list over the tasks in one fixed order (task id, byte order), the same for every run; no id is returned. engineerSeconds is
 * the sum of the run's per-task seconds. Runs whose task sets differ cannot share one order: refused, nothing returned.
 */
async function stepTrainRuns(io: CliIo) {
  const b = await readJson(io, TrainRunsIn);
  const runs = (await io.pool.query(`select b.id, b.purpose, b.strategy_version from evolve_bench_runs b
      where b.tenant_id = $1 and b.bench_base = $2 and b.split = 'train' and b.state = 'done' and b.purpose = any($3::text[]) and b.total > 0
        and (select count(*) from evolve_bench_results r where r.tenant_id = b.tenant_id and r.run_id = b.id) = b.total
      order by b.started_at, b.id limit $4`, [TENANT, b.base, FULL_SET, b.n])).rows;
  const res = runs.length === 0 ? [] : (await io.pool.query(`select run_id, task_id, solved, engineer_seconds from evolve_bench_results where tenant_id = $1 and run_id = any($2::text[])
      order by run_id, task_id collate "C"`, [TENANT, runs.map((r) => r.id)])).rows;
  const byRun = new Map<string, { task: string; solved: boolean; seconds: number }[]>();
  for (const r of res) {
    const l = byRun.get(r.run_id as string) ?? [];
    l.push({ task: r.task_id as string, solved: r.solved as boolean, seconds: Number(r.engineer_seconds ?? 0) });
    byRun.set(r.run_id as string, l);
  }
  let order: string | null = null;
  const out = runs.map((r) => {
    const l = byRun.get(r.id as string) ?? [];
    const key = l.map((x) => x.task).join('\u0000'); // compared here only; never leaves the CLI
    if (order === null) order = key;
    else if (key !== order) throw refuse({ error: 'task_sets_differ' });
    return { id: r.id as string, purpose: r.purpose as string, strategyVersion: r.strategy_version as number, engineerSeconds: l.reduce((a, x) => a + x.seconds, 0), solved: l.map((x) => (x.solved ? 1 : 0)) };
  });
  return { runs: out };
}

/** S15-R4 (the F2 build's input): the request text of each named improve mission whose change went live, redacted; anything else is left out. */
async function stepRequestsText(io: CliIo) {
  const b = await readJson(io, RequestsTextIn);
  const ids = [...new Set(b.missions)];
  const rows = ids.length === 0 ? [] : (await io.pool.query(`select m.id, r.text from missions m join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
      where m.tenant_id = $1 and m.deleted_at is null and r.kind = 'improve' and m.presentation->'evolve'->>'state' = 'live' and m.id = any($2::text[]) order by m.id`, [TENANT, ids])).rows;
  const texts: Record<string, string> = {};
  for (const r of rows) // bound the text BEFORE the scan (scrubString's patterns are not linear; its other caller scans at most 8,000 characters), so no unscanned text is ever returned
    texts[r.id as string] = clip(scrubString(clip(String(r.text), CAPS.missionText), () => {}), CAPS.missionText);
  return { texts };
}

/** S15-R11: one owner-only notification per key (built and tested in step 15, sent only once the roadmap's last step makes steps runnable from the site). */
async function stepNotify(io: CliIo) {
  const b = await readJson(io, NotifyIn);
  const owner = await firstAdmin(io.pool);
  return tx(io.pool, async (c) => {
    await advisoryXactLock(c, 'evolve-step-notify:' + TENANT);
    const seen = (await c.query(`select detail->>'notification' as id from audit_events where tenant_id = $1 and action = 'evolve.step.notify' and subject = $2 limit 1`, [TENANT, b.key])).rows[0];
    if (seen) return { ok: true, created: false, id: (seen.id ?? null) as string | null };
    const id = await createNotification(c, { tenantId: TENANT, userId: owner.id, ownerOnly: true, severity: 'info', category: 'evolution', route: '/evolve?tab=steps', title: b.title, body: b.body });
    await audit(c, { tenantId: TENANT, actor: ACTOR, action: 'evolve.step.notify', subject: b.key, result: 'ok', correlationId: `evolve-step-notify-${b.key}`, detail: { notification: id } });
    return { ok: true, created: true, id };
  });
}

const COMMANDS = 'halted | recover | next | progress <id> | finish <id> | approved <id> | file --owner <name> --text <text> | file --origin idea | '
  + 'file --origin revert --of <id> --commit <sha> (--by <user id> | --by-system evolve-outcome [--why broken|slower|console|chat|demo]) | config | signals | sync | settings-pause [--by <admin>] | settings-resume [--by <admin>] | settings-set [--by <admin>] | '
  + 'claimable | strategy-active | strategy-list | strategy-seed | strategy-candidate | strategy-decide | strategy-activate | bench-start | bench-result | bench-end | '
  + 'bench-cached | bench-count-today | strategy-evidence | outcome <id> | chat-alert | '
  + 'bench-results | bench-usage | population-list | population-set | selection-record | bench-margin | strategy-rejudge | bench-task-counts | '
  + 'step-state | step-create | step-freeze | step-publish | step-golive | step-event | step-request | step-train-runs | step-requests-text | step-notify | step-events | step-close | step-file | step-pin';
/** step 4: the commands that read one JSON object on stdin */
const STEP4_STDIN = ['strategy-seed', 'strategy-candidate', 'strategy-decide', 'strategy-activate', 'bench-start', 'bench-result', 'bench-end', 'bench-cached',
  'bench-count-today', 'strategy-evidence', 'outcome', 'chat-alert', 'bench-results', 'bench-usage', 'population-list', 'population-set', 'selection-record', 'bench-margin',
  'strategy-rejudge', 'bench-task-counts',
  // step 15
  'step-create', 'step-freeze', 'step-publish', 'step-golive', 'step-event', 'step-request', 'step-train-runs', 'step-requests-text', 'step-notify', 'step-events', 'step-close',
  // step 16
  'step-file', 'step-pin'];
/** the commands that read one JSON object on stdin */
export const readsStdin = (argv: string[]) => ['progress', 'finish', 'sync', 'settings-pause', 'settings-set', ...STEP4_STDIN].includes(argv[0])
  || (argv[0] === 'file' && flag(argv, '--origin') === 'idea');

/** The whole CLI without the process: tests call it in-process with their own pool. */
export async function runCli(argv: string[], io: CliIo): Promise<CliResult> {
  try {
    const cmd = argv[0];
    let out: Record<string, unknown>;
    if (cmd === 'halted') out = await halted(io.pool);
    else if (cmd === 'recover') out = await recover(io);
    else if (cmd === 'next') out = await next(argv, io);
    else if (cmd === 'progress') out = await progress(argv, io);
    else if (cmd === 'finish') out = await finish(argv, io);
    else if (cmd === 'approved') out = await approved(argv, io);
    else if (cmd === 'file') out = await file(argv, io);
    else if (cmd === 'config') out = await config(io);
    else if (cmd === 'signals') out = await signals(io);
    else if (cmd === 'sync') out = await sync(io);
    else if (cmd === 'settings-pause') out = await settingsPause(argv, io, true);
    else if (cmd === 'settings-resume') out = await settingsPause(argv, io, false);
    else if (cmd === 'settings-set') out = await settingsSet(argv, io);
    else if (cmd === 'claimable') out = await claimable(io);
    else if (cmd === 'strategy-active') out = { strategy: await activeStrategy(io.pool, TENANT) };
    else if (cmd === 'strategy-list') out = { strategies: await listStrategies(io.pool, TENANT, 500) };
    else if (cmd === 'strategy-seed') out = await strategySeed(io);
    else if (cmd === 'strategy-candidate') out = await strategyCandidate(io);
    else if (cmd === 'strategy-decide') out = await strategyDecide(io);
    else if (cmd === 'strategy-activate') out = await strategyActivate(io);
    else if (cmd === 'bench-start') out = await benchStart(io);
    else if (cmd === 'bench-result') out = await benchResult(io);
    else if (cmd === 'bench-end') out = await benchEnd(io);
    else if (cmd === 'bench-cached') out = await benchCached(io);
    else if (cmd === 'bench-count-today') out = await benchCountToday(io);
    else if (cmd === 'strategy-evidence') out = await evidence(io);
    else if (cmd === 'outcome') out = await outcome(argv, io);
    else if (cmd === 'chat-alert') out = await chatAlert(io);
    else if (cmd === 'bench-results') out = await benchResults(io);
    else if (cmd === 'bench-usage') out = await benchUsageCmd(io);
    else if (cmd === 'population-list') out = await populationList(io);
    else if (cmd === 'population-set') out = await populationSet(io);
    else if (cmd === 'selection-record') out = await selectionRecord(io);
    else if (cmd === 'bench-margin') out = await benchMargin(io);
    else if (cmd === 'strategy-rejudge') out = await strategyRejudge(io);
    else if (cmd === 'bench-task-counts') out = await benchTaskCountsCmd(io);
    else if (cmd === 'step-state') out = await stepState(io);
    else if (cmd === 'step-create') out = await stepCreate(io);
    else if (cmd === 'step-freeze') out = await stepFreeze(io);
    else if (cmd === 'step-publish') out = await stepPublish(io);
    else if (cmd === 'step-golive') out = await stepGolive(io);
    else if (cmd === 'step-close') out = await stepClose(io);
    else if (cmd === 'step-event') out = await stepEvent(io);
    else if (cmd === 'step-request') out = await stepRequest(io);
    else if (cmd === 'step-train-runs') out = await stepTrainRuns(io);
    else if (cmd === 'step-requests-text') out = await stepRequestsText(io);
    else if (cmd === 'step-notify') out = await stepNotify(io);
    else if (cmd === 'step-events') out = await stepEvents(io);
    else if (cmd === 'step-file') out = await stepFile(io);
    else if (cmd === 'step-pin') out = await stepPin(io);
    else throw usage(`commands: ${COMMANDS}`);
    return { code: 0, out };
  } catch (e) {
    if (e instanceof Refusal) return { code: e.code, out: e.out };
    const code = String((e as { code?: unknown })?.code ?? (e as Error)?.name ?? 'ERROR');
    return { code: 1, out: { error: 'failed', code, message: String((e as Error)?.message ?? e).slice(0, 300) } };
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const ch of process.stdin) {
    size += (ch as Buffer).length;
    if (size > CAPS.stdinBytes) return ' '.repeat(CAPS.stdinBytes + 1); // refused by readJson; reading stops here
    chunks.push(ch as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const print = (o: unknown) => new Promise<void>((done) => process.stdout.write(JSON.stringify(o) + '\n', () => done()));
  const url = process.env.DATABASE_URL;
  if (!url) { await print({ error: 'no_database_url' }); process.exitCode = 1; return; }
  let r: CliResult;
  try {
    const pool = makePool(url, process.env.DATABASE_SCHEMA || undefined, 2);
    try {
      // only these commands read stdin (the runner always passes -i; another command never waits on it)
      const argv = process.argv.slice(2);
      r = await runCli(argv, { pool, stdin: readsStdin(argv) ? readStdin : undefined });
    } finally { await pool.end().catch(() => {}); }
  } catch (e) { // e.g. a bad schema name or an unreadable stdin: still exactly one line
    r = { code: 1, out: { error: 'failed', code: String((e as Error)?.name ?? 'ERROR'), message: String((e as Error)?.message ?? e).slice(0, 300) } };
  }
  await print(r.out);
  process.exitCode = r.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => { process.stdout.write('{"error":"failed","code":"MAIN"}\n'); process.exitCode = 1; });
}
