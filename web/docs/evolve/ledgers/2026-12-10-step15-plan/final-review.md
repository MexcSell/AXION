# Step 15: final whole-branch review (84dbe939..ae953908)

Reviewer: the final whole-branch reviewer (read-only). Method: superpowers 7.0.2 `requesting-code-review/code-reviewer.md`.
Authority: `web/docs/evolve/2026-12-10-step15-design.md` (S15-R1..R11), then the plan, then `global-constraints.md` and the rulings in `progress.md`.

**How this was reviewed.** The diff is about 1 MB, so I reviewed it in passes, one per cross-cutting area (focus 1 to 8 of the brief). Each pass read the
code across task boundaries: route → table → `step-state` → tick → Fn. I did not redo the per-task reviews. The merge commits of evolve/main were skipped.

Read in full: migration 0075 up/down; `server/src/evolve-loop/steps.ts`; the step part of `server/src/cli/evolve-missions.ts`; `shared/contracts/src/evolve-steps.ts`; `evolve/runner/steps/tick.ts`, `f5-golive.ts`, `scrub.ts`, `command.ts` (from line 40), `f4-review.ts` (lines 95 to 340); the diffs of `screen.ts`, `bench.ts`, `selfimprove.ts`, `loop.ts`, `cli.ts`, `workshop.ts` and `store.ts`; the step wrappers in `effects.ts` (lines 880 to 1010 and `benchTaskCounts`); `StepTimeline.tsx`; `StepMarkdown.tsx`.

Read in part: `f2-build.ts` (lines 160 to 300), `f3-calibrate.ts` (`run`), `f6-release.ts` (paths, title, secrets), `golive.sh` (header and step 1), `install.sh` (archive step).

Run (read-only, scratch only):
- `steps/tick.test.ts` and `steps/separation.test.ts`: 20/20 pass.
- An import of `tick.ts`, `command.ts`, `cli.ts`, `selfimprove.ts`, `screen.ts`, `f2-build.ts` and `f6-release.ts` from a `git archive HEAD evolve` copy (no `shared/`): all load. `codePins` there gives the five PINNED paths.
- `stepScrubber` over the committed sets on the step 15 golive line (both worktree forms): unchanged.
- `stepCommand golive` with a fake fx against the real worktree paths (finding C1).

## Strengths

- **The boundary holds end to end (focus 1).** Every value a site admin stores is either an allow-listed function name, typed numbers or 40/64-hex, or text that only reaches the scrubber, the DB and the F4 model's stdin.
  - `parseStepRules`: the file names are literal (`reserve.json`, `tasks.json`), versions are integers, base and hashes are hex.
  - `parseStepRequest`: F3 base and F4 from/to are 40-hex, so they cannot start with `-`. They reach git only as execFile argv.
  - The tick re-parses the row the claim returned (`tick.ts:259-261`) and builds argv from the parsed object only (`tick.ts:267-269`).
  - `golive` is written only by the CLI, and its charset is checked three times (server `GOLIVE_DIR`, `command.ts:57`, `f5-golive.ts:43`) and again in `goliveLine`.
  - F6's title is stripped of shell metacharacters before it is shown in a command (`f6-release.ts:73`).
  - Nothing a route stores is ever executed: the golive line is text only.
- **Anti-gaming is layered (focus 2).**
  - Contract, CLI and DB trigger all limit a summary to aggregates (strings of at most 80 characters).
  - Every runner writer passes `scrubSummary` and `stepScrubber`, whose union includes the uncommitted F2 outputs.
  - F3 dropped the rates array from its event.
  - `step-train-runs` never returns an id. Refusal reasons are fixed texts, and a CLI word passes only `[a-z_]{1,40}`.
  - The tab renders summaries as numbers, booleans and strings of at most 12 characters, and never renders `textMd` except the golive line. The markdown renderer builds React nodes, never HTML.
  - F4 scrubs the design before it enters the prompt (`f4-review.ts:299`), withholds bench sections, sections with bench blobs and sections the scrubber changes, and scrubs the model's answer.
  - **The committed files of this branch:** I ran the step scrubber's union (committed sets and reserves), category by category and printing only line numbers, over every line this branch adds in its own (non-merge) commits and over all 48 commit messages.
    - Commit messages: 0 hits.
    - `fixtures/b14-runs.json`, `fixtures/step14-events.json` and `review-prompt.md`: 0. `b14-runs.json` holds permuted per-run vectors with no ids, as ruled in ledger R3 and by the T5 fixture ruling.
    - The design and the plan: 0 name hits; three lines differ only by NFKC normalization.
    - The only hits are 4 lines naming build-tasks' version-floor mission (Minor 9).
