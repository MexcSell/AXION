Open findings for Task 3, round 1 (from the task review of 5967e58b..e55931f3):

1. Important: the population tick does not fail closed on an unusable tasks-v2.json, and a torn file's parse error can reach a log line. oldSetsThere only checked existence; valid-but-unusable JSON let the pre-join and one-off run; a torn file's JSON.parse message (quoting input) went into `self-improve: not started (...)`. Required: parse the old sets in the tick, answer false on any throw (v1 too) → the fixed TASK_SET_SKIP_REASON; tests for torn and invalid v2 (skip reason, no benchStarts, no parse text in logs).
2. Minor (ruled into this round): on a v3 set, tasks-v2.json must be version 2 and tasks-v1.json version 1 (absent); otherwise fail closed (tick and cycle).
3. Minor (ruled into this round): `no usable task set: ${msg(e)}` and `no usable v1 task set: ${msg(e)}` get fixed texts (no parse error text).
4. Added by the controller in round 1b: a torn tasks.json → the tick's "not started" log is a fixed text; runBench's `no usable task set: …` is a fixed text; tests with planted ids.
