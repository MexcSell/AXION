#!/usr/bin/env bash
# Every check for one candidate, inside the checks container (evolve/docker/checks.Dockerfile), on an --internal network
# with a throw-away PostgreSQL. Run as the Guard's worker user (axion-ws, R31; --user; the checks image gives that uid a nologin passwd entry): bash /guard/run-checks.sh, where /guard/run-checks.sh is the
# Guard's installed copy mounted read-only from outside /app (never the candidate's own copy).
# The container is read-only (`docker run --read-only`): nothing under /app can be written by the tests. Writable are only
# /tmp (tmpfs), /out (bind) and /dev/shm. The few paths the suite writes inside /app are links baked into the checks image
# (server/.env, server/data, server/node_modules/.vite*, .vitest-cache, web/node_modules/.vite*) into /tmp/axion-checks/.
#
# Environment (in):
#   TEST_DATABASE_URL  the throw-away axion_test database (server tests: one schema per test file)
#   E2E_DATABASE_URL   the throw-away axion_e2e database (browser checks; e2e-serve.ts empties it on every start)
#   GIT_DIR, GIT_WORK_TREE=/app (optional)  the repository's git dir mounted read-only, for the contract test that diffs
#                      against a base commit. The mounted index belongs to another checkout, so a private index of
#                      AXION_COMMIT (else HEAD) is built in /tmp; nothing is ever written into the mount.
#   PGUSER             the throw-away's role, used by the socket-URL test (migrate-start.test.ts), which connects to
#                      postgresql:///axion_test?host=/var/run/postgresql: mount the throw-away's socket dir (a shared volume)
#                      at /var/run/postgresql. Without the socket that test fails (connection refused/ENOENT is not a skip).
#   AXION_E2E_SCRIPTS  browser scripts (web/scripts/<name>.mjs), space-separated, each run on its own through the candidate's
#                      web/scripts/api-e2e.sh (a fresh e2e stack per script) with DATA_MODE=api. G1: the Guard always sets
#                      it (evolve/guard/e2e-scripts.ts): api-auth-flow.mjs, then its installed regression list
#                      evolve/e2e-scripts.txt, then every web/scripts/*.mjs the candidate adds or modifies against the live
#                      commit. Unset: the default api-auth-flow.mjs (ruling R6: api-flows.mjs still asserts the DEMO missions
#                      retired in d637bc6c, so it is in neither the default nor the list). Step browser-scripts fails when a
#                      name is not a plain script name (^[A-Za-z0-9_-][A-Za-z0-9._-]*\.mjs$), when the value is set but names no
#                      script or has a line break, or when the candidate has no such file: without the owner's approval a
#                      change cannot drop a regression script by deleting or renaming it. With it (approval of this commit on
#                      this base; the deletion is a protected hit), the Guard leaves each such listed script out of
#                      AXION_E2E_SCRIPTS and names it, in the needs_owner reason before and in the checks detail after.
#                      The other scripts still run.
#   AXION_CHECKS_MODE  full (default) or scripts (step 4, `axion-guard test`: the proof check and the benchmark). Scripts mode
#                      skips server-typecheck, the full server-tests and web-typecheck. It runs each browser script in
#                      AXION_E2E_SCRIPTS (as browser-checks does; unset or empty = none, no default) and each server test file
#                      in AXION_SERVER_TESTS (space-separated repo paths matching ^server/test/[A-Za-z0-9_./-]+\.test\.ts$,
#                      without .. // /./) on its own (vitest run <file>; its result is that file's own entry in vitest's JSON
#                      report, since vitest's file filter is a substring match). A server file that does not load (it does not
#                      compile, or imports what the commit lacks) has a non-zero exit: it fails. A listed file missing from
#                      the tree, or a refused name, fails the step and is in missing/badNames (the Guard calls that an error,
#                      never a failing test). At least one file must be listed. Any other mode value: exit 2.
#                      I1 (S4-R33): the verdicts never come back through a file the code under test can write. Each file's
#                      exit is kept in this shell's variables; after each file (and before the summary) every other process
#                      of the container is killed (bash is PID 1: kill -KILL -1), then the file's vitest report is read at
#                      once, and it can only turn a pass into a fail (a report that says passed for a non-zero exit is an
#                      error: conflict). A file whose report has no passed test (all skipped or todo) fails. The summary is
#                      printed as the LAST line of stdout: `AXION-CHECKS-RESULT <json>` (the Guard reads only that line in
#                      scripts mode, and requires swept:true and an exit code that agrees with it).
#                      I2: every vitest run is `--config vitest.config.ts` and api-e2e.sh's vite `--config vite.config.ts`
#                      (the protected files): a sibling config (vitest.config.mts, vite.config.js) is never picked up.
#   AXION_E2E_LANES    fast deploy (2026-11-30), full mode only: how many browser scripts run at once (1..8; anything else,
#                      or an E2E_DATABASE_URL that does not end in /axion_e2e, or a candidate whose e2e-serve.ts or
#                      vite.config.ts is not lane-aware, means 1: one at a time, as before). Lane i has
#                      its own API/web ports (5192+2i/5193+2i), database (axion_e2e, then axion_e2e<i>: the Guard creates
#                      them; E2E_DATABASE_URL and DATABASE_URL both name it), upload dir (E2E_LANE=i, server/src/cli/e2e-serve.ts) and vite cache (lane i > 0:
#                      AXION_VITE_CACHE_DIR=/tmp/axion-checks/web-vite-<i>, web/vite.config.ts). They run in batches of that
#                      size: each exit is this shell's `wait` result (I1) and after each batch everything left running goes.
#                      Scripts mode stays one at a time (P1's per-file logs assume nothing else runs).
#   CHECKS_OUT (default /out), VITEST_MAX_WORKERS (default 8; the Guard sets it in full mode)
# Out: $CHECKS_OUT/vitest.json, $CHECKS_OUT/summary.json { mode, passed, failed, skipped, seconds, ok, steps, e2e }, where e2e is
#      { scripts: { <name>: { exit, seconds } }, missing: [...], badNames: [...] }; $CHECKS_OUT/e2e/<name>/{api,vite}.log.
#      Scripts mode adds tests: { <repo path>: { exit, seconds, reported? } } (reported:false: vitest's report has no entry
#      for the file) with missing/badNames for both kinds; passed/failed count files. $CHECKS_OUT/server-tests/<n>.json.
#      Scripts mode with AXION_CHECKS_TAILS=1 (step 5, P1; set only by `axion-guard test --tails`) also keeps each file's own
#      output: $CHECKS_OUT/e2e/<name>/run.log (the browser script's
#      stdout and stderr) and $CHECKS_OUT/server-logs/<repo path, every / as %>.log (vitest's output, then the failure text
#      of the file's own report entry). The Guard reads them only for `axion-guard test --tails` (untrusted text, never a
#      verdict).
# Exit 0 only if every step passed. Every step runs even after a failure, so one run reports everything.
set -uo pipefail
APP=/app
cd "$APP" || exit 2
OUT="${CHECKS_OUT:-/out}"
mkdir -p "$OUT/e2e" || exit 2
T0=$(date +%s)
# the link targets of the checks image (see above), and a home for npm, Playwright and Chromium: all in the tmpfs
TMPW=/tmp/axion-checks
mkdir -p "$TMPW"/{server-data,server-vite,server-vite-temp,server-vitest-cache,web-vite,web-vite-temp,home} || exit 2
export HOME="$TMPW/home" npm_config_cache="$TMPW/home/.npm" npm_config_update_notifier=false
# nothing from outside may preload code into the judge's node processes
unset NODE_OPTIONS NODE_PATH

