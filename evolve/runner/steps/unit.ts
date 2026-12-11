// Evolution step 16 (S16-R4): F2's build as its own transient system unit, and what the runner needs around it: start (one build unit on the host at a
// time), liveness (systemd's answer, and the heartbeat file the build writes every minute), stop, and the trial images and containers it may leave.
// The unit's argv is built from the step number, the attempt and the runner's own installed cli.ts only, never from a request string:
//   systemd-run --unit axion-step<n>-f2-<k> --collect --property=KillMode=mixed --property=TimeoutStopSec=300 --property=RuntimeMaxSec=86400 node <installed runner>/cli.ts step run F2 build --step <n> --attempt <k>
// KillMode=mixed: a stop sends SIGTERM to the build's main process only. Its handler sends SIGTERM to the child's whole process group (the child is
// started detached: build-tasks, the trial Guard CLI it starts and their docker clients), SIGKILL to the group after a grace, waits until the group is
// gone, then sweeps the trial prefix within a deadline (250 s from the stop) and writes the `end` event; whatever is still in the unit's cgroup after
// TimeoutStopSec gets SIGKILL from systemd. Every program runs through the injectable Proc (argument arrays, no shell). Fixed texts only.
// The docker core (list and sweep by a trial prefix) lives here; f2-build.ts uses it for its own cleanup.

import { statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Proc } from '../effects.ts';

/** the attempts a phase has (STEP_ATTEMPTS) and the step numbers (1 to 9999, as `step close --number`) */
const ATTEMPT_MAX = 3;
const STEP_MAX = 9999;
const isStep = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= STEP_MAX;
const isAttempt = (k: number): boolean => Number.isInteger(k) && k >= 1 && k <= ATTEMPT_MAX;
/** the build writes this file in its step directory every HEARTBEAT_MS; the runner reads its mtime */
export const HEARTBEAT_FILE = 'f2.heartbeat';
export const HEARTBEAT_MS = 60_000;
/** what systemctl and docker may take */
const SYSTEMCTL_MS = 30_000;
const STOP_MS = 330_000; // TimeoutStopSec=300 and a margin: `systemctl stop` waits for the build's cleanup
/**
 * final review M1: the build unit's wall-clock limit (systemd RuntimeMaxSec), in seconds. A hung child keeps the build's heartbeat fresh, so without a limit
 * the build phase could run for days. Sized from the earlier designs' build estimates (step 16's design gives no wall bound): step 12's design, 4 to 8 h
 * for about 90 candidates (at most about 5.3 min a candidate); step 15's, 3 to 4 h, and its build had 54 (at most about 4.4 min). Step 16's rules set
 * maxCandidates 200, so at most about 18 h, and 24 h leaves a margin (the contract allows 400: rules above about 270 need a larger limit). At the limit systemd stops the unit as `systemctl stop` does (SIGTERM, the build's cleanup and its end
 * event, which is not ok; SIGKILL after TimeoutStopSec): the phase then fails through the runner's usual ends (no pool, or no end and the unit gone).
 */
export const BUILD_RUNTIME_MAX_SEC = 86_400;
const DOCKER_MS = 120_000;

export const unitName = (n: number, attempt: number): string => `axion-step${n}-f2-${attempt}`;

/** the trial Guard's docker prefix: from the step number alone; throws on anything but 1..9999 */
export function trialPrefix(n: number): string {
  if (!isStep(n)) throw new Error('trialPrefix: not a step number');
  return `axion-t${n}t`;
}

/** the runner's own installed cli.ts (this file is <tree>/evolve/runner/steps/unit.ts): the only program a build unit runs */
export const installedCli = (): string => fileURLToPath(new URL('../cli.ts', import.meta.url));

/** systemctl's ACTIVE states that mean the unit is still there: a stop in progress (its cleanup) still counts */
const LIVE_STATES = ['active', 'activating', 'deactivating', 'reloading'];

