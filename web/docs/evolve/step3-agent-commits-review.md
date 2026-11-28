# Review: AXION engineer commits M-142, M-147 to M-160 (no M-157)

Input: `agent-commits.diff` (14 commits, 31 files). Context read from `/home/luca/AXION` (branch improve-30h).

How I checked it: I read every patch and the code around it (LiveStatus, EmptyState, the hooks in `web/src/api/*`, AuthGate, the agent catalog loader, the scorecard cache, the api client, ChatView's older-page logic, the server's connect route, the rate limits and `cli/e2e-serve.ts`). I also applied the whole diff, in commit order, to a **scratch copy** of `web/` and `shared/` (its `node_modules` is a symlink to the repo's). All 14 commits applied cleanly in sequence, and `tsc --noEmit -p .` passes on the patched copy, so the hook signature changes compile against every caller. `node --check` passes on all 14 new scripts. I also ran `tsc --noEmit` once on the unpatched repo as a baseline; it passed. Afterwards `git -C /home/luca/AXION status --porcelain` was empty. I did not run any server or browser script.

## Summary table

| Commit | Mission | Verdict | One line |
|---|---|---|---|
| 54305ffe | M-142 | OK | Loading texts for Org Coverage, skill ratings and Ledger now sit in LiveStatus status/alert; markup unchanged; test plausible. |
| b1f10188 | M-147 | OK | The brief error in the task drawer is now an inline role=alert; test plausible. |
| 9aa85db5 | M-148 | Minor | Ledger load error and diff error are now announced. The diff alert sits inside an existing `aria-live="polite"` region, so it can be announced twice. |
| 92f0d014 | M-149 | OK | The AI Chat load-error EmptyState is wrapped in role=alert; test plausible. |
| 982335d5 | M-150 | Minor | Correct fix: a failed load no longer says "No tags yet." It adds a second role=alert beside the existing error banner. |
| c9511a6c | M-151 | Important (test only) | Product change is correct. Its test script cannot get past setup (its writer sign-in gets 202, new device pending). The Retry button also picks up the version-row styling. |
| 002f4d65 | M-152 | Minor | The failed preview is now role=alert with a marker, and the working path is unchanged. Small flake risk in the test (m9). |
| 204d47c3 | M-153 | Important (test only) | Product change is correct: the form stays locked and Retry reloads. The test's fail-once mock is used up by the StrictMode first effect run, so the test would fail. |
| 05ef8abf | M-154 | Important (test only) | Product change is correct for both channel and mission threads. Its test fails at setup for the same 202 reason as M-151. |
| 4d33e03c | M-155 | Important (claim unproven) | Safe, but the new branch can never be reached because AuthGate blocks the shell while the catalog is not loaded. The test passes through AuthGate's own alert, so it proves nothing about this change. |
| fba58c09 | M-156 | Minor | Retry calls the existing `refresh` correctly. It gives no feedback while retrying, and a second failure looks the same as the first. |
| 1f1d29b7 | M-158 | Minor | Bumping a key makes the diff Retry fetch both versions again (verified). The button is unstyled. |
| 26b982fc | M-159 | OK | The re-read now resets error and loading. Data is kept, so the brief card does not flash. The other caller is unaffected. Test plausible. |
| 5bc100b4 | M-160 | OK | Retry re-runs `cache.load` at the same tick. The cache allows this after a finished read (verified in scorecardCache.ts). The only caller is fine. Test plausible. |

Counts by commit: Critical 0, Important 4 (M-151, M-153, M-154, M-155; in none of them is the product code wrong), Minor 5 (M-148, M-150, M-152, M-156, M-158), OK 5 (M-142, M-147, M-149, M-159, M-160).
Counts by finding: Critical 0, Important 4 (I1 to I4), Minor 9 (m1 to m4, m6 to m10; m5 became I4).

## 1. Safety and security (all commits)

Nothing was found in any of the 14 commits.

- **Product code:** I found no new endpoint, no URL outside `/api/v1`, no `eval` or `Function`, and no reads of env, localStorage or sessionStorage. Nothing is sent anywhere new. Each Retry only calls again a GET that the same screen already made (`/missions/:id/ledgers`, `/ledgers/:kind/:n`, `/ledgers/:kind/versions?before=`, `/channels/.../messages?before=`, `/threads/:id/messages?before=`, `/agents`, `/chat-model`, `/missions/:id/delegation-briefs`, `/company/dimensions`). No auth, CSRF, role or permission check changed. M-153 makes the editor stricter: after a failed load it can no longer save on top of an empty form.
- **Scope:** every file change matches its title. M-154 also covers the mission Messenger threads (`missionControl.ts`, `Messenger.tsx`) as well as the channel chat. That is the same "load older messages" feature, so it is in scope.
- **Test scripts:** they talk only to `resolveBase()` (the e2e Vite at 5193 under `api-e2e.sh`). Route mocks only answer requests the page itself makes. Inside the browser they set the same localStorage keys the existing scripts set. They use the same test password (`script-pass-1`) as `_session.mjs`. There is no file, env or network access beyond that. Side effects stay in the throw-away e2e DB:
  - several scripts create a mission;
  - M-151 writes 101 ledger versions;
  - M-154 posts 55 messages;
  - M-159 posts a root delegation brief to the seeded mission M-126 if it has none.
- **Rate-limit workaround in tests:** the M-151 and M-154 scripts sign in again whenever a write returns 429. That way they get a new session, and with it a fresh per-session write budget (`server/src/ratelimit.ts`: ledgers 30 a minute, messages 60 a minute). It is test-only and limited to the throw-away e2e stack, and as written it does not work anyway (I1, I2). So it does not block the merge, but it is a pattern of getting around a server control. The cleaner fix is to raise the `ledgers` limit in `E2E_WRITE_LIMITS` (`server/src/cli/e2e-serve.ts:31`), as is already done for `messages`.
- I found nothing that serves the agent rather than the user.

## 2. Findings

### Important

**I1. M-151 test cannot run: the writer sign-in always gets 202**
`web/scripts/api-ledger-older-error.mjs:29-34, 45`.

`writer()` signs in as Luca from a fresh `request.newContext()`, which has no device cookie. The server (`server/src/auth/routes.ts:92-103`) treats an unknown device cookie as a new device in the `pending` state and answers **202 waiting**, even for an approved administrator. The existing `api-c88.mjs:33` says exactly this: "signIn() would connect the administrator again from a new cookie jar, which a new device must approve".

So `writer()` throws `writer sign-in failed: 202` on its first call. The script reports one "script ran to the end" FAIL and never checks the older-page alert or its Retry.

The e2e server only raises the `messages` limit (`cli/e2e-serve.ts:31`), so ledgers stay at 30 a minute and the script really does need several sessions.

Fix, either of:
- (a) Raise `ledgers` in `E2E_WRITE_LIMITS` and write everything through `p.request`. This is preferred, because there is no workaround.
- (b) Build each writer with `request.newContext({ storageState: await ctx.storageState() })` so it reuses the approved device cookie. I checked that this works: `newSession` (`server/src/auth/session.ts:21-30`) only inserts a new session row, and connect (`routes.ts:115`) revokes no other session. The browser page stays signed in, and each writer gets its own rate-limit bucket.

**I2. M-154 test cannot run: same 202 problem**
`web/scripts/api-chat-older-error.mjs:23-28, 39`.

The approach is the same, for member `Olderchat`. `signIn()` gets the user approved, which approves the devices pending at that moment. `writer()` then connects from a new cookie jar, gets a new pending device and a 202, and throws before any message is posted.

In e2e the messages limit is 5000 a minute, so one writer is enough. The simplest fix is to post with `p.request` (or a writer built from `ctx.storageState()`).

**I3. M-153 test would fail under the dev StrictMode double effect**
`web/scripts/api-ledger-load-retry.mjs:44-54`, together with `web/src/dialogs/defs/ledger-edit.tsx:57-66`.

`api-e2e.sh` serves the app with the Vite dev server, and `src/main.tsx` wraps it in `<StrictMode>` (React 19). When the dialog mounts, its load effect runs, is cleaned up (`live = false`), and runs again. That sends two `GET /missions/:id/ledgers`:

- the first gets the only mocked 500 (`failsLeft` drops to 0), but its result is thrown away because `live` is false;
- the second succeeds, so the form loads.

No alert appears, and most later checks fail ("role=alert banner", the Save title, inputs disabled, "offers Retry").

The agent handled this exact case in M-156 and M-159 (it fails every first-load request while a flag is set), but not here. Fix: fail while a flag is true, then clear the flag before clicking Retry. `api-ledger-diff-retry.mjs` (M-158) is **not** affected, because History's first effect run returns early while `to` is 0 and the fetch happens on a later re-render, which runs once.

**I4. M-155: the new branch is dead code and the test does not exercise it**
`web/src/pages/AgentProfile.tsx:38` and `web/scripts/api-agent-profile-retry.mjs:3, 37`.

`failed` only becomes true in `loadAgentsOnce()` (`api/agents.ts:59-64`), which sets `{loaded:false, failed:true}`. While `loaded` is false, AuthGate (`features/auth/AuthGate.tsx:54-63`) keeps the shell hidden and shows its own "The agent directory could not be loaded" alert with Retry, so AgentProfile never renders with `failed === true`. Background `loadAgents()` failures never set `failed`.

The test regex accepts `catalog|directory`, and its comment admits AuthGate's alert "may be the one shown". It passes only through AuthGate and says nothing about this change. The code is harmless and behaves as before, but the commit's claim (a Retry on the Agent Profile) is not true for any reachable state, and its test would report that it is. It could be kept for defence in depth; the test should then be reworded honestly, or dropped.

All four Important findings concern the evidence, not the product: the product code of these commits is correct. They are rated Important because these scripts are the only stated evidence for their commits. As written, two cannot start, one fails falsely, and one passes without touching the change. `verify-all.sh` lists its scripts by name, so merging them does not turn the suite red, but they give no coverage.

### Minor

**m1. M-148, M-158: the diff alert is inside a polite live region**
`web/src/features/mission/LedgerTab.tsx:156, 161`.

`.ld-diff` already has `aria-live="polite"`, and the new `role=alert` inside it can be announced twice (assertive, then polite) by NVDA/JAWS. Drop `aria-live` from the container, or keep the error as plain text inside it.

**m2. M-150: two alerts for one failure**
`web/src/dialogs/defs/failure-tags.tsx:120, 161`.

When the tags GET fails, the dialog already shows `<div class="oa-banner" role="alert">{error} Retry</div>` (line 120). The new "Tags not loaded." is a second `role=alert`, so a screen reader hears two alerts for one failure. The visible fix (no false "No tags yet.") is right. Make line 161 plain `dim` text, or drop the banner's role. Also, `data-tags-error` is a bare attribute and renders `data-tags-error="true"`. That is harmless, but it differs from the `=""` the other commits use.

**m3. M-151: the older-versions Retry is styled like a version row**
`LedgerTab.tsx:153`.

The Retry `<button>` has no `btn` class and sits inside `.ld-versions`. There, `.ld-versions button { width:100%; display:flex; border… }` and `.ld-versions button span { flex:1; color: muted; ellipsis }` (`c39-ledgers.css:41-43`) apply, so it draws as a full-width bordered row wrapped onto its own line inside the error text. Give it `className="btn sm ghost"`, or a selector the version-row rule does not match.

**m4. M-158: the diff Retry button is an unstyled native button**
`LedgerTab.tsx:161`.

The button has no class, so it renders as a native browser button inside the dark diff panel. Use `btn sm ghost` like M-159 and M-160 do.

(m5 was promoted to I4.)

**m6. M-156 (also M-148, M-151, M-158): Retry gives no in-progress feedback**
`web/src/features/settings/ChatModelSettings.tsx:49`.

`refresh` bumps `n`, but `useChatModelRoute` keeps the old `error` until the answer arrives. If the retry fails again with the same message, nothing visibly changes and nothing is announced again, so the user cannot tell whether Retry did anything. The Ledger tab's existing Retry (`bumpLedgers`) has the same pattern. Compare M-159, which clears the error and shows "Loading…" during the re-read. Consider clearing `error` and setting a loading state when a retry starts.

**m7. M-154: an older-page error can stay up after a thread restart**
`web/src/api/chat.ts:177-178`, `web/src/api/missionControl.ts:264`.

The reconnect "restart from the fresh page" branches spread `...x`, so an old `olderError` survives a restart. The "Could not load older messages" pill (`ChatView.tsx:586`) then stays up for a page that has not failed again. Retry still works because it uses the new cursor. Clear `olderError` in those two branches.

**m8. M-154, M-151: assertive re-announcement on every scroll at the top**
`ChatView.tsx:586`.

ChatView already asks for the older page again on every scroll event at the top, and that behaviour is unchanged. After a failure, each nudge at the top now unmounts the alert (loadingOlder becomes true) and mounts it again on the next failure. While the server is down, a screen-reader user hears "Could not load older messages…" assertively on every attempt. Consider not auto-requesting while `olderError` is set, so only Retry requests the page.

**m9. M-152 test: possible flake**
`web/scripts/api-attachment-preview-error-alert.mjs:876-880, 901-906`.

After `closeAll()`, `p.locator('[role="dialog"]').first()` could still be the closing "missing.png" dialog during its exit transition. The "no `[data-preview-error]`" check would then fail. The risk is low because the script sets `motion: 'reduced'`. Scoping the locator to the dialog with title `working.png` would remove it.

**m10. Test hygiene (M-159, M-153, M-158, M-148, M-151)**
- M-159 hard-codes the seeded mission `M-126` and may POST a root brief to it. That is fine on the e2e DB (`api-e2e.sh` resets it per script).
- The scripts that write data (missions, ledgers, briefs, messages) would also write to the live 5190 site if someone ran them directly from `/home/luca/AXION` without `BASE`, because `_base.mjs` defaults to live inside the integration tree. Existing write scripts share this risk; it is not new. Keep running them through `api-e2e.sh` only.
- The mocks use two body shapes. `{ code: 'INTERNAL', message }` matches the real envelope, so the client shows "mocked failure". `{ error: { code, message } }` has no top-level `code`, so the client falls back to "Request failed (500)." No test depends on the message text, so neither shape does harm.
- Setup assumptions I verified:
  - a new mission starts with zero ledger versions (`api-c39.mjs` "both ledgers are empty", then "Save version 1"), so `baseVersion: 0, 1, 2` is right;
  - ledger POSTs need no idempotency key (c39 posts without one);
  - the test hook `window.__axion.openDialog/closeAll` exists when `axion.testhook` is set (`src/main.tsx:14-23`);
  - the dialog keys `attachment-preview` (`missions.tsx:592`) and `failure-tag` exist;
  - `data-testid="delegation-brief"` (`DelegationBriefCard.tsx:25`) and `data-dialog="chat-dock"` (`ChatDock.tsx:57`) exist;
  - `HierarchyNodeDto.instanceId` exists (`shared/contracts/src/api.ts:170`);
  - the brief POST takes `{ toInstanceId, brief }` (`server/src/delegation/routes.ts:12-15`);
  - `M-126` is a seeded fixture mission, and the URLs `sub=dimensions`, `sub=policies` and `/agents/planner-01?tab=performance` are used by existing scripts.
- Not verified: whether the M-159 fallback root brief passes the server's scope checks (it only runs if M-126's task has no brief; the demo seed probably has one), and the `.thread-count` / `data-has-older` behaviour in M-154 beyond reading `ChatView.tsx`.

