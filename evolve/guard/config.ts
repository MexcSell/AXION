// Every host object the Guard names (directories, containers, networks, images, the OS user), in one place, so the
// controller can run a trial with another root and name prefix. Read from the environment once per CLI run:
//   AXION_GUARD_ROOT (/srv/axion-evolve)   AXION_GUARD_PREFIX (axion)          AXION_GUARD_USER (axion: slots run as its uid:gid)
//   AXION_GUARD_WORKER_USER (axion-ws: the checks container and the candidate's web build run as its uid:gid; a user name, or
//                            a numeric <uid>:<gid> for a trial; R31: never a uid that resolves to a login account)
//   AXION_GUARD_LIVE_NETWORK (axion-live)  AXION_GUARD_EDGE_NETWORK (axion-edge)  AXION_GUARD_FRONT_IMAGE (nginx:1.27-alpine)
//   AXION_GUARD_POSTGRES_IMAGE (postgres:16-alpine)  AXION_GUARD_EGRESS (http://axion-egress:3128)
//   AXION_GUARD_LIVE_ENV (<root>/secrets/live.env)  AXION_GUARD_BACKUP_SCRIPT (<root>/guard/evolve/backup.sh)
//   AXION_GUARD_FRONT_5XX_LIMIT (5: watch fails on more 5xx answers than this from the candidate, through the front)
//   AXION_GUARD_E2E_LANES (6, 1..8: browser scripts a deploy's checks run at once; 1 = one at a time)
//   AXION_GUARD_TEST_WORKERS (12, 1..32: vitest workers of a deploy's full server suite; was run-checks.sh's 8)
// The trusted files (Dockerfiles, run-checks.sh, entry.mjs, protected.txt, baseline.json, e2e-scripts.txt) come from the
// evolve/ directory this file is installed in (R7/R11), never from a candidate; `.dockerignore` from the directory above it.

import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type GuardConfig = {
  root: string;
  prefix: string;
  liveNetwork: string;
  edgeNetwork: string;
  frontImage: string;
  postgresImage: string;
  /** OS user whose uid:gid the slots run as (looked up with `id` when first needed) */
  osUser: string;
  /** R31: the non-login user (or numeric uid:gid) the checks container and the candidate's web build run as */
  workerUser: string;
  egressUrl: string;
  /** step 6: the egress container's name, the host of egressUrl (an axion name: measure connects it to its own networks only) */
  egressName: string;
  liveEnvFile: string;
  backupScript: string;
  /** the Guard's installed evolve/ directory (trusted copy) */
  evolveDir: string;
  /** the Guard's installed .dockerignore (next to evolveDir) */
  dockerignore: string;
  /** G1: the browser-script regression list in the installed evolve/ (e2e-scripts.ts), never the candidate's copy */
  e2eScriptsFile: string;
  repo: string;
  stateDir: string;
  historyFile: string;
  lockFile: string;
  /** bind-mounted into the front at /etc/nginx/conf.d (a directory, so an atomic rename is visible inside) */
  frontDir: string;
  /** root-only scratch space for build contexts and checks output */
  workDir: string;
  dataDir: string;
  backupsDir: string;
  socketDir: string;
  defaultFrontPort: number;
  defaultDatabase: string;
  // timings (ms unless named otherwise)
  pollMs: number;
  leaderGraceMs: number;
  badPollLimit: number;
  errorLineLimit: number;
  /** watch: more 5xx answers than this from the candidate in the front's access log since the switch fail it */
  front5xxLimit: number;
  /** fast deploy: browser lanes of a deploy's checks (run-checks.sh AXION_E2E_LANES; one e2e database each) */
  e2eLanes: number;
  /** fast deploy: vitest --maxWorkers of a deploy's full server suite (run-checks.sh VITEST_MAX_WORKERS) */
  testWorkers: number;
  healthTimeoutMs: number;
  healthIntervalMs: number;
  frontTimeoutMs: number;
  stopTimeoutS: number;
  buildTimeoutMs: number;
  checksTimeoutMs: number;
  backupTimeoutMs: number;
  migrateTimeoutMs: number;
  /** step 6 (`axion-guard measure`): the whole run, the journeys container, the personas container, one pg_restore */
  measureTimeoutMs: number;
  journeysTimeoutMs: number;
  personasTimeoutMs: number;
  restoreTimeoutMs: number;
};

