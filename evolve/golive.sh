#!/usr/bin/env bash
# One root command that takes a staged commit live safely (evolution step 9, design §4, S9-R7). Run as root from the worktree
# (NOT from the installed tree that install.sh replaces), INSIDE tmux or screen (the install and the Guard deploy take about
# 11 minutes; from step 6 on this script survives a dropped SSH session or Ctrl-C: it ignores the signal and runs those two
# commands in their own session, logging to $GOLIVE_LOG). It pauses the runner, waits until the runner is idle (so a stop never
# kills a change mid-deploy), has the outcome of a change that just went live measured while paused, stops the runner, installs the
# new Guard/runner, deploys the same commit and starts the runner again. Usage:
#   evolve/golive.sh <git-dir-of-the-AXION-repo> <full-sha> <incoming-ref>
#     e.g. evolve/golive.sh /home/luca/AXION-s9/.git 0123...cdef evolve-step9
# <incoming-ref> is the branch the agent repo ($AGENT_REPO) already holds at <full-sha> (the staged commit).
# Steps (each prints one line "golive: <step>: <result>"; the last line gives the exit code and the host state). EVERY `golive:` line,
# the last one included, is shown on the terminal and appended to the log ($GOLIVE_LOG, chosen right after the arguments are read):
# the log holds the whole run, with the install's and the deploy's own output between the lines (S11-R5).
#   0 lock (S11-R4): one golive at a time. $EVOLVE_ROOT/golive.lock is locked (flock -n, fd 9) before step 1 and held until the script
#     ends; a second golive exits 2 at once ("another golive is running"), before any pause or other call; so does a lock file that
#     cannot be opened                                                                                    -> exit 2
#   1 checks (root; <sha> exists in <git-dir>; the agent repo's refs/heads/<incoming-ref> equals <sha>)   -> exit 2
#   2 live commit (axion-guard status) must be an ancestor of <sha> (else "merge evolve/main first");
#     an unreadable live commit -> exit 3; an UNFINISHED DEPLOY or a `pending (deploy in progress)` line shown while the Guard is idle
#     (a stale marker of a killed deploy; a running deploy also prints them and is waited through) on two reads -> exit 4, nothing changed
#   3 axion-evolve status must be readable (else exit 2); remember whether the runner was already paused;
#     axion-evolve pause "golive <sha12>" unless it was.
#     Takeover (S11-R4): a pause whose line ends with ": golive <12 lowercase hex>)" while "quota pause: no" is the pause of an
#     EARLIER golive (killed, or ended paused after a failed deploy); under the lock no other golive can be holding it. golive pauses
#     again with its own reason ("took over the pause of an earlier golive (<sha12>)") and treats it as its own: it resumes it at the
#     end (the resume rule below), keeps it on the failure paths (exit 7 still ends paused). A pause command that fails -> exit 2,
#     the earlier pause untouched. Every other pause (the owner's, the runner's, any quota pause active) is left alone as before
#   4 wait until the runner lock is free, the guard is idle and no deploy is in progress (the same stale-marker rule as step 2)
#                                                                                                          -> exit 4 (paused; see the last line)
#     Then the outcome check: the runner measures a change that went live ("outcome" history line) only at the start of a tick,
#     and not while paused. If the newest live "end" line of $EVOLVE_ROOT/runner-history.jsonl has no later "outcome" line of the
#     same mission, golive runs `axion-evolve outcome --now` while still paused (whoever paused): the runner's own outcome check,
#     once, under runner.lock; it may file a revert but claims and starts nothing (the runner is never resumed for it: a resumed
#     tick would go on to claim work that golive's next pause or stop would fail). Exit 4 (runner lock held) is retried every
#     GOLIVE_POLL_S within GOLIVE_WAIT_S                                                                   -> exit 4
#     When that change's outcome line is now `reverted` or `revert_filed`: golive resumes its own pause (only that) and stops
#     before step 6, "a revert was filed for <mission>; let it land, then merge evolve/main and run golive again" -> exit 3
#     Any other answer (refused, not measured; exit 2 from an installed runner older than step 9, which has no `outcome --now`,
#     e.g. at the go-live of step 9 itself) is a WARNING that the change goes unmeasured, and golive goes on.
#   5 read live again; moved and no longer an ancestor of <sha>: resume (see below), exit 3                -> exit 3
#   6 systemctl stop axion-evolve                                                                          -> exit 5 (paused)
#   7 install.sh <git-dir> <sha> (a failed install may leave a mixed tree: runner stays stopped, paused)  -> exit 6
#     (install.sh exit 2 before its first step, i.e. a refusal that changed nothing: the text says so, run golive again; still exit 6)
#   8 axion-guard deploy <incoming-ref> --approve <sha> --approve-base <live>; on failure the Guard has normally rolled back to
#     the old live by itself (axion-guard status: no deploy in progress, live = old): install.sh <git-dir> <old live> again
#     (installed = live), start the runner, stay paused                                                    -> exit 7
#     If that re-install fails: the runner stays stopped and paused; installed = unknown (<sha> if install.sh refused before
#     changing anything), live = old                                                                       -> exit 7
#     If the Guard did NOT settle (a double fault: axion-guard status still shows a deploy, or live is not the old live): no
#     re-install (install.sh refuses while the Guard shows an unfinished deploy); the runner stays stopped and paused,
#     installed = <sha>, live as axion-guard status shows it; the owner runs axion-guard rollback       -> exit 7
#   9 systemctl daemon-reload + start axion-evolve; resume (see below)                                     -> exit 0
#     (a failing daemon-reload or start, a failed resume, or golive not resuming its own pause because a quota pause is active or the
#     status is unreadable, also exit 5: the deploy itself succeeded, see the last line; a pause somebody else made is left alone: exit 0)
# Exit 130: interrupted by a signal before step 6 (nothing stopped; the pause stays, the last line says how to lift it).
# Resume rule: golive resumes only a pause that is still its own (one it made, or took over from an earlier golive): `axion-evolve status` is read again and the paused line must
#   end with ": golive <sha12>)" and "quota pause: no". Any other pause (the owner's, or the runner's own safety pause after
#   rolled-back changes) and any active quota pause are left alone; the last line says so. `axion-evolve resume` also starts the
#   rollback streak over (a streak of 1 toward "pause after N rolled back" is forgotten).
# Env: EVOLVE_ROOT (default /srv/axion-evolve), AGENT_REPO (default $EVOLVE_ROOT/repo.git), INSTALL_SH (default install.sh next
#      to this file), GOLIVE_POLL_S (poll interval, default 10), GOLIVE_WAIT_S (longest wait of step 4 in all, default 5400),
#      GOLIVE_LOG (default $EVOLVE_ROOT/golive-<sha12>.log; a log that cannot be written falls back to a mktemp file in /tmp).
#      The two numbers must be positive (decimals allowed, for tests); anything else exits 2.
set -euo pipefail

