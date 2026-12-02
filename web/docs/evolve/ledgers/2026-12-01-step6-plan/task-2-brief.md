### Task 2: journeys, the contract and the markers (wave 1, after T0)

**Files:**
- `evolve/outcomes/journeys.mjs` (new; runs only when it is the main module)
- `evolve/outcomes/journey-contract.json` (final)
- `evolve/outcomes/journeys.test.ts` (pure helpers)
- `data-journey="<name>"` attributes in `web/src`: Overview page, Missions list and mission detail, the Agents directory (`/operations?tab=agents…`) and `AgentProfile`, `web/src/features/evolution/EvolvePage.tsx` (protected directory: owner-approved with this step), Settings, and the chat dock (input ready, and the posted message rendered as `chat-sent`)
- `web/scripts/api-journey-markers.mjs` (new browser check)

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
  - `consoleErrors` are `signature(text)`: numbers, hex/uuid ids, URLs' query strings and quoted literals stripped, bounded.
- **The GM-chat journey** posts one message and waits for `chat-sent`, never for an answer.
- **Pure exports:** `signature`, `resultLine`, `planRuns`.
- **`api-journey-markers.mjs`:**
  - It reads `../../evolve/outcomes/journey-contract.json`. The checks image has the Guard's evolve/ copy.
  - It creates its own mission (E2E_CONTRACT: DEMO missions are hidden), visits each contract route, and asserts that each marker becomes visible.

- [ ] **Tests first:**
  - `signature strips numbers, ids, query strings`;
  - `the plan gives one fresh context per round and side`;
  - `resultLine is the last line and parses with the Guard's parser` (import `journeysFromStdout` from T1 once merged; until then a local copy of the shape);
  - `every contract marker exists in web/src` (a node test grepping `web/src/**/*.{ts,tsx}` for each marker).
- [ ] Implement. Run `node --check`, web tsc, and the browser check via `api-e2e.sh`.
- [ ] Commit `evolve(6/journeys): the journey script, its contract and the data-journey markers`.

**Implements:** §4.3, S6-R12 (contract and markers). **Acceptance:** the browser check passes in the checks container, and the node tests are green.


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

## From the plan: Pre-flight rulings (bind where relevant: S6-P1 targets by IP, S6-P16 facts, S6-P17 member visibility)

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

## From the plan: Shared shapes (implemented in evolve/guard/measure-types.ts by Task 0; import, do not redefine)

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


---
## What Task 1 ACTUALLY passes (controller ruling PF-2: implement against this exactly; it overrides the plan's interface text where they differ)
## Interfaces for Tasks 2 and 3 (what T1 actually passes)

`I` = `<p>-measure-<8hex>`. `<outcomes>` = `cfg.evolveDir/outcomes`, the installed copy, mounted as a whole directory at `/guard`, read-only.

> **The scripts see only `/guard/*`, `/app/*` of the image and `/tmp`.**
> - They cannot import `../guard/*.ts`.
> - `journeys.mjs` must find Playwright via `createRequire('/app/web/package.json')('playwright')`.

### Journeys container
Image: the cached `<p>-build:browsers-<key>`.

Argv, pinned in effects-measure.test.ts:
```
docker create --name I-jour --network I-nb --init --log-opt max-size=10m --log-opt max-file=3 --shm-size=1g
  --read-only --tmpfs /tmp:rw,nosuid,nodev,size=1g --cap-drop ALL --security-opt no-new-privileges --user <worker uid:gid>
  -v <outcomes>:/guard:ro
  -e JOURNEY_TARGETS -e JOURNEY_PLAN -e JOURNEY_ACCOUNT -e JOURNEY_CONTRACT=/guard/journey-contract.json
  <p>-build:browsers-<key> node /guard/journeys.mjs
docker network connect I-nc I-jour
docker start -a I-jour            (timeout min(journeysTimeoutMs, the run's deadline))
```

Env:
- `JOURNEY_TARGETS` = `{"base":"http://<ip>:4190","cand":"http://<ip>:4190"}`, always both keys, base first;
- `JOURNEY_PLAN` = `[["base","cand"],["cand","base"],["base","cand"]]`;
- `JOURNEY_ACCOUNT` = `{"name":"Measure Owner","password":"<48 hex>","dev":"measure-owner-<16hex>"}` (the admin account);
- `JOURNEY_CONTRACT` = `/guard/journey-contract.json`.

There is **no HOME**: the env is the exact PF-2 list. Task 2 must not rely on HOME. If Chromium needs one, set `process.env.HOME = '/tmp'` in-process.

Result, checked by `journeysFromStdout`:
- The last stdout line is `AXION-JOURNEYS-RESULT {"v":1,"runs":[…]}`.
- There is exactly one run per (round 1..3, side in that round, contract journey name), in any order, with exactly the `JourneyRun` keys:
  - `readyMs` is null or 0..3,600,000;
  - `failedRequests` is a whole number of at most 100,000;
  - `consoleErrors` is a list of strings; the Guard keeps the first 10, redacts each and cuts each to 200.
