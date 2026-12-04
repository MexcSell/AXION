### Spec Compliance

- ✅ Spec compliant. Lock (S11-R4), takeover (S11-R4), log of every line (S11-R5), testCapMs (S11-R6) all present, with the tests the brief lists. The Important finding below is a robustness defect in how the lock is held, not a missing requirement.
- ⚠️ Not verifiable from the diff: the RED/GREEN counts (316/316) were not re-run (instructions: do not re-run the suite).

### Strengths
- `testCapMs` (config.ts:+) is exactly clamp(10 min + 60 s*scripts + 120 s*serverTests, 30, 120 min); effects-docker.ts uses it only when `scriptsMode`; deploy `checks` keep `cfg.checksTimeoutMs`. The test goes through the real `testChecks`/`checks` and reads the `timeoutMs` of the docker `run` call (effects.test.ts), including 68 scripts on a deploy keeping 30 min.
- Lock is taken before step 1 and before any call (golive.sh:103-109); refusal exits 2 with a `golive:` line and a final line; test asserts an empty call log (golive.test.ts, holdLock test) and that a released lock lets the next run go.
- Takeover regex is end-anchored and requires 12 lowercase hex + `)` and `quota pause: no`; only the first `paused:` line is examined (`grep -m1`). The owner free-text example (`...: waiting for golive 0123456789ab later`) does not match, and the tests cover 11/13 hex, uppercase, trailing text, no hex. Failure paths never resume (exit 7 test), and the takeover pause failing exits 2 with the earlier pause untouched.
- `emit` cannot fail the script: both the terminal echo and the log append end in `|| true` (verified in bash with set -e: an unwritable path and /dev/full both fall through). `LOG` is now chosen before step 1 with `GOLIVE_LOG` override and mktemp fallback kept; the TAILING flag avoids double lines.
- `exec 9>` wrapped in `if ! { exec ...; } 2>/dev/null` works in non-posix bash (checked: prints "refused", continues).
- run_critical closes fd 9 for the install and the deploy (`9>&-`): the long-lived setsid children do not hold the lock. `systemctl start axion-evolve` is not a risk: the unit is started by PID 1, not forked from systemctl, so it gets no fd.

### Issues

#### Critical (Must Fix)
none

#### Important (Should Fix)
1. golive.sh:337-342 (run_critical): the background `tail -c +N -f "$LOG" &` is started with fd 9 open (only the `setsid` command gets `9>&-`). If golive is SIGKILLed (or OOM-killed) during the 11-minute install/deploy window, the orphaned `tail -f` never exits and keeps `golive.lock` locked. Verified in a scratch repro (kill -9 of a script holding fd 9 plus a background tail -f: `flock -n` still fails). The next golive, which is exactly the "re-run after an earlier golive was killed" case S11-R4 exists for, then exits 2 "another golive is running" until someone finds and kills the tail. Fix: `tail ... 9>&- &` (and the other long-lived background children, if any), or `tail --pid=$$`. Add a test: kill -9 golive during a run_critical step (the fake install can sleep) and assert the lock is free once the golive pid is gone, or at least that `/proc/<tail>/fd` does not contain golive.lock.

#### Minor (Nice to Have)
1. golive.sh:116 (takeover regex): left side is not anchored; any pause text ending `: golive <12 hex>)` is taken over (e.g. an owner reason `note: golive 0123456789ab`). `axion-evolve pause golive X` always yields `paused by the owner at <ISO>: golive X`, so `^paused: YES \(paused by the owner at [0-9TZ:.-]+: golive [0-9a-f]{12}\)$` is a tighter match for the same real case. resume_checked (golive.sh ~line 224) has the same loose tail, so this is consistent with the existing rule; contrived, hence Minor.
2. golive.sh:79-81 (emit): `echo "$1" >>"$LOG" 2>/dev/null` — when the log cannot be OPENED the shell's own redirection error is printed to stderr (the `2>/dev/null` is applied after the failing `>>`; verified). Cannot fail the script, only noise; use `{ echo "$1" >>"$LOG"; } 2>/dev/null || true`. Also with TAILING=1 a line whose log append fails (full disk) reaches neither the terminal nor the log; acceptable, but only the tail path.
3. golive.sh:102-109: a refused second golive with the same sha appends its refusal line to the first run's log, which the first run's `tail -f` then prints on the first run's terminal mid-deploy. Harmless but surprising; a refused run could log to its own file.
4. golive.sh:107: `! flock -n 9` also fires when `flock` is missing (127), giving a misleading "another golive is running". Safe (refuses); could test `command -v flock`.
5. golive.sh:100: mktemp fallback failing under `set -e` exits 1 silently at startup (before the lock, nothing changed). Fine, but no `golive:` line.
6. No test pins that run_critical's children do not hold the lock (`9>&-`); see Important 1.

### Assessment

**Task quality:** Needs fixes

**Reasoning:** The spec is fully implemented and well tested, and the log writes and takeover regex are safe; but the lock fd leaks into the backgrounded `tail -f`, so a SIGKILLed golive leaves the lock held, which defeats the re-run after a killed golive that this step is for. One-line fix plus a test.