ROOT="${EVOLVE_ROOT:-/srv/axion-evolve}"
AGENT_REPO="${AGENT_REPO:-$ROOT/repo.git}"
INSTALL_SH="${INSTALL_SH:-$(cd "$(dirname "$0")" && pwd)/install.sh}"
POLL_S="${GOLIVE_POLL_S:-10}"
WAIT_S="${GOLIVE_WAIT_S:-5400}"
HISTORY="$ROOT/runner-history.jsonl"

# what the last line reports; updated as the steps change the host
RUNNER="running (untouched)"; PAUSE="not paused by golive"; INSTALLED="?"; LIVE="?"
WE_PAUSED=0; SIGNALS=0; RESUME_RESULT=""

# S11-R5: every `golive:` line goes to the terminal and is appended to $LOG (chosen right after the arguments are read). A dead
# terminal makes echo fail (EIO) and an unwritable log must not matter either: never let that end the script. While run_critical
# shows the log with tail (TAILING=1) the terminal already gets every appended line from there.
TAILING=0
emit() { # <line>
  [ "$TAILING" = 1 ] || echo "$1" || true
  { echo "$1" >>"$LOG"; } 2>/dev/null || true
}
say() { emit "golive: $1: $2"; }
finish() { # <exit code> <meaning>
  local sig=""
  [ "$SIGNALS" = 0 ] || sig=" $SIGNALS signal(s) received and ignored while the stop/install/deploy ran."
  emit "golive: $2 (exit $1). Host: runner $RUNNER; $PAUSE; installed = $INSTALLED; live = $LIVE.$sig"
  exit "$1"
}
now_ms() { echo $(( $(date +%s%N) / 1000000 )); }
positive_number() { [[ "$1" =~ ^[0-9]+(\.[0-9]+)?$ ]] && awk -v v="$1" 'BEGIN { exit !(v > 0) }'; }

