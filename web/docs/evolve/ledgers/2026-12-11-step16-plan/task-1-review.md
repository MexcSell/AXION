### Spec Compliance (✅ or ❌ with file:line; ⚠️ cannot verify)

All line numbers are source lines at e57c756a.

**Interfaces (brief "Produces")**
- ✅ `STEP_PHASES`, `STEP_PLAN_MARKS`, `STEP_WAITING_ON`, `STEP_ATTEMPTS`, `STEP_EVENT_FNS` (+`plan`) and `STEP_REQUEST_FNS` (F1..F6, `plan`, `stop`): shared/contracts/src/evolve-steps.ts:25-48.
- ✅ `STEP_PIN_FIELDS`, `StepPoolReserve`, `StepPoolBuild`, `StepRules2`, `AnyStepRules` and `StepRulesForm`: evolve-steps.ts:87-112.
  - `StepPoolReserve` (evolve-steps.ts:89) uses `Omit<…, 'poolSha256'|'poolCount'>` instead of the brief's `Omit<…, never>`. This is a correct fix: the brief's form would have kept both pins required.
- ✅ `parseStepRules(x, form = 'frozen')`: evolve-steps.ts:181, with `parseTail` at :188, `parseRules1` at :223 and `parseRules2` at :259.
- ✅ `withoutPin`: evolve-steps.ts:309.
- ✅ `StepRequestParams` with F2, the F3 select form, F6 `result`, `plan` and `stop`: evolve-steps.ts:114. The parser is at :332.
- ✅ `STEP_SUMMARY_STRING_KEYS`, enforced in `parseStepSummary`: evolve-steps.ts:399 and :408.
- ✅ `StepPhaseDto` (evolve-steps.ts:130). `StepDto` gains `draftRules`, `phases`, `waitingOn` and `attention` (evolve-steps.ts:142).

**Parse forms**
- ✅ `draft`: schema 2 with no pin field. A reserve pool comes without its two pins, a build pool without its three.
- ✅ `frozen`: schema 1 as before, or a reserve pool with exactly `poolSha256` and `poolCount`, or a build pool with no pin.
- ✅ `pinned`: a build pool with all three pins only (evolve-steps.ts:273-299).
- ✅ Schema 1 in the `draft` or `pinned` form is refused with field `schema` (evolve-steps.ts:181-185).

**Range rules**
- ✅ A build pool with `countEarlierScreen` true is refused: evolve-steps.ts:304.
- ✅ The plan is checked at evolve-steps.ts:267 and :300-302:
  - a non-empty subsequence of `STEP_PHASES`, in order, with no repeats;
  - `build` present exactly when the pool is a build pool;
  - `batchB` and `select` need `batchA`.
- ✅ Numeric and hex ranges (evolve-steps.ts:286-290 and the `currentSet` check in `parseTail`):
  - `missionFrom` ≤ `missionTo`, both 1..999999;
  - `maxCandidates` 1..400;
  - `currentSet.version` 1..1000;
  - both bases are 40-hex.
- ✅ Schema 1 keeps its original check order. The `between` hook at evolve-steps.ts:208 checks the pool's number fields at their old position.

**Brief Step 1 tests**
- ✅ All present in server/test/evolve16-contract.test.ts:
  - the fixture parses as schema 1 and hashes to 72c9cbc6;
  - the S16-R12 rules parse as `frozen`;
  - any one pin field fails `frozen` and `draft`; all three pass `pinned`;
  - a build pool with `countEarlierScreen` true fails;
  - the three bad plans fail;
  - `withoutPin` gives the same canonical JSON as `frozen`;
  - F2 with attempt 4 fails, and `stop` with `x: 1` fails;
  - `verdict` passes and `taskName` fails.

**Copies and hash (item 4)**
- ✅ evolve/runner/stepcli.ts mirrors the parsers, the constants and the summary check (stepcli.ts:20, :160, :317).
- ✅ Two differential tests pin the host copy to the contract: evolve/runner/stepcli16.test.ts and server/test/evolve15-runner-copies.test.ts.
- ✅ The hash 72c9cbc6 is asserted through the contract, the host copy and web `stepHash.ts`: evolve15-runner-copies.test.ts:106.
- ✅ `stepHash.ts` is unchanged. This is justified: I checked that it imports `canonicalJson` from `@contracts` and holds no parser copy.

