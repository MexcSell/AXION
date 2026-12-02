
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
