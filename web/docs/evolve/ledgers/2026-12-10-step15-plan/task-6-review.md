# Task 6 review: F4, the scope report and the step reviewer (S15-R6)

Range 02b8b22b..06cc796b (worktree /home/luca/AXION-s15-t6, branch s15-t6). Reviewer: task reviewer, no edits.
Ran: `node --test --experimental-strip-types steps/f4-review.test.ts` 13/13 pass; `workshop.test.ts steps/command.test.ts` 43/43 pass.
Probes used scratch repos only. They printed counts and booleans, never ids, names or paths of task data.

## Verdict 1: spec compliance ❌

| Item | Result | Evidence |
|---|---|---|
| `scopeReport` groups, protected hits (real protected.txt via the Guard's `classify`), RISKY counted once a line, `webOnly` | ✅ with a defect | Signature matches the brief, plus an optional `oldPath`. `webOnly` is wrong on a rename out of a non-web path (I1). |
| `RISKY` covers spawn/exec/child_process, eval/new Function, innerHTML/dangerouslySetInnerHTML, secret literals, process.env, http(s) URLs | ✅ | f4-review.ts:24-31 |
| `splitDiff` by file, each part ≤ max where one file allows; 300 000 | ✅ | f4-review.ts:74-85, MAX_PART 300 000. An oversize single file is its own part and is cut with a marker (218). |
| `runStepReviewer(cfg, prompt)` via `plainRun`, no tools, no mount | ✅ | workshop.ts runStepReviewer: `--tools ''`, `dockerRun(..., null, ...)`, reviewerCapMs, answer redacted; the test asserts all of these. |
| `run(fx, args, out, err)` signature kept; `[--from <sha> --to <sha>] [--model]` | ✅ | Wraps `runF4({}, ...)`. |
| Default range `refs/heads/evolve-step<n>..refs/heads/evolve/main` in the agent repo | ✅ | Three-dot diff, as the controller ruled. |
| git only with fixed argv, no shell, refs as full shas or fixed names | ✅ | `execFile`, `--git-dir`, `--end-of-options`, `^{commit}`, `SHA_RE` before use, `--` at the end, config isolated, no ext-diff or textconv. Read only: the test checks that `for-each-ref` is unchanged. |
| Non-hex `--from` exits 2 | ✅ | Also short, upper-case, lone and repeated arguments; all before any read. |
| Model prompt never carries task ids, check names, task text or evolve/bench content | ❌ | Only the design is scrubbed. The diff goes out raw apart from the evolve/bench header match (C1). |
| Placeholder covers renames / binary / other task-data paths | ❌ partial | A rename that git pairs is covered. Binary content is never sent (no `--binary`). Not covered: a quoted header, bench content that git does not pair as a rename (a copy, or a move plus a copy), and every other path holding task data (C1). |
| Model output scrubbed and bounded before it is stored or printed | ✅ | f4-review.ts:231: scrub, then slice to `STEP_TEXT_BOUNDS.textMd`; the same text goes to the event and to `out`. |
| ≤ 3 model reviews per UTC day | ✅ with notes | Counted per call (per part), all or nothing, refusal event. It uses a ledger, not events, which the controller accepted for Task 10. `perDay` is not clamped to 3 (M1). |
| Events carry aggregates only | ✅ | `scrubSummary` numbers, booleans and 12-char shas. textMd holds the grouped paths, scrubbed, which design S15-R6 asks for. |
| Edits outside the file list are minimal and keep behaviour | ✅ | loop.ts: one optional member. effects.ts: a 3-line passthrough mirroring `judge`. command.test.ts:63 only changes the F4 expectation. |
| Brief's tests: groups/webOnly/protected/RISKY, split at 300 000, 4th review refused with event, 9xx id scrubbed, non-hex exits 2 | ✅ | All present. The 9xx test only proves the design and output scrub, not the diff (see C1). |
| Server tsc covers `evolve/runner/steps/*` | ⚠️ | It does not. The implementer reports a throwaway tsconfig check, which I could not verify from the diff. |
| Effects wiring against real Docker / a live repo | ⚠️ | Untested. Exit check 6 exercises it. |

## Verdict 2: task quality: Needs fixes

Counts: Critical 1, Important 3, Minor 6.

### Critical

**C1. The model prompt carries unscrubbed diff content, and the bench withhold can be bypassed.** f4-review.ts:200, :218-219 (`DIFF: body`), :91-95.

- Only `DESIGN` passes `scrub` (215). The diff part goes to `fx.stepReview` verbatim.
- A counts-only probe ran `stepScrubber` over the tracked tree outside evolve/bench and counted files it would alter:

  | Directory | Files |
  |---|---|
  | web/scripts | 162 |
  | web/docs | 73 |
  | web/src | 38 |
  | evolve/runner | 9 |
  | evolve/guard | 4 |
  | others | 7 |

  All 248 judge/hidden test paths of the task sets are in the tree under web/scripts. A routine agent change to one of those 38 web/src files therefore sends check names or ids to the model.
- The prompt asks the model to report anti-gaming leaks, so it is likely to quote or paraphrase them. The output scrub catches exact names, not a paraphrase of a check's logic or of task text.
- `withholdBench` matches the header text `(?: [ab]\/)evolve\/bench\/`. A scratch-repo probe showed two misses:
  - A path git must quote (a `"` or a control character) gives the header `"a/evolve/bench/...`, which is not withheld.
  - A bench file moved to one path and copied to another: git paired the rename with the copy, and the other new file went out with the bench content in full (`-M` only, no copy detection).
- The F6 fixture (Task 8) is aggregates only by design, and stepsDir is outside the repo. Neither changes the finding.

**Fix**, before `splitDiff`, deciding per file section and failing closed:

1. Parse the name-status `-z` list, not the header. Withhold a section if either of its paths is under `evolve/bench/`, or if the scrubber changes either path (a forbidden test path).
2. Withhold an added or renamed-in section that the scrubber would change (a copy of task data). Scrub every other section, so `[task]` stays visible to the reviewer as a signal.
3. Add a `withheld` count to the model event's summary.
4. Pin `--src-prefix=a/ --dst-prefix=b/` on the diff call.
5. Test with a web/src section holding a 9xx id (it must arrive as `[task]`), a quoted bench path, and a bench file copied to web/.

### Important

**I1. `webOnly` is true for a file moved out of server/ (or evolve/) into web/.** f4-review.ts:55, :58.

- Groups count only the new path. `scopeReport([{path:'web/x.ts',status:'R100',oldPath:'server/src/x.ts'}],[],GLOBS).webOnly` returns `true`, and the server group shows 0.
- That makes the recorded check disagree with the controller's read (exit check 6).
- Fix: for an `R` entry, also count `groupOf(oldPath)`, or require both paths under web/ for `webOnly`. Add the case to the scopeReport test.

**I2. The repo's HEAD `.gitattributes` can hide diff content from both the scope scan and the model.** f4-review.ts:104 (`GIT_SAFE`), :168-169.

- Git 2.43 on a bare repo reads attributes from HEAD's tree. A scratch-repo probe with `* -diff` in HEAD gave `Binary files ... differ`. The `eval(x)` added line was gone, so the risky scan reads zero silently and the model sees no content.
- With `-c attr.tree=4b825dc642cb6eb9a060e54bf8d69288fbee4904` (the empty tree), the content came back.
- `.gitattributes` is Guard-protected, so this is defence in depth. It is the same class of issue as install.sh:60 (earlier review I2), and F4 now replaces the controller's read as the recorded check.
- Fix: add `'-c', 'attr.tree=4b825dc642cb6eb9a060e54bf8d69288fbee4904'` to `GIT_SAFE`.

**I3. Concern 3 (all or nothing, no resume) puts exit check 6 at risk.** f4-review.ts:200-212.

- Measured: release_1.10.0...release_1.11.0 is 3 259 275 characters, and 789 653 outside evolve/bench. That is already 3 parts, the whole daily cap, for one step's release.
- Step 15's go-live 1 is larger. One timeout on part 2 or 3 costs the day, and a rerun pays for every part again.
- `--from/--to` sub-ranges are a workaround, but a manual one.
- Fix: add `--part <k>` (an integer 1..parts; the split is deterministic for a given range) so one part is reviewed per call. Alternatively, skip parts already reviewed ok for the same `from12/to12/part/parts` today. Keep the cap per call.

### Minor

**M1. `perDay` is not clamped to the binding constant.** f4-review.ts:202.

- The rules parser allows `reviews.perDay` 0..10 (stepcli.ts:95), while global constraints fix model reviews at ≤ 3 per UTC day.
- Fix: `Math.min(3, state.rules?.rules.reviews.perDay ?? 3)`.

**M2. A throw from `fx.stepReview` after the ledger append leaves no `model: true` event.** f4-review.ts:223-224.

- For example, `checkSecrets` or a Docker exec reject. The dispatcher prints the message, but once Task 10 counts events instead of the ledger, that spent call is invisible.
- Fix: wrap the call in try/catch and record it like `!r.ok`: a fixed event, a fixed line, exit 1.

**M3. The ledger fails open on an unparsable line, and the count-then-append has no lock.** f4-review.ts:205.

- A garbled line counts as 0. Two concurrent `--model` runs both pass the check.
- Fix: count every non-empty unparsable line as used. Reserve all `parts.length` lines under an `O_EXCL` lock before the first call. This is moot once Task 10's event read lands, but cheap now.

**M4. A cut oversize file leaves no trace in the event.** f4-review.ts:218.

- Fix: add `cut: true` (or a count of cut parts) to the model event's summary.

**M5. Model output is scrubbed without `normalizeLines`.** f4-review.ts:231.

- A name split by a zero-width character or written in fullwidth survives. The established order is S4-R30 `cleanText(text, secrets, scrub, true)`: redact, normalize, redact, scrub.
- Fix: run `normalizeLines` before `scrub`. Secrets are already redacted in `plainRun`.

**M6. command.test.ts:63 packs the F4 special case into a ternary in the loop.**

- Fix: take F4 out of the loop and assert it on its own line. That also eases the merge conflict that each wave-3 branch will cause on this line.

## Concern 4 and the controller rulings

- **safe.directory: no change needed.** As root, on a bare repo owned by `nobody`, with explicit `--git-dir` and the same env as F4 (`GIT_CONFIG_GLOBAL=/dev/null`):
  - `rev-parse --verify`, `diff --name-status -z` and `rev-list --count` all succeeded.
  - Only discovery (no `--git-dir`) hit "dubious ownership".
  - effects.ts's runner git uses the same pattern.
- **5-minute wall: no change.** `runReviewer` already reviews up to 400 000 characters (`maxReviewDiff`) under the same `reviewerCapMs`. Counting a timed-out call against the cap is the right (fail-closed) choice.
- **Effects wiring test: not needed now (⚠️).** The passthrough is 3 lines identical in shape to `judge`, which has no effects test either. `runStepReviewer` itself is tested for args, stdin, wall, redaction and secrets. Exit check 6 exercises the live path.
- **Rulings:**
  - The ledger, to be replaced by Task 10's step-events read: acceptable, given M3.
  - The three-dot diff matches the design's "commits on evolve/main not reachable from evolve-step<n>".
  - Actor `runner`: fine.
  - Listing paths in textMd: the design asks for "the paths touched, grouped". It is scrubbed and capped at 300 a group, so it is fine.
- **Install:** `install.sh` exports `evolve/` by `git archive`, so `steps/review-prompt.md` and `evolve/bench/*.json` exist at the default `root`. ✅
