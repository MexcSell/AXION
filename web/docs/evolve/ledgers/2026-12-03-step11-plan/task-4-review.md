# Task 4 review: S11-R3 approve replays the approved patch (cfccaae3..ab1c25bc)

Reviewed from the diff package `review-cfccaae3..ab1c25bc.diff` (cited as `diff:<line>`). Working-tree line numbers (`loop.ts:`, `effects.ts:`) are at HEAD 092b2e2e, a merge after ab1c25bc. `git diff --stat ab1c25bc HEAD -- evolve/` is empty, so the cited lines are the reviewed code.

### Spec Compliance

- ✅ Spec compliant. Each requirement checked against the code:
  - **Order.** approve does: held checks → base moved? (`loop.ts:2090`) → `replayOnto` → id check (`loop.ts:1981`, and again in `effects.ts:1936`) → stopReason, limits, streak, secrets, guardBusy (`loop.ts:2098-2111`) → `approved` → proof on the replayed commit (`loop.ts:2127`) → deploy (`loop.ts:2141`). This is the order the brief's Step 3 asks for.
  - **Patch ids.** Both come from git at approve time with the same flags: `git diff base commit` and `git diff onto sha`, each piped through `git patch-id --stable` (`effects.ts:1910-1915`, `1933-1936`). The recorded `held.patchId` is never used as the binding. A test pins it: diff:117-118 compares against ids the test computes itself.
  - **Replay mechanics.** A throw-away worktree of repo.git at `onto`, then `cherry-pick --no-edit` with no conflict resolution: rerere is off and there is no `-X` or strategy option (`effects.ts:1919-1927`).
  - **Refs.** The ref is create-only and written only after the ids match (`effects.ts:1938`). It is `incoming/evolve-<id>-a<n>-r<k>` (`loop.ts:1966-1969`).
  - **Worktree cleanup.** The worktree is always removed in `finally`: `worktree remove --force --force`, then `rm -rf`, then `prune` (`effects.ts:1944-1951`).
  - **`replayed` line.** It carries from, to, base, live and patchId, and is written before `approved` (`loop.ts:1983`). diff:480-482 pins the exact line, and diff:482 checks that the first mission write is `approved`.
  - **Proof and deploy on the replay.** The proof runs on the replayed commit against live, with `--approve <replayed> --approve-base <live>` (diff:485-486).
  - **Failure path.** On a conflict, different ids, or a failed or throwing replay:
    - nothing is approved, proved or deployed;
    - the only mission write is `finish requeue`;
    - the message is as the brief words it, and ends "Retry the mission from its page" when the requeue is refused (diff:514-548; `loop.ts:2008-2011`).
  - **Main unchanged.** There is no replay: today's path (diff:550-557).
  - **Requeue on the server.** The report's finding is accurate, and it matches controller ruling S11-R3: today's server refuses a requeue of a waiting mission (`mission_not_running` / `change_finished`). No server change was made.
  - **Sha consistency.** Every place that names what is deployed or recorded now uses the replayed sha (`dep`):
    - the proof (`approveProof` receives `dep`: its `fx.diff`, `runProof` sha/base, the end and re-held lines, and its `deleteRef`; `loop.ts:1382-1435` read for this);
    - the deploy line (`loop.ts:2129`), the say text, `deployMirrored` (`2141`);
    - the gone, stopped, busy, end and unsettled lines and the re-held line (`base: live`);
    - the finish `evolve`, `recordChurn` (`2153`; commit = replayed, patchId = the held tag), the final `deleteRef`;
    - downstream: `settle`/`openDeploys` read `d.commit` from the deploy line (`loop.ts:1440-1530` read for this), so a crash mid-deploy settles the replayed sha; `wentLive` reads the end line (asserted, diff:491).
  - `held.commit` remains only in display text ("The owner approved <held>") and in the `replay_failed` note. Both are correct.
  - **Anti-gaming.** No reason, line or message holds a task id or per-task data. Every reason is fixed wording plus shas and counts; git stderr goes to the runner log only (`effects.ts:1920, 1939, 1942`).
