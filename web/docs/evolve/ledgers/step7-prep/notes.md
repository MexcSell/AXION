# Step 7 prep notes (controller, 2026-12-02 06:2xZ)
Roadmap (step 4 design §2): "A population of strategies with a novelty archive (idea 2). Exit: two or more strategies compete on the benchmark; parents are chosen with a novelty term."
Facts on live:
- strategies: v1 seed (retired), v2 gm (active, promoted 11-30, train 6/6 holdout 2/2), v3 gm refused 12-01 (train 3/6 vs 6/6). Both v1/v2 carry decision_reason "rolled back to this version by admin" (step 4 rollback demo).
- bench: 8 tasks (6 train / 2 holdout), bench base 0f0c0de3, ~11 engineer-min per train run, ~2 per holdout. v2 saturates train 6/6 -> no ranking headroom.
- noise unknown: no repeated runs of one strategy on one split.
- budget: bench and engineer and live chat share TOKEN1 (weekly limit hit 2026-12-02 00:00Z). Population multiplies bench cost.
- new signal from step 6: per-change outcome (kept/reverted/skipped/error) + strategyVersion on each claim (runner-history) -> live fitness.
Design must cover: bigger task set (from M-161..M-216: same 3 rules), repeated runs / variance, fitness = bench + live outcome rate, a novelty term (text distance of guidance), population size cap (e.g. 3-4), parent selection, traffic split of live missions across strategies (or bench-only), cost caps under TOKEN1, owner rollback still works, anti-gaming (step 4 §6.5) unchanged.
