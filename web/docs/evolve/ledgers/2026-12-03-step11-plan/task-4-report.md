# Task 4 report: S11-R3 approve replays the approved patch (or requeues)

Status: DONE_WITH_CONCERNS (the concerns are listed at the end: the server refuses the requeue, and the TDD order)
Commits:
- `2f3239bc` evolve(11): S11-R3 approve replays the approved patch onto the moved main (patch id bound) or requeues
- `ab1c25bc` evolve(11): S11-R3 review: the replayed line carries to; a replay ref is removed on any refusal or error before approved (finally); test for a failed replayed write
Branch: evolve-step11 (/home/luca/AXION-s11)

## What I implemented

### effects.ts: `replayHeld({ commit, base, onto, ref })`
- It checks all three shas (`assertSha`) and the ref (`fullRef`: `incoming/evolve-*` only). If the ref already exists it returns `ok:false` ("the replay ref exists already").
- It makes a throw-away worktree of repo.git at `<changes>/.replay-<hex>`: `git --git-dir repo.git worktree add --detach <wt> <onto>`.
- In the worktree it runs `cherry-pick --no-edit --no-rerere-autoupdate <commit>`.
  - These commands use `-C <wt>` with no `--git-dir`. With `--git-dir`, the cherry-pick would move repo.git's own HEAD and index.
  - They also get GIT_SAFE plus `rerere.enabled=false` and `commit.gpgSign=false`.
  - The committer is `axion-evolve replay`; the author is kept from the held commit.
- A failed pick: it counts the unmerged files and runs `cherry-pick --abort`. It returns `ok:false` with "the cherry-pick conflicts in N file(s)" or "the cherry-pick stopped (exit N)".
- After a clean pick it checks two things:
  - HEAD is a new commit (otherwise "the cherry-pick made no commit").
  - The new commit's parent is `onto` (otherwise "the replayed commit is not on the live commit").
- Both patch ids come from git at approve time, through the existing `patchId(diff)` (`git patch-id --stable`):
  - `git diff <base> <commit>` and `git diff <onto> <sha>` are run with identical flags. These are the flags `fx.diff` uses: `--text --no-ext-diff --no-textconv --no-color -M`.
  - A diff cut at `maxDiff` is never hashed (`ok:false`).
- Ids that differ → `ok:false` ("the replayed patch differs from the approved one (git patch-id)"), and no ref is written.
- Only when the ids are equal is the ref written, create-only: `update-ref <ref> <sha> ''`. Then it returns `{ ok:true, sha, heldPatchId, replayedPatchId }`.
- Any thrown error → `ok:false` ("the replay could not run"). The detail goes to the runner log only.
- In `finally` the worktree is always removed: `worktree remove --force --force`, then `rm -rf`, then `git worktree prune`. This holds after a conflict, an error, or a failure after the ref was written.
- Every `reason` is fixed wording plus counts. No git output reaches a message: the secrets are not read yet at that point.

### loop.ts: `approve` and the new `replayOnto`
The order inside `approve` is:
1. The held checks (unchanged).
2. Has evolve/main moved?
3. `replayOnto`: replay, id check, ref, `replayed` line.
4. As today: stopReason, limits, streak, secrets, guardBusy.
5. `approved`.
6. The proof on the replayed commit.
7. The deploy.

I did not change Task 2's lock and marker block.

`replayOnto` (only reached when `live !== held.base`):
- **Ref:** it picks the first free `refName(id, attempt)-r<k>`, k = 1..99. Free means no ref of that name and no earlier `replayed` line naming it. The name is built from `refName`, not `held.ref`, so a replay that was held again does not become `-r1-r1`.
- **Replay and id check:** it calls `fx.replayHeld` and checks `heldPatchId === replayedPatchId` again in the loop (defence in depth). An `ok` result with different ids has its ref deleted at once.
- **On success:** it writes the history line `{ event:'replayed', mission, attempt, ref, commit:<replayed>, from:<held.commit>, to:<replayed>, base:<held.base>, live, patchId, by:'approve' }`. This has the design's from/to/base/live/patchId.
  - This happens before `fx.missions.approved`.
  - If that history write throws, the ref is deleted and approve returns code 1 ("nothing changed, … stays held"). There is no requeue: the replay itself was fine.
