# Evolution step 5: the attacker (design)

Date: 2026-11-30. Written for the owner and for the builders.

Status: **decided by the controller under the owner's delegation.** The owner asked for "all" four ideas of the roadmap
(step 4 design §2), said "Don't ask any more", and said "continue" after step 4.1. Every call here is the controller's
ruling, not the owner's choice.

## 1. Why

Since step 4, every agent change must prove its own tests: a new test has to fail without the change and pass with it.
That proves the test checks *something*. It does not prove the change is *right*:

- the engineer writes both the change and the test, so both can share the same blind spot;
- in step 3 the review found 11 of 15 agent tests could not pass as the Guard runs them;
- the reviewer reads the diff but never runs anything.

The attacker is a second agent whose only job is to **break** the change. It writes tests that target the change's weak
spots: edge cases the mission implies, failure paths, and inputs the engineer did not try. Each attack test runs against
the candidate.

- An attack that fails on the candidate is a possible defect.
- A referee decides whether that failure is real.
- A real defect sends the change back to the engineer, with the failing attack as feedback.

## 2. Goals, non-goals, anti-goals

**Goals**

- **A1, attack:** after the reviewer approves and the proof check passes, an attacker run writes 1–3 attack tests for the
  change.
- **A2, run:** the attack tests run on the candidate through `axion-guard test` (step 4).
- **A3, referee:** every attack test that fails on the candidate goes to a referee model call, which decides `defect` or
  `invalid`. The referee sees the mission, the diff, the attack test and its failure output.
- **A4, send back:** a `defect` sends the change back to the engineer as the next attempt, with the attack test path, the
  failure output and the referee's reason as feedback. This counts toward the 3 attempts.
- **A5, record:** every attack is recorded on the change and shown on the Evolution page: survived, defect found, or
  invalid. A Settings switch "Attacker" turns it on or off.

**Non-goals (step 5)**

- Attack tests are **not** added to the change or to the repo. They are thrown away after the run.
- No full mutation testing (design S4-R3 deferred it; the attacker replaces it).
- The attacker never runs in bench runs (the practice exam stays comparable to step 4).

**Anti-goals**

- **A blocking attacker.** An attacker that sends back good changes on invalid tests would stall the loop. The referee and
  the limits below exist for this.
- **A new way in.** Attack tests are agent-written code. They run only in the checks container, like every agent test,
  and never reach a deploy.
- **Quota burn.** One attack per attempt, with tight caps.