- **The installed runner (focus 3).** No value import from `shared/`: a grep of the non-test files and the archive import test agree. Every module the tick reaches is under `evolve/`, including `guard/classify.ts`, `bench/build-tasks.ts` and `review-prompt.md`.
- **Spend (focus 4).**
  - `fx.stepReview` is wired in the real effects (`effects.ts:2124` → `runStepReviewer`), so F4's model path exists in the installed runner. Exit check 6 is reachable.
  - Screening sizes a chunk at the host ceiling against min(total room, day room).
  - A stamped run counts as the greater of its row's and its results' seconds. A running stamped run counts at its full budget and blocks new chunks. Orphans are ended at their budget, and the in-flight task is charged on every exit.
  - F2 and F3 spend no engineer minutes. F4's model calls are capped at `min(3, rules.reviews.perDay)` by the day's model events, with a ledger written before each call as a second floor. The cap fails closed on an unreadable or full count, and `perDay` 0 refuses every call.
  - Restarts re-read everything from the DB and runner-history; the refusal markers are on disk.
- **Migration (focus 5).** 0075 is expand-only.
  - The stamp triggers fire only on stamped rows.
  - `assertSchemaCurrent` accepts a schema ahead of the build (`migrate.ts:52-60`), so the step 14 image starts on it.
  - Neither the base `store.ts` nor the base `evolve-missions.ts` contains `select *` or `returning *` anywhere (unfiltered grep), so the new nullable columns change no answer of the old image.
- **Exactly-once (focus 7).**
  - Claims are row-locked forward moves (`pending→claimed|refused`, `claimed→done|refused`), and only one process runs the tick (runner.lock).
  - A claim left by a crash is refused after an hour, so a request is served at most once and never hangs.
  - F5's timed refresh keeps its digest on disk, so a restart writes no duplicate event.
- **Steps off (focus 8).** Every step CLI call is behind `config.steps === true`: `selfimprove.ts`, the `populationTick` → `screen.ts` `o.steps`, `cli.ts` `populationText`, and each step function's own config check.
  - Pinned by `tick.test.ts:114` (only `config` is called) and `selfimprove.test.ts:3830` and `:3871`.
  - Without a governing step, screening is step 14's path, unchanged.

## Issues

### Critical (must fix)

**C1. `axion-evolve step golive` refuses the controller's worktree git dir, so F5's line cannot be the one the controller hands over (focus 6, S15-R7, exit check 4).**

- **Where:**
  - `evolve/runner/steps/command.ts:125`: `isDir(g) && isFile(join(g,'HEAD')) && isDir(join(g,'objects'))`.
  - `evolve/runner/steps/f5-golive.ts:284`: `worktree: dirname(gitDir)`.
- **What happens:**
  - The controller's worktrees hold `.git` as a gitfile (`/home/luca/AXION-s15/.git` → `gitdir: /home/luca/AXION/.git/worktrees/AXION-s15`).
  - Step 14's real line used exactly that form (`f5-golive.test.ts:15`: `/home/luca/AXION-s14/.git`), and the plan's post-go-live step says `golive --git-dir /home/luca/AXION-s15/.git` (plan line 603).
  - Run against the real paths, `stepCommand golive` gives:
    - `/home/luca/AXION-s15/.git` → exit 2 ("is not a git directory (it needs HEAD and objects)");
    - `/home/luca/AXION/.git/worktrees/AXION-s15` → exit 2 (that directory has no `objects`);
    - only `/home/luca/AXION/.git` → exit 0.
  - With `/home/luca/AXION/.git`, F5 builds `cd /home/luca/AXION && evolve/golive.sh /home/luca/AXION/.git <sha> evolve-step15`. That runs `golive.sh`, and through it `install.sh`, from the main checkout's working tree, which has another branch checked out. `golive.sh`'s own header says "Run as root from the worktree".
  - Every other consumer accepts a gitfile: the server's regex, F5's `validGoliveDir` and `commitIn`, `golive.sh` (`git --git-dir=... cat-file`) and `install.sh` (`git --git-dir=... archive`). I checked that `git --git-dir /home/luca/AXION-s15/.git cat-file -e HEAD^{commit}` works.
