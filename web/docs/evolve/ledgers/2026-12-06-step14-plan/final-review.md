# Final whole-branch review: step 14, go-live 1 code (2c06dae9..5f41ca63, branch evolve-step14)

Reviewer: final whole-branch seat (opus), read-only. I followed the method in `superpowers/7.0.2/.../code-reviewer.md`.

Inputs I read:
- the package diff;
- the spec (S14-R1..R9, §5) and the plan (Global Constraints, Review Focus);
- the ledger, and the task-1..4 reviews;
- the current files at 5f41ca63: `bench.ts`, `selfimprove.ts`, `screen.ts`, `effects.ts`, `calibrate.ts`, `reserve.ts`, `reselect.ts`,
  `build-tasks.ts` (stacking), `golive.sh`, `install.sh`, `guard/deploy.ts` (migrate step), and `server/src/migrate.ts`.

What I ran:
- runner suite: 849/849 pass;
- bench suite: 77/77 pass.

What I did not run, as the rules say: server vitest, the Guard suite, either tsc, and the browser scripts.

How I probed the bench data: two boolean and count scripts in the session scratchpad. They print counts and diff line numbers only,
never a value from `evolve/bench/*.json`.

## Strengths

- **The pairing is one rule, applied in one place.**
  - `loadOldSets` (selfimprove.ts:720-750) accepts the reserve at n−1 or n from v4 on. It reads `reserve-v<k>.json` for
    k = 1..rv−3, each at version k+2, and never throws.
  - `readState` (screen.ts:52-57) adds only `reserve.version === set.version`. It reads files only, before the first CLI call.
  - The population gate, the cycle's forbidden union and the screening all derive from the same `loadOldSets` result. They
    cannot disagree.
- **The live-state transitions are all covered, and pass:**
  - today's state: v4, a version-3 reserve, no reserve-v1 → ok, screening off, no CLI call;
  - after go-live 1: v4, reserve version 4, reserve-v1 at version 3 → ok, and screening open on the reserve's base;
  - after go-live 2: v5, reserve version 4, reserve-v1 → ok, screening off;
  - every malformed combination fails closed with the unchanged fixed texts.

  Tests: selfimprove.test.ts, the "S14-R2, S14-R5: loadOldSets pairs…" table; screen.test.ts, the two S14-R3 tests.
- **The interfaces between tasks line up:**
  - `reserveNext` writes `version: prev.version` (4) and the qualified drop list.
  - `selectNext` checks that the reserve's version equals prev's, and that the two drop lists are the same set. It emits
    `prev.version + 1` through `parseTaskSet`.
  - `loadOldSets(v5)` then needs tasks-v1..v4, a version-4 reserve and reserve-v1 at version 3. That is exactly the go-live 2
    file state.
  - `chosenBarsOnDisk` on v5 reads `tasks-v4.json` for the previous base, and B13 is recorded.
  - Boolean checks on the shipped files: `B13_BASE` equals the base of tasks.json and of calibration.json today, tasks.json is
    version 4, reserve.json is version 3, and the reserve's base differs from the set's.
- **Matching by id is sound.** `build-tasks.ts:629-663` puts each mission in at most one group (`used`). The id is
  `t<missions in history order>`. So "id in prev" is the same as "same mission set". `selectNext` also re-checks the mission set
  (reselect.ts:139).
- **The rankByInformation refactor leaves selectV4 unchanged.** The tie keys are the same sorted id set, and the 11 step 13 tests
  are untouched.
- **Error texts are fixed throughout.** Every catch replaces a `parseTaskSet` message, which can quote an id, with a fixed text.
- **The anti-gaming probes are clean on every line this branch adds** (code, tests, docs) and on its commit messages:
  - 0 real task ids;
  - 0 real check names, by two probes: names of 12 or more characters, and names of 6 or more characters;
  - 0 real judge or drop paths;
  - 0 real request-text lines.

  One mission number hit is graded as Minor 6.
- **The budget change is clean.** The help text and the form message build the range from `EVOLVE_BENCH_WEEKLY`, and the runner
  holds no copy of it. The reasons build from `POPULATION.cycleReserveMin`. The rewritten re-judge and cycle edge tests still hit
  both edges.

## Live-state transitions, including rollbacks

How the installed copy moves: install=deploy is enforced by `golive.sh`.
- Step 6 stops the runner. Step 7 runs `install.sh`, which `git archive`s into `guard.new` and swaps it in whole
  (install.sh:64-76). So code and `evolve/bench/*.json` always move together, and no stale `reserve-v1.json` can linger.
