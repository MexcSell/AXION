#!/usr/bin/env bash
# One root command that takes a staged commit live safely (evolution step 9, design §4, S9-R7). Run as root from the worktree
# (NOT from the installed tree that install.sh replaces), INSIDE tmux or screen (the install and the Guard deploy take about
# 11 minutes; from step 6 on this script survives a dropped SSH session or Ctrl-C: it ignores the signal and runs those two
# commands in their own session, logging to $GOLIVE_LOG). It pauses the runner, waits until the runner is idle (so a stop never
# kills a change mid-deploy), lets the outcome of a change that just went live be measured, stops the runner, installs the new
# Guard/runner, deploys the same commit and starts the runner again. Usage:
#   evolve/golive.sh <git-dir-of-the-AXION-repo> <full-sha> <incoming-ref>
#     e.g. evolve/golive.sh /home/luca/AXION-s9/.git 0123...cdef evolve-step9
# <incoming-ref> is the branch the agent repo ($AGENT_REPO) already holds at <full-sha> (the staged commit).
# Steps (each prints one line "golive: <step>: <result>"; the last line gives the exit code and the host state):
#   1 checks (root; <sha> exists in <git-dir>; the agent repo's refs/heads/<incoming-ref> equals <sha>)   -> exit 2
#   2 live commit (axion-guard status) must be an ancestor of <sha> (else "merge evolve/main first");
#     an unreadable live commit -> exit 3; an UNFINISHED DEPLOY shown while the Guard is idle (a stale marker; a running deploy also
#     prints it and is waited through) on two reads -> exit 4, nothing changed
#   3 axion-evolve status must be readable (else exit 2); remember whether the runner was already paused;
#     axion-evolve pause "golive <sha12>" unless it was
#   4 wait until the runner lock is free, the guard is idle and no deploy is in progress                  -> exit 4 (paused by golive; see the last line)
#     Then the outcome check: the runner measures a change that went live ("outcome" history line) only at the start of a tick,
#     and not while paused. If the newest live "end" line of $EVOLVE_ROOT/runner-history.jsonl has no later "outcome" line
#     of the same mission, golive (when the pause is its own) resumes, waits for that line (GOLIVE_OUTCOME_WAIT_S), pauses
#     again and waits for idle again. When the pause is not golive's it warns that the change goes unmeasured and goes on.
#   5 read live again; moved and no longer an ancestor of <sha>: resume (see below), exit 3                -> exit 3
#   6 systemctl stop axion-evolve                                                                          -> exit 5 (paused)
#   7 install.sh <git-dir> <sha> (a failed install may leave a mixed tree: runner stays stopped, paused)  -> exit 6
#   8 axion-guard deploy <incoming-ref> --approve <sha> --approve-base <live>; on failure the Guard has rolled back to the old
#     live by itself: install.sh <git-dir> <old live> again (installed = live), start the runner, stay paused -> exit 7
#   9 systemctl daemon-reload + start axion-evolve; resume (see below)                                     -> exit 0
#     (a failing daemon-reload or start, a failed resume, or golive not resuming its own pause because a quota pause is active or the
#     status is unreadable, also exit 5: the deploy itself succeeded, see the last line; a pause somebody else made is left alone: exit 0)
# Exit 130: interrupted by a signal before step 6 (nothing stopped; the pause stays, the last line says how to lift it).
# Resume rule: golive resumes only a pause that is still its own: `axion-evolve status` is read again and the paused line must
#   end with ": golive <sha12>)" and "quota pause: no". Any other pause (the owner's, or the runner's own safety pause after
#   rolled-back changes) and any active quota pause are left alone; the last line says so. `axion-evolve resume` also starts the
#   rollback streak over (a streak of 1 toward "pause after N rolled back" is forgotten).
# Env: EVOLVE_ROOT (default /srv/axion-evolve), AGENT_REPO (default $EVOLVE_ROOT/repo.git), INSTALL_SH (default install.sh next
#      to this file), GOLIVE_POLL_S (poll interval, default 10), GOLIVE_WAIT_S (longest wait of step 4 in all, default 5400),
#      GOLIVE_OUTCOME_WAIT_S (longest wait for one outcome line, default 600), GOLIVE_LOG (default $EVOLVE_ROOT/golive-<sha12>.log).
#      The three numbers must be positive (decimals allowed, for tests); anything else exits 2.
set -euo pipefail

