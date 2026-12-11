# Task 1 report: the contract, migration 0075, the server store and routes

Status: DONE_WITH_CONCERNS. Commit `b9249b9f` on evolve-step15:
`evolve(15): step tables, rules versions and their DB rules, steps routes (S15-R1..R3); migration 0075`.

## What I built

### Contract: `shared/contracts/src/evolve-steps.ts`
It is exported from `index.ts`, and it is dependency-free: no zod, no `node:*`, erasable syntax only. I ran it under
`node --experimental-strip-types` to confirm the runner can import it.

- **Types, verbatim from the brief:** `StepFunction`, `StepState`, `StepBatch`, `StepRules`, `STEP_RULE_RANGES`, `StepRequestParams`,
  `StepEventDto`, `StepDto`. I also export the sub-types the DTO uses: `StepRequestDto`, `StepGoliveDto` and `StepRulesDto`.
- **Constant lists:** `STEP_FUNCTIONS`, `STEP_STATES`, `STEP_BATCHES`, `STEP_DESIGN_STATES`, `STEP_EVENT_FNS`, `STEP_ACTORS`,
  `STEP_REQUEST_STATES`, `STEP_REQUEST_FNS` (F3..F6) and `STEP_GOLIVE_CHECKS` (`runner`, `merged`, `outcome`, `sessions`).
- **Limits:** `STEP_NUMBER` (1..9999), `STEP_TEXT_LIMITS` (title 120, goal 600, designMd 100 000, textMd 200 000, reason 300),
  `STEP_SUMMARY_LIMITS` (40 keys, 80-character strings, 500-number lists) and `STEP_OPEN_REQUESTS_MAX` (10).
- **`parseStepRules(x)`:**
  - checks exact keys at every level; an extra or missing key is refused;
  - `schema` must be 1, and the file names are literals;
  - every `STEP_RULE_RANGES` field is an integer within its range;
  - `reserveVersion` and `excludeSet.version` are 1..1000, and `poolCount` is 1..10 000;
  - `splits` holds 1 or 2 unique values from train and holdout;
  - `earlyStopSame <= maxResults`, and `0 <= pickLow <= pickHigh <= 1`;
  - `powerBound` lies in (0, 1];
  - `benchBase` is 40 lowercase hex characters and `poolSha256` is 64.

  It returns a fresh copy.
- **`canonicalJson`:** sorted keys at every depth, no spaces.
- **`parseStepRequest`:** the allow-list.
  - F3 takes `{base: 40 hex, n within trainRuns}`.
  - F4 takes `{model: boolean}` with both `from` and `to` (40 hex each) or neither.
  - F5 and F6 take nothing more.
  - Everything else is refused.
- **`parseStepSummary`** (added): plain keys (letters, digits, `_`), with values that are numbers, booleans, strings of at most 80
  characters or lists of numbers. Task 2's `step-event` and Task 3's `scrubSummary` can use it.
- **Refusals** throw `StepInputError` with one fixed text per parser. Its `field` is a path from the schema and never a key or value
  of the input; a test pins that an unknown key `T-901` is not echoed.

### Migration 0075 (`server/migrations/0075_evolve_steps.{up,down}.sql`)
Expand-only. It passes the c80 lint, which I ran in pure node against the file.

