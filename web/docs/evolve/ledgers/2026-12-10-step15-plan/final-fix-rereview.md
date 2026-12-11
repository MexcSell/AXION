# Step 15 final fix wave: scoped re-review (ae953908..6f2ce9ec)

Reviewer: scoped re-reviewer (read-only). Scope: items 1–6 of `final-fix-wave.md`, and the lines the fix touches. Untouched code is listed only if Critical (none found).

## What I ran (read-only, scratch only, nothing live touched, golive.sh never run)

- I ran the `stepCommand golive` code against the real paths with a fake effects object (`config` + `stepGolive` recorded).
- I ran F5 `runWith` against the real worktree gitfile. The git reads were real (`commitIn`, `isAncestor`). These were faked:
  - `staged` returned HEAD 6f2ce9ec;
  - live and main returned ae953908;
  - sessions returned `golive14b`;
  - history, state and scrub were faked too.
- `git --git-dir /home/luca/AXION-s15/.git cat-file -e HEAD^{commit}` exits 0.
- `node --test` on `steps/command`, `f5-golive`, `f6-release`, `tick`, `f2-build`, `effects` and `selfimprove`: 327 tests, 326 pass, 0 fail, 1 skip.
- A fresh import of `cli.ts`, `selfimprove.ts`, `loop.ts`, `steps/f2-build.ts`, `steps/tick.ts`, `steps/command.ts` and `bench/build-tasks.ts` loads each one. The new f2-build → build-tasks import adds no load-order failure.
- The step scrubber, counts only. Union: the 7 committed `tasks*/reserve*.json` sets of `/home/luca/AXION-s15/evolve/bench`, with an empty steps dir.
  - Positive control, the base lines at ae953908 (f2-build.ts:11, :209; f2-build.test.ts:140, :219, :220): 4 of 5 lines changed. Line 209 already used the constant.
  - The lines the diff removes: 4 of 81 changed.
  - The lines the diff adds: 0 of 453 changed.
  - The commit messages: 0 of 10 changed.
  - Grep for `M-<digits>` in the added lines: 4 tokens are synthetic 9xx. One is `M-1`, a short synthetic id that is not in the union and is not the floor.

## Item 1 (C1, golive git dir): ✅ the binding rule as written; ❌ the "no wrong tree" sub-check (new Important N1)

Fixed as specified:
- `goliveGitDir` in `command.ts` requires:
  - the GOLIVE_DIR charset, the 200-character cap and no `.`/`..` segment;
  - basename `.git`;
  - `git --git-dir <g> rev-parse --git-dir` (execFile with fixed argv and a 30 s timeout);
  - `<dirname(g)>/evolve/golive.sh` is a file.
- The server's stored-value check (`StepGoliveIn`: regex, max 200, no dot segments) is unchanged.

Real-path results:

| --git-dir | goliveGitDir | `step golive` |
|---|---|---|
| `/home/luca/AXION-s15/.git` (gitfile) | true | exit 0; `stepGolive({number:15, gitDir:'/home/luca/AXION-s15/.git', incomingRef:'evolve-step15'})` |
| `/home/luca/AXION/.git/worktrees/AXION-s15` | false | exit 2, no CLI call |
| `/home/luca/AXION-s15`, `/home/luca/AXION-s15/evolve/.git`, `.../worktrees/AXION-s15/.git` | false | exit 2, no CLI call |
| `/home/luca/AXION-s15/.git/`, `/home/luca/AXION-s15/./.git` | false (charset or segment) | exit 2, no CLI call |
| `/home/luca/AXION/.git` (main checkout, branch improve-30h) | **true** | **exit 0** |
| `/home/luca/AXION-s14/.git`, `/home/luca/AXION-s10/.git` (sibling worktrees) | **true** | (exit 0) |

F5's line for the s15 gitfile is byte-exact step 14's form:

```
tmux kill-session -t golive14b 2>/dev/null; TMUX= tmux new -s golive15a 'cd /home/luca/AXION-s15 && evolve/golive.sh /home/luca/AXION-s15/.git 6f2ce9ec5c1070e357e200b34be99fd6168ea7b1 evolve-step15; echo "exit $?"; read'
```

Its summary has every check true and `stale` false. The new `f5-golive.test.ts` C1 test pins the same form against a real `git worktree add`.

