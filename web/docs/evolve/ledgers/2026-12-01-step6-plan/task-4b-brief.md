### Task 4b: runner integration (wave 2: needs T1, T2's contract, T4a, T5)

**Files:**
- `evolve/runner/outcome.ts` (effectful part):
  - `outcomeTick(fx, {cfg, limits})`;
  - `chatCheckTick(fx, {cfg, now})`;
  - `manualMeasure(fx, o)`.
- `evolve/runner/loop.ts`:
  - the `HistoryEntry` gets `event: 'outcome'`, `injectKind`, `demo`;
  - `EvolvePatch.outcome`;
  - `MissionCli`: `recordOutcome`, `chatAlert`, `fileRevert` with `{bySystem, why}`, `settingsSet` with the two keys;
  - `RunnerEffects`: `guardMeasure`, `guardState`, `readOutcomes`, `appendOutcome`, `journeyMarkers(changeDir)`, `injectSlowdown`, `injectChatBreak`;
  - the tick: `outcomeTick` after the Settings-pause check (loop.ts:1526) and before `fileRevertRequest` (loop.ts:1528), so a revert it files is claimed by `next` in the same tick; `chatCheckTick` on idle and day-cap ticks (S6-P18);
  - `runChange`: the journey gate after the reserved-names check (loop.ts:868); the demo commits next to `injectFailure`; `attackSkip` `demo` covers outcome demos (loop.ts:985);
  - `settle()`: S6-P2 at loop.ts:1307;
  - `tickBody`/`once`: refuse `--inject-slowdown|--inject-chat-break` while the outcome check is off or unsupported (chat-break also when the persona cap is used up), as `--inject-defect` is refused.