- **New tables:**
  - `evolve_steps`: PK `(tenant_id, number)`. It holds `design_by` (the author, for the S15-R3 author-only view) and `golive` jsonb
    (the CLI's column, which no route writes).
  - `evolve_step_rules`: PK `(tenant_id, step_number, version)`. Columns: `rules`, `rules_sha256`, `code_pins` (default `{}`),
    `frozen_at`, `frozen_by` (a user id).
  - `evolve_step_events`: bigserial id, `fn` (F1..F6 or note), `actor`, `summary` (jsonb object) and `text_md`.
  - `evolve_step_requests`: a uuid id, `fn`, `params`, `state` (pending, claimed, done, refused), `reason` and `requested_by`.

  The three child tables have a composite FK to `evolve_steps`, without cascade.
- **`evolve_bench_runs`:**
  - three nullable columns: `step_number`, `rules_sha256` (64 hex) and `step_batch` (A or B);
  - an all-or-none check, `evolve_bench_runs_step_stamp_check`;
  - a partial index `evolve_bench_runs_step`.
- **Triggers** (plpgsql; all 9 trigger names match `evolve_step_*_guard`):
  - `evolve_step_state_guard` (before update on `evolve_steps`):
    - the tenant and the number never change;
    - the state moves forward only: draft to frozen or abandoned, frozen to closed or abandoned;
    - frozen needs a rules version;
    - `design_md` cannot change once any rules version exists.
  - `evolve_step_rules_insert_guard`:
    - it locks the step row (`for update`);
    - the step exists and is a draft or frozen;
    - no bench run carries the step's number (the rules are then final);
    - the version is max + 1.
  - `evolve_step_rules_guard` and `evolve_step_rules_truncate_guard`: append-only (UPDATE, DELETE and TRUNCATE raise). The same
    pair exists for events.
  - `evolve_step_events_insert_guard`: holds the summary to the aggregates-only shape at the DB level.
  - `evolve_step_stamp_guard` (insert, `when (new.step_number is not null)`) and `evolve_step_stamp_update_guard` (update,
    `when (new or old step_number is not null)`):
    - they lock the step row `for share`;
    - the stamp's hash must equal the step's highest version;
    - a stamp, once set, is never changed or removed.

  An unstamped insert or update never fires either trigger.
- **Avoiding the c80 discovery trap:** only the rules and events guard functions contain "append-only", and both tables carry all four
  guards. They are not reachable by a demo cascade. The step and stamp guards avoid the word, so `evolve_steps` and
  `evolve_bench_runs` are not discovered as append-only.
- **Down:** re-runnable, with `if exists` everywhere. It drops the stamp triggers, the index, the check, the three columns, the four
  tables and the six functions.

### Store and routes: `server/src/evolve-loop/steps.ts`
The routes are registered in `app.ts` next to `evolveLoopRoutes`.

**Store functions:**
- `firstAdmin(db, tenant)`: the CLI's query, verbatim.
- `requireFirstAdmin(req)`: `requireAdmin` first, so a member still gets the standard 403; any other administrator gets a 403
  saying "Only the owner ...".
- `readSteps(db, tenant, viewer?)`: newest first, at most 50.
- `readStep(db, tenant, n, viewer?)`. A pending draft's `designMd` is null for any viewer who is not its author; with no viewer (the
  CLI) the draft is returned.
- `writeDraft(c, tenant, n, {title, goal, designMd}, by)`: an upsert guarded by `where state = 'draft'`, storing `pending-scrub` and
  `design_by`.
- `freezeRules(c, tenant, n, rules, by, codePins = {})`:
  - it locks the step row first;
  - it refuses an unknown step, a closed or abandoned one, a pending design, and rules equal to the current version;
  - otherwise it inserts the next version and moves a draft to frozen, returning `{version, sha256, previous}`.
- `appendStepEvent(c, tenant, n, {fn, actor, summary, textMd})` (added): it validates the summary with `parseStepSummary`.
- `fileRequest(c, tenant, n, params, by)`: 404 for an unknown step, 409 for an abandoned one, and 409 with 10 open requests (pending
  or claimed). It stores `fn` apart and the remaining params as jsonb.
- `rulesSha256(r)`: sha256 of `canonicalJson`.

**Golive (ruling R2):** derived from the newest F5 event.
- `line` is that event's `text_md`.
- `stale` is `summary.stale === true`.
- `checks` are the boolean `check_runner`, `check_merged`, `check_outcome` and `check_sessions` keys, mapped to `{name, ok}` in fixed
  order.
- It is null without an F5 event. The `golive` DB column is never returned.

**Routes** (all `requireAdmin`; freeze uses `requireFirstAdmin`). Each write answers the full `StepDto` after the write and writes an
audit row: `evolve.step.draft`, `evolve.step.freeze` or `evolve.step.request`.
- `:n` must match `^[1-9]\d{0,3}$`; anything else is 404.
- Contract refusals become 400 with the fixed text and the field, never the input.
- A trigger refusal (P0001 from one of my guards) or a raced version (23505) becomes 409 with a fixed text. "Rules are final" has its
  own text.
- The freeze also appends an F1 event `{version, rulesSha256, previousSha256?}` with actor `owner`.

### Protected paths
`evolve/protected.txt` adds `shared/contracts/src/evolve-steps.ts` and `server/src/cli/**`, with a comment citing S15-R1.

## Files beyond the brief's list (following steps 4 and 7; I have not verified them by running the suites)
Five new routes would otherwise fail the route inventory, coverage, tenant isolation and writability suites:
- `server/test/contracts/registry.ts`: 5 entries, all `admin: true`.
- `server/test/contracts/validators.ts`: `stepBody` and `stepsBody`, with a strict `StepRules` validator. The summary validator is a
  dict of number, boolean, string or number list.
