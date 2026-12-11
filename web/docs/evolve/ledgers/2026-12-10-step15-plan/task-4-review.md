# Task 4 review: screening under a step's frozen rules (S15-R4, R10)

Reviewed: review-task4.diff (02b8b22b..fbbdd995), worktree /home/luca/AXION-s15-t4 (branch s15-t4), read against the brief, wave3-common,
global-constraints, the implementer report and design S15-R4/R10.
Ran: `node --test --experimental-strip-types screen.test.ts steps/select.test.ts` gave 26/26 pass. A read-only exhaustive check of `pickA` against
integer arithmetic (`5s >= n && 20s <= 17n`) for every n <= 40 and every s gave 0 mismatches in 860 cases (1/5, 17/20 and 2/10 are in; 1/6 and 18/20 are out;
5/6 = 0.8333 is in). Read the server SQL, the CLI schema, effects/loop wrappers, rules.ts (pool and pins), bench.ts (reserve use, per-task cap),
oneoff.ts `stoppedToday`, and store.ts for any code that closes a stale `running` run. No vitest run, no DB.

## Verdict 1: spec compliance: ❌ (one item fails, one is partial; everything else ✅)

| Item | Verdict | Evidence |
|---|---|---|
| Governing step = frozen step whose rules have a pool; otherwise step 14 path byte-for-byte | ✅ | screen.ts:95-102, readState falls through unchanged; step 14 tests unchanged and pass; draft/closed/no-rules/no-steps cases tested |
| Nothing runs when not frozen, or when pins or pool drift | ✅ | not frozen gives the step 14 path (v5/v4 is off). checkPins (empty pins included) gives `refused`/pins; checkPool plus a reserve.json version/base/train guard gives `refused`/pool; no count read before |
| Batch A: stamped A runs on the rules' base plus unstamped `screen` runs when `countEarlierScreen` | ✅ | store.ts:573-580; runner passes `includeUnstamped: S.countEarlierScreen` |
| Batch A stops at 9; early stop at 6 when all 6 are the same | ✅ | select.ts `batchAState`: `n >= maxResults` full, else `n >= earlyStopSame && (s===0 \|\| s===n)` stopped |
| Pick 0.2..0.85 inclusive (float edges) | ✅ | `s/n` compared to the parsed literals; exhaustive check above. 5/6 not in the unit test (Minor M5) |
| Batch B: only after A has no open task; 6 fresh stamped B results per picked task; B counts only stamped B runs | ✅ | screen.ts:136-143; `includeUnstamped: false`; one result per task per run, so no overshoot of 6 |
| Chunks at most 8, fewest results first | ✅ | `chunkOf` |
| Every stamped run carries step_number, rules_sha256, step_batch | ✅ | `runBench(..., step: {number, rulesSha256, batch})`; bench-start inserts all three (Task 2) |
| Caps: 600 total over the step's stamped runs, 240 per UTC day; refuse before starting a run that would exceed | ❌ | refuses only at `>=` the cap (screen.ts:146-149). One chunk can overshoot either cap by up to 8 x 30 = 240 engineer-minutes (I1) |
| Caps counted correctly across a runner restart | ❌ | a run cut off by a restart keeps `engineer_seconds = 0` for ever (nothing closes a stale `running` row), so its minutes never reach either cap (C1) |
| Caps counted across a UTC midnight | ⚠️ | consistent attribution by `started_at` day (server-tested), but a run that crosses 00:00 counts entirely toward the day it started (folded into I1) |
| One F2 event a day on a pin/pool mismatch, summary `{refused}` | ✅ (in-memory) | screen.ts:245-256; a restart can write a second one that day (M2) |
| Events and log lines carry aggregates only | ✅ | fixed SCREENING_TEXTS; `textMd: null`; thrown texts are caught and turned into the fixed `unread` line; tests assert no id in logs, history or events |
| v6Candidate: rank by \|rate-0.5\|, ties prev then seeded order, take trainSize | ✅ | select.ts; 1e-9 tie handling for 0.3/0.7 tested |
| bench-task-counts step filter (strict input, step 13 answer unchanged without it) | ✅ | the controller's DB run passed; runner wrapper requires `secondsToday` only with `step` |

## Verdict 2: task quality: Needs fixes

Counts: Critical 1, Important 1, Minor 5.

### Critical

**C1. A runner restart during a step chunk takes that run's minutes out of both caps, and S7-R12 no longer counts it. Under a crash or restart loop, spend
has no bound.**
`server/src/evolve-loop/store.ts:582-584` sums `evolve_bench_runs.engineer_seconds`. That column is written only by bench-end (bench.ts:339/451), and
nothing in store.ts or the runner closes a stale `running` row. `BENCH_RUNNING_MAX_MS` is used only by `activateStrategy`'s busy check.

When the runner dies mid-chunk (deploy/install restart, reboot, OOM):
- the stamped row stays `running` with 0 seconds, so neither `seconds` nor `secondsToday` move;
- its per-task results are excluded from the counts (`state in ('done','stopped')`), so the same tasks are picked again;
- the run has a start line but no end line, so `stoppedToday` (oneoff.ts:86-99) does not count it, and the in-memory `endless` and `holdDay` reset on restart.

Each restart can therefore spend up to a full chunk (8 x 30 min) that no cap sees. The brief requires "counted correctly ... across a runner restart",
and this code spends real engineer-minutes. The flaw comes from step 13's run-row counting, but it becomes binding here.

Fix (server, step branch only, so the step 13 answer is unchanged):
- Count each stamped run as `greatest(b.engineer_seconds, coalesce((select sum(r.engineer_seconds) from evolve_bench_results r where
  r.tenant_id = b.tenant_id and r.run_id = b.id), 0))` for both `s` and `d`. `evolve_bench_results.engineer_seconds` exists (0067) and is written per
  task (store.ts:502).
