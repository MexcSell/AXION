### Task 2: the mission CLI commands and their runner wrappers (S15-R1, R2, R11); after Task 1

**Files:**
- Modify:
  - `server/src/cli/evolve-missions.ts` (commands, `COMMANDS`, `readsStdin`, header doc; `config` also answers `steps: true`);
  - `evolve/runner/effects.ts` (the `MissionCli` wrappers);
  - `evolve/runner/bench.ts` (`benchStart` takes an optional `step: { number; rulesSha256; batch }`).
- Tests:
  - `server/test/evolve15-step-cli.test.ts` (controller runs);
  - `evolve/runner/effects.test.ts`.

**Interfaces:**
- Consumes: Task 1's tables and the contract.
- Produces (CLI, JSON on stdin and stdout like the existing commands):
  - `step-state` → `{step: {number, state, title, designMd, designState, golive} | null, rules: {version, rules, sha256, codePins} | null, requests: [...pending]}`,
    for the newest step that is not closed or abandoned;
  - `step-create {number, title, goal, designMd}`;
  - `step-freeze {number, rules, codePins, by?}` (default by: `firstAdmin`);
  - `step-publish {number, designMd}`;
  - `step-golive {number, gitDir, incomingRef}` (CLI only; no route sets it);
  - `step-event {number, fn, actor, summary, textMd}` (the summary shape as in the contract; refused otherwise);
  - `step-request {id, state: 'claimed'|'done'|'refused', reason?}`;
  - `step-train-runs {base, n}` → `{runs: [{id, purpose, strategyVersion, engineerSeconds, solved: number[]}]}`: the first n
    runs on the base with split train, state done and a full result count, oldest first. `solved` is in one fixed task order,
    the same for every run, and the ids are never returned;
  - `step-requests-text {missions: string[]}` → `{texts: Record<string,string>}`, redacted with the CLI's existing redaction;
  - `step-notify {key, title, body}` → `createNotification` with `ownerOnly`, category `evolution` and route `/evolve?tab=steps`,
    deduped by an `audit_events` row with `action = 'evolve.step.notify'` and the key;
  - `bench-start` accepts the optional `step` fields and writes the three columns.

  Effects wrappers: `missions.stepState()`, `stepCreate`, `stepFreeze`, `stepPublish`, `stepGolive`, `stepEvent`, `stepRequest`,
  `stepTrainRuns`, `stepRequestsText` and `stepNotify`, typed from the contract.
- Plan ruling: stamping is done by `bench-start` in one write. The design's separate `step-run-stamp` command is not built, and
  the DB trigger is the same.

- [ ] **Step 1: Write the failing tests.**
  - CLI (test DB):
    - each command's happy path;
    - `step-event` refuses a summary holding an object, or a string over 80 characters;
    - `step-train-runs` skips raced-out, stopped and short runs and returns oldest first;
    - `step-notify` creates one notification for two calls with the same key;
    - `config` answers `steps: true`;
    - `bench-start` with a wrong hash fails.
  - Runner: each wrapper's argv and stdin. A `config` without `steps: true` makes `stepState` unused (pinned in Task 10).
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the runner effects tests and both type checks.** Expected: pass and exit 0.
- [ ] **Step 4: Commit.** `evolve(15): mission CLI step commands and runner wrappers; bench-start stamps step runs (S15-R1, R2, R11)`.