- **Why it is Critical:**
  - Exit check 4 ("the line equals the one the controller would hand over") cannot pass.
  - The only accepted path yields a line that would run the go-live scripts from the wrong tree.
  - The validator ships in go-live 1's installed runner, so a later fix costs a second root go-live.
- **Fix:**
  - F5 derives the worktree as `dirname(gitDir)`, so the git dir must be `<worktree>/.git`. A bare git check is too loose: `rev-parse` also accepts `/home/luca/AXION/.git/worktrees/AXION-s15`, which would yield `cd /home/luca/AXION/.git/worktrees && ...`. Require all three of:
    - the last segment is `.git`;
    - `git --git-dir <g> rev-parse --git-dir` exits 0 (execFile, fixed argv), which accepts a directory and a gitfile alike;
    - `<dirname(g)>/evolve/golive.sh` exists.
  - Keep the charset check as it is.
  - Add a test case with a real `git worktree add` gitfile. Assert that F5's line for it equals step 14's form (`cd <worktree> && evolve/golive.sh <worktree>/.git ...`).

### Important (should fix)

**I1. A newer draft displaces the running step: any admin's "New" on the Steps tab, or `step create`, silently stops step 15's screening, its F5 refresh and the serving of its requests (focus 1, 4, 7).**

- **Where:**
  - `server/src/cli/evolve-missions.ts:1013`: `step-state` returns only the highest-numbered step in `draft` or `frozen`.
  - `server/src/evolve-loop/steps.ts:120-126` (`writeDraft`) and the `PUT /evolve/steps/:n` route let any admin, not only the owner, create a draft at any number. The tab offers it as a one-click "New" with `nextNumber` (`Steps.tsx:56`, `:83-84`).
  - `evolve/runner/screen.ts:121`: `governingStep` returns null unless that newest step is `frozen`.
  - `tick.ts:167-224` serves only the requests of that newest step.
  - Nothing in `server/src` ever sets `closed` or `abandoned`. There is no close or abandon command, so the displacement has no undo short of a hand SQL write.
- **Failure scenario:**
  - Step 15 is frozen and batch A is running. Someone drafts step 16 on the site, or the controller runs `step create --number 16` to prepare the roadmap's next step.
  - From the next read on:
    - screening falls back to step 14's path, which is `off` here: I checked that the committed `reserve.json` version differs from `tasks.json`'s (boolean only), so no unstamped minutes are spent, but batches A and B stop with no event and no log line;
    - F5's refresh stops, because `m.golive` is false for step 16;
    - step 15's pending and claimed requests are never served, and a stale claim is never refused, because `claimed` is read for the newest step only;
    - the tab still offers Run on step 15, because `fileRequest` refuses only `abandoned` (`steps.ts:193`), and those requests sit "requested" forever.
  - No per-task review could see this: it spans the route, the CLI query, screening and the tick.
- **Fix (two parts, both needed):**
  - **(a) The governing step:** make `step-state` answer the newest **frozen** step as the governing one (screening, F3, F4, F5, its requests and claims), and a newer draft only for the publish. Then a draft can no longer displace a frozen step.
  - **(b) An end to a step:** add the missing `step-close` / `step-abandon` CLI command (controller, forward-only; the 0075 trigger already enforces the order).
  - Also refuse requests (route) on a step that is not the governing step or the newest draft.
  - Do not use the tempting smaller fix, "refuse a new number while a step is frozen", without (b): no code ever sets `closed`, so step 16 could then never be created.
  - **If not fixed before go-live 1:** record an operational rule in STATE: "no step 16 draft, from the site or the CLI, until step 15's batches, F3, F5 and F6 are done". Also put a line on the tab's New button.

