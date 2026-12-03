# Evolution step 9: no-limit settings, up to 20 cycles a day, one-command go-live (design)

Date: 2026-12-03. Written for the owner and for the builders who plan and build it. Status: **owner-ordered, details decided by
the controller** under the owner's delegation ("decide yourself, ask no questions", 2026-11-29). The owner's words, 2026-12-03:
"Set up to do up to 20 improvement cycles per day. And in all settings items, if the settings are 0, consider there is no
limit. And build step 9 while waiting." Everything else is the controller's ruling (S9-Rn). It builds on the step 8 design
(`2026-12-03-step8-design.md`: the sequential judge, the re-judge, the weekly budget S8-R13) and the step 3 limits (C2: Settings ›
Evolution can only tighten the host ceilings).

## 1. Why

- **Throughput.** Step 8 made the judge fair (a 2-tasks-better child passes about 71% of the time), but one cycle a day and 240
  engineer-minutes a week allow about 3 to 4 attempts a week. The owner wants up to 20 cycles a day.
- **One meaning for 0.** Today 0 means "none" for some numbers (cycles per day) and is refused for others (changes per day,
  wall, engineer minutes, rollbacks to pause). The owner wants 0 to mean "no limit" for every settings item.
- **Go-live friction.** Step 8's go-live took two owner pastes: the owner's pause landed while an agent change (M-239) was
  deploying, `systemctl stop` timed out after 90 s and killed the runner, and the install refused. Nothing broke, but the
  runner lost M-239's outcome measurement (the only "not live any more" outcome in the whole history: a newer commit went live
  before the runner could measure it).

## 2. Goals, non-goals, anti-goals

Goals:
1. `benchCyclesPerDay` allows 0..20 (default stays 1).
2. Every numeric Settings › Evolution item accepts 0, and 0 means **no limit** for that item, the host ceiling included.
3. The weekly engineer budget (240, a host constant today) becomes a Settings › Evolution item, `benchWeeklyMinutes`
   (default 240; 0 = no limit), so the owner can lift it for 20 cycles a day.
4. `evolve/golive.sh`: one root command that pauses, waits until the runner and the Guard are idle, then stops, installs and
   deploys the same commit, starts and resumes; with a defined end state for every failure.

Non-goals: changing the judge, the re-judge, the pool, the task set, or any host constant that is not a settings item.

Anti-goals (a failure even if it "works"):
- **Fail-open.** A setting that is *absent* (an older live image after a Guard rollback, a missing row, a parse gap) must never
  read as 0 and so as "no limit". Only a stored 0 that the owner set means no limit.
- Any number that is not a settings item silently losing its limit.
- The controller setting any value to 0 itself. The owner sets 0 where they want it.

## 3. Rulings

- **S9-R1 (0 = no limit, ceilings included).** For `changesPerDay`, `wallMinutes`, `engineerMinutes`, `rollbacksToPause`,
  `benchCyclesPerDay` and the new `benchWeeklyMinutes`, a stored 0 means no limit: the host ceiling does not apply to it
  (except the hang guard, S9-R4b). `BENCH_CYCLES_CEILING` and `EVOLVE_BENCH_CYCLES.max` become 20 (pinned equal); migration
  0072 widens the `bench_cycles_per_day` CHECK to 0..20.
  A non-zero value keeps today's range and is still min()'d with its host ceiling. Reading 0 as "the ceiling" would make 0
  mean 48 changes a day, which is not what the owner said. Cost if wrong: an administrator session can now remove a limit it
  could only tighten before (C2 weakened for these items); the owner can put any limit back from the same page.
- **S9-R2 (what 0 switches off).** `changesPerDay 0`: no daily change cap. `wallMinutes 0`: no settings wall-time limit on a
  change (only the 4 h hang guard, S9-R4b, ends a stuck one). `engineerMinutes 0`: no engineer-time limit on a change.
  `rollbacksToPause 0`: the runner never pauses itself after rolled-back changes in a row. `benchCyclesPerDay 0`: cycles run
  back to back while self-improvement is on (the on/off switch is `selfImproveEnabled`, unchanged). `benchWeeklyMinutes 0`: no
  weekly bench budget (and no cycle or re-judge reserve). The page says this next to each field.