**Summary string keys (item 11)**
- ✅ I grepped every step 15 writer. Every string key they write is in the list:
  - f2-build: `stage`, `phase`;
  - f3-calibrate: `reason` (its `refused` is a boolean);
  - f4-review: `from12`, `to12`;
  - f5-golive: `sha12`;
  - f6-release: `version`;
  - screen.ts:320: `refused`;
  - server/src/evolve-loop/steps.ts:157: `rulesSha256`, `previousSha256`;
  - server/src/cli/evolve-missions.ts:1125: `state`, `from`.

  This agrees with the controller's check of the live events.
- ⚠️ `verdict` is in the list only because the brief's test requires it. No writer stores it: f6-release.ts:141 reads `r.verdict` but does not put it in a summary.

**Anti-gaming and boundary**
- ✅ Error texts are fixed, and every refusal field is a schema path.
- ✅ No task id, task text or check name appears in a test name, a comment or the commit message.
- ✅ Request parameters are fixed words, integers 1..3 and 40-hex values.
- ✅ The site route refuses F1, F2, `plan`, `stop`, the F3 select form and F6 with a phase: server/src/evolve-loop/steps.ts:294-296.

**Gaps**
- ❌ The step 15 suite is not green. server/test/evolve15-steps.test.ts:457 deep-equals the draft `StepDto` without the 4 new fields; the controller's run shows this failure.
- ⚠️ Other `StepDto` consumers the controller did not run (the Evolution browser scripts, any other deep-equal) are unverified.

### Strengths

- **A clean split.** The contract's parser is split into `parseRules1`, `parseRules2`, `parseTail`, `reserveChecks` and `reserveBody`. Schema 1's output (key order and refusal order) is unchanged, and step 15's hash is pinned in all three places.
- **Strong differential tests.** The host copy is compared with the contract on valid, mutated and malformed inputs, in every form, for both rules and requests. This is a strong guard against copy drift.
- **Most interim guards fail closed:**
  - The freeze route and CLI `step-freeze` refuse schema 2 (steps.ts:40 and :273; evolve-missions.ts:1080).
  - The site route refuses the plan's requests.
  - The tick sends every new request kind to `invalid` or `f2`, both refused unclaimed (tick.ts:167, :257). A stored step 15 `{fn:'F6'}` still gets the same F6 reason.
  - The web's freeze form refuses schema 2 (StepRules.tsx:60).
- **`withoutPin`** uses `structuredClone`, keeps the contract dependency-free, and does not mutate its input (tested).

### Issues

#### Critical

None.

#### Important

**1. A step 15 test fails** (server/test/evolve15-steps.test.ts:457)
- **What:** the PUT-draft test deep-equals the `StepDto` without `draftRules: null, phases: [], waitingOn: null, attention: false`. It fails in the controller's run.
- **Why:** the task leaves a step 15 suite red. The implementer edited this file (the F6 cases) but missed this assertion. The report disclosed evolve15-steps as not run; the controller's run shows the failure.
- **Fix:**
  - Add the four placeholder fields to the expected body.
  - Re-run evolve15-steps.
  - Grep the remaining DB tests and browser scripts for full-`StepDto` equality.

**2. The interim guard in `screen.ts` fails open** (evolve/runner/screen.ts:127, with its caller at screen.ts:216-217)
- **What:** `governingStep` returns `null` for schema 2 rules. `readState` treats `null` as "no step governs" and falls through to step 14's version-paired reserve path (screen.ts:219 onward). S16-R3 forbids exactly that: "it never falls through to step 14's reserve path".
- **Why:** it cannot be reached at this commit, because schema 2 cannot be stored. It becomes reachable as soon as Tasks 2 and 3 lift the freeze refusals, unless Task 4 lands first. Also, a pinned version 2 throws in `parseStepRules(raw)` (the default `frozen` form) at screen.ts:126, before the guard runs.
- **Fix:** make the interim path silent for a frozen schema 2 step. For example, have `governingStep` return a marker, or have `readState` return `off` when the governing step's raw rules have `schema !== 1`. Check `raw.schema` before parsing. Alternatively, record that Task 4 must merge before the freeze routes accept schema 2.

