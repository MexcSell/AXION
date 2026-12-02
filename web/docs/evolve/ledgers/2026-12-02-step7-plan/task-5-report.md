# Task 5 report: web, the Population card (pool, lineage, last draw)

Status: DONE_WITH_CONCERNS: the card is behind a header switch, not always visible (Concerns 1). Commits on branch evolve-step7 (worktree /home/luca/AXION-s6): `3d491800 evolve(7): web: the Population card (pool, lineage, last draw)` and the follow-up `914a87ee evolve(7): web: the Population card shows only a draw of the current bench base`.

## Implemented
- `useEvolvePopulation()` (api.ts): GET /evolve/population, loaded with the Strategy section (not when the card opens). A 403 (`ApiFailure.status === 403`) sets `forbidden`: no switch, no card, no error. Any other failure: `error` + `refresh`.
- `Population.tsx`: `PopulationCard` plus pure helpers `saturation()`, `lineageView()`, `layoutTree()`.
  - Header: Dna icon, "Population", `?` (`evolve.population`), "margin M 3 · 2 A/A flips" (`data-margin`), "base bbbbbbb" (short sha in mono). When saturated, an amber chip "Saturated: M 3 > 2 unsolved" (`data-population-saturated`). Saturated means margin > trainTotal − trainSolved of the active's member row (S7-R13). The note stays hidden when the margin or the train counts are null.
  - Pool zone: one chip per inPool member (`data-pool-chip="<v>"`), active first. Each chip shows a crown on the active only (`data-crown`, `data-active="1"`), `vN`, fitness `x/N` with a thin animated bar, novelty to 2 decimals, and the live counts as small text, "4 built · 3 kept · 1 reverted" (`data-live`; zeros when the version has no `live` row).
  - Lineage zone (`data-lineage`, `?` `evolve.population.lineage`): a hand-written SVG tree, left to right (depth gives x; leaves take one row each; a parent sits between its children). Edges are bezier curves with arrow markers (`data-edge="p-c"`). Nodes (`data-node`, `data-parent`, `data-state`, `data-faded`) are hue-coded by state; pool members are bold and glow, the active has a crown, and refused versions outside the pool are faded and dashed. Each node has a `<title>` tooltip with state, pool or archive status (with the leave reason), train score and live counts. The SVG keeps its natural size and only ever shrinks to fit its box (`max-width/height: 100%`, `preserveAspectRatio meet`).
    - Pool view (the default) shows the pool members, the active, any candidate, all their ancestors (so every shown child has its parent and exactly one edge), and the newest 3 refused versions outside the pool whose parent is shown, as faded leaves.
    - "Show all (+N)" (`data-lineage-all`, `aria-pressed`) shows every version (the archive, older refused versions). It only appears when something is hidden.
  - Last draw zone (`data-last-draw`, `data-chosen`, `?` `evolve.population.draw`), from the newest selection whose `benchBase` is the DTO's `benchBase` (follow-up 914a87ee). The API lists the last 10 draws of any base, and the pool is per base, so after a base change an older base's draw is not shown as this pool's draw. The empty state likewise counts only this base's draws:
    - a thin stacked bar of the normalised weights (`data-draw-seg`), with the pick bright and glowing and the rest dim;
    - the shares ("v1 45%", the pick bold with a check);
    - "Picked v3 · neighbours v1";
    - the seed in a mono `<code data-seed title=seed>` with ellipsis;
    - "3 h ago".
    With no selection it shows "No draw yet: …".
  - States: Loading… (role=status); the error (role=alert, `data-population-error`) with Retry (`data-population-retry`); the empty state (`data-population-empty`) "No population yet: it starts after the A/A runs", verbatim. `data-population-ready` is set once data is loaded.
  - Entry animation: card fade/slide, chips stagger, bars grow, edges draw (pathLength). All of it is off under reduced motion via `useReducedMotionConfig()`, which follows the app's Motion setting (MotionConfig) and the OS.