/** whether any axion-step*-f2-* unit is active, activating or deactivating (one build on the host at a time); rejects when systemctl answers nothing */
export async function buildUnitBusy(p: Proc): Promise<boolean> {
  const busy = await p('systemctl', ['list-units', '--state=active,activating,deactivating', '--plain', '--no-legend', 'axion-step*-f2-*'], { timeoutMs: SYSTEMCTL_MS });
  if (busy.code !== 0 || busy.truncated) throw new Error('systemd cannot list the build units');
  return busy.stdout.trim() !== '';
}

/**
 * Starts the build unit of step `n`, attempt `attempt`. 'busy' when any axion-step*-f2-* unit is active, activating or deactivating (one build on the
 * host at a time); 'failed' when an input is out of range, `cli` is not an absolute …/evolve/runner/cli.ts, or systemctl or systemd-run fails.
 */
export async function startBuildUnit(p: Proc, o: { n: number; attempt: number; cli: string }): Promise<'started' | 'busy' | 'failed'> {
  if (!isStep(o.n) || !isAttempt(o.attempt)) return 'failed';
  if (!isAbsolute(o.cli) || !o.cli.endsWith('/evolve/runner/cli.ts') || /[\0\s]/.test(o.cli)) return 'failed';
  try {
    if (await buildUnitBusy(p)) return 'busy';
    const r = await p('systemd-run', ['--unit', unitName(o.n, o.attempt), '--collect', '--property=KillMode=mixed', '--property=TimeoutStopSec=300',
      `--property=RuntimeMaxSec=${BUILD_RUNTIME_MAX_SEC}`, 'node', o.cli, 'step', 'run', 'F2', 'build', '--step', String(o.n), '--attempt', String(o.attempt)], { timeoutMs: SYSTEMCTL_MS });
    return r.code === 0 ? 'started' : 'failed';
  } catch { return 'failed'; }
}

/**
 * whether the unit is still there (active, activating, deactivating or reloading); a gone unit answers `inactive` (or `failed`). Rejects (a fixed text)
 * when systemctl cannot run or answers nothing, and throws on an out-of-range step or attempt: neither is ever read as "gone" (that would end a healthy
 * build's phase and sweep its prefix)
 */
export async function unitActive(p: Proc, n: number, attempt: number): Promise<boolean> {
  if (!isStep(n) || !isAttempt(attempt)) throw new Error('unitActive: not a step number or an attempt'); // never read as "gone"
  let state = '';
  try { state = (await p('systemctl', ['is-active', unitName(n, attempt)], { timeoutMs: SYSTEMCTL_MS })).stdout.trim(); } catch { /* below */ }
  if (state === '') throw new Error('systemd cannot say whether the build unit is active');
  return LIVE_STATES.includes(state);
}

/** `systemctl stop <unit>`: SIGTERM to the build (KillMode=mixed); waits for its cleanup (up to TimeoutStopSec). Never throws. */
export async function stopBuildUnit(p: Proc, n: number, attempt: number): Promise<void> {
  if (!isStep(n) || !isAttempt(attempt)) return;
  try { await p('systemctl', ['stop', unitName(n, attempt)], { timeoutMs: STOP_MS }); } catch { /* the next tick asks again */ }
}

/** `docker <args>`: the exit code and stdout (stderr is dropped) */
export type Docker = (args: string[]) => Promise<{ code: number; stdout: string }>;

/**
 * `docker` bounded by `deadline()` (epoch ms, read at each call: a stop can move it): a call when the deadline has passed is not made, and a call still
 * running at the deadline answers 124 (it is left to its own timeout). An infinite deadline adds nothing. Answers code 124 and no stdout for both.
 */
export function withDeadline(docker: Docker, deadline: () => number, now: () => number = Date.now): Docker {
  return async (args) => {
    const left = deadline() - now();
    if (!Number.isFinite(left)) return docker(args);
    if (left <= 0) return { code: 124, stdout: '' };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<{ code: number; stdout: string }>((r) => { timer = setTimeout(() => r({ code: 124, stdout: '' }), left); });
    try { return await Promise.race([docker(args), late]); } finally { clearTimeout(timer); }
  };
}