- `server/test/contracts/coverage.test.ts`: a step-901 flow:
  - a draft, an F5 request, an F5 event and a note event, a request refused by SQL, a second PUT;
  - publish by SQL, the freeze, an F3 request;
  - both GETs.

  Together these fill every nullable field and object array.
- `server/test/contracts/exercised.ts`: one allow entry, `PUT /evolve/steps/:n .rules never non-null` (a draft has no rules by
  construction).
- `server/test/tenant/isolation.ts`:
  - PARAM `'evolve:n' → '1'`;
  - an ALLOWED_STATUS 404 for `GET /evolve/steps/:n` (the fixture plants no step);
  - `GET /evolve/steps/:n` in NO_ID_NAMESPACE.
- `server/test/tenant/swap.ts`: SWAP_ID_EXTRA cases for the 3 writes. The PUT targets step 1 (idempotent), the freeze sends
  `{rules: {}}` (always 400), and the requests case targets step 2, which nothing creates (always 404), so repeated mutant runs never
  hit the open-request cap.
- `server/test/tenant/writes.ts`: WRITE_EXCEPTIONS for the 3 writes (per-tenant step number).
- `server/test/tenant/vis.test.ts`: NOT_REACHED for the 2 GETs.
- `shared/contracts/src/metric-guard.ts`: ROUTE_NO_INPUT for the 3 writes.

## Tests (`server/test/evolve15-steps.test.ts`; the controller runs them)
- **Contract** (pure):
  - step 15's values are accepted and lie within the ranges;
  - each ranged field is refused at lo-1, at hi+1, as a fraction and as a string;
  - refused too: an extra key (top and nested), a missing key, schema 2, a bad file, bad splits, crossed picks, uppercase or short
    hex;
  - no input is echoed;
  - `canonicalJson({b:1,a:{d:2,c:3}})` and key-order invariance;
  - `parseStepRequest` refuses an unknown fn, F1, F2, `n: '16'`, out-of-range n, a sha with `;`, a path, a 2 MB string, an extra key,
    a half F4 range, a ref name, and non-objects;
  - `parseStepSummary`'s shape.
- **Migration:**
  - an expand-only text check plus the c80 lint;
  - from 74: up, down (equals the 74 schema snapshot of tables, sequences, columns, constraints, indexes, triggers and function
    bodies), down again, up (equals the first up), then down and the migrate runner (equal);
  - the c80 catalog: rules and events are discovered with all four guards; steps, bench runs and requests are not; 9 triggers, all
    named `evolve_step_*_guard`.
- **Triggers:**
  - UPDATE, DELETE and TRUNCATE on rules and events raise;
  - a second version before a stamp succeeds, an out-of-sequence version raises, and an unknown step raises;
  - a version after a stamped run raises;
  - **race:** a freeze waits for a concurrent stamp's commit and is then refused;
  - **race:** two freezes become versions 2 and 3;
  - the state moves forward only, frozen needs rules, and the number is fixed;
  - `design_md` is locked after version 1;
  - a stamp with an old hash, an unknown hash or an unknown step raises, and so does a partial stamp in either direction;
  - a bad batch raises, a stamp is never changed or removed, and a stamped run can still end;
  - an unstamped insert (the step 14 statement and `startBenchRun`/`endBenchRun`) and its update behave as before;
  - the DB refuses a non-aggregate summary.
- **Routes:**
  - a member gets 403 on all five, and nothing is stored;
  - a second administrator gets 403 on freeze but may edit and request;
  - PUT stores `pending-scrub`, the author sees the draft and another administrator gets `designMd: null`, and a freeze of a pending
    draft gets 409;
  - freeze happy path: version, hash, `frozenBy` name, F1 event, audit; equal rules get 409, a PUT on a frozen step gets 409, an
    amendment gets version 2, and a freeze after a stamped run gets 409 "rules are final";
  - 13 hostile requests get 400 each, with no row and no echo; a good request is stored and audited;
  - the open-request cap;
  - events have exactly `{at, fn, actor, summary, textMd}` keys, newest first, and golive comes from the newest F5;
  - malformed numbers get 404; a waiting login gets 401.

**Evidence I ran:**
- `cd server && npx tsc --noEmit -p .` exits 0. This includes the test files and the contracts.
- `cd web && npx tsc --noEmit -p .` exits 0.
- A pure node run of `lintMigration` on 0075 returns `[]`, and the test's expand-only regexes hold.
- The contract runs under strip-types.

