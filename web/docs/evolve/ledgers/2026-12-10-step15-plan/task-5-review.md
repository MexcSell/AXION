# Task 5 review: F3, the calibration (S15-R5)

Reviewed: 02b8b22b..68a988cd on branch s15-t5 (worktree /home/luca/AXION-s15-t5), one commit:
`evolve(15): F3, the calibration as a step function; calibration.json in its canonical format (S15-R5)`.
Read: brief, wave3-common, global-constraints, implementer report, review-task5.diff, design S15-R2/R5/exit check 3, calib-b14.py,
calibrate.ts, calibrate.test.ts, steps/rules.ts, steps/scrub.ts, steps/command.ts, effects.ts stepTrainRuns, server step-train-runs and step-state.

## Verification I ran

- `node --test --experimental-strip-types steps/f3-calibrate.test.ts`: 6/6 pass, 11.3 s in total (the reproduction test takes 6.1 s and the run test 4.9 s).
- `node --test --experimental-strip-types steps/command.test.ts`: 7/7 pass.
- `node --test --experimental-strip-types calibrate.test.ts`, on the rewritten calibration.json: 33/33 pass. The pinned one-decimal figures,
  `boundsMet` and `chooseBars` all pass on the new bytes.
- Scratch script (in the scratchpad, not in the repo). I ran `calibrationFrom(fixture, B14, 16)`, then `calibrationTable` at set (a) with
  the default draws and seed. Results:
  - A/A: -0.15 0.2%, the same 2.9%, the same's train minutes 23.3, +0.30 28.4%.
  - Re-judged: 0.1%, 1.9%, 22.8, 26.6%.

  These are exactly calibrate.test.ts's pinned figures. +0.15 gives 13.4% / 11.0%, so the power bound fails in both shapes; that makes
  4 failed lines. Installed index 0. Same-strategy pairs 1, cross-strategy pairs 119.
- Fixture shape, checked mechanically with booleans only:
  - 16 runs, each with exactly the keys {purpose, strategyVersion, engineerSeconds, solved};
  - 16 columns of 0/1;
  - column sums non-decreasing;
  - no `id` key.

  I could not verify that tied columns are "in a fixed seeded order".
- Full runner suite 881/881 and `tsc --noEmit` clean: **implementer-reported, not re-run by me** (⚠️).

## Verdict 1: spec compliance ✅ (with ⚠️ items)