# Docker sets no USER; the pg client falls back to it for a URL without a user (PGUSER wins when set)
export USER="${USER:-$(id -un 2>/dev/null || echo axion-checks)}"
: "${TEST_DATABASE_URL:?TEST_DATABASE_URL is required}"
: "${E2E_DATABASE_URL:?E2E_DATABASE_URL is required}"
for u in "$TEST_DATABASE_URL" "$E2E_DATABASE_URL"; do
  # written unquoted into .env below: refuse anything the .env parser could cut or reinterpret
  case "$u" in *[[:space:]\"\'\#\$\`\\]*) echo "run-checks: a database URL contains a character .env cannot carry unquoted" >&2; exit 2 ;; esac
done

# test-only env file in the tmpfs; server/.env in the checks image is a link to it (no .env is ever in an image): the e2e
# server reads it with `node --env-file=.env`, vitest.config.ts loads it. Nothing else goes in.
( umask 077; printf 'DATABASE_URL=%s\nE2E_DATABASE_URL=%s\nTEST_DATABASE_URL=%s\n' "$E2E_DATABASE_URL" "$E2E_DATABASE_URL" "$TEST_DATABASE_URL" > "$TMPW/test.env" ) || exit 2
[ "$(readlink "$APP/server/.env")" = "$TMPW/test.env" ] || { echo "run-checks: $APP/server/.env is not the link to $TMPW/test.env (not the Guard's checks image?)" >&2; exit 2; }

if [ -n "${GIT_DIR:-}" ]; then
  export GIT_WORK_TREE="${GIT_WORK_TREE:-$APP}"
  export GIT_INDEX_FILE; GIT_INDEX_FILE=$(mktemp /tmp/axion-git-index.XXXXXX) || exit 2
  rev="${AXION_COMMIT:-}"
  if [ -z "$rev" ] || ! git cat-file -e "$rev^{commit}" 2>/dev/null; then rev=HEAD; fi
  if git read-tree "$rev"; then git update-index -q --refresh >/dev/null 2>&1 || true; echo "run-checks: git index of $rev (private, $GIT_INDEX_FILE)"
  else echo "run-checks: git read-tree $rev failed; the contract test that needs git history will fail" >&2; fi
fi

# the e2e scripts default to a host-specific Chromium path; use the one Playwright installed in this image
if [ -z "${PW_CHROME:-}" ]; then
  PW_CHROME=$(cd "$APP/web" && node -e "process.stdout.write(require('playwright').chromium.executablePath())") || PW_CHROME=""
  export PW_CHROME
fi

# S4-RUN-BEGIN (from here to the end; test-run.test.ts runs it on its own against a fake /app with a fake node)
CHECKS_MODE="${AXION_CHECKS_MODE:-full}"
case "$CHECKS_MODE" in full|scripts) ;; *) echo "run-checks: AXION_CHECKS_MODE must be full or scripts, got '$CHECKS_MODE'" >&2; exit 2 ;; esac
declare -A RC SECS
ORDER=()
step() { # step <name> <dir> <command...>
  local name=$1 dir=$2; shift 2
  local t; t=$(date +%s)
  echo "== $name ($dir: $*)"
  (cd "$APP/$dir" && "$@"); local rc=$?
  RC[$name]=$rc; SECS[$name]=$(( $(date +%s) - t )); ORDER+=("$name")
  echo "== $name: exit $rc in ${SECS[$name]} s"
}
# like step, in this shell (no subshell), so the per-file exits the command sets stay in this shell's variables (I1)
step_here() { # step_here <name> <command...>
  local name=$1; shift
  local t; t=$(date +%s)
  echo "== $name (in this shell: $*)"
  "$@"; local rc=$?
  RC[$name]=$rc; SECS[$name]=$(( $(date +%s) - t )); ORDER+=("$name")
  echo "== $name: exit $rc in ${SECS[$name]} s"
}
# I1: only as the container's PID 1 (never on a host): every other process of the container goes (a process the code under
# test left behind, setsid or not, cannot write a report or stdout after this)
SWEPT=false
sweep() {
  [ "$$" = 1 ] || return 0
  kill -KILL -1 2>/dev/null; wait 2>/dev/null; SWEPT=true
}
declare -A E2E_RC E2E_SECS SRV_RC SRV_SECS SRV_VERDICT SRV_MSG
E2E_DONE=(); SRV_DONE=()