**N1 (Important, new; a gap in the binding rule, not a deviation by the implementer): the main checkout's `.git`, or any sibling worktree's, still passes and still yields a wrong-tree line.**
- With `/home/luca/AXION/.git` stored, F5 prints `... 'cd /home/luca/AXION && evolve/golive.sh /home/luca/AXION/.git 6f2ce9ec... evolve-step15; ...'`, with every check true and not stale. The cause is that all worktrees share one object store, so `commitIn` and `isAncestor` pass for any of them.
- The fix's own test asserts that the main checkout's `.git` passes (`command.test.ts`, "the main checkout's .git passes").
- F5 never re-applies `goliveGitDir` to the stored value. It checks the charset only.
- golive.sh then runs from the main checkout (branch improve-30h), with that tree's `install.sh`. golive.sh's own header says "Run as root from the worktree".
- Mitigations, so this is not Critical:
  - the only writer is the root CLI (`step golive`, or `step-golive` directly); no route sets `golive`;
  - the plan names `/home/luca/AXION-s15/.git`;
  - the installed content is `git archive` of the sha either way;
  - today the main checkout's `golive.sh` and `install.sh` are byte-identical to s15's.
- So a site admin cannot smuggle the main `.git` in, but a controller typo can, and nothing catches it.
- Why it needs a ruling before go-live 1: the validator ships in the installed runner, so a later fix costs a second root go-live.
- What discriminates the paths (checked read-only): `git --git-dir <g> symbolic-ref --short HEAD`.
  - It gives `evolve-step15` for s15, `improve-30h` for the main checkout, and `evolve-step14` / `evolve-step10` for the siblings.
  - Suggested fix (small, `command.ts` is not pinned): in `goliveGitDir`, also require that the branch checked out at `<g>` equals `evolve-step<n>`, the incoming ref the command records. Use fixed argv.
  - Optionally, F5 could skip the line when that branch is not `incomingRef`.
  - Alternative: the controller accepts it as an operational rule ("`step golive` only with `/home/luca/AXION-s<n>/.git`").

## Item 2 (I1, governing step; step-close): ✅

- **step-state SQL:** `state in ('draft','frozen') order by (state = 'frozen') desc, number desc limit 1` gives the newest frozen step, else the newest draft. Closed and abandoned steps never govern.
  - Rules, pending requests and claims are read for `s.number` only.
  - `pendingDraft` is the newest other draft with `design_state = 'pending-scrub'`, and it is absent otherwise. The wrapper (`effects.ts`) rejects a pendingDraft with the governing number or with no step. The DB columns make title and goal non-null.
- **step-close:**
  - strict zod `{number, outcome: closed|abandoned}`;
  - a row lock (`for update`);
  - a pre-check that equals the 0075 state trigger: frozen → closed, draft or frozen → abandoned, anything else `bad_transition`; an unknown step is `no_such_step`.
  - one `note` event, actor `controller`, summary `{state, from}` (two short strings; passes `parseStepSummary` and the insert trigger), `textMd: null`;
  - an audit row;
  - registered in COMMANDS, STEP4_STDIN and the dispatch.
  - The wrapper re-checks `state` and `from`. `axion-evolve step close` gives usage exit 2, refusal exit 1 and old image exit 1, all tested.
- **No other reader disagrees about the governing step:**
  - Screening and stamps: `screen.ts` `governingStep` reads `stepState()` (frozen and rules required). It stamps `g.number` / `g.sha256`, and the trigger matches the step's top rules hash. No change was needed.
  - F5's refresh and request serving: `tick.ts` uses `st.step` and `st.requests` / `st.claimed`.
  - F2, F3, F4, F6 and `step status`: all read `stepState().step`.
  - Site freeze: it is an F1 request, served only when that step governs, so the site cannot freeze a newer draft over a frozen step.
  - The web list: newest first, with no notion of a "current" step, so nothing conflicts.