## 3. Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. An attacker agent writes tests; a referee judges each failure** | Finds real, behaviour-level defects in the mission's own terms. Costs one Workshop run and one checks run per attempt, plus a referee call per failure | **Chosen (S5-R1)** |
| B. Mechanical mutation testing (mutate the changed lines, the change's tests must kill each mutant) | No model, deterministic. But it tests the tests, not the change, and it is slow (one checks run per mutant) and noisy for UI code | Rejected for step 5 |
| C. The reviewer runs the tests itself | Merges two roles; the reviewer has no tools by design | Rejected |

**Why a referee (S5-R2):** an attacker rewarded for failures will write wrong expectations. Without a judge, every
invalid attack would send back a good change. Running the attack on the base tree does not settle it either, because
most attacks target new behaviour, which fails on the base anyway. So a separate model call with no tools decides. It
uses the same Claude 1 account and the reviewer's container settings.

## 4. Design

### 4.1 Where it runs

- **Order, per attempt:** engineer → gates → typecheck → reviewer → **proof check** → **attack** → (hold, or the Guard).
- **Skipped for:**
  - reverts;
  - `--inject-*` demo runs;
  - test-only changes (no product files);
  - changes with protected hits before the owner's approval. For those, the attack runs in `approve` after the proof,
    like the proof (S4-R25).
- **When the Attacker switch is off,** the step is skipped and recorded as `skipped`.

### 4.2 The attacker run

- **Container and tree:** a Workshop container (the engineer's image, network, user and token) on a fresh copy of the
  **candidate** tree.
- **Tools:** Read, Glob and Grep everywhere. Write is allowed only for **new** files matching
  `web/scripts/attack-<mission>-<n>.mjs` or `server/test/attack-<mission>-<n>.test.ts`, n = 1–3. Edit is denied
  everywhere. The runner enforces this after the run as well: any other changed file voids the attack (`invalid run`).
- **Prompt (fixed, no strategy text):** it holds the mission, the diff (bounded), the change's own test paths, the
  browser-script contract (`E2E_CONTRACT`) and the server test conventions. The task: "write up to 3 tests that would
  fail if this change is wrong or incomplete in ways the mission implies. Do not retest what the change's own tests
  already check. Every test must pass on a correct implementation."
- **Caps (S5-R3):** 10 min wall time and at most 3 files. Each attack test runs alone, with the same name rules as other
  tests.
- **Gates on attack files:** the secret scan and the static flags (network, eval, env reads, file writes). A flagged file
  is dropped (`invalid`) and never run.

### 4.3 Running the attacks

- **Attack commit:** the candidate commit plus the attack files, built in repo.git like the proof's base-plus-tests
  commit, on ref `incoming/evolve-attack-<mission>-a<n>`. The ref is deleted after use and swept at start.
- **Run:** `axion-guard test <attack sha> --scripts … --server-tests …` (step 4). Results come from the Guard's history
  `test` end event, as for the proof.
- **Mapping:**
  - **passes** → survived;
  - **fails** → to the referee;
  - Guard **busy** → wait in place;
  - **build** failure → the attack files broke the build → `invalid run` (the attacker cannot break a build by adding a
    test file unless the test file is wrong);
  - any other **error** → the attack is recorded `error`, and the change proceeds. An infrastructure fault must not block
    a good change (S5-R4).

### 4.4 The referee

- **One call per failing attack:** no tools, no mount. It reads the mission, the diff, the attack test and its failure
  output (bounded, redacted), and answers `{verdict: 'defect' | 'invalid', reason}`.
- **The rule given to it:** "defect only if a correct implementation of this mission, as written, would make the test
  pass, and this change does not. invalid if the test expects something the mission does not ask for, depends on
  unrelated behaviour, or is broken."
- **Anything but a clear `defect`** (unparsable output, a timeout, an error) counts as `invalid`. A failure to judge never
  blocks a change (S5-R4).

### 4.5 Outcome

- **Defect:** the change goes back to the engineer as the next attempt, with this feedback: "An attack test found a
  defect: <path>. Failure: <output tail>. Referee: <reason>." The attack test's content is included so the engineer can
  see the case.
  - The next attempt is attacked again (a fresh attack).
  - On the last attempt, a defect ends the change failed.
- **No defect:** the change proceeds (hold or Guard).
- **Record, per attempt:**
  - the runner-history event `attack`: files, per-file result, referee verdicts, outcome
    `survived|defect|invalid|error|skipped`;
  - the mission's evolve record gets `attack: {outcome, found, invalid}`;
  - `evolve_changes` gets `attack_outcome`.

### 4.6 Settings and UI

- **Settings › Evolution:** an "Attacker" switch, `attacker_enabled`, default **off** until the exit check, then on.
- **The Evolution page scorecard** gets a line "Attacks: N survived · M defects found · K invalid" for the last 7 days.
  The Changes tab shows each change's attack outcome chip.
- **CLI:** `axion-evolve attacker --on|--off`.

## 5. Limits and cost (S5-R3)

- **Per attempt:** one attacker run (≤ 10 min, usually 2–4), one `axion-guard test` (a full image build, about 4–6 min),
  and at most 3 referee calls (≤ 2 min each).
- **Time:** about 8–12 min more per change, outside the 45-min wall cap, like the Guard and proof time.
- **Invalid-rate brake:** if the last 10 attack runs had more than 6 `invalid` or `error` outcomes, the runner turns the
  attacker off and records why, so it cannot stall or burn quota quietly (S5-R5).

## 6. Exit check (step 5)

1. **A planted defect is found.** On live, `axion-evolve once --inject-defect` takes a real owner request. After the
   engineer, the runner plants a small, deterministic defect in the change's product code: it removes the change's last
   added non-blank line in a product file. The proof check still passes, because the change's own test does not cover
   the removed line. The attacker must find it, the referee must call it `defect`, and the change is sent back. If the
   planted line is covered by the change's own test, the proof check stops it first; the demo then reports that, and a
   second request is used.
2. **A good change survives:** a normal change with the attacker on goes live with outcome `survived` (or `invalid` with
   no send-back).
3. **The switch works:** with the Attacker off, a change records `skipped`.
4. **Safety:** no attack file reached the repo's `evolve/main` or a deploy, every attack ref is gone, and the
   invalid-rate brake is unit-tested.
5. **A 2 h watch** of the normal loop, with the attacker on.

## 7. What the builder decides

- The exact attacker prompt text, within §4.2.
- How the attack commit is built (reuse the proof's `baseWithTests` machinery).
- The scorecard query, and the chip look (follow the existing Evolution page style).
- How `--inject-defect` picks "the last added non-blank line in a product file" robustly, including skipping lines that
  would break the build (a lone `}`), so the demo is not voided as a build failure.

## 8. Rulings in this design

- **S5-R1:** an attacker agent plus a referee, not mechanical mutation. Cost: model calls per change.
- **S5-R2:** a referee judges every failing attack; anything unclear counts as invalid. Cost: some real defects are let
  through as "invalid".
- **S5-R3:** caps of 1 attack per attempt, ≤ 3 tests, 10 min, attack time outside the wall cap. Cost: about 10 min more
  per change.
- **S5-R4:** infrastructure errors and referee failures never block a change. Cost: an attack can be lost silently;
  recorded as `error`.
- **S5-R5:** an invalid-rate brake turns the attacker off by itself. Cost: the attacker can switch itself off. It is
  visible, and the owner can switch it back on.
- **S5-R6:** attack tests are thrown away, never added to the repo. Cost: a useful attack is not kept as a regression test
  (a later step can keep survived attacks).
- **S5-R7:** the Attacker is off by default until the exit check, then on.

## 9. Builder check: answers (controller rulings; they override the sections above where they differ)

- **S5-R8, failure output:** `axion-guard test` adds a `tail` to each **failing** file in its history `test` end event.
  - The tail is at most 2,000 characters from that file's own log, redacted, with control characters stripped, and labelled
    untrusted.
  - It is **text only**: pass/fail still comes from the bash exit codes over the trusted result line (S4-R33), so a forged
    log can only change the words the referee reads, never a verdict.
  - It reaches the referee inside a nonce-tagged untrusted block, and the engineer feedback as quoted data.
  - This is protected Guard work, approved at go-live.
- **S5-R9, held changes are not attacked:**
  - A change with protected hits goes to the owner without an attack, and `approve` runs no attacker. That keeps S4-R25
    intact: no agent code the owner did not see runs under the owner's approval.
  - The attack covers only changes that go live without the owner.
  - Cost: protected changes rely on the owner's own review.
- **S5-R10, `--inject-defect`:**
  - The defect is planted on attempt 1 only, and the demo **ends failed right after the attack outcome**, like
    `--inject-vacuous` ends at the proof. Nothing is ever held or deployed, and every line of the run carries the
    `injected` mark (it never reaches the self-improvement evidence, F1).
  - The demo uses a controller-filed demo mission, not a real owner request.
  - The outcome is recorded as `defect` (found, the exit-check pass) or `missed`.
- **S5-R11, one outcome per attempt:**
  - `defect` if any file was judged a defect;
  - else `survived` if at least one attack file ran and passed;
  - else `invalid` if every file was invalid (flagged, judged invalid, or the run was void);
  - else `error`.
  - The brake (S5-R5) counts attempts whose outcome is `invalid` or `error`: more than 6 in the last 10 attacked attempts
    turns the attacker off.
- **S5-R12, where it is counted (no `evolve_changes` column):**
  - Per attempt, it goes in the runner-history `attack` line and the mission's evolve record (`attack: {outcome, files,
    found, invalid}`, a JSON field: add it to `EvolvePatch` and `EVOLVE_SHAPE`).
  - The 7-day counts go in the runner status JSON (`evolve_runner_status.status` is jsonb, so no migration for them),
    extending the status schema.
  - The UI chips read the mission record.
  - The only migration is **0068**: `evolve_settings.attacker_enabled boolean not null default false` (expand-only).
