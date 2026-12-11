# Step 15 final fix wave: report

Branch evolve-step15 in /home/luca/AXION-s15. Base ae953908. Commits:

| sha | items |
|---|---|
| a2047727 | 1 (C1) |
| ef167e17 | 3 (F6 secrets) |
| af5d286d | 2 (I1), 4 (N1/N2/N3, `since`), 5 (`--now`) (one commit: they share tick.ts, selfimprove.ts, effects.ts, cli.ts) |
| 8793429c | 6 (the builder's floor) |
| 6f2ce9ec | 4 (two more comments: `selfimprove.ts` SelfImproveOutcome `step`, `tick.ts` StepTickPart) |

## Item 1 (C1): golive git dir

**Changed: `evolve/runner/steps/command.ts`.**
- New exported `goliveGitDir(g)`. A path passes when all of these hold:
  - it passes the existing GOLIVE_DIR charset, the 200-character cap and the no `.`/`..` segment rule;
  - its last segment is `.git`;
  - `git --git-dir <g> rev-parse --git-dir` exits 0 (execFile, fixed argv, 30 s timeout);
  - `<dirname(g)>/evolve/golive.sh` is a file.
- `step golive` uses it instead of the HEAD+objects check. A refusal is a usage error (exit 2) before any CLI call. The charset usage text is kept as before.
- The server's stored-value check is unchanged.

**F5: no logic change.** `validGoliveDir` is a charset check only. `commitIn` and `isAncestor` already use `git --git-dir`, which accepts a gitfile. Nothing in F5 demands HEAD+objects.

**Tests:**
- `command.test.ts`, which now builds a real temp repo plus a `git worktree add` worktree (its `.git` is a gitfile):
  - the worktree's `<wt>/.git` passes (exit 0, `stepGolive` called with it); the main checkout's `.git` passes.
  - exit 2 with no CLI call for each of these:
    - a plain dir named `.git`;
    - a fake `.git` dir with HEAD+objects (no refs) and golive.sh beside it;
    - a repo without evolve/golive.sh;
    - `<main>/.git/worktrees/<name>` (git reads it, but its last segment is not `.git`);
    - a bare `repo.git` with golive.sh beside it;
    - a missing `.git`;
    - plus the old charset cases.
- Smoke test on the real paths (read only): `goliveGitDir('/home/luca/AXION-s15/.git')` gives true, and `goliveGitDir('/home/luca/AXION/.git/worktrees/AXION-s15')` gives false. These are the two cases the review failed on.
- `f5-golive.test.ts`: real `commitIn`, `isAncestor` and `staged` against the worktree's gitfile. `runWith` then gives the line byte for byte: `tmux kill-session -t golive914a 2>/dev/null; TMUX= tmux new -s golive915a 'cd <wt> && evolve/golive.sh <wt>/.git <sha> evolve-step915; echo "exit $?"; read'`. That is step 14's form.

## Item 2 (I1): the governing step; step-close

**Server: `server/src/cli/evolve-missions.ts`.**
- `step-state` answers the governing step: `order by (state = 'frozen') desc, number desc`, so the newest frozen step, else the newest draft. Closed and abandoned steps never govern.
- Its rules, pending requests and claims are the governing step's only. Requests of a newer draft stay `pending` (not refused) until that step governs.
- New optional key `pendingDraft: {number, title, goal, designMd, designState}`, present only when there is one: the newest other draft whose design is `pending-scrub`. It exists for the runner's publish only, so a draft made on the site is still published while a frozen step governs.
- The key is absent otherwise, so existing `toEqual` answers are unchanged.
- New command `step-close`:
  - stdin `{number, outcome: closed|abandoned}`, strict zod;
  - row lock, then a fixed pre-check: frozen → closed, draft or frozen → abandoned, anything else `bad_transition`; an unknown step is `no_such_step`;
  - one `note` event, actor `controller`, summary `{state, from}` (aggregates);
  - an audit row `evolve.step.close`;
  - answer `{ok, number, state, from}`;
  - registered in COMMANDS, STEP4_STDIN, the `runCli` dispatch and the header doc.

**Runner:**
- `stepcli.ts`: `StepPendingDraft`, `StepStateAnswer.pendingDraft?`, and `StepCli.stepClose`.
- `effects.ts`:
  - `stepState` reads `pendingDraft`. Absent means none. A bad shape throws without a value, as does a `pendingDraft` that equals the step's number or that has no step.
  - New `stepClose` wrapper: it checks the answer's state and from.
- `steps/command.ts`: `axion-evolve step close --number <n> --outcome closed|abandoned`. It goes through `needSteps`, then prints `step <n> moved from <from> to <state> (one note event recorded)`. A refusal is exit 1 with its word. It is in STEP_USAGE and in the catch-all, and `cli.ts`'s usage has a line for it.
- `steps/tick.ts`: the early part publishes the governing step's pending draft first, else `pendingDraft`. `publish` takes `{number, title, goal, designMd}`.
- `screen.ts` (pinned) needs no change: `governingStep` reads `step-state`.

**Tests:**
- DB, `evolve15-step-cli.test.ts`:
  - "the governing step (review I1) and step-close": two tests, one on the governing choice, `pendingDraft`, publish, pending requests and a newer frozen step, one on step-close's transitions, event, audit and bad input;
  - the "config and stdin" test now lists step-close.
- Runner:
  - `effects.test.ts`: `pendingDraft`, and `stepClose` on stdin with its answer checks;
  - `command.test.ts`: close usage, ok, refusal and old image;
  - `tick.test.ts`: a newer draft is published after the governing step's own; requests and the refresh stay the governing step's.

## Item 3: F6 secrets fail closed

**Changed: `steps/f6-release.ts`.** When `fx.secrets()` throws or returns none, F6 prints one fixed line and exits 1, before the release dir is made. This matches `loop.ts`'s rule "empty = refuse to work", and F2's. The line is: `axion-evolve step run F6: refused: the secrets (secrets/*.env) cannot be read, so the texts cannot be redacted; nothing written`.

**Test: `f6-release.test.ts`.** For a throw and for an empty list, in both the live and the `--fixture` path: exit 1, exactly that line, no output, no event, and an empty steps dir.

## Item 4: wording, the early no-step window, `since`

**Comments.**
- The `tick.ts` header says:
  - the early part runs before selfImproveTick's own gates (self-improvement off included);
  - whatever holds the daemon's tick holds the early part too (ruling T10 N1): a Settings pause, PAUSED, the quota pause, a run halt, a waiting approve, a Guard deploy, any loop stop;
  - steps come from the command line or from the site;
  - it serves the governing step.
- `STEP_NONE_QUIET_MS`'s comment no longer says steps only come from the command line.
- The `selfImproveTick` doc comment and inline comment now say the same as the tick header.
- The test name in `selfimprove.test.ts` is reworded: "(rulings T10 I2, N1): with self-improvement off (or settings handed in that read paused) ... (in the daemon a Settings pause, PAUSED or a loop stop holds the tick before this function, so the early part too)".

**Window.**
- New `STEP_NONE_EARLY_QUIET_MS = 5 min`. A `nostep` early part is known none for 5 minutes. The late part keeps `STEP_NONE_QUIET_MS` (1 h).
- `tick.test.ts`'s no-step test checks:
  - the early part is quiet for 5 minutes;
  - after that it reads again and publishes a site draft;
  - the late part stays quiet for the hour.

**`since`.**
- `effects.ts` `stepEvents` now checks `since` before the call. It must be the CLI's strict form (ISO-8601 UTC with milliseconds, years 1970..9999, round-trips) or the wrapper throws a fixed text without the value and sends nothing.
- The `evolve-missions.ts` comment ("as the runner's wrapper checks") is now true and is unchanged.
- F4 passes `${day}T00:00:00.000Z`, which passes the check; F6 passes no `since`.
- Test (`effects.test.ts`): six bad forms, including Feb 30 and 1969, throw and make no CLI call.

## Item 5: `self-improve --now`

**Changed.**
- `selfImproveTick` takes `o.now`. With it the early part still runs, but its result never answers; the gates and the cycle path go on as before.
- `cli.ts` `selfImproveNow` passes `{ now: true }`, so the exit status is the cycle path's. The late step part, which sits on the cycle path inside populationTick like screening, is unchanged.

**Test.** The old "--now reports a step tick that served as ran" is replaced by "(review Minor 4): ... never answered by the early step part". It checks:
- an F2 request is refused by the early part, then the re-judge runs: exit 0, answer `rejudge decided`;
- an F2 request is refused, then nothing can run on the cycle path: exit 1, "nothing ran", no step answer.

## Item 6: the builder's floor

**Changed.**
- `evolve/bench/build-tasks.ts`: `export const VERSION_FLOOR = 161`, used as `selectCandidates`' default `from`.
- `f2-build.ts` imports it; its local constant is gone. The comment says "the builder's floor, VERSION_FLOOR".
- The F2 usage text printed at run time no longer spells the id: it now says "with --version the missions start at the builder's floor". I changed it because it printed the id on a CLI line.
- `f2-build.test.ts` builds the below-floor ids as `` `M-${VERSION_FLOOR - 1}...` ``, so the three lines no longer spell mission ids from the builder's candidate list.

**Checks.**
- An import of tick, command, cli, selfimprove, screen, f2-build, f6-release and build-tasks from a `git archive HEAD evolve` copy (with the two changed files), with no `shared/`: all load.
- `evolve15-runner-imports` and `evolve15-runner-copies` (non-DB vitest): 9/9 pass.
- `evolve/bench/build-tasks.test.ts`: 43/43 pass.

## Verification
- `cd evolve/runner && node --test --experimental-strip-types *.test.ts steps/*.test.ts`: 1037 tests, 1036 pass, 0 fail, 1 skip (the root skip).
- `cd server && npx tsc --noEmit -p .`: exit 0. The web was not touched.
- The step scrubber (the real tree's union) over every line these commits add (464 lines) and over their commit messages: 0 lines changed. A grep for `M-1dd` or non-9xx `tNNN` in the same text: 0.

## DB test files the controller must run (`--maxWorkers=4`)
- `server/test/evolve15-step-cli.test.ts`: edited, with the new step-state and step-close tests.
- `server/test/evolve2-runner-bodies.test.ts`: edited, `stepClose` added to its list of unused step methods (a type change only, which tsc needs).
- `server/test/evolve15-step-events.test.ts`: reads `step-state`; not edited.
- `server/test/evolve15-steps.test.ts`: the step tables and routes; not edited, but run it as a regression check.

## Concerns
- **Outside the six items, two small edits:**
  - the F2 usage text (item 6's spirit: it printed the id at run time);
  - `evolve2-runner-bodies.test.ts` (needed for tsc).
- **A closed step still accepts site requests.** The route's `fileRequest` refuses only `abandoned`. A request filed on a closed step stays `pending` forever, because a closed step never governs. Per the binding list, no route change was made. It is cosmetic, since nothing runs; a later fix would refuse `closed` in `fileRequest`.
- **A closed step's leftover requests are not cleaned up.** After `step close`, its pending requests hang. Its claimed requests are never refused as stale either, because `step-state` answers only the governing step's. This is the same class as the route note above. A later fix: `step-close` refuses the step's open requests with a fixed reason.
- **One edge where the early part can run during a run halt.** The new comment says a run halt holds the early part, and that holds on a steps image with one exception (a residual, not changed). When the Evolution settings were never saved (`settings` null, so `outcomeState` is unsupported) and the day cap is reached, `loop.ts` takes `capIdle` before `next` reads the run halt. The early part could then run while a run halt is active. With null settings there is no Settings pause to bypass, and the early part spends no bench time.
- **A step frozen by hand takes over.** A controller `step freeze` of a newer draft while an older step is frozen makes the newer one govern (the newest frozen). That is an explicit controller act, so it is not guarded.
- **The stamp trigger still does not check the step's state** (ledger T1). The runner stamps only the governing frozen step, so a closed step is never stamped by it. The migration is unchanged.
- **The DB tests were not run here** (no DB env). They were written against the CLI's exact answers. Two points to watch: `audit_events.detail` read via `->>`, and the `note` event's summary `{state, from}`.

## Addendum: re-review N1 (commit 503ee42a)

**The problem.** Every worktree of the repository shares one object store. So the main checkout's `.git`, or another step's worktree, passed the git dir check and F5's commit and ancestry checks, and F5 built a line that ran golive.sh from the wrong tree.

**`command.ts`.**
- `goliveGitDir(g, n)` now also requires that `git --git-dir <g> symbolic-ref --short HEAD` prints exactly `evolve-step<n>`. Otherwise `step golive` exits 2 with no CLI call.
- The command is fixed argv through `f5.goliveBranch`, the same `execFile` pattern and timeout as F5's other git reads. None of the existing git calls use `-c` or env overrides, so none were added.
- A detached HEAD reads as no branch and is refused.

**`f5-golive.ts`.**
- New exported `goliveBranch` and a new `GoliveIo.branch`, which the real io implements with the same command.
- Before the line, F5 checks that the stored git dir's branch equals the recorded incoming ref. A mismatch, a null branch or a failed read gives:
  - stale true;
  - no line;
  - one fixed error line ("the recorded git dir does not have evolve-step<n> checked out ...").
- The event is still recorded, as for the other checks on whether the line is valid. The header comment's definition of stale says so.

**Tests.**
- `command.test.ts`: `gitWorld` now adds a second worktree on `evolve-step916`.
  - Exit 2 with no CLI call for `--number 915` with the main checkout's `.git` (another branch), and for the 916 worktree's `.git`. The old assertion that the main checkout passes is replaced.
  - The 916 worktree passes for `--number 916`.
  - A detached HEAD in the 915 worktree is refused.
- `f5-golive.test.ts`:
  - a fake-io test: branch `main`, `evolve-step14`, null, or a throw each give stale with no line, the error line, and an event still recorded;
  - the real-git test: after the 915 line, the main checkout and a 916 worktree as the stored git dir each give no line, although `commitIn` is true for both.
- `separation.test.ts` and the fake io in the scrubber test gain `branch`.

**Smoke test on the real paths (read only)** with `goliveGitDir(g, 15)`:

| git dir | result |
|---|---|
| `/home/luca/AXION-s15/.git` | true |
| `/home/luca/AXION/.git` | false |
| `/home/luca/AXION-s14/.git` | false |

**Verification.**
- Runner suite: 1038 tests, 1037 pass, 0 fail, 1 skip (the root skip).
- `server` tsc: exit 0.
- No ids in the added lines or the commit message.
- No DB file changed, so there is no new DB test to run.
