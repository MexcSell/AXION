# Task 1 report: `axion-guard measure`

**Status:** DONE_WITH_CONCERNS. The concerns are small and listed at the end. Nothing blocks Tasks 2 and 3.

**Branch:** `evolve-step6` in /home/luca/AXION-s6. Base 04783c55.

**Commits:**
- `fa571eef` evolve(6/guard): waitPg/waitHealthy as module helpers, redactUntrusted from failureTail (no behaviour change)
- `d89d7e0f` evolve(6/guard): axion-guard measure (sandbox A/B, journeys, personas)
- `d97dbe53` evolve(6/guard): measure redacts container output and health text before any cut (invariant 5)

## What was implemented

### `evolve/guard/measure.ts` (new, the pure core, no I/O)
- `MeasureError(failedStep, message)`, where failedStep is one of `image backup restore accounts boot journeys personas count prepare`.
- `runMeasure(fx, req, {timeoutMs})`:
  - It refuses a malformed request before writing any history line.
  - It writes the `measure` start line, then exactly one end line: either `ok:true` with `detail` and `metrics`, or `ok:false` with `failedStep`, a redacted `reason` (at most 600 characters) and `detail`.
  - Order:
    1. images (`imageOf` and `fx.imageKept`);
    2. the dump (`findDump` and `fx.checkDump`);
    3. `fx.sandbox(plan)`;
    4. a second count check in the core (caused > asked gives error `count`);
    5. `fitEndLine`.
  - `--chat-only` requires the candidate to be `state.activeSha`, otherwise error `image`.