## 3. Correctness notes (checked, no finding)

- **M-148 to M-158 Ledger, four commits on one file:** the final file keeps every change (LiveStatus loading, the wrapped load error, the older-page alert with Retry, the diff alert with Retry). None undoes another. M-148's test check `class === 'dim ld-none'` still holds after M-158, and its `/Could not load both versions/` regex still matches with the trailing " Retry".
- **M-151:** `fetchVersionsPage` changed from `T | null` to `{ok,…}`. Its only caller is LedgerTab, which is updated, and tsc passes. The error is keyed per mission and kind and cleared on success. The Retry is disabled while `loadingMore`, so it cannot double-request.
- **M-153:**
  - Retry stays reachable: `srvErr` is only cleared by `touch()` (inputs disabled, Save disabled because `err` is set) or by `retryLoad`.
  - `loaded` stays false on failure, so every input, Switch and "Add step" stays disabled.
  - A second failure shows the banner again.
  - Success clears both flags.
  - Cancel and Close still work, so the form is never stuck.
- **M-154:**
  - Retry goes through `requestOlder`, which checks `hasOlder`, `!loadingOlder` and `armed` and captures the scroll anchor. A request cannot be sent twice.
  - `olderError` is cleared at start and on success.
  - The alert only renders when `!loadingOlder && olderError && onLoadOlder`.
  - The new `ChatThreadView` prop is optional, so its other callers (ChannelChat, Messenger) compile and behave the same.
