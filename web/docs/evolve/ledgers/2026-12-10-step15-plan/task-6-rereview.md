# Task 6 re-review, fix round 1 (1118f4a8)

Scope: C1, I1, I2, I3, M1–M5 of task-6-review.md (M6 is the controller's), and new defects in the lines the fix touches. Worktree /home/luca/AXION-s15-t6, branch s15-t6. Reviewer: no edits to the worktree.

What I ran:
- `node --test --experimental-strip-types steps/f4-review.test.ts`: 21/21 pass.
- Scratch-repo probes calling `runF4` with a stub reviewer. Root was the worktree, so the scrubber used the real bench. Scripts are in /tmp/claude-0/-home-luca-AXION/3e3a2711-79a3-4cc4-a181-c8f7d49d2c67/scratchpad/p6/.
- Not re-run: the runner suite (897) and tsc. Both are taken from the implementer's report.
- The probes print counts and pass/fail only. Leaks were measured against every real task id (word-bounded) and every content line of 40 or more characters from `request`, `revertPatch` and `judgeFiles`.

## Findings

| # | Result | Evidence |
|---|---|---|
| C1 | ✅ (ids and names) | Per-file sections come from `-z` name-status. A section is withheld when a path is under evolve/bench or the scrubber changes a path or the content (raw or after `normalizeLines`). Prefixes are pinned. The model event carries `withheld`. Probe table below: 0 ids and 0 snippets leaked in every probe except one, the placeholder header (N3, on the C1 path: the controller may re-rate it). Residuals are listed below the table. |
| I1 | ✅ | `webOnly` requires the old path in web/ too (f4-review.ts:62). Tested for R and C. Probe: a copy of a modified server file into web/ gives `webOnly false`. |
| I2 | ✅ | `-c attr.tree=<empty tree>` is in `GIT_SAFE` (101-103), and `git()` (106) is the only git entry point, so every call has it. Tested with `* -diff` in HEAD: risky counts and prompt content are present. |
| I3 | ✅ | `--part <k>` takes 1..9999 and requires `--model`; k above the part count exits 2. A part reviewed ok today for the same from12/to12/part/parts is skipped, printed and not charged. Without `--part`, with fewer reviews left than parts (at least one left), the run exits 2 with a usage line and no event. With none left, it writes the refusal event and exits 1. The cap counts parts. This matches the ruling. Notes: the over-cap usage exit 2 writes no refusal event (tested; matches "2 usage"). `--part` too high exits 2 after the scope event is already written. |
| M1 | ✅ | `Math.min(3, perDay ?? 3)`; tested with perDay 10. |
| M2 | ✅ | Order: the `call` line under the lock, then the call. A throw leaves a fixed event `{model:true, ok:false, threw:true}` and a fixed line (no message quoted), exit 1. On success the event comes first, then the `ok` line. If that event is refused there is no `ok` line, so the part is retried (fail closed). |
| M3 | ✅ | An unparsable line, or one with no string `day`, counts as used. The check and the charge run under an `O_EXCL` lock. The lock is released in `finally` on every held path (return false, append, a throw from read or append). A run that does not hold the lock never removes it, except a lock over 60 s old. Probes: a stale lock is cleared and released (test). A fresh lock gives exit 1, 0 calls, the lock left in place, after ~5.0 s. |
| M4 | ✅ | `cut` is in the model event (tested). |
| M5 | ✅ | `scrub(normalizeLines(...))` on the review text. Tested with a zero-width-split id and a fullwidth id. |

### C1 probes (scratch repos; base = the real evolve/bench files + one web file)

| Case | Statuses | Withheld | Leaked ids / snippets | Result |
|---|---|---|---|---|
| baseline clean change | A | 0 | 0 / 0 | pass (the clean file is sent) |
| quoted path under evolve/bench: `"` | A | 1 | 0 / 0 | pass |
| quoted path under evolve/bench: newline + tab | A | 1 | 0 / 0 | pass |
| path under evolve/bench: unicode + zero-width | A | 1 | 0 / 0 | pass |
| bench file moved and copied (unchanged) | C R | 2 | 0 / 0 | pass |
| bench file moved (edited) and copied | C R | 2 | 0 / 0 | pass |
| each bench file copied unchanged elsewhere (14 runs) | A | 10 of 14 | 0 / 0 | all 7 task-data JSONs withheld; 4 not withheld (see residual a) |
| all 14 bench files copied unchanged in one range | A×14 | 10 | 0 / 0 | same 10 |
| bench JSON renamed out, pretty-printed (below the similarity threshold) | D A | 2 | 0 / 0 | pass |
| bench JSON renamed out, minified (below the similarity threshold) | D A | 2 | 0 / 0 | pass |
| clean web path, content holds a real task id | A | 1 | 0 / 0 | pass |
| clean web path, content holds a 9xx fixture id + check name (synthetic root) | A | 1 | 0 / 0 (+0/3 synthetic markers) | pass |
| forbidden test path, clean content (synthetic root) | A | 1 | 0/2 synthetic markers | pass |
| content with a zero-width-split 9xx id; content with a fullwidth 9xx id | A | 1 each | 0 | pass |
| paths with newline / tab / unicode, clean content | A×3 | 0 | 0 / 0 | pass (sent) |
| paths with newline / tab / unicode, each holding a task id | A×3 | 3 | 0 / 0 | pass |
| evolve/bench replaced by a file named `evolve/bench` | A D×14 | 15 | 0 / 0 | pass, by the content gate only (Minor N5) |
| symlink in web/ to a bench file | A | 0 | 0 / 0 | pass (the section holds the link target text only) |
| forbidden test path with a zero-width char | A | 1 | 1 synthetic marker | ❌: the placeholder header (Minor N3) |
| real range release_1.10.0...release_1.11.0, `--part 1` (read only on the main repo's git dir) | 126 files | 21 | n/a | 3 parts, 1 call, 1.4 s in all |

The `-C` question: an unmodified copy is a plain `A`. The scrubber gate, not `-C`, withholds it, and it does so for all 7 task-data JSONs. I infer from the `A` rows that `-C` is not needed for C1, since a move plus a copy without `-C` gives R + A and the A is gated the same way. I did not run a build without `-C`.

Residuals of the ruled design (no ❌ on C1; for the controller to rule):
- **a. Non-task bench files are sent when copied unchanged.** calibration.json, reselect.ts, reserve.ts and reserve.test.ts copied outside evolve/bench are sent in full (4 of 14). They hold no ids, but the spec row says "or evolve/bench content".
- **b. Task text without a name passes the gate.** These are values the scrubber leaves unchanged, raw and normalized, out of all values in the real bench:

  | Field | Unchanged / total |
  |---|---|
  | request | 10 / 172 |
  | revertPatch | 87 / 172 |
  | judgeFiles | 2 / 223 |

  A partial copy of one of those into a non-bench file reaches the model. This is the limit of an id/name scrubber as the gate.

## New findings in touched lines

### Important

**N1. `-C` in the shared `DIFF_FLAGS` makes the scope report and the model blind to content copied from a file modified in the range.** f4-review.ts:37, :173-174, :48.

- Before the fix, the scope calls used `-M` only (fix diff lines 419-420). Now the name-status and the full diff that feed `addedLines`, `RISKY`, the groups and `protectedHits` also run `-C`.
- Probe: a server file holding 30 `spawn(` lines is copied to web/src/c.ts.

  | Case | Statuses | risky_spawn | protectedHits |
  |---|---|---|---|
  | source untouched in the range | A | 30 | 0 |
  | source modified by one line | C M | 0 | 0 |

  The model's section for the copy has 0 `+` lines. The 8 `spawn(` lines in the whole prompt are context lines of the source's own section. Any RISKY line (spawn, eval, innerHTML, process.env, secret literal, URL) can be laundered into a new place this way, unseen by both the recorded check and the reviewer.
- `C` maps to `'M'` in `toInput` (line 48), so `modify:` rules fire on a new file. Probe:

  | Case | Statuses | protectedHits |
  |---|---|---|
  | a test copied into web/scripts from a modified test | M C | 2 |
  | the same copy, source untouched | A | 0 |

  The Guard diffs with `-M` (effects-git.ts:86) and sees an `A`, so F4's count no longer matches the Guard's.
- **Fix:** keep the scope name-status and diff (173-174) on `-M`, as the Guard does. For the model decision, either drop `-C` or run a separate `-C` name-status only to add withholds. Dropping `-C` has a cost (inferred from the `A` rows, not run): an id-less bench file that is moved or modified and also copied is withheld today only through the `C` pairing's old path. Without `-C` it becomes a plain `A` and is sent, which widens residual a. The task-data JSONs stay gated by content. The separate withhold-only list avoids this. Then fetch each sent section's text without `-C`, so a copy shows its full content. Add a test where a copy of a modified file keeps its risky count and its `A` status.

### Minor

- **N2. A busy lock is recorded as `refused: 'perDay'`.** f4-review.ts:250. The event and the line ("full (or the ledger is busy)") do not tell the two apart. The M1/M3 test title says "a fresh one refuses", but its body only covers the stale lock; the probe above covers the fresh one. Fix: `refused: 'busy'` when the lock was not taken, and a fresh-lock test.
- **N3. The withheld placeholder header does not normalize before the scrub.** f4-review.ts:207, `ph = scrub(x)` then Cc/Cf → `?`.
  - A forbidden test path written with a zero-width character goes out as `judge-t9?51` in the header (synthetic probe). The withhold decision itself normalizes, so the content stays withheld.
  - From the code, not probed: a fullwidth variant would reach the header fully readable, since `ph` only replaces Cc/Cf.
  - Fix: `scrub(normalizeLines(x))` before the replace.
  - Minor: the path is authored within the range. The same disguised path already appears raw in the scope report's `textMd` (untouched code, so not a finding here).
- **N4. The stale-lock takeover can race.** f4-review.ts:299. Two runs can both stat the old lock. The second `rmSync` then removes the first run's fresh lock, both hold it, and the cap can be passed by one. Fix: the rename-based takeover from Task 9 fix round 2. It needs a stale lock plus two concurrent runs.
- **N5. A path equal to `evolve/bench` (or an ancestor) escapes the path rule.** f4-review.ts:213. The literal pathspec at :214 matches directory prefixes, so that section holds every deleted bench file. Only the content gate withheld it (15/15). Inferred, not observed: a range deleting only the four id-less bench files would send them. Fix: treat `q === 'evolve/bench'` or `'evolve/bench/'.startsWith(q + '/')` as bench.
- **N6. "Reviewed today" is keyed by the part's index and the part count, not its content.** f4-review.ts:226-227, :289. The split depends on the scrubber, which reads `<stepsDir>/*/*.json` and can change within the day (F2's build). After that, an `ok` for "part 2 of 3" can stand for different text. Fix: add a short hash of the part body to the key and the `ok` line.

## Out of scope (Critical only)

None.

## Verdict

- All nine listed findings are fixed as ruled: C1, I1, I2, I3 and M1–M5 ✅.
- C1 holds for ids, check names and test paths in every probe except the placeholder header (N3). Residuals a and b are design limits for a ruling, not fix defects.
- One new Important, N1: `-C` in the scope diff undercounts RISKY and overcounts protected hits for copies. Five new Minors: N2–N6.
- Verdict: **Needs fixes (N1)**. N2–N6 are cheap and can go in the same round.
