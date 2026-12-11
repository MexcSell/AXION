# Task 2 review: mission CLI step commands and runner wrappers (S15-R1, R2, R11)

Range 0540f933..ac267f5e (230327cb, ac267f5e). File:line refers to ac267f5e; the worktree HEAD (762cbf04) is one commit later.
Review method: I read the diff, plus outside it only for the named risks: the contract `parseStepSummary`/`parseCodePins`, migration 0075, `steps.ts`, `redact.ts`, `createNotification` and the CLI helpers. I ran no tests and touched no DB.

## Spec Compliance

- ✅ `step-state` (evolve-missions.ts:996): returns the newest `draft|frozen` step, its highest rules version with the pins, and its pending requests, oldest first. It also returns `goal`, which is harmless.
- ✅ `step-create` (:1011): stores the draft as `published` (R7). Refusal: `step_exists`. Audited.
- ✅ `step-freeze` (:1031): rules go through `parseStepRules` and pins through `parseCodePins`. Empty or malformed pins are exit 2, as R6 requires (non-empty pins). `by` defaults to firstAdmin, and an explicit `by` must be an approved admin. The runner gets `requested_by` back from `step-request`, so it can pass `by = requested_by` (R6). `rules_final` and `conflict` are mapped from the 0075 triggers.
- ✅ `step-publish`, `step-golive`, `step-event`, `step-request`: as briefed. Golive is CLI only. The path is an absolute plain path with no `.` or `..` segment, and the ref must equal `evolve-step<n>`. The event summary goes through the contract's `parseStepSummary` (inside `appendStepEvent`) and fails with exit 2 and a fixed text. Request moves are forward only.
- ✅ `step-train-runs` (:1112), R5:
  - The runs are `done`, train split, on the base, complete (`count(results) = total > 0`), and oldest first (`started_at, id`).
  - `engineerSeconds` is the sum of the per-task seconds, not the run row's value; the test proves this with 99999 on the row.
  - `solved` is 0/1 by task id under `collate "C"`, and no id is returned.
  - Deviation (concern 3): a full-set-purpose filter and a `task_sets_differ` refusal. **I endorse both.** "Full-size" in R5 and in the design (S15-R1 "complete, full-size") excludes the subset purposes `repeat`, `rejudge` and `screen`. When task sets differ, one fixed order cannot exist, so refusing (fail closed) is the only safe answer. Silently misaligning the vectors would corrupt F3.
- ⚠️ `step-requests-text` (:1138): it returns live improve missions only and is redacted with `trajectory/redact.ts scrubString`. The mission CLI has no "existing redaction", so this cannot be verified against the brief's wording. `scrubString` is a reasonable choice; see the Minor issue on the order of scan and cut.
- ✅ `step-notify` (:1149): `ownerOnly` with `userId` set to firstAdmin, category `evolution`, route `/evolve?tab=steps`. It is deduplicated by an `audit_events` row `evolve.step.notify` with the key as the subject.
- ✅ `bench-start` `step` (BenchStartIn :761, store.ts:480): the stamp is written in the same insert. The trigger's refusal maps to `bad_stamp` (:866), and nothing is written. There is no `step-run-stamp` command.
- ✅ `config` answers `steps: true`. COMMANDS, `readsStdin` and the header doc are updated.
- ✅ The ten effects wrappers are typed from the contract (types only), and `benchStart` sends `step` only when it is given.
- ✅ Brief tests:
  - every CLI happy path;
  - the summary refusals (an object, more than 80 characters, and more);
  - train-runs skips raced-out, stopped and short runs, and returns them oldest first;
  - notify dedupe;
  - `config`;
  - a wrong hash;
  - the runner wrappers' argv and stdin.

  "A config without steps makes stepState unused" is deferred to Task 10, as the brief says.
- ✅ R8 (host copies, parity): see the Important issue for the import guard.
  - **Behaviour is pinned for the summary check.** The test runs `checkStepSummary` and `parseStepSummary` on 22 samples and compares them. The samples hit every branch and both sides of every bound: keys 40/41, key length 40/41, string 80/81, list 500/501, NaN, Infinity, null, a nested object, a mixed list, a bad key, a digit-first key, and non-objects.
  - The names lists and the bounds are compared by value.
  - The host copy is line-for-line the contract's code.

### Named risks

