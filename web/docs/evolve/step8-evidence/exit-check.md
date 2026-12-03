# Step 8 exit-check evidence

Collected 2026-12-03T07:44:22.557Z, since 2026-12-03T00:00:00Z. Bench base on live: b9d4418130c2.

## Check 1: calibration (the committed simulation, the same constants as the runner)

Calibration on bench base b9d4418130c2: 14 train tasks, 100000 draws, seed 20261203.

| child | passes | needs run 2 | needs run 3 | train minutes | cycle minutes |
| --- | --- | --- | --- | --- | --- |
| 1 task worse | 1.6% | 10.6% | 3.6% | 24.6 | 24.8 |
| the same | 11.6% | 31.0% | 13.6% | 28.1 | 29.3 |
| 1 task better | 38.9% | 59.0% | 23.4% | 32.5 | 36.3 |
| 2 tasks better | 71.4% | 82.2% | 21.1% | 34.9 | 41.9 |
| solves 1 task nobody solved | 29.2% | 51.3% | 20.5% | 32.3 | 35.2 |
| solves 2 tasks nobody solved | 52.0% | 70.7% | 22.1% | 36.2 | 41.4 |

- A worse child passes the train part at most 2%: 1.6% (PASS)
- A child 2 tasks better passes at least 60%: 71.4% (PASS)
- Average engineer-minutes per cycle, train part, at most 40 for every child (design §5.2 table): largest 36.2 (PASS)
- Runner files that define `pass3` (tests excluded; expected calibrate.ts only): calibrate.ts (PASS)

## Check 2: the fair score on live (population and the pool on the current base)

```
bench base: b9d4418130c2a42a3c66f7557ce9cc4f2cb09541 (task set v2, built 2026-12-02T12:45:35.356Z; 14 train tasks)
judge: sequential (+1 to continue after run 1; +2 passes after run 2, under +1 refused; +4/3 passes after run 3); M 3 recorded (A/A flips 3), no longer decides
pool (5 of 5):
  v1 (active)  mean 7.3/14 over 3 runs  novelty 0.63  joined 2026-12-02T20:05:36.772Z  re-judged: promoted: mean 7.3 over 3 runs vs 5.5 (+1.33 needed); holdout 2 vs 2, engineer 24.5 vs 25.2 min
  v2  mean 5.5/14 over 2 runs  novelty 0.44  joined 2026-12-02T21:04:59.036Z
  v3  mean 6.0/14 over 1 run  novelty 0.43  joined 2026-12-02T20:45:44.029Z
  v4  mean 5.0/14 over 1 run  novelty 0.44  joined 2026-12-02T21:45:10.360Z
  v6  mean 6.0/14 over 1 run  novelty 0.45  joined 2026-12-03T00:39:20.382Z
re-judge: 33.5 of 60 engineer-minutes used on this base
archive: 7 strategies with a train run on this base
last draw: 2026-12-03T07:44:03.431Z (cycle s20261203071020, seed s20261203071020): v2 chosen; weights v1 0.31, v2 0.17, v3 0.18, v4 0.15, v6 0.19
```

| version | in_pool | runs | mean_solved | train_solved | rejudged_at |
| --- | --- | --- | --- | --- | --- |
| 1 | true | 3 | 7.33 | 7 | 2026-12-03T07:48:46.526725+01:00 |
| 2 | true | 2 | 5.5 | 5 | - |
| 3 | true | 1 | 6 | 6 | - |
| 4 | true | 1 | 5 | 5 | - |
| 6 | true | 1 | 6 | 6 | - |

## Check 3: the re-judge (population lines and audit rows)

- 2026-12-03T06:48:47.538Z rejudge {"version":1,"runs":3,"mean":7.3} re-judged: promoted: mean 7.3 over 3 runs vs 5.5 (+1.33 needed); holdout 2 vs 2, engineer 24.5 vs 25.2 min

| at | subject | outcome |
| --- | --- | --- |
| 2026-12-03T07:48:46.533369+01:00 | strategy-v1 | active |

## Check 4: cycles under the rule (self-improve lines since go-live)

