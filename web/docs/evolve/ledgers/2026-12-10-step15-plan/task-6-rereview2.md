# Task 6 re-review 2, fix round 2 (ea22b63a)

Scope: N1–N6 of task-6-rereview.md, the controller's "residual a" ruling, the `--part` bound, and any new defect in the lines the fix touches. Worktree /home/luca/AXION-s15-t6, branch s15-t6. I made no edits to the worktree.

What I ran:
- `node --test --experimental-strip-types steps/f4-review.test.ts`: 28/28 pass.
- Scratch-repo probes calling `runF4` with a stub reviewer. Scripts and outputs are in /tmp/claude-0/-home-luca-AXION/3e3a2711-79a3-4cc4-a181-c8f7d49d2c67/scratchpad/p7/ (probe.ts, probe2.ts, probe3.ts, probe4.ts, race.ts, race-child.ts, real.ts, *.out). The probes print counts only.
- The round-1 C1 set, re-run unchanged (p6/probe.ts, 31 cases; output p7/p6-rerun.out): all PASS, 0 ids and 0 snippets leaked. The 4 id-less copies sent in round 1 are now withheld, and the "task request text alone" case (residual b) is withheld by the gate here too.
- Leak markers:
  - every real task id, word-bounded, raw and after `normalizeLines`;
  - every line of 40 or more characters from `request`, `revertPatch` and `judgeFiles`;
  - new this round: every line of 40 or more characters of the 7 id-less bench files (1944 lines).
- Guard view: every scenario also runs the Guard's own argv (`diff --name-status -z -M lo hi`), `parseNameStatusZ` and `classify` over the real protected.txt. It compares the file count, the hit count and the status letters with F4's scope event.
- Not re-run: the runner suite (904) and tsc. Both are taken from the implementer's report.

## Items

| # | Result | Evidence |
|---|---|---|
| N1 | ✅ | The scope name-status, the scope diff, the `--raw` list and the sent sections all use `DIFF_FLAGS` (`-M` only). `-C` appears only in `COPY_FLAGS`, and that list only adds withholds. In all 51 Guard-compared probe scenarios, F4's files, protected hits and status letters equal the Guard's. This includes the two round-1 N1 cases. A copy of a modified 30-`spawn(` file is `A M`, risky_spawn 30 (was 0). A test copied into web/scripts from a modified test is `A M` with hits 1/1 (was 2 against the Guard's 1). The unit test checks that the copy's `+` lines reach the reviewer. |
| N2 | ✅ | `chargeCall` returns `'busy'`, which gives the event `refused: 'lock'` and its own error line. The wait is `deps.lockWaitMs` (default 5 s). Probe: a fresh lock and a 300 ms wait give exit 1, `refused lock`, 0 calls, and the lock left in place. A unit test now covers this. |
| N3 | ✅ | `ph = scrub(normalizeLines(x))`, then Cc/Cf → `?`. Synthetic forbidden test path, five forms: zero-width inside the id, fullwidth id, fullwidth outside the id, soft hyphen plus a fullwidth digit, and plain. Each is withheld 1 with 0/2 markers in the prompt, raw or normalized. |
| N4 | ✅ | Takeover goes through an O_EXCL `.take` guard. The run re-stats the lock and removes it only if its ino and mtime are unchanged. Then it creates the lock once, and a run that loses any step removes nothing. Leftover-guard probes are under "Lock" below. A race of 8 separate processes against a stale lock, ledger at 2 of 3, 25 trials: 0 trials passed the cap and 0 trials made no call (25 calls in all). The same with a stale lock plus a stale guard, 25 trials: 0 over and 0 with no call. |
| N5 | ✅ | `benchish()` matches `evolve`, `evolve/bench` and `evolve/bench/...`, raw or normalized. Unit test with negatives (`evolve/benchmark`, `web/evolve/bench`, `evolve2`). Discriminating probe: the base's `evolve/bench/` holds only the 4 files the content gate lets through (calibration.json, reselect.ts, reserve.ts, reserve.test.ts), then the directory is replaced by a file named `evolve/bench`. Result: withheld 5/5, 0 id-less lines. Replaced by a file named `evolve` instead: withheld 5/5, 0 lines. On round-1 code the 4 deletions sit under the pathspec `evolve/bench` and would have been sent. The two other probes (the full bench replaced by a file, 15/15; only the id-less files deleted, 7/7) do not tell the rounds apart: the content gate and the old prefix rule cover them. |
| N6 | ✅ | The `call` and `ok` lines carry `h` = sha256 of the part's text, 16 hex. "Reviewed today" needs the same `h`. Probes: the same content run twice gives 1 call. After the scrubber learns a new id (task added to the root's bench), the part text changes and is reviewed and charged again (2 calls). A legacy round-1 `ok` line without `h` gets re-reviewed and charged (fail closed). `--part 1` twice gives 1 call. |
| Residual a (ruling) | ✅ | `ls-tree -r --full-tree <sha> -- evolve/bench/` at `lo` and `hi`, through the shared `git()` helper (attr.tree included). It collects blob shas, and a section is withheld when its new blob (`--raw --no-abbrev -z -M`) is in that set. Each of the 14 bench files copied unchanged outside evolve/bench is withheld, 14/14 (round 1: 10/14). All 4 previously sent files (calibration.json, reselect.ts, reserve.ts, reserve.test.ts) are now withheld, with 0 id-less lines leaked. All 14 copied in one range: withheld 14, 0 leaks. |
| `--part` bound | ✅ | The sections are built before the scope event, and `only > parts.length` is checked first. `--part 2` of 1 gives exit 2 with 0 events, 0 calls and no ledger. `--part 0`, `--part 10000`, and `--part` without `--model` each give exit 2 with 0 events. |

