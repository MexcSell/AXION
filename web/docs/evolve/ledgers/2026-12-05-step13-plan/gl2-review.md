# Go-live 2 review (step 13): task set v4, install bars (b), re-judge budget, B13 merge

Reviewed: Range 1 `455bba4a..fc8dd6ba` (S13-R6) and Range 2 `7c77cf0f..98ad1990` (v4, bars (b), tests, the B13 merge), against
S13-R3, R5, R6, R7, R8 and §5. Read-only. I re-ran `calibrate.test.ts population.test.ts selfimprove.test.ts cli.test.ts`
(254/254 pass). I did not run vitest and set no database env. Every check on the bench files printed counts or booleans only. This
review names no task id, task text, check name, per-task result or rate.

## Spec compliance: ✅ (no gaps that block; notes below)

- **S13-R3 / R8 (the files).**
  - `tasks-v3.json` is byte-identical to the previous `tasks.json` (`cmp`).
  - `tasks.json`: version 4, which `parseTaskSet` reads as 4; `benchBase` is B13; 16 train and 8 holdout. The holdout is
    byte-identical to v3's. `dropTests` equals v3's and the reserve's.
  - Of the 16 train tasks, 11 equal their `reserve.json` entries byte for byte. The other 5 equal their v3 entries in content and
    differ only in key order.
  - No chosen mission is in `skipped`, which has 59 entries: 14 kept from v3 and 45 "left out: less informative". No skipped
    reason holds a number.
- **S13-R7.** B13 (`0619ffed`) has B12's tree (`8858de0f`) and B12 as its parent. Merge `98ad1990` has parents
  `6e573a28` and `0619ffed` and no file changes.
- **S13-R5.**
  - `SEQUENTIAL` is set (b), and `EVOLVE_SEQUENTIAL` mirrors it.
  - (a) stays a literal at `BAR_SETS[0]`. The constants test pins `BAR_SETS[1]` deep-equal but not identical to `SEQUENTIAL`,
    the contract mirror, `EVOLVE_SEQUENTIAL_PASS3`, and `CALIBRATION_BOUNDS` (unchanged).
  - `calibration.json` is untouched (B12).
  - Every displayed bar is built with `barText`/`evolveBarText`:
    - in the runner: `population.ts:405-416` and `cli.ts:401`;
    - on the web: `Population.tsx:230-231` and `help/pages/evolve-loop.ts:5`;
    - the browser script `web/scripts/api-evolve-population.mjs` only matches `\+[0-9.]+`.
  - The saturated cases still hold at `pass3 = 2`: the fixture's 12 − 11 = 1 and the mock's 14 − 12.7 = 1.3. The default
    12 − 6.5 still reads not saturated.
- **S13-R6.** `rejudgeReserveMin: 80` and `rejudgeCapMin: 320`. A started member is never cut (`population.ts:483`). The constants
  are pinned (`population.test.ts:78-84`), and the CLI line reads the constant (`cli.ts:397`).
- **"Ships in the v4 commit".** `fc8dd6ba` is a separate commit, but it is not in go-live 1's `4990d6d3`
  (`merge-base --is-ancestor` is false). It goes live in the same install as v4, so v3's retiring re-judge on B12 never runs
  under 320. The intent holds.
- **Anti-gaming.** The commit messages, comments, test names and the contract hold no bench data. The tests use the `T(...)`
  fixture ids (see M8).

### The controller's ruling (the committed calibration is checked at the bars it was chosen under)

It is sound and, given S13-R5, necessary:
- S13-R5 keeps B12's `calibration.json` until the 8-run rewrite and says the committed-file test asserts step 12's bounds.
- At set (b), B12's file misses 2 of step 12's bounds (count from `boundsMet`; at (a) it misses 0). Asserting at `SEQUENTIAL`
  would fail or would need a weakened bound.
- Checking at (a) keeps B12's file meaning what it meant (the binding "nothing that reads B12's calibration may change meaning").
  No runtime code reads `calibration.json`: `CALIBRATION_FILE` is used only by the test and the `calibrate.ts` CLI.
- Once the file is B13's, the helper switches to `SEQUENTIAL`, and `chooseBars` must return `SEQUENTIAL`'s index. A different
  pick fails the test, which forces S13-R5's third go-live.

The cost, accepted by the spec: no committed test carries evidence for (b). That evidence is the controller's provisional
calibration (S13-R5: "kept as controller evidence and is not committed"). See M3 and M4 for two loose ends.