- **On a conflict, other ids, a failed or throwing replay, or no free ref:**
  - It writes a `note` line with outcome `replay_failed` and the reason. This is runner-history, not the mission; it is evidence for exit check 3.
  - It asks for `fx.missions.finish(id, { outcome:'requeue', text, evolve:{} })`. The text holds fixed wording and 12-hex shas.
  - The message is `evolve/main moved from <base> to <live> since this change was built and the approved patch no longer applies as it was (<reason>); nothing deployed; the mission goes back to the queue for a fresh change (a new approval if it is held again)`.
  - If the requeue is refused or throws, the message instead ends `…; the mission could not be put back in the queue (<error code>): Retry the mission from its page`.
  - Messages hold counts and shas only, never task ids.

After a successful replay, `approve` uses `dep = { ref: <r-ref>, commit: <replayed>, base: <live> }` wherever it used `held.ref/commit/base` for what is proved and deployed:
- the `approveProof` held argument (so the proof diff runs `live..replayed` and gets `--approve <p…> / <replayed> --approve-base <live>`);
- the deploy line, the say text (it now says "replayed onto the live commit X as Y (the same patch by git patch-id)") and `deployMirrored` (`approve: { sha: <replayed>, base: <live> }`);
- `evolve` in the finish, every end, unsettled and re-held line, `recordChurn` commit and the final `deleteRef`.

`held.patchId`, areas, origin and revertOf tags are kept as they are.

Ref handling around `approved`:
- **Before `approved`:** a refusal (stopReason, limits, streak, secrets, a busy Guard, a refused `approved`) or a thrown error removes the replay ref. This happens in approve's existing `finally` through `unusedReplayRef`, which is cleared right after `approved` succeeds. The held ref and the mission stay untouched, and the next approve replays again as `-r2`. The refusal returns themselves are byte-identical to before.
- **After `approved`:** the held commit's own ref is deleted, so the replay is now the change. Re-held lines (proof error or busy, Guard busy, Guard needs_owner) name the replay ref with base = live. A later approve with main unchanged then deploys it without replaying again.

The "already handled" check also treats a later `deploy` line of the mission as closing the held line, and so does a later `end` whose ref equals `held.ref` once the `-r<k>` suffix is removed. That suffix rule is `changeRefOf` in config.ts. A second approve after a replayed change ended therefore never replays or approves again (tested).

### effects.ts: `trimHistory`
An end of a replay of the change (same mission, ref equal after `changeRefOf`) now closes the held line too. Without this, the original held line would be kept forever after a replayed change ended.

### Other edits
- config.ts: `changeRefOf`.
- loop.ts:
  - `ReplayResult` type;
  - `RunnerEffects.replayHeld`;
  - the `HistoryEntry` event `'replayed'`, with the new fields `from` and `live`.

## What I found about requeue on the server (no server change made)
- `server/src/cli/evolve-missions.ts` `finish()` (line ~388) calls `assertRunningChange(r)` (lines 307-314). That refuses:
  - `status !== 'running'` → `{ error: 'mission_not_running', status }`. A mission waiting for the owner has status `waiting_approval`.
  - `evolve.state` in `FINISHED` → `change_finished`. A held mission's state is `needs_owner`, which is in `FINISHED` (line ~166).