GIT_DIR_ARG="${1:-}"; SHA="${2:-}"; REF="${3:-}"
if [ -z "$GIT_DIR_ARG" ] || [ -z "$SHA" ] || [ -z "$REF" ] || [ $# -gt 3 ]; then
  echo "usage: evolve/golive.sh <git-dir> <full-sha> <incoming-ref>   (run it inside tmux or screen)" >&2; exit 2
fi
SHA12="${SHA:0:12}"
# S11-R5: the log is chosen here, at the start, so that every line below is in it (a log that cannot be written falls back to a temp file)
LOG="${GOLIVE_LOG:-$ROOT/golive-$SHA12.log}"
(umask 077; : >>"$LOG") 2>/dev/null || LOG=$(mktemp /tmp/golive-XXXXXX.log)
# S11-R4: one golive at a time. The lock is held on fd 9 until this script ends (run_critical closes it for its children, so a
# stray child never keeps it). Taken before step 1: a second golive changes nothing, not even a pause.
if ! { exec 9>"$ROOT/golive.lock"; } 2>/dev/null; then
  say 0 "refused: cannot open the lock file $ROOT/golive.lock"; finish 2 "refused, nothing changed"
fi
if ! flock -n 9; then
  say 0 "refused: another golive is running (it holds $ROOT/golive.lock); wait for it to finish; nothing changed"; finish 2 "refused, nothing changed"
fi
for v in GOLIVE_POLL_S:"$POLL_S" GOLIVE_WAIT_S:"$WAIT_S"; do
  positive_number "${v#*:}" || { say 1 "refused: ${v%%:*} must be a positive number (got '${v#*:}')"; finish 2 "refused, nothing changed"; }
done

# before step 6 a signal ends the run with a final line; the pause stays
on_signal() {
  trap '' INT TERM HUP
  say wait "interrupted by a signal"
  finish 130 "interrupted before anything was stopped; nothing installed (check axion-evolve status; lift golive's pause with axion-evolve resume, or run golive again)"
}
trap on_signal INT TERM HUP

# ---- 1 checks -----------------------------------------------------------------------------------------------------------
if [ "$(id -u)" != 0 ]; then say 1 "refused: run as root"; finish 2 "refused, nothing changed"; fi
if ! [[ "$SHA" =~ ^[0-9a-f]{40}$ ]]; then say 1 "refused: <sha> must be the full 40-character commit id"; finish 2 "refused, nothing changed"; fi
if ! git --git-dir="$GIT_DIR_ARG" cat-file -e "$SHA^{commit}" 2>/dev/null; then
  say 1 "refused: commit $SHA12 does not exist in $GIT_DIR_ARG"; finish 2 "refused, nothing changed"
fi
staged=$(git --git-dir="$AGENT_REPO" rev-parse "refs/heads/$REF" 2>/dev/null || true)
if [ "$staged" != "$SHA" ]; then
  say 1 "refused: the agent repo's refs/heads/$REF is ${staged:-missing}, not $SHA (stage it there first)"; finish 2 "refused, nothing changed"
fi
say 1 "ok (root; $SHA12 exists; $AGENT_REPO refs/heads/$REF = $SHA12)"

# ---- helpers on the CLIs' status output ---------------------------------------------------------------------------------
live_commit() { # the commit: line directly under "active slot:" (not the "previous:" line); only a full sha counts
  local gs c; gs=$(axion-guard status 2>/dev/null) || return 1
  c=$(awk '/^active slot:/ {f=1; next} f && /^[[:space:]]+commit:/ {print $2; exit} f && /^[^[:space:]]/ {exit}' <<<"$gs")
  [[ "$c" =~ ^[0-9a-f]{40}$ ]] || return 1
  echo "$c"
}
is_ancestor() { git --git-dir="$GIT_DIR_ARG" merge-base --is-ancestor "$1" "$SHA" 2>/dev/null; }
# none | pending | unfinished | unreadable: what axion-guard status says about a deploy. The Guard CLI writes `pending` before a deploy and the
# core writes `deploying` at every step, so a RUNNING deploy and a KILLED one both print the pending line AND the UNFINISHED DEPLOY line;
# only `axion-evolve status` (guard: idle = the Guard lock is free) tells them apart (see stale_marker)
guard_state() {
  local gs; gs=$(axion-guard status 2>/dev/null) || { echo unreadable; return; }
  if grep -q '^pending (deploy in progress)' <<<"$gs"; then echo pending
  elif grep -q '^UNFINISHED DEPLOY' <<<"$gs"; then echo unfinished
  elif grep -q '^no deploy in progress' <<<"$gs"; then echo none
  else echo unreadable; fi
}
idle_now() { # 0 when the runner lock is free, the guard is idle and no deploy is in progress
  local es; es=$(axion-evolve status 2>/dev/null) || return 1
  grep -q '^runner lock: free' <<<"$es" && grep -q '^guard: idle' <<<"$es" && [ "$(guard_state)" = none ]
}
# 0 when a deploy marker shows while the Guard lock is free (`guard: idle`): nobody is deploying, so a killed deploy left it. The marker is
# the UNFINISHED DEPLOY line (with or without the pending line), or (M5) the `pending (deploy in progress)` line alone: the Guard CLI
# writes `pending` while it holds the lock, before the core's first `deploying`, so a deploy killed in between leaves only that line.
# A running deploy holds the lock (guard: deploying) and is waited through. Sets STALE_MSG to the owner message of the marker seen.
STALE_UNFINISHED="axion-guard status shows an UNFINISHED DEPLOY while the Guard is idle (no deploy is running); the owner must look (axion-guard status, then axion-guard rollback)"
STALE_PENDING="axion-guard status shows 'pending (deploy in progress)' without an UNFINISHED DEPLOY line while the Guard is idle (no deploy is running: one was killed before its first step); the owner must look (axion-guard status; axion-guard rollback does not clear this line, only the next axion-guard deploy replaces it): send this output to Claude Code"
STALE_MSG="$STALE_UNFINISHED"
stale_marker() {
  local gs es
  gs=$(axion-guard status 2>/dev/null) || return 1
  if grep -q '^UNFINISHED DEPLOY' <<<"$gs"; then STALE_MSG="$STALE_UNFINISHED"
  elif grep -q '^pending (deploy in progress)' <<<"$gs"; then STALE_MSG="$STALE_PENDING"
  else return 1; fi
  es=$(axion-evolve status 2>/dev/null) || return 1
  grep -q '^guard: idle' <<<"$es"
}
busy_reason() {
  local es r=""
  es=$(axion-evolve status 2>&1 || true)
  grep -q '^runner lock: free' <<<"$es" || r="runner lock not free"
  grep -q '^guard: idle' <<<"$es" || r="${r:+$r, }guard not idle"
  [ "$(guard_state)" = none ] || r="${r:+$r, }deploy in progress or its state unreadable"
  echo "${r:-status unreadable}"
}
# the mission whose newest live "end" line has no later "outcome" line of the same mission ("" = none; rc 1 = cannot tell)
outcome_pending() {
  [ -e "$HISTORY" ] || return 0
  command -v node >/dev/null 2>&1 || return 1
  node -e '
    const fs = require("node:fs");
    const rows = fs.readFileSync(process.argv[1], "utf8").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    let i = -1; rows.forEach((r, k) => { if (r.event === "end" && r.outcome === "live") i = k; });
    if (i < 0 || !rows[i].mission) process.exit(0);
    const m = rows[i].mission;
    if (!rows.slice(i + 1).some((r) => r.event === "outcome" && r.mission === m)) process.stdout.write(m);
  ' "$HISTORY" 2>/dev/null
}
# 0 when <mission>'s newest live "end" line has a later "outcome" line of that mission that is `reverted` or `revert_filed` (written by
# golive's own `outcome --now`: before it, outcome_pending saw no outcome line after that end line)
outcome_reverted() { # <mission>
  [ -e "$HISTORY" ] || return 1
  command -v node >/dev/null 2>&1 || return 1
  node -e '
    const fs = require("node:fs");
    const rows = fs.readFileSync(process.argv[1], "utf8").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const m = process.argv[2];
    let i = -1; rows.forEach((r, k) => { if (r.event === "end" && r.outcome === "live" && r.mission === m) i = k; });
    process.exit(i >= 0 && rows.slice(i + 1).some((r) => r.event === "outcome" && r.mission === m && (r.outcome === "reverted" || r.outcome === "revert_filed")) ? 0 : 1);
  ' "$HISTORY" "$1" 2>/dev/null
}
# Resume golive's own pause, and only that: PAUSED must still hold golive's reason and no quota pause may be active
# (axion-evolve resume deletes PAUSED whatever it holds, clears QUOTA-PAUSE.json and starts the rollback streak over).
# Sets RESUME_RESULT = resumed | gone (the pause was lifted by someone else) | skipped (someone else's pause, left alone) | left (golive's own
# pause kept: quota pause active or status unreadable) | failed (the resume command failed); PAUSE says why.
resume_checked() { # <step>
  local es pl
  RESUME_RESULT=skipped
  if ! es=$(axion-evolve status 2>/dev/null) || ! grep -q '^paused: ' <<<"$es"; then
    RESUME_RESULT=left; PAUSE="pause state unknown (axion-evolve status unreadable); golive did not resume"; say "$1" "not resumed: cannot read axion-evolve status"; return 0
  fi
  pl=$(grep -m1 '^paused: ' <<<"$es" || true)
  if [[ "$pl" == "paused: no"* ]]; then
    RESUME_RESULT=gone; PAUSE="not paused (the pause was lifted by someone else during golive)"; say "$1" "no pause left to resume"; return 0
  fi
  if [[ "$pl" != *": golive $SHA12)" ]]; then
    PAUSE="PAUSED by someone else during golive ($pl); golive did not resume it"; say "$1" "not resumed: the pause is no longer golive's"; return 0
  fi
  if ! grep -q '^quota pause: no' <<<"$es"; then
    RESUME_RESULT=left; PAUSE="PAUSED by golive and NOT resumed: a quota pause is active (axion-evolve resume would clear it); run axion-evolve resume yourself when it is fine"
    say "$1" "not resumed: a quota pause is active"; return 0
  fi
  if axion-evolve resume >/dev/null; then RESUME_RESULT=resumed; PAUSE="not paused (golive resumed its own pause)"; say "$1" "resumed (golive's own pause)"
  else RESUME_RESULT=failed; PAUSE="PAUSED by golive (resume failed: run axion-evolve resume)"; say "$1" "axion-evolve resume FAILED"; fi
}

# ---- 2 live must be an ancestor of <sha> --------------------------------------------------------------------------------
LIVE_FULL=$(live_commit || true)
if [ -z "$LIVE_FULL" ]; then say 2 "refused: cannot read the live commit from axion-guard status"; finish 3 "refused, nothing changed"; fi
LIVE12="${LIVE_FULL:0:12}"; LIVE="$LIVE12"; INSTALLED="$LIVE12 (assumed = live)"
if stale_marker; then # twice, a poll apart: a deploy that is just ending clears its marker a moment after its lock
  sleep "$POLL_S"
  if stale_marker; then say 2 "refused: $STALE_MSG"; finish 4 "refused, nothing changed"; fi
fi
if ! is_ancestor "$LIVE_FULL"; then
  say 2 "refused: live $LIVE12 is not an ancestor of $SHA12; merge evolve/main first"; finish 3 "refused, nothing changed"
fi
say 2 "ok (live $LIVE12 is an ancestor of $SHA12)"

# ---- 3 pause --------------------------------------------------------------------------------------------------------------
if ! es0=$(axion-evolve status 2>/dev/null) || ! grep -q '^paused: ' <<<"$es0"; then
  say 3 "refused: cannot tell whether the runner is paused (axion-evolve status is unreadable)"; finish 2 "refused, nothing changed"
fi
pl0=$(grep -m1 '^paused: ' <<<"$es0" || true)
# anchored to the format `axion-evolve pause` writes (paused by the owner at <ISO time>: <reason>): a free-text pause of the owner's
# that merely ends in "golive <12 hex>" is not golive's to take over
TAKEOVER_RE='^paused: YES \(paused by the owner at [0-9TZ:.-]+: golive ([0-9a-f]{12})\)$'
if [[ "$pl0" =~ $TAKEOVER_RE ]] && grep -q '^quota pause: no' <<<"$es0"; then
  # S11-R4: the pause of an earlier golive (killed, or one that ended paused after a failed deploy; no other golive can run now, we
  # hold the lock). golive pauses again with its own reason and treats the pause as its own: resume_checked lifts it at the end, the
  # failure paths keep it. With a quota pause active the pause is left alone, like any other (axion-evolve resume would clear it).
  earlier="${BASH_REMATCH[1]}"
  PAUSE="paused (an earlier golive's pause; left as it was)"
  if ! axion-evolve pause golive "$SHA12" >/dev/null; then say 3 "axion-evolve pause FAILED (taking over the pause of an earlier golive, $earlier)"; finish 2 "refused, nothing changed"; fi
  WE_PAUSED=1; PAUSE="PAUSED by golive (took over the pause of an earlier golive, $earlier)"
  say 3 "took over the pause of an earlier golive ($earlier): paused again as golive $SHA12"
elif grep -q '^paused: YES' <<<"$es0"; then
  say 3 "the runner was already paused (not by golive): it will not be resumed by golive"; PAUSE="paused (already paused before golive; left as it was)"
else
  # a signal handled right after the pause command returns must not report "not paused": the state is unknown until we have looked
  PAUSE="pause state unknown (golive was pausing it; check axion-evolve status)"
  if ! axion-evolve pause golive "$SHA12" >/dev/null; then PAUSE="not paused by golive"; say 3 "axion-evolve pause FAILED"; finish 2 "refused, nothing changed"; fi
  WE_PAUSED=1; PAUSE="PAUSED by golive"; say 3 "paused (golive $SHA12)"
fi

# ---- 4 wait until idle, then have a just-live change measured while paused -----------------------------------------------
start_ms=$(now_ms); limit_ms=$(awk -v s="$WAIT_S" 'BEGIN { printf "%d", s * 1000 }')
past_deadline() { [ $(( $(now_ms) - start_ms )) -ge "$limit_ms" ]; }
wait_idle() {
  local stale=0
  until idle_now; do
    # a running deploy (guard: deploying, pending line) is waited through; a marker with the Guard idle on two polls in a row is stale
    if stale_marker; then stale=$((stale + 1)); else stale=0; fi
    if [ "$stale" -ge 2 ]; then say 4 "$STALE_MSG"; finish 4 "gave up: nothing stopped, nothing installed"; fi
    if past_deadline; then
      say 4 "timed out after ${WAIT_S}s ($(busy_reason))"
      finish 4 "gave up waiting for the runner to go idle; nothing stopped, nothing installed"
    fi
    sleep "$POLL_S"
  done
  say 4 "idle (runner lock free, guard idle, no deploy in progress) after $(( ($(now_ms) - start_ms) / 1000 ))s"
}
wait_idle
m=$(outcome_pending || true)
if [ -n "$m" ]; then
  # I1 (final review): measured by the runner's own outcome check while paused, never by resuming the runner into a full tick
  say 4 "$m went live and has no outcome line yet: measuring it while paused (axion-evolve outcome --now)"
  otmp=$(mktemp -d)
  while :; do
    orc=0; axion-evolve outcome --now >"$otmp/out" 2>"$otmp/err" || orc=$?
    [ "$orc" = 4 ] || break
    if past_deadline; then
      rm -rf "$otmp"
      say 4 "timed out after ${WAIT_S}s: the runner lock stayed held, so $m was not measured"
      finish 4 "gave up waiting; nothing stopped, nothing installed"
    fi
    sleep "$POLL_S"
  done
  oline=$(tail -n 1 "$otmp/out" | cut -c1-300); oerr=$(tail -n 1 "$otmp/err" | cut -c1-300); rm -rf "$otmp"
  # whatever the exit code: the history line is written first, so a later failure of the command can follow a `reverted` line
  if outcome_reverted "$m"; then
    say 4 "the outcome check found $m worse ($oline): its revert must run before anything goes live on top"
    if [ "$WE_PAUSED" = 1 ]; then resume_checked 4; fi
    finish 3 "a revert was filed for $m; let it land, then merge evolve/main and run golive again"
  fi
  case "$orc" in
    0) if [ "$(outcome_pending || true)" = "$m" ]; then say 4 "WARNING: $m still has no outcome line ($oline); it goes unmeasured"
       else say 4 "outcome of $m: $oline"; fi ;;
    2) say 4 "WARNING: the installed runner has no 'axion-evolve outcome --now' (older than step 9): $m goes unmeasured (the deploy makes it 'not live any more')" ;;
    *) say 4 "WARNING: $m was not measured (axion-evolve outcome --now exit $orc: ${oerr:-no message}); it goes unmeasured" ;;
  esac
  wait_idle