### Range 2 scenario tests (checked by arithmetic, active mean 2.0 unless noted)

Every rewritten scenario still lands where its title says:

| Test | Arithmetic | Lands on |
| --- | --- | --- |
| `SEQ_CASES[1]` | 1 + 3 + 2·0.5 = 5, d 3 | exactly `pass2` |
| `SEQ_CASES[2]` | run 2: 3.5 (d 1.5); run 3: 1 + 1 + 3·2/3 = 4 (d 2) | `continue2`, then exactly `pass3` |
| `SEQ_CASES[3]` | 3.67, d 5/3 | under `pass3` → refused |
| `RJ_RUNS_SEED6` + run 2 | 5.0, d 3 | exactly `pass2` |
| `rjRestart` | 3.5 (d 1.5), then 4.0 (d 2) | `continue2`, then `pass3` |
| Default re-judge | 4.0 over 2 (d 2, continue), then 4.0 over 3 (d 2) | exactly `pass3` |
| active_changed part g | 5.5 vs 4.0 (d 1.5), then 4.0 vs 4.0 | continue, then refused |

- **The float cases.** `calibrate.test.ts` checks both properties: each float difference is 2 in sixths and under 2 as a float.
- **The sixths check.** `population.test.ts` places each case against `SEQUENTIAL` in sixths. It replaces the typed pin
  `['+1','+1.5','+2.5','+1.67']`, which broke S12-R7. The text format is still pinned by
  "barText builds the bars as text" and the contract mirror test.
- **No weakened assertion in Range 2.** "A third run decides" still needs a third run. The refused case is now nearer the bar
  than before (d 5/3 against d 1).

## Quality: good, with one test-integrity gap in Range 1

The Range 2 test work is careful:
- The scenarios derive from `SEQUENTIAL` where that stays readable, and the fixtures assert their own place on the bars.
- `rjRestart` replaces three copies of the inline run-2 fixture.

Range 1 was done mostly by changing numbers:
- One test now passes without exercising what its title claims (I1).
- The two tick-level week cases no longer sit on the re-judge's week edge.
- A newly reachable path (the reserve order flipped, 80 > 70) has a stale comment and no tick-level test (M1).

## Findings

### Critical

None.

### Important

**I1: `evolve/runner/selfimprove.test.ts:3059-3076`. "two stopped rejudge runs past 15 minutes never cut the started member" no longer
puts any budget in play.**
- **Why it is vacuous.** The two stopped runs cost 2 × 480 s = 16 min. The fake's `benchUsage` derives both `weekSeconds` and
  `rejudgeSeconds` from them, which gives 16 min each.
  - Before S13-R6: 16 + 45 > 60, so a member that had not started was stopped by the cap, and the test proved that a member
    started only through stopped runs (final review F1) is not cut.
  - Now: 16 + 80 ≤ 240 (week) and 16 + 80 ≤ 320 (cap), so no member is stopped, started or not. The commit only rewrote the
    assertion message at `:3071`; the title and the `> 15 * 60` threshold are the old cap edge.
- **Failure scenario.** A regression in which `rejudgeBudget`'s `started` early return no longer applies to a member whose only
  runs stopped would still pass this test.
- **What still covers it.** That regression is caught today only indirectly:
  - `:3080-3089` catches it through the week (230 + 80 > 240);
  - the cap-and-reserve test's `h` (`:2921`) catches it through the cap, for a member with a done run.