- So **today's server refuses a requeue of a mission waiting for the owner, on both counts**. On the live system approve's message after a failed replay will end "the mission could not be put back in the queue (mission_not_running): Retry the mission from its page" (today's path, as S11-R3 allows).
- Even if the server accepted it, `finish requeue` takes no state action: `plan(r.status, [])` would leave the status at `waiting_approval` with evolve state `queued`, and `next` claims only `status='running'` (CLAIM_SQL). Making "goes back to the queue" real needs a server change: a requeue edge from `waiting_approval` (e.g. `approvalDone` then requeue, or a dedicated CLI verb). That change is protected (evolve/protected.txt), and I made no server change.
- The approve code still asks for the requeue, so it works unchanged if the server accepts it later. The "goes back to the queue" message is reachable with the fakes only.

## Tests
New tests:
- loop.test.ts (fakes; the fake gets `replayHeld`, default a conflict, which sets the ref only for an equal-id ok):
  1. Main moved, clean replay, equal ids, the held line without `patchId`:
     - order: replay → `config` → `approved` → held ref deleted → baseWithTests → `guardTest:<replayed>` → deploy → finish completed → replay ref deleted;
     - `approved` once, and it is the first mission write;
     - the exact `replayed` line;
     - proof flags `[p…/live, replayed/live]`;
     - deploy input `{ ref r1, sha replayed, approve { replayed, live } }`;
     - deploy and end lines carry the replayed sha and live; went-live = replayed; finish evolve commit/base = replayed/live; the say text;
     - no refs left;
     - a second approve → "already handled", no second replay or approval.
  2. A replayed rollback: churn for the replayed commit with the held `patchId` and areas; the deploy line keeps the recorded `patchId` tag.
  3. Ids differ, conflict, failed, throwing replay: code 1 and the exact message shape, nothing approved, deployed or proved. The only mission write is `finish requeue` (exact text shape); held ref kept, no replay ref; no `replayed` or `deploy` line; a `replay_failed` note.
  4. Server refuses the requeue (`mission_not_running`) or the CLI throws → the message ends "Retry the mission from its page".
  5. Main unchanged → no replay (today's path; `replayHeld` would throw).
  6. Review Focus 4: a busy Guard after the replay → exit 4, `writes` empty, replay ref deleted, held ref kept; the next approve replays as `-r2` and deploys it. A refused `approved` after the replay behaves the same.
  7. The proof cannot run after a replay → re-held as the replay (r1, replayed, live); the held commit's ref is gone; the next approve deploys r1 without replaying.
- effects.test.ts (real git, temporary bare repo):
  1. Clean pick onto a moved main:
     - `ok`, with equal ids; each equals the id the test computes itself (`git diff | git patch-id --stable`);
     - ref set, parent = live, the files of both sides;
     - author kept, committer `axion-evolve replay`;
     - evolve/main and repo HEAD untouched;
     - `git worktree list` shows 1 entry and no `.replay-*` dir is left;
     - a second replay to the same ref is refused (create-only).
  2. Conflict → `{ ok:false, reason:'the cherry-pick conflicts in 1 file' }`; no ref, one worktree entry, no admin dir or leftover dir.
     Review Focus 3: a clean pick with the live change inside the held patch's context → `ok:false` (patch id differs), no ref, one worktree. The same pick with the live change outside the context → ok.
  3. trimHistory: an end of `-a1-r2` closes the `-a1` held line; another mission's or attempt's end does not.

### RED (the new tests against the code before this task)
I wrote the implementation before the tests. To get real RED output, I copied evolve/ to the scratchpad, put loop.ts, effects.ts and config.ts back to `2f3239bc^` (cfccaae3), and ran the new tests from this task's final test files:
- `node --test --experimental-strip-types --test-name-pattern="S11-R3" loop.test.ts` → `ℹ fail 7 ℹ pass 1`.
  - The one pass is "main unchanged → no replay", today's path, as expected.
  - The main replay test failed with `AssertionError: evolve/main moved from bbbb… to 9a9a… since this change was built; it cannot be deployed as is (Retry the mission for a fresh change)`, today's refusal.
- `… effects.test.ts` → `ℹ fail 3 ℹ pass 0`.
  - The replayHeld tests failed with `TypeError: w.fx.replayHeld is not a function`.
  - The trimHistory case failed because the held line of a replayed change stays.
- These failures are expected: the old code has no replay, so every moved-main approve is refused.

### Mutation checks
I also ran mutation checks after the implementation. Each mutation was applied in place, its tests run, and the file restored; `cmp` confirmed byte-identical restore.
- Command: `cd evolve/runner && node --test --experimental-strip-types --test-name-pattern="S11-R3" <file>`.

| Mutation | Tests failing | Test that caught it |
|---|---|---|
| M1: loop ignores the id check (`if (r.ok)`) | 1/7 loop | "the replay is not the approved patch" |
| M2: deploy `held.commit`/`held.ref` instead of the replay | 2/7 loop | the main replay test and the Review Focus 4 test |
| M3: replayHeld ignores the id check | 1/3 effects | "conflicting pick … patch id differs" |
| M4: the worktree is never removed | 2/3 effects | both real-git tests (`git worktree list` count) |

### GREEN
- Focused: `node --test --experimental-strip-types --test-name-pattern="S11-R3" loop.test.ts` → 8/8 pass; `… effects.test.ts` → 3/3 pass.
  - The 8th loop test came with `ab1c25bc`: the replayed line cannot be written after the ref was set → code 1, no mission write, no requeue, replay ref removed. A throwing `approved` or `guardBusy` after the replay → the replay ref is removed and nothing is deployed.
- Whole runner suite: `cd evolve/runner && node --test --experimental-strip-types *.test.ts`:
  - before `2f3239bc`: 763/763 pass;
  - before `ab1c25bc`: `ℹ tests 764 ℹ pass 764 ℹ fail 0 ℹ cancelled 0 ℹ skipped 0` (exit 0);
  - no warnings in the output;
  - this run already included the other implementer's committed golive and guard changes.

## Files changed
- evolve/runner/loop.ts (`replayOnto`, approve, types)
- evolve/runner/effects.ts (`replayHeld`, `trimHistory`)
- evolve/runner/config.ts (`changeRefOf`)
- evolve/runner/loop.test.ts (fake `replayHeld` and 7 tests)
- evolve/runner/effects.test.ts (3 tests)

## The Guard seam (read only)
- `axion-guard deploy` and `test` accept any plain ref (`isPlainRef` in guard/effects-git.ts: `[A-Za-z0-9][A-Za-z0-9._/-]*`, no `..`). `incoming/evolve-M-n-a1-r1` passes.
- The Guard checks no committer or author.
- An approval counts when `approvedSha === sha && approvedBase === live` (guard/deploy.ts:311). With `--approve <replayed> --approve-base <live>` both hold for the replayed ref.
- Nothing else in evolve/ uses `git worktree` on repo.git, so the `worktree prune` touches only stale replay entries.

## Self-review notes and concerns
1. **Requeue is refused on today's server** (see above). The live outcome of a failed replay is "Retry the mission from its page". "Goes back to the queue" needs a protected server change (a requeue edge from `waiting_approval`). The controller should decide whether that belongs in step 11 or later.
2. **TDD order:** the tests came after the implementation. The RED run above replays them against the code from before the task.
3. **`replayHeld` returns ok only when the ids are equal**, so the ref is never written for a non-matching replay. The interface in the brief allowed `ok:true` with differing ids. The loop still checks equality, and the fake tests cover the loop's check.
4. **The "handled" check now also treats a later `deploy` line of the mission as closing the held line**, alongside the suffix-aware end match. Every existing flow writes a new `held` line after any deploy that leaves the change held, so nothing that worked before is refused. A settle `end` line carries no ref, which is why the deploy rule is needed.
5. **The worktree checks out the whole live tree under `<changes>/.replay-*`** (as root, hooks off, global and system config off). Its cost is one checkout per replay. If approve is killed mid-replay, the directory and the worktree's admin entry under `repo.git/worktrees` are left behind. The runner's startup sweep removes everything under `<changes>/`, so it removes the directory. The admin entry stays until the next replay's `git worktree prune`; it is never a deploy input.
6. **New `note` line with outcome `replay_failed`** and a new `replayed` event; nothing that reads history treats them specially. They hold no task id or per-task data.
7. **Test fixtures:** some of my test fixtures went to `/tmp/claude-0` instead of the session scratchpad; they have been removed.