### C1 probes (real bench in the base commit; markers as above)

| Case | Guard vs F4 | Withheld | Leaks (ids / snippets / id-less lines) | Result |
|---|---|---|---|---|
| baseline clean change | A = A | 0 | 0 / 0 / 0 | pass (sent) |
| each bench file copied unchanged (14 runs) | A = A | 1 each (14/14) | 0 / 0 / 0 | pass (blob rule) |
| all 14 copied in one range | A×14 = | 14 | 0 / 0 / 0 | pass |
| id-less file moved unchanged + copy unchanged (reselect.ts; calibration.json) | AR = AR, hits 1/1 | 2 | 0 / 0 / 0 | pass |
| moved unchanged + copy edited (both files) | AR = | 2 | 0 / 0 / 0 | pass (`-C` withhold list) |
| moved edited + copy unchanged (both files) | AR = | 2 | 0 / 0 / 0 | pass |
| moved edited + copy edited (both files) | AR = | 2 | 0 / 0 / 0 | pass |
| bench file modified in place + copy edited (both files) | AM = | 2 | 0 / 0 / 0 | pass |
| task-data JSON moved + copied unchanged | AR = | 2 | 0 / 0 | pass |
| copy of a modified server file (30 spawn) | AM = | 0 | 0 | pass, risky_spawn 30 |
| test copied into web/scripts from a modified test | AM =, hits 1/1 | 0 | 0 | pass |
| rename server→web (edited) + delete | DR = | 0 | 0 | pass |
| `evolve/bench` replaced by a file | AD×14 =, hits 15/15 | 15 | 0 / 0 / 0 | pass |
| N5: bench of only the 4 gate-passing id-less files, dir replaced by a file `evolve/bench` (or `evolve`) | AD×4 =, hits 5/5 (4/4) | 5 | 0 / 0 / 0 | pass (discriminating) |
| round-1 set re-run: quoted / newline+tab / unicode bench paths, bench JSON renamed out below the threshold (pretty, minified), a real id in clean content, odd paths with and without ids, symlink, task request text | (round-1 harness) | as round 1 | 0 / 0 | pass ×31 |
| only the 7 id-less bench files deleted | D×7 =, hits 7/7 | 7 | 0 / 0 / 0 | pass |
| forbidden path ×5 (zero-width, fullwidth id, fullwidth prefix, soft hyphen + fullwidth digit, plain) | A = | 1 each | 0/2 synthetic markers | pass |
| real range release_1.10.0...release_1.11.0, `--part 1/2/3` (read only on the main repo's git dir) | n/a | 21 | n/a | 126 files, 3 parts, 1 call each, 1.3 s each (unchanged from round 1) |

### Lock (leftover guard file)

| Case | Result |
|---|---|
| stale lock (120 s) + crash-leftover guard (120 s) | exit 0, 1 call; lock and guard both removed. A leftover guard does not block F4. |
| stale lock + guard 30 s old | exit 1 `refused: lock` in about 330 ms, nothing removed. After the same guard ages to 61 s: exit 0, 1 call, both files gone. The block lasts at most 60 s. |
| guard only, no lock | exit 0, 1 call. The guard is left in place, which is harmless: it is read only when the lock is stale, and it expires after 60 s. |
| fresh lock (30 s) | exit 1 `refused: lock`, lock left in place. |
| a stale directory at the lock path (not something a crash leaves) | exit 1 (busy), 0 calls. The `rmSync` throw is caught and the run fails closed. |

## Residuals (outside the rulings; no ❌; for the controller)

- **Near copies of id-less bench files are sent.**
  - The ruling closes verbatim copies only. When one line is appended to the copy, 4 of the 7 id-less files are sent whole (withheld 0; the other 3 are withheld by the content gate). By id-less marker lines (40+ characters) found in the prompt:

    | File | Lines leaked |
    |---|---|
    | reselect.ts | 186 |
    | reserve.test.ts | 120 |
    | reserve.ts | 86 |
    | calibration.json | 1 (the whole file is sent; it has only 1 line of 40+ characters) |

  - **A verbatim copy outside the bench that already exists at `from` (left there by an earlier range) has no matching new blob.** Probed with reselect.ts:

    | Change in the range | What is sent |
    |---|---|
    | deleted | the whole file as `-` lines (186 marker lines) |
    | one line edited | 4 marker lines of context |
    | renamed + edited | 4 marker lines of context |

    This follows the ruling's "new blob" wording, so it is not a ❌. Cheap close: also test the old blob (field 3 of the same `--raw` line) against the bench set.
  - These files hold no task ids or task text. They are bench machinery and calibration rates, and they reach only the separate reviewer model (ruling b's reasoning). Cost of closing it: a similarity test against bench blobs. I don't recommend it.
- **Bench blobs are read at `lo` and `hi`, not at the merge base the three-dot diff uses.** This matches the ruling's wording. It differs from the merge base only when `from` is not an ancestor of `to`. On the default range, `evolve-step<n>` is the base, so it does not arise.

## New findings in touched lines

### Critical / Important

None.

### Minor

- **M-a. Removing a stale guard is itself an unguarded compare-then-unlink.** f4-review.ts, `takeLock`: `if (stale(guard)) rmSync(guard)`. Traced in code, not observed: 0/25 trials with 8 processes. Two runs that both see a stale guard can both end up holding it, and then both pass the `again` check before either removes the lock. That needs two crashes (a stale lock and a stale guard) plus a race inside a window of microseconds. It is the same class as the residual accepted for Task 9's re-review 2. I recommend accepting it.
- **M-b. Behaviour change: `--model --part 1` on an empty range now exits 2.** It prints "the diff has 0 parts" and writes no scope event (probed alone: exit 2, 0 events). Before, it wrote the scope event and exited 0 with "nothing to review". `--model` alone on an empty range still exits 0 with the scope event. Arguably more correct; noted only.
- **M-c. A `--model` run that hits a git failure while building sections now writes no scope event.** The `-C` list, ls-tree, `--raw` and the per-file diffs now run before the scope event. Before, the event came first. This fails closed, and a plain run without `--model` is unchanged.

## Verdict

- N1, N2, N3, N4, N5, N6, residual a and the `--part` bound: all ✅.
- C1 probes: 0 leaks of ids, task snippets or id-less lines in every verbatim case. The F4 scope matches the Guard's `-M` view in all 51 compared scenarios: a copy of a modified file is `A`.
- A leftover guard file blocks F4 for at most 60 s.
- The part key follows the part's content.
- No new Critical or Important findings. Three Minors (M-a to M-c), none blocking.
- Verdict: **Approved.**