ROOT="${EVOLVE_ROOT:-/srv/axion-evolve}"
AGENT_REPO="${AGENT_REPO:-$ROOT/repo.git}"
INSTALL_SH="${INSTALL_SH:-$(cd "$(dirname "$0")" && pwd)/install.sh}"
POLL_S="${GOLIVE_POLL_S:-10}"
WAIT_S="${GOLIVE_WAIT_S:-5400}"
OUTCOME_WAIT_S="${GOLIVE_OUTCOME_WAIT_S:-600}"
HISTORY="$ROOT/runner-history.jsonl"

# what the last line reports; updated as the steps change the host
RUNNER="running (untouched)"; PAUSE="not paused by golive"; INSTALLED="?"; LIVE="?"
WE_PAUSED=0; SIGNALS=0; RESUME_RESULT=""

# a dead terminal makes echo fail (EIO): never let that end the script
say() { echo "golive: $1: $2" || true; }
finish() { # <exit code> <meaning>
  local sig=""
  [ "$SIGNALS" = 0 ] || sig=" $SIGNALS signal(s) received and ignored while the stop/install/deploy ran."
  echo "golive: $2 (exit $1). Host: runner $RUNNER; $PAUSE; installed = $INSTALLED; live = $LIVE.$sig" || true
  exit "$1"
}
now_ms() { echo $(( $(date +%s%N) / 1000000 )); }
positive_number() { [[ "$1" =~ ^[0-9]+(\.[0-9]+)?$ ]] && awk -v v="$1" 'BEGIN { exit !(v > 0) }'; }

