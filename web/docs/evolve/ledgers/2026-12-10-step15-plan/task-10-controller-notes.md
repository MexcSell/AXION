# Task 10: controller additions (binding, on top of task-10-brief.md)

These come from rulings in progress.md made while Tasks 2–9 were reviewed. They extend Task 10's scope.

1. **R9, claimed requests.** The mission CLI `step-state` also returns requests in state `claimed` (id, fn, claimedAt; no free text).
   On each tick, any request claimed more than 1 hour ago is refused with the fixed reason
   "the runner restarted while serving it". Test: a request claimed 61 min ago is refused; one claimed 59 min ago is left.
   A DB test in server/test/ for the CLI change (controller runs it; you cannot).

2. **Read-only `step-events` CLI command** (server/src/cli/evolve-missions.ts) plus an effects wrapper (effects.ts) and a host
   type in evolve/runner/stepcli.ts. Input: step number, optional kind (function name), optional since (ISO). Output: the
   events' id, kind, outcome, at, actor and summary (summaries are already aggregates; no text bodies). Capped at 500 rows,
   newest first. Fixed refusal words like the other step commands. DB test for it.
   Then:
   - F4 (evolve/runner/steps/f4-review.ts): the per-UTC-day model-review cap counts F4 model-review events of today from
     `step-events`, and keeps the local ledger as a second floor: used = max(events, ledger). If `step-events` fails, the
     cap fails closed (refuse, exit 1).
   - F6 (evolve/runner/steps/f6-release.ts): in live mode, `--since` defaults to the step's first event time from
     `step-events` (the flag still overrides).

3. **F2 is CLI-only (design §8 I7).** A stored request for F2 is refused by the tick with a fixed reason
   ("F2 runs from the command line only"); nothing runs.

4. **Stub loop.** Already removed by the controller at merge; nothing to do.

5. **Separation test** also covers the F3 event summary (counts, never a `rates` array) and F5's summary keys (incl. `changed`).