- `StrategyPanel.tsx`: a "Versions | Population" `Segmented` switch (`data-population-switch`, sm, squeezed to the header's line height) in the Strategy header. The Population option shows the pool size, plus an amber dot when saturated (`data-population-saturated-dot`). Versions is the default. Population replaces the History and Bench-runs columns with the card (grid-column 2 / -1, the same 190 px row), and the Active card stays on the left.
- Help registry (`web/src/help/pages/evolve-loop.ts`): `evolve.population`, `evolve.population.lineage`, `evolve.population.draw`. They use the `^  'key': h(` shape that `server/test/evolve3-web-parts.test.ts` scans.
- CSS (`web/src/theme/pages/evolve.css`, a step 7 block): reuses the page's tokens and the `--h` hue pattern, `.evo-strat-col`, `.evo-strat-h`, `.evo-ratio-bar`, `.evo-chat-more`, `.chip`, LiveStatus and the error/loading classes.
- Fixture (`server/src/cli/e2e-strategy-fixture.ts`): opt-in argument `saturated` gives the active v1's pool row 10/12, so margin 3 > 2 unsolved. The default output is unchanged apart from the extra JSON fields `activeSolved`, `activeTotal` and `saturated`. Without the argument the rows are identical, so the strategy script's `versions [1,2,3]` etc. hold.

## Browser script `web/scripts/api-evolve-population.mjs` (66 checks)
1. Empty database: GET gives 200 with no members, and the card shows the verbatim empty text.
2. Fixture (the full scorecard mocked, as in the strategy script):
   - Versions is the default and the switch reads "Population 2". No running animation under reduced motion.
   - Chips v1 and v3 only; the crown on v1 only; 7/12 · 0.62 and 9/12 · 0.41; "0 built · 0 kept · 0 reverted".
   - "margin M 3 · 2 A/A flips"; no saturated note.
   - Lineage: 3 nodes, 2 edges, one per child; v2 faded; crown on v1; no Show all.
   - Draw: v3 chosen; 2 segments of 45%/55%; the seed `e2e-cycle-1` in a mono font; "neighbours v1".
   - Three `?` helps.
   - Fit: main and the fit-scroll region overflow 0, nothing in the card clipped or scrolling, card bottom at 856 px.
   - Versions brings the history back.
3. Worst case (mocked: 5 in the pool, 2 archived, 11 versions, live counts, margin 4 vs 3 unsolved):
   - 5 chips with one crown; v1 "4 built · 3 kept · 1 reverted".
   - Pool view: 10 nodes, 9 edges. Show all: 11 nodes, 10 edges, one per child. Faded = {2, 8, 9, 10}; v5, a refused pool member, is not faded.
   - Saturated chip and the switch dot; 5 draw segments with v6 chosen; the long seed's title.
   - The page fits, nothing in the card is clipped, and the draw, the tree and the last chip lie inside the card.
3b. Mocked draw on another bench base: "No draw yet", no `data-chosen` (added with the follow-up fix; not run RED on its own, because the fix and the check went in together).
4. Failed read (500 until the click): role=alert with Retry, no read before the click, the click re-reads, then the card recovers.
5. Mocked 403 as admin: no switch, no card, no alert; the versions view is untouched.
6. Real member Mina (joined through the API and approved by the signed-in admin): GET returns 403, no switch, no card.
7. Fixture `saturated`: "Saturated: M 3 > 2 unsolved"; v1 shows 10/12.
8. No page errors.

## TDD evidence
- RED (before Population.tsx and the StrategyPanel/api changes existed; script and fixture argument only):
  `cd web && E2E_API_PORT=5292 E2E_WEB_PORT=5293 ./scripts/api-e2e.sh api-evolve-population.mjs`
  → `FAIL Strategy: the section renders with a Versions | Population switch`, `FAIL Population: empty state …`, `FAIL Pool: one chip per pool member … — 0`, `FAIL Lineage: … Timeout`, … `FAIL script ran to the end — … [data-last-draw]`, **FAILED: 16**. The full output is in the scratchpad file red.txt.
- GREEN on commit 3d491800: the same command gives **65 PASS, "all checks passed", rc=0** (scratchpad green.txt). On 914a87ee: **66 PASS, all checks passed, rc=0** (green2.txt).
  - The first green attempt had 3 FAILs, both fixed:
    - The pool zone overflowed by 14 px with 5 chips, so the chip lines were compacted.
    - The member sign-in through `signIn(ctx,'Mina')` failed, because a second admin connect from a new request context waits for device approval. The script now joins Mina via the API and approves her with the signed-in admin's csrf.
- `cd web && npx tsc --noEmit -p .` gives no output (OK). `cd server && npx tsc --noEmit -p .` also gives no output (OK; the fixture changed). No server test pins the fixture's output (`grep -rn e2e-strategy-fixture server/test`: none).
- `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/evolve3-web-parts.test.ts` gives 32/32 passed (the help-keys scan includes the three new keys).
- Regressions: `DATA_MODE=api E2E_API_PORT=5292 E2E_WEB_PORT=5293 ./scripts/api-e2e.sh api-evolve-strategy.mjs api-evolve-outcomes.mjs` gives both "all checks passed", rc=0, 190 PASS in total.
  - Without `DATA_MODE=api` the strategy script fails at sign-in (401). It imports `_session.mjs` statically and never sets DATA_MODE itself, so it needs the env var. This predates this task: neither that script, `_session.mjs` nor `api-e2e.sh` is in my commits.
  - A first combined run also had 5 FAILs in the outcomes script's Chat quality tab, which this change does not touch (that tab does not render StrategyPanel). They did not reproduce on the rerun. I found no other e2e lane writing logs between 10:08 and 10:12: the /tmp/axion-api-e2e-5192, -5392 and -5792 logs were last written at 09:43, 03:16 and 06:24, so a shared-database reset does not explain them. The background benchmark build loading the host is a possible cause. Treat this as an unexplained one-off (1 fail, 1 pass), not a proven flake.

## Files changed
- web/scripts/api-evolve-population.mjs (new)
- web/src/features/evolution/Population.tsx (new)
- web/src/features/evolution/StrategyPanel.tsx
- web/src/features/evolution/api.ts
- web/src/help/pages/evolve-loop.ts
- web/src/theme/pages/evolve.css
- server/src/cli/e2e-strategy-fixture.ts (opt-in `saturated`)

## Screenshots
- Fixture data, Population view, full page at 1440×900: /tmp/claude-0/-home-luca-AXION/3e3a2711-79a3-4cc4-a181-c8f7d49d2c67/scratchpad/population-card.png
- Worst case (5 in the pool, Show all, saturated): /tmp/claude-0/-home-luca-AXION/3e3a2711-79a3-4cc4-a181-c8f7d49d2c67/scratchpad/population-card-worstcase.png

## Self-review
- Anti-gaming: the card reads only the DTO's aggregates (fitness, novelty, train counts, weights, seed). No task ids or per-task results exist in the API, and none are shown.
- 403 handling relies on `ApiFailure.status`, and other failures keep the Retry path.
- Every shown child has exactly one edge by construction: ancestors are always added, and refused leaves are only added when their parent is shown. A parent missing from the lineage makes the node a root. A cycle in the lineage data is guarded (the visited set in ancestors and in layout).
- Weights are normalised: zero or negative weights render a 0-width segment, and an all-zero total does not divide by zero.
- Circular import: Population.tsx imports `STATE` from StrategyPanel.tsx, which imports `PopulationCard`. `STATE` is only read at render time, so ESM order is safe. The page and all three scripts run without page errors.
- Under 1101 px the strategy grid already goes two-column with auto height. The card then spans the full width, and the zones scroll internally (`overflow: auto`) rather than clip.

## Concerns
1. **Layout decision: a switch, not an always-visible row.** At 1440×900 with the full scorecard, the page had about 18 px of vertical slack (stack bottom 869 vs scroller bottom 888, measured before any change). Horizontally, the three 190 px columns need roughly their current widths (history table ≈ 410 px of fixed columns, bench rows ≈ 320 px). Neither an extra row nor a fourth column fits without a new scroll or cutting existing content.
   - So the Population card shares the Strategy row behind a "Versions | Population" switch in the section header. Versions is the default, which keeps the strategy and outcomes scripts' DOM unchanged.
   - The switch shows the pool size and a saturated dot, so the state is visible without switching.
   - If the owner wants Population always visible, the card is self-contained, so remounting is about 10 lines in StrategyPanel. It would need space taken from elsewhere (e.g. the scorecard's day rows).
2. The pool view's choice of "newest 3 refused leaves" (`REFUSED_LEAVES`) is my reading of §5.8 ("refused children as faded leaves, the archive behind show all"). The design does not fix a number.
3. On a pool chip, two-digit live counts are cut with an ellipsis (the full text is in the chip's hover title).
4. The strategy script needs `DATA_MODE=api` in the environment (see the regressions note above).
