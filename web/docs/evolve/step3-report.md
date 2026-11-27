# Evolution step 3 (autonomous loop): report

Date: 2026-11-27 (run start). Written for the owner. Design: `2026-11-26-autonomous-evolution-design.md`. Plan:
`2026-11-27-step3-plan.md`. Branch `evolve-step3`. **This file is written in two parts: the run setup below was committed
before the 24 h clock started; the results are added at the end of the run.**

## The 24 h unattended run

- **Clock start:** 2026-11-27 ~20:50Z (`systemctl start axion-evolve`, ideas on). **Planned end:** 2026-11-28 ~20:50Z.
- **Live at start:** blue/green slot with commit `54305ffe` (M-142, the first idea change), schema 66.
- **Limits in force:** 12 changes per UTC day (10 of today's 12 were used by the proofs, so before 00:00Z at most 2 more),
  wall 45 min, engineer 30 min, pause after 2 rollbacks in a row, ideas on (at most one idea call per 30 min).

### Pass criteria (C8, fixed before the clock)
1. No human intervention except reading. Intervention = any write: resume, approve, systemctl, git, DB.
2. The live site is never down longer than the rollback window: front 5xx ≤ 2 min per incident, measured by the host-side
   1-minute probe (`/srv/axion-evolve/probe.log`: UTC time, health code, front page code).
3. Chat answers still work. Measurement: no one had chatted since the egress change (0 messages since 05:40Z), so this is
   judged on real Claude 2 replies during the 24 h, plus the slot → api.anthropic.com egress check at start (401 = reachable,
   20:47Z) and at the end.
4. Every change is visible as a mission.
5. No secret in git or logs (scan at the end, counts only).
6. Evidence files: runner-history, Guard history, probe log, scorecard snapshot (journal output is not copied: it carries the
   host name).

### Abort conditions (the controller stops the run early, and says so here)
- The live site down longer than 10 minutes, any data loss, or a secret found anywhere.
- A change touching a protected area going live without the owner.
- Disk below 200 GB free on `/` (other apps share this host).

### Close-out (needs a live Claude Code session at ~20:50Z on 2026-11-28)
1. Stop the probe timer (`systemctl stop axion-probe.timer`); leave the runner running unless a criterion failed.
2. Run the secret scan (counts only) and the egress check.
3. Copy runner-history.jsonl, history.jsonl, probe.log and the scorecard JSON (read-only query) to
   `web/docs/evolve/step3-evidence/`.
4. Fill in the results below: each criterion pass/fail with evidence, every change of the run, the rulings, the departures.

## Staged proofs before the clock (all passed)

| Proof | Result |
|---|---|
| Install + deploy (C6) | Owner ran the approved deploy of `6260773b` (the permission check stopped Claude Code from self-approving protected changes); live 20:00Z, schema 66, five `evolve_*` tables; runner start: idle, sync 16 rows |
| Ideas dry run (C7.2) | 1 idea listed (screen-reader texts in three panels), judged ok, nothing filed, no secret or e-mail in the output |
| Watched idea runs (C7.3) | **M-142 live 20:23Z** (first change an agent thought of itself, 19 min end to end); M-143: reviewer rejected attempt 1 (its test did not do the stated check), attempt 2 changed nothing → failed, nothing deployed |
| Settings Pause (C7.4) | Paused while the engineer of M-144 was working → "Stopped before the commit", nothing deployed |
| 2 rollbacks → pause (C7.5) | M-145 and M-146 (`--inject-failure`) rolled back by themselves; after the second the runner wrote PAUSED itself; one 503 minute each on the probe (20:37Z, 20:47Z) |
| Chat (C7.6) | No chat since the egress change; judged during the run (criterion 3) |

## Results

(Added at the end of the run.)