const NAME_RE = /^[a-z_][a-z0-9_-]*$/;
/** the prefix and both networks: axion, axion-live, axion-trial-edge, … */
export const AXION_NAME_RE = /^axion(-[a-z0-9]+)*$/;
/** [registry[:port]/]name[:tag][@sha256:digest], lowercase name; never starts with `-` (it is a docker argument) */
const IMAGE_RE = /^([a-z0-9][a-z0-9.-]*(:\d{1,5})?\/)?[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(@sha256:[0-9a-f]{64})?$/;
const EGRESS_RE = /^http:\/\/[a-z0-9][a-z0-9.-]*:\d{1,5}$/;
const INSTALLED_EVOLVE = join(dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig(env: Record<string, string | undefined> = process.env, evolveDir = INSTALLED_EVOLVE): GuardConfig {
  const get = (k: string, d: string) => {
    const v = env[k];
    return v === undefined || v.trim() === '' ? d : v.trim();
  };
  const root = get('AXION_GUARD_ROOT', '/srv/axion-evolve');
  if (!isAbsolute(root)) throw new Error(`AXION_GUARD_ROOT must be an absolute path, got ${root}`);
  // every Docker object the Guard creates or removes is named axion or axion-… (R14): a misconfiguration can never make
  // it touch another application's containers, networks or volumes
  const axionName = (k: string, d: string) => {
    const v = get(k, d);
    if (!AXION_NAME_RE.test(v)) throw new Error(`${k} must match ${AXION_NAME_RE.source}, got ${JSON.stringify(v)}`);
    return v;
  };
  const prefix = axionName('AXION_GUARD_PREFIX', 'axion');
  const name = (k: string, d: string) => {
    const v = get(k, d);
    if (!NAME_RE.test(v)) throw new Error(`${k} must be a lowercase user name, got ${JSON.stringify(v)}`);
    return v;
  };
  const image = (k: string, d: string) => {
    const v = get(k, d);
    if (!IMAGE_RE.test(v)) throw new Error(`${k} must be an image reference (e.g. nginx:1.27-alpine), got ${JSON.stringify(v)}`);
    return v;
  };
  const egress = get('AXION_GUARD_EGRESS', 'http://axion-egress:3128');
  if (!EGRESS_RE.test(egress)) throw new Error(`AXION_GUARD_EGRESS must look like http://<host>:<port>, got ${JSON.stringify(egress)}`);
  // step 6: measure connects and disconnects this container by name (R14: only an axion name)
  const egressName = egress.slice('http://'.length, egress.lastIndexOf(':'));
  if (!AXION_NAME_RE.test(egressName)) throw new Error(`AXION_GUARD_EGRESS's host must match ${AXION_NAME_RE.source} (the egress container's name), got ${JSON.stringify(egressName)}`);
  const count = (k: string, d: number) => {
    const v = get(k, String(d));
    if (!/^\d{1,6}$/.test(v)) throw new Error(`${k} must be a whole number, got ${JSON.stringify(v)}`);
    return Number(v);
  };
  const within = (k: string, d: number, lo: number, hi: number) => {
    const v = count(k, d);
    if (v < lo || v > hi) throw new Error(`${k} must be ${lo}..${hi}, got ${v}`);
    return v;
  };
  const path = (k: string, d: string) => {
    const v = get(k, d);
    if (!isAbsolute(v)) throw new Error(`${k} must be an absolute path, got ${v}`);
    return v;
  };
  return {
    root,
    prefix,
    liveNetwork: axionName('AXION_GUARD_LIVE_NETWORK', 'axion-live'),
    edgeNetwork: axionName('AXION_GUARD_EDGE_NETWORK', 'axion-edge'),
    frontImage: image('AXION_GUARD_FRONT_IMAGE', 'nginx:1.27-alpine'),
    postgresImage: image('AXION_GUARD_POSTGRES_IMAGE', 'postgres:16-alpine'),
    osUser: name('AXION_GUARD_USER', 'axion'),
    workerUser: (() => {
      const v = get('AXION_GUARD_WORKER_USER', 'axion-ws');
      if (!NAME_RE.test(v) && !/^\d{1,10}:\d{1,10}$/.test(v)) throw new Error(`AXION_GUARD_WORKER_USER must be a user name or <uid>:<gid>, got ${JSON.stringify(v)}`);
      return v;
    })(),
    egressUrl: egress,
    egressName,
    liveEnvFile: path('AXION_GUARD_LIVE_ENV', join(root, 'secrets', 'live.env')),
    backupScript: path('AXION_GUARD_BACKUP_SCRIPT', join(root, 'guard', 'evolve', 'backup.sh')),
    evolveDir,
    dockerignore: join(evolveDir, '..', '.dockerignore'),
    e2eScriptsFile: join(evolveDir, 'e2e-scripts.txt'),
    repo: join(root, 'repo.git'),
    stateDir: root,
    historyFile: join(root, 'history.jsonl'),
    lockFile: join(root, 'guard.lock'),
    frontDir: join(root, 'front'),
    workDir: join(root, 'work'),
    dataDir: join(root, 'data'),
    backupsDir: join(root, 'backups'),
    socketDir: '/var/run/postgresql',
    defaultFrontPort: 5290,
    defaultDatabase: 'axion',
    pollMs: 10_000,
    leaderGraceMs: 30_000,
    badPollLimit: 3,
    errorLineLimit: 20,
    front5xxLimit: count('AXION_GUARD_FRONT_5XX_LIMIT', 5),
    e2eLanes: within('AXION_GUARD_E2E_LANES', 6, 1, 8),
    testWorkers: within('AXION_GUARD_TEST_WORKERS', 12, 1, 32),
    healthTimeoutMs: 180_000,
    healthIntervalMs: 2_000,
    frontTimeoutMs: 30_000,
    stopTimeoutS: 30,
    buildTimeoutMs: 45 * 60_000,
    checksTimeoutMs: 30 * 60_000,
    backupTimeoutMs: 30 * 60_000,
    migrateTimeoutMs: 15 * 60_000,
    measureTimeoutMs: 45 * 60_000,
    journeysTimeoutMs: 20 * 60_000,
    personasTimeoutMs: 30 * 60_000,
    restoreTimeoutMs: 15 * 60_000,
  };
}

/**
 * S11-R6: the time cap of one `axion-guard test` checks run: 10 minutes + 60 s per browser script + 120 s per server test file,
 * never under 30 minutes (the cap of every deploy's checks and of the short lists the proof check, the attack and the bench run)
 * and never over 120 minutes. A deploy's own checks keep cfg.checksTimeoutMs.
 */
export function testCapMs(scripts: number, serverTests: number): number {
  const ms = 10 * 60_000 + 60_000 * scripts + 120_000 * serverTests;
  return Math.min(120 * 60_000, Math.max(30 * 60_000, ms));
}

/** Container and image names derived from the prefix. */
export function names(cfg: GuardConfig) {
  const p = cfg.prefix;
  return {
    slot: (s: 'blue' | 'green') => `${p}-${s}`,
    front: `${p}-front`,
    appRepo: `${p}-app`,
    checksRepo: `${p}-checks`,
    buildRepo: `${p}-build`,
    app: (tag: string) => `${p}-app:${tag}`,
    checks: (tag: string) => `${p}-checks:${tag}`,
    /** the cached dependency and browser images (`deps-<key>`, `browsers-<key>`; fast deploy), and old per-build stage tags */
    build: (tag: string) => `${p}-build:${tag}`,
    /**
     * step 6: every Docker object of one `axion-guard measure` run, `<p>-measure-<8hex>` plus a suffix (sweepLeftovers knows
     * them): one network per copy (-nb base, -nc candidate), its postgres and app, the hash, journeys and personas containers
     */
    measure: (id: string) => {
      if (!/^[0-9a-f]{8}$/.test(id)) throw new Error(`not a measure run id: ${JSON.stringify(id)}`);
      const r = `${p}-measure-${id}`;
      return { id: r, nb: `${r}-nb`, nc: `${r}-nc`, pgb: `${r}-pgb`, pgc: `${r}-pgc`, appb: `${r}-appb`, appc: `${r}-appc`,
        hash: `${r}-hash`, jour: `${r}-jour`, pers: `${r}-pers` };
    },
  };
}
