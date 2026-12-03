# Step 10 final fix wave (base 582128e2) — one implementer, all items

F1 (I1, anti-gaming) evolve/runner/bench.ts:~484: the quota-pause reason `Claude 1's usage limit was reached (the engineer, bench ${t.id})` names a task id; it reaches the Settings page (loop.ts quotaReason → paused reason → status sync) and `axion-evolve status`. Make it `(the engineer, a bench task)`. Test: the pause reason / the bench's returned reason contains no task id of the fixture set.

F2 (M2-1, anti-gaming) evolve/runner/bench.ts:~428-429: `stopped in ${t.id}: ${a.why}` and `${t.id}: ${a.text}` (and the matching `error` return text) name a task id. Use `task ${i + 1} of ${tasks.length}` as S10-R8 did. Tests: no task id in those reasons; scan bench.ts once more for any other `${t.id}` in a reason/end/error text that reaches history, the server or a return value used in a reason (per-task lines with `task:` are by design and stay).

F3 (M2, controller ruling S10-R1 amended) evolve/runner/popcycle.ts `youngLeaver`: the margin is on fitness alone — the candidate stays the young non-active member with the lowest `f + λn` (ties as evictee); it leaves only when the child's fitness ≥ that member's fitness + 1/N (1e-9 epsilon) AND the child's `f + λn` is higher than the member's. Reason: `left the pool (replaced by v<child>: it solves at least one task more on average (fitness <c> vs <m>) and scores higher with novelty, S10-R1)` (≤ 300, redacted, 2 decimals). Tests: a child equal in fitness but more novel → null; a child exactly 1/N fitter but with a lower f + λn (much lower novelty) → null; exactly 1/N fitter and higher score → that member. Update existing S10-R1 tests' reason regex.

F4 (M1) evolve/runner/popcycle.ts:~271 the "pool full" reason: when every non-active member is young, add that no member is beaten by at least one task: `pool full: 5 members and none may leave (the active, or under 3 days in the pool and not beaten by at least one task, S10-R1)`. Keep the old wording when the S10-R1 branch did not apply.

F5 (M2-2) a test for the turnover's refused leave write: populationSet refuses the leave → "pool full" path, the child not joined, nothing else written, the refusal logged.

F6 (T1 minors) evolve/runner/population.ts:~408-416 run-2 and run-3 reason texts and evolve/runner/cli.ts the judge line's "+4/3": build every bar from `SEQUENTIAL` via `barText` (pass3 shows "+1.33"; keep the CLI line readable). Update the pinned texts in tests. evolve/runner/calibrate.ts:~210 hoist the draw-invariant `known` closure out of the loop (the table output must stay byte-identical: check `node evolve/runner/calibrate.ts` before/after).

Constraints: anti-gaming binding (no task id / per-task result / repeat subset in any reason, line, page, CLI output, committed doc); runner suite all green; `cd web && npx tsc --noEmit -p .` if web touched (it should not be); commit by path, one or more commits "evolve(10/fix): …"; no subagents; never touch /srv.
