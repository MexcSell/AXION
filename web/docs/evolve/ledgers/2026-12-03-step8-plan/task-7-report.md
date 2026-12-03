# Task 7 report: the Population card and `axion-evolve population`

Status: DONE (one note: layout of the chip's runs, below).

## Implemented
- `web/src/features/evolution/Population.tsx`: `memberScore` (meanSolved/runs, else trainSolved over 1 run, else null); `saturation` now
  `{mean,total,saturated}` with `total - mean < EVOLVE_SEQUENTIAL_PASS3 - 1e-9` (StrategyPanel's dot uses `.saturated` only, unchanged);
  PoolChip shows `mean/N` one decimal (`data-mean`), the ratio bar at mean/N, `data-runs` + "k run(s)", `data-rejudged` + the reason in the
  tooltip; header `{flips} A/A flips · M {m} recorded` (title: M no longer decides); note `No child can pass: the active's mean is within 4/3 of N`
  (`data-population-saturated`). Lineage-node tooltip shows mean over runs. No CSS file touched (inline styles only).
- Layout note: "k runs" does not fit on chip line 1 at 1440 (chips are ~168 px); it is the first item of line 2, then the live counts (which
  truncate with an ellipsis as in the existing worst case; the chip tooltip has them whole). Line 1 is unchanged in size; page still fits.
- `web/src/help/pages/evolve-loop.ts`: `evolve.population` paragraph exact from the brief; the "why/how/example" parts updated (no M-decides text).
- `server/src/cli/e2e-strategy-fixture.ts`: v1 `runs 2, mean_solved 6.5` (train_solved 7; `saturated`: mean 11); v3 null runs/mean (older row) plus
  `rejudged_at` and a counts-only `rejudge_reason`; output `activeMean`, `activeRuns`.
- `evolve/runner/cli.ts`: `populationText`: judge line (M set/unset), pool lines `mean x.x/N over k run(s)` (older row: trainSolved over 1 run),
  `re-judged: <reason, <=120>`, `re-judge: <m.m> of 60 engineer-minutes used on this base` (bench-usage `rejudgeSeconds`; 60 = `POPULATION.rejudgeCapMin`;
  a bench-usage failure prints "not known" instead of failing); header comment and USAGE line updated.
- `web/scripts/api-evolve-population.mjs`, `evolve/runner/cli.test.ts`: checks per the brief (see below).

## Tests
- RED (cli): `node --test evolve/runner/cli.test.ts` failed on the new test against the old populationText (old `margin:`/`fitness` lines) before the edit.
  The web script edits and the implementation were written in the same pass (no separate RED run of the browser script).
- GREEN: `node --test evolve/runner/cli.test.ts` 24/24; `node --test evolve/runner/*.test.ts` 672/672.
- `./scripts/api-e2e.sh api-evolve-population.mjs`: all checks passed (v1 6.5/12 + 2 runs, v3 9.0/12 + 1 run + data-rejudged, bar at mean/N,
  `2 A/A flips · M 3 recorded`, not saturated by default, `No child can pass` with `saturated`, help has `+4/3`, no `task-N` in the Strategy
  text/tooltips, reduced motion, Retry, 1440x900 fit, wide worst case with 5 chips).
- `api-evolve-outcomes.mjs`: passes. `api-evolve-strategy.mjs`: passes when run as `./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-evolve-strategy.mjs"`;
  run by bare name it fails with 401 because that (untouched) script never sets DATA_MODE=api (pre-existing, unrelated to this task).
- `npx tsc --noEmit -p .` clean in web/ and server/.

## Files
web/src/features/evolution/Population.tsx, web/src/help/pages/evolve-loop.ts, web/scripts/api-evolve-population.mjs,
server/src/cli/e2e-strategy-fixture.ts, evolve/runner/cli.ts, evolve/runner/cli.test.ts

## Fix round (review finding: "k runs ·" ellipsised the live counts)
Note: the stylesheet is web/src/theme/pages/evolve.css (not under features/evolution).
- Change: the runs moved back to chip line 1 as "· k run(s)" (class `.evo-pop-runs`, `data-runs` kept), line 2 is again only the live counts
  (inline styles removed). To make room the pool zone's column is wider (`.evo-pop-body` 1.3fr -> 2fr of 2fr/1fr/.95fr) so line 1 holds
  crown, version, mean, runs, a >=14 px bar and novelty without overlap. The `memberScore` call in the lineage tooltip is hoisted to a local.
- New checks in api-evolve-population.mjs (`chipText`): for each chip, line 1 has no overflow, runs end left of the novelty, the bar is >= 12 px,
  runs are not cut and `.evo-pop-live` scrollWidth <= clientWidth. Run on the fixture and on the 5-chip wide case. (They failed first: overlap
  16 px on the active chip at 1.3fr, 5 px at 1.55fr; passed at 2fr. The earlier checks only compared textContent, which hid this.)
- Command: `cd web && ./scripts/api-e2e.sh api-evolve-population.mjs` -> all checks passed (incl. 1440x900 fit, no clipping, the wide case).
  `./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-evolve-strategy.mjs" api-evolve-outcomes.mjs` -> both all checks passed.
  `npx tsc --noEmit -p .` in web/ clean.
- Screenshot (5 chips, 1440x900): /home/luca/AXION-s6/.superpowers/sdd/2026-12-03-step8-plan/task7-card.png
