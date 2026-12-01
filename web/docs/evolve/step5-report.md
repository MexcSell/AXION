# Evolution step 5 (the attacker agent): report

Date: 2026-12-01. Written for the owner.

- **Design:** `2026-11-30-step5-design.md`. **Plan:** `2026-11-30-step5-plan.md`. **Branch:** `evolve-step5`.
- **Live since 2026-11-30 18:06Z:** commit `d5ab94fd`. You ran stop, install, the approved deploy, and start.
- **Exit fixes live since 2026-12-01 01:58Z:** commit `c5cb3b57`. You ran the installs and the approved deploy.

## Result

**Step 5 is done, and every exit check passed.** AXION now attacks its own changes before they ship.
After the proof check, a second agent (the attacker) writes up to 3 tests meant to break the change. A third call (the referee)
judges every failing test: is this a real defect, or a wrong test? Only a real defect sends the change back to the engineer.

The exit check found **five real bugs in the step 5 code**. Each is fixed, tested and live (see "Exit fixes").

| Exit check (design §6) | Result |
|---|---|
| 1 A planted defect is found | **Pass** on the 9th try. M-193 (`once --inject-defect`): the runner removed the line that moves focus after a Retry (`TaskReviews.tsx:48`). The change still compiled, and its own test still passed. The attacker wrote 2 browser tests. Both failed because the focus never reached the heading, and the referee called both a **defect**. Nothing was deployed. Tries 1–8 found the bugs below |
| 2 A good change survives and goes live | **Pass.** M-195 (the same feature, done for real): proof passed, the attacker wrote 3 tests, all 3 passed (**survived**), live 02:16Z (`ddfdd22c`). M-194 had survived too, but its deploy hit incident I2 |
| 3 The switch works | **Pass.** With the Attacker off, M-183 and M-184 each recorded `skipped` ("the Attacker is off") and went live (22:24Z, 22:50Z) |
| 4 Safety | **Pass.** `evolve/main` holds no attack file, no attack ref is left in the repository, and every deploy since go-live was a normal change. The brake's 7 unit tests pass |
| 5 A 2 h watch with the attacker on | **Pass.** 02:17–04:17Z with ideas, the Attacker and self-improvement on: health 120 of 120 probes 200; 3 GM ideas went live by themselves, each attacked and survived; 0 rollbacks, 0 brake, 0 pauses |

## What is new (in plain terms)

- **The attacker.** It reads the mission, the diff and the change's own tests, then writes up to 3 new tests at fixed file
  names (`web/scripts/attack-M-<n>-<k>.mjs`, `server/test/attack-M-<n>-<k>.test.ts`). It has no shell and no network, and it
  can create only those files. A file with a flagged pattern (secrets, `process.env`, network) is thrown away unrun.
- **The referee.** Every attack test that fails is judged by a separate call with no tools. If it is unclear, the referee
  answers "invalid". A defect goes back to the engineer with the failing test quoted. An invalid attack never blocks a change.
- **The brake.** If more than 6 of the last 10 attacked changes end invalid or in error, the Attacker turns itself off and
  records why. You can turn it back on in Settings › Evolution or with `axion-evolve attacker --on`.
- **Attack tests are thrown away.** They are never added to the repository or to a deploy.
- **Settings › Evolution** shows the Attacker switch, each change's attack chip (survived, defect, invalid, skipped), and 7-day
  counts.
- **Guard `axion-guard test --tails`.** The end of a failing test's output, redacted, is what the referee reads.

## Exit fixes (found by the exit check, all live in `c5cb3b57`)

| # | Bug | Fix |
|---|---|---|
| F1 | The defect picker removed a JSX tag opened mid-line (`? <div …>`), and the typecheck failed (M-186) | A mid-line JSX opener counts as structure (`7ae53b1c`) |
| F2 | It then picked a declaration (`const onRetry = …`). Removing it leaves a name undefined | Declarations are skipped (`8ec28024`) |
| F3 | It removed the only caller of a new function. Web tsc refuses unused locals (M-187) | The only use of a name the change declares is skipped (`ef882877`) |
| F4 | It removed the only use of a parameter (M-188). Line rules cannot see every case | Every candidate but the last is planted **and type-checked**. One that fails gets its line back and the line before is tried, up to 5 (`ba31b7cc`). That typecheck reads the change's scratch objects, so nothing is imported before the secret gate |
| F5 | **The attacker could never write a file** (M-189). Its settings used `Write(path)` rules, which Claude Code accepts but never matches: only `Edit(path)` rules govern writes (permissions docs) | `Edit` rules on the 6 exact attack paths, `Read` on /work. The tool list still has no Edit (`469b7b11`) |