- **M-156:** `refresh` and `RefreshCw` already existed in ChatModelSettings (lines 3, 30, 69), so no new import was needed.
- **M-158:** `fetchLedgerVersion` does not cache, so bumping `diffRetry` in the key sends two new GETs with the same From and To. The old result is ignored because `cur` is keyed.
- **M-159:**
  - The effect's `setState` returns the same object when already `loading && !error`, so the first mount does not re-render and there is no loop.
  - Data is kept during the re-read, so the brief card stays up.
  - The other caller (`missions.tsx:340`, which only reads `.data?.kinds`) is unaffected.
- **M-160:** `cache.load` removes the `inflight` key in `finally`, and `put` accepts the same tick (`cur.tick > tick` is false), so the retry lands. A newer tick still wins. The deps changed from `[key, w, department]` to `[key, query]`, which is the same. The only caller is Dimensions.tsx, and tsc passes.
- **M-150:** the success path is unchanged: loading text, then "No tags yet." or the list. Only the `!data && error` case changes, from "No tags yet." to "Tags not loaded."
- **M-152:** the image, video and audio paths are unchanged. Only `failed` switches to LiveStatus.
- **HTML validity:** no new `<div>` (LiveStatus) ended up inside a `<p>` or `<span>`. The places are `li`, `div` and the Modal body.

