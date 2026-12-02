# Step 7 exit-check evidence

Collected 2026-12-02T22:39:33.284Z, since 2026-12-02T13:02:18Z.

## Check 2 and 3: the one-off work (population lines, A/A and seed bench runs)

- 2026-12-02T18:08:19.264Z courtesy-cleared {} the owner ended the quota courtesy early (axion-evolve self-improve --clear-courtesy); a new limit error starts it again
- 2026-12-02T19:24:42.685Z margin {"version":2,"margin":3,"flips":3} 3 of 14 train tasks flipped between the two A/A runs: M = 3
- 2026-12-02T20:05:37.044Z joined {"version":1,"solved":7,"total":14} one-off seeding: v1, a train run on this base
- 2026-12-02T20:45:44.252Z joined {"version":3,"solved":6,"total":14} one-off seeding: v3, a train run on this base
- 2026-12-02T21:04:59.277Z joined {"version":2,"solved":7,"total":14} one-off: the active strategy, its two A/A runs merged
- 2026-12-02T21:04:59.279Z done {} the one-off work is done: the margin is 3, the pool holds 3 strategies

## Bench runs (all purposes)

- 2026-12-02T18:08:33.361Z {"run":"b20261202180833-303bc6","purpose":"aa","split":"train","outcome":"start"} 14 tasks on b9d4418130c2
- 2026-12-02T18:41:36.105Z {"run":"b20261202180833-303bc6","outcome":"done","solved":5,"total":14,"seconds":1292} 5 of 14 solved
- 2026-12-02T18:42:18.163Z {"run":"b20261202184218-64f50b","purpose":"aa","split":"train","outcome":"start"} 14 tasks on b9d4418130c2
- 2026-12-02T19:24:41.939Z {"run":"b20261202184218-64f50b","outcome":"done","solved":6,"total":14,"seconds":1730} 6 of 14 solved
- 2026-12-02T19:25:24.634Z {"run":"b20261202192524-8468ea","purpose":"seed","split":"train","outcome":"start"} 14 tasks on b9d4418130c2
- 2026-12-02T20:05:35.516Z {"run":"b20261202192524-8468ea","outcome":"done","solved":7,"total":14,"seconds":1470} 7 of 14 solved
- 2026-12-02T20:06:21.107Z {"run":"b20261202200621-3b1707","purpose":"seed","split":"train","outcome":"start"} 14 tasks on b9d4418130c2
- 2026-12-02T20:45:42.038Z {"run":"b20261202200621-3b1707","outcome":"done","solved":6,"total":14,"seconds":1387} 6 of 14 solved
- 2026-12-02T20:46:28.502Z {"run":"b20261202204628-e1b632","purpose":"seed","split":"holdout","outcome":"start"} 6 tasks on b9d4418130c2
- 2026-12-02T20:47:57.603Z {"run":"b20261202204628-e1b632","outcome":"progress","solved":0,"total":1,"seconds":85} 
- 2026-12-02T20:50:41.177Z {"run":"b20261202204628-e1b632","outcome":"progress","solved":0,"total":2,"seconds":175} 
- 2026-12-02T20:53:05.062Z {"run":"b20261202204628-e1b632","outcome":"progress","solved":1,"total":3,"seconds":252} 
- 2026-12-02T20:55:43.321Z {"run":"b20261202204628-e1b632","outcome":"progress","solved":2,"total":4,"seconds":344} 
- 2026-12-02T20:59:46.804Z {"run":"b20261202204628-e1b632","outcome":"progress","solved":2,"total":5,"seconds":415} 
- 2026-12-02T21:04:56.110Z {"run":"b20261202204628-e1b632","outcome":"progress","solved":2,"total":6,"seconds":568} 
- 2026-12-02T21:04:56.819Z {"run":"b20261202204628-e1b632","outcome":"done","solved":2,"total":6,"seconds":568} 2 of 6 solved
- 2026-12-02T21:06:24.308Z {"run":"b20261202210624-71d9e1","purpose":"cycle","split":"train","outcome":"start"} 14 tasks on b9d4418130c2
- 2026-12-02T21:45:08.313Z {"run":"b20261202210624-71d9e1","outcome":"done","solved":5,"total":14,"seconds":1438} 5 of 14 solved
- 2026-12-02T21:57:27.368Z {"run":"b20261202215727-de68a5","purpose":"cycle","split":"train","outcome":"start"} 14 tasks on b9d4418130c2
- 2026-12-02T22:35:26.141Z {"run":"b20261202215727-de68a5","outcome":"done","solved":4,"total":14,"seconds":1220} 4 of 14 solved