1. **Protected module: strict input, fixed texts, parameterized SQL. OK.**
   - Every new schema is `.strict()`.
   - Free JSON (`rules`, `codePins`, `summary`) enters as `z.unknown()` and leaves through the contract's fixed texts plus a schema path (`StepInputError.field` is a schema path, never input).
   - Every query is parameterized. The only constant array, `FULL_SET`, is bound as `$3::text[]`.
   - The refusals are fixed codes.
   - One overstatement: `readJson` passes zod 4's issue messages through. For `.strict()` that message names an unrecognized key ("Unrecognized key: \"x\""). That is a pre-existing CLI pattern; values and enum inputs are not echoed. The new header's "Every refusal text is fixed (never the input)" is therefore slightly broad (Minor).
2. **Anti-gaming. OK.**
   - `step-train-runs` returns run id, purpose, strategyVersion, engineerSeconds and the 0/1 vector. The task-id join key is compared only inside the CLI (:1129).
   - The test asserts that no `S-9` string appears in the output.
   - `step-requests-text` returns only the named live missions, scrubbed.
   - The wrapper error texts print `Object.keys(out)`, never values.
3. **`bench-start` without `step`. OK in both directions.**
   - Old runner against the new image: the no-`step` branch runs the byte-identical step 14 SQL (store.ts:480ff). The stamp trigger has `when (new.step_number is not null)`. The new `.catch` remaps only P0001 with the `evolve_bench_runs: a stamp` prefix. The step 14 runner builds its config from known keys, so the extra `steps` key is ignored.
   - New runner against the step 14 image: `step` is spread only when given (effects.ts, bench.ts:467), so the stdin JSON is identical to before. A stray stamp would hit the old strict schema with exit 2 and fail closed.
   - Nothing in this diff gates `step` or the `step*` calls on `config.steps`; that gate is Task 10's.
4. **`step-notify` dedupe. Race-safe.**
   - `advisoryXactLock('evolve-step-notify:'+tenant)` is taken first. The check and the insert, notification plus audit, then run in one transaction.
   - A concurrent second call blocks until the first commits. Its select, a new statement under READ COMMITTED, then sees the audit row.
   - No audit retention or deletion exists in server/src or the migrations.
   - This is stronger than the `chat-alert` precedent, which has no lock.
5. **Effects wrappers against the CLI. They match, verified by reading:**
   - `step-state`: no stdin; not in `readsStdin`.
   - `stepEvent` always sends `textMd`, which the CLI requires as nullable, not optional.
   - The optional `by`, `reason`, `title` and `goal` are sent only when defined.
   - `stepRequestsText` checks the ids with `ID_RE`, which accepts `M-\d+`.
   - The `n` and `base` ranges agree.

   No automated round trip pins these against the real CLI. `evolve2-runner-bodies` stubs the ten methods to throw, and `effects.test.ts` uses canned answers. See Minor.

## Strengths

- Contract refusals are cleanly separated from DB-trigger refusals, and both map to fixed codes. Every write is in one transaction and audited.
- `step-train-runs` fails closed when task sets differ, instead of returning misaligned vectors. The test fixture deliberately uses out-of-order ids and proves that the run row's `engineer_seconds` is ignored.
- The wrappers re-check every answer field by field and never echo values in errors (stricter than the older wrappers).
- The implementer found the install-time `shared/` gap (R8) on their own, fixed it, and reported the consequence for Tasks 3–10 clearly.
- Notify dedupe is serialized with an advisory lock, a step above the existing pattern.

## Issues

### Critical
None.

### Important

**I1. The "types only from shared/" guard is per-line, covers four named files, and misses realistic import forms.** server/test/evolve15-step-cli.test.ts:52-57.
- **What:** the regex `^(import|export)\b(?!\s+type\b).*\bfrom\s+'[^']*shared\//` is applied line by line to `effects.ts`, `stepcli.ts`, `loop.ts` and `bench.ts` only. It misses:
  - a multi-line value import, whose `} from '../../shared/...'` line does not start with `import`. The runner already uses this style (popcycle.ts:25);
  - double-quoted specifiers;
  - side-effect `import '...shared/...'`;
  - dynamic `import('...shared/...')`;
  - every other runner file, including the `evolve/runner/steps/*.ts` that Tasks 3–10 add. Those tasks need `parseStepRules`, `parseStepRequest`, `canonicalJson` and `parseCodePins`, which is exactly the temptation to value-import.
