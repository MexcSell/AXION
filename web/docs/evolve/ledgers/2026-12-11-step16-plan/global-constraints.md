## Global Constraints

- **Anti-gaming** (binding, unchanged from step 15):
  - No task id, task text, check name, per-task result or rate in any reason, CLI line, page, event, new log line, test name,
    comment, commit message or committed doc.
  - Tests use synthetic fixtures with 9xx ids (`T-901` and up).
  - Error texts never quote a file's content or an id. Never print the contents of `evolve/bench/*.json` or of a step directory
    file.
  - Events and pages carry aggregates only.
- **Boundary:**
  - No web route, and no request a route stores, reaches a shell, a git ref name or a path with free text.
  - Request parameters are fixed words from the contract, integers and 40-hex shas.
  - The site never files F2 with parameters: the plan files it and Retry files the next attempt, both from the frozen rules.
  - Stop, retry, close, abandon and freeze are owner-only (`requireFirstAdmin`).
- **Migrations are expand-only (C3):** new columns are nullable; CHECKs only widen; new triggers and indexes. The step 15 image
  (b321fbc8 and later) must keep running on schema 76.
- **Step 15 compatibility:**
  - Schema 1 rules still parse.
  - Step 15's frozen rules (fixture `evolve/runner/steps/fixtures/step15-rules.json`, copied from
    `/home/luca/AXION-s15/.superpowers/step15-rules.json` by the controller) still hash to
    `72c9cbc6c54c51836b0f1c5301e59675918d1a56b4f03eba5010f2c1b7ae74c8` in the contract, in `evolve/runner/stepcli.ts` and in
    `web/src/features/evolution/stepHash.ts`.
- **Phases** (fixed order): `build`, `batchA`, `batchB`, `select`, `report`.
  - Plan marks: `start`, `done`, `failed`, `ready`.
  - Attempts: 1 to 3.
  - `waitingOn` values: `runner`, `owner-freeze`, `owner-retry`, `owner-close`, `controller`.
- **Paths:**
  - trial root `/var/lib/axion-trial/<n>`, Guard prefix `axion-t<n>t`;
  - step directory `/srv/axion-evolve/steps/<n>/`, mode 700, files 0600;
  - pool file `<step dir>/pool.json`;
  - heartbeat `<step dir>/f2.heartbeat`;
  - unit name `axion-step<n>-f2-<attempt>`;
  - repository id file `/srv/axion-evolve/github-repo`, one line `owner/name`.
- **Limits:**
  - heartbeat every 60 s, stale after 15 min;
  - one build unit on the host at a time;
  - at most 2 build starts per step per UTC day;
  - `maxCandidates` 1 to 400;
  - mission numbers 1 to 999999.
- **Process:**
  - No commits to `main`, and never touch `/srv/axion-evolve/*`, `/var/lib/axion-trial/*`, systemd or any live database.
  - Tests fake `proc`, `systemd-run` and `systemctl`.
  - No server DB tests by implementers: they write the tests, and the controller runs them.
  - No subagents of your own. Report to the file the controller names.
  - Commit by path only, because other implementers work in the same tree.