fi

# ---- 5 live again ---------------------------------------------------------------------------------------------------------
LIVE_FULL=$(live_commit || true)
if [ -z "$LIVE_FULL" ]; then
  say 5 "cannot read the live commit again"
  if [ "$WE_PAUSED" = 1 ]; then resume_checked 5; fi
  finish 3 "stopped before the runner was stopped; nothing installed"
fi
if [ "${LIVE_FULL:0:12}" != "$LIVE12" ]; then
  LIVE12="${LIVE_FULL:0:12}"; LIVE="$LIVE12"; INSTALLED="$LIVE12 (assumed = live)"
  if ! is_ancestor "$LIVE_FULL"; then
    say 5 "live moved to $LIVE12 and is not an ancestor of $SHA12; merge evolve/main first"
    if [ "$WE_PAUSED" = 1 ]; then resume_checked 5; fi
    finish 3 "stopped before the runner was stopped; nothing installed"
  fi
  say 5 "live moved to $LIVE12 while waiting; still an ancestor of $SHA12"
else say 5 "live unchanged ($LIVE12)"; fi

# ---- from here on a dropped terminal or Ctrl-C must not kill the install or the deploy ------------------------------------
on_signal_critical() { SIGNALS=$((SIGNALS + 1)); say signal "received and ignored: the stop/install/deploy must finish (log: $LOG)"; }
trap on_signal_critical INT TERM HUP
run_critical() { # <command…>: its own session (no terminal signal reaches it), output in $LOG and shown as it comes
  local off rc=0 tp
  off=$(wc -c <"$LOG" 2>/dev/null || echo 0)
  TAILING=1
  tail -c +"$((off + 1))" -f "$LOG" 2>/dev/null 9>&- & tp=$! # 9>&-: a tail orphaned by a kill -9 must not hold the lock
  setsid --wait "$@" </dev/null >>"$LOG" 2>&1 9>&- || rc=$?
  sleep 0.3; kill "$tp" 2>/dev/null || true; wait "$tp" 2>/dev/null || true
  TAILING=0
  return "$rc"
}

