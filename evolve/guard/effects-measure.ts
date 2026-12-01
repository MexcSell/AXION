// Step 6: the Docker side of `axion-guard measure` (the core and the run's order are in measure.ts). Every command is
// `docker <args…>` with an argument array; the exact command lines are pinned by effects-measure.test.ts.
//
// The Security invariants of the step 6 plan, as this file keeps them:
//   1. no host port, no host data: no -p, no host network, no --env-file; the only host mounts are the one dump file and the
//      installed evolve/outcomes, both :ro;
//   2. every DATABASE_URL names this run's own <p>-measure-<id>-pg[bc] (appEnv refuses anything else); live.env's values go
//      only into the redaction list and, for the token boot, into the docker CLI's environment;
//   3. the apps' env is appEnv's allow-list; the chat token exists only in the personas phase, as `-e NAME`;
//   4. the journeys run in the cached browsers image, the personas and the password hash in the cached deps image, never an
//      app image; those containers run --read-only --cap-drop ALL --security-opt no-new-privileges --user <worker>;
//   5. untrusted text is parsed strictly and redacted (measure.ts parsers; logs and reasons through `redact`);
//   7. SQL runs only as `docker exec <p>-measure-<id>-pg[bc] psql|pg_restore`; nothing here touches a slot, the front,
//      state.json or evolve/main;
//   8. the egress is connected to and disconnected from this run's two networks only;
//   9. every container (rm -f -v) and both networks go in `finally`.

import { constants } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { names } from './config.ts';
import type { GuardConfig } from './config.ts';
import type { Host, RunOpts, RunResult } from './host.ts';
import type { HistoryEntry } from './deploy.ts';
import { browsersCacheKeyOf, CACHE_TAG_RE, DEPS_INPUTS, depsCacheKeyOf, ISOLATED_NET, LOG_OPTS, waitHealthy, waitPg } from './effects-docker.ts';
import type { DockerRun } from './effects-docker.ts';
import { envSecretValues, errTail, resolveRunAs } from './effects-util.ts';
import { failureTail, redactUntrusted, TAIL_PREFIX, TAIL_READ_BYTES } from './test-run.ts';
import { parseContract, roundOrder } from './measure-types.ts';
import type { ChatSide, Facts, JourneyRun, Side } from './measure-types.ts';
import {
  ACCOUNTS, accountsSql, answersAskedSql, appEnv, answersCausedSql, ARGON2_RE, chatTokenFrom, countFrom, devCookie, factsFrom, FACTS_SQL, HASH_JS,
  journeysFromStdout, manifestCounts, MAX_MESSAGE_ID_SQL, MeasureError, personasFromStdout, restoreCountsSql, STAMP_SQL, TENANT,
} from './measure.ts';
import type { ChatToken, MeasureEffects, MeasureFailedStep, SandboxPlan, SandboxResult } from './measure.ts';

/** the server's default cloud model (server/src/cloud/claude-cli.ts) when live.env has no CLOUD_MODEL<n>: PERSONA_MODEL */
export const SERVER_DEFAULT_MODEL = 'claude-opus-5-5';
const APP_TAG_RE = /^[0-9a-f]{12}-\d{8}T\d{6}Z$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const DROP_SQL = 'drop schema if exists public cascade; create schema public;';
const DUMP_IN_PG = '/guard/backup.dump';
const MANIFEST_MAX = 1024 * 1024;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Copy = { side: Side; sha: string; image: string; migrate: boolean; net: string; pg: string; app: string; pw: string };

/**
 * S6-P13: `path` is a regular file and no component of it, from `/` down, is a symbolic link (the dump is mounted into a
 * container by path: a link would mount whatever it names). `what` and `step` name the error.
 */
async function noLinkFile(path: string, step: MeasureFailedStep, what: string): Promise<void> {
  if (!path.startsWith('/') || path.split('/').some((p, i) => i > 0 && (p === '' || p === '.' || p === '..'))) {
    throw new MeasureError(step, `${what} ${JSON.stringify(path)} is not a plain absolute path`);
  }
  const parts = path.split('/').slice(1);
  let cur = '';
  for (let i = 0; i < parts.length; i++) {
    cur += `/${parts[i]}`;
    let st;
    try { st = await lstat(cur); } catch (e) { throw new MeasureError(step, `${what} ${path}: ${cur} cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`); }
    if (st.isSymbolicLink()) throw new MeasureError(step, `${what} ${path}: ${cur} is a symbolic link`);
    if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) throw new MeasureError(step, `${what} ${path}: ${cur} is not a ${i < parts.length - 1 ? 'directory' : 'regular file'}`);
  }
}

