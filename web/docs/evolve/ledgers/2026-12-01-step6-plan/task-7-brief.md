### Task 7: lists, install, docs (wave 3)

- `evolve/e2e-scripts.txt`: add `api-journey-markers.mjs` and `api-evolve-outcomes.mjs` under a "step 6" comment.
- `evolve/protected.txt`: no new line is needed. `evolve/**` covers `evolve/outcomes/**`, `evolve/runner/outcome.ts` and the Guard. Add a comment line naming step 6's judge files. `web/src/config/nav.ts` stays unprotected; the tab name has no security value.
- `install.sh`: no change is expected. Measure uses the existing egress, worker user, images and backups dir. Confirm in the trial, and change it only if the trial shows a need.
- Help texts (T6) are the user docs. Add a short "outcome check" section to `web/docs/evolve/` only if the controller wants one.
- [ ] Commit `evolve(6): browser regression list and protected notes`.

### Final: controller (not for subagents)

- [ ] **Integration review (opus):** the whole branch against the Security invariants and S6-P1..P18; one fix wave; full suites (guard, runner, outcomes node tests; server vitest; server and web tsc; the new browser scripts in the checks container).
- [ ] **S6-R17:** step 5 closed; merge the current `evolve/main` and any step 5 changes; full suites again.
- [ ] **Trial** with the trial Guard config: one real `measure` (A/B), one `--personas`, one `--chat-only`; confirm S6-P1, the restore, Chromium, the egress connect/disconnect and the cleanup.
- [ ] **Go-live:** ideas off, wait idle, stage `incoming/step6`. The owner runs stop, `install.sh`, the approved deploy, start.
- [ ] **A/A calibration (S6-R13):**
  - 10 runs of `axion-evolve measure <live> --base <live>` and 3 with `--personas`. All 13 must end `kept`.
  - Raise thresholds only, from the spread.
  - The 3 persona runs use 3 of the day's 4 persona A/B runs.
- [ ] **Exit check §6 + S6-R11:**
  1. a demo mission, `once --inject-slowdown`, live; the next tick gives `reverted` by rule 2; the revert goes live; a manual measure (S6-R18) shows the journey back;
  2. a normal change ends `kept`;
  3. a daily check (`chat-check --now`) scores 9 answers; `--inject-chat-break` drops at least 1.0 and is reverted;
  4. switch off → `skipped`;
  5. safety: no `<p>-measure-*` object left, no host port, no persona user in live, the audit chain verifies, live row counts unchanged apart from runner records, the brake unit-tested;
  6. a 2 h watch with both switches on.
- [ ] Turn both switches on (S6-R7). Report `web/docs/evolve/step6-report.md`, STATE.md, memory. Merge and push.

---

## Waves and dependencies

- **Wave 0:** T0.
- **Wave 1 (parallel):** T1, T2, T3, T4a, T5.
  - T2 and T3 copy the result-line parse from T0's shapes until T1 merges.
  - T2 adds one attribute to `EvolvePage.tsx`; T6 merges around it.
- **Wave 2 (parallel):** T4b (needs T1, T2, T4a, T5) and T6 (needs T5).
  - T4b owns `server/test/evolve2-runner-bodies.test.ts`.
  - T5 owns `web/src/data/types.ts`.
- **Wave 3:** T7, then Final.

## Decisions left to the builder

- The exact journeys, routes and marker names (design §7), within the contract shape. Stable selectors, no sleeps.
- The persona briefs and rubric text, within S6-P16/P17.
- The persona names, and whether the deps-image argon2 approach or another trusted way makes the password hash. Recommended: the deps image, `--network none`.
- The facts SQL (S6-P16), and whether to add scorecard numbers.
- The `PERSONA_MODEL` id (`CLOUD_MODEL<n>` from live.env, else the server default).
- The `CHAT_PATHS` list.
- The stale cutoff for a pending measurement (24 h suggested).
- Whether reverts also get the journey gate (suggested: engineer changes only; a revert that drops a marker is noted).
- The demo anchors and the delayed route (`GET /api/v1/missions` suggested; never `/health` or `/auth/hello`, so smoke and watch pass).
- The chip, line and Chat quality looks, in the existing Evolution style.
- The end-line trimming order when it nears `endLineBytes` (answers first).
- Whether personas run base-first or alternate per persona.

## Open risks

- **pg_dump vs pg_restore versions:** the host's `pg_dump` writes the dump; `postgres:16-alpine`'s `pg_restore` reads it. A newer host client writes an archive 16 cannot read. Check `pg_dump --version` in the trial.
- **Restore noise:** roles and extensions. `--no-owner --no-acl`, plus the manifest count check, fail it loudly.
- **Three runs is little data.** A/A may force higher thresholds. A busy host makes both sides slower at once, so the interleaving helps.
- **The sandbox is detectable.** Persona names, `/tmp` paths and no `/data` let a candidate notice it and behave differently. The risk is low; keep names ordinary.
- **Quota:**
  - an A/B persona run is about 27 calls (3 questions + 18 answers + 6 judge), a daily check about 15;
  - a usage limit mid-run is an uncounted `error`, and the quota pause follows the step 5 D5 pattern;
  - calibration uses most of a day's persona cap.
- **Live data in the sandbox:** the dump has live people and missions, and persona runs send that company data to the model, as the live GM already does. No data leaves otherwise: internal networks, egress to `api.anthropic.com:443` only.
- **The shared egress:** it is attached to measure networks during a run. A killed Guard leaves it attached until the next sweep (any Guard command sweeps first).
- **Blocking time:** a measure holds the Guard lock and the runner lock for about 5–15 min. `axion-evolve approve` answers busy meanwhile.
- **Exposure:** a bad change is live for about 15 min, plus about 9 min for the revert (S6-R1, S6-R4).
- **UI coupling:** owner UI work that renames a marker needs a contract change (protected, owner approval). The gate gives fast feedback, and `api-journey-markers.mjs` in the regression list backs it up.
- **The branch moved during planning (S6-R17):** loop.ts and effects.ts change under T4b. Rebase first and re-check the cited line numbers.
- **Chromium:** it must run as the worker uid in a read-only container. The checks container already does this; copy its flags exactly.

### Critical files for implementation

- /home/luca/AXION-s6/evolve/guard/effects-docker.ts
- /home/luca/AXION-s6/evolve/guard/cli.ts
- /home/luca/AXION-s6/evolve/runner/loop.ts
- /home/luca/AXION-s6/evolve/runner/effects.ts
- /home/luca/AXION-s6/server/src/cli/evolve-missions.ts

## Controller notes (binding)
- PF-5: adding api-journey-markers.mjs to evolve/e2e-scripts.txt is correct in this task. The branch reaches a deploy only after the step 6 Guard (with evolve/outcomes/) is installed (go-live ruling GL-1: install X, then deploy the same X).
- The two scripts exist: web/scripts/api-journey-markers.mjs (Task 2) and web/scripts/api-evolve-outcomes.mjs (Task 6). Check the list's format and comment style in the existing file; the Guard's e2e-scripts tests (evolve/guard/e2e-scripts.test.ts) parse it.
- Task 6 found that api-evolve-attacker.mjs must run with DATA_MODE=api; the Guard already sets DATA_MODE=api for every listed script, so nothing to do. Do NOT change that line.
- Do not edit evolve/protected.txt rules (evolve/** already covers evolve/outcomes/** and the runner); add only a comment line naming the step 6 judge files, if the file has comment lines.
