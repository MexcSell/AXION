# Evolution step 9 (0 = no limit, up to 20 cycles a day, one-command go-live): report

Date: 2026-12-03. Written for the owner.

- **Design:** `2026-12-03-step9-design.md` (rulings S9-R1..R10). **Plan:** `2026-12-03-step9-plan.md`. **Branch:** `evolve-step9`.
- **Live since 2026-12-03 09:20:06Z:** commit `11848936` (database schema 72), switched by `evolve/golive.sh` in one command you
  ran (paused 09:08:20Z, live and resumed 09:20:06Z).
- **Evidence:** `step9-evidence/exit-check.md`.
- **Ledger:** `ledgers/2026-12-03-step9-plan/progress.md` (every ruling, parked finding and review).

## Result

**Step 9 is done.** You asked for up to 20 improvement cycles a day, for 0 to mean "no limit" in every settings item, and for
step 9 to be built while step 8 was running. On live now:

- Settings › Evolution accepts 0 for every number and says "0 = no limit" next to each; the runner's status prints "no limit".
- The weekly benchmark budget is a setting (`Bench minutes per week`, default 240). At your instruction it is **0 (no limit)** and
  cycles per day is **20**.
- Cycles now also get the idle ticks between idea rounds (S9-R9). The first one started on its own at 09:41:37Z, 21 minutes after
  go-live, a minute after the first change on step 9 was measured.
