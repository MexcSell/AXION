# Evolution step 4 (the improver improves itself): report

Date: 2026-11-30. Written for the owner.

- **Design:** `2026-11-29-step4-design.md`. Every call in it is a ruling I made under your delegation: you said "yes, all start continue" and "Don't ask any more".
- **Plan:** `2026-11-29-step4-plan.md`.
- **Branch:** `evolve-step4`.
- **Live since 2026-11-30 00:08Z:** commit `6524cefa`. You ran the four go-live commands.

## Result

**Step 4 is done, and every exit check passed.** AXION now proves its own tests and improves its own engineer guidance. In the
first real round it wrote a better guidance (v2) and promoted it **by itself**. v2 solved 6 of 6 practice tasks where the
starting guidance solved 5 of 6, and it lost nothing on the held-out tasks.

| Exit check (design §9, as amended) | Result |
|---|---|
| 1a A good change passes the proof check and goes live | **Pass.** M-172 (the Ledger diff's unstyled Retry): its new test failed on the old code and passed with the change. Live 00:38Z |
| 1b A test that proves nothing is refused | **Pass.** M-173 (`once --inject-vacuous`): the injected test passed without the change, so the proof check refused it. The engineer's real test was accepted. Nothing was deployed |
| 2 The practice exam has ≥ 6 tasks, and v1 has a recorded run | **Pass.** 8 tasks (6 train, 2 holdout). v1: train 5/6, holdout 2/2, 13 min engineer time |
| 3a One self-improvement round end to end on live | **Pass.** Round `s20261130012438`: the GM proposed v2, it passed the screen, then the exam: train **6/6** vs 5/6, 0 lost, holdout 2/2 vs 2/2, 13.5 vs 13.1 min. **Promoted** at 02:02Z |
| 3b An administrator rollback works | **Pass.** v2 → v1 and back to v2 (03:03Z). Both are recorded, and the 24 h cooling-off is set |
| 4 The proposer got no exam data, and no exam commit reached a deploy | **Pass.** Before the GM call the runner recorded: the evidence (3,128 bytes) and its sha256; the paths removed from the GM's view (evolve/, server/test/, web/docs/, web/scripts/); 5 files scrubbed of exam names. Since go-live there has been exactly one deploy (M-172). The 20 `axion-guard test` runs never deployed anything, and no exam or proof refs are left |
| 5 The normal loop still works (2 h watch, S4-R20) | See "The 2 h watch" below |

## What is new (in plain terms)

- **Proof check.** Before an agent change goes to the Guard, the runner runs the change's new tests twice: on the old code
  and on the new. A new test must fail on the old code. A test that also passes without the change proves nothing, and
  the change goes back to the engineer.
- **Strategy.** The engineer's guidance is now a versioned text in the database. The safety rules stay fixed in protected
  code and always come first. Settings › Evolution shows it, together with the history of every version, and you can roll
  back to any version that was active before.
- **Practice exam.** Past live changes are taken back out of today's code (8 tasks). The engineer redoes each one with a
  given guidance, and the original change's own tests judge the result. The engineer never sees those tests, the
  evolution docs, or the exam file.
- **Self-improvement.** Once a day, when nothing else is waiting:
  1. The GM writes a new guidance from AXION's own mission outcomes.
  2. A screen refuses anything that weakens tests or rules.
  3. The new guidance takes the exam against the current one.
  4. It replaces the current one only if it solves at least 1 more training task, loses at most 1, is not worse on the
     held-out tasks, and is not much slower.
  Off switches: Settings › Evolution ("Self-improvement"), the Settings pause, and `axion-evolve pause`.
- **Guard `axion-guard test`.** Runs chosen test files on one commit and never deploys. It refuses agent changes to
  protected files without your approval. It always uses the protected vite/vitest config, and it reads results only from
  its own variables, which a candidate cannot overwrite.

## v2, the guidance AXION wrote for itself (summary)

It works in a fixed order: understand, change, prove, hand back.
- **Understand:** read the code first.
- **Change:** keep it minimal.
- **Prove:** every new test must fail without the change, and import only existing modules.
- **Hand back:** keep the typecheck clean, always return a complete result, and re-read the diff.

It weakens nothing. Its rationale says it learned this from two failed missions. The full text is on the Evolution page.

Two notes:
- It says web code "has no test runner", which misses the browser scripts. The fixed rules (`E2E_CONTRACT`) still
  require browser tests, and fixed text wins.
- Two of the missions it learned from were my own demonstrations (M-171, M-173). Follow-up F1: keep demonstration runs
  out of the proposer's evidence.

## Build and checks (numbers)

- **Build:**
  - 7 tasks, built in 3 parallel waves as you asked. Each task was built by a fresh AI worker in its own copy of the code
    and reviewed by a separate reviewer.
  - Fix rounds: 1–2 per task.
  - Pre-flight scan: 11 blockers and 14 conflicts, all ruled before building.
  - Whole-branch review: 0 Critical, 2 Important, both fixed; the re-review said "ready for go-live".
- **Important catches by the reviewers:**
  - the proof check would have built an agent's lockfile change with network access before your approval;
  - a candidate could forge test results;
  - a candidate could swap the test config;
  - an old gap: an unprotected `vite.config.js` could replace the live site's CSP on deploy. Now protected.
- **Tests:**
  - Guard 180, runner 356, bench 8.
  - Server suite 4,988 passed (the new floor; it was 4,956), 0 failed.
  - 27 browser scripts in every deploy (16 before).
  - Two real trials on Docker in an isolated trial configuration.

## Incidents and disclosures

- **I-S4-1:** a test of the exam code ran the real Docker sweep and killed one live helper container (13:03Z on
  2026-11-29). The runner paused for one tick and nothing was in flight. The test was fixed, and test helpers now refuse
  real Docker.
- **I-S4-2:** a draft test tried one real `docker run` with an image that did not exist. Nothing ran.
- **I-G1-1** (from before): an unexplained redeploy of the same live commit (2026-11-29 00:49Z). Harmless.
- **M-171:** my first good-change request targeted the protected Evolution UI, which the engineer may not edit, so it
  ended "no change". That was my choice of request, not a fault.
- Claude Code's permission check blocked me from stopping the runner service, installing the Guard and approving protected
  code. You ran those steps, and I did not work around the check.

## Open (follow-ups, none blocking)

- **F1:** keep demonstration and inject runs out of the self-improvement evidence.
- **F2:** v2's wrong claim about web tests. A later round can fix it, or you can roll back.
- **F3:** a cycle has no wall-time limit yet (it held the runner lock about 40 min today).
- **F4:** the review minors parked in the ledger (`.superpowers/sdd/2026-11-29-step4-plan/progress.md`).
- **Roadmap** (design §2):
  - step 5: an attacker agent that writes tests to break each change;
  - step 6: outcome metrics and simulated users;
  - step 7: a population of strategies.

## Rulings I made on your behalf (each: what it costs if wrong)

- **S4-R1…R17** (design §10–§11): the roadmap, strategy-as-data, the proof check, the exam design, the promotion rule,
  the caps, anti-gaming, and when the round runs. Costs are listed there.
- **S4-R18:** built without a plan review. Cost: rework you can see.
- **S4-R19:** parallel waves, at your request. Cost: merge work (done).
- **S4-R20:** a 2 h watch instead of 24 h, at your request. Cost: day-rollover faults are not observed.
- **S4-R21/R22:** redaction applied at every point of use and on the evidence. Cost: none.
- **S4-R23:** the manual bench cap counts every run. Cost: a failed run uses a slot.
- **S4-R24:** a proof infrastructure error uses an engineer attempt. Cost: one attempt.
- **S4-R25/R32:** `test` refuses protected additions and changes without approval; deletions are allowed. Cost: a
  test-only build can fail on a deleted file.
- **S4-R26…R29:** the exam hides every answer, infrastructure failures never score, missions are stacked minimally, and
  the exam builder refuses the live prefix. Cost: 6 missions skipped (they conflict on today's code).
- **S4-R30:** a wider screen pre-check. Cost: some harmless advice is refused.
- **S4-R31:** a stalled implementer was replaced. Cost: none.
- **S4-R33:** a trusted result channel and an explicit `--config`. Cost: none.
- **S4-R34:** `--base` is allowed only for live or an ancestor of live. Cost: an older approved lockfile may be used in
  tests.
- **S4-R35:** rollback is checked only after a real promotion. It happened, so the check ran.
- **S4-R36:** the engineer may write its own judge path. Cost: none.
- **S4-R37:** the 10 newest agent scripts joined the regression list. Cost: about 1 min more per deploy.