- Pure helpers:
  - `imageOf`, `findDump` (S6-P13, newest line wins, refuses a bad newest path rather than falling back), `migrateFlag` (S6-P7);
  - `chatTokenFrom` (S6-P6: `CHAT_MODEL=claude-<1..99>`, `CLAUDE_CODE_OAUTH_TOKEN<n>` required, `CLOUD_MODEL<n>` optional; errors name variables, never values);
  - `appEnv` (the allow-list; refuses any `DATABASE_URL` that is not this run's `<p>-measure-<8hex>-pg[b|c]` for that side);
  - `ACCOUNTS`, `devCookie` / `DEV_COOKIE_RE`, `ARGON2_RE`, `HASH_JS`, `accountsSql`;
  - `STAMP_SQL`, `MAX_MESSAGE_ID_SQL`, `answersAskedSql`, `answersCausedSql`, `countFrom`;
  - `FACTS_SQL` / `factsFrom` (S6-P16);
  - `RESTORE_TABLES`, `manifestCounts`, `restoreCountsSql`;
  - `journeysFromStdout`, `personasFromStdout`, `RESULT_LINE_MAX_BYTES` (= 4 × endLineBytes);
  - `fitEndLine`: cuts answers to 200 characters, then empties them, then empties `why`; verdict inputs are never trimmed; still too big gives error `prepare`.

### `evolve/guard/effects-measure.ts` (new, the Docker side)
- `measureOps(cfg, host, record): MeasureEffects` provides `imageKept`, `checkDump`, `sandbox`, `redact`, `now` and `record`.
- `checkDump`:
  - lstat of every path component from `/` down: no symlink, the leaf a regular file;
  - also refuses `:` or `,` in the path, because S6-P13's name regex allows `:` and that would break the `-v` spec.
- `sandbox(plan)` runs plan steps 1–7. Everything that needs no Docker object is checked before the first `network create`:
  - live.env (fail closed with `prepare` when it is unreadable);
  - the token;
  - the outcome files (lstat, regular files);
  - the contract (`parseContract`);
  - the cached images (S6-P12: exact key from `git show <cand>:<4 files>` plus the installed Dockerfiles; otherwise the newest tag from `docker image ls`; none gives `image` / `no cached browser image`);
  - the run-as users;
  - the manifest (O_NOFOLLOW, at most 1 MB).
- Cleanup in `finally`:
  1. `rm -f -v <all ctrs of the run>`;
  2. the egress disconnect from each own network, only if a connect was attempted;
  3. `network rm <nets>`.

### Other files
- `evolve/guard/effects-docker.ts`:
  - `containerState`, `waitHealthy(docker, host, cfg, name, timeoutMs?)` and `waitPg(docker, host, cfg, name)` are now exported module-level helpers; `DockerRun` type.
  - `sweepLeftovers`: the regex is now `^<p>-((checks|boot|migrate)-<8hex>(-(pg|run|app|sock))?|measure-<8hex>-(nb|nc|pgb|pgc|appb|appc|hash|jour|pers))$`, and it runs `network disconnect -f <net> <egressName>` for each `<p>-measure-<8hex>-n[bc]` network before `network rm`.
- `evolve/guard/effects.ts`: `GuardEffects.measure(): MeasureEffects`; `record` is shared.
- `evolve/guard/deploy.ts`:
  - `HistoryEntry.step` gains `'measure'`;
  - `failedStep` gains `MeasureFailedStep`;
  - new field `metrics?: MeasureMetrics`.
- `evolve/guard/cli.ts`:
  - `Command` `measure`, `parseMeasure`, USAGE, header comment;
  - the `main` case: lock, sweep, `readState` (unreadable is treated as null with a stderr note), the history text, `runMeasure` with `cfg.measureTimeoutMs`;
  - stdout `{sha, ok, failedStep?}`; exit codes 0, 1, 2 and 4.
- `evolve/guard/config.ts`:
  - `measureTimeoutMs` 45 min, `journeysTimeoutMs` 20 min, `personasTimeoutMs` 30 min, `restoreTimeoutMs` 15 min;
  - `egressName` = the host of `egressUrl`, checked against `AXION_NAME_RE` (loadConfig throws otherwise);
  - `names().measure(id)` returns `{id, nb, nc, pgb, pgc, appb, appc, hash, jour, pers}`; the id must be 8 lowercase hex.
- `evolve/guard/test-run.ts`: `redactUntrusted(raw, secrets, max)` is extracted from `failureTail`; both share `secretForms` and `stripAndRedact`. failureTail's behaviour is unchanged (its existing tests are untouched and green). redactUntrusted redacts the whole text first, then keeps at most `max` UTF-16 units from the start (never half a surrogate pair), trimmed.
- `evolve/guard/testing.ts` (DockerSim):
  - networks: `network create` / `rm` / `disconnect`; `rm` refuses a network that still has a container on it, so a missing disconnect fails a test;
  - a `pg` hook for `docker exec [-u root] <pg> psql|pg_restore …`;
  - per-container IPs and the `{{(index .NetworkSettings.Networks "<net>").IPAddress}}` inspect format.

## TDD evidence

**Order.**
1. I did the pure refactor first: waitPg/waitHealthy and the `redactUntrusted` extraction. The guard suite stayed at 205/205 with no test edits.
2. Then I wrote the config fields and the DockerSim additions (test infrastructure).
3. Then all new tests, run RED.
4. Then the implementation.

Because of that order, the `redactUntrusted` and `config (step 6)` tests passed on their first run.

**RED** (`node --test evolve/guard/*.test.ts`, before measure.ts, effects-measure.ts, the sweep and the CLI change):
```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/home/luca/AXION-s6/evolve/guard/measure.ts' imported from .../effects-measure.test.ts
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/home/luca/AXION-s6/evolve/guard/measure.ts' imported from .../measure.test.ts
ℹ tests 213  ℹ pass 207  ℹ fail 6
✖ parseArgs measure: ... — Error: unknown command "measure"
✖ main measure: usage errors exit 2; a held lock exits 4 ...
✖ main measure: start and end history lines; ...
✖ sweep removes measure leftovers and disconnects the egress first
✖ evolve/guard/effects-measure.test.ts (module not found)
✖ evolve/guard/measure.test.ts (module not found)
```

**GREEN**:
```
node --test evolve/guard/*.test.ts   → ℹ tests 251  ℹ pass 251  ℹ fail 0
node --test evolve/runner/*.test.ts  → ℹ tests 421  ℹ pass 421  ℹ fail 0
```

**Typecheck.** A scratch tsconfig covered every `evolve/guard/*.ts` (strict, the server's @types). The new and changed sources have no errors. The only remaining errors are 3 that already existed in test files and are untouched: deploy.test.ts:585, test-run.test.ts:214 and test-run.test.ts:250.

**Acceptance:**
- `axion-guard help` shows `measure` (tested).
- The existing deploy, test and sweep tests are unchanged: the diff of the existing test files removes only two import lines, to add `names` and `redactUntrusted`. The sweep test's pinned line list is unchanged.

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

## What the real-Docker trial must confirm (the controller's job; not run here)
1. **S6-P1:** the IP inspect format returns the copy's IPv4 on an `ISOLATED_NET` network (`inhibit_ipv4` affects only the host side). Vite preview accepts `Host: <ip>:4190`.
2. **Two networks:** `docker create --network nb` + `network connect nc` + `start -a` gives the judge container both networks and streams its stdout and stderr, and `start -a`'s exit code is the container's.
3. **The restore:**
   - The host's `pg_dump` version must be readable by `postgres:16-alpine`'s `pg_restore` (a newer archive header is refused).
   - `drop schema public cascade; create schema public;` followed by `pg_restore --no-owner --no-acl` must exit 0.
   - The manifest counts must match.
   - `docker exec -u root` must read the mode-600 axion-owned dump through the `:ro` bind mount.
4. **The hash:** `node -e HASH_JS` works in the deps image, as the worker uid, with `--read-only` and `--network none`.
5. **The account sign-in:** `POST /api/v1/auth/connect` with the `axion_dev` cookie gives `signedIn`, not a 202 waiting state. This proves the sha256 client_id and approved device.
6. **Apps with `--cap-drop ALL --security-opt no-new-privileges`** (added beyond bootOffline's line) boot and report health:
   - the base with `AXION_MIGRATE_ON_START=0` on the restored schema;
   - the candidate with `=1`, migrating the restored data within the 180 s health timeout.
7. **Chromium** runs in a `--read-only` container with `--shm-size=1g` and a `/tmp` tmpfs, as the worker uid, with no HOME set.
8. **The egress:** `network connect`/`disconnect -f` to and from the measure networks works for the egress container. The claude CLI in the personas container and the token-booted apps reach the model through it.
9. **Cleanup:** after a run and after a killed run plus `sweepLeftovers`, no `<p>-measure-*` container or network is left, and the egress is back on its own networks only.
10. **The stamp:** the responder's startup sweep (leader acquire) answers nothing old in a token boot (S6-R16), and `answersCaused` equals the questions asked.
11. **No symlink on the real backups path:** no component of the real `cfg.backupsDir` path (for example `/srv` or `/srv/axion-evolve`) may be a symbolic link. Otherwise `checkDump` refuses every run.
12. **`noexec` tmpfs:** the personas container's `/tmp` tmpfs is `noexec` by Docker's default, and `HOME=/tmp/home` is on it. The live slot and bootOffline never ran `claude` like that, so the trial must confirm the Claude CLI works there. If it does not, add `exec` to that tmpfs.

## Self-review against the 9 Security invariants

1. **No host port, no host data.**
   - Enforced: effects-measure.ts. No `-p`, no host network, no `--env-file` anywhere. The only `-v` sources are the dump (`:ro`, line 251) and `<outcomes>:/guard:ro` (lines 295, 323). `checkDump` (line 364) refuses an unmountable path. The pg containers mount only the one dump file.
   - Test: effects-measure.test.ts:433 `invariant 1: measure argv never publishes a port or mounts live data`. It covers A/B, personas and chat-only runs, and checks that every mount is `:ro` and none is data, socket or secrets.
2. **No live DB.**
   - Enforced: measure.ts:120/130 (`SANDBOX_DB_RE` in `appEnv`; any other URL throws). live.env is read only for redaction and the token (effects-measure.ts:148). The pg URLs are built from this run's names.
   - Test: :455 `invariant 2: the live database URL never reaches the sandbox`. The live URL and its password appear in no argv and no env value; all 4 `DATABASE_URL`s match `I-pg[bc]`.
3. **Env allow-list.**
   - Enforced: measure.ts:129 `appEnv`. The token goes only through `bootAll(token)` in the personas phase (effects-measure.ts:320+) and the personas create. Every live.env value is name-only in argv, with its value in the docker CLI env.
   - Tests: :470 `invariant 3: app env is the allow-list; the token only with --personas` pins the full app argv, the env keys, the token holders (appb, appc, pers), and that the token is never in argv or history; a bad CHAT_MODEL gives `prepare` with nothing started. Also measure.test.ts `appEnv (S6-P6)` and `chatTokenFrom`.
4. **No candidate file in the judge.**
   - Enforced: effects-measure.ts:243 `HARDENED` plus hash (276), journeys (295) and personas (323). The images come only from `cachedImage` (S6-P12). The scripts come only from `<outcomes>`, after the lstat checks (line 152).
   - Test: :500 `invariant 4: …`. It checks no app image, browsers vs deps, the hardening flags, the worker uid and the mount source, plus the exact-key, newest-tag and none cached-image paths.
5. **Untrusted text.** Everything is redacted on the WHOLE text first and cut only after that.
   - Enforced:
     - `redactUntrusted` (test-run.ts:267) is applied in `journeysFromStdout`, `personasFromStdout` and `factsFrom` (measure.ts);
     - the parsers' own error messages quote only redacted text, and `countFrom` quotes nothing;
     - a judge container's non-zero-exit output goes through `outputTail` (effects-measure.ts:104): failureTail on the last 64 KB, then the last 400 redacted characters, so the end of the output is kept;
     - a boot failure's reason holds only the Guard's own wording (effects-measure.ts:227). waitHealthy's cut of the health body is never stored or logged; the app's last log lines go to host.log redacted whole;
     - a wrong commit is printed only when it is 40 hex (line 231);
     - every end-line reason is redacted again in the core (measure.ts, through `fx.redact`).
     - Secrets: live.env values, both pg passwords, the sandbox password and the dev cookies.
     - The size check comes before any regex (`resultJson`); `fitEndLine` bounds the line.
   - Tests:
     - :403 `answers and signatures are redacted and bounded in the end line`;
     - :537 `invariant 5: untrusted text is stripped, redacted and bounded before history (reasons and logs too)`. It includes 3 straddle cases with the token across each cut the first version made: container output 4000 from its end, a health body at 200, the commit at 80. No 8-character piece of the token may appear in history, the logs or the reason. Each case was confirmed to fail on d89d7e0f and pass on d97dbe53.
     - :382 `a malformed or oversized result line is an error, never metrics`;
     - measure.test.ts: the parser and redaction tests;
     - test-run.test.ts:967 `redactUntrusted`.
   - The nonce-tagged judge block and the strict judge parse belong to Task 3.
   - Known limit, inherited from failureTail: a secret with an embedded newline or tab is not joined again, because `\n` and `\t` are not stripped.
6. **Verdict out of reach.**
   - Enforced:
     - metrics go only into the history end line (measure.ts:556);
     - the CLI prints `{sha, ok, failedStep?}` only (cli.ts `case 'measure'`);
     - nothing is read from a container file (no `docker cp`);
     - facts come from the base copy (effects-measure.ts:272).
   - Test: :552 `invariant 6: the verdict inputs come only from the history end line …`, plus :261 (facts from pgb).
   - Protecting `evolve/runner/outcome.ts` and `evolve/outcomes/**` is protected.txt's existing `evolve/**`; T1 changes nothing there.
7. **Live untouched.**
   - Enforced:
     - SQL goes only through `psql()` (effects-measure.ts:198), which refuses any container that is not this run's pg; pg_restore goes only into `c.pg` (258);
     - no writeState, slot, front or git ref is called anywhere in measure;
     - runMeasure never writes `event:'outcome'`.
   - Tests:
     - :562 `invariant 7: measure never touches state.json, slots or the front` (CLI end to end): state.json bytes unchanged, no blue/green/front/update-ref/backup.sh line, only measure start and end lines;
     - :196 `restore and accounts run only in the measure pgs`.
8. **Shared egress.**
   - Enforced: effects-measure.ts:188 `ownNet()` guards the connect (320) and the disconnect (351). The sweep disconnects only on `^<p>-measure-<8hex>-n[bc]$` (effects-docker.ts:786/792).
   - Tests: :576 `invariant 8: …` (personas, chat-only and a failing personas run: the egress ends on exactly its own networks); effects.test.ts:1465 `sweep removes measure leftovers and disconnects the egress first`.
9. **Cleanup.**
   - Enforced: effects-measure.ts:348–352, in `finally`. Nothing is created before the try.
   - Test: :588 `invariant 9: everything of the run is removed, also after a boot failure`. It covers ok runs, an unhealthy app, a wrong commit, a count error and a pg that never gets ready; DockerSim's `network rm` fails while a container is still attached.

The brief's other named tests are effects-measure.test.ts:142, 151, 165, 196, 241, 261, 278, 322, 372, 382 and 403; cli.test.ts:695, 709 and 724; effects.test.ts:1465.

## Concerns

1. **S6-P6 gap: the model fallback.** `claude-cli.ts:141` falls back to an unnumbered `CLOUD_MODEL` when `CLOUD_MODEL<n>` is absent. The allow-list passes only `CLOUD_MODEL<n>`, as ruled, so a live.env with only `CLOUD_MODEL` gives the sandbox, and PERSONA_MODEL, the server default `claude-opus-5-5`. Live may then use another model. I followed the brief. The controller may want to allow `CLOUD_MODEL` as well.
2. **`egressName` in loadConfig is now fail-closed.** Any `AXION_GUARD_EGRESS` whose host is not an axion name (dotted, an IP, or not `axion…`) makes every Guard command fail to load its config. The installed default `axion-egress` and trial names like `axion-trial-egress` pass.
3. **Sandbox apps.** They run as `cfg.osUser`, as bootOffline does, not as the worker. They are not `--read-only`, because vite preview writes `.vite-temp`. `--cap-drop ALL --security-opt no-new-privileges` is added. The trial must confirm they boot.
4. **Choices I made where the brief was silent:**
   - Facts are read and recorded on every run, journeys-only too.
   - failedStep mapping: re-stamping counts as `accounts`, reading `max(id)` as `count`, an end line that does not fit as `prepare`, and a missing outcome file, token or unreadable live.env as `prepare`.
   - An unreadable state.json in the CLI is treated as "no image kept" (error `image`, with a stderr note), so the runner always gets an end line.
5. **Token-less apps are removed, not stopped,** between journeys and personas (`rm -f -v appb appc`). This is safe because the stamp follows; the names are then reused for the token boot.
6. **Size.** measure.ts is 567 lines and effects-measure.ts 372, which is proportionate to the work. Nothing unrelated was restructured.

---

## Fix round 1 (review findings I1, I2)

**Commit:** `94f36aca` fix(evolve/6 guard): measure end line always fits (byte-aware signature cut, else journeys); the deadline bounds every docker call of a run.

Nothing outside these two findings changed.

### I1: the candidate could force `prepare` by overflowing the end line

**Changes**
- `measure.ts` `cutToBytes(s, maxBytes)`:
  - It returns the longest prefix whose JSON string body is at most `maxBytes` UTF-8 bytes. An escaped `"` or `\` counts 2 bytes, CJK 3, an emoji 4.
  - It never leaves half a surrogate pair.
  - It is deterministic: the same signature always gives the same cut.
- `fitEndLine` keeps its old steps (answers to 200 characters, then emptied, then `why` emptied). After them, every console signature is cut to `SIGNATURE_BYTE_STEPS` = 120, 60, 30 and 16 bytes in turn.
  - The cap is the same for every signature within a step, so equal signatures stay equal, and the verdict's rule 3 still matches them.
  - Each run's count of signatures and every verdict number stay untouched.
  - If the line still does not fit, the error is `journeys`, never `prepare`.
  - `prepare` remains only for an over-size end line without metrics, which cannot happen for measure.
- Bounds: a contract allows at most 60 runs. At 16 bytes per signature, the journeys part is about 25 KB, well under 131,072, so any candidate output now fits.

**Covering tests**
- `measure.test.ts:316` `fix round 1 (I1): multi-byte and JSON-escaped console signatures that overflow the end line are cut by bytes, …` (new):
  - 36 runs (a 6-journey contract) × 10 signatures of CJK, `"\` pairs, emoji and mixed text; the uncut line is over 131,072 bytes.
  - After fitEndLine the line fits; every cut is a prefix with no half surrogate; the count stays 10; equal signatures stay equal in all 36 runs.
  - `cutToBytes` is deterministic and within the cap at every step.
  - Through `runMeasure`, the result is `ok:true`.
- `measure.test.ts:297` `fitEndLine: …` (amended): the "still too big" case now uses 1,500 runs (beyond any contract) and expects `journeys` instead of `prepare`. The old 80-run case now fits.
- **RED on the pre-fix code:** the same 36-run input, fed to the old `fitEndLine`, gave `failedStep prepare: the measure metrics do not fit the 131072-byte end line even without the answer texts`. The new code gives `fits`.

### I2: the run-time limit was not enforced as a whole, and no test covered it

**Changes**
- `effects-measure.ts`:
  - One `deadline` per run: the core's start plus `measureTimeoutMs`, passed to `imageKept(tag, deadline)` and in `plan.deadline`. `runMeasure` now takes the start time once and uses it for both the start line and the deadline.
  - Every docker call of the run (`docker` / `must` / `psql`, the hash, the boots, the health polls, network connect, the judge containers, `git show`) gets `timeoutMs = min(its own limit, time left)`. Once the time is up, no call starts; it throws.
  - The waits are bounded too: `waitHealthy(…, budget(healthTimeoutMs))` and `waitPg(…, budget(90 s))`.
  - The error becomes the running step's failedStep: the phase inside the sandbox, `image` for the image checks and cached-image lookup.
  - Only the cleanup (`raw`) runs past the deadline, so everything is still removed.
- `effects-docker.ts`: `waitPg` gains an optional `timeoutMs` (default 90 s, as before; deploy behaviour unchanged).
- `testing.ts`: `Call` records `timeoutMs` when the caller passed one. It is an optional field; no existing test compares whole Call objects, and argv assertions are unchanged.

**Covering tests**
- `effects-measure.test.ts:631` `fix round 1 (I2): the restore, journeys and personas limits are pinned, and every docker call of the run is bounded by the deadline` (new):
  - Every in-run docker call has a limit.
  - pg_restore = 15 min, start -a jour = 20 min, start -a pers = 30 min, psql = 120 s, git show = 60 s.
  - A 10-minute run gives restore and both containers exactly 10 min.
  - When 9.5 of the 10 minutes pass at the first restore, every later docker call gets at most 30 s.
- `effects-measure.test.ts:668` `fix round 1 (I2): once the deadline passes mid-run, the step running fails (ok:false) and everything of the run is removed` (new). Three cases:
  - the deadline passes during the restore, giving `restore`;
  - an app never healthy with a 60 s run: the wait ends at the deadline, not after 180 s, giving `boot`;
  - a journeys container that came back after the deadline in a `--personas` run: the next step, giving `boot`.
  - In each case the end line is `ok:false` with no metrics, no measure container or network is left, the egress is back on its own networks, and the cleanup ran after the deadline.
- `measure.test.ts:378` `runMeasure: start and end lines; …` (amended): `deadline` is now checked as the start line's time plus `MEASURE_TIMEOUT_MS`, and plus 600,000 with `{timeoutMs: 600_000}`. Before, it compared the value with itself.
- **RED on the pre-fix code** (new tests, with the pre-fix measure.ts, effects-measure.ts and effects-docker.ts):
  ```
  node --test --test-name-pattern="fix round 1" evolve/guard/effects-measure.test.ts
  ✖ fix round 1 (I2): the restore, journeys and personas limits are pinned, and every docker call of the run is bounded by the deadline
  ✖ fix round 1 (I2): once the deadline passes mid-run, the step running fails (ok:false) and everything of the run is removed
  ℹ tests 2  ℹ pass 0  ℹ fail 2
  ```

### Commands and output (after the fix)
```
node --test evolve/guard/measure.test.ts evolve/guard/effects-measure.test.ts   → ℹ tests 43  ℹ pass 43  ℹ fail 0
node --test evolve/guard/*.test.ts                                               → ℹ tests 254 ℹ pass 254 ℹ fail 0
node --test evolve/runner/*.test.ts                                              → ℹ tests 421 ℹ pass 421 ℹ fail 0
```
tsc (scratch strict config over evolve/guard/*.ts): no new errors; only the 3 errors already in old test files remain.

### Notes
- A cut can make two different signatures that share their first 16 bytes equal. That happens only on a line that would not otherwise fit, and it is the price of always measuring.
- `failedStep` after the deadline is the step running when the time ran out. A container that returns late fails the next step, because its own call was already bounded by the time left.