- **S9-R3 (absent is never 0).** Every reader keeps an explicit "absent" path: an absent number reads as its old default, never
  as 0 (absent `benchCyclesPerDay` → off, as today's absent `selfImproveEnabled`; absent `benchWeeklyMinutes` → 240). Pinned by
  tests on each reader.
- **S9-R4 (unlimited in numbers).** Inside the runner a no-limit value is `null` in `Limits` (never `Infinity`: it does not
  survive JSON, the status sync's `int4` schema refuses it and a whole sync would be dropped, and `setTimeout(Infinity)` fires at
  once). `null` makes the compiler find every comparison; each goes through one helper (`underLimit(n, limit)` = `limit === null
  || n < limit`). The status sync and `axion-evolve status` carry 0 for "no limit" (the stored meaning), and print "no limit".
- **S9-R4b (a hang guard is not a limit).** With `wallMinutes 0` or `engineerMinutes 0` a change has no settings time limit, but
  the runner keeps a host hang guard of 4 h per change (wall) and per engineer attempt, so a hung process cannot block the loop
  forever. Today the Workshop clamps every engineer run to the host 30 minutes (`workshop.ts`, `engineerCapMs`); that clamp
  follows the setting (non-zero: min(setting, 30); 0: the 4 h hang guard). A bench task's engineer cap stays at min(setting, 30 min),
  and 30 min when the setting is 0 — bench runs stay comparable with the base's recorded runs. Cost if wrong: a change that truly
  needs more than 4 h is stopped; the owner can ask for a longer guard.
- **S9-R4c (the DB default).** Migration 0072 also sets `changes_per_day`'s column default to 48 (it is 12 since 0066 while the
  API default is 48: a row first written by a patch without that field got 12; pre-existing, fixed while the table is touched).
- **S9-R5 (host constants stay).** Not settings items, so unchanged: the 3 h cycle wall (`SELF_IMPROVE_WALL_MS`), the re-judge's
  60-minute cap per base and its 45-minute reserve, 2 stopped cycle runs a day, the quota courtesy, the one-off caps. The 70-minute
  cycle reserve applies only while `benchWeeklyMinutes` is non-zero.
- **S9-R6 (the weekly budget is a setting; the controller does not lift it).** `benchWeeklyMinutes` default 240, range 0 or
  60..10080. Raising `benchCyclesPerDay` to 20 alone does not give 20 cycles: at 240 a week, about one more cycle fits this
  week. The owner lifts it on the page (or sets it to 0); the controller does not.
- **S9-R7 (the outcome fix is the go-live measurement).** The one "not live any more" outcome in the history was caused by an
  owner deploy landing on an agent change before the runner measured it. The runner measures a change only at the start of a
  later tick, and not while paused. So `golive.sh`, once the runner is idle, measures the newest live change that has no outcome
  line with `axion-evolve outcome --now` while paused (no resume). That command is the tick's own outcome check, once, under
  runner.lock; PAUSED does not stop it. It may file a revert, but it claims nothing and runs no idea round or cycle. A resumed
  tick would go on to claim work that golive's next pause or stop then fails, a revert included (final review I1). When that
  change was reverted (`reverted` or `revert_filed`), golive resumes only its own pause and stops before the deploy (exit 3):
  the revert lands first. An installed runner older than step 9 has no `outcome --now`, so at the go-live of step 9 itself the
  change goes unmeasured with a warning, as in step 8. Cost if wrong: a go-live waits for one measurement (minutes).