rm -f "$OUT/vitest.json"
# Every tool is started with `node <lockfile package's own entry>`, never through npm/npx: npm reads a project .npmrc
# (node-options=--require …, script-shell) from the candidate's tree, which would run candidate code inside the judge
# before the tests (found in the fix wave). The commands equal package.json's (protected) "typecheck" scripts.
if [ "$CHECKS_MODE" = full ]; then
  step server-typecheck server node node_modules/typescript/bin/tsc --noEmit -p .
  step server-tests server node node_modules/vitest/vitest.mjs run --config vitest.config.ts --reporter=json --outputFile="$OUT/vitest.json" --maxWorkers="${VITEST_MAX_WORKERS:-8}"
  step web-typecheck web node node_modules/typescript/bin/tsc --noEmit -p .
fi
# G1-SELECT-BEGIN (the selection; e2e-scripts.test.ts runs this block on its own)
# only plain script names that exist in the candidate reach api-e2e.sh (it runs an argument with a space as a command).
# Unset: the default. Set, it must name at least one script on one line (m1: a value of only spaces, or one with a newline,
# which `read` would cut at the first line, fails the step instead of silently running fewer scripts).
E2E_RUN=(); E2E_MISSING=(); E2E_BAD=(); E2E_ENV_ERR=""
# scripts mode (step 4): unset or empty means no browser script (the server test files may be all there is)
if [ -z "${AXION_E2E_SCRIPTS+set}" ]; then
  if [ "${CHECKS_MODE:-full}" = scripts ]; then E2E_SCRIPTS=(); else E2E_SCRIPTS=(api-auth-flow.mjs); fi
