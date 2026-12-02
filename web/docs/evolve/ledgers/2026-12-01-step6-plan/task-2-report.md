# Task 2 report: journeys, the contract and the markers

Commit 4f4e4184 `evolve(6/journeys): the journey script, its contract and the data-journey markers` on evolve-step6. Nothing pushed; no /srv, no Docker.

## What was implemented
- `evolve/outcomes/journeys.mjs` (new, Guard-owned). Pure exports: `signature`, `planRuns`, `stepsOf`, `resultLine`; `main()` runs only when the file is the main module.
  - Env in: JOURNEY_TARGETS / PLAN / ACCOUNT / CONTRACT (exactly the PF-2 list). No HOME is assumed; `process.env.HOME='/tmp'` is set in-process. Playwright comes from `createRequire('/app/web/package.json')('playwright')`.
  - One browser, one fresh context per (round, side) from `planRuns(plan)`, with the `axion_dev` cookie added (by `url`) before the first navigation. 1440x900, reducedMotion.
  - The contract journey named `sign-in` runs first in each context and signs in through the real form (Name / Password labels, Connect button): the one place not reached through a marker. If a contract has no `sign-in` journey the context signs in silently first. If sign-in fails, the other journeys of that context are recorded `ok:false` at once (no 20 s waits).
  - Each journey: `goto` route (domcontentloaded), then `stepsOf(j)`: wait `ready`; click first `open`; wait `then`; post (fill + Enter into `then ?? ready`); wait `sent` containing a per-run nonce (so a message from an earlier round never counts). All waits are `waitForSelector` (visible, 20 s), no sleeps. `readyMs` = first goto to the last step; null when not ok.
  - `failedRequests`: same-origin responses >= 400, ignoring 401 during the sign-in journey. `consoleErrors`: `signature()` of console errors and page errors (deduped; the pre-sign-in "Failed to load resource ... 401" is dropped during sign-in).
  - Output: last stdout line `AXION-JOURNEYS-RESULT {"v":1,"runs":[...]}`; exit 0 after running, exit 1 on an infrastructure error (bad env, browser launch). Progress goes to stderr.
- `evolve/outcomes/journey-contract.json` (final, PF-1 reshape, parses with unchanged parseContract rules).
- `data-journey` markers (one attribute each, no behaviour or layout change).
- `web/scripts/api-journey-markers.mjs`: the browser check (not added to e2e-scripts.txt, per PF-5).
- Parked Task 0 changes: `parseContract` now refuses `//` anywhere, whitespace and control characters in a route (new tests in measure-types.test.ts, incl. a valid query-string route); the fragile `contractMarkers(c).length >= c.journeys.length` assertion is dropped.

## Final contract
| journey | route | ready | open | then | post / sent |
|---|---|---|---|---|---|
| sign-in | /overview | overview-ready | | | |
| overview | /overview | overview-ready | | | |
| missions | /missions | missions-ready | mission-row | mission-ready | |
| agents | /operations?tab=agents&sub=directory | agents-ready | agent-row | agent-profile-ready | |
| evolution | /evolve | evolve-ready | | | |
| settings | /settings | settings-ready | | | |
| gm-chat | /overview | chat-launch | chat-launch | chat-ready | post / chat-sent |