### Minor (nice to have)

1. **Event texts are not shown on the site** (a deviation of the design from the plan, for a controller ruling).
   - S15-R6 says F4's output is "stored and shown". S15-R8 says F6's notes are "shown on the site with the commands to paste".
   - Plan Task 11 asks only for numbers plus the golive line, and `Step*.tsx` never renders `textMd`. The server already sends it in `StepDto.events`.
   - Either rule it out of step 15 or add a scrubbed text panel. The text is already scrubbed.
   - Exit check 6 "stored, scrubbed" is met by the DB row.
2. **A claim finished but not marked reads as a restart.** A claim whose work completed (F1 frozen, F4 reviewed) but whose `done` mark failed or was cut by a restart is refused after an hour with "the runner restarted while serving it" (`tick.ts:176-184`). The timeline then shows "refused" next to a successful F1 or F4 event. This is cosmetic, and the event is the truth. Fix: for F1, check `rules.version` before refusing, or use a neutral reason ("the runner restarted; see the step's events").
3. **F3 and F4 requests can wait for hours.**
   - The late part runs only after screening answers `none` and behind every gate (`selfimprove.ts:852-857`).
   - While batches A and B run a chunk per idle tick, or self-improvement is off, a site F3 or F4 request shows "requested" for hours. That is accepted by ruling T10 I2, but nothing on the tab says so.
   - Fix: one help line, `evolve.steps.functions`.
4. **`axion-evolve self-improve --now` can be answered by the early part** (`cli.ts:463-482`).
   - When the early part publishes, freezes or refreshes, the command prints `{outcome:'step'}` and exits 0 with no cycle.
   - Fix: pass a flag that skips the early part for `--now`, or treat `step` as "nothing ran" (exit 1 with a reason).