else
  case "$AXION_E2E_SCRIPTS" in *$'\n'*|*$'\r'*) E2E_ENV_ERR="contains a line break" ;; esac
  read -r -a E2E_SCRIPTS <<< "$AXION_E2E_SCRIPTS"
  [ -z "$E2E_ENV_ERR" ] && [ ${#E2E_SCRIPTS[@]} -eq 0 ] && [ "${CHECKS_MODE:-full}" != scripts ] && E2E_ENV_ERR="names no script"
fi
for s in "${E2E_SCRIPTS[@]}"; do
  if ! [[ "$s" =~ ^[A-Za-z0-9_-][A-Za-z0-9._-]*\.mjs$ ]]; then E2E_BAD+=("$s")
  elif [ ! -f "$APP/web/scripts/$s" ]; then E2E_MISSING+=("$s")
  elif [[ " ${E2E_RUN[*]} " != *" $s "* ]]; then E2E_RUN+=("$s"); fi
done
[ -n "$E2E_ENV_ERR" ] && E2E_BAD+=("(AXION_E2E_SCRIPTS $E2E_ENV_ERR)")
browser_scripts() { # the names in AXION_E2E_SCRIPTS that cannot run fail this step, with one clear line each
  local s
  [ -n "$E2E_ENV_ERR" ] && echo "run-checks: AXION_E2E_SCRIPTS is set but $E2E_ENV_ERR"
  for s in "${E2E_BAD[@]}"; do [[ "$s" == "(AXION_E2E_SCRIPTS "* ]] || echo "run-checks: browser script name refused: '$s' (must match ^[A-Za-z0-9_-][A-Za-z0-9._-]*\.mjs\$)"; done
  for s in "${E2E_MISSING[@]}"; do echo "run-checks: browser script web/scripts/$s is missing from the candidate; it is in the Guard's set (AXION_E2E_SCRIPTS), so deleting or renaming it fails the checks"; done
  [ ${#E2E_BAD[@]} -eq 0 ] && [ ${#E2E_MISSING[@]} -eq 0 ]
}
# G1-SELECT-END
# each script on a fresh stack of its own (api-e2e.sh), in api mode (DATA_MODE=api: _session.mjs signs in on the e2e server,
# as the scripts' own "Run:" lines do; api-auth-flow.mjs ignores it). I1: its exit is kept in E2E_RC (this shell), never
# in a file; everything it left running goes before the next one
# step 5 (S5-R8, P1): only in scripts mode with AXION_CHECKS_TAILS=1 (the Guard sets it only for `axion-guard test --tails`)
# each file's own output goes to its own log in $OUT (a plain file redirect, no pipe: a process left behind cannot hold the run
# open), which the Guard reads for a failing file's tail (untrusted text, never a verdict). The log starts fresh (nothing an
# earlier file planted there is reused); when it cannot be set up the file runs with its output on stdout, as without logs,
# so a log problem never decides a result. Without AXION_CHECKS_TAILS=1 nothing changes.
LOGS=false; [ "$CHECKS_MODE" = scripts ] && [ "${AXION_CHECKS_TAILS:-}" = 1 ] && LOGS=true
# file_log <path>: prints <path> when it is a fresh empty file now, else nothing (call only while nothing else runs: swept)
file_log() {
  [ "$LOGS" = true ] || return 0
  rm -f -- "$1" 2>/dev/null && : > "$1" 2>/dev/null && [ -f "$1" ] && [ ! -L "$1" ] && printf '%s' "$1"
  return 0
}
# to_log <log or empty> <command...>: the command with its stdout and stderr appended to the log, or as it is
to_log() {
  local lg=$1; shift
  # S5-R15: no size cap (ulimit -f would hit every child: Chromium, vite, the API, vitest); the checks timeout bounds the log
  if [ -n "$lg" ]; then "$@" >> "$lg" 2>&1; else "$@"; fi
}
# fast deploy: the lane count (see the header); 1 = the loop below, one script at a time
E2E_LANES=1
if [ "$CHECKS_MODE" = full ] && [[ "${AXION_E2E_LANES:-}" =~ ^[1-8]$ ]]; then
  case "${E2E_DATABASE_URL:-}" in */axion_e2e) E2E_LANES=$AXION_E2E_LANES ;; esac
  # the candidate's own tree must keep lanes apart (its upload dir and its vite cache); a tree without that runs one at a time
  if [ "$E2E_LANES" -gt 1 ] && ! { grep -qF 'e2eUploadName(process.env.E2E_LANE)' "$APP/server/src/cli/e2e-serve.ts" 2>/dev/null \
      && grep -qF 'process.env.AXION_VITE_CACHE_DIR' "$APP/web/vite.config.ts" 2>/dev/null; }; then
    echo "run-checks: the candidate's e2e-serve.ts or vite.config.ts is not lane-aware; browser scripts run one at a time"
    E2E_LANES=1
  fi
fi
# browser_checks_lanes <script...>: batches of E2E_LANES at once (lane j = the j-th of its batch). I1: each exit comes from
# `wait <its pid>` in this shell (never `wait -n`: without job control a command substitution can reap a finished job, and
# `wait -n` then never sees it; `wait <pid>` still finds its status), in list order; then the sweep. A script's seconds run
# until its status was collected (at most the slowest script of its batch)
browser_checks_lanes() {
  local i j s r t rc=0 vite db
  local -a all=("$@") batch pids
  echo "== browser-checks: $E2E_LANES lanes, ${#all[@]} scripts"
  for ((i = 0; i < ${#all[@]}; i += E2E_LANES)); do
    batch=("${all[@]:i:E2E_LANES}")
    pids=()
    t=$(date +%s)
    for j in "${!batch[@]}"; do
      s=${batch[$j]}
      vite=""; db="$E2E_DATABASE_URL"
      if [ "$j" -gt 0 ]; then vite="${TMPW:-/tmp/axion-checks}/web-vite-$j"; db="$E2E_DATABASE_URL$j"; fi
      # DATABASE_URL too: test.env names lane 0's database for both (the environment wins over --env-file)
      (cd "$APP/web" && exec env DATA_MODE=api OUT="$OUT/e2e/${s%.mjs}" E2E_LANE="$j" E2E_API_PORT=$((5192 + 2 * j)) E2E_WEB_PORT=$((5193 + 2 * j)) \
        E2E_DATABASE_URL="$db" DATABASE_URL="$db" ${vite:+AXION_VITE_CACHE_DIR="$vite"} bash scripts/api-e2e.sh "$s") &
      pids[$j]=$!
    done
    for j in "${!batch[@]}"; do
      s=${batch[$j]}
      wait "${pids[$j]}"; r=$?
      E2E_RC[$s]=$r; E2E_SECS[$s]=$(( $(date +%s) - t ))
    done
    sweep
    for s in "${batch[@]}"; do
      E2E_DONE+=("$s")
      echo "== browser script $s: exit ${E2E_RC[$s]}"
      [ "${E2E_RC[$s]}" -eq 0 ] || rc=1
    done
  done
  return $rc
}
browser_checks() {
  local s r t d lg rc=0
  if [ "$E2E_LANES" -gt 1 ]; then browser_checks_lanes "$@"; return; fi
  for s in "$@"; do
    t=$(date +%s)
    d="$OUT/e2e/${s%.mjs}"; lg=""
    if [ "$LOGS" = true ] && rm -rf -- "$d" 2>/dev/null && mkdir -p -- "$d" 2>/dev/null; then lg=$(file_log "$d/run.log"); fi
    (cd "$APP/web" && to_log "$lg" env DATA_MODE=api OUT="$d" bash scripts/api-e2e.sh "$s"); r=$?
    sweep
    E2E_RC[$s]=$r; E2E_SECS[$s]=$(( $(date +%s) - t )); E2E_DONE+=("$s")
    echo "== browser script $s: exit $r"
    [ "$r" -eq 0 ] || rc=1
  done
  return $rc
}
step browser-scripts web browser_scripts
if [ ${#E2E_RUN[@]} -gt 0 ]; then step_here browser-checks browser_checks "${E2E_RUN[@]}"; fi

# step 4, scripts mode: the listed server test files, each on its own vitest run (after the browser scripts, as in full mode)
SRV_RUN=(); SRV_MISSING=(); SRV_BAD=(); SRV_ENV_ERR=""
if [ "$CHECKS_MODE" = scripts ]; then
  case "${AXION_SERVER_TESTS:-}" in *$'\n'*|*$'\r'*) SRV_ENV_ERR="contains a line break" ;; esac
  read -r -a SRV_TESTS <<< "${AXION_SERVER_TESTS:-}"
  for f in "${SRV_TESTS[@]}"; do
    if ! [[ "$f" =~ ^server/test/[A-Za-z0-9_./-]+\.test\.ts$ ]] || [[ "$f" == *..* || "$f" == *//* || "$f" == */./* ]]; then SRV_BAD+=("$f")
    elif [ ! -f "$APP/$f" ]; then SRV_MISSING+=("$f")
    elif [[ " ${SRV_RUN[*]} " != *" $f "* ]]; then SRV_RUN+=("$f"); fi
  done
  [ -z "$SRV_ENV_ERR" ] && [ ${#E2E_SCRIPTS[@]} -eq 0 ] && [ ${#SRV_TESTS[@]} -eq 0 ] && SRV_ENV_ERR="names no file (AXION_E2E_SCRIPTS and AXION_SERVER_TESTS are both empty)"
  [ -n "$SRV_ENV_ERR" ] && SRV_BAD+=("(AXION_SERVER_TESTS $SRV_ENV_ERR)")
fi
server_test_names() { # like browser_scripts: every listed file that cannot run fails this step, with one line each
  local f
  [ -n "$SRV_ENV_ERR" ] && echo "run-checks: scripts mode: AXION_SERVER_TESTS $SRV_ENV_ERR"
  for f in "${SRV_BAD[@]}"; do [[ "$f" == "(AXION_SERVER_TESTS "* ]] || echo "run-checks: server test path refused: '$f' (must match ^server/test/[A-Za-z0-9_./-]+\.test\.ts\$, no .. // /./)"; done
  for f in "${SRV_MISSING[@]}"; do echo "run-checks: server test $f is missing from the tree"; done
  [ ${#SRV_BAD[@]} -eq 0 ] && [ ${#SRV_MISSING[@]} -eq 0 ]
}
# the verdict of one vitest JSON report for one file (its own entry, named <APP>/<file>), read right after the sweep: one
# line `<passed|failed|empty|none>\t<short reason>`. empty = its own entry passed but no test in it passed (all skipped/todo)
VERDICT_JS='
const fs = require("node:fs");
let rep = null;
try { rep = JSON.parse(fs.readFileSync(process.env.REP, "utf8")); } catch { /* no report */ }
const own = ((rep && rep.testResults) || []).find((f) => f && f.name === process.env.WANT);
const clean = (s) => String(s || "").replace(/[\t\r\n]+/g, " ").slice(0, 300);
let v = "none", why = "not in the vitest report";
if (own) {
  const a = Array.isArray(own.assertionResults) ? own.assertionResults : [];
  const failed = a.filter((x) => x && x.status === "failed");
  if (own.status !== "passed" || failed.length) { v = "failed"; why = clean(String(own.message || "").split("\n")[0] || failed.map((x) => x.fullName).join("; ")); }
  else if (!a.some((x) => x && x.status === "passed")) { v = "empty"; why = "no test passed (all skipped or todo)"; }
  else { v = "passed"; why = ""; }
}
process.stdout.write(v + "\t" + why);
'
# step 5 (S5-R8, P1): the failure text of one file's own report entry (its message, each failed test's name and failure
# messages), for its log only: never read for a verdict, run after the verdict was read, its exit ignored. A report that is
# no regular file or is over 16 MB gives nothing
FAILTEXT_JS='
const fs = require("node:fs");
try {
  const st = fs.lstatSync(process.env.REP);
  if (!st.isFile() || st.size > 16 * 1024 * 1024) process.exit(0);
  const rep = JSON.parse(fs.readFileSync(process.env.REP, "utf8"));
  const own = ((rep && rep.testResults) || []).find((f) => f && f.name === process.env.WANT);
  if (!own) process.exit(0);
  const parts = ["== the report of " + process.env.WANT + ": " + String(own.status)];
  if (own.message) parts.push(String(own.message));
  for (const a of Array.isArray(own.assertionResults) ? own.assertionResults : []) {
    if (!a || a.status !== "failed") continue;
    parts.push("FAILED " + String(a.fullName || a.title || ""));
    for (const m of Array.isArray(a.failureMessages) ? a.failureMessages : []) parts.push(String(m));
  }
  process.stdout.write(parts.join("\n").slice(-65536) + "\n");
} catch { /* nothing for the log */ }
'
# each file on its own vitest run, with the protected config (I2). I1: its exit and its report's verdict are kept in this
# shell (SRV_RC, SRV_VERDICT), the report read only after everything the run left behind is gone. With AXION_CHECKS_TAILS=1
# (P1): its vitest output goes to $OUT/server-logs/<repo path, every / as %>.log
server_test_files() {
  local f r t v lg i=0 rc=0
  mkdir -p "$OUT/server-tests" || return 2
  for f in "$@"; do
    i=$((i + 1)); t=$(date +%s)
    rm -f "$OUT/server-tests/$i.json"
    lg=""; if [ "$LOGS" = true ] && mkdir -p -- "$OUT/server-logs" 2>/dev/null; then lg=$(file_log "$OUT/server-logs/${f//\//%}.log"); fi
    (cd "$APP/server" && to_log "$lg" node node_modules/vitest/vitest.mjs run --config vitest.config.ts --reporter=json --outputFile="$OUT/server-tests/$i.json" --maxWorkers="${VITEST_MAX_WORKERS:-8}" "${f#server/}"); r=$?
    sweep
    v=$(REP="$OUT/server-tests/$i.json" WANT="$APP/$f" node -e "$VERDICT_JS") || v=$'none\tthe report could not be read'
    SRV_RC[$f]=$r; SRV_SECS[$f]=$(( $(date +%s) - t )); SRV_VERDICT[$f]=${v%%$'\t'*}; SRV_MSG[$f]=${v#*$'\t'}; SRV_DONE+=("$f")
    # nothing runs now (swept): the log is still the regular file file_log made, so the append cannot block on a FIFO
    if [ -n "$lg" ] && [ -f "$lg" ] && [ ! -L "$lg" ]; then REP="$OUT/server-tests/$i.json" WANT="$APP/$f" node -e "$FAILTEXT_JS" >> "$lg" 2>/dev/null || true; fi
    echo "== server test $f: vitest exit $r, report ${SRV_VERDICT[$f]}"
    [ "$r" -eq 0 ] && [ "${SRV_VERDICT[$f]}" = passed ] || rc=1
  done
  return $rc
}
if [ "$CHECKS_MODE" = scripts ]; then
  step server-test-names server server_test_names
  if [ ${#SRV_RUN[@]} -gt 0 ]; then step_here server-test-files server_test_files "${SRV_RUN[@]}"; fi
fi
# I1: nothing the code under test started survives into the summary
sweep

SECONDS_TOTAL=$(( $(date +%s) - T0 ))
E2E_MISSING_LIST=$(printf '%s\n' "${E2E_MISSING[@]}"); E2E_BAD_LIST=$(printf '%s\n' "${E2E_BAD[@]}")
SRV_MISSING_LIST=$(printf '%s\n' "${SRV_MISSING[@]}"); SRV_BAD_LIST=$(printf '%s\n' "${SRV_BAD[@]}")
# I1: the per-file results, from this shell's variables only (never from a file in $OUT)
E2E_RES=""; for s in "${E2E_DONE[@]}"; do E2E_RES+="$s"$'\t'"${E2E_RC[$s]}"$'\t'"${E2E_SECS[$s]}"$'\n'; done
SRV_RES=""; for f in "${SRV_DONE[@]}"; do SRV_RES+="$f"$'\t'"${SRV_RC[$f]}"$'\t'"${SRV_SECS[$f]}"$'\t'"${SRV_VERDICT[$f]}"$'\t'"${SRV_MSG[$f]}"$'\n'; done
STEPS_JSON="{"; ok=true
for n in "${ORDER[@]}"; do
  STEPS_JSON+="\"$n\":{\"exit\":${RC[$n]},\"seconds\":${SECS[$n]}},"
  [ "${RC[$n]}" -eq 0 ] || ok=false
done
STEPS_JSON="${STEPS_JSON%,}}"

# counts are the server tests' (vitest.json); a missing or unreadable file counts as one failure. Scripts mode: no full
# suite ran, so the counts are the listed files' (see the header)
OUT="$OUT" APP="$APP" MODE="$CHECKS_MODE" STEPS_JSON="$STEPS_JSON" OK="$ok" SECS_TOTAL="$SECONDS_TOTAL" E2E_MISSING_LIST="$E2E_MISSING_LIST" E2E_BAD_LIST="$E2E_BAD_LIST" \
  SRV_MISSING_LIST="$SRV_MISSING_LIST" SRV_BAD_LIST="$SRV_BAD_LIST" E2E_RES="$E2E_RES" SRV_RES="$SRV_RES" SWEPT="$SWEPT" node -e '
const fs = require("node:fs");
const out = process.env.OUT;
const scriptsMode = process.env.MODE === "scripts";
let passed = 0, failed = 1, skipped = 0, failures = [];
if (!scriptsMode) try {
  const v = JSON.parse(fs.readFileSync(out + "/vitest.json", "utf8"));
  passed = v.numPassedTests; failed = v.numFailedTests; skipped = (v.numPendingTests || 0) + (v.numTodoTests || 0);
  for (const f of v.testResults || []) {
    // a file that failed without a failed test (it did not load, or a hook threw) counts as one failure
    if (f.status === "failed" && !(f.assertionResults || []).some((a) => a.status === "failed")) { failed++; failures.push(f.name + ": " + String(f.message || "").split("\n")[0]); }
    for (const a of f.assertionResults || []) if (a.status === "failed") failures.push(f.name + " > " + a.fullName);
  }
} catch (e) { failures.push("vitest.json: " + e.message); }
// G1: one line per browser script, from the shell variables of browser_checks (I1: never from a file)
const lines = (v) => String(v || "").split("\n").filter(Boolean);
const e2e = { scripts: {}, missing: lines(process.env.E2E_MISSING_LIST), badNames: lines(process.env.E2E_BAD_LIST) };
for (const l of lines(process.env.E2E_RES)) {
  const [name, exit, secs] = l.split("\t");
  e2e.scripts[name] = { exit: Number(exit), seconds: Number(secs) };
}
const summary = { mode: scriptsMode ? "scripts" : "full", passed, failed, skipped, seconds: Number(process.env.SECS_TOTAL), ok: process.env.OK === "true", steps: JSON.parse(process.env.STEPS_JSON), e2e };
if (scriptsMode) {
  // step 4: one entry per listed file that ran, keyed by repo path; a file that did not report has no entry
  const tests = {};
  for (const [name, r] of Object.entries(e2e.scripts)) tests["web/scripts/" + name] = r;
  // I1: the exit is the one vitest returned (a shell variable); the verdict of the report (read after the sweep) can only turn a pass
  // into a fail. A file that did not load (no compile) is status failed. none: vitest did not get as far as this file (a
  // crash, a config error, a deleted vitest.config.ts): not a result (the Guard calls it an error). passed with a non-zero
  // exit (an unhandled error, or the filter matched another failing file): conflict, an error, never a result
  for (const l of lines(process.env.SRV_RES)) {
    const [file, rc, secs, verdict, why] = l.split("\t");
    const r = { exit: Number(rc), seconds: Number(secs) };
    if (verdict === "none") { r.reported = false; failures.push(file + ": not in vitest report (vitest exit " + rc + ")"); }
    else if (verdict === "passed") { if (r.exit !== 0) { r.conflict = true; failures.push(file + ": its report says passed but vitest exited " + rc); } }
    else { if (r.exit === 0) r.exit = 1; failures.push(file + ": " + (why || verdict)); }
    tests[file] = r;
  }
  summary.tests = tests;
  summary.missing = [...e2e.missing.map((n) => "web/scripts/" + n), ...lines(process.env.SRV_MISSING_LIST)];
  summary.badNames = [...e2e.badNames, ...lines(process.env.SRV_BAD_LIST)];
  summary.passed = Object.values(tests).filter((r) => r.exit === 0 && r.reported !== false && !r.conflict).length;
  summary.failed = Object.values(tests).length - summary.passed;
  summary.swept = process.env.SWEPT === "true";
}
fs.writeFileSync(out + "/summary.json", JSON.stringify(summary, null, 2) + "\n");
console.log("== summary " + JSON.stringify({ ...summary, e2e: undefined }));
for (const f of failures.slice(0, 50)) console.log("   FAILED " + f);
// last, so they are in the tail the Guard keeps
for (const [n, r] of Object.entries(e2e.scripts)) if (r.exit !== 0) console.log("   FAILED browser script " + n + " (exit " + r.exit + ")");
for (const n of e2e.missing) console.log("   MISSING browser script web/scripts/" + n + " (in the Guard set, not in the candidate)");
for (const n of e2e.badNames) console.log("   REFUSED browser script name " + JSON.stringify(n));
if (scriptsMode) {
  for (const n of lines(process.env.SRV_MISSING_LIST)) console.log("   MISSING server test " + n);
  for (const n of lines(process.env.SRV_BAD_LIST)) console.log("   REFUSED server test path " + JSON.stringify(n));
  // I1: the result channel, the last line of stdout (nothing else runs any more: swept)
  console.log("AXION-CHECKS-RESULT " + JSON.stringify(summary));
}
'
[ "$ok" = true ] && exit 0 || exit 1