/** a small regular file read without following a link (O_NOFOLLOW, O_NONBLOCK); null when it does not exist */
async function smallFile(path: string, max: number): Promise<string | null> {
  let fh;
  try {
    fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`${path} cannot be opened (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > max) throw new Error(`${path} is not a regular file of at most ${max} bytes`);
    return await fh.readFile('utf8');
  } finally {
    await fh.close();
  }
}

/**
 * The real MeasureEffects. `record` appends to the Guard's history (effects.ts). One instance per run: it collects the run's
 * secrets (live.env's values, its postgres and sandbox passwords, the device cookies) for `redact`.
 */
export function measureOps(cfg: GuardConfig, host: Host, record: (e: HistoryEntry) => Promise<void>): MeasureEffects {
  const n = names(cfg);
  /**
   * the run's deadline (measureTimeoutMs after its start; set by imageKept and sandbox). Every docker call of the run gets
   * min(its own limit, the time left) and none starts after it: the step running then fails with that step's failedStep.
   * Only the cleanup (`raw`) runs past it.
   */
  let deadline = Number.POSITIVE_INFINITY;
  const budget = (ms: number) => {
    const left = deadline - host.now();
    if (left <= 0) throw new Error('the measure ran out of time (measureTimeoutMs)');
    return Math.max(1, Math.min(ms, left));
  };
  const raw: DockerRun = (args: string[], opts?: RunOpts) => host.run('docker', args, { timeoutMs: 120_000, ...opts });
  const docker: DockerRun = (args: string[], opts?: RunOpts) => host.run('docker', args, { ...opts, timeoutMs: budget(opts?.timeoutMs ?? 120_000) });
  const must = async (args: string[], opts?: RunOpts): Promise<RunResult> => {
    const r = await docker(args, opts);
    if (r.code !== 0) throw new Error(`docker ${args[0]}${args[0] === 'exec' || args[0] === 'network' ? ` ${args[1]}` : ''}: ${errTail(r)}`);
    return r;
  };
  const secrets: string[] = [];
  const redact = (text: string, max: number) => redactUntrusted(text, secrets, max);
  /**
   * invariant 5: the END of a container's output, redacted BEFORE it is cut (failureTail: the last TAIL_READ_BYTES, a secret the
   * window cut in two dropped with the window's start), then at most `max` characters of that redacted text
   */
  const outputTail = (text: string, max: number) => {
    const t = failureTail(text.slice(-TAIL_READ_BYTES), text.length > TAIL_READ_BYTES, secrets);
    return t === undefined ? '(no output)' : t.slice(TAIL_PREFIX.length).slice(-max);
  };
  const cleanup = async (args: string[][]) => {
    for (const a of args) {
      try { await raw(a); } catch (e) { host.log(`measure cleanup docker ${a.join(' ')} failed: ${redact(msg(e), 300)}`); }
    }
  };

  /** S6-P12: the cached image of `kind` for the candidate's key, else the newest cached one of that kind (never a build) */
  async function cachedImage(kind: 'deps' | 'browsers', key: string): Promise<string> {
    const exact = n.build(`${kind}-${key}`);
    if ((await docker(['image', 'inspect', '--format', '{{.Id}}', exact])).code === 0) return exact;
    const r = await docker(['image', 'ls', '--format', '{{.Tag}}', n.buildRepo]);
    if (r.code !== 0) throw new MeasureError('image', `docker image ls: ${errTail(r)}`);
    const tag = r.stdout.split('\n').map((t) => t.trim()).find((t) => CACHE_TAG_RE.test(t) && t.startsWith(`${kind}-`));
    if (!tag) throw new MeasureError('image', `no cached ${kind === 'browsers' ? 'browser' : 'deps'} image`);
    return n.build(tag);
  }

  /** the deps/browsers keys from `git show <cand>:<package files>` and the installed Dockerfiles at `now` (depsCacheKeyOf) */
  async function cacheKeys(cand: string, now: number): Promise<{ deps: string; browsers: string }> {
    const files: Record<string, string | Buffer | undefined> = {};
    for (const p of DEPS_INPUTS) {
      const r = await host.run('git', ['--git-dir', cfg.repo, 'show', `${cand}:${p}`], { timeoutMs: budget(60_000) });
      files[p] = r.code === 0 && !r.stdout.startsWith('[…output truncated…]') ? r.stdout : undefined;
    }
    const installed = (f: string) => readFile(join(cfg.evolveDir, 'docker', f)).catch(() => undefined);
    files['evolve/docker/deps.Dockerfile'] = await installed('deps.Dockerfile');
    const deps = depsCacheKeyOf(files, now);
    return { deps, browsers: browsersCacheKeyOf(deps, await installed('browsers.Dockerfile')) };
  }

  /** the installed scripts and data the judge containers mount: each a regular file (a missing one would become a root-owned directory under -v) */
  async function outcomeFiles(dir: string, files: string[]): Promise<void> {
    const d = await lstat(dir).catch(() => null);
    if (!d || d.isSymbolicLink() || !d.isDirectory()) throw new MeasureError('prepare', `the Guard's installed ${dir} is missing (install the step 6 Guard)`);
    for (const f of files) {
      const st = await lstat(join(dir, f)).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isFile()) throw new MeasureError('prepare', `the Guard's installed ${join(dir, f)} is missing or not a regular file`);
    }
  }

  async function sandbox(plan: SandboxPlan): Promise<SandboxResult> {
    deadline = plan.deadline;
    // ---- 1. everything that needs no Docker object, before the first one exists ----
    let liveEnv: string;
    try {
      liveEnv = await readFile(cfg.liveEnvFile, 'utf8');
    } catch (e) {
      throw new MeasureError('prepare', `the live env file cannot be read for redaction (${(e as NodeJS.ErrnoException).code ?? 'error'}): refusing to measure (fail closed)`);
    }
    secrets.push(...envSecretValues(liveEnv));
    const token: ChatToken | null = plan.personas ? chatTokenFrom(liveEnv) : null;
    if (plan.journeys && !plan.base) throw new MeasureError('prepare', 'the journeys need a base copy');
    const outcomes = join(cfg.evolveDir, 'outcomes');
    await outcomeFiles(outcomes, [...(plan.journeys ? ['journeys.mjs', 'journey-contract.json'] : []), ...(plan.personas ? ['personas.mjs', 'personas.json', 'judge.md'] : [])]);
    let journeyNames: string[] = [];
    if (plan.journeys) {
      try {
        journeyNames = parseContract(await readFile(join(outcomes, 'journey-contract.json'), 'utf8')).journeys.map((j) => j.name);
      } catch (e) { throw new MeasureError('prepare', `the installed journey contract: ${msg(e)}`); }
    }
    let depsImage: string;
    let browsersImage: string | null;
    try {
      const keys = await cacheKeys(plan.cand.sha, plan.now);
      depsImage = await cachedImage('deps', keys.deps);
      browsersImage = plan.journeys ? await cachedImage('browsers', keys.browsers) : null;
    } catch (e) { throw e instanceof MeasureError ? e : new MeasureError('image', msg(e)); }
    let worker: string;
    let appUser: string;
    try {
      // R31: the judge containers run as the worker user (axion-ws); the apps as the slots' user, as bootOffline does
      worker = await resolveRunAs((c, a) => host.run(c, a), cfg.workerUser);
      appUser = await resolveRunAs((c, a) => host.run(c, a), cfg.osUser);
    } catch (e) { throw new MeasureError('prepare', msg(e)); }
    let manifest: Record<string, number> | null;
    try {
      const text = await smallFile(plan.dump.replace(/\.dump$/, '.json'), MANIFEST_MAX);
      manifest = text === null ? null : manifestCounts(text);
    } catch (e) { throw new MeasureError('restore', `the dump's manifest: ${msg(e)}`); }

    // ---- this run's names and secrets ----
    const m = n.measure(host.randomHex(4));
    const copy = (side: Side, c: { sha: string; image: string; migrate: boolean }): Copy => {
      if (!APP_TAG_RE.test(c.image)) throw new MeasureError('image', `not an app image tag: ${JSON.stringify(c.image)}`);
      const pw = host.randomHex(24);
      secrets.push(pw);
      return side === 'base' ? { side, ...c, net: m.nb, pg: m.pgb, app: m.appb, pw } : { side, ...c, net: m.nc, pg: m.pgc, app: m.appc, pw };
    };
    const copies: Copy[] = [...(plan.base ? [copy('base', plan.base)] : []), copy('cand', plan.cand)];
    const sandboxPw = host.randomHex(24);
    const devs = Object.fromEntries(ACCOUNTS.map((a) => [a.persona, devCookie(a.persona, host.randomHex(8))]));
    secrets.push(sandboxPw, ...Object.values(devs));
    const ctrs = [m.hash, ...(plan.journeys ? [m.jour] : []), ...(plan.personas ? [m.pers] : []), ...copies.map((c) => c.app), ...copies.map((c) => c.pg)];
    const ownNet = (net: string) => {
      if (!copies.some((c) => c.net === net) || !net.startsWith(`${m.id}-n`)) throw new Error(`refusing to touch ${net}: not a network of this measure run`);
      return net;
    };
    /** invariant 7: SQL only inside this run's own postgres containers */
    const psql = async (pg: string, sql: string): Promise<string> => {
      if (!copies.some((c) => c.pg === pg)) throw new Error(`refusing SQL outside this run's postgres: ${pg}`);
      const r = await docker(['exec', pg, 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'axion', '-c', sql]);
      if (r.code !== 0) throw new Error(`psql in ${pg}: ${errTail(r)}`);
      return r.stdout;
    };
    const dbUrl = (c: Copy) => `postgresql://postgres:${c.pw}@${c.pg}:5432/axion`;
    const boot = async (c: Copy, tok: ChatToken | null) => {
      const e = appEnvFor(c, tok);
      await must(['run', '-d', '--init', '--name', c.app, '--network', c.net, ...LOG_OPTS, '--user', appUser, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        ...e.args, n.app(c.image), 'node', 'evolve/slot/entry.mjs'], { env: e.env });
    };
    const appEnvFor = (c: Copy, tok: ChatToken | null) => appEnv({ side: c.side, dbUrl: dbUrl(c), migrate: c.migrate, ...(tok ? { token: tok, egressUrl: cfg.egressUrl } : {}) });
    /** health reporting exactly the copy's commit; a failure logs the app's last lines, redacted */
    const healthy = async (c: Copy) => {
      const limit = budget(cfg.healthTimeoutMs);
      const h = await waitHealthy(docker, host, cfg, c.app, limit);
      if (!h.ok) {
        // invariant 5: waitHealthy's reason quotes a cut of the app's own health answer (candidate text): never stored or logged;
        // the reason says only what the Guard saw, the app's last log lines go to the log redacted whole
        const l = await docker(['logs', '--tail', '30', c.app]).catch(() => null);
        if (l) host.log(`measure: ${c.app} (${c.side}) did not boot:\n${redact(`${l.stdout}\n${l.stderr}`.trim(), 3000)}`);
        const why = (h.reason ?? '').endsWith(' is not running') ? 'the container stopped' : `no healthy answer within ${limit} ms`;
        throw new MeasureError('boot', `${c.app} (${c.side}, ${n.app(c.image)}) did not become healthy: ${why}`);
      }
      if (h.commit !== c.sha) {
        const got = h.commit === null ? 'none' : /^[0-9a-f]{40}$/.test(h.commit) ? h.commit : 'a value that is not a commit sha';
        throw new MeasureError('boot', `${c.app} reports commit ${got}, expected ${c.sha}`);
      }
    };
    /** S6-P1: the copy's address on its own network (vite preview refuses a container name as Host) */
    const ipOf = async (c: Copy) => {
      const r = await docker(['container', 'inspect', '--format', `{{(index .NetworkSettings.Networks "${c.net}").IPAddress}}`, c.app]);
      const ip = r.stdout.trim();
      if (r.code !== 0 || !IPV4_RE.test(ip)) throw new MeasureError('boot', `no IPv4 address of ${c.app} on ${c.net}: ${r.code !== 0 ? errTail(r) : JSON.stringify(ip.slice(0, 60))}`);
      return ip;
    };
    const bootAll = async (tok: ChatToken | null) => {
      for (const c of copies) await boot(c, tok);
      for (const c of copies) await healthy(c);
      const ips: string[] = [];
      for (const c of copies) ips.push(await ipOf(c));
      return { ips, targets: Object.fromEntries(copies.map((c, i) => [c.side, `http://${ips[i]}:4190`])) };
    };
    /** a judge container: created on the first copy's network, joined to the others, run attached; a non-zero exit is an error */
    const judge = async (name: string, create: string[], env: Record<string, string>, timeoutMs: number, step: MeasureFailedStep, what: string) => {
      await must(['create', '--name', name, '--network', copies[0].net, ...create], { env });
      for (const c of copies.slice(1)) await must(['network', 'connect', c.net, name]);
      const r = await docker(['start', '-a', name], { timeoutMs });
      if (r.code !== 0) throw new MeasureError(step, `the ${what} container exited ${r.code} (an infrastructure error, never a result): ${outputTail(`${r.stderr}\n${r.stdout}`.trim(), 400)}`);
      return r.stdout;
    };
    const HARDENED = ['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user'];

    let phase: MeasureFailedStep = 'restore';
    let egressOn = false;
    try {
      // ---- 2. one isolated network per copy (S6-P9), its postgres, the restore and its check ----
      for (const c of copies) await must(['network', 'create', ...ISOLATED_NET, c.net]);
      for (const c of copies) {
        await must(['run', '-d', '--name', c.pg, '--network', c.net, ...LOG_OPTS, '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=axion',
          '-v', `${plan.dump}:${DUMP_IN_PG}:ro`, cfg.postgresImage], { env: { POSTGRES_PASSWORD: c.pw } });
      }
      for (const c of copies) {
        await waitPg(docker, host, cfg, c.pg, budget(90_000));
        await psql(c.pg, DROP_SQL);
        // the dump is mode 600, owned by axion: pg_restore reads it as root inside the container
        const r = await docker(['exec', '-u', 'root', c.pg, 'pg_restore', '--no-owner', '--no-acl', '-U', 'postgres', '-d', 'axion', DUMP_IN_PG],
          { timeoutMs: cfg.restoreTimeoutMs });
        if (r.code !== 0) throw new Error(`pg_restore into ${c.pg}: ${errTail(r)}`);
        if (manifest && Object.keys(manifest).length) {
          const tables = Object.keys(manifest);
          let got: unknown;
          try { got = JSON.parse((await psql(c.pg, restoreCountsSql(tables))).trim()); } catch (e) { throw new Error(`the restore check of ${c.pg}: ${msg(e)}`); }
          const diff = tables.filter((t) => (got as Record<string, unknown>)?.[t] !== manifest![t]);
          if (diff.length) {
            throw new Error(`the restore of ${c.pg} differs from the dump's manifest: ${diff.map((t) => `${t} ${String((got as Record<string, unknown>)?.[t])} (manifest ${manifest![t]})`).join(', ')}`);
          }
        }
      }
      // ---- 3. the facts sheet, once, from the base copy (or the only one), before any app boots (S6-P8) ----
      const facts: Facts = factsFrom(await psql(copies[0].pg, FACTS_SQL), secrets);

      // ---- 4. the password hash (deps image, no network), the accounts and the stamping in each copy ----
      phase = 'accounts';
      const h = await must(['run', '--rm', '--name', m.hash, '--network', 'none', ...LOG_OPTS, ...HARDENED, worker, '-e', 'AXION_MEASURE_PW', depsImage, 'node', '-e', HASH_JS],
        { env: { AXION_MEASURE_PW: sandboxPw } });
      const hash = h.stdout.trim();
      if (!ARGON2_RE.test(hash)) throw new Error('the hash container printed no argon2id hash');
      const devHashes = Object.fromEntries(Object.entries(devs).map(([p, v]) => [p, createHash('sha256').update(v).digest('hex')]));
      const accounts = accountsSql(TENANT, hash, devHashes);
      for (const c of copies) {
        await psql(c.pg, accounts);
        await psql(c.pg, STAMP_SQL);
      }

      // ---- 5. token-less apps and the journeys (S6-P5) ----
      let journeys: JourneyRun[] = [];
      if (plan.journeys) {
        phase = 'boot';
        const { targets } = await bootAll(null);
        phase = 'journeys';
        const owner = ACCOUNTS[0];
        const runPlan = roundOrder();
        const out = await judge(m.jour, ['--init', ...LOG_OPTS, '--shm-size=1g', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=1g', '--cap-drop', 'ALL',
          '--security-opt', 'no-new-privileges', '--user', worker, '-v', `${outcomes}:/guard:ro`,
          '-e', 'JOURNEY_TARGETS', '-e', 'JOURNEY_PLAN', '-e', 'JOURNEY_ACCOUNT', '-e', 'JOURNEY_CONTRACT=/guard/journey-contract.json',
          browsersImage!, 'node', '/guard/journeys.mjs'],
        {
          JOURNEY_TARGETS: JSON.stringify(targets), JOURNEY_PLAN: JSON.stringify(runPlan),
          JOURNEY_ACCOUNT: JSON.stringify({ name: owner.name, password: sandboxPw, dev: devs[owner.persona] }),
        }, cfg.journeysTimeoutMs, 'journeys', 'journeys');
        journeys = journeysFromStdout(out, { plan: runPlan, journeys: journeyNames, secrets });
      }

      // ---- 6. the personas: stamp again, the egress, the token boot (S6-P5, S6-P6, S6-R16) ----
      let chat: SandboxResult['chat'] = null;
      if (plan.personas && token) {
        if (plan.journeys) {
          phase = 'boot';
          await must(['rm', '-f', '-v', ...copies.map((c) => c.app)]);
          phase = 'accounts';
          for (const c of copies) await psql(c.pg, STAMP_SQL);
        }
        phase = 'count';
        const since: string[] = [];
        for (const c of copies) since.push(String(countFrom(await psql(c.pg, MAX_MESSAGE_ID_SQL), `max(messages.id) in ${c.pg}`)));
        phase = 'boot';
        egressOn = true;
        for (const c of copies) await must(['network', 'connect', ownNet(c.net), cfg.egressName]);
        const { ips, targets } = await bootAll(token);
        phase = 'personas';
        const out = await judge(m.pers, ['--init', ...LOG_OPTS, '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m', '--cap-drop', 'ALL',
          '--security-opt', 'no-new-privileges', '--user', worker, '-v', `${outcomes}:/guard:ro`,
          '-e', 'PERSONA_TARGETS', '-e', 'PERSONA_ACCOUNTS', '-e', 'PERSONA_FACTS', '-e', 'PERSONA_MODEL', '-e', 'CLAUDE_CODE_OAUTH_TOKEN',
          '-e', `HTTPS_PROXY=${cfg.egressUrl}`, '-e', `NO_PROXY=127.0.0.1,localhost,${ips.join(',')}`, '-e', 'HOME=/tmp/home',
          depsImage, 'node', '/guard/personas.mjs'], {
          PERSONA_TARGETS: JSON.stringify(targets),
          PERSONA_ACCOUNTS: JSON.stringify(ACCOUNTS.map((a) => ({ persona: a.persona, name: a.name, password: sandboxPw, dev: devs[a.persona] }))),
          PERSONA_FACTS: JSON.stringify(facts),
          PERSONA_MODEL: token.cloudModel ?? SERVER_DEFAULT_MODEL,
          CLAUDE_CODE_OAUTH_TOKEN: token.token,
        }, cfg.personasTimeoutMs, 'personas', 'personas');
        const parsed = personasFromStdout(out, { personas: ACCOUNTS.map((a) => a.persona), sides: copies.map((c) => c.side), secrets });
        phase = 'count';
        const sides: Partial<Record<Side, ChatSide>> = {};
        for (const [i, c] of copies.entries()) {
          const asked = countFrom(await psql(c.pg, answersAskedSql(since[i])), `the questions asked in ${c.pg}`);
          const caused = countFrom(await psql(c.pg, answersCausedSql(since[i])), `the answers in ${c.pg}`);
          if (caused > asked) throw new MeasureError('count', `the ${c.side} copy answered ${caused} messages, the run asked ${asked} (S6-R16: something else used the model)`);
          sides[c.side] = { personas: parsed.sides[c.side]!, answersAsked: asked, answersCaused: caused };
        }
        chat = { base: sides.base ?? null, cand: sides.cand! };
      }
      return { facts, journeys, chat };
    } catch (e) {
      throw e instanceof MeasureError ? e : new MeasureError(phase, msg(e));
    } finally {
      // ---- 7. invariant 9: every container and both networks, also on every error path; the egress leaves first (8) ----
      await cleanup([['rm', '-f', '-v', ...ctrs]]);
      if (egressOn) for (const c of copies) await cleanup([['network', 'disconnect', '-f', ownNet(c.net), cfg.egressName]]);
      await cleanup([['network', 'rm', ...copies.map((c) => c.net)]]);
    }
  }

  return {
    backupsDir: cfg.backupsDir,
    now: () => host.now(),
    record,
    async imageKept(tag: string, runDeadline: number) {
      deadline = runDeadline;
      if (!APP_TAG_RE.test(tag)) return false;
      try {
        return (await docker(['image', 'inspect', '--format', '{{.Id}}', n.app(tag)])).code === 0;
      } catch (e) { throw new MeasureError('image', msg(e)); }
    },
    async checkDump(path: string) {
      // S6-P13's name rule allows ':'; a ':' or ',' in a `-v` source would change the mount spec itself
      if (/[:,]/.test(path)) throw new MeasureError('backup', `the dump path ${JSON.stringify(path.slice(0, 200))} cannot be mounted (':' or ',' in it)`);
      await noLinkFile(path, 'backup', 'the dump');
    },
    sandbox,
    redact,
  };
}