- If the deploy fails at step 8, golive re-installs the old live commit. Installed equals live, and the runner restarts on that
  pair.
- If the Guard did not settle (a double fault), the runner stays stopped and paused.

| Point | Runner and files | Image | Result | Why |
|---|---|---|---|---|
| Today | step 13, v4 with reserve version 3 | step 13 | ok; screening off | the step 13 gate `set.version !== 3` |
| After go-live 1 | step 14, v4 with reserve version 4 and reserve-v1 at version 3 | step 14 | ok; screening on R14 | selfimprove.ts:733-746; screen.ts:52-57 |
| go-live 1 deploy fails after the migrate step | re-installed step 13 (golive step 8) | step 13 slot, DB at 0074 | ok; screening off | `assertSchemaCurrent` accepts a schema ahead of the image (migrate.ts:50-60); see Minor 1 |
| A later agent change rolls back (Guard) after go-live 1 | step 14, unchanged (the Guard never writes `$ROOT/guard`) | the previous image: go-live 1 or later, so `screening: true` | ok; screening goes on | R14 stays reachable: reverts are new commits on top (inferred from the revert-mission design; I did not trace it in `deploy.ts`) |
| go-live 1 double fault: the Guard does not settle (golive step 8), and the owner runs `axion-guard rollback`. Installed = step 14, live = step 13, and the runner stays stopped and paused until someone starts it. | step 14, with go-live 1's files | step 13, which reports `screening: true` | if started: screening opens on R14 | A chunk whose run errors before it starts holds screening for that UTC day (screen.ts:151-154: `holdDay` and a once-a-day line), so at most one try a day; nothing is scored. Not traced: whether a base missing from the live repo errors before the start. The other paths are as in the row after go-live 1. Fix: finish golive, or re-install, before resuming. |
| The step 13 runner reads go-live 1's files | — | — | unreachable | install.sh swaps the tree whole; if it were reached, step 13's `reserve.version === 3` check would stop the population (safe, but a full stop) |
| After go-live 2 | v5, reserve version 4, reserve-v1 | step 14 | ok; screening off | `rv === n − 1`; the screening pairing is 4 ≠ 5 |
| go-live 2 rolled back (re-install of the go-live 1 commit) | v4, reserve version 4, reserve-v1 | go-live 1 | ok; screening is `done`, not reopened | `readState` reports `done` when no task is under 3 results or the cap is used; exit check 3 requires one of the two before the selection |

## Issues

### Critical (Must Fix)

None.

### Important (Should Fix)

**I1. The S14-R4 too-few rule is neither encoded nor tested.**
- Where: evolve/bench/reselect.ts:113-189 (`selectNext`) and reselect.test.ts.
- What is wrong:
  - Spec §5.1 lists "`reselect.ts` on v4 → v5 (… the too-few rule)" among the tests per ruling.
  - S14-R4 states the rule: v5 ships if it has at least 14 observed-varying train tasks, or more than v4 has.
  - The plan's Task 4 dropped it. `selectNext` only returns `observedVarying` and `prevObservedVarying`, and the CLI prints them.
    The ship or no-ship decision is left to the controller's arithmetic, with no code and no test.
- Failure scenario: after screening, the controller reads "13 observed varying; v4 had 13". A boundary misreading ships v5, or
  holds it back, against the rule, and exit check 1 lacks its test. The anti-goal "the rule is fixed before any screening result"
  then rests on prose alone.
- Fix: a pure `v5Ships(observedVarying, prevObservedVarying, train = 16): boolean`, true when `ov >= train − 2 || ov > prevOv`.
  - Add tests for 14 vs 13, for 13 > 12, and for 13 vs 13 → false.
  - The `--next` CLI prints "ships: yes/no", and exits non-zero (or refuses to write `--out`) when the answer is no.
- When: this is a plan gap, not an implementation defect. It does not affect any go-live 1 path. It is about 15 lines. Landing it
  with the go-live 1 data commit would pin the rule in code before any screening result exists, which S14-R4's heading asks for.
  At the latest it must land before the selection runs.

### Minor (Nice to Have)

**Minor 1. Migration 0074 narrows a CHECK. It is the first evolve migration that is not expand-only.**
- Where: server/migrations/0074_evolve_weekly_min.up.sql:6-11.
- What is wrong: since 0066, every evolve migration carries an "expand-only (old code keeps running on the new schema)" test (C3:
  evolve3-migration.test.ts:8). 0074 rewrites rows and narrows the check.