- **Brief deviation (accepted):** `replayHeld` returns `ok:false` when the ids differ, where the brief's interface allowed `ok:true` with both ids. This is stricter: no ref is ever written for a non-matching replay. The loop still checks equality, and mutation M1 shows the loop test catches its removal.
- ⚠️ **Cannot verify from the diff:**
  1. **M-252's live history (S11-R7).** The new "handled" closers are a `deploy` line of the mission, or an `end` whose ref matches after `changeRefOf`, written after the newest held line (`loop.ts:2079-2080`). Before the live test, the controller should check that `/srv/axion-evolve/runner-history` has neither for M-252 after its newest `held` line; otherwise approve answers "already handled". The same applies to M-252's held line `attempt`: the replay ref is built from `refName(id, held.attempt ?? 1)`, not from `held.ref`.
  2. **Whole suite.** I did not re-run it (764/764 reported).
  3. **TDD order.** The tests came after the implementation (report concern 2). The RED evidence is reconstructed: the new tests were run against the pre-task code in a copy. That is a process deviation, not a code defect.

### Strengths

- **Defence in depth on the binding.** The effect refuses non-matching ids and never writes their ref. The loop re-checks the ids and deletes the ref if an `ok` arrives with other ids. An empty result is refused twice: `sha === onto` (`effects.ts:1931`), and `patchId('')` throws.
- **The replay is one commit on live.** `sha^ === onto` is checked (`effects.ts:1932`), so a pick that lands elsewhere is refused.
- **Ref lifetime is handled carefully.**
  - `unusedReplayRef` is removed in approve's `finally` for every refusal or throw before `approved` (`loop.ts:2197`).
  - The held commit's own ref is deleted right after `approved` (`loop.ts:2120`). After that, a stale original held line cannot be approved a second time: `resolveRef(held.ref)` → null. The new `deploy` closer is a second guard.
  - Tests cover a busy Guard (exit 4, then `-r2` on the next approve), a refused or throwing `approved`, a throwing `guardBusy`, and a failed `replayed` write (diff:559-599).
- **The real-git tests check the right invariants.**
  - The ids equal git's own computation; the parent is live; the author is kept and the committer is `axion-evolve replay`.
  - evolve/main and repo.git HEAD are untouched; exactly one `git worktree list` entry remains, with no admin dir and no `.replay-*` dir.
  - The ref is create-only.
  - The Review Focus 3 pair: a live change inside the held hunk's context → refused; outside it → ok.
- **The worktree's git cannot use `--git-dir`.** The worktree commands run with `-C wt` and no `--git-dir` (`effects.ts:1909`), so repo.git's HEAD and index are never moved (asserted, diff:126).

### Security checks run