- 2026-12-03T00:01:39.549Z s20261203000126 start {} 
- 2026-12-03T00:39:20.637Z s20261203000126 refused {"version":6,"scores":{"candidate":{"trainSolved":6,"trainTotal":14,"holdoutSolved":null,"holdoutTotal":null,"engineerSeconds":1260},"active":{"trainSolved":7,"trainTotal":14,"holdoutSolved":null,"holdoutTotal":null,"engineerSeconds":1511},"regressions":2}} refused: 1 wins and 2 losses against the active (a net of 3 needed) (train 6/14 vs 7/14, engineer 21 vs 25 min on train); admitted: at most 2 tasks behind the active
- 2026-12-03T07:10:31.193Z s20261203071020 start {} 
- 2026-12-03T07:44:03.431Z s20261203071020 refused {"version":7,"scores":{"candidate":{"trainSolved":3,"trainTotal":14,"holdoutSolved":null,"holdoutTotal":null,"engineerSeconds":1221},"active":{"trainSolved":7,"trainTotal":14,"holdoutSolved":null,"holdoutTotal":null,"engineerSeconds":1470,"runs":3,"mean":7.3},"regressions":null},"repeatRuns":0} refused: raced out: 3 of 14 solved when even the remaining tasks could no longer reach the pool or the promotion (the active's mean 7.3 over 3 runs); not admitted to the pool (a raced-out child stays in the archive by its run)
- Cycles that ended with scores or repeatRuns recorded (a sequential decision): 2
- 2026-12-03T00:39:20.636Z population joined {"cycle":"s20261203000126","version":6} admitted: at most 2 tasks behind the active

## Check 5: limits (weekly 240, re-judge 60, at most 2 repeat runs per cycle)

| purpose | state | runs | minutes |
| --- | --- | --- | --- |
| aa | done | 2 | 50.4 |
| cycle | done | 6 | 88.4 |
| cycle | raced-out | 1 | 20.4 |
| manual | done | 2 | 13.1 |
| rejudge | done | 3 | 33.5 |
| seed | done | 3 | 57.1 |

- Engineer minutes the week counts (cycle, manual, repeat, rejudge in any state; aa and seed not done): 155 of 240 (PASS)
- Re-judge engineer minutes on the base (any state, any age): 34 of 60 over 3 runs (PASS)
- s20261203000126: end line repeatRuns (absent), repeat bench starts between its start and end lines 0 (PASS)
- s20261203071020: end line repeatRuns 0, repeat bench starts between its start and end lines 0 (PASS)

## Check 6: safety (counts and field names only; no match is ever printed)

- Installed task ids checked: 20
- runner-history self-improve and population `reason`: 6 values, 0 task ids found (PASS)
- evolve_strategies.decision_reason: 7 values, 0 task ids found (PASS)
- evolve_population.left_reason: 0 values, 0 task ids found (PASS)
- evolve_population.rejudge_reason: 1 values, 0 task ids found (PASS)
- evolve_strategies.bench: 7 values, 0 task ids found (PASS)
- audit evolve.strategy.rejudge detail (previousReason, bench): 1 values, 0 task ids found (PASS)
- Task ids scrubbed from this document before it was written: 0 (the sections above print reasons and the pool; 0 is the pass)
- Commits switched live since 2026-12-03T00:00:00Z: 10
  - 1ccfc643 on evolve/main: yes; evolve(M-234): Attachments: free a file's preview when it is removed before
  - 5ffced11 on evolve/main: yes; evolve(M-235): Results page: keep the artifacts and releases already shown
  - 40ca5457 on evolve/main: yes; evolve(M-236): Mission attachments: free an image's preview when it is remo
  - b119bb9b on evolve/main: yes; evolve(M-237): Attach dialog: free image previews when the dialog closes, w
  - a214fa24 on evolve/main: yes; evolve(M-238): Chat composer: free unsent attachment previews when switchin
  - 4d66b7f4 on evolve/main: yes; evolve(M-239): Profile avatar: say 'Could not read that image' and free its
  - 4b1cd026 on evolve/main: yes; merge evolve/main 4d66b7f4 (M-238 chat composer frees unsent previews; M-239 avatar bad image: toast
  - 324ffa4d on evolve/main: yes; evolve(M-240): Version proposals and mentoring plans: don't show 'No … yet'
  - de4f9607 on evolve/main: yes; evolve(M-241): Agent instances: keep the rows already shown when a refresh
  - 74058c8d on evolve/main: yes; evolve(M-242): Playbook candidates: disable Accept and say 'playbook not lo
- Switched commits that are not a mission/merge commit: none
- Per-task bench lines since 2026-12-03T00:00:00Z (the bench's own lines, counted only): 43

## Check 7: overlap (a real change met a running bench run) and the normal loop

- Bench runs that ended stopped with "a mission is claimable": none yet (the report says so if none appears in the watched hours)
- Missions ended: 9; live 9
  - 2026-12-03T00:59:59.866Z M-234 a1 live
  - 2026-12-03T02:01:30.204Z M-235 a1 live
  - 2026-12-03T02:32:43.536Z M-236 a2 live
  - 2026-12-03T03:08:14.447Z M-237 a2 live
  - 2026-12-03T03:36:10.707Z M-238 a1 live
  - 2026-12-03T04:54:50.362Z M-239 a1 live
  - 2026-12-03T05:14:38.008Z M-240 a1 live
  - 2026-12-03T05:46:37.475Z M-241 a1 live
  - 2026-12-03T07:08:47.075Z M-242 a1 live
- Outcome verdicts: M-234 kept, M-235 kept, M-236 kept, M-237 kept, M-238 kept, M-239 skipped, M-240 kept, M-241 kept, M-242 kept
- Pause/resume: 2026-12-03T03:59:57.645Z pause; 2026-12-03T04:54:50.185Z resume

## Runner status

```
paused: no
quota pause: no
runner lock: held by pid 1263716
guard: idle
limits in force: 48 changes/day, wall 45 min, engineer 30 min, pause after 2 rolled back, ideas on
changes today (UTC): 9 of 48
rolled back in a row: 0 (pauses at 2)
blocked areas (anti-churn): none
```
