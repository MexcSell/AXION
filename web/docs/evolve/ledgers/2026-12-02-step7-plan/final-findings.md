# Step 7 final review: the fix wave (one fixer, all items)

Branch evolve-step7, HEAD 5e576012 when the review ran. Design: web/docs/evolve/2026-12-02-step7-design.md (S7-R17 = the one-off cap).

## I1 (Important) — one-off cap crossed during seeding: no `ended` record, the active joins late
Where: evolve/runner/oneoff.ts:179-190 (`oneOffOver` cap clause), :246; evolve/runner/selfimprove.ts:634; evolve/runner/popcycle.ts:316.
When the last seed run completes and pushes `oneOffSeconds` over 150, the next call sees `oneOffOver` true (margin set, a seeded row
exists, cap over) and returns `done`: the cap branch (oneoff.ts:~352-366) never runs → no `ended` line, the active does not join, its
holdout seed run never happens. The tick pre-join cannot catch it: `poolChecked` was set at the process's first tick (activeJoinsPool
returned true while the one-off was not over), so it does not run again until a rollback or restart. The active joins only at the first
cycle's beforeProposal (force join) and its holdout runs first as a `cycle` run (counted in the weekly 240). Plausible on go-live
(2 A/A + 3 seed train runs at ~30 min each > 150). Exit checks rely on the `ended` record (S7-R17).
Fix: a durable "one-off ended" marker the cap clause requires (an `ended`/`done` population line, or a row/flag written by the cap
branch), or let the cap branch run once when the active has no row. Keep the 4b-I1 property: after the one-off is over nothing joins
except through admit / promotion / the active pre-join / S7-R21, even after a rollback + restart. Also re-arm the tick pre-join
(`poolChecked`) when the one-off moves from not-over to over. Tests: (a) the cap is crossed by the last seed run → next call runs
the cap branch once: one `ended` line, the active joins, then `done`; (b) the 4b-I1 restart test still passes.

## V1 — server full suite red: test/tenant/vis.test.ts
`NOT_REACHED: unchanged routes with no entry in NOT_REACHED: expected [ 'GET /evolve/population' ] to deeply equal []`.
Add to server/test/tenant/vis.test.ts NOT_REACHED (next to 'GET /evolve/strategies', line ~28):
`'GET /evolve/population': 'administrator-only (the member gets 403); evolution step 7: the strategy pool, lineage, draws and aggregate counts, no mission data',`

## Controller rulings to include (cheap)
- F1 evolve/runner/cli.ts:~374: `self-improve --now` exits 1 when the tick result is courtesy `skipped`, `budget`, or `one-off` with oneOff `skipped` (the header says 1 = refused/error/nothing ran). Test.
- F2 evolve/runner/oneoff.ts:~348 seeding targets: versions that were ever active (state `seed`/`retired` in strategy-list, i.e. not `candidate`/`refused`) first, then `refused`, newest first within each group, excluding the active, at most 3 — so v1 is always seeded. Test with 2 newer refused versions present.
- F3 web/src/features/evolution/Population.tsx:~131: the lineage tooltip for a version that has bench results / a decision but no population row must not say "not scored on this bench base"; use "not in the pool" (keep "not scored on this bench base" only when nothing is known). Update api-evolve-population.mjs if it pins the text; re-run it with `cd web && ./scripts/api-e2e.sh api-evolve-population.mjs`.
- F4 evolve/runner/selfimprove.ts:~741 (population path only): fail closed — when `benchTasksV1()` returns null or the parsed tasks.json is not `version: 2`, the population tick does no one-off and no cycle; it records one `self-improve` line per UTC day with outcome `skipped` and a fixed reason ("the task set is not v2 or tasks-v1.json is missing"). The step 4 path is unchanged. Test both.
- F5 server/src/evolve-loop/store.ts:~385 (`activateStrategy` busy guard): count running runs with purpose in ('cycle','aa','seed'), not only 'cycle'. Test in evolve7 store tests.

## Test commands
Runner: `node --test evolve/runner/*.test.ts`. Server (from server/): `node node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=4` (full suite once at the end; must be 0 failed), `npx tsc --noEmit -p .` in server/ and web/.