# ---- 6 stop the runner ----------------------------------------------------------------------------------------------------
say 6 "log of the install and the deploy: $LOG"
if ! systemctl stop axion-evolve; then
  RUNNER="state unknown (stop failed; check systemctl status axion-evolve)"
  say 6 "systemctl stop axion-evolve FAILED"; finish 5 "stop failed; nothing installed, still paused"
fi
RUNNER="stopped"; say 6 "stopped axion-evolve"

# ---- 7 install ------------------------------------------------------------------------------------------------------------
INSTALL_OFF=$(wc -c <"$LOG" 2>/dev/null || echo 0)
INSTALL_RC=0
run_critical "$INSTALL_SH" "$GIT_DIR_ARG" "$SHA" || INSTALL_RC=$?
if [ "$INSTALL_RC" != 0 ]; then
  # F5: install.sh exits 2 for its refusals, but some come after its first step (a changed tree). Only a 2 whose output has no "== <step>"
  # line, so before step 0, changed nothing (its runner-running, Guard-deploying and root checks): the rerun is clean
  INSTALL_OUT=$(tail -c +"$((INSTALL_OFF + 1))" "$LOG" 2>/dev/null || true)
  if [ "$INSTALL_RC" = 2 ] && ! grep -q '^== ' <<<"$INSTALL_OUT"; then
    REFUSAL=$(grep '^install: ' <<<"$INSTALL_OUT" | tail -n 1 | cut -c 1-300 || true)
    [ -n "$REFUSAL" ] || REFUSAL="install: no reason line"
    INSTALLED="unchanged (install.sh refused before changing anything)"
    say 7 "install.sh refused before changing anything (${REFUSAL#install: })"
    finish 6 "install.sh refused before changing anything (${REFUSAL#install: }); the runner stays stopped and paused; run golive again"
  fi
  INSTALLED="UNKNOWN (install.sh failed partway; the tree may be mixed)"
  say 7 "install.sh FAILED"
  finish 6 "install failed; the runner stays stopped and paused; send this output to Claude Code, do not restart anything"
