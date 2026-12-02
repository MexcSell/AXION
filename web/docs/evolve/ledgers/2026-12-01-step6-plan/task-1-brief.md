### Task 1: Guard, `axion-guard measure` (wave 1, after T0)

**Files:**
- `evolve/guard/measure.ts` (new, the pure core)
- `evolve/guard/effects-measure.ts` (new, the Docker side)
- `evolve/guard/effects-docker.ts`:
  - move `waitPg`/`waitHealthy` to exported module-level helpers taking `(docker, host, cfg)`;
  - extend the `sweepLeftovers` regex (line 776) to `(checks|boot|migrate|measure)` with the new suffixes, plus the egress disconnect.
- `evolve/guard/effects.ts` (`GuardEffects.measure…`, `makeEffects` wiring)
- `evolve/guard/deploy.ts` (`HistoryEntry.step` gains `'measure'`, plus `metrics?: MeasureMetrics`)
- `evolve/guard/cli.ts` (`Command` `measure`, `parseMeasure`, `USAGE`, the `main` case)
- `evolve/guard/config.ts`:
  - `measureTimeoutMs` (45 min), `journeysTimeoutMs` (20 min), `personasTimeoutMs` (30 min), `restoreTimeoutMs` (15 min);
  - `egressName` = the host of `egressUrl`, checked against `AXION_NAME_RE`;
  - `names().measure(id)`.
- `evolve/guard/test-run.ts`: extract `redactUntrusted(raw, secrets, max)` from `failureTail`, with no change in behaviour.
- `evolve/guard/testing.ts`: DockerSim gains `network create/rm/disconnect`, an `exec psql/pg_restore` hook and the IP inspect format.
- Tests: `evolve/guard/measure.test.ts`, `evolve/guard/effects-measure.test.ts`, plus additions in `cli.test.ts`, `effects.test.ts` (sweep) and `test-run.test.ts` (`redactUntrusted`).

**Interfaces:**
- **Usage:** `measure <cand 40-hex> (--base <40-hex> [--personas] | --chat-only)`.
- **Exit codes:** 0 measured (end ok), 1 error (end `ok: false`), 2 usage, 4 busy. Stdout prints `{sha, ok, failedStep?}`, display only.
- **The core:**
  - `runMeasure(fx: MeasureEffects, req: {cand, base: string|null, personas: boolean, chatOnly: boolean, state: GuardState, historyText: string, now: number}): Promise<{ok: true; metrics} | {ok: false; failedStep; reason}>`.
  - It writes `measure` start and end lines and is called under the lock after a sweep (as `test` does).
- **Pure helpers in measure.ts:**
  - `imageOf(state, sha)`: activeImage if activeSha matches, else previousImage if previousSha matches, else null;
  - `findDump(historyText, sha | null, backupsDir)`;
  - `appEnv({side, dbUrl, migrate, token?})`, the allow-list builder;
  - `migrateFlag(side, cand, base, chatOnly)` (S6-P7);
  - `ACCOUNTS`: 3 fixed persona/journey names (an admin and two members) with fixed `axion_dev` cookie formats;
  - `accountsSql(tenant, hash, devHashes)`;
  - `STAMP_SQL` (S6-R16): insert an `acknowledged` receipt for every message whose latest receipt is `queued`/`delivered`;
  - `FACTS_SQL` and `factsFrom(rows)`;
  - `answersCausedSql(sinceMessageId)`: agent messages in `gm`/`agent-direct` threads with `id > since`;
  - `journeysFromStdout`, `personasFromStdout` (strict: shape, bounds, redaction, nothing beyond `MEASURE_BOUNDS`);
  - `HASH_JS`: the fixed inline node code, run in the deps image, that prints the argon2 hash of `$AXION_MEASURE_PW` using `/app/server/node_modules/@node-rs/argon2`.
- **Order of a run:**
  1. images (`imageOf` + `docker image inspect`), the dump, the browsers/deps image (S6-P12);
  2. networks (S6-P9), the pgs, `pg_restore --no-owner --no-acl`, a restore check against the dump's `.json` manifest counts when present;
  3. facts (S6-P8);
  4. the hash container (`--network none`), accounts and stamping in each DB;
  5. token-less apps, health that reports exactly the expected commit, IPs (S6-P1), the journeys container;
  6. if `--personas`: stop the apps, stamp, record `max(messages.id)`, connect the egress, boot with the token, run the personas container, count answers (more than asked → `count` error);
  7. cleanup in `finally`.
- **`--chat-only`:** one copy (`-pgc`, `-appc`) of the live image, the token boot straight after stamping, no journeys.