GIT_DIR_ARG="${1:-}"; SHA="${2:-}"; REF="${3:-}"
if [ -z "$GIT_DIR_ARG" ] || [ -z "$SHA" ] || [ -z "$REF" ] || [ $# -gt 3 ]; then
  echo "usage: evolve/golive.sh <git-dir> <full-sha> <incoming-ref>   (run it inside tmux or screen)" >&2; exit 2
fi
SHA12="${SHA:0:12}"
for v in GOLIVE_POLL_S:"$POLL_S" GOLIVE_WAIT_S:"$WAIT_S" GOLIVE_OUTCOME_WAIT_S:"$OUTCOME_WAIT_S"; do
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
# 0 when the UNFINISHED DEPLOY line shows (with or without the pending line) while the Guard lock is free (`guard: idle`): nobody is
# deploying, so the marker is left by a killed deploy. A running deploy holds the lock (guard: deploying) and is waited through.
stale_marker() {
  local gs es
  gs=$(axion-guard status 2>/dev/null) || return 1
  grep -q '^UNFINISHED DEPLOY' <<<"$gs" || return 1
  es=$(axion-evolve status 2>/dev/null) || return 1
  grep -q '^guard: idle' <<<"$es"
}
STALE_MSG="axion-guard status shows an UNFINISHED DEPLOY while the Guard is idle (no deploy is running); the owner must look (axion-guard status, then axion-guard rollback)"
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
# 0 paused, 1 not paused, 2 cannot tell (status unreadable or without a paused: line)
paused_now() { local es; es=$(axion-evolve status 2>/dev/null) || return 2; grep -q '^paused: ' <<<"$es" || return 2; grep -q '^paused: YES' <<<"$es"; }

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
if grep -q '^paused: YES' <<<"$es0"; then
  say 3 "the runner was already paused (not by golive): it will not be resumed by golive"; PAUSE="paused (already paused before golive; left as it was)"
else
  # a signal handled right after the pause command returns must not report "not paused": the state is unknown until we have looked
  PAUSE="pause state unknown (golive was pausing it; check axion-evolve status)"
  if ! axion-evolve pause golive "$SHA12" >/dev/null; then PAUSE="not paused by golive"; say 3 "axion-evolve pause FAILED"; finish 2 "refused, nothing changed"; fi
  WE_PAUSED=1; PAUSE="PAUSED by golive"; say 3 "paused (golive $SHA12)"
fi

# ---- 4 wait until idle, then let a just-live change be measured ----------------------------------------------------------
start_ms=$(now_ms); limit_ms=$(awk -v s="$WAIT_S" 'BEGIN { printf "%d", s * 1000 }')
out_limit_ms=$(awk -v s="$OUTCOME_WAIT_S" 'BEGIN { printf "%d", s * 1000 }')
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
gave_up=""; warned=0
while :; do
  wait_idle
  m=$(outcome_pending || true)
  if [ -z "$m" ] || [ "$m" = "$gave_up" ]; then break; fi
  if [ "$WE_PAUSED" != 1 ]; then
    [ "$warned" = 1 ] || say 4 "WARNING: $m went live and has no outcome line yet; the runner is paused by someone else, so the deploy will make it 'not live any more' (unmeasured)"
    warned=1; break
  fi
  resume_checked 4
  if [ "$RESUME_RESULT" != resumed ] && [ "$RESUME_RESULT" != gone ]; then
    say 4 "WARNING: $m has no outcome line yet and golive cannot resume to let it be measured; it will go unmeasured"; break
  fi
  say 4 "waiting for the outcome of $m (runner resumed; up to ${OUTCOME_WAIT_S}s)"
  o_start=$(now_ms); timed_out=0; hit_deadline=0
  while [ -n "$(outcome_pending || true)" ]; do
    if past_deadline; then hit_deadline=1; break; fi
    if [ $(( $(now_ms) - o_start )) -ge "$out_limit_ms" ]; then timed_out=1; break; fi
    sleep "$POLL_S"
  done
  # pause again (never over a pause somebody else made meanwhile)
  pn=0; paused_now || pn=$?
  if [ "$pn" = 2 ]; then
    PAUSE="pause state unknown (axion-evolve status unreadable); golive neither paused nor resumed"
    say 4 "cannot tell whether the runner is paused (axion-evolve status unreadable); not pausing over what may be someone else's pause"
    finish 4 "gave up; nothing stopped, nothing installed"
  elif [ "$pn" = 0 ]; then
    WE_PAUSED=0; PAUSE="PAUSED by someone else while golive waited for the outcome; golive will not resume it"
    say 4 "the runner got paused by someone else meanwhile; golive keeps hands off"
  else
    PAUSE="pause state unknown (golive was pausing it again; check axion-evolve status)"
    if ! axion-evolve pause golive "$SHA12" >/dev/null; then
      say 4 "axion-evolve pause FAILED (to pause again)"; PAUSE="NOT paused (pausing again failed)"
      finish 2 "could not pause again after waiting for the outcome; nothing stopped, nothing installed"
    fi
    PAUSE="PAUSED by golive"; say 4 "paused again (golive $SHA12)"
  fi
  if [ "$hit_deadline" = 1 ]; then
    say 4 "timed out after ${WAIT_S}s waiting for the outcome of $m"
    finish 4 "gave up waiting; nothing stopped, nothing installed"
  fi
  if [ "$timed_out" = 1 ]; then gave_up="$m"; say 4 "WARNING: no outcome line for $m after ${OUTCOME_WAIT_S}s; going on (it may go unmeasured)"; fi
done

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
LOG="${GOLIVE_LOG:-$ROOT/golive-$SHA12.log}"
(umask 077; : >>"$LOG") 2>/dev/null || LOG=$(mktemp /tmp/golive-XXXXXX.log)
run_critical() { # <command…>: its own session (no terminal signal reaches it), output in $LOG and shown as it comes
  local off rc=0 tp
  off=$(wc -c <"$LOG" 2>/dev/null || echo 0)
  tail -c +"$((off + 1))" -f "$LOG" 2>/dev/null & tp=$!
  setsid --wait "$@" </dev/null >>"$LOG" 2>&1 || rc=$?
  sleep 0.3; kill "$tp" 2>/dev/null || true; wait "$tp" 2>/dev/null || true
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
if ! run_critical "$INSTALL_SH" "$GIT_DIR_ARG" "$SHA"; then
  INSTALLED="UNKNOWN (install.sh failed partway; the tree may be mixed)"
  say 7 "install.sh FAILED"
  finish 6 "install failed; the runner stays stopped and paused; send this output to Claude Code, do not restart anything"
fi
INSTALLED="$SHA12"; say 7 "installed $SHA12"

# ---- 8 deploy -------------------------------------------------------------------------------------------------------------
if ! run_critical axion-guard deploy "$REF" --approve "$SHA" --approve-base "$LIVE_FULL"; then
  say 8 "axion-guard deploy FAILED; the Guard rolled back to live $LIVE12 by itself; reinstalling $LIVE12"
  if ! run_critical "$INSTALL_SH" "$GIT_DIR_ARG" "$LIVE_FULL"; then
    INSTALLED="UNKNOWN (re-install of $LIVE12 failed; the tree may be mixed)"
    say 8 "re-install of live $LIVE12 FAILED"
    finish 7 "deploy failed and the re-install of live failed; the runner stays stopped and paused; send this output to Claude Code"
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
