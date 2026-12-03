#!/usr/bin/env bash
# One root command that takes a staged commit live safely (evolution step 9, design §4, S9-R7). Run as root from the worktree
# (NOT from the installed tree that install.sh replaces). It pauses the runner, waits until the runner is idle (so a stop never
# kills a change mid-deploy and the change's outcome is measured), stops it, installs the new Guard/runner, deploys the same
# commit and starts the runner again. Usage:
#   evolve/golive.sh <git-dir-of-the-AXION-repo> <full-sha> <incoming-ref>
#     e.g. evolve/golive.sh /home/luca/AXION-s9/.git 0123...cdef evolve-step9
# <incoming-ref> is the branch the agent repo ($AGENT_REPO) already holds at <full-sha> (the staged commit).
# Steps (each prints one line "golive: <step>: <result>"; the last line gives the exit code and the host state):
#   1 checks (root; <sha> exists in <git-dir>; the agent repo's refs/heads/<incoming-ref> equals <sha>)   -> exit 2
#   2 live commit (axion-guard status) must be an ancestor of <sha> (else "merge evolve/main first")      -> exit 3
#   3 remember whether the runner was already paused; axion-evolve pause "golive <sha12>" unless it was
#   4 wait until the runner lock is free, the guard is idle and no deploy is in progress                  -> exit 4 (still paused)
#   5 read live again; moved and no longer an ancestor of <sha>: resume (only if this script paused)      -> exit 3
#   6 systemctl stop axion-evolve                                                                          -> exit 5 (paused)
#   7 install.sh <git-dir> <sha> (a failed install may leave a mixed tree: runner stays stopped, paused)  -> exit 6
#   8 axion-guard deploy <incoming-ref> --approve <sha> --approve-base <live>; on failure the Guard has rolled back to the old
#     live by itself: install.sh <git-dir> <old live> again (installed = live), start the runner, stay paused -> exit 7
#   9 systemctl daemon-reload + start axion-evolve; axion-evolve resume (only if this script paused)       -> exit 0
#     (a failing daemon-reload, start or resume here also exits 5: the deploy itself succeeded, see the last line)
# A pause this script did not make is never resumed by it.
# Env: EVOLVE_ROOT (default /srv/axion-evolve), AGENT_REPO (default $EVOLVE_ROOT/repo.git), INSTALL_SH (default install.sh next
#      to this file), GOLIVE_POLL_S (poll interval of step 4, default 10), GOLIVE_WAIT_S (longest wait of step 4, default 5400)
set -euo pipefail

ROOT="${EVOLVE_ROOT:-/srv/axion-evolve}"
AGENT_REPO="${AGENT_REPO:-$ROOT/repo.git}"
INSTALL_SH="${INSTALL_SH:-$(cd "$(dirname "$0")" && pwd)/install.sh}"
POLL_S="${GOLIVE_POLL_S:-10}"
WAIT_S="${GOLIVE_WAIT_S:-5400}"

# what the last line reports; updated as the steps change the host
RUNNER="running (untouched)"; PAUSE="not paused by golive"; INSTALLED="?"; LIVE="?"

say() { echo "golive: $1: $2"; }
finish() { # <exit code> <meaning>
  echo "golive: $2 (exit $1). Host: runner $RUNNER; $PAUSE; installed = $INSTALLED; live = $LIVE."
  exit "$1"
}
now_ms() { echo $(( $(date +%s%N) / 1000000 )); }

