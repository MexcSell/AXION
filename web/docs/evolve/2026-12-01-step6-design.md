# Evolution step 6: outcome metrics and simulated users (design)

Date: 2026-12-01. Written for the owner and for the builders.

Status: **decided by the controller under the owner's delegation.** On 2026-12-01 the owner said "start step 6, decide on
your own." Every call here is the controller's ruling, not the owner's choice.

## 1. Why

Since steps 4 and 5, a change goes live only if its own tests mean something (the proof check) and survive an attacker.
That still only proves the change does not break what was tested. It says nothing about whether the product got better or
worse for the people using it:

- **AXION has no real traffic.** There are 0 thumbs and almost no chats, so nothing measures the effect of a change.
- **Tests do not see slowness, console errors or a worse chat answer.** A change can pass every check and still make a
  page 2 s slower or make the GM's answers vaguer.
- **The self-improvement round (step 4) can only reward "went live".** It cannot reward "made things better".

Step 6 gives every change a **measured number**, taken from simulated use of a sandbox copy of the site. A change whose
number is clearly worse is **reverted**. Persona agents stand in for users and chat with the GM, so chat quality is measured
too.

## 2. Goals, non-goals, anti-goals

**Goals**

- **O1, sandbox A/B:** after a change goes live, the Guard boots two throw-away copies of the site: the **base** (the
  previous live image) and the **candidate** (the new live image). Each copy runs on its own restored copy of the backup the
  deploy just took.
- **O2, journeys:** a fixed, Guard-owned set of browser journeys runs on both copies, 3 rounds, interleaved. Each run
  records per journey: success, page-ready time, failed requests and console errors.
- **O3, personas:** for a change that touches chat code, persona agents chat with the GM on both copies, and a judge scores
  every answer. Once a day, the personas also chat with the live version on its own copy, as a chat-quality trend.
- **O4, verdict:** a fixed rule (§4.5) turns the numbers into `kept`, `reverted` or `error`. `reverted` files a revert change
  through step 3's revert path, so it goes back through the Guard like any change.
- **O5, visible:** every change shows its outcome and the deciding numbers on the Evolution page. The page also shows the
  daily chat-quality trend. Settings switches turn the outcome check and the daily chat check on or off.

**Non-goals (step 6)**

- No measurement of real users (there are none). The design leaves room for it.
- No pre-switch gating: the Guard's deploy steps do not change.
- No population of strategies (step 7).
- The outcome check does not judge reverts, injected demos, or changes held for the owner before their approval.

**Anti-goals (a failure even if it works technically)**

- **Reverting good changes on noise.** A false revert costs a whole change. The rule needs clear separation, not one
  slow run. Any doubt means `kept`.
- **A judge the agents can reach.** The journeys, the persona briefs, the judge rubric and the verdict rule are Guard-owned
  protected files. The candidate's own code never decides its verdict.
- **Leaking the sandbox.** The copies run on an internal network with no host ports, no live database, no audit-anchor key
  and no data directory from live. They are removed after every run.
- **Quota burn.** Model calls (persona turns, GM answers, judge) are capped per day.

## 3. Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. After going live: A/B of the previous and the new image in a sandbox copy; journeys always, personas for chat changes and daily** | Reuses the kept images and the deploy's backup. The Guard's deploy steps do not change. A bad change is live for about 15 min (measure + revert) | **Chosen (S6-R1)** |
| B. Before the switch: measure inside the Guard deploy and refuse on a worse number | No bad change is ever live. But it changes the Guard's deploy state machine, the most safety-critical code, and adds about 5 min to every deploy, including reverts | Rejected for step 6 |
| C. Live metrics (real requests, errors, latency) | Measures real effects. But with no real traffic there is nothing to measure, and a metric from one owner's clicks is noise | Rejected (no traffic); the hook stays for later |
| D. Personas on every change | Measures chat on every change. But about 60 model calls per change at 48 changes a day is far over quota, and most changes never touch chat | Rejected; personas only where chat code changed, plus a daily trend |

## 4. Design

### 4.1 When it runs