## 4. Tests: would they test the claim?

| Script | Judgement |
|---|---|
| h6-live-loading.mjs (M-142) | Same structure as the existing `api-livestatus-loading.mjs`; plausible pass; meaningful. |
| api-brief-error-alert.mjs (M-147) | Plausible; meaningful (role=alert and inline display). |
| api-ledger-error-alert.mjs (M-148) | Plausible; meaningful (both alerts). |
| api-chat-model-error-alert.mjs (M-149) | Plausible; meaningful. |
| api-failure-tags-error-alert.mjs (M-150) | Plausible; meaningful (no "No tags yet." on failure). |
| api-ledger-older-error.mjs (M-151) | **Cannot run**: the writer sign-in gets 202 (I1). |
| api-attachment-preview-error-alert.mjs (M-152) | Plausible; small flake risk (m9). |
| api-ledger-load-retry.mjs (M-153) | **Would fail**: StrictMode uses up the single mocked failure (I3). |
| api-chat-older-error.mjs (M-154) | **Cannot run**: the writer sign-in gets 202 (I2). |
| api-agent-profile-retry.mjs (M-155) | Would pass, but only through AuthGate's alert, so it does not test the change (I4). |
| api-chat-model-retry.mjs (M-156) | Plausible; handles StrictMode; meaningful. |
| api-ledger-diff-retry.mjs (M-158) | Plausible (the fail-once mock is safe here, see I3); meaningful, and it also checks that both GETs are sent again. |
| api-brief-retry.mjs (M-159) | Plausible; handles StrictMode; meaningful (loading shown during the re-read). |
| api-dimensions-retry.mjs (M-160) | Plausible (the cache dedupes the StrictMode double load); meaningful. |

## 5. Overall verdict

**Merge, with follow-up fixes.**

No Critical issue, and no safety or security concern in any commit. The product code is correct in all 14 commits, and the patched tree type-checks. Follow-ups, in priority order:

1. Fix the three test scripts (I1, I2, I3) so the claims of M-151, M-153 and M-154 are actually verified. For I1 and I2, prefer raising the e2e `ledgers` limit over the re-sign-in workaround. Then run all 14 scripts through `api-e2e.sh` once, since none has ever been run.
2. Rework or drop the M-155 test so it does not pass through AuthGate, and decide whether to keep the unreachable branch (I4).
3. Small UI and a11y polish: duplicate alerts (m1, m2), button styling (m3, m4), retry feedback (m6), the stale or repeated older-page alert (m7, m8).