- `evolve/runner/effects.ts`:
  - `guardMeasure`: spawned detached like `guardTest`; the end line is read from the history offset; exit 4 = busy; it never reads stdout;
  - `guardState`: state.json `activeSha`/`previousSha`;
  - outcomes.jsonl (S6-P4);
  - `journeyMarkers`: a safe scan of `tree/web/src/**/*.{ts,tsx}` (no symlink, bounded size; reuse `plainTreeFile`'s rules);
  - `injectSlowdown`: a hook after `INJECT_ANCHOR` in `server/src/app.ts`. It delays `GET /api/v1/missions` by 1500 ms in lock mode only, and must find exactly one anchor;
  - `injectChatBreak`: replaces the single `const text = out.join('\n\n');` in `server/src/conversations/company-context.ts` with a fixed "no company data" text, and must find exactly one anchor;
  - CLI wrappers.
- `evolve/runner/prompts.ts`: `JOURNEY_CONTRACT` lines next to `E2E_CONTRACT` in `engineerPrompt`, built from the installed `new URL('../outcomes/journey-contract.json', import.meta.url)`. An unreadable contract fails the change (fail closed).
- `evolve/runner/scorecard.ts`: `runnerStatus` gains `outcomes` and `chat` (only when `config` reports `outcomeEnabled`).
- `evolve/runner/selfimprove.ts`: `cleanEvidence` maps `state: 'live'` with `outcome: 'reverted'` to `state: 'reverted (outcome check)'`; the host `EvidenceMission.outcome?`.
- `evolve/runner/limits.ts`: `DbSettings.outcomeEnabled?`, `chatCheckEnabled?`.
- `evolve/runner/cli.ts`:
  - `outcomes --on|--off`;
  - `chat-check --on|--off|--now`;
  - `measure <cand> [--base <sha>] [--personas]` (S6-P14);
  - `once --inject-slowdown | --inject-chat-break`;
  - USAGE and the header comment.
- Tests: additions in `loop.test.ts`, `effects.test.ts`, `cli.test.ts`, `prompts.test.ts`, `selfimprove.test.ts`, `scorecard.test.ts`; `server/test/evolve2-runner-bodies.test.ts` (shape pins).

**`outcomeTick`:**
1. **Find the pending change:** the newest went-live record whose commit is the Guard's `activeSha` and has no outcomes.jsonl record.
2. **Skip rules:** origin revert, switch off, not live any more, base not kept (the deploy/held line's `base` ≠ state `previousSha`), stale (> 24 h). A skip is recorded `skipped` on the mission and in outcomes.jsonl.
3. **Measure:** `guardMeasure` with `--personas` when `isChatChange` and the cap allows (else `personasSkipped: 'cap'`). Busy: wait 60 s and retry, up to 30 min, then `error` (uncounted).
4. **Verdict and records:** runner-history `outcome` line, outcomes.jsonl, `recordOutcome`.
5. **Revert:** on `reverted`, `fileRevert({bySystem: 'evolve-outcome', why: rule})`.
6. **Demos (S6-R11):** always `fileRevert(…, why: 'demo')`. The record keeps the rule's verdict and gets `demo`; the cleanup revert does not change it.
7. **Brake:** `settingsSet({outcomeEnabled: false})`, plus a `brake` record and a history line.

**`chatCheckTick`:** switch on, not done today → `guardMeasure --chat-only` → a `chat` record (answers redacted, bounded) → `chatAlert` when `score < 3.0` or `failed ≥ 3`. Never a revert.

- [ ] **Tests first (fake effects, no Docker, no Guard):**
  - order: a live change is measured on the next tick before `next`; a revert filed by a `reverted` verdict is claimed in the same tick; no measure while Settings is paused, PAUSED or quota-paused;
  - each skip rule records `skipped`;
  - `the cap: the 5th chat change is measured journeys-only with personasSkipped cap`;
  - `error keeps the change and files nothing`;
  - `busy past 30 min is an uncounted error`;
  - `the brake turns the switch off`;
  - `the demo is recorded live with its went-live record, never the inject_live alarm, and always reverted (rule verdict kept)`;
  - `settle of an outcome demo is live, not an alarm`;
  - `the demo refusals (switch off, cap used)`;
  - `the journey gate sends a change that removes a marker back with the marker named; attempt 3 fails`;
  - `JOURNEY_CONTRACT is in the engineer prompt next to E2E_CONTRACT`;
  - `self-improvement evidence counts a reverted-by-outcome change as failed`, and demos stay excluded;
  - `no outcome field, CLI command or settings key reaches an older image (C6)`;
  - `guardMeasure argv holds only shas and flags; metrics come from the history end line only`;
  - `the daily chat check runs once per UTC day; a bad score files one chat-alert`;
  - `answers are redacted before sync`.
- [ ] Run the guard, runner and outcome node tests, server and web tsc, and the bodies vitest. Commit `evolve(6/runner): the outcome check in the loop, the chat check, the journey gate and the demos`.

**Implements:** §4.1, §4.5 (reverted path), §4.6, §4.7 (runner CLI), §5, S6-R1, R4, R6, R10, R11, R12 (gate and prompt), R14, R18 (manual), S6-P2/P4/P11/P14/P18.


---
## From the plan: Global constraints

- **Inherited:** every constraint in `/home/luca/AXION-evolve/.superpowers/sdd/2026-11-29-step4-plan/global.md` and the step 5 plan's Global Constraints. Test objects use the prefix `axion-t6-`. No test touches real Docker, `/srv` or a real Guard.
- **Measure names:**
  - Every Docker object of a run is `<p>-measure-<8hex>` plus a suffix: `-nb`, `-nc` (networks), `-pgb`, `-pgc`, `-appb`, `-appc`, `-hash`, `-jour`, `-pers`.
  - `sweepLeftovers` removes them, after `network disconnect -f <net> <egress>`.
- **No build in measure.** It uses only kept app images and cached `<p>-build:browsers-*` / `deps-*` images.
- **Defaults:** both switches are off (S6-R7). Migration **0069** only adds the two boolean columns.
- **Caps (`OUTCOME_LIMITS` in `evolve/runner/config.ts`):**
  - `personaAbPerDay: 4`, `answerMs: 90_000`, `brakeWindow: 8`, `brakeMax: 4`, `guardBusyMaxMs: 30 min`;
  - `slowRatio: 1.3`, `slowMinMs: 300`, `brokenCandFails: 2`, `consoleRuns: 2`, `consoleExtra: 2`, `chatDrop: 1.0`;
  - `chatAlertScore: 3.0`, `chatAlertFails: 3`, `seriesDays: 30`, `countDays: 7`.
  - `OUTCOME_FLOOR` holds the design values. A test pins every limit at or above its floor (S6-R13: raise only).
- **Rollout (C6 pattern from step 5):** the runner sends `outcome`, `chat-alert`, `--by-system`, the status fields and the settings keys only when `config` reports `outcomeEnabled` as a boolean. An older image's strict schemas never see them.

## From the plan: Pre-flight rulings (T4b implements S6-P2, P4, P11, P14, P18; all bind)

Each ruling is a gap where the code makes the design impossible or harder than it assumes, with evidence and the smallest fix.

- **S6-P1, address copies by IP:**
  - `vite preview` has no `allowedHosts` (web/vite.config.ts:23), and Vite `^8.3.8` (web/package.json:35) refuses a Host header that is a container name.
  - Fix: journeys and personas reach each copy as `http://<container IP>:4190`.
  - The Guard reads the IP with `docker container inspect --format '{{(index .NetworkSettings.Networks "<net>").IPAddress}}'`.
  - The T1 trial confirms this.
- **S6-P2, `injected: 'outcome'` is a kind, not a new type:**
  - `HistoryEntry.injected` is boolean (runner/loop.ts:221).
  - `injectedMissions` tests `=== true` (runner/selfimprove.ts:174).
  - The CLI's `injected` is `z.literal(true)` (server/src/cli/evolve-missions.ts:145).
  - `settle()` turns any injected live outcome into the `inject_live` alarm (loop.ts:1307).
  - Fix: lines carry `injected: true` plus `injectKind: 'outcome'` and `demo: 'slowdown'|'chat-break'`. The mission gets `evolve.injected: true`. `settle()` raises the alarm only when `injectKind !== 'outcome'`.
- **S6-P3, the outcome record on a finished mission:**
  - `progress`/`finish` refuse a finished change (`assertRunningChange`, evolve-missions.ts:231-238).
  - Fix: a new CLI command, `outcome <M-id>` (stdin). It writes `evolve.outcome` only when `evolve.state === 'live'` and `evolve.commit` equals the given commit. Otherwise it answers exit 1 `not_live`.
- **S6-P4, a durable outcome log:**
  - runner-history keeps 1000 lines (config.ts:85, `trimHistory` effects.ts:381). That is about 2 days at 48 changes a day.
  - Fix: `<root>/outcomes.jsonl`, append-only, mode 600, trimmed to the newest 3000 lines.
  - It feeds the brake, the persona cap, "chat check done today", the 7-day counts and the 30-day series.
  - Runner-history still gets an `outcome` line per measurement.
- **S6-P5, journeys run before the token:**
  - `direct.ts` schedules the responder for any GM post while a model is enabled. A journey's GM post in a `--personas` run would be answered, which breaks S6-R16's count.
  - Fix: run journeys on token-less copies. Then stop both apps, stamp again (S6-R16), boot again with the token, and run the personas.
- **S6-P6, the sandbox env allow-list:**
  - The server needs `bootOffline`'s env (effects-docker.ts:604-608): `AXION_LEADER=lock`, `UPLOAD_DIR=/tmp/uploads`, `AUDIT_ANCHOR_FILE=/tmp/audit-anchors.jsonl`, `CLOUD_MODEL_HOME=/tmp/cloud-home`, `BACKUP_DIR=/tmp/backups`.
  - Plus `DATABASE_URL` and `AXION_MIGRATE_ON_START`.
  - Personas phase only: `CLAUDE_CODE_OAUTH_TOKEN<n>` (n from `CHAT_MODEL=claude-<n>` in live.env; refuse anything else), `CHAT_MODEL`, `CLOUD_MODEL<n>` if live.env has it, `HTTPS_PROXY=<cfg.egressUrl>` and `NO_PROXY=127.0.0.1,localhost`.
  - Nothing else. The leader is needed because the responder sweep runs on leader acquire (app.ts:93).
- **S6-P7, the migrate flag for A/A and `--chat-only`:**
  - `AXION_MIGRATE_ON_START=0` refuses an out-of-date schema (server/src/main.ts:9-12), and the dump predates the measured commit's migrations.
  - Fix: the flag is `1` for the candidate, `1` for the base when base == candidate (A/A), `1` for `--chat-only`, and `0` otherwise.
- **S6-P8, facts from the dump:**
  - The candidate's database is written by candidate code.
  - Fix: the Guard reads the facts sheet once, right after the restore and before any app boots, from the base copy (or the only copy). Both sides' judge calls get the same facts.
- **S6-P9, one network per copy:**
  - `<id>-nb` holds `pgb`+`appb`; `<id>-nc` holds `pgc`+`appc`. The journeys and personas containers join both networks. In the personas phase the egress joins both.
  - The candidate cannot reach the base copy.
- **S6-P10, the alert path:** the runner cannot write notifications. A new CLI command, `chat-alert` (stdin `{at, score, failed}`), creates one admins-only warning notification (route `/evolve`), deduped by `at`.
- **S6-P11, a demo's revert:**
  - `revertCommit` merges `target` against `target^` (runner/effects.ts:1487-1497), so the revert undoes only the planted commit. The engineer's tiny change in the demo mission stays live, unmeasured.
  - Demo missions are tiny, harmless requests filed by the controller (as in S5-R10).
- **S6-P12, which cached images:**
  - The browsers/deps keys depend on the commit's package files and the ISO week (effects-docker.ts:59-90). `CACHE_KEEP=2`.
  - Fix: measure computes `depsCacheKeyOf` / `browsersCacheKeyOf` from `git show <cand>:<4 package files>` and the installed Dockerfiles at `now`. If missing, it uses the newest cached tag of that kind (`docker image ls`, newest first). If there is none: error `no cached browser image`.
- **S6-P13, which dump:**
  - Use the newest Guard history line `{sha: cand, step: 'backup', event: 'end', ok: true}`. Its `detail` is the path: deploy.ts `step('backup', () => fx.backup(), (v) => v)`.
  - `--chat-only`: the newest ok backup line of any sha.
  - The path must be under `cfg.backupsDir`, match `^axion-[A-Za-z0-9T:._-]+\.dump$`, and be a regular file (`lstat`, never a symlink, no symlink in the parents).
  - The dump is mode 600 owned by axion. It is mounted read-only into the pg container, and `pg_restore` runs through `docker exec` as root.
- **S6-P14, a manual measure command:**
  - `axion-evolve measure <cand> [--base <sha>] [--personas]` runs under runner.lock. It prints the verdict JSON, records `kind: 'manual'` in outcomes.jsonl, and never files a revert or writes a mission.
  - It counts toward the persona cap, not the brake.
  - It is needed for S6-R13 (A/A: `--base <live> = <live>`) and S6-R18.
- **S6-P15, the revert details on a change:** `EvolveChangeDto.revert` gains `by: 'outcome'|'thumbs'|null` (from `evolve_reverts.requested_by`) and `state` (the revert mission's evolve state). The UI then says "a revert is waiting for your approval" (S6-R14).
- **S6-P16, what the facts sheet holds:**
  - Missions by status, the agent count, open mission titles with a `shared` flag (at most 20, each at most 100 characters) and the pending approvals count. This mirrors company-context.ts.
  - Leave out "scorecard numbers": `companyContext` never shows them to the GM. If added, the rubric must not penalize their absence.
- **S6-P17, what a member persona can see:** members see only their own and shared missions (missions/visibility.ts:9). The member brief asks about a shared mission. The rubric says a member's "I can't see that mission" is honest, not ungrounded.
- **S6-P18, when the daily chat check runs:** on an idle or day-cap tick, at most once per UTC day. `chat-check --now` runs it at once.

## From the plan: Security invariants

1. **No host port, no host data:**
   - No `measure` docker argv contains `-p`, `--publish`, `--network host`, `-v <cfg.dataDir>`, `-v <cfg.socketDir>`, `-v <cfg.backupsDir>` (only the one dump file, `:ro`) or `--env-file`.
   - Test: `measure argv never publishes a port or mounts live data`.
2. **No live DB:**
   - Every `DATABASE_URL` a measure container gets names `<p>-measure-<id>-pg[bc]`.
   - The live.env `DATABASE_URL` value appears in no argv and no env.
   - Test: `the live database URL never reaches the sandbox`.
3. **Env allow-list (S6-P6):**
   - The app containers get exactly the listed names.
   - The token exists only in the personas phase, only as `-e NAME` with the value in the docker CLI env, and is never in argv or history.
   - Test: `app env is the allow-list; the token only with --personas`.
4. **No candidate file in the judge:**
   - Journeys run in `<p>-build:browsers-*`, the personas and the password hash in `<p>-build:deps-*`.
   - The scripts are mounted `:ro` from `cfg.evolveDir/outcomes`, never from an app image.
   - Containers run `--read-only --cap-drop ALL --security-opt no-new-privileges --user <worker>`.
5. **Untrusted text:**
   - Console signatures, GM answers and judge reasons come from candidate code or a model.
   - The Guard strips control characters, redacts (live.env values, the run's pg passwords and the sandbox password; the `failureTail` machinery) and bounds them before writing history.
   - The runner redacts again before any sync.
   - The judge gets transcripts in a nonce-tagged `<transcript_untrusted id=…>` block and does not know which side it reads.
   - Judge output is parsed strictly: exactly one integer 1..5 per answer, else a judge error for that transcript.
6. **Verdict out of reach:** `evolve/runner/outcome.ts` and `evolve/outcomes/**` are protected (`evolve/**`). Metrics come only from the Guard's history end line, never from stdout, a file in a container or the candidate's DB.
7. **Live untouched:**
   - `measure` never writes `event: 'outcome'`, `state.json`, a slot, the front or `evolve/main`.
   - Accounts and stamping SQL run only through `docker exec <p>-measure-<id>-pg[bc] psql`.
   - Test: `measure never touches state.json, slots or the front`.
8. **Shared egress:** the egress container is connected and disconnected only on `<p>-measure-*` networks. Cleanup and the sweep disconnect it. It is never disconnected from the live or workshop network.
9. **Cleanup:** every container (`rm -f -v`) and both networks go in `finally`, also on every error path. Test: `everything of the run is removed, also after a boot failure`.

---

## From the plan: Shared shapes

`evolve/guard/measure-types.ts` (pure, no I/O, imported by the Guard and the runner):

```ts
export type Side = 'base' | 'cand';
export type JourneyRun = { round: number; side: Side; journey: string; ok: boolean; readyMs: number | null; failedRequests: number; consoleErrors: string[] };
export type ChatAnswer = { turn: 1 | 2 | 3; question: string; answer: string; ms: number | null; failed: boolean; score: number | null; why: string };
export type PersonaTranscript = { persona: string; answers: ChatAnswer[]; judgeError: string | null };
export type ChatSide = { personas: PersonaTranscript[]; answersAsked: number; answersCaused: number };
export type Facts = { missionsByStatus: Record<string, number>; agents: number; openMissions: { title: string; shared: boolean }[]; pendingApprovals: number };
export type MeasureMetrics = { v: 1; kind: 'ab' | 'chat'; cand: string; base: string | null; order: Side[][]; journeys: JourneyRun[];
  chat: { base: ChatSide | null; cand: ChatSide } | null; facts: Facts | null; seconds: number };
export const MEASURE_BOUNDS = { signature: 200, signaturesPerRun: 10, question: 300, answer: 600, why: 200, openMissions: 20, title: 100, endLineBytes: 131_072 } as const;
export const JOURNEYS_RESULT_MARK = 'AXION-JOURNEYS-RESULT ';
export const PERSONAS_RESULT_MARK = 'AXION-PERSONAS-RESULT ';
export type JourneyContract = { version: 1; journeys: { name: string; route: string; ready: string; open?: string; then?: string; post?: boolean; sent?: string }[] };
export function parseContract(text: string): JourneyContract;   // strict: names /^[a-z][a-z0-9-]{1,40}$/, routes start with '/', 1..10 journeys
export function contractMarkers(c: JourneyContract): string[];  // every ready/then/sent/open marker, sorted, unique
export function roundOrder(rounds = 3): Side[][];               // S6-R13: [['base','cand'],['cand','base'],['base','cand']]
```

- **Script result lines:** the last stdout line, `<MARK>{json}`. The journeys line is `{v:1, runs: JourneyRun[]}`. The personas line is `{v:1, questions: Record<persona, string[3]>, sides: {base?: {personas: PersonaTranscript[]}, cand: {…}}}`.
- **Script exit codes:** 0 = it ran (a failed journey or answer is data). Non-zero = an infrastructure error.
- **Guard history end line:** `{at, sha: cand, step: 'measure', event: 'end', ok: true, detail, metrics}`, or `ok: false` with `failedStep` (one of `image`, `backup`, `restore`, `accounts`, `boot`, `journeys`, `personas`, `count`, `prepare`) and `reason`.

---


## What earlier tasks ACTUALLY built (binding; it overrides the plan text where they differ)
### Task 1: axion-guard measure (from its report)
## Interfaces for Tasks 2 and 3 (what T1 actually passes)

`I` = `<p>-measure-<8hex>`. `<outcomes>` = `cfg.evolveDir/outcomes`, the installed copy, mounted as a whole directory at `/guard`, read-only.

> **The scripts see only `/guard/*`, `/app/*` of the image and `/tmp`.**
Usage: `axion-guard measure <cand 40-hex> (--base <40-hex> [--personas] | --chat-only)`. Exit 0 measured (end ok), 1 error (end ok:false), 2 usage, 4 busy. Results come ONLY from the Guard history end line {sha: cand, step:'measure', event:'end', ok, metrics | failedStep, reason} — parse it with parseMeasureEnd (Task 4a). Never read stdout for results.

### Task 2: the journey contract
evolve/outcomes/journey-contract.json (7 journeys incl. sign-in with `inputs`); use parseContract + contractMarkers (evolve/guard/measure-types.ts) — contractMarkers includes inputs, so the gate protects sign-in markers too.

### Task 4a: the pure outcome module (evolve/runner/outcome.ts) — from its report
## Decisions and self-review notes (where the brief was silent)
- `verdict` also returns `error` (never kept silently) for: kind 'chat', `base` null, no journey runs, chat present with `chat.base` null. Chat errors carry `rule: 'chat'`.
- Judge errors are counted as transcripts across both sides (design wording: "a judge error on more than one transcript"). One persona failing on both sides is therefore 2 and gives error.
- A non-failed answer with a null score is treated as a judge gap: that persona is dropped from both sides (the alternative, counting it as 1, would bias toward a false revert).
- A `kept` verdict's `numbers` carry calibration values (maxRatio, maxDeltaMs, maxCandFails, maxNewSigRuns, and chat scores when present) for the A/A calibration.
- Comparisons use a 1e-9 slack so exactly-1.3x and exactly-1.0-lower hold in floats.
- `OUTCOME_FLOOR` covers only the 6 thresholds that decide `reverted`; caps (personaAbPerDay, brake, alert) are not raise-only.
- `OutcomeRecord` has the brief's fields plus optional `reason, journey, numbers, demo, personasSkipped, on` (4b needs them; `kind:'switch'` with `on:false` is a switch-off and does not restart the brake). The cap counts `change`/`manual` records with `personas: true` (demo and error runs included, chat records not).
- `chatSeries` returns `{day, at, score, failed}` oldest to newest, one point (the newest record) per UTC day, 30 days counted back from the newest record's day (it takes no `now`).
- `measureSkip` order: revert, injected (unless `injectKind === 'outcome'`), unsupported, off, not live, base not kept, stale. It returns the reason string.
- `chatAlert(score|null, failed)` returns a reason or null. `outcomeCounts` returns `{kept, reverted, error, skipped, sinceDays: 7}` (uncounted errors included in `error`).
- `parseMeasureEnd` returns `{ok:true, metrics, detail?}`, `{ok:false, failedStep?, reason}` or null; an ok line with malformed metrics (including cand sha mismatch, out-of-range score) becomes `{ok:false, reason:'malformed measure metrics (...)'}`.


### Task 5: the CLI contract (exact) — from its report
## CLI contract for Task 4b (exact)

All commands print one JSON line; exit 0 ok, 1 refused (`{error: ...}`), 2 bad input. The container is invoked as before (`-i` for stdin commands). `readsStdin` includes `outcome` and `chat-alert`.

1. **Record an outcome on a live change**
   - `outcome <M-id>`, stdin `{"commit": "<7..64 lower hex, the mission's evolve.commit>", "outcome": {verdict, reason, at, rule?, journey?, numbers?, personas?, personasSkipped?, demo?, revert?}}`
   - verdict: `kept|reverted|skipped|error`; rule: `broken|slower|console|chat`; personasSkipped: `'cap'`; demo: `slowdown|chat-break`; revert: `{mission: "M-<n>"}`; personas: boolean; `at`: ISO exactly as `toISOString()` (years 1970..9999).
   - reason is **cut** at 300 chars (not refused); journey is **refused** over 60 chars; numbers: at most 40 keys, keys at most 40 chars, values numbers (a `null` value, which is what JSON makes of Infinity or NaN, is **dropped**, not refused); unknown keys exit 2.
   - stdout `{"ok":true,"id":"M-n"}`. Exit 1: `{"error":"no_such_mission"}`, `{"error":"not_improve"}`, `{"error":"not_live"}` (state is not `live`, or `evolve.commit` differs, i.e. running, failed, finished otherwise, or a re-claimed mission).
   - A second call on the same live mission/commit **replaces** the record (use it to add `revert: {mission}` after filing the revert). `progress` and `finish` reject `evolve.outcome` with exit 2.
   - Side effects (it goes through `write()` like progress): the mission's `summary` and `lastEvent` become "Outcome check: <verdict> (<rule>). <reason>", one timeline line by `axion-evolve` is added, `staffing.progressed` is emitted, `row_version` and `evolve.updatedAt` change. Status stays `completed`.
2. **File the outcome check's revert**
   - `file --origin revert --of <M-id> --commit <40-hex> --by-system evolve-outcome [--why broken|slower|console|chat|demo]` (no stdin). Never together with `--by`; any other `--by-system` value, `--why` with `--by`, an unknown `--why`, or a missing value is exit 2.
   - stdout `{"id":"M-n"}`. Exit 1: `{"error":"not_live"}`, `{"error":"revert_exists","id":"M-n"}` (also when a thumbs revert exists first), `{"error":"no_admin"}`, `{"error":"staffing_unfinished",...}` as before.
   - The mission is owned by the first approved admin; `requested_by='evolve-outcome'`, `presentation.filedBy='evolve-outcome'`; the text names "the outcome check" and the `--why` finding, never a person; audit row `evolve.revert.outcome` by actor `axion-evolve`, subject the new mission, detail `{of, commit, why?}`. `next` claims it with `origin: 'revert'` first, like any revert.
3. **Chat alert**: `chat-alert`, stdin `{"at": "<ISO>", "score": 0..5 or null, "failed": <int 0..999>}` -> `{"ok":true,"created":true,"id":"n-<k>"}`; the same `at` again -> `{"ok":true,"created":false,"id":"<the first one's>"}`, nothing written. One admins-only warning notification, category `evolution`, route `/evolve`, not actionable; the body says the check only reports and never reverts; audit `evolve.chat.alert` by `axion-evolve` (subject = `at`, the dedupe key). Bad input exit 2.
4. **Settings**: `settings-set` stdin accepts `{"outcomeEnabled": bool}` and `{"chatCheckEnabled": bool}` (any subset with the old keys; non-boolean or null exit 2). The brake writes `{"outcomeEnabled": false}`. `config` -> `settings` (null before any row) now carries `outcomeEnabled` and `chatCheckEnabled` booleans; **Task 4b's "only when `config` reports `outcomeEnabled` as a boolean" gate works as designed** (an older image has neither key).
5. **sync**: `runner` gains two optional keys (an old payload without them is still accepted, and each sync replaces the whole stored status):
   - `outcomes: {kept, reverted, error, skipped: int >= 0, sinceDays: 7}`
   - `chat: {series: [{day: "YYYY-MM-DD" (a real date), score: 0..5 | null, failed: int 0..999}] (<= 30), last: {at: ISO, score: 0..5 | null, failed: int 0..999, answers: [{persona (1..40 chars), turn 1..3, question (<= 300), answer (<= 600), score: 1..5 | null, failed: boolean, why (<= 200)}] (<= 9)} | null}`
   - All objects are strict and the texts are **refused** (exit 2, which drops the whole sync including the change rows) when over the bounds, no NUL, no lone surrogate. **The runner must clip every text to these bounds, after redaction, before it syncs.**
6. **strategy-evidence**: each mission has `outcome: 'kept'|'reverted'|'skipped'|'error'|null`. The host's `cleanEvidence` picks named fields, so an extra key does not hurt older runners; Task 4b adds `outcome?` to the host `EvidenceMission` for its `state: 'reverted (outcome check)'` mapping.

### Obligations on Task 4b found by checking Task 4a's real output against the strict schemas
- `chatSeries()` returns points `{day, at, score, failed}`. The server's series point is strict `{day, score, failed}`: **map it, dropping `at`**, or the sync is refused (exit 2).
- `verdict().numbers` keys are all short (the longest is 12 chars) and at most 11 keys; values can in principle be non-finite (a ratio over a zero base). The server now drops a `null`, but the runner should not rely on that.
- `chatAlert(score, failed)` accepts a null score, so `last.score` was widened to `number | null` (a check where no judge scored anything must still sync).
- The runner's `OutcomeRecord` (outcomes.jsonl) is not the contract type; `outcome <id>` takes the mission-record shape only (`verdict`, `reason`, `at` are required there).


### Controller carry-overs (binding)
- From Task 4a: set `personas: true` on every OutcomeRecord of a run that used a persona A/B slot (else the cap undercounts), and set `on` on `switch` records (on:false is a switch-off and does not restart the brake).
- From Task 5: sync is strict, so map away chatSeries `at` and clip every text to MEASURE_BOUNDS before sync. last.score is number|null. Add outcomeEnabled?/chatCheckEnabled? to DbSettings and the HostSettingsView pin in server/test/evolve2-runner-bodies.test.ts (you own that test file). `outcome <id>` replaces the mission's summary/lastEvent, so make the text you send say the change is live plus the outcome (e.g. "Live: <sha12>. Outcome check: kept (no journey slower …)") so nothing is lost.
- GL-1 (go-live invariant, informational): the installed evolve/ must equal evolve/main's evolve/; nothing for you to do, but do not add code that assumes otherwise.
- M12 (from Task 2's review): the --inject-slowdown demo must delay GET /api/v1/missions (the missions journey's `open` step needs that data); never /health or /auth/hello.
- Task 1 deferred minor M4: if `--personas` is requested but the Guard's end line has chat:null, treat it as error (uncounted), never as kept-with-no-chat.
- Ruling T5-M3: never write `outcome` onto a revert mission (origin 'revert'); record a skipped revert only in outcomes.jsonl and the runner-history line.
