### Spec Compliance
- ✅ `--result --step <n> [--attempt <k>]` writes `<stepsDir>/<n>/result.md` (dir 700, file 600) and one F6 event `{kind:'result'}` (+ `phase:'report', attempt` only with `--attempt`), text in `textMd` (f6-release.ts runResult).
- ✅ Sections fixed in order Plan, Build, Batch A, Batch B, Selection, Decision, Shortage; built from `step-events` only; sorted by time, so input order does not matter (tested).
- ✅ `release` events carry `kind:'release'`; fixture runs still write no event.
- ✅ Repository id: `paths.githubRepo`, read by `release`, pattern `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`; the hard-coded MexcSell/AXION is gone. Unset or malformed gives `<owner/name>`, a `#` line at the top of commands.txt, and one output line (six bad forms tested).
- ✅ install: `write_github_repo` (install-lib.sh) from `git --git-dir=$GIT_SRC remote get-url origin`, https and ssh, optional `.git`; nothing written and return 0 when there is no remote, a foreign host or a bad id; the earlier file stays; called as step 7b. The brief says `git -C <worktree>`; `--git-dir "$GIT_SRC"` is the equivalent for what install.sh knows (acceptable).
- ✅ Redaction: result text passes `redactSecrets` then the step scrubber; the summary goes through `scrubSummary`; secrets unreadable gives a refusal (exit 1) before anything is written.
- ✅ F3 item 5: mid and other use `rules.select.pickLow/pickHigh`, both inclusive. Tested with two bands that give different counts.
- ✅ F3 item 6: new bytes go to `calibration.json.tmp` and are renamed only after the event is stored. A refused event, a throwing event and a too-few-runs refusal all leave the earlier candidate (tested, including "no tmp left").
- ✅ Ruling C: no `--select` dispatch added; command.ts untouched.
- ✅ Anti-gaming: no id or per-task result in texts, errors, events or test names; 9xx fixtures only; the result carries aggregates. Error texts are fixed.
- ⚠️ Cannot verify end to end: the F2 `end` event and the F3 `select` event shapes come from Tasks 5 and 6, which are not in this branch. Field names match the brief's contract, and a missing field degrades to a fixed sentence.
- ⚠️ "A measurement-only step gets no release" is a policy line in the design, not an F6 code path; nothing is required here.

### Strengths
- `resultText` is pure and deterministic (sorted, fixed empty sentences). It tolerates a missing or odd field with fixed wording instead of throwing.
- The summary for the `result` event is minimal, and every string key is on the allow-list ('kind', 'phase').
- The F3 tmp-then-rename is tidy: only the tmp file is ever removed on failure.
- Tests are good: both-bands test, keep-earlier-candidate across three failure modes, secret-in-reason redaction, argument matrix with exit 2, and a shell test with four URL forms and the negative cases.
- Honest report, including the not-red-first F6 work.

### Issues
Critical: none.
Important: none.
Minor:
1. f3-calibrate.ts (the `stored = await event(...); if (stored) await rename(tmp, file)` block): if `rename` throws after the event is stored, `stored` is already true, so `finally` leaves `calibration.json.tmp` behind and the event exists without a new candidate. The window is tiny. Fix: set `stored` only after the rename, or `rm(tmp)` in `finally` unconditionally (rename moves it away on success).
2. f6-release.ts resultText: `step-events` returns at most 500 events (STEP_EVENTS_MAX). A very long step could lose its earliest plan/build events and show a wrong "started" time. Unlikely at step 16 scale; worth a one-line comment or a count caveat.
3. f6-release.ts Decision sentence for `ships:false` states the reason ("does not meet the power bound on both shapes"). It is consistent with the design (ships comes from powerBound on both shapes), but it asserts a cause the event does not carry. A neutral "does not ship" would be safer if Task 6 ever sets `ships:false` for another reason.
4. install-lib.sh: `ssh://git@github.com/...` and `https://user@github.com/...` origins write nothing (placeholder path). Within the brief's "https or ssh form"; noted only.
5. `evolve/install.sh`, `install-lib.sh` and `f3-calibrate.ts` (a PINNED file) changed. This may need protected-file approval and the rules code pins re-derived; the controller owns that (the report says so).

### Assessment
Task quality: Approved. Every binding item of S16-R7 and S16-R10 items 5 to 7 is implemented and tested, nothing contradicts the anti-gaming rules, and the dispatch respects Ruling C. The minors are cosmetic or hardening and do not block. Contract fields from Tasks 5 and 6 need an integration check in the whole-branch review.