GIT_DIR_ARG="${1:-}"; SHA="${2:-}"; REF="${3:-}"
if [ -z "$GIT_DIR_ARG" ] || [ -z "$SHA" ] || [ -z "$REF" ] || [ $# -gt 3 ]; then
  echo "usage: evolve/golive.sh <git-dir> <full-sha> <incoming-ref>" >&2; exit 2
fi
SHA12="${SHA:0:12}"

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
live_commit() { # the commit: line directly under "active slot:" (not the "previous:" line)
  local gs; gs=$(axion-guard status 2>/dev/null) || return 1
  awk '/^active slot:/ {f=1; next} f && /^[[:space:]]+commit:/ {print $2; exit} f && /^[^[:space:]]/ {exit}' <<<"$gs"
}
is_ancestor() { git --git-dir="$GIT_DIR_ARG" merge-base --is-ancestor "$1" "$SHA" 2>/dev/null; }
idle_now() { # 0 when the runner lock is free, the guard is idle and no deploy is in progress
  local es gs
  es=$(axion-evolve status 2>/dev/null) || return 1
  gs=$(axion-guard status 2>/dev/null) || return 1
  grep -q '^runner lock: free' <<<"$es" && grep -q '^guard: idle' <<<"$es" && ! grep -q '^pending (deploy in progress)' <<<"$gs"
}
busy_reason() {
  local es gs r=""
  es=$(axion-evolve status 2>&1 || true); gs=$(axion-guard status 2>&1 || true)
  grep -q '^runner lock: free' <<<"$es" || r="runner lock not free"
  grep -q '^guard: idle' <<<"$es" || r="${r:+$r, }guard not idle"
  ! grep -q '^pending (deploy in progress)' <<<"$gs" || r="${r:+$r, }deploy in progress"
  echo "${r:-status unreadable}"
}
resume_if_ours() {
  if [ "$WE_PAUSED" = 1 ]; then
    if axion-evolve resume >/dev/null; then PAUSE="not paused (golive resumed its own pause)"; say "$1" "resumed (golive's own pause)"
    else PAUSE="PAUSED by golive (resume failed: run axion-evolve resume)"; say "$1" "resume FAILED"; fi
  fi
}

# ---- 2 live must be an ancestor of <sha> --------------------------------------------------------------------------------
LIVE_FULL=$(live_commit || true)
if [ -z "$LIVE_FULL" ]; then say 2 "refused: cannot read the live commit from axion-guard status"; finish 3 "refused, nothing changed"; fi
LIVE12="${LIVE_FULL:0:12}"; LIVE="$LIVE12"; INSTALLED="$LIVE12 (assumed = live)"
if ! is_ancestor "$LIVE_FULL"; then
  say 2 "refused: live $LIVE12 is not an ancestor of $SHA12; merge evolve/main first"; finish 3 "refused, nothing changed"
fi
say 2 "ok (live $LIVE12 is an ancestor of $SHA12)"

# ---- 3 pause --------------------------------------------------------------------------------------------------------------
WE_PAUSED=0
es0=$(axion-evolve status 2>/dev/null || true)
if grep -q '^paused: YES' <<<"$es0"; then
  say 3 "the runner was already paused (not by golive): it will not be resumed by golive"; PAUSE="paused (already paused before golive; left as it was)"
else
  if ! axion-evolve pause golive "$SHA12" >/dev/null; then say 3 "axion-evolve pause FAILED"; finish 2 "refused, nothing changed"; fi
  WE_PAUSED=1; PAUSE="PAUSED by golive"; say 3 "paused (golive $SHA12)"
fi

# ---- 4 wait until idle ----------------------------------------------------------------------------------------------------
start_ms=$(now_ms); limit_ms=$(awk -v s="$WAIT_S" 'BEGIN { printf "%d", s * 1000 }')
until idle_now; do
  if [ $(( $(now_ms) - start_ms )) -ge "$limit_ms" ]; then
    say 4 "timed out after ${WAIT_S}s ($(busy_reason))"
    finish 4 "gave up waiting for the runner to go idle; nothing stopped, nothing installed"
  fi
  sleep "$POLL_S"
done
say 4 "idle (runner lock free, guard idle, no deploy in progress) after $(( ($(now_ms) - start_ms) / 1000 ))s"

# ---- 5 live again ---------------------------------------------------------------------------------------------------------
LIVE_FULL=$(live_commit || true)
if [ -z "$LIVE_FULL" ]; then
  resume_if_ours 5; say 5 "cannot read the live commit again"; finish 3 "stopped before the runner was stopped; nothing installed"
fi
if [ "${LIVE_FULL:0:12}" != "$LIVE12" ]; then
  LIVE12="${LIVE_FULL:0:12}"; LIVE="$LIVE12"; INSTALLED="$LIVE12 (assumed = live)"
  if ! is_ancestor "$LIVE_FULL"; then
    say 5 "live moved to $LIVE12 and is not an ancestor of $SHA12; merge evolve/main first"
    resume_if_ours 5; finish 3 "stopped before the runner was stopped; nothing installed"
  fi
  say 5 "live moved to $LIVE12 while waiting; still an ancestor of $SHA12"
else say 5 "live unchanged ($LIVE12)"; fi

# ---- 6 stop the runner ----------------------------------------------------------------------------------------------------
if ! systemctl stop axion-evolve; then
  RUNNER="state unknown (stop failed; check systemctl status axion-evolve)"
  say 6 "systemctl stop axion-evolve FAILED"; finish 5 "stop failed; nothing installed, still paused"
fi
RUNNER="stopped"; say 6 "stopped axion-evolve"

# ---- 7 install ------------------------------------------------------------------------------------------------------------
if ! "$INSTALL_SH" "$GIT_DIR_ARG" "$SHA"; then
  INSTALLED="UNKNOWN (install.sh failed partway; the tree may be mixed)"
  say 7 "install.sh FAILED"
  finish 6 "install failed; the runner stays stopped and paused; send this output to Claude Code, do not restart anything"
fi
INSTALLED="$SHA12"; say 7 "installed $SHA12"

# ---- 8 deploy -------------------------------------------------------------------------------------------------------------
if ! axion-guard deploy "$REF" --approve "$SHA" --approve-base "$LIVE_FULL"; then
  say 8 "axion-guard deploy FAILED; the Guard rolled back to live $LIVE12 by itself; reinstalling $LIVE12"
  if ! "$INSTALL_SH" "$GIT_DIR_ARG" "$LIVE_FULL"; then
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
resume_if_ours 9
if [ "$WE_PAUSED" = 1 ] && [ "$PAUSE" != "not paused (golive resumed its own pause)" ]; then finish 5 "deployed and started, but resume failed"; fi
[ "$WE_PAUSED" = 1 ] || say 9 "no resume (the pause was not golive's)"
finish 0 "done: $SHA12 is installed and live"