- **S9-R9 (cycles get turns while ideas are on).** Today (S4-R15, `loop.ts` idle branch) self-improvement runs with ideas on only
  on a tick whose idea round filed nothing. Since ideas came back on, every round filed a change, so neither step 8's re-judge
  nor any cycle ran for hours. With ideas on, self-improvement now also runs on an idle tick with no idea round due (the idea
  cadence's wait); an idea round that is due still goes first, and a real change still pauses a bench run between tasks
  (step 7). Cost if wrong: fewer idea changes per day while cycles run.
- **S9-R10 (scope of "all settings").** The survey found no other numeric limit an administrator can set outside Settings ›
  Evolution (chat model list length, grant expiry and the like are fixed policy, not settings). Host constants that are not
  settings (manual bench runs 2 a day, the one-off cap 150, the reserves, the 3 h cycle wall) stay as they are (S9-R5).
- **S9-R8 (go-live order).** Step 9 goes live only after step 8 closes (its exit check 5 asserts the 240 held).

## 4. golive.sh

`evolve/golive.sh <git-dir> <sha> <incoming-ref>`, run as root from the worktree (not from the installed tree that `install.sh`
replaces). Protected (`evolve/**`). Steps, each printed as one line:

1. Refuse (exit 2) unless root; `<sha>` exists in `<git-dir>`; the agent repo's `refs/heads/<incoming-ref>` equals `<sha>`.
2. Read the live commit (`axion-guard status`). Refuse (exit 3) unless live is an ancestor of `<sha>` ("merge evolve/main first").
3. Remember whether the runner was already paused; `axion-evolve pause golive <sha12>` unless it was.
4. Wait (poll 10 s, at most 90 min) until `axion-evolve status` shows `runner lock: free` and `guard: idle`, and `axion-guard
   status` shows no deploy in progress. Timeout → exit 4, still paused, nothing stopped. A deploy marker (UNFINISHED DEPLOY, or
   a `pending` line alone) with the Guard idle on two reads is stale → exit 4 at once, with a message for the owner.
   Then, if the newest live change has no outcome line: `axion-evolve outcome --now` while paused (busy → retried within the 90
   min, else exit 4). Reverted or revert filed → resume golive's own pause and exit 3 ("let it land, then run golive again").
5. Read live again. If it moved and is no longer an ancestor of `<sha>`: resume (only if this script paused) and exit 3.
6. `systemctl stop axion-evolve`. Failure → exit 5 (paused).
7. `evolve/install.sh <git-dir> <sha>`. Failure → exit 6: the runner stays stopped and paused; the message says to send it to
   Claude Code (an install that stops partway can leave a mixed tree).
8. `axion-guard deploy <incoming-ref> --approve <sha> --approve-base <live>`. Failure (the Guard rolls back to the old live by
   itself) → `install.sh <git-dir> <live>` so the installed runner equals live again (GL-1), then start, keep paused, exit 7.
   If the Guard did not settle (a double fault: it still shows a deploy) there is no re-install, and if the re-install fails the
   runner stays stopped and paused; either way the last line states installed and live as they are (exit 7).
9. `systemctl daemon-reload`, `systemctl start axion-evolve`, `axion-evolve resume` (only if this script paused). Exit 0 with
   one summary line: installed = live = `<sha12>`.

Tested like `install-lib.sh`: fake `axion-evolve`, `axion-guard`, `systemctl`, `git` and `install.sh` on PATH (a JSON state, a
call log, one-shot failures). Every exit path above has a test.

## 5. Exit check (step 9)

1. The page and `axion-evolve status` show 0 as "no limit" for each item; the runner obeys it (tests per item).
2. Absent values never read as no limit (tests per reader; an older-image `config` answer).
3. `benchCyclesPerDay` 20 accepted end to end (page → API → DB → runner).
4. `benchWeeklyMinutes` on the page; the runner's budget uses it; 0 removes the budget and the reserves.
5. Step 9 itself went live with `golive.sh`, in one owner command.
6. The loop kept shipping real changes; no limit that is not a settings item changed.