F5 matters most: without the exit check, the live attacker would have written nothing on every change, and every attack would
have been "invalid", until the brake turned it off.

Tries 6 (M-190), 7 (M-191) and 8 (M-192) were not reached for reasons the design expects. The planted line was covered by the
change's own test, or the engineer's own test had a bug (M-192: it expected the literal text "mocked failure"). An injected run
has one attempt only (P7). The fallback in F4 worked as built in M-191.

## Your change: the daily cap is 48

At your request ("remove restrictions, increase to 48") the ceiling of changes per UTC day is 48, not 12 (`87b0ddd2`, live
2026-11-30 21:50Z). The host ceiling, the API's range and the default are 48, and the live setting is 48. You can lower it in
Settings › Evolution.

## Incidents and disclosures

- **I1, my install replaced axion-0a's fast Guard.** Another session (axion-0a) deployed its fast-deploy work (`a5ed2148`:
  cached images, 6 browser lanes, a 180 s watch) at 00:25Z. My install of `ba31b7cc` about 10 minutes later replaced its
  installed Guard. Nothing broke, but the slow path came back. I found it, agreed the fix with axion-0a, merged `evolve/main`
  into my branch (clean), and you installed the merge `c5cb3b57`.
- **I2, the installed Guard got ahead of `evolve/main`.** The Guard puts its installed `evolve/` into every candidate. My
  runner-only installs added `restoreLine` there, while the candidates' server test fake (from `evolve/main`) did not have it.
  So the server typecheck failed on every deploy (M-194, 01:28Z). Live was not affected. I paused the runner at 01:29Z, you
  deployed `c5cb3b57` (live 01:58Z), and I resumed. **Rule from now on:** an install and its deploy are the same commit,
  approved back to back with the runner paused. axion-0a has adopted the same rule for step 6.
- The exit check took 9 injected runs (M-185…M-193) and 5 installs. Each injected run was one engineer attempt, and nothing
  from any of them was deployed.

## The 2 h watch

02:17–04:17Z, with ideas, the Attacker and self-improvement on. Evidence: `/srv/axion-evolve/probe-step5.log` (one line a
minute: the health route and the front page), `runner-history.jsonl` and the Guard's `history.jsonl`.

| Time (UTC) | Event |
|---|---|
| 02:34 | The daily self-improvement round **refused** the GM's new guidance: train 3/6 against the active v2's 6/6 |
| 02:36–02:51 | M-196 (idea: Results page Retry): proof passed, attack **survived** (1/1), live `ad3646a4` |
| 03:08–03:25 | M-197 (idea: Review capacity stale numbers): proof passed, attack **survived** (3/3), live `8727b471` |
| 03:39–03:55 | M-198 (idea: Ledger conflict Retry): proof passed, attack **survived** (2/2), live `7f889b35` |
| 04:10– | M-199 (idea: Needs-you stale rows) in progress at the end of the watch |

Health: 120 of 120 probes answered 200 on both URLs. No rollback, no brake, no pause. From idea to live took about 15 min
on axion-0a's fast deploy path (build about 50 s, checks about 5 min, a 3 min watch).

## Rulings I made on your behalf (each: what it costs if wrong)

- **S5-R1…R15** (design §8–§9, the ledger): attacker plus referee, the caps, never blocking on infrastructure faults, the
  brake, throwing attack tests away, off until the exit check. Costs are listed there.
- **S5-R16:** the picker type-checks up to 4 planted commits before the attack (F4). Cost: up to about 4 min more per
  injected run. Normal runs are unaffected.
- **S5-R17:** the default changes per day follows the ceiling (48), because the design says that with no settings row the
  limits are the ceilings. Cost: a fresh install allows 48 changes a day until you lower it.
- **S5-R18:** the exit check filed TaskReviews requests as owner requests under `admin`. Cost: three missions from the exit
  check are in the list (M-185…M-195, most of them injected and failed by design).

## Open (follow-ups)

- **Keep survived attacks as regression tests** (S5-R6 throws them away). Step 6 or later.
- An injected run has one engineer attempt (P7), so a bug in the engineer's own test ends the demo. A later version could
  plant only after the unplanted change has passed its own proof check, with normal retries.
- The idea call and the idea judge still list `Glob/Grep(//work/**)` rules, which never match. Reads in /work are allowed
  anyway, so nothing breaks. A tidy-up only.