**3. F1's rules are parsed only in the `frozen` form, which conflicts with S16-R2 for a schema 2 reserve pool** (shared/contracts/src/evolve-steps.ts:338-342; the same at evolve/runner/stepcli.ts:317-321)
- **What:** S16-R2 says the site never sends a reserve pool's `poolSha256` and `poolCount`. The freeze route checks the draft without them, and "the tick's freeze fills them in". The plan's Task 2 files F1 "with `draft_rules`" (plan line 247, "draft form valid"). But `parseStepRequest({fn:'F1', rules})` calls `parseStepRules(o.rules)` with the default `frozen` form, and that form requires both pins on a reserve pool.
- **Why:** a schema 2 reserve-pool step can never pass the F1 allow-list, which both `fileRequest` and the tick re-check.
  - A build pool is unaffected (its `draft` and `frozen` forms are identical), so step 16's own S16-R12 rules work.
  - The brief does not say which form F1 uses, so the default was the implementer's choice.
  - Nothing in the plan sets F1's form. I grepped the plan for `F1`, `fill`, `reserve`, `'draft'`, `draft form`, `filled` and `parseStepRequest`; the only hits are the Task 2 freeze row and the web form's draft check.
- **Fix:** in both copies, parse F1's schema 2 rules in the `draft` form, with a differential sample:

  ```ts
  parseStepRules(o.rules, isObj(o.rules) && o.rules.schema === 2 ? 'draft' : 'frozen')
  ```

  Or record a ruling that schema 2 reserve pools are out of scope in step 16. The controller should decide before Task 2.

#### Minor

**4. The site route's new refusal has no test** (server/src/evolve-loop/steps.ts:294-296)
- Before this change, the parser itself refused `{fn:'F2'}`. Now a well-formed `{fn:'F2', phase:'build', attempt:1}`, `{fn:'plan',…}`, `{fn:'stop'}`, `{fn:'F3', mode:'select',…}` or `{fn:'F6', kind:'result', phase:'report', attempt:1}` passes the parser. One untested `if` is all that enforces "the site never files F2 with parameters".
- **Fix:** add route cases expecting 400 for each.

**5. Some interim placeholders have no marker**
- These have no "interim, task N replaces" note:
  - server/src/evolve-loop/steps.ts:100, the `StepDto` placeholders;
  - web/src/features/evolution/StepRules.tsx:145, the empty rules grid for schema 2;
  - StepRules.tsx:70;
  - StepTimeline.tsx:60.
- The route comment at steps.ts:294 does not mention `stop`, which the code refuses and which S16-R4 makes owner-filed later.
- **Fix:** add one comment line to each.

**6. The length limit is no longer tested at the CLI or the runner wrapper**
- The rejection sample `{ long: 'x'.repeat(81) }` in server/test/evolve15-step-cli.test.ts:278 and evolve/runner/effects.test.ts:1994 now fails because of its key, not its length.
- An 81-character string under an allowed key is covered only in the contract and host tests.
- **Fix:** use `{ reason: 'x'.repeat(81) }`.

**7. There is no "stored" parse form**
- Every later reader of a step's newest version must accept `frozen` or `pinned`, but the forms offer no single choice for that. screen.ts:126 is the first such reader; see issue 2.
- **Fix:** add a helper (try `frozen`, then `pinned`), or note it for Tasks 4 and 8.

**8. `verdict` is in the string allow-list but no writer uses it** (plan-mandated; evolve-steps.ts:399, stepcli.ts:20)
- This slightly widens the allow-list. The brief says `verdict` is a step 15 key, but no step 15 writer stores it.
- **Fix:** drop it in a later task, or keep it with a one-line ruling.

**9. `parseTail` takes type and readability shortcuts** (evolve-steps.ts:188-221)
- It builds `select` with `trainSize: 0` and then overwrites the field (:209).
- It casts the schema 1 result to a type that claims `currentSet` is present.
- **Fix:** build `select` in one expression, and type the return by the `currentSet` flag.

**10. The host copy lacks `STEP_PLAN_MARKS` and `STEP_WAITING_ON`**
- The runner will write `plan` events with marks in Task 8.
- **Fix:** add both constants under the existing equality test.

**11. TDD order for the host copy** (process note)
- The host test was written after the implementation. RED was shown by stashing stepcli.ts.

### Assessment

**Task quality: Needs fixes**

The contract, the host copy, the differential tests and most interim guards are well built and match the brief. Three things need fixing before the task can be trusted:
- the step 15 suite is red at evolve15-steps.test.ts:457;
- the `screen.ts` interim guard fails open to step 14's reserve path once schema 2 can be frozen;
- F1's `frozen`-only parse conflicts with S16-R2 for schema 2 reserve pools. The controller should decide this before Task 2.
