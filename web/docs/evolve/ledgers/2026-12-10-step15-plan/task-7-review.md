# Task 7 review: F5, the go-live preparation (S15-R7)

Range 02b8b22b..70a102bd, worktree /home/luca/AXION-s15-t7 (branch s15-t7). Files: `evolve/runner/steps/f5-golive.ts` (234 lines),
`evolve/runner/steps/f5-golive.test.ts` (197 lines), and one line of `evolve/runner/steps/command.test.ts`. Line numbers below are
for the files at 70a102bd.

Verified here: `node --test --experimental-strip-types steps/f5-golive.test.ts` gives 14/14 pass. I did not re-run the full suite or
tsc.

I cross-read these files:
- `evolve/golive.sh`
- `runner/effects.ts` (readHistory, lock, liveSha)
- `guard/effects-git.ts` (`MAIN_REF = 'refs/heads/evolve/main'`)
- `runner/cli.ts` (the status lock probe)
- `guard/effects.ts` (acquireLock)
- `steps/scrub.ts`
- `steps/command.ts` (golive validation, run dispatch)
- `server/src/cli/evolve-missions.ts:983-984` (`GOLIVE_DIR`)
- `server/src/evolve-loop/steps.ts` (goliveOf)
- the Task 11 report and review (the go-live card)

## Verdict 1: spec compliance: ✅ with four ⚠️

- ✅ **Interfaces.** `GoliveCheck`, `goliveLine`, `nextLetter`, `stale` and `run(fx, args, out, err)` keep the binding 4-parameter
  signature. `stale` also accepts `prev: null`, which widens the type without breaking anything. `worktree = dirname(gitDir)`.
- ✅ **The line.** It equals step 14's go-live 2 line byte for byte (test) and matches the global-constraints format. Without an old
  session there is no kill prefix.
- ✅ **Letters and stale.** `nextLetter(['golive15a','golive14b'], 15) === 'b'`. The pure `stale` flips when live moves to a
  non-ancestor and when staged changes (tests).
- ✅ **Checks.** The tests show a held lock fails `runner`, a missing outcome fails `outcome`, and `sessions` never fails.
  - The summary keys (`check_runner|merged|outcome|sessions`, `stale`, `sha12`) match `STEP_GOLIVE_CHECKS` and the server's
    `goliveOf`.
  - `merged` uses `fx.liveSha()`, which is `refs/heads/evolve/main^{commit}` in the agent repo (effects.ts:1547; `MAIN_REF` in
    guard/effects-git.ts:13). Live comes from `axion-guard status`, read as golive.sh reads it. Ancestry is checked in the
    controller's git dir, as in golive.sh.
- ✅ **Read-only.** F5 creates no ref, stages nothing and never runs the line.
  - Every process is `execFile` with an argv, and no shell is used: `git rev-parse`, `git merge-base --is-ancestor`,
    `GUARD_BIN status`, `tmux ls`.
  - The only write is F5's own `golive.state`.
  - A throw (for example `SCRUB_UNREADABLE` from `io.scrub()` at :214) is caught by command.ts:149 and exits 1 with no event and no
    line, so it fails closed.
- ✅ **Allow-list on the printed line.**
  - `n` is an integer from 1 to 9999.
  - The letter matches `[a-z]`.
  - `old` matches `^golive\d{1,4}[a-z]$`.
  - Both paths match `SAFE_PATH` (:27) with no `..` segment. The regex has no `m` flag, so newline, quote, space, `$`, backtick and
    `;` cannot pass.
  - The sha is 40 lowercase hex.
  - The line is also dropped when the scrubber would change it.
- ⚠️ **The sha is verified as a commit in the agent repo only.** It comes from `rev-parse --verify
  refs/heads/evolve-step\d{1,4}^{commit}`. Nothing checks it exists in the git dir the line names, and the line is emitted even when
  `merged` fails (see M3).
- ⚠️ **The git dir is not validated by F5 beyond its charset.**
  - Upstream at this base: the server stores it only if it matches `GOLIVE_DIR` (`^\/[A-Za-z0-9_.@+-]+(\/[A-Za-z0-9_.@+-]+)*$`),
    is at most 200 characters, and has no `.`/`..` segment (evolve-missions.ts:983-984).
  - The CLI at 02b8b22b checks only absolute, at most 500 characters, no control character, no `..`, and is a directory
    (command.ts:118-119).
  - Nothing in this diff confirms it is a git dir. golive.sh step 1 refuses a sha that is not in the git dir, with nothing changed,
    so the severity is Minor (M3).
