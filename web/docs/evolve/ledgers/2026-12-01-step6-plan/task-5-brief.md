### Task 5: server, migration 0069, CLI, settings, DTOs (wave 1)

**Files:**
- `server/migrations/0069_evolve_outcome.{up,down}.sql`: `add column outcome_enabled boolean not null default false, add column chat_check_enabled boolean not null default false`; the down file drops both
- `shared/contracts/src/evolve-loop.ts`:
  - `EVOLVE_VERDICTS = ['kept','reverted','skipped','error']`;
  - `EvolveOutcomeRecord {verdict, reason, rule?, journey?, numbers?, personas?, personasSkipped?: 'cap', demo?, revert?: {mission}, at}`;
  - `EvolveSettings.outcomeEnabled` / `chatCheckEnabled` and the patch keys;
  - `EvolveRunnerStatus.outcomes?: {kept, reverted, error, skipped, sinceDays: 7}` and `chat?: {series: {day, score: number|null, failed}[], last: {at, score, failed, answers: {persona, turn, question, answer, score: number|null, failed, why}[]} | null}`;
  - `EvolveChangeDto.outcome` and `revert.by/state` (S6-P15)
- `server/src/evolve-loop/{store,schemas,routes}.ts`: `COLUMNS`, `DEFAULTS`, `readSettings`, `SettingsIn`; `outcomeOf(r)` like `attackOf` (only on the mission's current live commit); the revert join; `strategyEvidence` gains `outcome: verdict | null`
- `server/src/cli/evolve-missions.ts`:
  - `EVOLVE_SHAPE.outcome`;
  - `file --origin revert … --by-system evolve-outcome [--why broken|slower|console|chat|demo]`: the owner is `firstAdmin`, `requested_by = 'evolve-outcome'`, `presentation.filedBy = 'evolve-outcome'`, audit actor `axion-evolve` with action `evolve.revert.outcome`, and the text names the outcome check, never a person (S6-R14);
  - `outcome <M-id>` (S6-P3);
  - `chat-alert` (S6-P10);
  - `config`/`settings-set` with both switches;
  - `sync` with `RunnerIn.outcomes?` and `chat?` (strict, bounded: answers ≤ 9, texts within `MEASURE_BOUNDS`, series ≤ 30);
  - `readsStdin` additions; `COMMANDS`/usage text
- `web/src/data/types.ts`: `EvolveInfo.outcome?: EvolveOutcomeRecord`
- `server/src/cli/e2e-outcome-fixture.ts`: refuses any database but `axion_e2e*`, like `e2e-attacker-fixture.ts`. It seeds kept, reverted (plus a needs_owner revert), skipped and error records, and a status with `outcomes` and `chat`.
- Tests: `server/test/evolve6-outcome-api.test.ts`, `server/test/evolve6-outcome-cli.test.ts`; update the settings-key pins in `evolve3-api.test.ts` / `evolve5-attacker-api.test.ts` where they list columns.

- [ ] **Tests first:**
  - the migration is expand-only (`lintMigration`) and its down file works;
  - settings round-trip; a member gets 403; `settings-set` takes both switches;
  - `--by-system` accepts only `evolve-outcome`, refuses with `--by`, records `requested_by`, and the owner is the first admin;
  - `revert_exists` on a second filing; `not_live` for a mission that is not live or another commit;
  - `outcome` writes only on a live mission and its commit, and refuses running or failed ones;
  - `chat-alert` makes one notification per `at`;
  - `sync` accepts and refuses bounds, and still accepts an old-shape payload;
  - `strategy-evidence` carries `outcome`;
  - the scorecard DTO has `outcome` only on the current live commit, and `revert.by` / `state`;
  - an old runner's bodies are still accepted.
- [ ] Run the evolve6, evolve2–5 vitest files, the migration lint, and server + web tsc. Commit `feat(evolve/6): outcome switches (0069), outcome record, revert by the outcome check, chat alert`.

**Implements:** §4.7 (settings, the server side of the CLI), S6-R7, S6-R14, S6-P3/P10/P15.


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

## From the plan: Pre-flight rulings (T5 implements S6-P3, S6-P10, S6-P15; the rest is context)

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

## From the plan: Shared shapes (MEASURE_BOUNDS in evolve/guard/measure-types.ts are the sync bounds)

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

## Facts from earlier tasks (binding)
- The runner's own outcome log type is `OutcomeRecord` in evolve/runner/outcome.ts (Task 4a). It is NOT the contracts type. Your `EvolveOutcomeRecord` (shared/contracts) is the mission-record shape the CLI `outcome <M-id>` stores and the UI reads. Keep the two separate, and make the CLI accept what the plan's T4b text says the runner will send: `{verdict, reason, rule?, journey?, numbers?, personas?, personasSkipped?: 'cap', demo?, revert?: {mission}, at}`.
- The verdict values are 'kept' | 'reverted' | 'skipped' | 'error'. The rule values are 'broken' | 'slower' | 'console' | 'chat'. `--why` also allows 'demo'.
- Rollout pattern C6 (step 5): every new CLI field must be optional, and an old-shape payload must still be accepted, because a runner image older than this server may sync.