- Failure scenario: a step 13 slot runs on a DB at 0074. That happens during go-live 1's blue/green window, or after golive's
  step 8 fallback. There, a PUT `/evolve/settings` or a `settings-set` with 60..119 passes step 13's zod, fails the DB check
  (there is no 23514 mapping in server/src), and returns 500 instead of 400. Nothing is corrupted, and live stores 0.
- The controller already accepted this (ledger, T1 ruling 2).
- Fix: none in code. Record it in the step report and STATE as a deliberate C3 exception, so a later step does not cite 0074 as
  precedent for narrowing in silence.

**Minor 2. S14-R1's "count of rebuilt tasks whose judge paths changed" is produced by no script.**
- Where: reserve.ts:57-58 counts `rebuilt` only.
- Failure scenario: the controller computes it by hand from the scratch qualified file and tasks.json. That is an ad-hoc read of
  bench content, where an accidental print would break the anti-gaming rule.
- Fix: add `rebuiltChanged` (an id in prev whose `judgeTests` set differs) to `reserveNext`'s result and its count line.

**Minor 3. `--old` completeness is validated by neither CLI.**
- Where: reserve.ts (`parseNextArgs`) and reselect.ts:222.
- This is the ledger's T4 m4, extended to the transform.
- Failure scenario: `reserve-v1.json` is left out of `--old`.
  - The transform's id-collision throw, which guards the forbidden union's premise, silently checks fewer ids.
  - The holdout fill's exclusion silently drops reserve-v1's missions.

  Neither can fire under the rule, so the effect is a lost guard, not a wrong file.
- Fix, optional: require the `old` versions to cover 1..prev−1, plus at least one set whose version is prev−1 and whose base is
  not that of `tasks-v<prev−1>`.

**Minor 4. The holdout fill counts reserve-v1's tasks as train missions.**
- Where: reselect.ts:165.
- What is wrong: every task of an old reserve has `split: 'train'`, so its missions are excluded from the fill. S14-R4 says
  "train mission of v1 to v5".
- Impact: this is stricter than the spec and is documented in the code comment. It is harmless, because the T14 build's
  candidates exclude reserve-v1-only missions. It can only shrink `fillable`.
- Fix: none needed. Note it in the report.

**Minor 5. S14-R3's text disagrees with the binding plan.**
- Where: design doc S14-R3, "the reserve's version equals the current set's version − 3".
- What is wrong: under the plan's numbering (Global Constraints: `reserve.version === set.version`), "− 3" is wrong. The spec
  left the exact test to the builder, so the code is right.
- Failure scenario: a step 15 builder reads the spec, not the plan, and implements "− 3".
- Fix: correct the sentence in the step report or STATE.

**Minor 6. The design doc names one real mission number.**
- Where: web/docs/evolve/2026-12-06-step14-design.md:122, in the build's side-effects list.
- Boolean probe: that mission is in a set's `skipped`, not in any task. The same number already appears in the committed step 7
  and step 12 designs. The proposer's tree drops `web/docs/`.
- Impact: it is no task id, text, check name or rate, so the rule is not broken. It is still a member of the forbidden union in a
  committed doc.
- Fix, optional: write "below the step 4 floor".