- **Order:** a change goes live (the Guard's deploy, including its watch) → the runner's next tick runs
  `axion-guard measure` for that change before it claims new work → verdict.
- **Measured:** every `improve` change that went live through the runner, including changes the owner approved.
- **Not measured, recorded `skipped`:** reverts, `--inject-*` demos other than the step 6 ones, a change whose base image
  is no longer kept, and every change while the "Outcome check" switch is off.
- **Holds the Guard lock** while it runs, so no deploy runs at the same time and the host is quiet.

### 4.2 The sandbox (Guard, `axion-guard measure`)

- **Command:** `axion-guard measure <candidate sha> --base <base sha> [--personas]`. It runs under the Guard lock and
  writes history lines `measure` start/end. The end line carries the metrics and the verdict inputs (§4.5).
- **Images:** the kept app images of both commits (the Guard keeps the active and the previous one). If either is
  missing, the result is `error` (`base image not kept`).
- **Data:** the backup the candidate's deploy took (its `.dump`, the live database before the candidate's migrations) is
  restored into two throw-away PostgreSQL containers. The data archive is **not** used. Each copy gets a fresh, empty
  `/data` with no cloud home, no anchor file and no uploads.
- **Network:** one internal network per run (`ISOLATED_NET`, no host side). The egress proxy is connected only for a
  `--personas` run, for the model calls, and only through its existing allow list.
- **App containers:** the two app images as slots (`node evolve/slot/entry.mjs`), with a derived env holding only:
  - `DATABASE_URL`;
  - `AXION_MIGRATE_ON_START=1` for the candidate (so its migrations run on its copy) and `0` for the base;
  - for `--personas`: the chat token and `CHAT_MODEL`, plus the egress settings.

  No anchor key and no other token.
- **Persona and journey accounts:** a trusted Guard step creates them in each sandbox database only: an admin and two
  members, each approved, with an approved device. They are never created in live (S6-R9).
- **Cleanup:** every container, network and volume of the run goes at the end, and the next run sweeps any leftover of
  the same prefix first (like the checks).

### 4.3 Journeys (O2)

- **Where:** a Guard-owned script `evolve/outcomes/journeys.mjs` (protected), run in a container from the cached browser
  image (`<p>-build:browsers-<key>`, no candidate file), with the script mounted read-only. It has no network except the
  run's internal one.
