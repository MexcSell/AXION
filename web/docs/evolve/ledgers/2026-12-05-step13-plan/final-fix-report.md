# Step 13 final fix wave

Changes (one commit on evolve-step13):
1. web/src/features/evolution/StrategyPanel.tsx `scoreOf`: the run fallback is limited to FULL_SET_PURPOSES (imported from @contracts, as Population.tsx already does a runtime import). Test: web/scripts/api-evolve-strategy.mjs check 2c (stubbed strategy without bench, newest done train run is a screen run 3/6, older cycle run 5/9: row shows 5/9, not 3/6). Not run (controller runs it).
2. server/src/evolve-loop/store.ts `listBenchRuns`: results null for a train screen run, its results are not queried. Test: server/test/evolve13-screen.test.ts (screen and holdout null, cycle results unchanged). Not run (no DB env; controller runs it). BenchRunDto.results already `| null`.
3. evolve/runner/selfimprove.ts: GENERIC_DATA_ATTRS (with its comment) moved above Forbidden's doc comment; no behaviour change.

Checks:
- server `npx tsc --noEmit -p .`: exit 0, clean
- web `npx tsc --noEmit -p .`: exit 0, clean
- evolve/runner `node --test --experimental-strip-types selfimprove.test.ts`: 140 pass, 0 fail
- node --check web/scripts/api-evolve-strategy.mjs: ok