I did not run vitest or touch any database, as instructed.

## Self-review and concerns
1. **The SQL has not been executed.** I proofread the plpgsql carefully. To avoid any question of OLD under INSERT, I nested the stamp
   guard's UPDATE-only check under `if tg_op = 'UPDATE'`. The DB tests will be its first run.
2. **The registry and tenant-suite edits go beyond the brief's file list.** They mirror steps 4 and 7 and have not been run. The
   coverage flow, vis, swap and real tests are the ones to watch.
3. **The site's freeze stores `code_pins = {}`**, because the server cannot compute blob shas. Versions are immutable, so a site-frozen
   version can never get pins. Task 3/4 must decide how to treat empty pins. Refusing to run on them would be safest, and the
   controller's path is the CLI `step-freeze` with pins.
4. **`freezeRules` refuses a pending design for every caller,** including Task 2's `step-freeze`, per S15-R3. If Task 2's
   `step-create` stores `pending-scrub`, the controller must wait for the runner to publish before it can freeze. Once a rules version
   exists, `step-publish` can no longer change `design_md` (the DB lock). Task 2 should make `step-create` store `published` for the
   controller's own record, or publish first.
5. **Additions the brief did not ask for**, each small:
   - the freeze route appends an F1 event;
   - an open-request cap of 10 per step;
   - "equal rules get 409";
   - a DB-level summary-shape trigger;
   - the stamp immutability rule (a set stamp is never changed or removed).
6. **No forward-only guard on `evolve_step_requests.state`**, to leave Task 2 and Task 10 free. Requests are allowed on draft and frozen
   steps and refused only on abandoned ones.
7. **A stamped bench run can still be DELETEd.** I added no delete guard, so existing behaviour is unchanged. Deleting all of a step's
   stamped runs would re-allow a new rules version.

---

# Fix round 1 (commit `0540f933`)

`evolve(15): fix round 1: the site freeze files an owner F1 request (R6), freezeRules needs code pins, stamped runs are never deleted, pending drafts hide title and goal, a stable swap case for the freeze`

## What changed

### 1. CRITICAL: the swap fixture (`server/test/tenant/swap.ts`)
- The freeze case now sends valid synthetic `StepRules` (made-up hex, `SWAP_STEP_RULES`) to `/evolve/steps/3/freeze`, a step that no case creates.
- The plain answer is therefore a stable 404, or a 403 when the viewer is not the tenant's owner. A forged body field gives a strict-key 400, which MR2 skips.
- The case also fits the new route (change 2): the route parses the rules before it looks up the step.

### 2. Ruling R6: the site freeze files an F1 request
**Contract:**
- `StepRequestParams` gains `{ fn: 'F1'; rules: StepRules }`.
- `parseStepRequest` accepts F1 only with exact keys `{fn, rules}`, and the rules must pass `parseStepRules`. Otherwise it throws `STEP_REQUEST_INVALID` with field `rules` or `request`.
- `STEP_REQUEST_FNS` is now `F1, F3..F6`.
- New: `STEP_PINS_INVALID` and `parseCodePins`. Pins must be a non-empty map of at most 50 repo-relative paths (no `.` or `..` segments, no leading `/`), each mapped to a 40-hex blob sha.

**`POST /evolve/steps/:n/freeze`:**
- It no longer writes a rules version. It calls the new store function `requestFreeze(c, tenant, n, rules, by)`.
- That function locks the step row and refuses with 404 when the step is unknown.
- It refuses with 409 when:
  - the step is closed or abandoned;
  - the design is pending-scrub;
  - a bench run already carries the step ("rules are final", checked up front);
  - the rules equal the current version;
  - there are 10 open requests.
- Otherwise it files an F1 request: `params {rules}`, `requested_by` = the owner's user id.
- The route stays owner-only (`requireFirstAdmin`), returns 400 for invalid rules, and writes the audit row `evolve.step.freeze` with `{number, request, rulesSha256}`.

**`POST /evolve/steps/:n/requests`:** refuses F1 with 400 and `STEP_REQUEST_INVALID`. F1 can only come through the owner's freeze.

**`freezeRules`:**
- New signature: `freezeRules(c, tenant, n, rules, by, codePins, actor = 'controller')`. `codePins` is now required.
- It runs `parseCodePins` first, so empty or malformed pins throw `StepInputError(STEP_PINS_INVALID)` and nothing is stored.
- It now writes the F1 event itself: `{version, rulesSha256, pins: <count>, previousSha256?}` with the given actor. The route no longer writes it.

