### Task 4: the screening step (S13-R2); after Tasks 1–3

**Files:**
- Create `evolve/runner/screen.ts`.
- Modify:
  - `evolve/runner/selfimprove.ts` (`populationTick`: the step after the one-off, before `rejudgeStep`; the early returns at :765 and :768; `SelfImproveOutcome` += `'screening'`);
  - `evolve/runner/oneoff.ts` (`CYCLE_PURPOSES` → include `'screen'` in the stops not counted);
  - `evolve/runner/cli.ts` (`population` line; `self-improve --now` exit mapping).
- Test: `evolve/runner/screen.test.ts`, `selfimprove.test.ts`, `cli.test.ts`.

**Interfaces:** Consumes:
- Task 1's CLI shape, Task 2's `source`, `benchReserve`, `benchTaskCounts` and `config.screening`;
- Task 3's `loadOldSets`.

Produces:
- `SCREENING = { resultsPerTask: 3, chunkMax: 8, capMin: 200 } as const`.
- `screeningState(fx, set): Promise<{ kind: 'off' } | { kind: 'done'; base: string; k: number; n: number; seconds: number } | { kind: 'open'; base: string; chunk: string[]; k: number; n: number; seconds: number }>`. It is shared by the step and the CLI line.
- `screeningStep(fx, set): Promise<'none' | 'ran' | 'stopped' | 'error'>` (never throws).
- `screeningKnown(fx, base): 'none' | null`, a memo like `rejudgeKnown` with the same quiet window.

Rules:
- **`off`** when any of these holds:
  - `config.screening !== true`, which also logs once a day: `screening: the live image has no screening (config screening: true is missing)`;
  - `set.version !== 3`;
  - no usable reserve;
  - the reserve's base equals `set.benchBase`.
- **The counts.** `k` = Σ min(of, 3) over reserve tasks, and `n` = the reserve size.
- **The chunk.** Up to 8 reserve tasks with `of < 3`, fewest results first, ties in file order.
- **`done`** when the chunk is empty or `seconds >= 200 * 60`.
- **The step:**
  - On `off` or `done`, it records `screeningKnown` and returns `none`.
  - If `stoppedToday(h, 'screen', now) >= 2`, it logs once a day (`screening: waits for tomorrow: 2 screening runs stopped or failed today (S7-R12)`), records the memo and returns `none`.
  - Otherwise it runs `runBench` with the active strategy: `split: 'train', purpose: 'screen', source: 'reserve', tasks: chunk`.
- **In the tick:**
  - The early returns at :765 and :768 also require `screeningKnown(fx, set.benchBase) === 'none'`.
  - The cooling-off and the stop reasons still gate the step.
  - A step result other than `none` returns `{ kind: 'self-improve', outcome: 'screening', screening }`. Otherwise the re-judge and the cycles follow as today.
- **The CLI:**
  - `population` prints the fixed line only while the state is `open`, with m = round(seconds / 60).
  - `self-improve --now` exits 1 on `screening: 'error'`, else 0.

- [ ] **Step 1: failing tests (`screen.test.ts`), each with fake effects:**
  - a 34-task reserve with no counts → a chunk of the first 8 in file order;
  - counts `{of: 3}` for all but 2 tasks → a chunk of those 2;
  - seconds 12 000 → `done` and no run;
  - seconds 11 999 → a run;
  - `config` without `screening` → `off`, no CLI count read, one log a day;
  - set version 4 → `off`;
  - the reserve base equal to the set's → `off`;
  - 2 `screen` runs errored today → `none`, and a third tick starts nothing;
  - a stop for a claimable mission does not count;
  - `stopped` and `error` runs come back from runBench as the step's result.
- [ ] **Step 2: failing tests (`selfimprove.test.ts`):**
  - Order: one-off due → one-off first; screening open → screening before re-judge and cycle; screening done → the re-judge runs.
  - The day's cycles used and the re-judge `none`, with screening open → screening still runs.
  - Over the weekly budget → screening still runs. Cooling-off → it does not.
  - A claimable mission → nothing starts.
- [ ] **Step 3: failing tests (`cli.test.ts`):**
  - `population` prints `screening: 5 of 102 task results on 5630c7c9dd89 (17 of 200 engineer-minutes)` for a fixture in that state, and no line when done;
  - `self-improve --now` exits 1 for `screening: 'error'`.
- [ ] **Step 4:** run the tests and see them fail. **Step 5:** implement. **Step 6:** the full runner suite passes.
- [ ] **Step 7: commit by path.** Message: `evolve(13): S13-R2 screening: chunks of the reserve in the idle tick, its cap, daily limit, capability flag and population line`