| Requirement (brief / design) | Status |
| --- | --- |
| `calibrationFrom(runs, base, n)` signature and return shape (cal, constant, disagreement{same,samePairs,cross,crossPairs,luck}, variance{observed,luck}) | ✅ |
| Definitions match calib-b14.py: rates = share solved, sorted; minutes = Σ seconds / (runs × tasks) / 60 (same operation order, so bit-equal); constant = rates in {0,1}; same pairs = equal strategy version; disagreement = mean share of differing tasks; luck = mean 2p(1−p); variance = population variance of totals (python `pvariance`) vs Σ p(1−p) | ✅ |
| `calibrationText` = `JSON.stringify({benchBase, runs, rates, minutesPerTask}) + '\n'` | ✅ |
| `run F3 --base <40-hex> --n <8..32>` writes `<stepsDir>/<n>/calibration.json` (0600, dir 0700) and one F3 event | ✅ (tested) |
| Event summary: runs, constant, minutesPerTask, disagreement and variance numbers, rates, per set × shape [−0.15, same, +0.15, +0.30, same's train minutes], chooserIndex, installedIndex, failed count; texts in textMd | ✅ (24 keys, within the bound of 40) |
| Math reused rather than re-implemented: `calibrationTable`, `BAR_SETS`, `SEQUENTIAL`, `barSetIndex`, `chooseIndex` imported from calibrate.ts; default seed 20261203 and 100 000 draws (no overrides) | ✅ |
| Chooser: `chooseIndex` over all 5 sets equals `chooseBars`, which stops at the first set meeting every bound. Case 1: some set k meets everything. Both versions find k first, because no earlier set meets everything. Case 2: no set does. Then `chooseBars` builds all 5 tables too, so both see the same tables. Reusing the event's 10 tables avoids simulating twice. | ✅ |
| Test: synthetic 4×3 hand-computed. I re-derived it by hand: rates [.5,.5,1], constant 1, same 1/3 over 2 pairs, cross 1/2 over 4 pairs, luck 1/3, variance 0.5/0.5, minutes 600/60/12 | ✅ |
| Test: reproduction. `calibrationFrom(fixture, B14, 16)` deep-equals the committed file; `chooseBars` gives index 0 and the committed failed list | ✅ |
| Test: `calibrationText(committed)` equals the file's new bytes | ✅ |
| Test: `run` refuses `--n 7` and a non-hex base (plus 33, short base, repeats, unknown flag, missing flags; exit 2, no CLI call) | ✅ |
| Refuses when rules are not frozen (`!s.rules`; step-state returns only draft/frozen steps, and a rules row exists only after freeze) | ✅ |
| Refuses on pin drift: `checkPins` against the frozen pins, one event `{refused, reason, pinsDiffer: count}`, no train-runs call, no file | ✅ |
| calibration.json rewritten with `calibrationText`, values unchanged (1.0 → 1). In scope: the brief's file list and Step 2 name it. The only reader is calibrate.ts (`JSON.parse`, where 1.0 and 1 are the same number); `git grep` finds no other reader or hash pin; the trailing newline is kept; calibrate.test.ts passes unchanged | ✅ |
| Fixture `steps/fixtures/b14-runs.json`: 16 runs, no ids, columns by ascending rate | ✅ (shape) / ⚠️ (seeded tie order not verifiable) |
| Anti-gaming: no id, task text or check name in code, tests, test names, errors, event or commit message; event and textMd pass `scrubSummary` / `stepScrubber` | ✅ |
| `rates` in the event vs the global "no ... rate in any ... event" | ⚠️ The brief mandates it, so the implementer complied. See the controller note below. |
| Exit codes: 2 usage, 1 refusal or a thrown fixed text (caught by command.ts), 0 success | ✅ |
| Signature `run(fx, args, out, err)` | ✅ with deviation: an optional fifth `deps` parameter. It is type-compatible with command.ts's `Fn` and its 4-argument call. |
| Commit message as in the brief; commit by path | ✅ message / ⚠️ by-path not verifiable from the diff |
| Runner suite 881/881, tsc clean | ⚠️ implementer-reported |

## Verdict 2: task quality: **Approved**

Counts: Critical 0, Important 0, Minor 7, plus 3 controller notes.

### Minor

1. **The file is written before the event is stored.** See `evolve/runner/steps/f3-calibrate.ts:132-134` (mkdir/writeFile) and `:165`
   (event). If `stepEvent` returns `ok: false`, F3 exits 1 but leaves a candidate `calibration.json` in the step directory that no event
   records. Fix: store the event first and write the file after. Alternatively, on a refused event, `rm` the file before returning 1.
2. **The step directory mode is not enforced when it already exists.** See `f3-calibrate.ts:132`: `mkdir(..., { mode: 0o700 })` sets the
   mode only for directories it creates. The global constraint is that `steps/<n>/` has mode 700. Fix: `await chmod(dir, 0o700)` after the
   mkdir, as the code already does for the file.
3. **The run test checks only counts of the failed lines.** See `evolve/runner/steps/f3-calibrate.test.ts:150-158`. It counts lines
   containing "+0.30"/"+0.15" and checks `failed === 4`. It never asserts that the event's failed texts equal `chooseBars(committed()).failed`,
   and it never pins set (a)'s figures to step 14's values. Exit check 3 will read the event, so the event is what needs pinning. Fix: assert
   that the textMd `- ` lines deep-equal `chooseBars(committed()).failed`. Better, compute that once and share it with the reproduction
   test, which also saves about 6 s. Also assert that `setA_aa` and `setA_rejudged`, at one decimal, are 0.2/2.9/28.4 with 23.3 minutes
   and 0.1/1.9/26.6 with 22.8 minutes.
4. **The test leaks a temporary directory.** See `f3-calibrate.test.ts:101`: `codePins(setup().root)` creates a mkdtemp tree that is never
   removed. Fix: `const s0 = setup(); const pins = codePins(s0.root); s0.done();`. Or compute the pins from the same `t.root` after setup,
   overriding one entry.
5. **Defense in depth on the step state.** See `f3-calibrate.ts:113`: "not frozen" is inferred from `!s.rules`. Fix (optional): refuse
   also when `s.step.state !== 'frozen'`, with the same refusal event.
6. **Duplicated root and stepsDir defaults, and the extra parameter.** See `f3-calibrate.ts:21,99-100`: they duplicate command.ts's
   `installedRoot` and `stepsDir` defaults. command.ts never forwards its own `deps`, so a command-level test with a temp root cannot
   reach F3's real path. The wave notes ask for "exactly this signature". The optional fifth parameter is harmless and type-compatible,
   but it is a deviation. Fix (follow-up, controller's call): command.ts forwards `deps` to every Fn, and `Fn` gains the optional
   parameter in one place.
7. **Synchronous CPU in an idle tick.** See `f3-calibrate.ts:121-123`: 10 tables at 100 000 draws, about 5 s of synchronous work on the
   runner's event loop. That is acceptable for an idle tick or a CLI call. If the runner holds a lock with a heartbeat or timers, they
   stall for that long. Fix (optional): note it in the module header, or yield between sets with `await setImmediate`.

The pin refusal carries only a count (`pinsDiffer`), not which module changed. That is consistent with "no path in an event", and
`axion-evolve step status` shows the paths to the controller. No change.

### The command.test.ts edit (outside the file list)

This edit was **necessary and is acceptable**. Once F3 is built, the existing stub loop's `assert.deepEqual(t.err, ['not built'])` would
fail for F3. The edit is minimal: it drops F3 from the loop, renames the test, and adds an exit-2 assertion that keeps the "no CLI call"
check. The merge conflict with the other wave-3 tasks on the same loop line is disclosed. The resolution is mechanical: each task removes
its own function from the loop.

### Controller notes (plan-level, not implementer defects)

- **`rates` in the event summary.** The global constraint says "no ... per-task result or rate in any ... event / page". The brief explicitly
  lists `rates (the sorted array)` for the summary; the design's S15-R5 event lists only the table, the index and the failed list.
  - Precedent: the same sorted, id-less array already sits in committed `calibrate.test.ts` (`GOOD.rates`) and `calibration.json`.
  - Difference: step events are stored in the DB and shown on the Steps tab, while `evolve/bench/` is kept out of images by
    `.dockerignore`.
  - Risk: no task identity is revealed.
  - Ruling needed: confirm that the sorted array is an allowed aggregate, or drop `rates` from the summary and keep only the count and
    `constant`.
- **The fixture's location and content.** `evolve/runner/steps/fixtures/b14-runs.json` sits outside `evolve/bench/`. Neither
  `BENCH_DROP_PATHS` nor `.dockerignore` covers it, so it ships in app images and in any engineer tree cut over a later base (for example
  B15 over T14's tree). It carries more than `calibration.json`: per-run 0/1 vectors (the joint structure), real strategy versions and
  real per-run engineer seconds.
  - It is still id-free with permuted columns, so I see no task-mapping risk.
  - Optional hardening: relabel the strategy versions canonically (only equality matters to F3), or move the fixture under
    `evolve/bench/`. The test reads it by URL, so only the path changes; the installed runner reads its own copy.
  - The controller placed this file, so the call is the controller's.
- **The frozen `rules.calibration.trainRuns` is unused.** Nothing reads it (`git grep`). The design says "N comes from the request (16 for
  any binding use)", so F3 accepts any n from 8 to 32. A cheap way to make binding runs self-describing: add
  `binding: a.n === s.rules.rules.calibration.trainRuns` to the summary. This is a plan gap, not a brief violation.