Markers (13 attributes in 12 files, 12 distinct names) and where they live:
- overview-ready: web/src/pages/Overview.tsx:37 (page root)
- missions-ready: web/src/pages/Missions.tsx:330 (list box); mission-row: Missions.tsx:366 (each row); mission-ready: Missions.tsx:156 (`mw-main`, only when a mission is selected)
- agents-ready: web/src/pages/Agents.tsx:57 (card grid, only after the catalog loaded); agent-row: web/src/components/agents/AgentCard.tsx:18 (name link); agent-profile-ready: web/src/pages/AgentProfile.tsx:50 (header section)
- evolve-ready: web/src/features/evolution/EvolvePage.tsx:91 (protected dir; only once the scorecard data loaded)
- settings-ready: web/src/pages/Settings.tsx:46 (page root)
- chat-launch: web/src/components/layout/TopBar.tsx:128 (chat button); chat-ready: web/src/features/chat/ChatView.tsx:181 (composer textarea, `compact` = the dock/agent chat); chat-sent: ChatView.tsx:74 (the viewer's own human bubble)

Note: mission-ready / `/missions` already auto-selects the first mission, so that step is satisfied right after the click; it still proves the mission workspace rendered. chat-sent is on every own human bubble, which is why the script matches the nonce text.

## TDD evidence
- RED: `node --test evolve/outcomes/journeys.test.ts` failed before journeys.mjs existed (ERR_MODULE_NOT_FOUND, 1 failed file, 0 tests).
- GREEN: `node --test evolve/outcomes/*.test.ts evolve/guard/*.test.ts` -> tests 261, pass 261, fail 0 (guard was 254; +7 in journeys.test.ts: signature, plan, stepsOf, resultLine parses via the Guard's `journeysFromStdout`, resultLine keys/bounds, installed contract, every marker exists in web/src).
- `node --check evolve/outcomes/journeys.mjs` ok. `npx tsc --noEmit -p .` in web/: clean.
- Browser check: `./scripts/api-e2e.sh api-journey-markers.mjs` (with E2E_DATABASE_URL=axion_e2e6, ports 5392/5393 so as not to touch the default lane): 17 PASS, "all checks passed" (every marker visible, mission row and agent row clicked, chat message rendered as chat-sent).
- Script trial (not Docker): ran `journeys.mjs` itself against the throw-away e2e stack, `env -u HOME`, 3 rounds alternating, signing in through the real form with the dev cookie. 42 runs printed, all journeys ok except `missions` (the e2e DB has no visible mission, so no mission-row: failed in 20 s as data, as intended). Result line shape was as expected; the test proves it parses.

## What the real-Docker trial must confirm
1. Chromium launches in the browsers image as the non-login worker uid with --read-only, no HOME, cap-drop ALL, no-new-privileges, default seccomp (Playwright passes --no-sandbox by default); PLAYWRIGHT_BROWSERS_PATH=/ms-playwright is used as is.
2. `http://<IP>:4190` (vite preview of the built app) loads, and the `axion_dev` cookie (set by url on the IP host) is accepted by the API behind the proxy; the stamped owner device is approved so the form lands on the shell, not the waiting screen.
3. The sandbox dump has at least one visible mission (mission-row) and the agents catalog loads; otherwise `missions` fails identically on both sides.
4. The GM post on a token-less copy still renders the human bubble (chat-sent) and the /overview chat-launch button is visible at 1440x900.
5. Run time: 6 contexts x 7 journeys; a healthy run is well under a minute, a dead copy costs up to 20 s per journey (sign-in failure short-circuits the rest of its context).
6. A failed-request baseline on preview: the dev-server run showed 2 x 403 on font files (vite dev `@fs` symlink artifact, not expected on preview) plus the 401s the sign-in journey ignores. A non-zero baseline is equal on both sides anyway.

## Self-review
- S6-R12: journeys use only contract routes and markers; the sign-in form (labels Name/Password, button Connect) is the single exception and is documented in the file header. If the sign-in UI changes the sign-in journey fails on both sides equally, but the candidate could then show "broken". Parked as a concern.
- No sleeps; every wait is waitForSelector at 20 s (goto/click/fill carry the same 20 s timeout).
- Result line always has exactly the 7 JourneyRun keys, whole numbers, <= 10 signatures of <= 200 chars (cleanRun), and drops all signatures if the line would pass 400 kB (parser limit 524,288). The parser (journeysFromStdout) is imported, not copied.
- Web diff is attribute-only (13 lines); tsc clean. The EvolvePage change is in the protected directory (owner approves at go-live).
- The browser check sets `process.env.DATA_MODE='api'` itself and imports `_session.mjs` dynamically, because `_session.mjs` reads DATA_MODE at load and the plain-name form of api-e2e.sh does not export it.

## Concerns
- Browser check needs `E2E_DATABASE_URL` to an axion_e2e* database in this worktree (server/.env here has only TEST_DATABASE_URL); I used axion_e2e6 and ports 5392/5393. It was not run on the default ports 5192/5193.
- The sign-in form selectors are label-based, not markers (see above). Adding `data-journey` markers on the form would need contract fields parseContract does not have.
- `chat-ready` is gated on the composer's `compact` prop, which is also true for the agent-profile chat and the job-search chat; harmless for the contract routes (the dock is the only chat on /overview).

## Fix report: ruling T2-C2 (sign-in form found by markers, not labels)
Concern 2 of the first report is resolved; the sign-in journey no longer depends on visible labels.

Changes:
- `evolve/guard/measure-types.ts`: the journey shape gains optional `inputs: string[]` (doc comment updated). Validation: a list of 1..5, each matching the marker rule, no duplicates, otherwise an error naming `inputs`. `contractMarkers()` includes them, so the contract gate protects them like every marker.
- Web markers (one attribute each, in web/src/features/auth/AuthGate.tsx): `signin-name` (name input), `signin-password` (password input), `signin-submit` (Connect button).
- `evolve/outcomes/journey-contract.json`: the `sign-in` journey has `"inputs": ["signin-name", "signin-password", "signin-submit"]`.
- `evolve/outcomes/journeys.mjs`: `stepsOf` puts a `{form: inputs}` step first for a journey with inputs; it waits for the first marker, fills name and password and clicks submit, all by `data-journey` selectors. No getByLabel/getByRole remain. The contract must hold a `sign-in` journey with three inputs, else the script exits 1 (infrastructure error); the old silent sign-in path was removed.
- `web/scripts/api-journey-markers.mjs`: in a separate context with no session, before sign-in, it opens each route of a journey with `inputs` and waits for every input marker (nothing submitted, so no account is registered). The signed-in walk skips the `form` step.

Covering tests:
- measure-types.test.ts: `parseContract: inputs are 1..5 unique markers` (accepts 3 and 5 inputs, absent stays undefined; refuses [], 6 items, a string, an object, null, a bad marker, a 1-char marker, a number, null/array items, duplicates); `contractMarkers is sorted and unique` now also checks that inputs are included.
- journeys.test.ts: `stepsOf ...` (form step first for inputs); `the installed contract ...` (sign-in inputs are the three markers, and journeys.mjs contains no getByLabel/getByRole/getByText/getByPlaceholder); `every contract marker exists in web/src` now covers the three new markers.
- RED first: after adding the tests, `node --test evolve/outcomes/journeys.test.ts evolve/guard/measure-types.test.ts` gave 2 failures (stepsOf, installed contract), pass 10 / fail 2.

Commands and output:
- `node --test evolve/outcomes/*.test.ts evolve/guard/*.test.ts`: tests 262, pass 262, fail 0.
- `npx tsc --noEmit -p .` in web/: clean. `node --check evolve/outcomes/journeys.mjs` and `web/scripts/api-journey-markers.mjs`: ok.
- `E2E_DATABASE_URL=<axion_e2e6> E2E_API_PORT=5392 E2E_WEB_PORT=5393 ./scripts/api-e2e.sh api-journey-markers.mjs`: 20 PASS, including "signed out, /overview shows the input signin-name / signin-password / signin-submit", ending `all checks passed`.
- Script trial, one round, `env -u HOME node ../evolve/outcomes/journeys.mjs` against the e2e stack: exit 0; sign-in ok (1795 ms, signed in through the form by markers), overview, agents, evolution, settings, gm-chat ok; missions failed only because the e2e DB has no visible mission.

Real-Docker trial addition: the sign-in form markers must be present in the built candidate (they are, in AuthGate.tsx).