/** docker through a Proc: a program that cannot run, times out or answers too much is a failure (code 127 or 1), never an empty list */
export function dockerOf(p: Proc): Docker {
  return async (args) => {
    try {
      const r = await p('docker', args, { timeoutMs: DOCKER_MS });
      return { code: r.truncated ? 1 : r.code, stdout: r.stdout };
    } catch { return { code: 127, stdout: '' }; }
  };
}

const assertPrefix = (prefix: string): void => { if (!/^axion-t\d{1,4}t$/.test(prefix)) throw new Error('cleanupTrial: not a trial prefix'); };

/** the containers or images whose names start with `prefix`: [name, ref to remove it by]; null when the list failed */
export async function listTrial(prefix: string, docker: Docker, kind: 'containers' | 'images'): Promise<[string, string][] | null> {
  assertPrefix(prefix);
  const r = await docker(kind === 'containers' ? ['ps', '-a', '--format', '{{.Names}}'] : ['images', '--format', '{{.Repository}}:{{.Tag}} {{.ID}}']);
  if (r.code !== 0) return null;
  const out = new Map<string, string>();
  for (const l of r.stdout.split('\n')) {
    const [name, id] = l.trim().split(/\s+/);
    if (!name?.startsWith(prefix)) continue;
    out.set(name, kind === 'images' && name.endsWith(':<none>') && id ? id : name);
  }
  return [...out];
}

/** what is left under the prefix after a removal; `ok` is false when a list failed (nothing is then known) or anything is left */
export type CleanupResult = { images: number; containers: number; imagesLeft: number; containersLeft: number; ok: boolean };

/**
 * Removes the docker containers and then the images whose names start with `prefix` (a trial prefix `axion-t<n>t`: any other prefix throws, so the
 * live Guard's `axion-…` names can never match). Containers `docker rm -f -v`, images `docker rmi -f` (an untagged image of the prefix by its id, without
 * -f); the counts are of the removals that succeeded. It then lists again: `containersLeft` and `imagesLeft` are what still carries the prefix, and a
 * failed list (before or after) makes `ok` false.
 */
export async function sweepTrial(prefix: string, docker: Docker): Promise<CleanupResult> {
  assertPrefix(prefix);
  const sweep = async (kind: 'containers' | 'images'): Promise<{ removed: number; ok: boolean }> => {
    const before = await listTrial(prefix, docker, kind);
    if (before === null) return { removed: 0, ok: false };
    let removed = 0;
    for (const [name, ref] of before) if ((await docker(kind === 'containers' ? ['rm', '-f', '-v', ref] : ['rmi', ...(ref === name ? ['-f'] : []), ref])).code === 0) removed++;
    const after = await listTrial(prefix, docker, kind);
    return { removed, ok: after !== null && after.length === 0 };
  };
  const after = async (kind: 'containers' | 'images'): Promise<number> => (await listTrial(prefix, docker, kind))?.length ?? 0;
  const c = await sweep('containers');
  const i = await sweep('images');
  return { containers: c.removed, images: i.removed, containersLeft: await after('containers'), imagesLeft: await after('images'), ok: c.ok && i.ok };
}

/** the images plus the containers of step `n`'s trial prefix; rejects (a fixed text) when docker cannot list them: a failed list is never "nothing left" */
export async function trialLeftovers(p: Proc, n: number): Promise<number> {
  const prefix = trialPrefix(n), docker = dockerOf(p);
  const c = await listTrial(prefix, docker, 'containers');
  const i = await listTrial(prefix, docker, 'images');
  if (c === null || i === null) throw new Error('the trial images and containers cannot be listed');
  return c.length + i.length;
}

/** removes step `n`'s trial containers and images, then answers what is still there (as trialLeftovers: rejects when docker cannot list) */
export async function removeTrialLeftovers(p: Proc, n: number): Promise<number> {
  await sweepTrial(trialPrefix(n), dockerOf(p));
  return trialLeftovers(p, n);
}

/** milliseconds since the build last wrote its heartbeat (`now` − the file's mtime); null when there is no heartbeat file */
export function heartbeatAgeMs(stepDir: string, now: number): number | null {
  try { return now - statSync(join(stepDir, HEARTBEAT_FILE)).mtimeMs; } catch { return null; }
}
