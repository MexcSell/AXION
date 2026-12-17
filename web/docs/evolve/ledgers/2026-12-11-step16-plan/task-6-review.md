### Spec Compliance
- ✅ selectCandidate (select.ts:318-355): inputs, ranking (v6Candidate: |rate-0.5|, current set first, seededOrder), trainSize cut, simulation on both shapes (aa, rejudged), ships from powerBound on both, midNeeded 12, aggregates-only summary. Focused run: all 10 select tests pass (fixture: picked 3, confirmed 1, constant 9, +0.15 shares to 3 decimals, ships false).
- ✅ Refusal when installed version/base differs from select.currentSet (select.ts:399-407), one event, exit 1, before runs/counts are read.
- ✅ Ruling C: no f3-calibrate.ts change.
- ✅ Anti-gaming: refusal reasons are fixed texts; synthetic 9xx ids; event and text hold aggregates; scrubSummary applied.
- ❌ Pool file: select.ts:422 reads `<step dir>/tasks.json`. Design S16-R3 and the global constraints name `<step dir>/pool.json` (a version 3 task set, written by poolOf). The test fixture writes `tasks.json` too, so the test hides it. With the real pool.json, a build pool always refuses with "the pool cannot be read".
- ⚠️ "Installed bar set" is implemented as BAR_SETS[0] (select.ts:336). Numerically equal to SEQUENTIAL (set (a)), so the result is right; SEQUENTIAL is the named install bars.

### Strengths
- selectCandidate is pure; ids are injected by the caller and synthetic by default, never output.
- Good refusal ordering and tests (no reads before refusal; stepState/stepEvent call sequence asserted); the candidate file is mode 0600 and removed when the event is not stored.
- Inclusive band edges tested (1/5, 17/20, 1/6).

### Issues
Important
- select.ts:422 (and select.test.ts:138): the build pool is read from `tasks.json`; must be `pool.json` per S16-R3/R5. Fix: read `join(dir,'pool.json')` (ids of its tasks) and change the test fixture file name.

Minor
- select.ts:457-464: a stale `v6-candidate.json` from an earlier attempt survives when a later attempt does not ship (the file is only removed on a failed event store). Fix: `rm(file,{force:true})` whenever `!m.ships` before the event.
- select.ts:352 and :458: if an id is both in the pool and in the current set (reserve pool), it is in `chosen` and `kept`, so keptIds can hold a duplicate. Fix: exclude ids in cIds from `chosen`, or dedupe keptIds.
- select.ts:336: use SEQUENTIAL (the install bars) instead of BAR_SETS[0].

### Assessment
Task quality: Needs fixes. The numerical core matches the fixture and the contract, but the pool file name deviates from the design and would make the phase refuse on every real build pool, and the test masks it.