- Step 9 went live with **one command** from you (step 8 took two pastes and lost one change's measurement).

- In the 2 h watched after go-live, the loop alternated: 3 cycles (2 benchmarked and refused after their first run under the
  step 8 rule, 1 screened out by the tester before any bench work) and 2 real changes (M-246, M-247), both live and kept.

| Exit check (design §5) | Result |
|---|---|
| 1 0 = "no limit" on the page and in the status; the runner obeys | **Pass.** Each item has its tests (33 runner tests named for step 9, the server's `evolve9-no-limit`); live status prints "bench minutes per week: no limit" for the stored 0 |
| 2 Absent never reads as no limit | **Pass.** Tests per reader: absent cycles per day → off, absent weekly minutes → 240 (a step 8 config answer). Live before your save: 2 and 240 |
| 3 20 cycles a day end to end (page → API → DB → runner) | **Pass.** The browser script saves 20 and 0 from the form, the server stores them, a reload shows them; on live the runner shows 20 and cycles ran back to back |
| 4 Bench minutes per week on the page; the budget uses it; 0 removes it | **Pass.** The field is on the page (default 240); with 0, cycles started with no budget line and no reserve check |
| 5 Step 9 live with golive.sh in one command | **Pass.** Exit 0; installed = live = `11848936`; 12 minutes, no wait needed |
| 6 The loop kept shipping; no non-setting limit changed | **Pass, on 2 h.** M-246 and M-247 live and kept between the cycles; every host constant unchanged at the go-live commit (only the new 4 h hang guard). A real change arriving during a bench run was still not seen on live (carried from steps 7 and 8) |

## What step 9 adds (in plain terms)

- **0 = no limit, for every number** in Settings › Evolution: changes per day, wall minutes, engineer minutes, rolled-back
  changes before a pause, cycles per day and the new bench minutes per week. A 0 lifts the host ceiling too. Only a 0 that is
  stored counts: a missing value (an older image after a Guard rollback, a missing row) keeps its old default, never "no limit".
- **A hang guard, not a limit:** with wall or engineer minutes at 0, a change or an engineer run still stops after 4 h, so a hung
  process cannot hold the loop forever. A benchmark task keeps its 30-minute cap, so bench runs stay comparable.
- **Cycles per day 0..20** (was 0..2) and **bench minutes per week** as a setting (0, or 60 to 10080; default 240). With 0 there is
  no weekly budget and no cycle or re-judge reserve.
- **Cycles while ideas are on:** an idle tick with no idea round due may run a cycle; an idea round that is due goes first, and a
  real change still pauses a bench run between tasks.
- **`evolve/golive.sh`:** one root command that pauses, waits until the runner and the Guard are idle, measures the last live
  change (`axion-evolve outcome --now`, new in step 9), stops, installs and deploys the same commit, starts and resumes. Every
  failure has a defined end state and exit code (2 to 7); it never lifts a pause it did not make.
- **`axion-evolve status`** prints "cycles per day" and "bench minutes per week" (a number, "no limit" or "off").

## The day (2026-12-03, UTC)

| Time | What happened |
|---|---|
| 04:54 | Step 8 live. You asked for 20 cycles a day and 0 = no limit; step 9 designed and planned |
| 05:30–07:08 | Built: 4 tasks in 2 parallel waves, task reviews, a whole-branch review and one fix wave |
| 08:57 | Step 8 closed (`release_1.5.0`); step 9 merged with the agent's changes through M-245 and staged |
| 09:08–09:20 | Your one `golive.sh` command: no wait (the runner was idle), install, approved deploy (5146 checks), start, resume |
| 09:25 | Cycles 20, weekly minutes 0, at your instruction (your page save had not reached the server, see D1) |
| 09:39 | M-246, the first change on step 9, live and kept |
| 09:41 | The first cycle on an idle tick between idea rounds (S9-R9) |
| 10:18 | Child v8 refused after run 1 (8.0 vs 7.3, +1 needed); the pool is full, so it stays in the archive |
| 10:20 | An idea round between cycles (its idea judged out); a cycle's child screened out by the tester before any bench work |
| 10:22–11:07 | Cycle 3: child v10 refused after run 1 (6.0) |
| 11:08–11:27 | M-247 filed, live and kept |

## How it was built

Four tasks by fresh implementers in two parallel waves (T1 ∥ T4, then T2 ∥ T3), each reviewed; T2 and T3 needed one fix round,
T4 three. A whole-branch review found one important problem: `golive.sh` resumed the runner to let it measure the last change,
which handed the runner a full tick (it could claim work that the stop then failed). The fix wave added `axion-evolve outcome
--now` (the tick's outcome check alone, while paused, claiming nothing) and four smaller fixes; the re-review was clean.

- **Suites at the go-live commit:** runner 732/732, Guard 304/304 (golive 49 of them), bench and outcomes 57/57, server 5145
  passed / 0 failed, type checks clean in server and web. The Guard's own check on the deploy: 5146.
- **Migration 0072:** cycles per day 0..20, the new `bench_weekly_minutes` column (default 240), and the `changes_per_day` column
  default 48 (it was 12 since 0066 while the API's default was 48).
- **The page:** the browser script `api-evolve-strategy.mjs` saves 20 cycles and 0 weekly minutes from the form, checks the
  server stored them and reads them back after a reload (all checks pass on a test server).

## Rulings I made on your behalf (each: what it costs if wrong)

- **S9-R1** A stored 0 is no limit, the host ceiling included; a non-zero value is still capped by the ceiling. Cost: an
  administrator can now remove a limit they could only tighten before; any limit can be put back on the same page.
- **S9-R2** What each 0 switches off (written next to each field). Cost: none beyond R1.
- **S9-R3** Absent is never 0: absent cycles per day → off, absent weekly minutes → 240. Cost: none (fails closed).
- **S9-R4** No limit is `null` inside the runner, 0 in the status sync, "no limit" in text. Cost: none.
- **S9-R4b** A 4 h hang guard per change and engineer run when the time limits are 0; bench tasks keep 30 minutes. Cost: a change
  that truly needs more than 4 h is stopped.
- **S9-R4c** The `changes_per_day` column default becomes 48 (a pre-existing mismatch). Cost: none.
- **S9-R5 / R10** Host constants that are not settings stay (the 3 h cycle wall, the re-judge's 60 and 45 minutes, 2 stopped runs
  a day, the quota courtesy, the one-off caps). Checked at the go-live commit: all unchanged. Cost: none.
- **S9-R6** The weekly budget is a setting, and I do not lift it myself. You set it to 0. Cost: none.
- **S9-R7** golive measures the last live change before it switches; a revert stops the go-live (exit 3) until it lands. Cost: a
  go-live waits a few minutes for one measurement.
- **S9-R8** Step 9 went live only after step 8 closed. Cost: about 2 h.
- **S9-R9** Cycles also run on idle ticks while ideas are on. Cost: fewer idea changes a day while cycles run.
- **Ledger rulings while building:** T1 and T4, then T2 and T3, in parallel (you asked for parallel work); subagents do not get
  the test database's settings, DB-backed tests run only in my own suite runs; a rollback to the step 8 image after a 0 was
  stored fails closed (see D2); the bench task cap stays at 30 minutes when engineer minutes is 0; `status` prints both bench
  numbers; at step 9's own go-live the old runner had no `outcome --now`, so I checked by hand that the last change (M-245) was
  measured before I sent you the line; a revert that is already filed is claimed after golive's resume, as usual.
- **Go-live day:** I set cycles 20 and weekly minutes 0 through the live image's own audited `settings-set`, at your explicit
  instruction, because your page save did not reach the server (D1). Cost: one audit row; the values are yours.

## Parked (known, recorded, not fixed)

- **The pool is full with young members.** All 5 members are under 3 days in the pool, so no child can join until about 2026-12-05
  20:45Z, when v3 is 3 days in the pool (S7-R4's protection; S7-R18 "pool full"). Child v8 scored 8 of 14 on its one run, above every member's mean, and went to the
  archive. With 20 cycles a day this is where children go for the next two days. Not changed in step 9 (it is a step 7 rule, not
  a settings item); a later step can revisit it.

- `axion-evolve outcome --now` run by hand skips the tick's earlier gates (golive is not exposed to that).
- A cycle may start up to 15 minutes late after a weekly budget frees (a memo of the budget read); not reachable with 0.
- A typed draft in the bench form is dropped when the stored numbers change underneath it.
- golive accepts decimals in its wait settings; a few wording points in its messages.
- Minor review findings, each marked "minor (deferred)" in the ledger.

## Incidents and disclosures

- **D1. Your page saves did not reach the server, twice today.** This morning (cycles 2) and at 09:24Z (cycles 20, weekly 0): the
  front's log shows no write request at all. At 09:24Z your tab had been opened at 09:02Z, before step 9 went live at 09:20Z, so
  it was the step 8 page (cycles up to 2, no weekly field). The step 9 page saves correctly (browser script above). Reload the page
  before you change settings; if a save still does not land, send me the time and I will trace it.
- **D2. A Guard rollback to step 8 after you store a 0.** The step 8 runner reads 0 changes, wall or engineer minutes as a limit
  of 0: it fails every change closed until you change the setting back. Today none of those three is 0 (only cycles 20 and
  weekly 0, which step 8 reads as "off" and "240").
- **D3. A temporary link to the test database settings.** To run the browser script on a test server from the step 9 worktree I
  linked its `server/.env` to the step 8 worktree's (git-ignored, removed right after; nothing was copied or printed).
- **TOKEN1 capacity:** cycles and live chat share one account. With 20 cycles a day and no weekly budget, benchmark work can
  reach several hours a day on it. If chat starts hitting usage limits, lower the cycles; a usage-limit error already holds
  cycles for 24 h.

## What you do now

Nothing for step 9. Watch the cycles on Settings › Evolution › Strategy; to slow them down, lower **Benchmark cycles per day**
or set **Bench minutes per week** back to a number.