- ✅ **Anti-gaming.** Fixtures are synthetic (M-90x, 915/916). The summary holds booleans and a fixed or 12-hex string and goes
  through `scrubSummary`. No task data is read. The commit messages follow the brief's form.
- ⚠️ **What `stale` means.** S15-R7 says: "Each tick it recomputes the checks. The line is marked stale as soon as live or
  evolve/main moves so that live is no longer an ancestor, or the staged ref changes."
  - Nothing in this diff runs F5 per tick. It runs only from the CLI or on a request, so "each tick" is either not met here or
    belongs to another task.
  - The flag lasts one event (I1).
- ⚠️ **Check 1 wording.** The design says "the runner is idle or in a cycle". The brief says "a held runner lock fails `runner`", and
  the implementation follows the brief.
  - Read literally, the design would pass a runner that is in a cycle.
  - golive.sh waits for the lock itself, so either reading is informational only.
  - The controller should confirm the brief's reading.

## Verdict 2: task quality: Needs fixes

Counts: Critical 0, Important 3, Minor 6.

### Important

**I1. `stale` lasts one event, and the go-live card reads it differently.**
Location: f5-golive.ts:212 computes the flag. :229 overwrites the baseline after every run. The test at f5-golive.test.ts:190-196
pins this behaviour.

How the card works:
- The server shows only the newest F5 event (steps.ts:69-76).
- Task 11's card reads `golive.stale` as "this line is stale". It strikes the line through and says "do not run it"
  (task-11-review.md:16).

Because the baseline is the previous run's triple, both cases come out wrong:
1. **Staged ref changes.** The event that first shows the new, correct line is flagged stale, so the owner is told not to run a
   good line. The next run clears the flag with nothing changed.
2. **Live or evolve/main moves to a non-ancestor.** Only the first event is flagged. From the second run on, the same out-of-date
   line (same sha) shows `stale: false` and loses the strike-through, leaving only `merged FAILED`. golive.sh step 2 still refuses
   with exit 3, so this is a display defect, not a root risk.

On concern (a): the design does not mean "stale until acknowledged". No acknowledgement exists anywhere in the design, the contract or
the UI. Its wording fits "the shown line is stale while the condition holds".