- Also fail closed on orphans. Either have `bench-task-counts` with `step` return `runningStale` (stamped runs of the step still `running`), or count
  them as stopped runs in the S7-R12 tally. While one exists and is not this process's run, answer a fixed `refused`-like state (or count it as
  `POPULATION.stoppedPerPurposePerDay`), so a restart loop cannot start chunk after chunk.
- Add a server test: a stamped `running` run with per-task results, whose seconds must count. Add a screen test: a stale running stamped run blocks
  or counts.

### Important

**I1. The caps are not "at most": one chunk can overshoot either cap by up to 240 engineer-minutes, and a run that crosses midnight counts toward the day before.**
`evolve/runner/screen.ts:146-149` refuses only when `seconds >= capMin*60` / `secondsToday >= dailyCapMin*60`. A chunk is up to `SCREENING.chunkMax` = 8
tasks, each capped by `benchCapMs` at 30 min (bench.ts:533-535). Started at 239 of 240 minutes for the day, it can end near 479. Started at 599 of 600
in total, near 839. Design S15-R10 says "at most 600 ... at most 240 a UTC day", and the controller's bar is "refusing before starting a run that would
exceed". Also, `secondsToday` filters on `started_at` (store.ts:582-584), so a chunk started at 23:50 spends the next day's hours against the day before.

Fix: in `stepReadState`, compute `room = min(capMin*60 - seconds, dailyCapMin*60 - secondsToday)` and `per = benchCapMs(effectiveLimits(config.settings)) / 1000`
(or the host 30 min as a constant upper bound), then trim the chunk to `min(chunkMax, floor(room / per))` tasks. If that is 0, answer `capped` or
`daily-cap` (whichever room is smaller). That guarantees no run can exceed either cap. Optionally also refuse to start a chunk whose worst-case end crosses
00:00 UTC (`now + n*per` past midnight), or document the start-day attribution in the header and the design. Add tests: at 600*60 - 1 s nothing starts
(today `under` expects `ran`); at room for 3 tasks, the chunk has 3 tasks.

### Minor

**M1. The server lets batch B count unstamped runs, and the test title claims otherwise.** store.ts:578: the `($6::boolean and purpose='screen' and
step_number is null)` branch is not tied to batch A, so `{batch:'B', includeUnstamped:true}` mixes step 14's results into B. The test at
server/test/evolve15-screen-counts.test.ts:76 says "never the unstamped ones, even when asked" but only passes `false`. The runner never sends `true`
for B, but the CLI contract is the boundary. Fix: `.refine((s) => s.batch === 'A' || !s.includeUnstamped)` on evolve-missions.ts:783 (exit 2), or
`$5 = 'A' and ...` in the SQL, plus a test case with `true`.

**M2. The refusal event's "once a UTC day" is in memory (implementer note 4).** screen.ts:205/245: a restart can write a second F2 event that day. The
event is harmless (no text, aggregates only), so this is acceptable for step 15. If `stepState` exposes the step's events, a durable check against the
latest F2 `{refused}` event of today would make it exact.

**M3. `axion-evolve population` is silent while a step screens (implementer note 2).** cli.ts:408 calls `screeningState(fx, set)` without
`{steps}`, so with a v5 set it shows "off" (no line) while the runner screens under the step. The doc at screen.ts:183 ("shared by the step and
`axion-evolve population` (so they never disagree)") is now false, and the operator cannot see cap use. Fix: in cli.ts, read `config().steps` and pass
it, and print one fixed aggregate line for `kind: 'step'` (batch, open task count, minutes used of capMin, minutes today of dailyCapMin). At least
correct the doc comment.

**M4. The runner does not check that the rules it obeys hash to the stamp it writes.** screen.ts:102 takes `s.rules.sha256` from the server and
re-parses `s.rules.rules`, but never checks `rulesSha256(parsed) === s.rules.sha256` (rules.ts exports it). bench-start checks that the hash is the
step's highest, but not that the content screened under matches it. Fix: return null, or `refused`, on a mismatch (cheap defence in depth).

**M5. Test gaps.** 5/6 is not in `pickA`'s test (the exhaustive check above shows it is right). No runner-level test covers a chunk across UTC midnight,
the restart/orphan case (C1), or a B request with `includeUnstamped: true` (M1).

## Implementer notes

1. **Steps flag passed from `populationTick` instead of `config()` in screen.ts: accepted.** The tick already holds the config, and it keeps step 14's
   "no CLI call" tests intact. One thing to know: with `steps` on, every screening read costs one `step-state` call even without a governing step. That
   is fine (it fails closed to `unread`).
2. **No step line in `axion-evolve population`: acceptable for scope,** but see M3. The stale "never disagree" comment should be fixed at least.
3. **Stricter pool check against reserve.json: accepted, and necessary.** `loadVersioned` can match `reserve-vN.json` while runBench always reads
   `reserve.json` (effects.ts:2159). Checked: the reserve's tasks are all `train`, so the train-split condition cannot refuse a valid pool.
4. **In-memory one-event-per-day dedupe: Minor** (M2).
5. **`secondsToday` on the step filter: accepted.** The answer without `step` is unchanged (wrapper and server both tested), and the wrapper requires
   a natural number with `step`. See C1 and I1 for what the two sums still miss.

Other checks that passed:
- Anti-gaming: test names, comments and log texts carry no ids, and tests use t9xx; `stepIdsAbsent` asserts this.
- R8: `import type` only from shared/; `parseStepRules` comes from stepcli.ts.
- `installedRoot()` resolves to the tree root.
- Error texts thrown in the step path are caught and replaced by the fixed `unread` line.