**Coverage flow:** the version is now made by `freezeRules` with pins, as the runner would. The freeze route is then called with amended rules (`poolCount` 25), so its answer has rules filled and an F1 request listed.

### 3. Stamped runs are never deleted (0075 up and down)
- New function and trigger `evolve_step_stamp_delete_guard`: `before delete on evolve_bench_runs for each row when (old.step_number is not null)`, raising a fixed error. The text avoids the word "append-only", so c80 discovery does not count the table.
- The down migration drops the trigger and the function.
- There are now 10 triggers.
- `server/src/cli/e2e-strategy-fixture.ts:44` deletes tenant-wide but never stamps, so its rows are unstamped and the guard does not fire. A test pins this, with an unstamped tenant-wide delete.

### 4. Pending drafts hide title and goal (`steps.ts` `stepDto`)
- For a viewer who is not the author of a pending-scrub draft: `title` = `STEP_PENDING_TITLE` ('Waiting for the scrub'), `goal` = '', `designMd` = null.
- The author, and the CLI (no viewer), see everything. After publishing, everyone does.

## Tests updated (`server/test/evolve15-steps.test.ts`)
**Contract:**
- F1 is accepted with valid rules.
- F1 is refused without rules, with bad rules, with an extra key, and with uppercase hex.
- `parseCodePins` refuses `{}`, null, an array, uppercase or short shas, `../`, an absolute path, a space, and `//`.

**Catalog:** 10 triggers.

**Triggers and store:**
- `freezeRules` with `{}` throws `STEP_PINS_INVALID`. Malformed pins throw. In both cases no version is written and the state is unchanged.
- A good freeze stores the pins and the F1 event with the given actor (`runner`, then the default `controller`) and the previous hash.
- Delete guard:
  - deleting a stamped run raises;
  - a tenant-wide delete that includes a stamped row raises as a whole;
  - unstamped deletes work, including tenant-wide with `step_number is null`;
  - a later version is still refused.
- The existing trigger tests pass `PINS`. The event count in the append-only test is now 2 (the freeze's F1 event plus the note).

**Routes:**
- A second administrator gets 403 on freeze, and no F1 request is stored.
- A non-author gets `[STEP_PENDING_TITLE, '', null]` for title, goal and design on GET and on the list, and the draft's text does not appear. After publishing, they see title, goal and design.
- The freeze route test:
  - the route answers 200 with no rules and one pending F1 request, holding `params {rules}` and `requested_by` = the owner;
  - the stored params re-validate with `parseStepRequest`;
  - the audit row is written;
  - after `freezeRules` (the runner, with pins), the step is frozen with v1, `frozenBy` 'Luca' and an F1 event from the runner.
- Freeze refusals: equal rules 409, PUT on a frozen step 409, an amendment 200, 409 "rules are final" after a stamped run, 400 for invalid rules or an empty or forged body, 404 for an unknown step.
- Requests: F1 through the requests route gets 400 and stores no row, and `{fn: 'F1', rules}` is among the hostile requests.

## Commands run
- `cd server && npx tsc --noEmit -p .`: exit 0. This covers the tests, the contracts and the coverage and tenant files.
- `cd web && npx tsc --noEmit -p .`: exit 0.
- A plain node run of `lintMigration` on 0075 gives `[]`. The test's expand-only regexes still hold: no `rename`, `drop` or `alter column`, no line starting with `delete`, `update` or `truncate`, the only altered table is `evolve_bench_runs`, and no `not null` column is added.
- A plain node run of the contract: `parseStepRequest` handles F1 as described (accepts it with valid rules, refuses it without rules or with an extra key in them), and `parseCodePins` refuses `{}`, `../`, `//` and absolute paths with `STEP_PINS_INVALID`.
- I did not run vitest or touch any database.

## Notes for later tasks
- **Runner (Tasks 2, 3, 10):** to serve an F1 request, claim it, re-validate `{fn: 'F1', ...params}` with `parseStepRequest`, check the pool hash, compute the pins, then call `freezeRules(..., by = request.requested_by, pins, 'runner')` through the CLI.
- **Task 2's `step-freeze`** must pass non-empty pins.
- **A design changed by the scrub:** the F1 request is checked against the step as it is now. If the runner's scrub changes the design after the request, the freeze still applies, because the design only locks once the version is written.