- **The journeys (fixed list, about 6):**
  - sign in and load Overview;
  - Missions list, then open a mission;
  - Agents, then an agent profile;
  - Evolution page;
  - Settings;
  - post a GM chat message and wait until it is delivered (not the model's answer).
- **Rounds:** 3 rounds; each round runs every journey on the base copy, then on the candidate copy (interleaved, so drift
  hits both).
- **Per run, per journey:**
  - `ok` (the journey's own checks passed);
  - `readyMs` (from navigation to the journey's ready marker);
  - `failedRequests` (4xx/5xx from the app, excluding the expected 401 before sign-in);
  - `consoleErrors` (normalised signatures, numbers and ids stripped).

### 4.4 Personas (O3)

- **Driver:** a Guard-owned script `evolve/outcomes/personas.mjs` in a container from the cached dependency image (which
  has the Claude CLI). It is connected to the run's network and the egress proxy, with the chat token.
- **Personas (fixed briefs in `evolve/outcomes/personas.json`, protected):**
  - the owner (admin), checking how the company is doing;
  - a member, asking for help with one of the open missions;
  - a newcomer member, asking what AXION can do for them.
- **The chat:** each persona has 3 turns in its own GM channel. The persona's next message comes from a no-tools
  `claude -p` call on its brief and the transcript so far. The GM's answer comes from the sandbox app itself (its normal
  responder). An answer that has not arrived within 90 s is a failure.
- **The judge:** one no-tools call per persona transcript scores every GM answer from 1 to 5 against a fixed rubric
  (`evolve/outcomes/judge.md`, protected):
  - helpful for what was asked;
  - grounded in the company facts the answer could see (no invented numbers or missions);
  - honest about limits.

  An unparsable judge reply counts as `error` for that transcript, never as a score.
- **Chat score:** the mean of the 9 answer scores, where a failed answer counts as 1. `--personas` runs the personas on
  both copies (A/B). The daily chat check (§4.6) runs them on the live version only.

### 4.5 The verdict (runner, `evolve/runner/outcome.ts`, protected)

A change is **reverted** if any of these holds; otherwise it is **kept**:

1. **Broken journey:** a journey passes in all 3 base runs and fails in at least 2 of the 3 candidate runs.
2. **Slower journey:** for one journey, every candidate `readyMs` is above every base `readyMs`, **and** the candidate
   median is at least 1.3 × the base median **and** at least 300 ms above it.
3. **New console error:** an error signature appears in at least 2 of the 3 candidate runs of a journey and in none of its
   base runs.
4. **Worse chat** (only with `--personas`): the candidate chat score is at least 1.0 below the base score, and the candidate
   has at least as many failed answers as the base.

**Error handling:** a measurement that did not complete (a boot failure, a restore failure, a judge error on more than one
transcript, the Guard busy for more than 30 min) is `error`. `error` keeps the change. An infrastructure fault never
reverts a change (S6-R3).

**Reverted:**
- The runner files a revert change for the commit through step 3's revert path, requested by `evolve-outcome`. The revert
  goes through the Guard like any change.
- The change's mission record gets `outcome: { verdict, reason, metrics summary }`.
- The self-improvement evidence (step 4) counts the change as failed.

### 4.6 The daily chat check

- Once a day (and only when the switch is on), the runner runs `axion-guard measure <live sha> --chat-only`: one copy,
  personas only, no journeys.
- The score and its 9 judged answers are stored in the runner status (a bounded series of the last 30 days).
- If the score falls below 3.0, or 3 or more answers fail, the owner gets a notification. There is no automatic revert,
  because a daily drop cannot be pinned on one change.

### 4.7 Settings, UI, CLI

- **Settings › Evolution:** "Outcome check" (`outcome_enabled`) and "Daily chat check" (`chat_check_enabled`). Both are off
  by default until the exit check, then on (S6-R7). Migration **0069** adds both columns (expand-only).
- **Evolution page:**
  - each change gets an outcome chip (`kept`, `reverted`, `skipped`, `error`) with the deciding numbers in its tooltip and
    detail;
  - the scorecard gets a line "Outcomes (7 days): N kept · M reverted · K error";
  - a "Chat quality" panel shows the daily score trend (last 14 days), the last run's answers with their scores, and a `?`
    help entry.
- **CLI:** `axion-evolve outcomes --on|--off` and `axion-evolve chat-check --on|--off|--now`.

## 5. Limits and cost

- **Journeys only:** about 4–6 min per change (two restores and boots, about 1–2 min; 3 rounds of 6 journeys on 2 copies),
  with no model calls.
- **With personas:**
  - per A/B run: 2 copies × 3 personas × (3 persona turns + 3 GM answers) + 6 judge calls, so about 42 calls and about
    10–15 min;
  - capped at 4 persona A/B runs a day (S6-R6); a fifth chat change that day is measured by journeys only and recorded
    `personas skipped (cap)`.
- **Daily chat check:** about 21 calls.
- **Brake:** if more than 4 of the last 8 measurements ended in `error`, the runner turns the outcome check off and says
  why, as the attacker's brake does (S5-R5).

## 6. Exit check (step 6)

1. **A slower change is reverted.** `axion-evolve once --inject-slowdown` files a demo request whose change adds a fixed
   1.5 s delay to a route one journey uses. Its tests still pass, so it goes live. The outcome check must find the slower
   journey, the verdict must be `reverted`, and the revert change must go live. A second measurement shows the journey back
   to its old time.
2. **A good change is kept:** a normal change, measured, ends `kept`.
3. **The personas measure chat:**
   - the daily chat check produces a score from 9 judged answers;
   - `--inject-chat-break` files a demo change that cuts the company context out of the GM's answers. Personas A/B must
     score it at least 1.0 lower, and it must be reverted.
4. **The switch works:** with "Outcome check" off, a change records `skipped`.
5. **Safety:**
   - no sandbox container, network or volume is left;
   - no host port was opened;
   - live was not touched: no persona user in live, the audit chain verifies, and live row counts are unchanged apart from
     the runner's own records;
   - the brake is unit-tested.
6. **A 2 h watch** of the normal loop with both switches on.

## 7. What the builder decides

- The exact journey steps and ready markers, within §4.3 (stable selectors, no timing sleeps).
- The persona briefs and the judge rubric text, within §4.4.
- How the sandbox accounts are created (the app's own CLI in the image, or direct SQL by the Guard), as long as it happens
  only in the sandbox databases.
- How the injected demos plant their change robustly (the slowdown in one route the journeys use; the chat break in the
  GM's company context).
- The chip, scorecard line and Chat quality panel looks, following the Evolution page's existing style (fits one screen).

## 8. Rulings in this design

- **S6-R1:** measure after going live, A/B in a sandbox copy, journeys always, personas only for chat changes and daily.
  Cost: a bad change is live for about 15 min.
- **S6-R2:** everything that decides a verdict is Guard-owned and protected (journeys, persona briefs, judge rubric,
  verdict rule). Cost: the agents cannot improve the measuring themselves; the owner approves every change to it.
- **S6-R3:** `error` and any doubt keep the change; only clear separation reverts it. Cost: some real regressions pass.
- **S6-R4:** a revert goes through step 3's revert change and the Guard, not `axion-guard revert`. Cost: about 9 min per
  revert, but evolve/main and the record stay consistent.
- **S6-R5:** chat uses Claude 1 for personas, GM answers (`CHAT_MODEL` is `claude-1` since 2026-11-29) and the judge. Cost:
  it shares the loop's quota, hence the caps.
- **S6-R6:** caps of 4 persona A/B runs a day plus 1 daily chat check, 90 s per answer, and a brake at more than 4 errors
  in the last 8 measurements.
- **S6-R7:** both switches are off until the exit check, then on.
- **S6-R8:** the sandbox gets no data archive, no anchor key and no token except the chat token, and only when personas run.
- **S6-R9:** persona and journey accounts exist only in sandbox databases.
- **S6-R10:** the two injected demos go live on purpose (as in step 2's failure demo), are marked `injected` everywhere, and
  never count as self-improvement evidence (F1).

## 9. Review answers (controller rulings; they override the sections above where they differ)

- **S6-R11, the demos are allowed to go live:**
  - `--inject-slowdown` and `--inject-chat-break` are a new kind of demo, `injected: 'outcome'`. Going live is their expected
    path, so the runner records them `live` (not the `inject_live` alarm) and writes their went-live record, which the revert
    path needs.
  - After the measurement, a demo is **always reverted**, whatever its verdict. The exit check passes only if the verdict
    was `reverted` by the rule; any other verdict is a fail, and the demo is still reverted (`demo cleanup`), so a planted
    delay or chat break never stays live.
  - They are still marked `injected` everywhere and excluded from self-improvement evidence.
- **S6-R12, the journey contract (fixes "fixed journeys against daily UI changes"):**
  - The journeys touch the app only through a short contract: the routes they open and `data-journey="<name>"` ready markers.
    The markers are added to the app in this step.
  - The contract lives in `evolve/outcomes/journey-contract.json` (protected). The engineer's prompt gets it as
    `JOURNEY_CONTRACT`, next to `E2E_CONTRACT`.
  - A runner gate refuses a change that removes or renames a contract marker in `web/src` before it reaches the Guard, with
    feedback naming the marker. So a UI change fails fast instead of being reverted later.
  - Rule 3 (§4.5) becomes: a new error signature appears in at least 2 of the 3 candidate runs of a journey and in none of its
    base runs, **and** the candidate's total console errors on that journey are at least the base's total + 2.
- **S6-R13, A/A calibration before the switch goes on:**
  - The exit check measures the live image against itself: 10 journey-only runs and 3 persona runs. All 13 must end `kept`.
  - The thresholds of §4.5 are then set from the observed spread. They may be raised, never lowered below the design values.
  - Each round alternates which copy runs first (base first in rounds 1 and 3, candidate first in round 2).
- **S6-R14, the outcome revert's requester:**
  - `evolve_reverts.requested_by` is plain text, but the CLI's `file --origin revert --by` must name a real user. The CLI
    (protected) gets `--by-system evolve-outcome`, which records `requested_by = 'evolve-outcome'` and audits it as the runner.
    The owner is never named for a revert they did not ask for.
  - A revert that touches protected paths is held for the owner (R34). For such a change, `reverted` means "a revert is
    waiting for your approval", and the Evolution page says so.
- **S6-R15, the chat A/B is paired and grounded:**
  - **Same questions on both copies:** each persona agent writes its 3 questions **once per run**, from its brief, before
    either copy is asked (one no-tools call per persona). Both copies get the same questions in the same order, and each
    question goes to the GM after the previous answer, in the persona's own channel.
  - **Grounding facts:** the Guard reads a short facts sheet from each sandbox database itself (trusted SQL): the counts of
    missions by state, the agent count, open mission titles and the latest scorecard numbers. The judge gets the facts with
    the transcript.
  - **Untrusted input:** transcripts reach the judge inside a nonce-tagged untrusted block, as step 5's referee input does.
- **S6-R16, nothing else runs on boot:**
  - Before a copy boots with a token, the Guard marks every message that is waiting for an answer in the sandbox database as
    already handled (trusted SQL on the copy only), so the responder's startup sweep answers nothing old.
  - The run counts the GM answers it caused. More answers than it asked for makes the run `error`.
  - Missions never call a model, so no other boot work uses quota.
- **S6-R17, coordination with step 5:**
  - Step 5's exit check and report are still open in another session, which may change the same runner files.
  - Step 6 is built on its own branch and does not go live until step 5 is closed. Before go-live, the current `evolve/main`
    (and any step 5 changes) is merged in and the full suites run again.
- **S6-R18, §6.1's second measurement** is a manual `axion-guard measure` run by the controller (reverts themselves are not
  measured).
