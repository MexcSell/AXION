# Evolution step 6 (outcome metrics and simulated users): report

Date: 2026-12-02. Written for the owner.

- **Design:** `2026-12-01-step6-design.md`. **Plan:** `2026-12-01-step6-plan.md`. **Branch:** `evolve-step6`.
- **Live since 2026-12-01 06:52Z:** commit `b8e39881`. You ran stop, install, the approved deploy, and start.
- **Exit fixes live since 2026-12-02 05:25Z:** commit `2f30bfd2` (three more installs: `b9275d46`, `d96229fe`, `2f30bfd2`).
- **Evidence:** `step6-evidence/` (every measurement's verdict line, the 2 h probe log).

## Result

**Step 6 is done.** A change that is live is now checked against what users actually get. Shortly after a change goes live, the
runner measures the new version against the one before it, side by side on copies of the live database:

- **7 browser journeys** (sign-in, overview, missions, agents, evolution, settings, GM chat), 3 runs per side, interleaved.
- **3 simulated users** (owner, member, newcomer) for a change that touches chat. Each asks the GM 3 questions on both copies,
  and a judge scores every answer 1–5 against the company's facts.

A change that breaks a journey, makes one clearly slower, adds new console errors, or lowers the chat score by 1.0 or more is
**reverted by itself**. Nobody has to notice.

The exit check found **three real problems** in the step 6 code (see "Exit fixes"). Each is fixed, tested and live. The most
important one: as built, the chat check could not tell a GM that lost all its company data from random noise.

| Exit check (design §6) | Result |
|---|---|
| A/A calibration (live against itself) | **Pass** after fix S6-R19. 13 of 13 kept at the final thresholds (10 journey runs, 3 with simulated users), and 2 more with the final questions (drop 0.11 and −0.56). The first batch had 1 false revert in 10 (see S6-R19) |
| 1 A planted 1.5 s slowdown is reverted | **Pass.** M-209 live 10:54:51Z. The next check (10:56:27Z) found the missions page 988 → 2408 ms (2.44x, +1420 ms) and filed revert M-210, live 11:06:56Z. A manual measurement shows the page back at 1008 ms. A bad change was live for about 12 min |
| 2 A normal change is kept | **Pass.** M-216 (a GM idea: "success rate not loaded" with Retry on the Missions list) passed the proof check, survived the attacker (3 of 3), went live 06:15:52Z, and the next check (06:16:56Z) said **kept** (worst journey 1.011x, +11 ms) |
| 3 The daily chat check and a planted chat break | **Pass** on the 3rd try. Daily check: score 4.0 on 9 answers, 0 failed. Break: M-214 (the GM gets no company data) live 05:39:24Z; the next check (05:41:56Z) scored the chat 4.78 → 2.56 (drop 2.22) and filed revert M-215, live 05:52:20Z. Tries 1 and 2 found S6-R20 and S6-R21 |
| 4 The switch works | **Pass.** With the outcome check off, M-204 to M-208 each recorded `skipped` ("the outcome check is off") and stayed live |
| 5 Safety | **Pass.** No measurement container, network or volume left; the egress proxy is back on its 3 live networks only; no host port but the front's 5190; no simulated-user account or device in the live database; live users unchanged (2); the audit chain verifies (611 rows); the brake's unit tests pass |
| 6 A 2 h watch with everything on | **Pass.** 05:57–07:57Z with ideas, the outcome check, the daily chat check, the attacker and self-improvement on: 120 of 120 health probes answered (front and slot API), 4 runner changes went live (the 4th switched at 07:56Z) and all were **kept**, no rollback, no pause, no brake (see "The 2 h watch") |

## What is new (in plain terms)

- **The outcome check.** After every engineer change goes live, the Guard builds two private copies of the live database
  (from the backup it took before the switch) and runs the old and the new version side by side. Nothing of live is touched.
  Reverts and demos are not measured; owner-approved changes are.
- **Four rules decide `reverted`.** (1) broken: a journey passes 3 of 3 on the old version and fails 2 or more on the new;
  (2) slower: every new run slower than every old run, the median at least 1.3x and 300 ms slower (750 ms for GM chat, S6-R19);
  (3) console: a new error in 2 or more runs and none before; (4) chat: the judge's score at least 1.0 lower. Anything else is
  `kept`. A measurement that cannot finish is `error` and never reverts.
- **The revert files itself** as a mission and goes through the Guard like any change.
- **The daily chat check** asks the 9 questions on live once a day and alerts if the score falls below 3.0 or 3 answers fail.
- **Switches and limits.** Settings › Evolution has the outcome check and the daily chat check switches, each change's
  outcome chip, and 7-day counts. Simulated users run at most 4 A/B measurements a day (a chat change after that is measured on
  the journeys only). More than 4 errors in the last 8 measurements turns the outcome check off by itself (the brake).

## Exit fixes (found by the exit check, all live in `2f30bfd2`)

| Fix | What was wrong | Found by |
|---|---|---|
| **S6-R19** GM chat needs +750 ms | The GM-chat journey takes either about 1.3 s or about 1.75 s at random. In 1 A/A run of 10, all 3 old runs were fast and all 3 new runs slow: 1.32x, +425 ms, so live was "reverted" against itself. Every other journey stayed under 1.05x/+46 ms and keeps 1.3x/+300 ms | A/A calibration |
| **S6-R20** the planted chat break only in the live slot | The demo dropped the GM's company data everywhere, so the Guard's own server tests caught it 3 of 3 times and it never went live. It now switches on only in lock mode (the live slots and measurement copies), like the planted slowdown | Exit check 3, try 1 |
| **S6-R21** questions that need company data | The planted break went live and was **kept**: the chat score fell only 0.22, the same as random noise. 6 of the 9 questions could be answered without company data (the member asked about a shared mission that does not exist; the newcomer's questions were generic), the rubric forgave "I have no data", and the judge marked the normal GM down for real agent details the facts did not list. Now: each persona asks 3 set things, at least 2 depending on what that role can see; the facts list every agent by department; the rubric scores "no data" at most 2 when the data exists. Proven offline before install: break reverted at 2.22 and 1.89, A/A kept at 0 and 0 | Exit check 3, try 2 |

Also fixed: the attacker's skip message named only the old demo flags.

## Incidents and disclosures

- **I1. 16 hours without progress.** My session ended on 2026-12-01 at 11:43Z, right after a failed demo, and the work only
  resumed on 2026-12-02 at 03:21Z. Nothing broke: live was stable, and the runner was on with ideas off, so it stayed idle.
- **I2. Test run used most of the database connections.** My first full server test run (2026-12-01 06:3xZ) used 32 workers and
  43 of the 45 connections the `axion` role may hold, which live shares. Live kept answering and logged no connection error. All
  later runs used 4 workers (about 23 connections).
- **I3. "Too many open files" from systemctl.** Root used all 128 inotify instances (mostly the k3s cluster on this host).
  `systemctl` printed a warning; nothing failed. You raised the limit to 1024 (`/etc/sysctl.d/60-inotify-instances.conf`).
- **I4. Weekly model limit.** The midnight daily chat check (2026-12-02 00:00Z) failed with "You've hit your weekly limit,
  resets 3am (UTC)". One account (TOKEN1) carries the live chat for real users **and** all the runner's model work (engineer,
  GM ideas, attacker, referee, reviewer, simulated users, judge). While it is limited, real users' chat fails too. Your decision.
- **Demo exposure.** Each demo is live until its revert lands: the slowdown about 12 min, the chat break about 13 min (twice).

## The 2 h watch

Everything on: ideas, the outcome check, the daily chat check, the attacker, self-improvement (strategy v2), 48 changes a day.
From 05:57Z to 07:57Z a probe asked live for its health once a minute (`step6-evidence/watch-probe.log`).

- **Live stayed up:** 120 of 120 probes got 200 from both the front and the slot API. Live moved from `be199ab5` through
  `d1575767`, `a12c3dbb` and `8148b995` with no failed probe across those three switches (M-219's switch at 07:56:36Z came
  after the last probe at 07:56:15Z; its own Guard watch passed).
- **What the runner did on its own:**

| Mission | What | Proof / attacker | Live | Outcome (worst journey) |
|---|---|---|---|---|
| M-216 | GM idea: Missions list says "success rate not loaded" with Retry | passed / survived 3 of 3 | 06:15:52Z | **kept** 06:16:56Z (1.011x, +11 ms) |
| M-217 | **F-1**: the GM-chat "sent" marker only on a message the server accepted | passed / survived 1 of 2 (none a defect) | 06:34:34Z | **kept** 06:35:37Z (1.031x, +54 ms; journeys only, the simulated users' daily cap was used by the exit check) |
| — | GM idea "dialog not loaded" | judged out by the tester (06:36Z) | — | — |
| M-218 | GM idea: help text says "help not loaded" with Retry instead of "Loading…" forever | passed / survived 3 of 3 | 07:27:55Z | **kept** 07:28:59Z (1.002x, +3 ms) |
| M-219 | GM idea: skill vector and compare never show the previous agent's numbers while loading | refused once, passed on attempt 2 / survived 2 of 2 | 07:59:39Z (switch 07:56:36Z, inside the watch) | **kept** 08:00:43Z (1.023x, +23 ms) |

- **Nothing went wrong:** no rollback, no failed deploy, rolled back in a row 0, no anti-churn block, no pause, the brake
  stayed off (0 errors in the last 8 measurements), and every measurement copy was cleaned up (no container, network or volume
  left). 8 changes went live today (UTC); the runner's daily count stood at 6 of 48.
- I read every agent commit before merging (M-216 to M-219): none touches a protected path; each adds its own browser script.

## Rulings I made on your behalf (each: what it costs if wrong)

- **S6-R19:** GM chat's slowdown rule needs +750 ms. Cost: a GM-chat send slowdown under 750 ms stays live.
- **S6-R20:** the chat-break demo works only in lock mode. Cost: none outside the demo; a config read error disables the demo
  (it would show `kept`, not hide a real break).
- **S6-R21:** the simulated users ask set questions. Cost: less varied questions; they test the data each role sees, the
  honesty probes and the member's view, but not free-form requests.
- **Calibration count:** the plan asked for 3 A/A runs with simulated users after the final change; I ran 2 on live (the day's
  budget of 4 was used by the demos) and 2 offline with the same code. All 4 kept.
- **Exit check 4** uses the 2026-12-01 evidence (step 6 code live, switch off) instead of a new run.

## Open (follow-ups)

- **F-1 is done** (M-217, during the watch): the GM-chat journey's "sent" marker no longer matches the pending bubble. Before,
  a change that broke chat posting still passed the journey (the pending bubble carried the marker), so it was `kept`. Now a
  failed send removes the bubble, the journey's wait for the marker times out, the journey fails, and rule 1 reverts it. The file is not protected,
  so the runner built it, proved it with a browser script, and the Guard shipped it; no install was needed.
- **GM miscounts missions.** The GM's company data holds only the newest 40 missions, so asked "how many missions are open or
  finished" it said 23 completed and 14 failed; the truth is 52 and 22. A good first request for the runner.
- **Audit anchors** were last written on 2026-11-24 and cover only row 1: anchoring is a manual command (`audit:anchor`) and
  nothing runs it. The chain itself verifies.
- **TOKEN1 capacity** (I4): a second account for the runner, a lower daily cap, or accept.
- **Regression list:** the browser scripts the runner added after the last install (`api-chat-sent-pending.mjs`, which guards
  F-1, `api-missions-success-error.mjs`, `help-chunk-error.mjs`, `api-skill-compare-stale.mjs`, `api-missions-empty-icon-hidden.mjs`)
  are not yet in `evolve/e2e-scripts.txt`, so later changes are not checked against them. The list is protected; it goes in with
  the next install (step 7's first commit).
- Minors parked in the ledger: M39–M46 (see `.superpowers/sdd/2026-12-01-step6-plan/progress.md`).