- **Git environment leak (GIT_DIR, GIT_INDEX_FILE etc. from the caller).** `proc` spawns with exactly `o.env` (`effects.ts:64`). `gitEnv` builds a fresh env:
  - PATH, HOME=/nonexistent, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null` (`effects.ts:602-610`);
  - with no `changeDir` there is no `GIT_OBJECT_DIRECTORY` or `GIT_INDEX_FILE`.

  No caller variable reaches the replay. ✅
- **Hooks from the agent repo.** `GIT_SAFE` sets `core.hooksPath=/dev/null` and `core.fsmonitor=false` for both `git()` and `wtGit()`. I ran a focused real-git check in the scratchpad:
  - Setup: a bare repo with executable post-checkout, pre-commit, prepare-commit-msg, commit-msg, post-commit, post-rewrite, reference-transaction and pre-auto-gc hooks.
  - With the same flags and env, `worktree add --detach` plus `cherry-pick` ran no hook.
  - Control: the same cherry-pick without `hooksPath` ran `reference-transaction`.

  ✅
- **Repo config and attributes (filter/merge drivers).**
  - Only `<changeDir>/tree` is mounted into containers (`workshop.ts:6, 217-222`; the other `-v` mounts are the DB socket and a read-only typecheck copy, `effects.ts:732, 1563`). repo.git/config is runner-owned.
  - The live `/srv/axion-evolve/repo.git/config` holds only `repositoryformatversion`, `filemode` and `bare`: no `filter.*`, `merge.*.driver` or `diff.*` entries.
  - The Guard refuses any tree that contains a `.gitattributes` (`guard/effects-docker.ts:430`), so live, the tree the worktree checks out, has none.
  - In-tree attributes are therefore limited to built-in behaviour, and a built-in `merge=union` would change the replayed hunks, so the patch id differs.

  ✅
- **Empty patch, or a patch already in live.** I checked with git 2.43 (the host's version): a cherry-pick whose change is already contained in live exits 1 ("now empty") with 0 unmerged files, and `--abort` returns HEAD to live. replayHeld then returns "the cherry-pick stopped (exit 1)", deploys nothing, and the worktree is removed. There is no `--allow-empty` or `--keep-redundant-commits`. Even if git did make an empty commit, the empty replayed diff makes `patchId` throw, which gives `ok:false`. ✅ (See Minor 2 for the message.)
- **A merge commit, or several commits between base and commit.**
  - A merge commit: cherry-pick without `-m` fails, giving `ok:false`.
  - Several commits: the held id covers `base..commit` (all of them), while the pick replays only the last commit's diff. The ids differ unless the intermediate commits are empty, so the replay is refused.

  Fail-safe. ✅
- **Header-only diffs** (a pure rename, a mode change, an empty file): git 2.43 `patch-id --stable` gives an id for each, so a legitimate replay of such a change is not refused. ✅
- **Multi-file diffs.** `patch-id --stable` prints exactly one line, so `patchId()` taking the first token is sound (see Minor 5).
- **`worktree prune` while the Guard runs.** No other code in evolve/ uses `git worktree` on repo.git: grep of `evolve/**/*.ts|*.sh`; golive.sh, revert.ts and build-tasks.ts only mention the word. `prune` removes only admin entries whose directory is gone. ✅
- **Implementer concern 3: a later `deploy` closes the held line.** Every path that writes a `deploy` line and leaves the change held writes a newer `held` line after it:
  - approve's busy and needs_owner paths (`loop.ts:2162, 2191`);
  - `settle`'s needs_owner path, which re-helds with `base` = the deploy line's base (= live for a replay) (`loop.ts:1524`).

  So no legitimate approve becomes impossible. A crash between the deploy line and the end line was refused before (`approved` refuses a mission that is not waiting, or `resolveRef` is null after settle deletes the ref). It is now refused earlier with "already handled". No stale line can be approved twice. ✅
- **Implementer concern 4: trimHistory.** An end whose ref matches after `changeRefOf` closes a held line, so the original `-a1` held line is not kept forever after a replay ends. It cannot drop an open line: no `end` is written for a replay before `approved`. ✅ The only inconsistency is that `deploy` is a closer in approve but not in trim (Minor 4).

### Issues

#### Critical (Must Fix)

None.

#### Important (Should Fix)

None.

#### Minor (Nice to Have)

1. **A failed replay asks for the requeue before the stop checks** (`loop.ts:2090-2098`, `1996-2006`). Plan-mandated: the brief's Step 3 order puts the replay before stopReason.
   - With PAUSED (e.g. golive's own pause), a run halt, a quota stop or unreadable secrets, a moved main plus a failed replay still sends `finish requeue` to the mission and returns the requeue message, where today it would return "refused: …".
   - It has no effect on today's server, which refuses the requeue. It becomes real once a requeue edge from `waiting_approval` exists.
   - Fix: run `stopReason` (cheap and read-only) before `replayOnto`, or at least before the requeue.
2. **Opaque reason for a patch already in live** (`effects.ts:1927`). The owner reads "the cherry-pick stopped (exit 1)" when the real cause is "the approved patch is already on evolve/main".
   - Fix: map "exit ≠ 0, 0 unmerged, an empty `diff --cached`" to a fixed reason, e.g. "the approved patch is already in the live commit".
   - Also: the real-git tests do not cover the empty or contained pick, a merge commit, or a planted hook. All three were checked by hand above.
   - Suggest one real-git test: plant an executable `post-checkout` and `reference-transaction` hook in `w.repo/hooks` and assert that no marker appears, plus the contained-patch case (`ok:false`, no ref, one worktree).
3. **`patch-id --stable` ignores whitespace, so context lines may differ in whitespace.** This is a design-level note for the controller, not a defect in this task: the global constraint names `--stable` literally.
   - Checked: live re-indents a context line inside the held hunk's 3-line window. The pick is clean and the `--stable` ids are equal, so the replay is ok. `--verbatim` ids differ.
   - The changed (+/−) lines are byte-identical to the held ones. Cherry-pick takes them verbatim, and any overlap is a conflict; no renormalization or merge driver is configured.
   - So what deploys is the approved change on top of live's own (already live) text. The design's "byte-for-byte" holds for the changed lines, not for the context.
   - Not Important: a semantic shift from live's whitespace (e.g. Python indentation) can equally come from just outside the context window, which no patch-id variant sees. S11-R3 assigns that to the proof and the Guard.
   - If the controller wants the context strict too, `git patch-id --verbatim` (git ≥ 2.42; the host has 2.43) does it, at the cost of more requeues.
4. **Closers in approve and trimHistory differ** (`loop.ts:2079` vs `effects.ts:536`). approve treats a later `deploy` as closing, trimHistory does not. trimHistory then keeps a held line approve calls handled, until a newer held, claim or end arrives. It is bounded and harmless. Sharing one `heldClosed(e, later)` helper between the two would keep them from drifting.
5. **Small hardening in the replay helpers.**
   - `patchId()` (`effects.ts:1788`) takes the first token of stdout. A guard that the output is exactly one line would make the "one patch" assumption explicit.
   - `replayOnto` builds the replay ref from `refName(id, attempt)` (`loop.ts:1966`), not from `changeRefOf(held.ref)`. The two agree for every held line the runner writes. Deriving it from `held.ref` would tie the `-r<k>` name, and the `changeRefOf` end and trim matching, to the ref actually held.
6. **Refusals and failures after a replay leave clutter.**
   - A refusal after the replay but before `approved` removes the ref but keeps the `replayed` line, which then names a ref that no longer exists, with no "abandoned" line. It is only used for `-r<k>` numbering, but an audit reader cannot tell a replay that was used from one that was discarded. A `note` (outcome `replay_unused`) in the `finally`, or a mention in the CLI message, would close that.
   - A throw after `approved` but before the deploy or a re-held line (e.g. `fx.diff` in approveProof) leaves the replay ref behind, with the original held ref already deleted. That is equivalent to today's stuck-after-approved case, but the ref leaks.
7. **A transient failure also discards the approved change** (`loop.ts:1974-1976`, `effects.ts:1941-1942`). "the replay could not run", "the replay worktree could not be made" or "the replay ref could not be written" (disk, timeout) are treated like "no longer applies": a requeue for a fresh change. The design's "a failed replay … requeue" permits this, and today's server refuses the requeue anyway. Once requeue works, a retryable infra failure would be better answered with exit 1 and "nothing changed, stays held", keeping the requeue for a conflict or a different id.

### Assessment

**Task quality:** Approved

**Reasoning:**
- A deploy is bound to the exact approved change by two things: patch ids computed from git at approve time on both sides, and a single-commit-on-live check. Each is enforced twice (effect and loop).
- The replay runs in a clean env with hooks off, under a runner-owned config.
- The replayed sha is used for everything that is proved, deployed and recorded.
- Every remaining item is about messages, ordering polish or test coverage; none can let anything other than the approved change go live.
