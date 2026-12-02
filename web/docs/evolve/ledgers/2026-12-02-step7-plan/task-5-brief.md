### Task 5: web, the Population card (wave 2: after T2)

**Files:**
- Create: `web/src/features/evolution/Population.tsx`, `web/scripts/api-evolve-population.mjs`
- Modify: `web/src/features/evolution/StrategyPanel.tsx`, `web/src/features/evolution/api.ts`, the help registry entries
  (`evolve.population`, `evolve.population.lineage`, `evolve.population.draw`).

**Interfaces:**
- Consumes: `GET /evolve/population` (Task 2).
- Produces: `<PopulationCard />` in the Strategy section, with markers `data-population-ready`, `data-pool-chip="<version>"`,
  `data-lineage`, `data-last-draw`, `data-population-saturated` (when `margin` > the active's unsolved train tasks).
- Look: the existing Strategy panel's card style; pool chips (version, fitness `x/N`, novelty to 2 decimals, a crown on the
  active); an SVG lineage tree (parent → child; refused children faded; archive behind "Show all"); the last draw as a thin
  stacked bar with the chosen parent highlighted and the seed in mono; per-version live counts (built, kept, reverted) as
  small text. Entry animation off under reduced motion. Fits the page without a new scroll. "?" help on the card. Loading,
  error with Retry, and empty ("No population yet: it starts after the A/A runs") states.
- [ ] **Step 1: the browser script** `api-evolve-population.mjs` (fixture rows from `e2e-strategy-fixture.ts`): the card
  renders the pool chips with the active crowned, the lineage has one edge per child, the last draw marks the chosen version,
  a member sees no card (403 → hidden), a failed read shows Retry and Retry recovers, and the saturated note appears with a
  fixture where margin > unsolved.
- [ ] **Step 2:** it fails. **Step 3:** implement. **Step 4:** the script passes; `npx tsc --noEmit -p .` in `web/`;
  `web/scripts/api-evolve-outcomes.mjs` and the existing strategy script still pass.
- [ ] **Step 5: commit** `evolve(7): web: the Population card (pool, lineage, last draw)`.