**Controller ruling needed** on the staged-change case. For both options, keep the pure `stale()` as the brief specifies and change
only the baseline handling and the event mapping in `runWith`.
- **Option A** (follows the card's meaning):
  - Keep the baseline as the triple at which the line for the current staged sha was first issued.
  - When staged is unchanged: `stale = moved && !(liveIn && mainIn)` against that baseline. Do not overwrite the baseline while the
    flag is true, so it lasts until ancestry is restored or a new sha is staged.
  - When staged changes: show the new line with `stale: false` and reset the baseline.
  - This departs from the design's literal "or the staged ref changes" and from the brief's test bullet, but the line that went
    stale is no longer the one shown.
  - Exit check 4 ("a stale flag is observed at least once") stays reachable through the live-moved case.
- **Option B** (keeps "staged changed => stale" for one event):
  - Make the ancestry case persistent as in A.
  - Ask Task 11 to show a staged-change flag as "the line changed; copy it again", not "do not run it". That needs a distinct
    summary key, for example `stale_reason` or `line_changed`.

Either way, replace the three-run test. Run 3, with live still a non-ancestor, must stay stale.

**I2. `outcome` fails open on an unreadable history.**
Location: f5-golive.ts:196 and :93.
- `fx.readHistory()` returns `[]` on any read error, not only ENOENT (effects.ts:1368-1369).
- `outcomeCheck([])` is `true`, so EACCES, EIO, or a run as a non-root user against the root-owned `/srv/axion-evolve` all report
  `outcome ok`. The `.catch(() => [])` at :196 has the same effect.
- A live `end` line without `mission` also returns `true` (:93).

Fix:
- Add a `history()` read to `GoliveIo` that reads `runnerPaths().history` itself.
  - ENOENT gives `[]`, so the check passes as it does today.
  - Any other error gives `null`, and the check fails.
- In `run`, make the `.catch` give `false`.
- Make `outcomeCheck` return `false` for a live end line without `mission`.
- Add tests for an unreadable history and for a missing mission.

**I3. `runner` fails open on a lock-file read error.**
Location: f5-golive.ts:140-141.
- Any `readFile` error (EACCES, EISDIR, EIO) gives `''`, which reads as "free". cli.ts:320 has the same weakness, but there it only
  feeds a status line, not a go-live check.
- A file that exists but is empty or garbled also reads as free. `acquireLock` refuses exactly that file as "holds no pid", which is
  fail closed (guard/effects.ts:97-99).

Fix:
- ENOENT means free.
- Any other error means not free.
- A first line that does not match `^[1-9]\d*$` means not free.
- Add tests for a directory at the lock path (or EACCES) and for an empty file.

### Minor

- **M1** (f5-golive.ts:27). `SAFE_PATH` is looser than the server's `GOLIVE_DIR`. It allows `% = : ,`, a `.` segment, `//` and a
  trailing slash.
  - None of these can break the quoting, and stored values already pass the server's regex.
  - For defense in depth the line's allow-list should be the same set.
  - Fix: a local copy of `GOLIVE_DIR` in f5-golive.ts, plus a 200-character cap and no `.` segment. command.ts is not to be edited.
- **M2** (f5-golive.ts:189-191 and :218). The sha is read from `golive.incomingRef`, but the line names `evolve-step${n}`.
  - The server caps `incomingRef` at 40 characters with no pattern (evolve-missions.ts:984), and the CLI always sets
    `evolve-step<n>`.
  - If the two ever differ, the line pairs one ref's sha with another ref's name. golive.sh step 1 would refuse it.
  - Fix: when `incomingRef !== \`evolve-step${n}\``, record the event with no line.
- **M3** (f5-golive.ts:216-222). The line is emitted even when `merged` is false. That includes a git dir that is not a git dir, or
  one that does not hold the sha. golive.sh step 1 refuses those with nothing changed.
  - Fix: show the line only when `git --git-dir <gitDir> cat-file -e <sha>^{commit}` succeeds. That mirrors golive.sh step 1 and
    meets the "verified commit, git dir validated" bar.
- **M4** (f5-golive.ts:210). An unreadable value is stored as `''` in the triple.
  - With no staged ref the card shows `stale: true` with `sha12: 'none'` and no line, which is confusing.
  - The next readable run then reports a "move".
  - Fix: when `sha` is null, set `stale: false` and do not write the state.
- **M5** (f5-golive.ts:168-169). Two concurrent F5 runs (CLI and runner) share `golive.state.tmp`. Fix: add a pid or random suffix
  to the temp name.
- **M6** (f5-golive.test.ts). Three cases have no test, though the code already handles each correctly (each gives
  `merged: false`): `liveCommit` null, `fx.liveSha()` rejecting, and `isAncestor` rejecting.

## The implementer's concerns

- **(a)** See I1. The design does not mean "until acknowledged". The one-event baseline should change, and the staged-change case
  needs a ruling (Option A or B).
- **(b)** Accepted.
  - `merged` also requires evolve/main to be an ancestor, and `outcome` also fails on `reverted`/`revert_filed`. Both are stricter
    than golive.sh but informational only: the line is always emitted, and golive.sh runs its own checks, so neither can block a
    legitimate go-live.
  - If evolve/main holds a commit that is not merged into staged, deploying staged would leave it out, so flagging it is right.
  - Ordering `oldSession` by number (golive9a is older than golive14a) is a correct refinement of "by name order".
- **(c)** Accepted. Removing F5 from the "not built" stub loop (command.test.ts:63) is required and is the minimal change. The
  merge-conflict note is accurate.
- **(d)** Accepted.
  - **Actor `runner`.** The contract allows `controller` (`StepEventDto.actor`), so a CLI run labelled `runner` is slightly
    imprecise but harmless. I cannot compare with F2-F4 and F6, which are still stubs at this base.
  - **tmux list empty.**
    - The line then has no kill prefix and uses letter `a`. At worst the pasted line fails with "duplicate session" and nothing runs,
      which is safe.
    - The implementer reports that axion-evolve.service runs as root without PrivateTmp. I did not verify that.