- **Publish stall check:** `publish()` refuses only on `not_pending` or `no_such_step` (a race); `cut` keeps surrogate pairs whole; an empty scrubbed design is `skipped`, and the early part then goes on to the requests. I found no draft a site can store that makes the newer draft's publish refuse on every tick and so block the governing step's early work.
- The DB tests were written against the CLI's answers. I did not run them (no DB); the controller reports 10 files and 138 passed.
- Notes (Minor, no ❌):
  - **F6 after close:** `f6-release.ts:129` takes the number and title from `stepState()`. Run F6 before `step close`. After the close it refuses ("no step is a draft or frozen") or reports for the next governing step.
  - **The freeze help text:** `evolve.steps.freeze` says the rules version is written "within a minute". For a non-governing draft, the F1 request now waits until that step governs. The web is untouched, so this is wording only.
  - The fix report's own residuals stand:
    - a closed step's pending or claimed requests hang;
    - `fileRequest` still accepts requests on a closed step;
    - a controller `step freeze` of a newer draft makes it govern (an explicit act).

## Item 3 (F6 secrets fail closed): ✅

- `secrets.length === 0`, which covers both a throw and an empty answer, prints one fixed line and exits 1 before `mkdir`.
- `clean` now always redacts.
- The test covers both failure kinds × the live and `--fixture` paths. In each case: no output, no event, and an empty steps dir.

## Item 4 (wording, early window, `since`): ✅

- **Comments:** the tick.ts header, the `StepTickPart` doc, the `STEP_NONE_QUIET_MS` doc, the `selfImproveTick` doc and inline comment, the `SelfImproveOutcome 'step'` doc and the test name now say that a pause or loop stop holds the early part. They no longer say steps only come from the command line.
  - Checked against `loop.ts`. Both call sites (1737 `capIdle`, 1820 idle) sit after PAUSED, the quota pause, approve-waiting, the Guard pending / deploying checks and the settings read.
  - The 1820 site also sits after the Settings pause and `next`'s run halt.
  - The one exception is the one the fix report names: `capIdle` with unsupported outcome settings (settings null) is reached before the Settings-pause and run-halt checks. With null settings there is no Settings pause; only the run-halt claim is overstated in that corner. Minor; accepted as a residual.
- **Window:** a no-step early part is quiet for `STEP_NONE_EARLY_QUIET_MS` (5 min); the late part keeps 1 h. This is tested, including a site draft published after 5 minutes.
- **`since`:** the `stepEvents` wrapper now uses the server's `isoTime` regex and refinement exactly. It throws a fixed text and makes no call otherwise.
  - The only caller with `since` is F4, with `${day}T00:00:00.000Z`, which passes. F6 passes none, so F4's cap cannot fail closed through this check.
  - The `evolve-missions.ts:1012` comment is now true.

## Item 5 (`self-improve --now`): ✅

- `selfImproveTick(..., { now: true })` runs the early part and ignores its result. The gates and the cycle path follow, and `selfImproveNow` maps that answer to the exit as before.
- The test covers both cases: the early part refuses F2, then the re-judge runs, exit 0, answer `rejudge decided`; and the early part refuses F2, then nothing runs, exit 1, "nothing ran", no step answer.
- Note: the late step part (`selfimprove.ts:859`, on the cycle path like screening) can still answer `--now` with `{outcome:'step'}`, exit 0, when it serves an F3 or F4 request. That is "the cycle path as before" under the binding wording. I mention it so the controller is not surprised.

## Item 6 (version-floor mission id): ✅

- `export const VERSION_FLOOR` in `bench/build-tasks.ts` is used as `selectCandidates`' default.
- `f2-build.ts` imports it, and its comment says "the builder's floor, VERSION_FLOOR".
- The usage text no longer prints the id.
- The tests build the values from `` `M-${VERSION_FLOOR - 1}...` ``.
- Scrubber: 0 of 453 added lines changed, against 4 of 5 for the base lines (see above).

## New Critical / Important in touched lines

- Critical: none.
- Important: **N1** (item 1): any worktree's `.git` of the same repository passes `goliveGitDir`, the main checkout's included. F5 then prints a line that runs golive.sh from that tree.

## Out of scope (Critical only)

None.

## Verdict

Items 2–6 are fixed correctly with no new defect. Item 1 meets the binding rule: the C1 failure is gone and the controller's s15 gitfile gives step 14's exact line. But the "main checkout cannot be smuggled in" check fails (N1).

**Ready for go-live 1 only after one of these:**
- (a) the one-line branch check in `goliveGitDir` (the branch at `<g>` equals `evolve-step<n>`), plus a test;
- (b) an explicit controller ruling that accepts N1 as an operational rule. This must happen before go-live 1, because the validator ships in the installed runner.