- [ ] **Tests first (DockerSim, argv pinned like effects.test.ts):**
  - parse: `measure` usage errors (short sha, `--personas` without `--base`, `--chat-only` with `--base`, flags twice); exit 4 when the lock is held; history start/end lines;
  - `a base image that is not kept is error 'image' (nothing started)`;
  - `A/A: base == cand uses one image, both copies migrate`;
  - `the dump is the candidate's backup line; a path outside backups, a symlink or a non-.dump is refused`;
  - `restore and accounts run only in the measure pgs`;
  - `stamping runs before every token boot`;
  - `facts are read before any app container exists`;
  - `journeys get URLs by IP, the plan alternates, the script is mounted read-only from the installed evolve/outcomes`;
  - `a --personas run boots token-less for journeys, then again with the token`;
  - `answers caused beyond the asked count is error 'count'`;
  - `a malformed or oversized result line is an error, never metrics`;
  - `answers and signatures are redacted and bounded in the end line`;
  - every Security invariant 1–9 above, each its own test;
  - `sweep removes measure leftovers and disconnects the egress first`.
- [ ] **Trial (controller, trial Guard config, no live):** a real `measure` of two kept images confirms S6-P1 (IP), the restore, the account sign-in, and Chromium in a `--read-only` container (`--shm-size=1g`, `/tmp` tmpfs).
- [ ] Commit `evolve(6/guard): axion-guard measure (sandbox A/B, journeys, personas)`.

**Implements:** §4.2, §4.3 (orchestration), §4.4 (orchestration), S6-R8, S6-R9, S6-R13 (order), S6-R15 (facts, nonce input), S6-R16, S6-P1/P5–P9/P12/P13.

**Acceptance:**
- guard tests green;
- `axion-guard help` shows `measure`;
- the existing deploy, test and sweep tests are unchanged except the extended sweep regex.


---
## From the plan: Global constraints
## Global constraints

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

## From the plan: Pre-flight rulings (all bind; the ones T1 implements: S6-P1, P5, P6, P7, P8, P9, P12, P13, P16)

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

## From the plan: Security invariants (each one gets its own test in T1)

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

## From the plan: Shared shapes (already implemented by Task 0 in evolve/guard/measure-types.ts; import them, do not redefine)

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

## Consumers' interfaces (controller ruling PF-2: T1 passes these env names and mounts EXACTLY; Task 2 and Task 3 implement the scripts against what T1 writes)
**Interfaces:**
- **Env in:**
  - `JOURNEY_TARGETS` = `{base?, cand}` URLs;
  - `JOURNEY_PLAN` = `Side[][]`;
  - `JOURNEY_ACCOUNT` = `{name, password, dev}`;
  - `JOURNEY_CONTRACT` = the path of the mounted contract.
- **Out:** `AXION-JOURNEYS-RESULT {v:1, runs}`.
- **Playwright:** `createRequire('/app/web/package.json')('playwright')`. The browsers image has no `web/scripts`.
- **Contexts:** a fresh browser context per (round, side), with the `axion_dev` cookie set before navigation.
- **The sign-in journey** uses the real sign-in form. The others reuse that context's session.
- **Measures:**
  - `readyMs` runs from the first `goto` to the journey's last marker being visible (`waitForSelector`, 20 s; no sleeps);
  - `failedRequests` counts responses ≥ 400 of the same origin, without the 401 before sign-in;
**Interfaces:**
- **Env in:**
  - `PERSONA_TARGETS` (`{base?, cand}`), `PERSONA_ACCOUNTS` (3 × `{persona, name, password, dev}`), `PERSONA_FACTS` (Facts JSON), `PERSONA_MODEL`;
  - `CLAUDE_CODE_OAUTH_TOKEN`, `HTTPS_PROXY`, `NO_PROXY`, `HOME=/tmp/home`.
- **Mounts:** `/guard/personas.json` and `/guard/judge.md`, `:ro`.
- **Flow (S6-R15):**
  1. One no-tools `claude -p` call per persona writes 3 questions, from the brief only. No untrusted input reaches this call.
  2. For each side, each persona posts Q1..Q3 in its own GM channel through `POST /api/v1/channels/gm/messages`, with its session and csrf. It waits up to 90 s for an agent reply newer than its post. A timeout, or a system "could not answer" note, is `failed`.
  3. One judge call per (persona, side). It gets the facts and the transcript in a nonce-tagged untrusted block, with no side label.
- **Claude calls:**
  - flags as in `cliArgs`: `--tools ''`, `--strict-mcp-config`, `--setting-sources ''`, `--disable-slash-commands`, `--no-session-persistence`;
  - the prompt on stdin, never in argv;
  - a child env of PATH, HOME, the token and the proxy trio only.
- **Pure exports:** `questionsPrompt`, `parseQuestions`, `judgePrompt(nonce)`, `parseJudge(text, n)`, `chatScore(side)` (the mean, failed = 1), `resultLine`.
- **Out:** `AXION-PERSONAS-RESULT {...}`.