fi
INSTALLED="$SHA12"; say 7 "installed $SHA12"

# ---- 8 deploy -------------------------------------------------------------------------------------------------------------
if ! run_critical axion-guard deploy "$REF" --approve "$SHA" --approve-base "$LIVE_FULL"; then
  # M2: normally the Guard has rolled back by itself (no deploy in progress, live = the old live). A Guard double fault (its rollback
  # failed too) leaves its deploy marker: then install.sh would refuse the re-install, and live is what axion-guard status says
  gst=$(guard_state); lnow=$(live_commit || true); lnow12="${lnow:0:12}"; [ -n "$lnow" ] || lnow12=unreadable
  if [ "$gst" != none ] || [ "$lnow" != "$LIVE_FULL" ]; then
    INSTALLED="$SHA12 (the re-install of $LIVE12 was not tried: the Guard did not settle)"
    LIVE="not settled (axion-guard status: commit $lnow12, deploy state $gst)"
    say 8 "axion-guard deploy FAILED and the Guard did not settle (deploy state $gst, live $lnow12); no re-install"
    finish 7 "deploy failed and the Guard did not settle; the runner stays stopped and paused; the owner looks at axion-guard status (axion-guard rollback once no deploy runs); send this output to Claude Code"
  fi
  say 8 "axion-guard deploy FAILED; the Guard rolled back to live $LIVE12 by itself (axion-guard status: live $LIVE12, no deploy in progress); reinstalling $LIVE12"
  if ! run_critical "$INSTALL_SH" "$GIT_DIR_ARG" "$LIVE_FULL"; then
    INSTALLED="UNKNOWN ($SHA12 if install.sh refused before changing anything, else partly $LIVE12)"
    say 8 "re-install of live $LIVE12 FAILED"
    finish 7 "deploy failed (the Guard rolled back: live is still $LIVE12) and the re-install of live failed; the runner stays stopped and paused; send this output to Claude Code"
  fi
  INSTALLED="$LIVE12"; say 8 "installed $LIVE12 again (installed = live)"
  if systemctl daemon-reload && systemctl start axion-evolve; then RUNNER="started"; say 8 "runner started, left paused"
  else RUNNER="stopped (daemon-reload or start failed)"; say 8 "daemon-reload or start FAILED"; fi
  finish 7 "deploy of $SHA12 failed and was rolled back; the owner or Claude Code should look (the pause is kept)"
fi
LIVE="$SHA12"; say 8 "deployed $SHA12 (live = $SHA12)"

# ---- 9 start and resume ---------------------------------------------------------------------------------------------------
if ! systemctl daemon-reload; then say 9 "systemctl daemon-reload FAILED"; finish 5 "deployed, but daemon-reload failed; the runner is stopped (start it by hand)"; fi
if ! systemctl start axion-evolve; then say 9 "systemctl start axion-evolve FAILED"; finish 5 "deployed, but the runner did not start"; fi
RUNNER="started"; say 9 "daemon-reload, started axion-evolve"
if [ "$WE_PAUSED" = 1 ]; then
  resume_checked 9
  [ "$RESUME_RESULT" != failed ] || finish 5 "deployed and started, but resume failed"
  [ "$RESUME_RESULT" != left ] || finish 5 "deployed and started, but golive did not resume (a quota pause is active, or the pause state could not be read; see the pause state)"
else say 9 "no resume (the pause was not golive's)"; fi
finish 0 "done: $SHA12 is installed and live"