5. **The S15-R10 values are not pinned by the contract.**
   - `STEP_RULE_RANGES` allow `capMin` up to 2000, `dailyCapMin` up to 1440 and `perDay` up to 10 (F4 clamps to 3). The 600/240, 9/6, 0.2–0.85, B 6, 16 and 0.5 of S15-R10 exist only in the uncommitted rules file the controller writes at the freeze.
   - Fix: before `step freeze`, check the file against S15-R10 key by key (one `jq` line in the controller's notes).
6. **The scrubber reads everything in the step directory.**
   - `stepScrubber` parses every `*.json` under `<stepsDir>/<n>/`, including F2's `requests.json` (mission texts), and it is rebuilt every F5 refresh (10 min) and every F3, F4 and publish.
   - While F2's child writes `tasks.json` or `qualified.json`, a torn read throws `SCRUB_UNREADABLE`, and the F5 refresh, F3, F4 and publish fail closed until F2 ends. This is transient and safe.
   - Fix (optional): have build-tasks write to `*.tmp` and rename, or skip `requests.json` and `candidates.json` by name (they hold no task ids, and missions are added from task files anyway).
7. **The no-step window is an hour, not five minutes** (ledger T10 N2, confirmed). `STEP_NONE_QUIET_MS` applies to the early part although a site PUT can create the first step (`tick.ts:48-49`, `:141`). A site-created first draft waits up to an hour to be published. Fix: a five-minute `nostep` window for the early part.
8. **Some comments overstate** (ledger T10 N1/N3).
   - `tick.ts:48` ("steps are created from the command line; nothing can be pending") is wrong.
   - The ruling T10 I2 text and the `selfImproveTick` comment (`selfimprove.ts` around 646) say "paused included". The Settings pause in the daemon holds the early part (ruling N1 accepted).
   - Fix: reword both.
9. **Lines that name build-tasks' version-floor mission** (anti-gaming hygiene, focus 2).
   - `evolve/runner/steps/f2-build.ts:11` (a comment) and `f2-build.test.ts:140, 219, 220` name the version-floor mission id. That id is in the scrubber's mission union.
   - It is already named in three lines of the base `evolve/bench/build-tasks.ts`, so nothing new is revealed.
   - Fix (cheap): refer to it as `VERSION_FLOOR` in the comment and build the test values from the constant.

## Ledger triage: deferred minors and parked residuals

Note for every "can wait": **any change under `evolve/**` takes effect only through a root go-live** (install = deploy).
- A change to a **pinned** module (`screen.ts`, `calibrate.ts`, `steps/f3-calibrate.ts`, `steps/select.ts`, `steps/rules.ts`) after step 15's freeze stops step 15's screening and F3. After the first stamped run it cannot be re-frozen.
- None of the items below touches a pinned module, except I1's optional `screen.ts` part.

| Item (ledger) | Ruling |
|---|---|
| **New C1** (golive gitfile) | **Must fix before go-live 1.** |
| **New I1** (newer draft displaces the step) | **Fix before go-live 1**, or record the operational rule above. If the fix touches `screen.ts`, do it before the freeze. |
| T2 M7: no wrapper↔CLI round trip (deferred to the final review) | **Resolved by a static check here.** I compared all eleven step commands and the two step extensions: `step-state`, `-create`, `-freeze`, `-publish`, `-golive`, `-event`, `-request`, `-train-runs`, `-requests-text`, `-events`, `-notify`, `bench-start {step}` and `bench-task-counts {step}`. The keys, optionality and answer checks agree: the `effects.ts` wrappers against the CLI's zod schemas and answers (`StepCreateIn`, `StepFreezeIn`, `StepPublishIn`, `StepGoliveIn`, `StepEventIn`, `StepRequestIn`, `TrainRunsIn`, `RequestsTextIn`, `NotifyIn`, `StepEventsIn`, `BenchStartIn.step`, `TaskCountsIn.step`). Integer seconds, ISO forms and the B-without-unstamped rule hold on both sides. Can wait. A DB round trip in `evolve2-runner-bodies` is still the better pin, and the go-live smoke (`axion-evolve step status`) covers the read path. |
| T8 note: F6 skips `redactSecrets` when `fx.secrets()` fails (`f6-release.ts:147-148`) | **Fix in this wave (cheap), at the latest before step 15's close.** The notes go to a public GitHub release. Fix: refuse, exit 1, when the secrets cannot be read, as F2 does (`f2-build.ts`, "nothing could be scanned"). |
| T10 N1 reword, N3 comments (final fix wave) | Fix in this wave (comments and one test name; not pinned). Minor 8. |
| T10 N2: one-hour `nostep` window for a site-created first draft | Can wait (latency only). Minor 7. |
| T6 residual: also withhold a section whose **old** blob is a bench blob | Can wait. Ids in removed lines are already caught by the scrubber gate (a section the scrubber changes is withheld). What is left is id-less bench text reaching the reviewer model only, which ruling T6 (b) accepted. Fix with step 16's F4 work. |
| T1: GET /evolve/steps runs 4 queries per step (up to 200 round trips) | Can wait (at most 50 steps; admin page). |
| T1: the stamp guard does not check the step's state | Can wait. The runner stamps only the governing frozen step, and with no close path (I1) a closed step cannot occur yet. Add it with `step-close`. |
| T1: `requestFreeze` does not dedupe pending F1 requests | Can wait (the runner answers `unchanged`; the queue is capped at 10). |
| T1: the stamped-run delete guard blocks a tenant delete cascade | Can wait (no tenant delete path). Note that the step tables' FKs have no `on delete cascade` either. |
| T11: Copy stays enabled on a stale line | Can wait. `golive.sh` refuses a stale sha itself (step 1 ref = sha; step 2 ancestor). |
| T11: F3 defaults not reseeded, two numbers per row, markdown cosmetics, link text ≠ URL, owner flag client side | Can wait (admin-only page; the server's 403 is authoritative). |
| T2 M2/T3 M7: parity samples | Can wait (the parity test exists; ranges are behavioural). |
| T2 M3: `step-freeze` labels the actor `owner` for any approved admin passed as `by` | Can wait (the only caller passes the owner's id from `requireFirstAdmin`). |
| T2 M4, M6: wrapper checks slightly loose; header wording | Can wait. |
| T3 M2: hash drift detected after the version is written | Can wait (it prints an error and exits 1; the version is immutable either way). |
| T3 M3: scrubber union one level deep, `.json` only | Can wait (F2 writes at `<stepsDir>/<n>/` top level; F4's ledger `.jsonl` holds no task data). |
| T3 M4: title/goal control characters | Can wait (`normalizeLines` strips every control character except newline and tab at the scrub; the tab renders text nodes only). |
| T2 re-review 2 nit (ledger line 85): the shared/ import guard does not flag `createRequire` or `(require)()` forms | Can wait. A grep of the non-test runner files finds no `createRequire`; the only `require(` is a string literal run in a container (`guard/measure.ts:178`). |
| T3 M5: `select.ts` missing at the freeze | Resolved (it exists, and `codePins` on the archived tree gives all five PINNED paths). |
| T3 re-review: the catch-all could echo an id-like error name/code | Can wait (`command.ts:155-158` passes `[A-Za-z0-9_]{1,40}` names and codes; nothing throws an id as a code). |
| T8 M5: F6 writes are not atomic | Can wait (CLI only, re-runnable). |
| T9: a grandchild Guard CLI survives a parent-only kill; docker cleanup has no timeout | Can wait (the next F2 pre-cleans; hand-run in tmux). |
| T4 m1: two stamped exits untested; N4 kill-overhead margin | Can wait (accepted; the bound holds within N4). |

## Recommendations

- After the fix wave, before go-live 1:
  - run `axion-evolve step golive --number 15 --git-dir /home/luca/AXION-s15/.git` against a test DB (or a fake fx, as here);
  - run F5 `runWith` on a real worktree with fakes for the Guard and tmux;
  - compare the line byte for byte with the controller's.
- At the freeze, write the rules file from S15-R10 and diff it against the design's numbers (Minor 5).
- Keep step 16's drafting off the live site until step 15 closes, unless I1 is fixed.

## Declined to judge

- **The statistics** in `steps/select.ts`, `calibrate.ts`/`f3-calibrate.ts` and S15-R10's pick rule: Tasks 4 and 5 own them, and their reviews reproduced step 14 exactly.
- **F2's container and signal cleanup and its lock** (`f2-build.ts` beyond line 300): Task 9's two re-reviews own it, and it does not cross a task boundary except through the scrubber (checked).
- **`f6-release.ts` text composition, `StepRules.tsx`, `StepGolive.tsx`, `Steps.tsx` internals, `stepHash.ts`, `api-evolve-steps.mjs`:** not read in full here. Only their boundary and anti-gaming edges were checked (title shell-stripping, no `textMd` rendering, no raw HTML).
- **The host copies in `stepcli.ts`** of `parseStepRules`, `parseStepRequest` and `canonicalJson`: pinned to the contract by `evolve15-runner-copies.test.ts`. I did not diff them by hand.
- **The two merge commits of live evolve/main** ([task]..[task], [task]/[task]): already reviewed and live.
- **Exit checks 2, 3, 5, 7, 8, 9 and 10:** these are run on live after go-live; they cannot be judged from the diff.
- **The one-screen fit and the real-stack browser run** of the Steps tab: the controller's step before go-live (Task 11 ⚠️).

## Assessment

**Ready to merge / go live? With fixes: fix first.**

**Reasoning:**
- The architecture holds on every cross-cutting axis the brief names: the boundary, anti-gaming, the installed runner, the caps, the expand-only migration, exactly-once and steps-off.
- C1 makes F5's go-live line impossible to produce for the controller's real worktree layout, and the code that refuses it ships with go-live 1.
- I1 lets one click on the live tab silently stop step 15's measurement.
- Both are small, local fixes.

Counts: Critical 1, Important 1, Minor 9.
