### Task 10: the rehearsal, the separation, and the left-over hardening (S16-R9; S16-R10 items 1, 2, 3; exit checks 1, 2); after Task 8

**Files:**
- Create:
  - `evolve/runner/steps/rehearse.ts` (a test-stack driver);
  - `web/scripts/api-evolve-step-rehearsal.mjs`.
- Modify:
  - `evolve/runner/steps/separation.test.ts`;
  - the step 15 race tests (item 3);
  - the comments citing "R6" (item 1);
  - the metric-guard freeze text (item 2: `grep -rn "freeze" server/src/evolve-loop web/src/features/evolution | grep -i metric`).

**Interfaces:**
- **`rehearse.ts`** runs `planTick` in a loop against the e2e database, through the real mission CLI. It uses fake bench
  results (fixed 9xx counts) and a fake build unit that writes a 9xx `pool.json` and the end event. It is never installed:
  `evolve/install.sh` excludes it, or it refuses `AXION_GUARD_ROOT` = `/srv/axion-evolve`.
- **The rehearsal script:**
  - creates and freezes a build-pool step through the site;
  - starts `rehearse.ts`;
  - watches the phase map reach `ready` with no CLI call of its own;
  - then forces one failure (a fake unit that dies), presses Retry, and finally Abandons a second step during its build.
- [ ] **Step 1: Separation.** The 9xx fixture goes through every new writer: plan marks, the pin event, F2's end event, the
  select summary and the F6 result. Nothing survives. The pinned table lists of the signals, evidence and idea queries are
  unchanged.
- [ ] **Step 2: Items 1 to 3.** The race tests wait on a condition with a 5 s ceiling.
- [ ] **Step 3: Implement the rehearsal.** Run it on the e2e stack. Expected: every check PASS.
- [ ] **Step 4: Commit.** `evolve(16): whole-step rehearsal on the test stack, separation for the new writers, step 15 left-overs (S16-R9, R10)`.

## After the tasks (controller)

1. **Reviews and suites:**
   - a whole-branch review and its fix wave;
   - the full suites (runner, bench, Guard, outcomes and egress, server vitest with `--maxWorkers=4`, both type checks);
   - the Evolution browser scripts and the rehearsal.
2. **Go-live 1:**
   - merge the read agent commits;
   - run F4's scope report on them;
   - run the pre-checks, stage `evolve-step16`, and hand over the golive line;
   - record `golive --git-dir /home/luca/AXION-s16/.git`.
3. **After go-live 1:**
   - `axion-evolve step create --number 16 …` with this design;
   - freeze with the S16-R12 rules (`missionTo` = the newest went-live mission that is an ancestor of go-live 1's commit), as
     the owner's delegate.
   - **From then on, no `axion-evolve step` command on step 16** until it is `ready` (exit check 4). Watching is allowed:
     `step status`, logs and the site.
4. **At `ready`:**
   - the report, with the exit-check evidence;
   - `step close`;
   - F6 `release` for 1.13.0 (step 16's code) from the command line;
   - VERSION.md and README.md;
   - push, tag and the GitHub release.