- **Why:** this test is the only automated defence against the R8 failure mode, and that failure is severe: the installed runner (`git archive evolve`) stops at start, every tick. The behaviour pin for the host copies is good. The import guard is what keeps a later edit from reintroducing the outage.
- **Fix (cheap), either of:**
  - (a) Walk every non-test `.ts` under `evolve/` recursively. Run a whole-file, multi-line regex over each one, with `[\s\S]*?` between `import`/`export` and `from`, both quote styles, plus a separate pattern for `import(` and bare `import '...'`. Refuse any specifier containing `shared/` unless the statement is `import type` or `export type`.
  - (b) Stronger: a runner test that copies only `evolve/` (or uses `git archive HEAD evolve`) into a temp dir and imports the runner's entry module with `node --experimental-strip-types`. That reproduces the installed layout exactly.

### Minor

- **M1. `step-requests-text` scans the full stored text, then cuts it** (evolve-missions.ts:1144). This is implementer concern 1. `scrubString`'s other caller scans at most 8,000 characters because its patterns (e-mail, phone, card) are not linear. Here the scan covers the whole text, up to 500 missions per call, under one CLI timeout.
  - **Recommendation:** bound the input first, then scrub, and never return unscanned text: `clip(scrubString(clip(text, CAPS.missionText), ...), CAPS.missionText)`.
  - A secret cut at the 20,000-character boundary would lose its shape. Either accept that (mission texts are the owner's own, and F2's own secret and e-mail scan, S15-R4, is the real gate), or scan about 200 extra characters and cut after the scrub.
  - Lowering the cap to 8,000 is also acceptable if F2's build needs no more.
- **M2. Parity sample gaps** (evolve15-step-cli.test.ts:64). The comparison is behavioural, but it does not pin:
  - the key regex's character class. Add `{ _a: 1 }`, `{ 'a-b': 1 }`, `{ a_b9: 1 }` and `{ 'é': 1 }`; a host regex that allowed a leading `_` or `-` would pass today;
  - non-number list members (`{ l: [true] }`), the empty list, and negative numbers or `-0`;
  - the refusal text: host `'The step event summary is not valid.'` against `STEP_SUMMARY_INVALID`. Compare the messages, not just "threw".
- **M3. The `step-freeze` event actor is `owner` for any approved admin passed as `by`** (:1046). The design says the freeze is the owner's, meaning the first approved admin. Either require `by === firstAdmin` when given, or label the actor `owner` only in that case. The site route's `requireFirstAdmin` makes this academic for R6's path, but the CLI's own contract is looser than its event label.
- **M4. Wrapper answer checks are slightly loose:**
  - `stepFreeze` accepts `version: 0` (effects.ts:929; should be `>= 1`);
  - `stepRequest` checks only that `state` is a string (effects.ts:948); it could require `state === b.state`.
- **M5. Unused import:** `rulesSha256` is imported at evolve-missions.ts:192 and never used. Only the `detail.rulesSha256` key name appears.
- **M6. Header overstatement:** see risk 1 above ("Every refusal text is fixed (never the input)" also covers zod's unrecognized-key message). Reword it, or accept the pre-existing pattern explicitly.
- **M7. No automated round trip between the wrappers and the real CLI** for the ten step commands. The two-line pass-through of `runBench` → `benchStart` with `step` also has no `bench.test.ts` case. A drift in a key name would pass both test suites. Consider exercising the step methods in `evolve2-runner-bodies` (the real-CLI harness) in place of the throwing stubs, at least for `stepState`, `stepCreate`, `stepFreeze`, `stepEvent` and `stepTrainRuns`.
- **Notes for Task 10, not defects here:**
  - A request claimed and then orphaned by a runner crash is invisible to `step-state` and still counts toward the open-request limit (concern 4).
  - `fileRequest` refuses only abandoned steps, so a pending request on a closed step is never shown by `step-state`.
  - The golive record should be re-validated by the runner before it is printed into the golive line. The CLI validates it on write, but the runner should not trust stored data.

## Assessment

- **Spec compliance:** ✅. Every command and wrapper is present and as briefed. The documented deviations (purpose filter and `task_sets_differ`, `goal` in state, optional `title`/`goal` on publish, `by` admin validation) are sound and endorsed. The one ⚠️ is the brief's "existing redaction" premise; `scrubString` is an acceptable stand-in.
- **Task quality:** **Needs fixes.** 0 Critical, 1 Important (I1: harden the "types only from shared/" guard to a whole-tree, multi-line check or a `git archive evolve` load test), 7 Minor. On concern 1, bound the text before `scrubString`.