**Minor 7. Task 2's new fixture ids do not follow the 9xx ruling.**
- Where: selfimprove.test.ts (`V4_OLD`, `RESERVE14`), screen.test.ts (`RESERVE_V3`).
- What is wrong: T2's new fixtures use 3-digit ids in the real format: t444, t701 and t401. The ledger moved T3's and T4's
  fixtures to 9xx for this reason (step 13's lesson M8).
- Today: my probe finds no hit against a real id. But real mission numbers grow by roughly one change every 70 minutes, so these
  ids will fall inside the real range within months.
- Failure scenario: a future real task with one of these ids. The letter of "never the real task files' ids" is then broken, and a
  test could pass for the wrong reason, because a real name would be forbidden anyway.
- Fix: renumber to 9xx (or 5+ digits) at the step 14 close, together with M8.

The parked and deferred items from the task reviews are triaged below.

## Triage of parked and deferred items

| Item | Where it was ruled | Verdict |
|---|---|---|
| T2 Minor 1: the default `reserve-v<k>.json` path is not pinned (effects.ts:2056; the code is correct: `../bench/reserve-v${k}.json`) | ledger: lands with the data commit | **Before go-live 1, in the data commit, as ruled.** A typo would stop the population and the screening in silence. |
| T2 Minor 2: no v5 `screeningStep` test that is open | parked (step 15) | Stays parked. v5 is off by design in step 14. |
| T2 Minor 3: `B13_BASE` is pinned against itself | parked | Stays parked. My boolean check shows it equals the base of tasks.json and of calibration.json. The committed-file test catches a drift once tasks-v4.json exists. |
| T2 Minor 4: stale comments in oneoff.ts (6, 437) | parked | Stays parked; cosmetic. |
| T2 Minor 5: the no-flag log is gone when the reserve is off | noted | Stays parked. |
| T3 Minor 2: the `--next` dispatch is loose | parked | Stays parked. |
| T3 Minor 3: a repeated prev id is counted twice | parked | Stays parked. The builder never repeats ids, and `selectNext` throws on a repeat. |
| T4 m3: mission uniqueness over the whole output | parked | **Before go-live 2** (cheap, and on go-live 2's own path). One fixed-text throw guards S14-R4's "never in holdout" against a mismatched reserve. |
| T4 m4: `--old` completeness and the untested `need < 0` | parked | Before go-live 2, optional (see Minor 3). |
| T1 Minor 1: the SQL pin is duplicated | parked | Stays parked. |
| T1 Minor 3: STATE.md shows the old 60 | at the close | At the close, as ruled. |
| Minor 7: T2's new fixture ids are outside 9xx | new | At the step 14 close, together with M8. |
| M8: a step 13 fixture number equals a real id (not in this diff; 0 hits in the added lines) | parked | Stays parked for step 14. Fix it in the step 14 close, because the letter of the rule is broken on main. |
| I1 above (the too-few rule) | new | Preferably in the go-live 1 data commit; at the latest before the v5 selection. |

**Gates for go-live 1.** These are the controller's steps, not code findings, and each is required:
1. The data commit:
   - `git mv reserve.json reserve-v1.json`, byte for byte;
   - the `reserveNext` output as `reserve.json`, at version 4 on R14;
   - the T2 Minor 1 shipped-copy test.
   - The committed-files test (selfimprove.test.ts, "S13-R4 (committed files)") must then pass on the real files. It is the one
     test that reads them through `loadOldSets` with `requiredOldReserves`.
2. S14-R2's recheck of the generic data attributes against reserve v2's names, plus a test if a new one is found. No code covers
   this yet.
3. R14 merged with `-s ours` into the go-live 1 commit, so the Guard sees it before the first chunk.
4. The suites at the staged commit, which I did not run:
   - the full server vitest. The ledger's 5-file run did not include `server/test/evolve3-missions-cli.test.ts`, which this
     branch changes; by reading, its edit is correct (120 is accepted; 60 and 119 exit 2).
   - the Guard suite;
   - both tsc runs;
   - both browser scripts.
   - The tsc runs matter because evolve/ is type-stripped, not type-checked; only `server/test/evolve2-runner-bodies.test.ts`
     type-checks the new `RunnerEffects` member.

## Declined to judge

- **The trial build of record, the cut value, and the real qualified file.** They are scratch, not in the diff. The transform's
  safety depends on the right cut. I could only check that the code takes it as an argument and refuses a non-integer.
- **The provisional and binding calibration, and go-live 2 and 3 (S14-R6).** They are later controller tasks with their own
  review.
- **The Guard's check that R14 is present.** It is outside this repo diff; it is step 13's mechanism, unchanged.
- **Whether real mission numbers will ever reach the 9xx range of T3's and T4's fixtures.** Today's numbers are far below it, so
  those fixtures are safe for this step. T2's are not in 9xx: see Minor 7.
- **Whether 110 and 120 are the right numbers.** The spec fixes them, and I checked only that they are applied consistently.
- **Whether 16 train and 8 holdout are the right sizes, and whether the information rule is right.** Both are step 13's and
  unchanged by ruling.
- **The server vitest, the Guard suite, tsc and the browser scripts.** I did not run them, by the rules. They are listed as gates
  above.

## Assessment

**Ready for go-live 1: Yes**

Reasoning: no Critical issue, and no code defect on any go-live 1 path. The pairing, the old reserves, the forbidden union, the
transform → selection → loadOldSets chain, migration 0074 and every rollback path were checked against the code and the install
mechanism. The one Important item (I1, the too-few rule) does not touch go-live 1. It should be pinned in code before screening
results arrive, and must be before the selection. Go-live 1 itself still requires the four controller gates above, including the
deferred shipped-copy test in the data commit.
