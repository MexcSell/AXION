# Task 5 report: server, migration 0069, CLI, settings, DTOs

Commits on `evolve-step6` (nothing pushed):
- `51b9b90d` feat(evolve/6): outcome switches (0069), outcome record, revert by the outcome check, chat alert
- `59f65e26` fix(evolve/6): the outcome numbers drop a null (a non-finite value in JSON), the chat check's last score may be null (a follow-up after reading Task 4a's real output)

## First concern: one deviation from the brief (Task 6 must know)

`EvolveChangeDto.outcome` cannot exist: that DTO already has `outcome: string` (the scorecard row's end state, live / rejected / rolled_back ...). The outcome check's record is therefore **`EvolveChangeDto.outcomeCheck: EvolveOutcomeRecord | null`**. Everything else in the brief is verbatim. `EvolveInfo.outcome?: EvolveOutcomeRecord` (the mission record, web/src/data/types.ts) keeps the brief's name. Task 6 should read `change.outcomeCheck`, and should tolerate it being absent (old fixtures such as web/scripts/api-evolve-attacker.mjs build change objects by hand without it and with `revert: null`).

Other shape facts Task 6 needs:
- `EvolveChangeDto.revert` is now `{ mission, by: 'outcome' | 'thumbs' | null, state: string | null } | null`. `state` is the revert mission's `evolve.state` (needs_owner = "a revert is waiting for your approval"), null before the runner claims it.
- `EvolveRunnerStatus.chat.last.score` is `number | null` (the brief said `number`; widened, see Concerns).
- Both new DTO/status fields are optional on the wire from an older runner (`outcomes?`, `chat?`), so the UI must treat them as absent.

## What was implemented

- **Migration 0069** (`server/migrations/0069_evolve_outcome.{up,down}.sql`): one `alter table evolve_settings add column outcome_enabled boolean not null default false, add column chat_check_enabled boolean not null default false`. Down drops both with `if exists` (re-runnable). Passes `lintMigration`.
- **Contracts** (`shared/contracts/src/evolve-loop.ts`): `EVOLVE_VERDICTS`, `EVOLVE_OUTCOME_RULES`, `EVOLVE_OUTCOME_DEMOS`, `EVOLVE_REVERT_WHY` (rules + demo), `EVOLVE_CHAT_BOUNDS` (question 300, answer 600, why 200, persona 40, answers 9, series 30; pinned equal to `MEASURE_BOUNDS` by a test, because the server image has no `evolve/` directory), `EVOLVE_OUTCOME_BOUNDS` (reason 300, journey 60, numbers 40 keys, key 40 chars), `EvolveOutcomeRecord`, `EvolveChatAnswer`; `EvolveSettings.outcomeEnabled/chatCheckEnabled` and the patch keys; `EvolveRunnerStatus.outcomes?` and `chat?`; the DTO changes above.
- **Store/schemas/routes** (`server/src/evolve-loop/`): `DEFAULTS`, `COLUMNS`, `readSettings`, `SettingsIn` carry both switches (the admin routes needed no change: PUT/GET use these). `outcomeOf(r)` (like `attackOf`: only on the row whose commit is the mission's current commit and whose row outcome is `live`; the stored JSON is rebuilt field by field by `readOutcome`, a malformed record reads as null). Revert join now also reads `evolve_reverts.requested_by` (`evolve-outcome` -> `outcome`, any other -> `thumbs`) and the revert mission's evolve state. `strategyEvidence` gains `outcome: verdict | null`.
- **CLI** (`server/src/cli/evolve-missions.ts`): see the exact lines below.
- **web/src/data/types.ts**: `EvolveInfo.outcome?: EvolveOutcomeRecord` (a test pins it equal to the contract type).
- **`server/src/cli/e2e-outcome-fixture.ts`** (refuses any database but `axion_e2e*` before connecting; tested). Usage `e2e-outcome-fixture.ts <M-id> x4 [<revert M-id>]`: four improve missions get live records with outcome kept / reverted (slower, missions journey, with `revert`) / skipped / error plus their `evolve_changes` rows; the optional fifth becomes the outcome check's revert in `needs_owner` (`evolve_reverts.requested_by = 'evolve-outcome'`); the runner status gets `outcomes` and `chat` (14-day series, 9 judged answers, one failed, one unscored). I also ran a scratch copy of it (guard removed, test schema) through the scorecard validators, then deleted the copy.
- **Registry**: `shared/contracts/src/metric-guard.ts` gains `e2eOutcomeFixture` (c66 writability test requires every writer of `missions` to be declared).
- **Test updates for the new shapes**: `contracts/validators.ts`, `contracts/coverage.test.ts` (the coverage run seeds an outcome record so `outcomeCheck` is non-null), `evolve3-web-parts.test.ts` fixtures, `evolve4-cli.test.ts` (evidence key list), `evolve2-runner-bodies.test.ts` (the host `DbSettings` pin leaves out the two new switches; **Task 4b must add `outcomeEnabled?` and `chatCheckEnabled?` to `DbSettings` in evolve/runner/limits.ts and list them optional in `HostSettingsView`**). There were no column pins in `evolve3-api` / `evolve5-attacker-api`, so nothing changed there.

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

## TDD evidence
- RED: the two new files before any implementation: `node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/evolve6-outcome-api.test.ts test/evolve6-outcome-cli.test.ts` -> 23 tests failed, 1 passed (ENOENT for migration 0069, settings keys missing, `outcome`/`chat-alert` unknown commands, ...).
- GREEN after implementation: 24/24 in the two files (api 10, cli 14 as run at the time; the follow-up commit adds a few cases: null `numbers` dropped, `last.score` null accepted).
- Wider runs after the final change:
  - Full server suite, once (before the follow-up commit): 240 files passed, 1 skipped; 5042 tests passed, 37 skipped, 0 failed (the run was detached; I waited for its `done` line and deleted its log).
  - After the follow-up: evolve6 x2, evolve2-runner-bodies and `test/contracts` re-run: 63/63. Earlier in the session: evolve2-evolve6 files + c80 lint test 238 tests, c66/c83/c72 writability and registry tests, migrate tests: all green after fixing the four pins listed above (evolve4 evidence keys, the coverage run, writability registry, web-parts fixtures).
  - `node --test evolve/runner/*.test.ts`: 494 pass, 0 fail.
  - `npx tsc --noEmit -p .` in `server/` and in `web/`: clean (after the follow-up too).
- What the tests pin (brief's list): migration expand-only and down works and re-runs, old-image insert gets both defaults; settings round-trip + audit + 400 on non-boolean; member 403; `settings-set`/`config` with both switches; `--by-system` only `evolve-outcome`, refused with `--by`, `requested_by`, first admin owner, text names the outcome check and not "Luca", audit actor; `revert_exists` (both orders), `not_live` (not live, another commit, a revert, missing mission); `outcome` writes only live + its commit, refuses 10 other states, `not_improve`, 24 bad bodies; `chat-alert` one per `at`, admin sees / member does not; sync bounds in both directions (9/10 answers, 30/31 series points, each text at the bound and one over, 12 other bad shapes) and old-shape payloads; `strategy-evidence` carries `outcome`; scorecard `outcomeCheck` only on the current live commit (an older row and a re-claimed mission give null), `revert.by`/`state`; an old runner's whole body set (file/next/progress/finish/settings-set/sync/thumbs revert) still accepted; the fixture refuses non-e2e databases.

## Self-review
- C6 rollout: every new CLI field is optional on input; `--by` revert path is unchanged (tested). The new image against schema 0068 would not work (migration runs first, as in step 5).
- Security: `--by-system` accepts exactly one literal; the revert text can never name a person; `readOutcome` rebuilds the record so nothing unknown reaches the API; `chat-alert` dedupe takes an advisory lock then reads the append-only audit chain.
- The `outcome` command also changes `summary`/`lastEvent` of a completed mission (see side effects); this is deliberate (the timeline shows the verdict) but is a visible change of a finished mission's summary line.
- Protected files touched (owner approves at go-live): `server/src/cli/evolve-missions.ts`, `server/src/evolve-loop/**`, `shared/contracts/src/evolve-loop.ts`, `server/migrations/**`.

## Concerns
1. `outcomeCheck` naming (first section).
2. `numbers` accepts and drops `null` values; `last.score` widened to nullable: both are supersets of the brief, made after checking Task 4a's actual output.
3. The sync refuses over-long texts instead of clipping (the brief says "within MEASURE_BOUNDS"). A refused sync loses the whole status and change rows for that tick, so Task 4b must clip first; if the controller prefers a lenient server, switching `.max(n)` to `cut(n)` in `RunnerIn` is a one-line change per field.
4. `evolve2-runner-bodies.test.ts`'s `HostSettingsView` currently omits the two new switches (the host copy does not have them yet); Task 4b must update `DbSettings` and that pin together.
5. No browser or live-database checks were possible or run (no Docker, no /srv, per the brief); the e2e fixture was only exercised through a scratch copy on the test schema.