Per-task bench lines: 84 (solved 33).

## Check 4 and 5: cycles (self-improve and cycle population lines)

- 2026-12-02T21:05:44.918Z self-improve start {"cycle":"s20261202210535","evidenceSha256":"a533be36037ba53113c52a4d163f17122e504bf5ff1a6e110601d59334cfd425","evidenceBytes":29541,"selection":{"versions":[1,2,3],"weights":[0.3907644768212233,0.34121147393059453,0.2680240492481822],"seed":"s20261202210535","chosen":1},"removedPaths":["evolve/","server/test/","web/docs/","web/scripts/"]} 
- 2026-12-02T21:45:10.592Z population joined {"cycle":"s20261202210535","version":4} admitted: at most 2 tasks behind the active
- 2026-12-02T21:45:10.594Z self-improve refused {"cycle":"s20261202210535","version":4,"evidenceSha256":"a533be36037ba53113c52a4d163f17122e504bf5ff1a6e110601d59334cfd425","evidenceBytes":29541,"selection":{"versions":[1,2,3],"weights":[0.3907644768212233,0.34121147393059453,0.2680240492481822],"seed":"s20261202210535","chosen":1},"removedPaths":["evolve/","server/test/","web/docs/","web/scripts/"],"scores":{"candidate":{"trainSolved":5,"trainTotal":14,"holdoutSolved":null,"holdoutTotal":null,"engineerSeconds":1438},"active":{"trainSolved":7,"trainTotal":14,"holdoutSolved":null,"holdoutTotal":null,"engineerSeconds":1511},"regressions":3}} refused: 1 wins and 3 losses against the active (a net of 3 needed) (train 5/14 vs 7/14, engineer 24 vs 25 min on train); admitted: at most 2 tasks behind the active
- 2026-12-02T21:56:47.662Z self-improve start {"cycle":"s20261202215636","evidenceSha256":"e74e1d4ff3281e635224b99525b3855be669f9aa78c3a67458734761b69975f5","evidenceBytes":29720,"selection":{"versions":[1,2,3,4],"weights":[0.3200300213819608,0.28251005157990894,0.21353488928861286,0.18392503774951743],"seed":"s20261202215636","chosen":1},"removedPaths":["evolve/","server/test/","web/docs/","web/scripts/"]} 
- 2026-12-02T22:35:27.606Z self-improve refused {"cycle":"s20261202215636","version":5,"evidenceSha256":"e74e1d4ff3281e635224b99525b3855be669f9aa78c3a67458734761b69975f5","evidenceBytes":29720,"selection":{"versions":[1,2,3,4],"weights":[0.3200300213819608,0.28251005157990894,0.21353488928861286,0.18392503774951743],"seed":"s20261202215636","chosen":1},"removedPaths":["evolve/","server/test/","web/docs/","web/scripts/"],"scores":{"candidate":{"trainSolved":4,"trainTotal":14,"holdoutSolved":null,"holdoutTotal":null,"engineerSeconds":1220},"active":{"trainSolved":7,"trainTotal":14,"holdoutSolved":null,"holdoutTotal":null,"engineerSeconds":1511},"regressions":3}} refused: 0 wins and 3 losses against the active (a net of 3 needed) (train 4/14 vs 7/14, engineer 20 vs 25 min on train); not admitted: 3 tasks behind the active, novelty 0.49 vs the pool's median 0.48, fitness 0.29

## Check 4: the recorded draws (evolve_selections, read-only)

