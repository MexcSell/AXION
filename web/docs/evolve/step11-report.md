# Evolution step 11 (approvals and go-lives at 20 cycles a day): report

Date: 2026-12-04. Written for the owner.

- **Design:** `2026-12-03-step11-design.md` (rulings S11-R1..R7). **Plan:** `2026-12-03-step11-plan.md`. **Branch:** `evolve-step11`.
- **Live since 2026-12-04 00:25Z:** commit `394a5f73`, switched by `evolve/golive.sh` in one command you ran (exit 0).
- **Evidence:** `step11-evidence/exit-check.md`.
- **Ledger:** `ledgers/2026-12-03-step11-plan/progress.md` (every ruling, parked finding and review).

## Result

**Step 11 is done.** (Updated 03:10Z: your approve of M-252 went live; all four exit checks pass.) You asked for the go-live and approval problems of step 10 to be
fixed. On live now:

- A browser test's own request to its test server (`p.request.fetch(`) no longer gets a change held for your approval (the
  reason M-252 was held).
- `axion-evolve approve` waits for the runner (up to 60 minutes; the runner and a running benchmark yield to it), stops waiting if
  the runner is paused, and refuses at once a mission with nothing held. When main moved since the change was built, it replays
  the exact patch you approved onto the new main and deploys it only if git's patch id is the same.
- golive runs one at a time, takes over its own earlier pause after a failed attempt (no `axion-evolve resume` in front), and
  writes every line to its log; seen on its first live run.
- `axion-guard test` gets more time for long script lists (up to 2 h).

| Exit check (design §4) | Result |
|---|---|
| 1 Tests per ruling | **Pass.** Runner 768/768, Guard 319/319, bench and outcomes 57/57, server and web type checks clean |
| 2 One `golive.sh` command; the controller checked first | **Pass.** 00:13–00:25Z, exit 0; idle after 34 s; every golive line in its log |
| 3 M-252 approved after main moved: replayed, proved and live | **Pass.** Your approve waited 17 min for M-259, replayed M-252 from `498cf878` onto `1d74be01` as `0bc0457f` (git patch id equal), proof passed, live 02:29Z, kept 02:30Z |
| 4 The loop kept shipping | **Pass.** M-258, M-259, M-260 live and kept; a cycle 00:49–01:53Z and the next from 02:52Z; no cycle was stopped for the approve |

## The day (2026-12-03/04, UTC)

| Time | What happened |
|---|---|
| ~17:55 | Step 10 closed; your approve of M-252 at ~18:25 could not deploy (a cycle held the lock and main had moved) |
| 18:35 | Step 11 design and plan (after an independent review of the approach) |
| 18:37–19:00 | 4 tasks: scanner, approve wait, golive + test cap in parallel; then the replay; each reviewed (golive needed one fix round) |
| 19:3x–20:08 | Whole-branch review (one important finding, below), one fix wave, re-review clean |
| 20:10–23:46 | Waited for a cycle's repeat run before sending the line; meanwhile M-254..M-257 went live and were merged in |
| 00:13–00:25 | Your golive line: live, exit 0 |
| 00:45–02:15 | M-258 and M-259 live; a cycle (child v23 refused after its repeat run) |
| ~01:58–02:30 | Your approve of M-252: waited for M-259, replayed onto the moved main, proved, live 02:29, kept 02:30 |

## How it was built

Four tasks by fresh implementers (three in parallel, the replay after the approve wait), each reviewed; golive needed one fix
round (a background `tail` kept golive's lock after a hard kill). The whole-branch review found one important problem: a waiting
approve could take the runner's lock inside golive's window, so the install would refuse and golive would end stopped and paused.
The fix wave made approve stop waiting under a pause and run its refusal checks before any replay, made an approve of a mission
with nothing held refuse at once, let a benchmark waiting for a busy Guard yield too, corrected golive's message for an install
that refused before changing anything, and repaired a server test fake (my own suite run found the server type check failing;
the Guard would have rejected the deploy).

## Rulings I made on your behalf (each: what it costs if wrong)

- **S11-R1** A browser test's own `.request.fetch(` is not a network flag; any other `fetch(` on the line and a literal outside
  URL still are. Cost: a test could reach a host through a URL in a variable, exactly as `.request.get(` always could.
- **S11-R2** approve waits (default 60 min) and the runner yields; the benchmark's yield stop does not count toward the day's
  hold. Cost: an approval can cost the cycle that was running.
- **S11-R3** approve replays the approved patch onto a moved main, bound to git's patch id. Cost: none for safety (the patch is
  byte-for-byte the approved one, then proved and checked by the Guard).
- **Narrower than I first told you:** if the patch no longer applies, nothing is deployed and the mission must be retried from
  its page; the server does not let a mission waiting for approval go back to the queue, and I did not change the server in this
  step. A rebuilt change that is held again needs a new approval.
- **S11-R4/R5** golive's lock, the takeover of its own earlier pause (exact format only, no quota pause), every line logged.
  Cost: none.
- **S11-R6** The test cap scales (30 to 120 min); deploy checks keep 30. Cost: a long test holds the Guard for up to 2 h; pause
  the runner before a long test by hand.
- **S11-R7** M-252 kept held as the live test. Cost: none.
- **Ledger rulings while building:** the four tasks' order (three in parallel, as you asked); a stronger model for the replay
  task and its review; the server fake fix, the waiting-approve fix and two must-fix minors in the one fix wave; the waiting for a
  cycle's repeat run before sending the golive line (about 3.5 h, during which four real changes shipped); closing now with check
  3 open.

## Parked (known, recorded, not fixed)

- A mission waiting for approval cannot be put back in the queue by approve (a server change); a non-applying replay needs a
  Retry on the page.
- An opaque reason when the approved patch is already on main; a transient replay failure (disk, timeout) is treated like a
  patch that no longer applies; a few history-line tidy-ups after a refused replay.
- The scanner does not flag the shorthand `{ fetch }` (pre-existing, app code included).
- An owner pause whose whole reason is exactly `golive <12 hex>` looks like golive's own and would be taken over.
- Minor review findings, each in the ledger.

## Incidents and disclosures

- **D1. Your first approve of M-252 (~18:25Z, before step 11) changed nothing:** a cycle held the runner lock and main had moved;
  I had sent the line without checking either. Step 11 exists to make that work.
- **D2. Two approve pastes after go-live did not run on the host** (no output file, no session, no history line). Your terminal
  was still showing golive's finished window, which waits for Enter. Nothing changed.
- **D3. A cycle's run was stopped by golive's pause at 00:13Z** (it restarts later); I had waited 3.5 h for the earlier one.

## What you do now

Nothing for step 11. Your terminal shows approve's `exit 0`; you can close it.
