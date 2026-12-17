# Task 4 review (67653333..bc95cc17)

### Spec Compliance
- ✅ Spec compliant. Every file in the brief's list is touched and every listed test case exists.
  - `poolOf`: 9xx fixture, all train, base set, duplicate id refused.
  - `--qualified-only` writes no tasks file (judge faked).
  - Pinned build step starts a `pool` run.
  - Unpinned build step starts nothing.
  - A changed file gives `refused: 'pool'`.
  - `batchStatus`: done, capped with `unscreened`, daily-cap wait, stop-limit wait.
  - `resolvePool` on a build pool reads pool.json.
- Controller rulings are followed: `poolFileSha256` is the sha of pool.json's bytes, and `poolSha256` is the sha of the sorted ids joined by "\n".
- PINNED is not edited (the brief lists six entries). This matches Ruling B in progress.md:35, which moves them to Task 8, so it is not a deviation.
- `step?: number` on BenchRunOptions is replaced by the existing stamp's `step.number`. Acceptable.
- ⚠️ Cannot verify from the diff:
  - Who writes pool.json, with what ownership and atomicity (Task 5). A torn read is safe (it gives a `pool` refusal), but the runner user must be able to read the 0600 file in the mode-700 step directory.
  - Task 8's use of `batchStatus` (rules argument must be the stored version; extra 4th `o` argument).
  - Whether `runnerPaths().root` is the /srv/axion-evolve root in production. It is consistent with the existing `<root>/steps` usage in screen.ts.

### Strengths
- The pool sha is checked twice per chunk.
  - screen.ts `readStepPool` runs on every read: rules hash, then code pins, then the pool file's sha against `poolFileSha256` (via `resolveBuildPool`), then version 3, base and train-only.
  - `runBench` re-checks the sha in the same single `fx.stepPool` read that supplies the tasks. A file swapped between check and run starts nothing. The test covers it, and the implementer's mutation check shows it bites.
- The unpinned case is silent before any hash, pin, pool or count read, and a schema 2 step can no longer reach step 14's reserve path.
- Refusal ordering is correct: no pool read before the rules hash and pins agree, and no count read on a refusal.
- `effects.stepPool` hashes and parses the same bytes, and every failure text is fixed.
- All new error texts are fixed.
  - `poolOf` and the `--pool` CLI never echo content.
  - The CLI prints counts only.
  - Tests assert that no id appears in messages, logs, history lines or events (`noIds`).
  - Fixture ids are 9xx.
- `stepView` is shared by the state and `batchStatus`, and step 15 behaviour is unchanged (the existing step 15 tests pass untouched).
- `batchStatus` is read-only. Its precedence is sensible: refused, then busy, then done, then capped, then daily-cap, then stop-limit. The stop limit uses the same counters as the screening step.

### Issues
1. Minor, screen.ts `step()` (the `if (state.poolFile !== undefined) pool = ...` line and `source: pool ? 'pool' : 'reserve'`).
   - The choice of the `pool` source is derived from the presence of `poolFile` in the state, not from the rules being a build pool.
   - Today a build state always carries it (an unpinned build is `off`, and a pinned one sets it). If that invariant ever broke, a build step would silently fall to `source: 'reserve'`, which is the step 14 path the design forbids.
   - Fix: derive from the rules (`g.build !== null`), or throw or refuse when a build step has no `poolFile`.
2. Minor, screen.ts `step()`.
   - `pool.fileSha256` is passed from what was read (`state.poolFile`), not from the rules' `poolFileSha256`.
   - It equals the pin only because `readStepPool` already compared them. The `runBench` check is then only a TOCTOU guard, not an independent check of the pin.
   - Fix: pass `g.build.poolFileSha256` (carry the pin in the state).
3. Minor, screen.ts `governingStep`.
   - A schema 2 rules object that parses in neither form now throws out of `screeningStep` (selfimprove.ts:855, no catch) instead of answering `off`.
   - It is the same contract as schema 1 ("rules that do not parse throw"), and stored rules are server-validated, so the risk is low.
   - The first (frozen-form) error is swallowed and the pinned-form error is thrown.
4. Minor, screen.ts.
   - `stepView` and `readStepPool` use `(g.rules as {pool:{benchBase}})` casts.
   - A build pool is validated twice (`resolveBuildPool` then `parseTaskSet`, version and base checked twice).
   - A discriminated helper would be cleaner.
5. Minor, `resolvePool` and `checkPool` take `root` meaning the installed tree for a reserve pool but the runner root for a build pool. screen.ts bypasses this through `fx.stepPool`. The two readers share one checker, so they agree, but the dual meaning of `root` is a trap for Task 6 and Task 7 callers.
6. Minor, process.
   - Tests were written in the same pass as the implementation, not first (the brief's Step 1). The mutation checks mitigate this.
   - Task 1's test was rewritten. Its assertion `want === 'off' ? state.kind : state.kind === 'step' ? ... : ...` is hard to read; split it into two assertions.
7. Minor, build-tasks.ts parseArgs.
   - `--qualified-only` is stripped from argv wherever it appears, even as an option's value. This is harmless.
   - `--out` is accepted and silently ignored. The report notes this.

### Assessment
**Spec compliance:** ✅
**Task quality:** Approved
**Reasoning:** The pool-sha checks, the refusal paths and the silent unpinned path are correct and tested. Nothing lets screening spend budget on an unpinned or altered pool, and the anti-gaming rules are respected. The remaining items are minor hardening and readability points.