- A line over 524,288 bytes is an error, and so is a non-zero exit (never parsed).

### Personas container
Image: the cached `<p>-build:deps-<key>`.

Argv, pinned:
```
docker create --name I-pers --network I-nb --init --log-opt max-size=10m --log-opt max-file=3
  --read-only --tmpfs /tmp:rw,nosuid,nodev,size=512m --cap-drop ALL --security-opt no-new-privileges --user <worker uid:gid>
  -v <outcomes>:/guard:ro
  -e PERSONA_TARGETS -e PERSONA_ACCOUNTS -e PERSONA_FACTS -e PERSONA_MODEL -e CLAUDE_CODE_OAUTH_TOKEN
  -e HTTPS_PROXY=<cfg.egressUrl> -e NO_PROXY=127.0.0.1,localhost,<ip base>,<ip cand> -e HOME=/tmp/home
  <p>-build:deps-<key> node /guard/personas.mjs
docker network connect I-nc I-pers     (A/B only; --chat-only: created on I-nc, no connect)
docker start -a I-pers                 (timeout min(personasTimeoutMs, the deadline))
```

Mounts: `/guard/personas.mjs`, `/guard/personas.json` and `/guard/judge.md`, read-only, because the whole outcomes dir is mounted.

Env:
- `PERSONA_TARGETS` = `{"base":…,"cand":…}`, or `{"cand":…}` for `--chat-only`;
- `PERSONA_ACCOUNTS` = 3 × `{"persona","name","password","dev"}`, in order owner (admin) / member / newcomer, with names "Measure Owner", "Measure Member" and "Measure Newcomer", one shared password, and `dev` = `measure-<persona>-<16hex>`;
- `PERSONA_FACTS` = the Facts JSON;
- `PERSONA_MODEL` = live.env's `CLOUD_MODEL<n>`, or `claude-opus-5-5` (the server default);
- `CLAUDE_CODE_OAUTH_TOKEN` = the value of `CLAUDE_CODE_OAUTH_TOKEN<n>`;
- `HTTPS_PROXY`, `NO_PROXY` and `HOME` are inline.

`/tmp/home` does **not** exist: `/tmp` is an empty tmpfs, so personas.mjs must `mkdir -p` it. NO_PROXY lists the two target IPs, so app traffic bypasses the proxy.

Result, checked by `personasFromStdout`:
- The last line is `AXION-PERSONAS-RESULT {"v":1,"questions":{owner:[3],member:[3],newcomer:[3]},"sides":{"base"?:{"personas":[…]},"cand":{"personas":[…]}}}`.
- `sides` has exactly the run's sides: base+cand for A/B, cand only for `--chat-only`.
- Each side has every persona exactly once, in any order.
- Each persona has exactly 3 answers with `turn` 1, 2 and 3. Each answer's `question` equals that persona's questions[i] **exactly**: the same questions on both sides (S6-R15).
- An answer has exactly the `ChatAnswer` keys:
  - `score` is null or an integer 1..5;
  - `ms` is null or 0..3,600,000.
- `judgeError !== null` means every score must be null.
- `judgeError === null` means every answer that did not fail must have a score; a failed answer may have none.
- No aggregate score anywhere (PF-4).
- Over 524,288 bytes, or a non-zero exit, is error `personas`.

Note on counts: `answersAsked` and `answersCaused` come from the Guard's own SQL in each copy, never from the script. Asked = human messages in gm/agent-direct threads past `max(messages.id)`. Caused = agent messages past it.

### Parser signatures (PF-3: THE parsers; import from `evolve/guard/measure.ts`)
```ts
journeysFromStdout(stdout: string, o: { plan: Side[][]; journeys: string[]; secrets: string[] }): JourneyRun[]
personasFromStdout(stdout: string, o: { personas: string[]; sides: Side[]; secrets: string[] }): { questions: Record<string, string[]>; sides: Partial<Record<Side, PersonaTranscript[]>> }
// both throw MeasureError('journeys' | 'personas', …) on any violation
```


Controller ruling T1-C4: the journeys container has NO HOME env; do not rely on HOME (personas.mjs must create /tmp/home itself).

## Parked from Task 0's review (carry into this task; PF-1 lets you reshape the contract)
- parseContract (evolve/guard/measure-types.ts) route rule: also refuse '//' anywhere, whitespace and control characters in routes (a protected judge file should not navigate off-origin). Add tests.
- Drop the fragile assertion `contractMarkers(c).length >= c.journeys.length` in evolve/guard/measure-types.test.ts (~line 76): PF-1 says the T0 test pins only that the installed contract parses.