- **The related unit case.** `population.test.ts` (rejudgeBudget's `started: true` case: week 300, re-judge 100) no longer has
  the cap over (100 + 80 ≤ 320), so the cap bypass for a started member is no longer tested at unit level either.
- **Fix (test only).** Give `:3062`'s fake `usage: () => ({ weekSeconds: 0, oneOffSeconds: 0, rejudgeSeconds: 240 * 60 + 1 })`,
  or derive the threshold from `POPULATION`, and retitle it with the cap from the constant. Do the same for the unit case's
  `rejudgeSeconds` (for example `241 * 60`). Optionally move `:2916` and `:3415` (`weekSeconds: 195 * 60 + 1`, the old 240 − 45
  edge) to `160 * 60 + 1`. As written they trip at both 45 and 80, so no tick-level test tells the new reserve from the old.

### Minor

**M1: `evolve/runner/rejudge.ts:302`. The reserve order flipped, a stale comment, and an untested path.**
- The comment says "the week: the cycle's own 70-minute reserve records `budget`". That held while 45 < 70.
- With 80 > 70 and a weekly budget of 240, a week of 160 < used ≤ 170 minutes holds a re-judge member back, and the cycle then
  starts in the same tick (`selfimprove.ts:814-825`). That inverts S8-R11's "the re-judge before any cycle" for that window.
- The tick handles this safely: it is the same `none` → cycle path the cap uses, and `rejudgeKnown` re-reads within an hour.
- It is latent on live (weekly 0). Fix the comment, and consider one tick test at `weekSeconds: 165 * 60`.

**M2: the weekly setting range against the 80-minute reserve.**
- `EVOLVE_BENCH_WEEKLY.min` is 60 (`shared/contracts/src/evolve-loop.ts:24`). With a weekly budget of 60–79, a re-judge member
  can never start (0 + 80 > budget). With 70–79, cycles still start while the re-judge never does.
- The default 240 is fine: a member starts while the week is ≤ 160, so up to three members in a week.
- Not live (weekly 0) and allowed by the spec. Either document it in the help's weekly-minutes text or raise the minimum to the
  re-judge reserve in a later step.

**M3: `evolve/runner/calibrate.ts:320-339`. The controller's CLI does not follow the ruling.**
- `node evolve/runner/calibrate.ts` prints "Install bars: (b)", then both tables at `SEQUENTIAL` over B12's file. At (b), two of
  step 12's bounds miss there. It then prints "chooseBars: set a".
- Anyone taking evidence from this output while the file is B12's reads a table that misses bounds, next to a choice that
  disagrees with the install bars. No runtime effect.
- Use the same rule as the test helper (simulate at the bars the file was chosen under, and say which), or print a one-line note.

**M4: `evolve/runner/calibrate.test.ts:22-39` (`calibrationBars`).** The "previous set's base → `BAR_SETS[0]`" branch states a
rule, but it is a one-time fact about B12.
- At the next set change, the previous file is B13's, chosen under (b) or a third go-live's set. The helper would still return
  (a).
- It fails loudly (the pinned one-decimal numbers and `c.index` would not match), so it is not silent.
- Key it on B12's base, or say "B12: set (a)" in the doc comment, so the next step does not have to reverse-engineer it.

**M5: stale or wrong text.**
- `evolve/runner/rejudge.ts:8` still says a member "reserves 45" (line 9 next to it was updated to 320).
- `evolve/runner/selfimprove.test.ts:2788`: the section header still says "60 minutes per base".
- `evolve/runner/selfimprove.test.ts:2602` (and the bars report) call d = 5/3 "a sixth under the run-3 bar". It is a third (two
  sixths) under 2. The case is still a valid refusal; `population.test.ts`'s 11/6 case is the true sixth-under case.
- `web/docs/improve/STATE.md:7,11,55-56` still states the old bars and the 60/45 re-judge budget as current. Update it at the step
  close.

**M6: `evolve/runner/population.ts:47` (observation, outside S13-R6's scope).** `cycleReserveMin: 70` was not revisited. On v4
every train task varies, so a cycle's repeat runs approach the full set: run 1 (about 26 min) + up to two repeat runs (about 53)
+ holdouts (about 26), roughly 105 engineer-minutes. That is the same reasoning that set the re-judge reserve to 80. A started
cycle is never cut, so this only lets the week overrun by up to about 35 minutes. Latent on live (weekly 0). Record it for the
8-run check.

**M7: no committed-file test loads the real `tasks.json` with `tasks-v1.json`…`tasks-v3.json` and `reserve.json` through
`loadOldSets`.** The controller checked this by hand. The synthetic tests (`selfimprove.test.ts:2341`, `:2461`;
`screen.test.ts:201` "set version 4" off) cover the logic, not the shipped files. The gap existed before this change. A one-line
committed-file test would catch a missing or mis-versioned old set before install.

**M8: the `T(...)` fixture ids.** The id scheme of the `T(...)` fixture (`selfimprove.test.ts:1446`) has the same shape as real
bench ids, and a few coincide (count only; I do not name them here).
- This dates from step 8, and every result in the fixtures is synthetic, so no real per-task result is disclosed. The new
  comments mention fixture ids more often, but they add no new kind of exposure.
- Worth moving to a non-colliding prefix in a later cleanup, so a fixture comment can never read as a statement about a real
  task.

## Ready for go-live 2: No, ready once I1 is fixed

I1 is a test-only fixture change, and no product change is needed. With I1 fixed, go-live 2 is ready. M1–M8 do not block.
