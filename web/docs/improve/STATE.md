# Improvement loop state (resume from here)

## Evolution step 14 (power with headroom): live 2026-12-07 12:36Z (`88cc7774`, schema 74), report `web/docs/evolve/step14-report.md`, `release_1.11.0`
- Build (S14-R1..R3): a trial Guard build from T14 (`d429e464`) gave 55 qualifying tasks, 38 new. Reserve v2 =
  `evolve/bench/reserve.json` (base R14 `fe690691`); v1 in `reserve-v1.json`. Screening (go-live 1 `97d372f4`): 114 of 114
  results (3 per task) in 193.8 of 200 min.
- `evolve/bench/tasks.json` = v5 (go-live 2; base B14 `ca2daf17`, T14's tree merged `-s ours`): 16 train, all observed varying
  on screening counts, 8 holdout (5 filled). v4 is in `tasks-v4.json`; v1..v4 and both reserves are forbidden to strategies.
- Budget (S14-R7): weekly bench minimum 120 (0 = no limit; migration 0074), cycle reserve 110.
- Bars unchanged: set (a). `calibration.json` = v5's first 16 complete train runs on B14 (S14-R6). Its test asserts that the
  error bounds hold and pins the failing "+0.30" and power figures.
- Exit checks: 1-5, 7 and 8 pass; **6 fails**. At (a), +0.15 passes 13.4% / 11.0% and +0.30 passes 28.4% / 26.6%; no set of the
  list meets them. Measured: 10 of 16 train tasks always solved. Cause: selecting on 3 screening runs per task picked lucky
  misses.
- Ledger `web/docs/evolve/ledgers/2026-12-06-step14-plan/`. README.md and VERSION.md at the repo root are kept current at every
  release.
- Next (step 15, owner's roadmap 2026-12-10, run over Remote Control): the six parts of a step move into AXION itself (design
  with rules fixed before data, trial-Guard build and screening, calibration math, code review, go-live preparation with the
  root command left to the owner, release writing). The power fix (many more screening runs per task) is the first job. The
  steps after that: steps continue from the website, then AXION runs its own steps; the owner is notified when that is ready.

## Evolution step 13 (an informative train set): live 2026-12-06 15:23Z (`32c80e9d`, schema 73), report `web/docs/evolve/step13-report.md`, `release_1.10.0`
- Screening (S13-R1/R2, go-live 1 `455bba4a`): purpose `screen` (migration 0073) ran each of the 34 reserve tasks
  (`evolve/bench/reserve.json`, base R `5630c7c9`) 3 times in idle ticks: 102 of 102 results in 168 of 200 min.
- `evolve/bench/tasks.json` = v4 (go-live 2 `faa3f88e`; base B13 `0619ffed`, B12's tree merged `-s ours`): 16 train, all observed
  varying (11 from the reserve, 5 from v3), chosen by `reselect.ts` (p~ = (s+1)/(n+2), varying first); v3's 8 holdout unchanged;
  v3 in `tasks-v3.json`; v1..v3 and the reserve forbidden to strategies.
- Re-judge budget (S13-R6): 80 min reserved per member, 320 per base; a started member is never cut.
- Bars (one source `SEQUENTIAL` = contract `EVOLVE_SEQUENTIAL`): go 1, continue2 3/2, pass2 5/2, pass3 5/3 = set (a), chosen by
  `chooseBars` on v4's first 8 complete train runs (`calibration.json`, base B13); go-live 2 had shipped (b) from the provisional
  calibration, go-live 3 put (a) back (S13-R5). `powerMet` (+0.15 per task ≥ 50%) is reported, not asserted.
- Exit checks: 1–4, 6, 7 pass; **5 fails on power** (+0.15 passes 46.8% / 45.5%; no set meets it on both shapes; (e) 50.8 / 47.2).
  Measured: 5 of 16 train tasks constant; disagreement same 37.5% (1 pair), cross 34.5%, luck-only 30.3%.
- Parked: power; weekly minimum 60 < the 80 reserve (M2); cycle reserve 70 < a ~105-min v4 cycle (M6); fixture ids' shape (M8).
  Ledger `web/docs/evolve/ledgers/2026-12-05-step13-plan/`.
- Next (step 14): power — replace the constant train tasks with new varying ones (trial Guard build), fix M2/M6, and a bar rule
  that may consider (e) under the 2% bound, fixed before data.

## Evolution step 12 (task set v3): live 2026-12-04 18:03Z (`78c7ca60`, schema 72), report `web/docs/evolve/step12-report.md`, `release_1.9.0`
- `evolve/bench/tasks.json` = v3 (bench base `363189c6`, 16 train + 8 holdout, `checkNames` per task: the new names the check
  uses, given in the mission text); v2 unchanged in `tasks-v2.json`, v1 in `tasks-v1.json`; all three forbidden to strategies
  (a valued data name also forbids its bare attribute). Built only on a trial Guard (`build-tasks.ts --version 3 --old-sets …`).
- Bars (one source `SEQUENTIAL` in calibrate.ts = contract `EVOLVE_SEQUENTIAL`): go 1, continue2 3/2, pass2 5/2, pass3 5/3.
  `calibration.json` = v3's 8 complete train runs; every S12-R7 bound met (no second golive). One-off cap 180 min, seeds the
  old pool's best (≤ 3).
- Exit checks 1..6 passed. One-off 18:23–23:23Z (141 min, M = 4, pool v1, v14, v18, v23). Measured: same-strategy 37.5% (1 pair)
  vs cross 20.1% (no separation shown yet); 8 of 16 train tasks constant. Parked: re-judge budget (60, 45 reserved per member) too small for 16 tasks.
  Ledger `web/docs/evolve/ledgers/2026-12-04-step12-plan/`.
- Step 13 followed (see above).

## Evolution step 11 (approvals and go-lives at 20 cycles a day): live 2026-12-04 00:25Z (`394a5f73`, schema 72), report `web/docs/evolve/step11-report.md`, `release_1.8.0`
- S11-R1: a browser test's own `.request.fetch(` (web/scripts) is not a network flag. S11-R2: `axion-evolve approve <id>
  [--wait <min>]` (default 60) waits for runner.lock via APPROVE-WAITING (tick and bench yield, not a counted stop); stops
  waiting under PAUSED/quota; refuses at once with nothing held. S11-R3: a moved main → the held commit is replayed onto live and
  deployed only if `git patch-id --stable` is equal; else nothing deployed ("Retry the mission from its page": the server
  refuses a requeue of a waiting mission). S11-R4/R5: golive flock, takes over its own earlier pause, logs every line.
  S11-R6: `axion-guard test` cap 10 min + 60 s/script + 120 s/server test, 30..120 min (pause the runner before a long one).
- Exit checks 1..4 passed. Check 3 (2026-12-04 02:15–02:30Z): approve waited for M-259, replayed M-252 `f851f76b`→`0bc0457f`
  onto live `1d74be01` (patch id equal), proof passed, live and kept. (Two earlier pastes did not run: the owner's terminal sat
  on golive's finished window.) Ledger `web/docs/evolve/ledgers/2026-12-03-step11-plan/`.
- Step 12 followed (see above).

## Evolution step 10 (make the 20 cycles count): live 2026-12-03 14:45Z (`40a76223`, schema 72), report `web/docs/evolve/step10-report.md`, `release_1.7.0`
- S10-R1: when every non-active member is under 3 days old, the weakest young one (lowest f + 0.5 novelty) leaves for a child at
  least one train task fitter AND higher with novelty; an old member still leaves first; the active never; pool stays 5.
- S10-R2: run-1 bar `SEQUENTIAL.go` 1/2 (others unchanged); the calibration (`evolve/runner/calibrate.ts`) models both active
  shapes (A/A and live 1 + 2 repeat runs), both in bounds. S10-R7: a bench stop for a claimable mission does not count toward the
  2-a-day hold of cycles. S10-R8: bench reasons say "task i of n", never a task id. S10-R6: task set v3 = its own step (next).
- Exit checks 1-6 passed; first live turnover 15:46Z (v13 replaced v4 by one task); first repeat run at the new bar 17:08Z (v14, run 1 8 of 14).
- Go-live attempt 1 (`cc811fec`) rejected at checks: `api-evolve-strategy.mjs` left cycles 20 in its e2e DB and 0072's down
  refuses > 2 (fixed in the script). golive re-run after its exit 7 needs `axion-evolve resume &&` first (parked);
  `axion-guard test` caps at 30 min (split long script lists). Ledger `web/docs/evolve/ledgers/2026-12-03-step10-plan/`.
- **Open for the owner:** TOKEN1 (carried).
- Step 11 followed (see above).

## Evolution step 9 (0 = no limit, up to 20 cycles a day, one-command go-live): live 2026-12-03 09:20Z (`11848936`, schema 72), report `web/docs/evolve/step9-report.md`, `release_1.6.0`
- Every Settings › Evolution number accepts 0 = no limit (host ceiling included); absent never reads as 0 (S9-R3). 4 h hang guard
  when wall/engineer are 0; bench task cap stays 30 min. `benchCyclesPerDay` 0..20, `benchWeeklyMinutes` (default 240; 0 or
  60..10080). S9-R9: with ideas on, cycles also run on idle ticks with no idea round due. Live: cycles 20, weekly 0 (owner, 09:25Z).
- Go-live from now on: `evolve/golive.sh <git-dir> <sha> <incoming-ref>` as root in tmux (merge evolve/main first; live must be an
  ancestor); `axion-evolve outcome --now` measures the last live change while paused.
- Exit checks 1-6 passed (6 on 2 h: M-246, M-247 kept between 3 cycles). Pool full with members under 3 days until ~2026-12-05
  20:45Z, so refused children go to the archive (parked). A real change meeting a bench run still not seen on live.
- **Open for the owner:** TOKEN1 carries live chat and all runner model work, now with up to 20 cycles a day. Page saves: reload
  the page first (two saves never reached the server today; the step 9 page saves correctly in the browser test).
- Step 10 followed (see above).

## Evolution step 8 (a fair sequential judge): live 2026-12-03 04:54Z (`4b1cd026`, schema 71), report `web/docs/evolve/step8-report.md`, `release_1.5.0`
- A strategy's score is its mean over train runs (A/A averaged, S8-R2). Sequential rule after run 1 / 2 / 3: go +1, pass +2
  (stop under +1), pass +4/3; repeat runs only on varying tasks (S8-R4). Constants: `evolve/runner/calibrate.ts` (one source;
  a task-set rebuild re-runs it, S8-R8). Re-judge once per member per base, 60 engineer-min cap, before cycles (S8-R11).
  Weekly 240 checked by reserve (70 cycle, 45 re-judge member), never mid-run (S8-R13).
- Exit checks 1-6 passed; 7 (a real change meeting a bench run) not seen on live. v1 re-judged and promoted (mean 7.3 over 3
  vs 5.5); cycle `s20261203071020` child v7 raced out after run 1. Cycles per day 2 (set 05:26Z at the owner's instruction).
- Evidence `web/docs/evolve/step8-evidence/` (collect.mjs read-only, rerunnable). Ledger `web/docs/evolve/ledgers/2026-12-03-step8-plan/`.
- Step 9 followed (see above).

## Evolution step 7 (a population of strategies with a novelty archive): live 2026-12-02 13:02Z (`ff8057ee`), exit installs `d48a3759` (S7-R22) and `ff79171f` (S7-R23), report `web/docs/evolve/step7-report.md`
- Pool <= 5 strategies + novelty archive on task set v2 (20 tasks, 14 train / 6 holdout, base `b9d44181`). Each cycle draws the
  parent with weight (fitness + 0.5 novelty)^2 (active >= 10%), recorded in `evolve_selections`; the GM sees 2 neighbour texts.
  Promotion: paired wins - losses >= M (A/A flips; M = 3 on live). Racing stops a hopeless child. `axion-evolve population`.
- Limits: cycles/day from Settings › Evolution (max 2; `--now` only while the day has room); 240 bench engineer-min/week;
  one-off 150 min; 24 h quota courtesy after a usage-limit error, ended early by `axion-evolve self-improve --clear-courtesy`
  (S7-R22). S7-R23: a cycle the usage limit refused before any bench work takes no daily slot.
- Exit checks 1-6 passed 2026-12-02, 7 partly (3.4 h with ideas on; a real change meeting a bench run not seen on live) (one-off: A/A 5/14 + 6/14, M 3, v1 7/14, v3 6/14, v2 holdout 2/6; cycle 1 v4 5/14 refused,
  admitted; cycle 2 see the report). Evidence `web/docs/evolve/step7-evidence/` (collect.mjs is read-only, rerunnable).
- Ideas back on 2026-12-03 ~00:10Z (owner). **Open for the owner:** TOKEN1 carries live chat AND all
  runner model work (second account, lower cap, or accept). Audit anchors not scheduled since 2026-11-24. GM context holds only
  the newest 40 missions.
- Ledgers archived in `web/docs/evolve/ledgers/`. Next: step 8, a fair sequential judge (`web/docs/evolve/2026-12-03-step8-design.md`):
  the traffic split was dropped (S8-R1); today's rule passes a 2-task-better child about 8% of the time.
- Step 8 closed 2026-12-03 (see above).

## Evolution step 6 (outcome metrics and simulated users): live 2026-12-01 06:52Z (`b8e39881`), exit fixes live 2026-12-02 05:25Z (`2f30bfd2`), report `web/docs/evolve/step6-report.md`
- After each engineer change goes live the runner measures new vs old on two copies of the live DB (from the Guard's pre-switch
  backup): 7 browser journeys x3 interleaved; for chat changes 3 simulated users (owner/member/newcomer, 3 set questions each)
  scored 1-5 by a judge (`evolve/outcomes/judge.md`). Rules broken / slower (1.3x and +300 ms; gm-chat +750, S6-R19) /
  console / chat drop >= 1.0 → `reverted` (a revert mission files itself). Daily chat check on live. Persona A/B cap 4/day;
  brake: > 4 errors in the last 8 turns the outcome check off. Settings › Evolution: outcome check **on**, chat check **on**.
- Exit checks 1-6 passed (slowdown reverted M-209→M-210; M-216 kept; chat break reverted M-214→M-215 drop 2.22; switch;
  safety; 2 h watch 120/120, M-216..M-219 kept). Exit fixes S6-R19 (gm-chat +750 ms), S6-R20 (chat break lock mode only),
  S6-R21 (grounded persona questions, roster facts, rubric). F-1 done by the runner as M-217.
- Demos: `axion-evolve file --owner admin --text …` first, then `once --inject-slowdown|--inject-chat-break` (exit 5 = nothing queued).
- Server vitest on this host: always `--maxWorkers=4` (role axion 45 connections, shared with live).
- **Open for the owner:** TOKEN1 carries live chat AND all runner model work (weekly limit hit 2026-12-02 00:00Z): second
  account, lower cap, or accept. Audit anchors not scheduled since 2026-11-24. GM context holds only the newest 40 missions.
- Ledger: `/home/luca/AXION-s6/.superpowers/sdd/2026-12-01-step6-plan/progress.md`. Next: step 7 (population of strategies + novelty
  archive), prep notes `.superpowers/sdd/step7-prep/notes.md`.

## Evolution step 5 (the attacker agent): live 2026-11-30 18:06Z (`d5ab94fd`), exit fixes live 2026-12-01 01:58Z (`c5cb3b57`), report `web/docs/evolve/step5-report.md`
- After the proof check an attacker agent writes ≤ 3 tests against each change; a referee judges each failure (defect → back to
  the engineer; invalid never blocks). A brake turns the Attacker off at > 6 invalid/error of 10. Attack tests are thrown away.
- Settings › Evolution: Attacker **on**, ideas **on**, self-improvement on, **48 changes/day** (owner 2026-11-30, was 12).
- Exit checks 1–5 passed (M-193 defect found; M-195 survived + live; M-183/M-184 skipped; safety; 2 h watch M-196…M-198 live).
- **Invariant (incident I2):** the Guard swaps its installed `evolve/` into every candidate, so the installed commit and
  `evolve/main` must match: install and deploy the same commit, back to back, with the runner paused. Never a runner-only install.
- Fast deploy (axion-0a, `a5ed2148`): cached deps/browsers images, 6 browser lanes, 180 s watch; idea → live ≈ 15 min.
- `once --inject-defect` type-checks up to 4 planted candidates before the attack (F4); the attacker's settings use `Edit(path)`
  rules (F5: `Write(path)` rules never match in Claude Code).
- Ledger: `/home/luca/AXION-evolve/.superpowers/sdd/2026-11-30-step5/progress.md`. Next: step 6 (axion-0a, branch `evolve-step6`).

## Evolution step 4 (the improver improves itself): live 2026-11-30 00:08Z (`6524cefa`), report `web/docs/evolve/step4-report.md`
- Proof check before the Guard (new tests must fail on the old code); strategy-as-data (Settings › Evolution, Evolution page);
  replay benchmark `evolve/bench/tasks.json` (8 tasks, bench base B `0f0c0de3`); daily self-improvement round (on).
- First round promoted **v2** (GM-written) 02:02Z: train 6/6 vs 5/6, holdout 2/2. Rollback works (`axion-evolve strategy rollback <v>`).
- Guard: `axion-guard test <ref> [--scripts] [--server-tests] [--base] [--approve --approve-base]` (never deploys). Regression
  list `evolve/e2e-scripts.txt` = 26 scripts. Test floor 4988.
- Claude Code cannot stop the runner, install the Guard or approve protected code (permission check): hand those to the owner.
- Ledger: `.superpowers/sdd/2026-11-29-step4-plan/progress.md` (rulings S4-R18…R37).

## Evolution step 3 (autonomous loop): done; 24 h run 2026-11-27 20:48Z → 2026-11-28 20:48Z: 5 of 6 criteria passed, chat not measured
- Report: `web/docs/evolve/step3-report.md`; evidence: `web/docs/evolve/step3-evidence/`.
- The run: 14 GM ideas, 13 live (M-147…M-160 except M-157, rejected by its checks), probe 1441/1441 minutes 200, 0 rollbacks,
  no intervention. Chat not measured: no chat message at all since 2026-11-26 10:01Z (before the container cutover).
- Live after the run: blue `5bc100b4` (M-160), schema 66. Runner running, 12 changes/day (ideas were off 2026-11-28 20:57Z → 2026-11-29 for G1). Probe timer stopped.
- **G1 fixed, live 2026-11-29 11:26Z** (`e055b9e1`, owner-approved): the Guard runs `api-auth-flow.mjs` + its installed
  regression list `evolve/e2e-scripts.txt` (the 15 agent scripts) + every `web/scripts/*.mjs` the candidate adds or changes,
  each with `DATA_MODE=api`; an approved deletion drops a listed script and is named. The engineer prompt has the contract.
  Ideas back ON (ruling G1-R8). Ledger: `.superpowers/sdd/2026-11-29-g1/progress.md`.
- Ledger: `.superpowers/sdd/2026-11-27-step3-plan/progress.md` in `/home/luca/AXION-evolve` (git-ignored).
- Approving protected changes: Claude Code's permission check blocks it from running `axion-guard deploy --approve`; the
  owner runs approvals.

## Evolution step 2 (Workshop) live since 2026-11-27 (report: `web/docs/evolve/step2-report.md`)
- **Runner** `axion-evolve.service` (enabled; `axion-evolve status | pause | resume | approve <mission> | file --owner <name>
  --text … | once | sweep`) claims admin `improve` missions, has the engineer (Claude 1, Workshop container as `axion-ws`, network
  `axion-workshop`, only exit `axion-egress`) change the code, gates + typecheck + reviewer, then `axion-guard deploy`. Caps: 12
  changes/UTC day, 3 attempts/mission, 2 rollbacks in a row → `/srv/axion-evolve/PAUSED`. History `runner-history.jsonl`,
  `went-live.jsonl`.
- **Agent changes land in** `/srv/axion-evolve/repo.git` `evolve/main` = live. They reach this tree only by a deliberate, read
  merge (`git fetch /srv/axion-evolve/repo.git evolve/main` then ff) — never automatically.
- **Installing a new Guard/runner:** `systemctl stop axion-evolve` → `evolve/install.sh /home/luca/AXION/.git <sha>` → deploy the
  same sha through the Guard → `systemctl daemon-reload` if `systemctl show axion-evolve -p Environment` is stale → start.
- Live after step 2: `594d3b8f` (M-140), test floor 4878.

## How live runs since 2026-11-26 17:07Z (evolution step 1 cutover; supersedes "Branch and live" below)
- **Live = Docker, managed by the Guard** (`axion-guard status | history | deploy | rollback | revert | front-port`, installed copy in
  `/srv/axion-evolve/guard`, never a checkout). Front `axion-front` (nginx) on `0.0.0.0:5190` → active slot `axion-blue|green`
  (one image per commit: API on 127.0.0.1:5191 inside + vite preview :4190). Slots reach the `axion` DB through
  `/var/run/postgresql` as OS user `axion` (peer auth; no PostgreSQL config change). Egress only via `axion-egress`
  (allowlist `api.anthropic.com:443`). Live chat model: Claude 2 only. Data (uploads, audit anchors, CLI home) in
  `/srv/axion-evolve/data`; backups `/srv/axion-evolve/backups` (taken by the Guard before every switch).
- **The native site is retired by disabling its two systemd units** `axion-api.service` and `axion-web.service`
  (`systemctl disable --now axion-api axion-web`; `evolve/install.sh` does it, idempotently). Both have `Restart=always`:
  left enabled, they restarted the old API on the live database beside the slot after the cutover (2026-11-26
  17:07–20:03Z, found in the final review) and the web unit would take `0.0.0.0:5190` back at a reboot. Nothing listens on
  5191 on the host any more; `/home/luca/AXION/server/data` is no longer written (its files were copied to
  `/srv/axion-evolve/data` at cutover).
- **Changing live** = `git push /srv/axion-evolve/repo.git <sha>:refs/heads/incoming/<name>` then
  `axion-guard deploy incoming/<name>`. Protected paths (`/srv/axion-evolve/guard/evolve/protected.txt`) need
  `--approve <sha> --approve-base <live sha>` (the owner's decision).
- **Back to native (emergency only):** (1) `docker rm -f axion-front axion-blue axion-green` (the front first, so nothing
  serves a half-stopped slot); (2) copy `/srv/axion-evolve/data` back to `/home/luca/AXION/server/data`
  (`rsync -a /srv/axion-evolve/data/ /home/luca/AXION/server/data/`); (3) `systemctl enable --now axion-api axion-web`.
- Design and plan: `web/docs/evolve/`; step 1 report: `web/docs/evolve/step1-report.md`.

Rewritten 2026-11-24 ~01:05Z by the controller. **Phase 2 is closed.** History is in LOG.md, MERGES.md and QUEUE.md.

## Clocks
- **30 h loop:** 2026-11-21T11:36Z → 2026-11-22T17:36Z (done).
- **Phase 2:** 2026-11-22T17:45Z → 2026-11-23T21:45Z (done).
  - The loop stalled after batch 55, at about 13:00Z on 2026-11-23.
  - The close-out ran on 2026-11-24, at the owner's request: the c99 review and merge, the final live update, the docs and the report page.
- **Report page:** https://claude.ai/artifact/UWyW4kzgxFwMWGmoyA5S9P (private). It was republished on 2026-11-24 with the final numbers. Its source is `axion-report/axion-phase2-report.html` in the close-out session's scratchpad.

## Branch and live
- **Integration tree:** `/home/luca/AXION`, branch `improve-30h`. On 2026-11-24 the owner approved: `main` was fast-forwarded to it, pushed to `origin`, and tagged `release_1.1.0`. Any further push or tag still needs the owner.
- **Web dev 5190:** serves the working tree, with a polling watcher. PID 714937, in /tmp/axion-5190.pid.
- **API 5191:** runs the real `axion` DB.
  - Final live update 2026-11-24 ~04:49Z, batches through 58 (c76 and c77 taken by the owner).
  - Schema 59, with 0056 and 0057 now applied too (the migrator applies any missing version).
  - Backup `backups/axion-20261124T044814Z.dump`; restore check PASS.
  - PID 3818198 (own session, started with setsid), in /tmp/axion-5191.pid.
  - Health: `GET /api/v1/health`.
  - Audit anchor: **7 lines** in `server/data/audit-anchors.jsonl` (git-ignored). The owner must copy the file and `AUDIT_ANCHOR_KEY` off-host.
- **Live-update procedure:**
  1. Stop 5191 by PID.
  2. `npm run db:backup`, then `db:restore-check`.
  3. `migrate`.
  4. `audit:verify`.
  5. Restart from a clean tree, detached: `setsid nohup node --env-file=.env --import tsx src/main.ts >> data/api.log 2>&1 < /dev/null &`, and record the PID (from `ss -ltnpH "sport = :5191"`).
  6. `audit:anchor`, then `audit:verify`.
  7. Health direct and via 5190.

## Integration
- **Merged:** through batch 58 (c76, c77 after c99).
- **Final checks:**
  - full serial vitest with batches 1–58: 4587 passed, 36 skipped, 0 failed (201 files + 1 skipped);
  - server tsc and web tsc exit 0.
  - The browser checks are from the frozen web tree (verify-all 10/10, fit ALL FIT ×4, a11y 0, api-c14 31/31, api-mobile NO FAILURES). No `web/` source changed since then.

## Lanes
| Lane | Cycle | Status |
|---|---|---|
None open. Every lane, w19–w97 (c01–c99), is merged; c76 and c77 (w74, w75) were taken by the owner on 2026-11-24 as batches 57 and 58. Each cycle's brief, report and review is in cycles/. The stray branch `c99-backup` (an earlier c99 history with a report draft) is superseded and was not merged.

## Waiting for the owner
Answered on 2026-11-24 (FINAL-REPORT §9, "Your answers"): Q1–Q18 defaults confirmed, Q11 taken, O1–O5 approved as the plan (each concrete item still comes to the owner; Phase A not started). Still open:
- Q8, the hand check with a screen reader;
- copying `/root/axion-offhost-20261124.tar.gz` (anchor file, 7 lines, plus key) off-host, then deleting it from the server.

## Ids already taken
- **Dialog ids:** up to **DL-101**.
- **Migrations:** files up to **0059**, all applied live. The next free number is **0060**.
- **Lanes:** up to w97.