```
s20261202210535|1|{2,3}|v1 f=0.50 n=0.65 w=0.39; v2 f=0.50 n=0.54 w=0.34; v3 f=0.43 n=0.51 w=0.27
s20261202215636|1|{2,3}|v1 f=0.50 n=0.64 w=0.32; v2 f=0.50 n=0.54 w=0.28; v3 f=0.43 n=0.48 w=0.21; v4 f=0.36 n=0.53 w=0.18
```

## Check 5 and the pool now

```
bench base: b9d4418130c2a42a3c66f7557ce9cc4f2cb09541 (task set v2, built 2026-12-02T12:45:35.356Z; 14 train tasks)
margin: 3 (A/A flips 3)
pool (4 of 5):
  v1  fitness 7/14  novelty 0.64  joined 2026-12-02T20:05:36.772Z
  v2 (active)  fitness 7/14  novelty 0.54  joined 2026-12-02T21:04:59.036Z
  v3  fitness 6/14  novelty 0.48  joined 2026-12-02T20:45:44.029Z
  v4  fitness 5/14  novelty 0.53  joined 2026-12-02T21:45:10.360Z
archive: 5 strategies with a train run on this base
last draw: 2026-12-02T22:35:27.606Z (cycle s20261202215636, seed s20261202215636): v1 chosen; weights v1 0.32, v2 0.28, v3 0.21, v4 0.18
```

## Check 6: safety

- Usage-limit lines since 2026-12-02T13:02:18Z: 0
- Commits switched live since 2026-12-02T13:02:18Z: 8
  - 1813e707 on evolve/main: yes; evolve(M-227): Agent reads: never show the previous agent's load error afte
  - 23f946ea on evolve/main: yes; evolve(M-228): Version proposals and agent detail: never show the previous
  - a9f01a6f on evolve/main: yes; evolve(M-229): Task forecast: say 'reviews not loaded' with Retry instead o
  - 203766ec on evolve/main: yes; evolve(M-230): Configured models: add Retry to the 'models not loaded' aler
  - e92849b4 on evolve/main: yes; evolve(M-231): Propose-change and Roll back dialogs: stop saying 'loading…'
  - a4edbc39 on evolve/main: yes; evolve(M-233): Retirement proposals: say 'proposals not loaded' with Retry
  - d48a3759 on evolve/main: yes; evolve(7): S7-R22 review minors (doc lines, unparsable-time tests)
  - ff79171f on evolve/main: yes; evolve(7): S7-R23: a cycle the usage limit refused before any bench work takes no daily slot
- Switched commits that are not a mission/merge commit: none
- Engineer minutes of cycle bench runs since 2026-12-02T13:02:18Z: 44 (weekly cap 240; the one-off has its own 150)
- Engineer minutes of the one-off's done A/A and seed runs (train and holdout, as bench-usage oneOffSeconds): 107 (cap 150)

## Check 7: the normal loop

- Missions ended: 7; live 6
  - 2026-12-02T13:26:03.752Z M-227 a2 live
  - 2026-12-02T13:57:20.260Z M-228 a2 live
  - 2026-12-02T14:25:00.445Z M-229 a1 live
  - 2026-12-02T14:56:02.428Z M-230 a1 live
  - 2026-12-02T15:27:25.769Z M-231 a1 live
  - 2026-12-02T16:44:54.618Z M-232 a3 rejected
  - 2026-12-02T17:25:25.079Z M-233 a1 live
- Outcome verdicts: M-227 kept, M-228 kept, M-229 kept, M-230 kept, M-231 kept, M-233 kept
- Pause/resume: 2026-12-02T13:02:57.867Z resume; 2026-12-02T15:23:40.412Z pause; 2026-12-02T16:32:52.747Z resume; 2026-12-02T16:33:00.821Z resume; 2026-12-02T17:34:11.156Z pause; 2026-12-02T18:08:19.061Z resume

## Runner status

```
paused: no
quota pause: no
runner lock: held by pid 339183
guard: idle
limits in force: 48 changes/day, wall 45 min, engineer 30 min, pause after 2 rolled back, ideas off
changes today (UTC): 20 of 48
rolled back in a row: 0 (pauses at 2)
blocked areas (anti-churn): none
```
