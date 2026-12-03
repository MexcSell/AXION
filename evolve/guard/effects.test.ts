// Adapter tests (R13): a fake command runner records every argv; the assertions pin the exact docker/git command lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync, symlinkSync, lstatSync, statSync, rmSync, linkSync, truncateSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, names, testCapMs } from './config.ts';
import type { GuardConfig } from './config.ts';
import { makeEffects, acquireLock, renderFrontConf } from './effects.ts';
import { browsersCacheKey, browsersCacheKeyOf, depsCacheKey, depsCacheKeyOf, DEPS_INPUTS, isoWeek } from './effects-docker.ts';
import { parseNameStatusZ } from './effects-git.ts';
import { Busy } from './deploy.ts';
import { fakeHost, DockerSim, health, T0 } from './testing.ts';
import type { Call } from './testing.ts';

const SHA = 'b'.repeat(40);
const BASE = 'a'.repeat(40);
const TAG = 'bbbbbbbbbbbb-20261126T120000Z';
const E2E = ['api-auth-flow.mjs', 'api-c05.mjs'];
const SOCKET_URL = 'postgresql:///axion?host=/var/run/postgresql&user=axion';
/** F3: every container the Guard starts has bounded logs */
const LOG = ['--log-opt', 'max-size=10m', '--log-opt', 'max-file=3'];
const LOGS = LOG.join(' ');
/** I3: networks holding candidate code: internal and no IPv4 on the host side */
const ISO = '--internal -o com.docker.network.bridge.inhibit_ipv4=true';

function rmSyncSafe(file: string) { try { rmSync(file); } catch { /* absent */ } }

function tmp(prefix = 'guard-fx-') { return mkdtempSync(join(tmpdir(), prefix)); }

/** a config rooted at the real default /srv/axion-evolve (argv assertions), with the live env file in a temp dir */
function srvCfg(extra: Record<string, string> = {}): GuardConfig {
  const d = tmp();
  writeFileSync(join(d, 'live.env'), `# live\nDATABASE_URL=${SOCKET_URL}\nAUDIT_ANCHOR_KEY=k\n`);
  return loadConfig({ AXION_GUARD_LIVE_ENV: join(d, 'live.env'), ...extra });
}

/** a config rooted in a temp dir (anything that writes files) */
function tmpCfg(extra: Record<string, string> = {}): GuardConfig {
  const root = tmp('guard-root-');
  mkdirSync(join(root, 'secrets'), { recursive: true });
  writeFileSync(join(root, 'secrets', 'live.env'), `DATABASE_URL=${SOCKET_URL}\n`);
  return loadConfig({ AXION_GUARD_ROOT: root, ...extra });
}

const idUser = (c: Call) => {
  if (c.cmd === 'id' && c.args[0] === '-u') return { stdout: '998\n' };
  if (c.cmd === 'id' && c.args[0] === '-g') return { stdout: '997\n' };
  return undefined;
};

/** the brief's fixed slot line plus --init; the env file is /srv/axion-evolve/secrets/live.env by default (config test), a temp file here */
const slotLine = (envFile: string) => [
  'run', '-d', '--init', '--name', 'axion-green', '--network', 'axion-live', ...LOG, '--user', '998:997', '--restart', 'unless-stopped',
  '--env-file', envFile,
  '-e', 'AXION_LEADER=lock', '-e', 'AXION_MIGRATE_ON_START=0', '-e', 'HTTPS_PROXY=http://axion-egress:3128', '-e', 'NO_PROXY=127.0.0.1,localhost',
  '-e', 'UPLOAD_DIR=/data/uploads', '-e', 'AUDIT_ANCHOR_FILE=/data/audit-anchors.jsonl', '-e', 'CLOUD_MODEL_HOME=/data/cloud-home', '-e', 'BACKUP_DIR=/backups',
  '-v', '/var/run/postgresql:/var/run/postgresql', '-v', '/srv/axion-evolve/data:/data', '-v', '/srv/axion-evolve/backups:/backups:ro',
  `axion-app:${TAG}`, 'node', 'evolve/slot/entry.mjs',
];

test('config defaults name the real host objects', () => {
  const c = loadConfig({});
  assert.equal(c.root, '/srv/axion-evolve');
  assert.equal(c.repo, '/srv/axion-evolve/repo.git');
  assert.equal(c.liveEnvFile, '/srv/axion-evolve/secrets/live.env');
  assert.equal(c.backupScript, '/srv/axion-evolve/guard/evolve/backup.sh');
  assert.equal(c.prefix, 'axion');
  assert.equal(c.liveNetwork, 'axion-live');
  assert.equal(c.edgeNetwork, 'axion-edge');
  assert.equal(c.frontImage, 'nginx:1.27-alpine');
  assert.equal(c.egressUrl, 'http://axion-egress:3128');
  assert.equal(c.osUser, 'axion');
  // fast deploy: browser lanes and server-test workers of a deploy's checks (full mode)
  assert.deepEqual([c.e2eLanes, c.testWorkers], [6, 12]);
  assert.deepEqual((({ e2eLanes, testWorkers }) => [e2eLanes, testWorkers])(loadConfig({ AXION_GUARD_E2E_LANES: '1', AXION_GUARD_TEST_WORKERS: '32' })), [1, 32]);
  for (const [k, v] of [['AXION_GUARD_E2E_LANES', '0'], ['AXION_GUARD_E2E_LANES', '9'], ['AXION_GUARD_E2E_LANES', 'x'], ['AXION_GUARD_TEST_WORKERS', '0'], ['AXION_GUARD_TEST_WORKERS', '33']]) {
    assert.throws(() => loadConfig({ [k]: v }), new RegExp(k), `${k}=${v}`);
  }
  const t = loadConfig({ AXION_GUARD_ROOT: '/srv/trial', AXION_GUARD_PREFIX: 'axion-trial', AXION_GUARD_LIVE_NETWORK: 'axion-trial-live' });
  assert.equal(t.repo, '/srv/trial/repo.git');
  assert.equal(t.lockFile, '/srv/trial/guard.lock');
  assert.equal(t.prefix, 'axion-trial');
  assert.equal(t.liveNetwork, 'axion-trial-live');
  assert.throws(() => loadConfig({ AXION_GUARD_ROOT: 'relative/dir' }), /absolute/);
  // R14: every Docker name the Guard touches is axion or axion-…
  for (const [k, v] of [['AXION_GUARD_PREFIX', 'trial'], ['AXION_GUARD_PREFIX', 'Bad Prefix'], ['AXION_GUARD_PREFIX', 'axion-'],
    ['AXION_GUARD_PREFIX', 'axionx'], ['AXION_GUARD_PREFIX', 'axion_x'], ['AXION_GUARD_PREFIX', '-axion'], ['AXION_GUARD_LIVE_NETWORK', 'bridge'],
    ['AXION_GUARD_EDGE_NETWORK', 'host'], ['AXION_GUARD_EDGE_NETWORK', 'axion--edge'], ['AXION_GUARD_FRONT_IMAGE', '--privileged'],
    ['AXION_GUARD_FRONT_IMAGE', 'nginx latest'], ['AXION_GUARD_POSTGRES_IMAGE', '-v/:/host'], ['AXION_GUARD_POSTGRES_IMAGE', 'Postgres:16'],
    ['AXION_GUARD_EGRESS', 'https://axion-egress:3128'], ['AXION_GUARD_EGRESS', '-e X=1'], ['AXION_GUARD_EGRESS', 'http://axion-egress']]) {
    assert.throws(() => loadConfig({ [k]: v }), new RegExp(k), `${k}=${v}`);
  }
  for (const img of ['nginx:1.27.5-alpine', 'registry.local:5000/lib/postgres:16-alpine', `nginx@sha256:${'a'.repeat(64)}`]) {
    assert.equal(loadConfig({ AXION_GUARD_FRONT_IMAGE: img }).frontImage, img);
  }
});

test('startSlot runs the fixed slot line (plus --init) as the axion user, after removing a stopped leftover', async () => {
  const f = fakeHost(idUser);
  f.sim.add('axion-green', { running: false, restart: 'no' });
  const cfg = srvCfg();
  const fx = makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' });
  await fx.startSlot('green', TAG);
  assert.deepEqual(f.lines().slice(0, 2), [
    'docker container inspect --format {{.State.Running}} axion-green',
    'docker rm axion-green',
  ]);
  const run = f.find('docker run');
  assert.equal(run.length, 1);
  assert.deepEqual(run[0].args, slotLine(cfg.liveEnvFile));
  assert.equal(run[0].env, undefined, 'no extra environment when the database is the live env file\'s');
});

test('startSlot stops a running leftover gracefully (restart no, stop -t 30) before replacing it', async () => {
  const f = fakeHost(idUser);
  f.sim.add('axion-green', { running: true });
  const cfg = srvCfg();
  const fx = makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' });
  await fx.startSlot('green', TAG);
  assert.deepEqual(f.lines().slice(0, 4), [
    'docker container inspect --format {{.State.Running}} axion-green',
    'docker update --restart no axion-green',
    'docker stop -t 30 axion-green',
    'docker rm axion-green',
  ]);
  assert.deepEqual(f.find('docker run')[0].args, slotLine(cfg.liveEnvFile));
});

test('--database: the slot gets a derived env file (600, only DATABASE_URL replaced), no -e DATABASE_URL; removed after docker run', async () => {
  const cfg = tmpCfg();
  writeFileSync(cfg.liveEnvFile, `# live\nAUDIT_ANCHOR_KEY=k\nDATABASE_URL=${SOCKET_URL}\n# DATABASE_URL=commented\nCLAUDE_CODE_OAUTH_TOKEN2=t=2\n`);
  let seen: { text: string; mode: number } | null = null;
  const f = fakeHost((c) => {
    if (c.cmd === 'docker' && c.args[0] === 'run') {
      const file = c.args[c.args.indexOf('--env-file') + 1];
      seen = { text: readFileSync(file, 'utf8'), mode: statSync(file).mode & 0o777 };
    }
    return idUser(c);
  });
  const fx = makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion_restore_check' });
  await fx.startSlot('green', TAG);
  const run = f.find('docker run')[0];
  const file = run.args[run.args.indexOf('--env-file') + 1];
  assert.match(file, new RegExp(`^${cfg.workDir}/env-[0-9a-f]{8}\\.env$`));
  const want = slotLine(file).map((a) => a.replace('/srv/axion-evolve/data', cfg.dataDir).replace('/srv/axion-evolve/backups', cfg.backupsDir));
  assert.deepEqual(run.args, want, 'the fixed line with only the env file swapped');
  assert.ok(!run.args.includes('DATABASE_URL'));
  assert.equal(run.env, undefined, 'no environment passed to the docker CLI');
  assert.deepEqual(seen, {
    mode: 0o600,
    text: '# live\nAUDIT_ANCHOR_KEY=k\nDATABASE_URL=postgresql:///axion_restore_check?host=/var/run/postgresql&user=axion\n'
      + '# DATABASE_URL=commented\nCLAUDE_CODE_OAUTH_TOKEN2=t=2\n',
  });
  assert.ok(!existsSync(file), 'derived env file removed right after docker run');
  // removed also when docker run fails
  const g = fakeHost((c) => (c.cmd === 'docker' && c.args[0] === 'run' ? { code: 125, stderr: 'boom' } : idUser(c)));
  await assert.rejects(makeEffects(cfg, g.host, { frontPort: 5290, database: 'axion_restore_check' }).startSlot('green', TAG), /boom/);
  assert.deepEqual(readdirSync(cfg.workDir), []);
});

test('migrate: --init, the derived env file with --database, and the named container removed afterwards (also on failure)', async () => {
  const cfg = tmpCfg();
  const f = fakeHost(idUser);
  await makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion_restore_check' }).migrate(TAG);
  const run = f.find('docker run')[0];
  const file = run.args[run.args.indexOf('--env-file') + 1];
  assert.match(file, new RegExp(`^${cfg.workDir}/env-00000002\\.env$`));
  assert.deepEqual(run.args, [
    'run', '--rm', '--init', '--name', 'axion-migrate-00000001', '--network', 'none', ...LOG, '--user', '998:997',
    '--env-file', file, '-e', 'AXION_MIGRATE_ON_START=0', '-e', 'CLOUD_MODEL_HOME=/tmp/cloud-home',
    '-v', '/var/run/postgresql:/var/run/postgresql', '-w', '/app/server', `axion-app:${TAG}`, 'node', '--import', 'tsx', 'src/migrate-cli.ts', 'up',
  ]);
  assert.equal(run.env, undefined);
  assert.equal(f.lines().at(-1), 'docker rm -f axion-migrate-00000001');
  assert.ok(!existsSync(file));
  // default database: the live env file itself
  const d = fakeHost(idUser);
  await makeEffects(cfg, d.host, { frontPort: 5290, database: 'axion' }).migrate(TAG);
  assert.equal(d.find('docker run')[0].args[14], cfg.liveEnvFile);
  // failure (or a timeout that kills the docker CLI): the container is still removed
  const f2 = fakeHost((c) => (c.cmd === 'docker' && c.args[0] === 'run' ? { code: 1, stderr: 'migration 0066 failed' } : idUser(c)));
  await assert.rejects(makeEffects(cfg, f2.host, { frontPort: 5290, database: 'axion' }).migrate(TAG), /0066/);
  assert.equal(f2.lines().at(-1), 'docker rm -f axion-migrate-00000001');
  const f3 = fakeHost(idUser);
  f3.host.run = (async (cmd: string, args: string[]) => {
    f3.calls.push({ cmd, args });
    if (cmd === 'id') return { code: 0, stdout: args[0] === '-u' ? '998\n' : '997\n', stderr: '' };
    if (args[0] === 'run') throw new Error('docker run timed out after 900000 ms');
    return { code: 0, stdout: '', stderr: '' };
  });
  await assert.rejects(makeEffects(cfg, f3.host, { frontPort: 5290, database: 'axion' }).migrate(TAG), /timed out/);
  assert.equal(f3.lines().at(-1), 'docker rm -f axion-migrate-00000001');
});

test('backup runs the installed backup script with the effective database and returns the path it prints last', async () => {
  const cfg = srvCfg();
  const f = fakeHost((c) => (c.cmd === cfg.backupScript ? { stdout: 'dumping…\n/srv/axion-evolve/backups/axion-20261126T120000Z.dump\n' } : undefined));
  const fx = makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion_restore_check' });
  assert.equal(await fx.backup(), '/srv/axion-evolve/backups/axion-20261126T120000Z.dump');
  assert.deepEqual(f.calls[0].args, []);
  // F2: one contract with evolve/backup.sh: the root and the database name (the script builds the socket URL itself)
  assert.deepEqual(f.calls[0].env, { EVOLVE_ROOT: '/srv/axion-evolve', AXION_GUARD_DATABASE: 'axion_restore_check' });
  const upper = fakeHost();
  await assert.rejects(makeEffects(cfg, upper.host, { frontPort: 5290, database: 'Axion' }).backup(), /database name/);
  assert.equal(upper.calls.length, 0);
  const bad = fakeHost((c) => (c.cmd === cfg.backupScript ? { stdout: 'no path here\n' } : undefined));
  await assert.rejects(makeEffects(cfg, bad.host, { frontPort: 5290, database: 'axion' }).backup(), /path/);
  const failed = fakeHost((c) => (c.cmd === cfg.backupScript ? { code: 2, stderr: 'pg_dump: error' } : undefined));
  await assert.rejects(makeEffects(cfg, failed.host, { frontPort: 5290, database: 'axion' }).backup(), /pg_dump/);
});

test('stopSlot: update --restart no then stop -t 30; a missing container is success; a daemon error is not', async () => {
  const f = fakeHost();
  f.sim.add('axion-blue', { running: true });
  const fx = makeEffects(srvCfg(), f.host, { frontPort: 5290, database: 'axion' });
  await fx.stopSlot('blue');
  assert.deepEqual(f.lines(), [
    'docker container inspect --format {{.State.Running}} axion-blue',
    'docker update --restart no axion-blue',
    'docker stop -t 30 axion-blue',
  ]);
  await fx.stopSlot('blue'); // stopped: same commands again, still fine
  assert.equal(f.sim.ctrs.get('axion-blue')?.running, false);
  assert.equal(f.sim.ctrs.get('axion-blue')?.restart, 'no');
  const g = fakeHost();
  await makeEffects(srvCfg(), g.host, { frontPort: 5290, database: 'axion' }).stopSlot('green');
  assert.deepEqual(g.lines(), ['docker container inspect --format {{.State.Running}} axion-green']);
  const down = fakeHost(() => ({ code: 1, stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock' }));
  await assert.rejects(makeEffects(srvCfg(), down.host, { frontPort: 5290, database: 'axion' }).stopSlot('green'), /Docker daemon/);
});

test('drain waits the grace period for a present slot and is a no-op for a missing one', async () => {
  const f = fakeHost();
  f.sim.add('axion-blue');
  const fx = makeEffects(srvCfg(), f.host, { frontPort: 5290, database: 'axion', drainMs: 7000 });
  await fx.drain('blue');
  assert.equal(f.host.now() - T0, 7000);
  await fx.drain('green');
  assert.equal(f.host.now() - T0, 7000);
  const d = fakeHost();
  d.sim.add('axion-blue');
  await makeEffects(srvCfg(), d.host, { frontPort: 5290, database: 'axion' }).drain('blue');
  assert.equal(d.host.now() - T0, 5000, 'default drain is 5 s');
});

test('front template: listen 8080, upstream to the slot, keepalive, SSE settings, Host passed through', () => {
  const tpl = readFileSync(new URL('../front/nginx.conf.tpl', import.meta.url), 'utf8');
  const conf = renderFrontConf(tpl, 'axion-green');
  assert.match(conf, /upstream axion_slot \{\s*zone axion_slot 64k;\s*server axion-green:4190 resolve;\s*keepalive 16;\s*\}/);
  for (const d of ['resolver 127.0.0.11 valid=10s ipv6=off;', 'listen 8080;', 'proxy_http_version 1.1;', 'proxy_set_header Connection "";', 'proxy_buffering off;',
    'proxy_read_timeout 1h;', 'proxy_set_header Host $http_host;', 'proxy_pass http://axion_slot;', 'client_max_body_size 30m;']) {
    assert.ok(conf.includes(d), `missing ${d}`);
  }
  assert.ok(!conf.includes('{{'), 'no placeholder left');
  assert.throws(() => renderFrontConf(tpl, 'axion-green; evil'), /container name/);
});

function switchSetup(over: { front?: 'missing' | 'running' | 'stopped'; port?: number; frontPort?: number } = {}) {
  const cfg = tmpCfg();
  const f = fakeHost();
  f.sim.add('axion-blue', { running: true });
  f.sim.add('axion-green', { running: true });
  f.sim.health.set('axion-green', health({ commit: SHA }));
  f.sim.health.set('axion-blue', health({ commit: BASE, leader: true }));
  if (over.front !== 'missing') {
    f.sim.add('axion-front', {
      running: over.front !== 'stopped', ports: `{"8080/tcp":[{"HostIp":"0.0.0.0","HostPort":"${over.port ?? 5290}"}]}`,
    });
  }
  const port = over.frontPort ?? 5290;
  f.fetchAnswers.set(`http://127.0.0.1:${port}/api/v1/health`, [health({ commit: SHA })]);
  const fx = makeEffects(cfg, f.host, { frontPort: port, database: 'axion' });
  return { cfg, f, fx };
}

test('switchTo: target kept restartable and healthy, conf written atomically, nginx -t + reload, health through the front, then the other slot retired', async () => {
  const { cfg, f, fx } = switchSetup();
  await fx.switchTo('green');
  assert.deepEqual(f.lines(), [
    'docker container inspect --format {{.State.Running}} axion-green',
    'docker update --restart unless-stopped axion-green',
    'docker exec axion-green curl -sf --max-time 5 http://127.0.0.1:4190/api/v1/health',
    'docker container inspect --format {{.State.Running}} axion-front',
    'docker container inspect --format {{json .HostConfig}} axion-front',
    'docker exec axion-front nginx -t',
    'docker exec axion-front nginx -s reload',
    'docker container inspect --format {{.State.Running}} axion-blue',
    'docker update --restart no axion-blue',
    'docker stop -t 30 axion-blue',
  ]);
  assert.deepEqual(f.fetches, ['http://127.0.0.1:5290/api/v1/health']);
  const conf = readFileSync(join(cfg.frontDir, 'default.conf'), 'utf8');
  assert.match(conf, /server axion-green:4190 resolve;/);
  assert.deepEqual(readdirSync(cfg.frontDir), ['default.conf'], 'no temp file left behind');
  assert.equal(f.sim.ctrs.get('axion-blue')?.running, false);
  assert.equal(f.sim.ctrs.get('axion-blue')?.restart, 'no');
});

test('switchTo a stopped previous slot starts it again (restart policy back to unless-stopped) and waits for health', async () => {
  const { f, fx } = switchSetup();
  f.sim.ctrs.get('axion-green')!.running = false;
  f.sim.ctrs.get('axion-green')!.restart = 'no';
  await fx.switchTo('green');
  assert.deepEqual(f.lines().slice(0, 4), [
    'docker container inspect --format {{.State.Running}} axion-green',
    'docker update --restart unless-stopped axion-green',
    'docker start axion-green',
    'docker exec axion-green curl -sf --max-time 5 http://127.0.0.1:4190/api/v1/health',
  ]);
  assert.equal(f.sim.ctrs.get('axion-green')?.restart, 'unless-stopped');
});

test('switchTo a missing slot fails before touching the front or the other slot', async () => {
  const { f, fx } = switchSetup();
  f.sim.ctrs.delete('axion-green');
  await assert.rejects(fx.switchTo('green'), /axion-green.*(missing|does not exist)/);
  assert.equal(f.find('docker exec axion-front').length, 0);
  assert.equal(f.find('docker stop').length, 0);
});

test('switchTo creates a missing front: create on the edge network, connect the live network, then start (upstream resolvable)', async () => {
  const { cfg, f, fx } = switchSetup({ front: 'missing' });
  await fx.switchTo('green');
  const l = f.lines();
  const i = l.indexOf('docker container inspect --format {{.State.Running}} axion-front');
  assert.deepEqual(l.slice(i, i + 4), [
    'docker container inspect --format {{.State.Running}} axion-front',
    `docker create --name axion-front --network axion-edge --restart unless-stopped ${LOGS} -p 0.0.0.0:5290:8080 -v ${cfg.frontDir}:/etc/nginx/conf.d:ro nginx:1.27-alpine`,
    'docker network connect axion-live axion-front',
    'docker start axion-front',
  ]);
  assert.ok(existsSync(join(cfg.frontDir, 'default.conf')));
});

test('switchTo recreates the front when its published port differs from the deploy\'s front port', async () => {
  const { cfg, f, fx } = switchSetup({ port: 5290, frontPort: 5291 });
  await fx.switchTo('green');
  const l = f.lines();
  const i = l.indexOf('docker container inspect --format {{json .HostConfig}} axion-front');
  assert.deepEqual(l.slice(i, i + 7), [
    'docker container inspect --format {{json .HostConfig}} axion-front',
    'docker rm -f axion-front-old',
    'docker rename axion-front axion-front-old',
    `docker create --name axion-front --network axion-edge --restart unless-stopped ${LOGS} -p 0.0.0.0:5291:8080 -v ${cfg.frontDir}:/etc/nginx/conf.d:ro nginx:1.27-alpine`,
    'docker network connect axion-live axion-front',
    'docker start axion-front',
    'docker rm -f axion-front-old',
  ]);
  assert.deepEqual(f.fetches, ['http://127.0.0.1:5291/api/v1/health']);
  assert.ok(!f.sim.ctrs.has('axion-front-old'));
});

test('switchTo to a new front port that cannot start keeps the old front serving on its old port', async () => {
  const cfg = tmpCfg();
  mkdirSync(cfg.frontDir, { recursive: true });
  writeFileSync(join(cfg.frontDir, 'default.conf'), 'OLD CONF\n');
  const sim = new DockerSim();
  const f = fakeHost((c) => (c.args.join(' ') === 'start axion-front' ? { code: 125, stderr: 'Bind for 0.0.0.0:5291 failed: port is already allocated' } : undefined), sim);
  sim.add('axion-blue'); sim.add('axion-green');
  sim.add('axion-front', { ports: '{"8080/tcp":[{"HostIp":"0.0.0.0","HostPort":"5290"}]}' });
  sim.health.set('axion-green', health({ commit: SHA }));
  await assert.rejects(makeEffects(cfg, f.host, { frontPort: 5291, database: 'axion' }).switchTo('green'), /port is already allocated/);
  const l = f.lines();
  assert.deepEqual(l.slice(l.indexOf('docker rename axion-front axion-front-old')), [
    'docker rename axion-front axion-front-old',
    `docker create --name axion-front --network axion-edge --restart unless-stopped ${LOGS} -p 0.0.0.0:5291:8080 -v ${cfg.frontDir}:/etc/nginx/conf.d:ro nginx:1.27-alpine`,
    'docker network connect axion-live axion-front',
    'docker start axion-front',
    'docker rm -f axion-front',
    'docker rename axion-front-old axion-front',
  ]);
  assert.match(sim.ctrs.get('axion-front')!.ports!, /"HostPort":"5290"/);
  assert.equal(sim.ctrs.get('axion-front')!.running, true);
  assert.ok(!sim.ctrs.has('axion-front-old'));
  assert.equal(readFileSync(join(cfg.frontDir, 'default.conf'), 'utf8'), 'OLD CONF\n', 'conf restored');
  assert.equal(sim.ctrs.get('axion-blue')!.running, true, 'nothing retired');
});

test('switchTo: a bad nginx config is restored and nothing is retired', async () => {
  const cfg = tmpCfg();
  mkdirSync(cfg.frontDir, { recursive: true });
  writeFileSync(join(cfg.frontDir, 'default.conf'), 'OLD CONF\n');
  const sim = new DockerSim();
  const f = fakeHost((c) => (c.args.join(' ') === 'exec axion-front nginx -t' ? { code: 1, stderr: 'nginx: [emerg] host not found in upstream' } : undefined), sim);
  sim.add('axion-blue'); sim.add('axion-green'); sim.add('axion-front', { ports: '{"8080/tcp":[{"HostIp":"0.0.0.0","HostPort":"5290"}]}' });
  sim.health.set('axion-green', health({ commit: SHA }));
  const fx = makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' });
  await assert.rejects(fx.switchTo('green'), /nginx -t.*host not found/s);
  assert.equal(readFileSync(join(cfg.frontDir, 'default.conf'), 'utf8'), 'OLD CONF\n');
  assert.equal(f.find('docker exec axion-front nginx -s reload').length, 0);
  assert.equal(f.find('docker stop').length, 0);
});

test('switchTo: the front never serving the target\'s commit fails the switch and retires nothing', async () => {
  const { f, fx } = switchSetup();
  f.fetchAnswers.set('http://127.0.0.1:5290/api/v1/health', [health({ commit: BASE })]);
  await assert.rejects(fx.switchTo('green'), /front/);
  assert.equal(f.find('docker stop').length, 0);
  assert.equal(f.sim.ctrs.get('axion-blue')?.running, true);
});

test('switchTo is idempotent: switching to the slot already served reloads and leaves a missing other slot alone', async () => {
  const { f, fx } = switchSetup();
  f.sim.ctrs.delete('axion-blue');
  await fx.switchTo('green');
  await fx.switchTo('green');
  assert.equal(f.find('docker exec axion-front nginx -s reload').length, 2);
  assert.equal(f.find('docker stop').length, 0);
});

test('smoke waits for the slot\'s health, loads the page, and reports the commit', async () => {
  const f = fakeHost();
  f.sim.add('axion-green');
  let polls = 0;
  const g = fakeHost((c) => {
    if (c.args[0] === 'exec' && c.args.at(-1)!.endsWith('/health')) { polls++; return polls < 3 ? { code: 7 } : { stdout: health({ commit: SHA }) }; }
    return undefined;
  }, f.sim);
  const r = await makeEffects(srvCfg(), g.host, { frontPort: 5290, database: 'axion' }).smoke('green');
  assert.deepEqual(r, { ok: true, commit: SHA });
  assert.ok(g.lines().includes('docker exec axion-green curl -sf --max-time 5 -o /dev/null http://127.0.0.1:4190/'));
  // a stopped container fails at once with ok false
  const s = fakeHost();
  s.sim.add('axion-green', { running: false });
  const r2 = await makeEffects(srvCfg(), s.host, { frontPort: 5290, database: 'axion' }).smoke('green');
  assert.equal(r2.ok, false);
});

test('git: liveSha, isAncestor, diff and advance (compare-and-swap against the base read at classify)', async () => {
  const cfg = srvCfg();
  const f = fakeHost((c) => {
    if (c.cmd !== 'git') return undefined;
    const a = c.args.slice(2).join(' ');
    if (a === 'rev-parse --verify refs/heads/evolve/main^{commit}') return { stdout: `${BASE}\n` };
    if (a === `merge-base --is-ancestor ${BASE} ${SHA}`) return { code: 0 };
    if (a === `merge-base --is-ancestor ${SHA} ${BASE}`) return { code: 1 };
    if (a.startsWith('diff ')) return { stdout: 'M\0web/a.ts\0' };
    return { code: 128, stderr: 'fatal: unexpected' };
  });
  const fx = makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion', sha: SHA });
  assert.equal(await fx.liveSha(), BASE);
  assert.equal(await fx.isAncestor(BASE, SHA), true);
  assert.equal(await fx.isAncestor(SHA, BASE), false);
  await assert.rejects(fx.advance(SHA), /base/, 'advance before diff has no known old value');
  assert.deepEqual(await fx.diff(BASE, SHA), [{ path: 'web/a.ts', status: 'M' }]);
  await assert.rejects(fx.advance(SHA), /unexpected/);
  assert.deepEqual(f.lines(), [
    'git --git-dir /srv/axion-evolve/repo.git rev-parse --verify refs/heads/evolve/main^{commit}',
    `git --git-dir /srv/axion-evolve/repo.git merge-base --is-ancestor ${BASE} ${SHA}`,
    `git --git-dir /srv/axion-evolve/repo.git merge-base --is-ancestor ${SHA} ${BASE}`,
    `git --git-dir /srv/axion-evolve/repo.git diff --name-status -z -M ${BASE} ${SHA}`,
    `git --git-dir /srv/axion-evolve/repo.git update-ref refs/heads/evolve/main ${SHA} ${BASE}`,
  ]);
  await assert.rejects(fx.diff('HEAD', SHA), /sha/);
  const e = fakeHost(() => ({ code: 128, stderr: 'fatal: Not a valid object name' }));
  await assert.rejects(makeEffects(cfg, e.host, { frontPort: 5290, database: 'axion' }).isAncestor(BASE, SHA), /Not a valid/);
});

test('diff parsing: -z name-status with renames and copies into {path,status,oldPath}', () => {
  const out = 'M\0web/a.ts\0R087\0old/x.ts\0new/x.ts\0A\0b c\n.ts\0D\0gone.ts\0C100\0s.ts\0t.ts\0T\0link\0';
  assert.deepEqual(parseNameStatusZ(out), [
    { path: 'web/a.ts', status: 'M' },
    { path: 'new/x.ts', status: 'R', oldPath: 'old/x.ts' },
    { path: 'b c\n.ts', status: 'A' },
    { path: 'gone.ts', status: 'D' },
    { path: 't.ts', status: 'C', oldPath: 's.ts' },
    { path: 'link', status: 'T' },
  ]);
  assert.deepEqual(parseNameStatusZ(''), []);
  assert.throws(() => parseNameStatusZ('R100\0only-one\0'), /malformed/);
  assert.throws(() => parseNameStatusZ('M\0'), /malformed/);
});

function watchSetup(answers: string[], opts: { expectLeader?: boolean; logs?: string } = {}) {
  const f = fakeHost((c) => (c.args[0] === 'logs' ? { stdout: opts.logs ?? '', stderr: '' } : undefined));
  f.sim.add('axion-green');
  f.fetchAnswers.set('http://127.0.0.1:5290/api/v1/health', answers);
  const fx = makeEffects(srvCfg(), f.host, { frontPort: 5290, database: 'axion', sha: SHA, expectLeader: opts.expectLeader });
  return { f, fx };
}
const good = health({ commit: SHA, leader: true });
const badH = health({ ok: false, commit: SHA, leader: true });

test('watch: every 10 s through the front; passes when every poll is good', async () => {
  const { f, fx } = watchSetup([good]);
  assert.deepEqual(await fx.watch('green', 60_000), { ok: true });
  assert.equal(f.fetches.length, 7); // 0,10,…,60 s
  assert.equal(f.host.now() - T0, 60_000);
  assert.deepEqual(f.find('docker logs').slice(-2).map((c) => c.args.join(' ')),
    [`logs --since ${new Date(T0).toISOString()} axion-green`, `logs --since ${new Date(T0).toISOString()} axion-front`]);
});

test('watch: 3 consecutive bad polls fail; 2 bad then a good one do not', async () => {
  const a = watchSetup([badH, badH, badH, good]);
  const r = await a.fx.watch('green', 60_000);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /3 consecutive bad polls.*ok/);
  assert.equal(a.f.fetches.length, 3);
  const b = watchSetup([badH, badH, good, badH, badH, good]);
  assert.deepEqual(await b.fx.watch('green', 60_000), { ok: true });
  const c = watchSetup([health({ commit: BASE, leader: true })]);
  assert.match((await c.fx.watch('green', 60_000)).reason!, /commit/);
  const d = watchSetup([]); // front unreachable
  assert.match((await d.fx.watch('green', 60_000)).reason!, /ECONNREFUSED/);
});

test('watch: leader must be true within 30 s; --no-expect-leader skips the condition', async () => {
  const notLeader = health({ commit: SHA, leader: false });
  const a = watchSetup([notLeader]);
  const r = await a.fx.watch('green', 120_000);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /leader/);
  assert.equal(a.f.fetches.length, 6, 'polls at 0..20 s are in the grace period; 30, 40, 50 s are the 3 bad ones');
  const b = watchSetup([notLeader, notLeader, good]);
  assert.deepEqual(await b.fx.watch('green', 60_000), { ok: true });
  const c = watchSetup([notLeader], { expectLeader: false });
  assert.deepEqual(await c.fx.watch('green', 120_000), { ok: true });
  const d = watchSetup([notLeader]);
  assert.match((await d.fx.watch('green', 20_000)).reason!, /leader/, 'a short window still needs leader:true once');
});

test('watch: more than 20 error lines (level >= 50) in docker logs since the switch fail; 20 do not', async () => {
  const line = (lvl: number | string) => JSON.stringify({ level: lvl, msg: 'x' });
  const many = Array.from({ length: 21 }, (_, i) => line(i % 2 ? 50 : 60)).join('\n');
  const a = watchSetup([good], { logs: `${many}\n${line(40)}\nnot json\n` });
  const r = await a.fx.watch('green', 60_000);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /21 error log lines/);
  const twenty = Array.from({ length: 20 }, () => line(50)).concat([line(30), line('info')]).join('\n');
  const b = watchSetup([good], { logs: twenty });
  assert.deepEqual(await b.fx.watch('green', 60_000), { ok: true });
  const c = watchSetup([good], { logs: Array.from({ length: 21 }, () => line('error')).join('\n') });
  assert.equal((await c.fx.watch('green', 60_000)).ok, false, 'string levels error/fatal count too');
});

test('watch counts error lines on both docker logs streams, since the switch time', async () => {
  const cfg = tmpCfg();
  const errs = Array.from({ length: 11 }, () => '{"level":50}').join('\n');
  const f = fakeHost((c) => (c.args[0] === 'logs' ? { stdout: errs, stderr: errs } : undefined));
  f.sim.add('axion-blue'); f.sim.add('axion-green'); f.sim.add('axion-front', { ports: '{"8080/tcp":[{"HostIp":"0.0.0.0","HostPort":"5290"}]}' });
  f.sim.health.set('axion-green', health({ commit: SHA }));
  f.fetchAnswers.set('http://127.0.0.1:5290/api/v1/health', [good]);
  const fx = makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion', sha: SHA });
  f.advance(5_000);
  await fx.switchTo('green');
  const r = await fx.watch('green', 30_000);
  assert.match(r.reason!, /22 error log lines/);
  assert.equal(f.find('docker logs')[0].args[2], new Date(T0 + 5_000).toISOString());
});

test('pruneImages (I7) keeps only the active and the previous app image; removes every other app, checks and build-stage image, never one a container uses, never -f', async () => {
  const tags = ['aaaaaaaaaaaa-20261120T100000Z', 'bbbbbbbbbbbb-20261121T100000Z', 'cccccccccccc-20261122T100000Z',
    'dddddddddddd-20261123T100000Z', 'eeeeeeeeeeee-20261124T100000Z'];
  const f = fakeHost((c) => (c.args.join(' ') === `image rm axion-app:${tags[1]}` ? { code: 1, stderr: 'image is in use by container x' } : undefined));
  // fast deploy: cached dependency/browser images, newest first (as docker image ls lists them): the 2 newest of each kind stay
  const [d1, d2, d3, b1] = ['1', '2', '3', '4'].map((c) => c.repeat(16));
  f.sim.images = [...tags.map((t) => `axion-app:${t}`), 'axion-app:dev', `axion-checks:${tags[3]}`, 'axion-checks:dev',
    `axion-build:${tags[4]}-deps`, `axion-build:deps-${d1}`, `axion-build:browsers-${b1}`, `axion-build:deps-${d2}`, `axion-build:deps-${d3}`, 'axion-build:other'];
  // the retired slot (stopped) still holds a rejected candidate's image: it stays until that container is replaced
  f.sim.add('axion-green', { running: false, image: `axion-app:${tags[0]}` });
  const fx = makeEffects(srvCfg(), f.host, { frontPort: 5290, database: 'axion' });
  const r = await fx.pruneImages(tags[4], tags[2]);
  assert.deepEqual(f.lines(), [
    'docker image ls --format {{.Tag}} axion-app',
    'docker image ls --format {{.Tag}} axion-checks',
    'docker image ls --format {{.Tag}} axion-build',
    `docker ps -a -q --filter ancestor=axion-app:${tags[0]}`,
    `docker ps -a -q --filter ancestor=axion-app:${tags[1]}`,
    `docker image rm axion-app:${tags[1]}`,
    `docker ps -a -q --filter ancestor=axion-app:${tags[3]}`,
    `docker image rm axion-app:${tags[3]}`,
    `docker ps -a -q --filter ancestor=axion-checks:${tags[3]}`,
    `docker image rm axion-checks:${tags[3]}`,
    `docker ps -a -q --filter ancestor=axion-build:${tags[4]}-deps`,
    `docker image rm axion-build:${tags[4]}-deps`,
    // an old cached image: untagged without the ancestor check (every slot is built on a dependency image), never -f
    `docker image rm axion-build:deps-${d3}`,
  ]);
  assert.deepEqual(r.kept, [tags[4], tags[2], tags[0]]);
  assert.deepEqual(r.removed, [`axion-app:${tags[3]}`, `axion-checks:${tags[3]}`, `axion-build:${tags[4]}-deps`, `axion-build:deps-${d3}`]);
  assert.ok([d1, d2].every((d) => f.sim.images.includes(`axion-build:deps-${d}`)) && f.sim.images.includes(`axion-build:browsers-${b1}`), 'the newest cached images stay');
  assert.equal(r.warnings.length, 2);
  assert.match(r.warnings[0], new RegExp(`axion-app:${tags[0]}: kept, a container still uses it \\(axion-green\\)`));
  assert.match(r.warnings[1], /in use/);
  assert.ok(!f.lines().some((l) => / -f /.test(l) || l.endsWith(' -f')), 'never forced');
  assert.ok(f.sim.images.includes('axion-app:dev') && f.sim.images.includes('axion-checks:dev') && f.sim.images.includes('axion-build:other'),
    'tags the Guard did not make are left alone');
});

test('checks: internal network, throw-away postgres (300 connections) with the shared socket volume, both DBs, the checks container; all removed even on failure', async () => {
  const cfg = tmpCfg();
  for (const outcome of ['pass', 'fail'] as const) {
    const f = fakeHost((c) => {
      const a = c.args;
      if (c.cmd === 'id') return idUser(c);
      if (a[0] === 'run' && a.includes(`axion-checks:${TAG}`)) {
        const out = a.find((x) => x.endsWith(':/out'))!.slice(0, -':/out'.length);
        writeFileSync(join(out, 'summary.json'), JSON.stringify({ passed: 4836, failed: outcome === 'pass' ? 0 : 2, skipped: 36, seconds: 273, ok: outcome === 'pass', steps: {} }));
        return { code: outcome === 'pass' ? 0 : 1, stdout: '== summary\n' };
      }
      return undefined;
    });
    const r = await makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' }).checks(TAG, E2E);
    assert.equal(r.ok, outcome === 'pass');
    assert.equal(r.passed, 4836);
    const id = 'axion-checks-00000001';
    // R31: the worker user is looked up first (id, then getent for the login-shell check)
    assert.deepEqual(f.lines().slice(0, 3), ['id -u axion-ws', 'id -g axion-ws', 'getent passwd 998']);
    const l = f.lines().filter((x) => x.startsWith('docker '));
    assert.deepEqual(l.slice(0, 3), [
      `docker network create ${ISO} ${id}`,
      `docker volume create ${id}-sock`,
      `docker run -d --name ${id}-pg --network ${id} ${LOGS} -e POSTGRES_PASSWORD -v ${id}-sock:/var/run/postgresql postgres:16-alpine -c max_connections=300`,
    ]);
    assert.ok(l.includes(`docker exec ${id}-pg pg_isready -U postgres -h 127.0.0.1`));
    assert.ok(l.includes(`docker exec ${id}-pg createdb -U postgres axion_test`));
    assert.ok(l.includes(`docker exec ${id}-pg createdb -U postgres axion_e2e`));
    // fast deploy: one e2e database per browser lane (cfg.e2eLanes = 6: axion_e2e, then axion_e2e1..5)
    assert.deepEqual(l.filter((x) => x.includes(' createdb ')).map((x) => x.split(' ').at(-1)), ['axion_test', 'axion_e2e', 'axion_e2e1', 'axion_e2e2', 'axion_e2e3', 'axion_e2e4', 'axion_e2e5']);
    const run = f.calls.find((c) => c.args.includes(`axion-checks:${TAG}`))!;
    const out = run.args[run.args.indexOf(`${id}-sock:/var/run/postgresql`) + 2].split(':')[0];
    // I1: read-only root (all of /app), writable only /tmp (tmpfs), /out and /dev/shm; the Guard's run-checks.sh from outside /app
    assert.deepEqual(run.args, [
      'run', '--name', `${id}-run`, '--network', id, ...LOG, '--shm-size=1g',
      '--read-only', '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=4g', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '998:997',
      '-v', `${join(cfg.evolveDir, 'slot', 'run-checks.sh')}:/guard/run-checks.sh:ro`,
      '-e', 'TEST_DATABASE_URL', '-e', 'E2E_DATABASE_URL', '-e', 'PGUSER=postgres', '-e', 'AXION_REQUIRE_SOCKET_TEST=1',
      '-e', 'AXION_E2E_SCRIPTS', '-e', 'AXION_E2E_LANES', '-e', 'VITEST_MAX_WORKERS',
      '-v', `${cfg.repo}:/repo.git:ro`, '-e', 'GIT_DIR=/repo.git', '-e', 'GIT_WORK_TREE=/app',
      '-v', `${id}-sock:/var/run/postgresql`, '-v', `${out}:/out`, `axion-checks:${TAG}`, 'bash', '/guard/run-checks.sh',
    ]);
    assert.ok(cfg.evolveDir.startsWith('/') && !cfg.evolveDir.startsWith('/app'), 'the script comes from the Guard\'s installed copy');
    const pw = f.calls.find((c) => c.env?.POSTGRES_PASSWORD)!.env!.POSTGRES_PASSWORD;
    assert.match(pw, /^[0-9a-f]{48}$/);
    assert.deepEqual(run.env, {
      TEST_DATABASE_URL: `postgresql://postgres:${pw}@${id}-pg:5432/axion_test`,
      E2E_DATABASE_URL: `postgresql://postgres:${pw}@${id}-pg:5432/axion_e2e`,
      // G1: the browser scripts reach the container in its environment, space-separated, in the Guard's order
      AXION_E2E_SCRIPTS: 'api-auth-flow.mjs api-c05.mjs',
      // fast deploy: the lanes and the server-test workers (config), as numbers in the environment
      AXION_E2E_LANES: '6', VITEST_MAX_WORKERS: '12',
    });
    assert.ok(!l.some((x) => x.includes(pw)), 'the password never appears in an argv');
    // I7: the checks image goes right after the run, passed or not
    assert.deepEqual(l.slice(-4), [`docker rm -f -v ${id}-run ${id}-pg`, `docker volume rm ${id}-sock`, `docker network rm ${id}`,
      `docker image rm axion-checks:${TAG}`]);
    assert.ok(!existsSync(out), 'the out dir is removed');
  }
  // a failure while preparing still removes everything
  const f = fakeHost((c) => (c.args[0] === 'volume' && c.args[1] === 'create' ? { code: 1, stderr: 'no space' } : idUser(c)));
  await assert.rejects(makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' }).checks(TAG, E2E), /no space/);
  assert.deepEqual(f.lines().slice(-4), ['docker rm -f -v axion-checks-00000001-run axion-checks-00000001-pg',
    'docker volume rm axion-checks-00000001-sock', 'docker network rm axion-checks-00000001', `docker image rm axion-checks:${TAG}`]);
  // no summary.json → not ok, passed NaN-free
  const g = fakeHost((c) => (c.args.includes(`axion-checks:${TAG}`) ? { code: 2, stderr: 'TEST_DATABASE_URL is required' } : idUser(c)));
  const r = await makeEffects(cfg, g.host, { frontPort: 5290, database: 'axion' }).checks(TAG, E2E);
  assert.equal(r.ok, false);
  assert.equal(r.passed, 0);
  assert.match(r.log, /summary\.json/);
  // G1: the adapter refuses a script list that is empty, has a non-script name or a duplicate, before any docker call
  for (const bad of [[], ['api-auth-flow.mjs', 'x y.mjs'], ['../a.mjs'], ['a.mjs', 'a.mjs'], ['a.js']]) {
    const h = fakeHost(idUser);
    await assert.rejects(makeEffects(cfg, h.host, { frontPort: 5290, database: 'axion' }).checks(TAG, bad), /not a list of distinct browser script names/);
    assert.deepEqual(h.lines(), [], JSON.stringify(bad));
  }
});

test('checks scripts mode (step 4, P2): -e AXION_CHECKS_MODE/AXION_E2E_SCRIPTS/AXION_SERVER_TESTS with the values in env only; results by repo path; the app image removed too', async () => {
  const cfg = tmpCfg();
  const SRV = 'server/test/evolve2-web-files-limit.test.ts';
  const summary = { mode: 'scripts', passed: 1, failed: 1, ok: false, steps: {}, missing: [], badNames: [], swept: true,
    tests: { 'web/scripts/api-c05.mjs': { exit: 0, seconds: 30 }, [SRV]: { exit: 1, seconds: 5 } } };
  const line = (x: unknown) => `AXION-CHECKS-RESULT ${JSON.stringify(x)}`;
  /** I1: the verdict is only the last stdout line; a summary.json in /out (all passed) is never read */
  const host = (sum: unknown | null, code = 1, stdout?: string) => fakeHost((c) => {
    const a = c.args;
    if (c.cmd === 'id') return idUser(c);
    if (a[0] === 'run' && a.includes(`axion-checks:${TAG}`)) {
      const out = a.find((x) => x.endsWith(':/out'))!.slice(0, -':/out'.length);
      writeFileSync(join(out, 'summary.json'), JSON.stringify({ ...summary, tests: { 'web/scripts/api-c05.mjs': { exit: 0, seconds: 1 }, [SRV]: { exit: 0, seconds: 1 } } }));
      return { code, stdout: stdout ?? (sum === null ? '== summary\n' : `== summary\n${line(sum)}\n`) };
    }
    return undefined;
  });
  const f = host(summary);
  const r = await makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' }).testChecks(TAG, { scripts: ['api-c05.mjs'], serverTests: [SRV] });
  assert.deepEqual(r.results, [
    { file: 'web/scripts/api-c05.mjs', kind: 'script', pass: true, seconds: 30 }, { file: SRV, kind: 'server', pass: false, seconds: 5 },
  ], 'a non-zero container exit with a summary is a result, not an error');
  const id = 'axion-checks-00000001';
  const run = f.calls.find((c) => c.args.includes(`axion-checks:${TAG}`))!;
  const out = run.args[run.args.indexOf(`${id}-sock:/var/run/postgresql`) + 2].split(':')[0];
  // fast deploy: scripts mode runs its files one at a time: no lane databases
  assert.deepEqual(f.lines().filter((x) => x.includes(' createdb ')).map((x) => x.split(' ').at(-1)), ['axion_test', 'axion_e2e']);
  // the same argv as a deploy's checks, with the two scripts-mode names added next to AXION_E2E_SCRIPTS
  assert.deepEqual(run.args, [
    'run', '--name', `${id}-run`, '--network', id, ...LOG, '--shm-size=1g',
    '--read-only', '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=4g', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '998:997',
    '-v', `${join(cfg.evolveDir, 'slot', 'run-checks.sh')}:/guard/run-checks.sh:ro`,
    '-e', 'TEST_DATABASE_URL', '-e', 'E2E_DATABASE_URL', '-e', 'PGUSER=postgres', '-e', 'AXION_REQUIRE_SOCKET_TEST=1',
    '-e', 'AXION_CHECKS_MODE', '-e', 'AXION_E2E_SCRIPTS', '-e', 'AXION_SERVER_TESTS',
    '-v', `${cfg.repo}:/repo.git:ro`, '-e', 'GIT_DIR=/repo.git', '-e', 'GIT_WORK_TREE=/app',
    '-v', `${id}-sock:/var/run/postgresql`, '-v', `${out}:/out`, `axion-checks:${TAG}`, 'bash', '/guard/run-checks.sh',
  ]);
  assert.ok(!run.args.some((x) => /^AXION_(CHECKS_MODE|E2E_SCRIPTS|SERVER_TESTS)=/.test(x) || x.includes(SRV)), 'values only in env');
  const pw = f.calls.find((c) => c.env?.POSTGRES_PASSWORD)!.env!.POSTGRES_PASSWORD;
  assert.deepEqual(run.env, {
    TEST_DATABASE_URL: `postgresql://postgres:${pw}@${id}-pg:5432/axion_test`,
    E2E_DATABASE_URL: `postgresql://postgres:${pw}@${id}-pg:5432/axion_e2e`,
    AXION_CHECKS_MODE: 'scripts', AXION_E2E_SCRIPTS: 'api-c05.mjs', AXION_SERVER_TESTS: SRV,
  });
  assert.deepEqual(f.lines().slice(-5), [`docker rm -f -v ${id}-run ${id}-pg`, `docker volume rm ${id}-sock`, `docker network rm ${id}`,
    `docker image rm axion-checks:${TAG}`, `docker image rm axion-app:${TAG}`]);
  assert.ok(!existsSync(out));
  // P2: no browser script is fine when server tests are given (AXION_E2E_SCRIPTS is then empty, not unset)
  const g = host({ ...summary, tests: { [SRV]: { exit: 0, seconds: 5 } } }, 0);
  const only = await makeEffects(cfg, g.host, { frontPort: 5290, database: 'axion' }).testChecks(TAG, { scripts: [], serverTests: [SRV] });
  assert.deepEqual(only.results.map((x) => x.pass), [true]);
  assert.equal(g.calls.find((c) => c.args.includes(`axion-checks:${TAG}`))!.env?.AXION_E2E_SCRIPTS, '');
  // no result line: an error (never a failing result); everything removed, the app image included
  const h = host(null);
  await assert.rejects(makeEffects(cfg, h.host, { frontPort: 5290, database: 'axion' }).testChecks(TAG, { scripts: ['api-c05.mjs'], serverTests: [] }),
    /no result line last .*\(checks container exit 1\)/);
  assert.equal(h.lines().at(-1), `docker image rm axion-app:${TAG}`);
  // I1 (S4-R33): what the code under test can print or write never decides
  const pass = { ...summary, passed: 2, failed: 0, tests: { 'web/scripts/api-c05.mjs': { exit: 0, seconds: 30 }, [SRV]: { exit: 0, seconds: 5 } } };
  const two = { scripts: ['api-c05.mjs'], serverTests: [SRV] };
  const fx = (sum: unknown | null, code: number, stdout?: string) => makeEffects(cfg, host(sum, code, stdout).host, { frontPort: 5290, database: 'axion' }).testChecks(TAG, two);
  // a forged result line printed earlier (all passed) is ignored: only the last line counts
  const forged = await fx(null, 1, `${line(pass)}\nvitest output\n${line(summary)}\n`);
  assert.deepEqual(forged.results.map((x) => x.pass), [true, false]);
  // the result line is not the last line (something printed after it): an error
  await assert.rejects(fx(null, 0, `${line(pass)}\nforged tail\n`), /no result line last/);
  // results that disagree with the container's exit code: an error, both ways
  await assert.rejects(fx(pass, 1), /disagree with the checks container's exit 1/);
  await assert.rejects(fx(summary, 0), /disagree with the checks container's exit 0/);
  // not swept (run-checks.sh was not PID 1), or a report that said passed for a non-zero exit: an error, never a result
  await assert.rejects(fx({ ...pass, swept: false }, 0), /did not sweep/);
  await assert.rejects(fx({ ...summary, tests: { ...summary.tests, [SRV]: { exit: 1, seconds: 5, conflict: true } } }, 1), /says passed but vitest exited non-zero/);
  assert.deepEqual((await fx(pass, 0)).results.map((x) => x.pass), [true, true]);
  // the adapter refuses what may not reach a command line, before any docker call
  for (const bad of [{ scripts: [], serverTests: [] }, { scripts: ['a b.mjs'], serverTests: [] }, { scripts: [], serverTests: ['server/test/../x.test.ts'] },
    { scripts: [], serverTests: [SRV, SRV] }]) {
    const k = fakeHost(idUser);
    await assert.rejects(makeEffects(cfg, k.host, { frontPort: 5290, database: 'axion' }).testChecks(TAG, bad), /checks: /);
    assert.deepEqual(k.lines(), [], JSON.stringify(bad));
  }
});

test('S11-R6: the test command\'s checks run is capped by testCapMs (10 min + 60 s per script + 120 s per server file, 30 to 120 min); a deploy\'s checks keep cfg.checksTimeoutMs', async () => {
  const cfg = tmpCfg();
  assert.equal(testCapMs(68, 0), 78 * 60_000);
  assert.equal(testCapMs(4, 0), 30 * 60_000, 'a short list keeps today\'s 30 minutes');
  assert.equal(testCapMs(0, 1), 30 * 60_000);
  assert.equal(testCapMs(200, 10), 120 * 60_000, 'never over 2 hours');
  assert.equal(testCapMs(60, 10), 90 * 60_000);
  const SRV = 'server/test/evolve2-web-files-limit.test.ts';
  const runLimit = async (mode: 'full' | 'scripts', scripts: string[], serverTests: string[]) => {
    const f = fakeHost((c) => {
      if (c.cmd === 'id') return idUser(c);
      if (c.args[0] === 'run' && c.args.includes(`axion-checks:${TAG}`)) {
        const out = c.args.find((x) => x.endsWith(':/out'))!.slice(0, -':/out'.length);
        writeFileSync(join(out, 'summary.json'), JSON.stringify({ passed: 1, failed: 0, ok: true, steps: {} }));
        const tests = Object.fromEntries([...scripts.map((n) => [`web/scripts/${n}`, { exit: 0, seconds: 1 }]), ...serverTests.map((n) => [n, { exit: 0, seconds: 1 }])]);
        return { code: 0, stdout: mode === 'scripts' ? `AXION-CHECKS-RESULT ${JSON.stringify({ mode: 'scripts', passed: scripts.length + serverTests.length, failed: 0, ok: true, steps: {}, missing: [], badNames: [], swept: true, tests })}\n` : '== summary\n' };
      }
      return undefined;
    });
    const fx = makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' });
    if (mode === 'scripts') await fx.testChecks(TAG, { scripts, serverTests });
    else await fx.checks(TAG, scripts);
    return f.calls.find((c) => c.args[0] === 'run' && c.args.includes(`axion-checks:${TAG}`))!.timeoutMs;
  };
  const list = (n: number) => Array.from({ length: n }, (_, i) => `api-t${i}.mjs`);
  assert.equal(await runLimit('scripts', list(68), []), 78 * 60_000, 'a long list gets the scaled cap');
  assert.equal(await runLimit('scripts', list(4), []), 30 * 60_000);
  assert.equal(await runLimit('scripts', list(3), [SRV]), 30 * 60_000);
  assert.equal(await runLimit('full', list(68), []), cfg.checksTimeoutMs, 'a deploy keeps its own limit however many scripts it runs');
  assert.equal(await runLimit('full', E2E, []), cfg.checksTimeoutMs);
});

test('bootOffline: candidate on its own internal network with a throw-away postgres, migrate on start, health ok; removed afterwards', async () => {
  for (const healthy of [true, false]) {
    const f = fakeHost((c) => {
      if (c.cmd === 'id') return idUser(c);
      if (c.args[0] === 'exec' && c.args[1].endsWith('-app') && c.args.at(-1)!.endsWith('/health')) {
        return healthy ? { stdout: health({ commit: SHA, leader: true }) } : { code: 7 };
      }
      return undefined;
    });
    const ok = await makeEffects(srvCfg(), f.host, { frontPort: 5290, database: 'axion' }).bootOffline(TAG);
    assert.equal(ok, healthy);
    const id = 'axion-boot-00000001';
    const l = f.lines();
    assert.equal(l[0], `docker network create ${ISO} ${id}`);
    assert.equal(l[1], `docker run -d --name ${id}-pg --network ${id} ${LOGS} -e POSTGRES_PASSWORD -e POSTGRES_DB=axion postgres:16-alpine`);
    const app = f.calls.find((c) => c.args.includes(`axion-app:${TAG}`))!;
    assert.deepEqual(app.args, [
      'run', '-d', '--init', '--name', `${id}-app`, '--network', id, ...LOG, '--user', '998:997',
      '-e', 'DATABASE_URL', '-e', 'AXION_MIGRATE_ON_START=1', '-e', 'AXION_LEADER=lock',
      '-e', 'UPLOAD_DIR=/tmp/uploads', '-e', 'AUDIT_ANCHOR_FILE=/tmp/audit-anchors.jsonl', '-e', 'CLOUD_MODEL_HOME=/tmp/cloud-home', '-e', 'BACKUP_DIR=/tmp/backups',
      `axion-app:${TAG}`, 'node', 'evolve/slot/entry.mjs',
    ]);
    assert.match(app.env!.DATABASE_URL, new RegExp(`^postgresql://postgres:[0-9a-f]{48}@${id}-pg:5432/axion$`));
    assert.ok(l.includes(`docker exec ${id}-app curl -sf --max-time 5 http://127.0.0.1:4190/api/v1/health`));
    assert.deepEqual(l.slice(-2), [`docker rm -f -v ${id}-app ${id}-pg`, `docker network rm ${id}`], 'with -v: postgres declares a VOLUME');
  }
});

const ATTRS = '* -export-ignore -export-subst\n';
function installedGuard(cfgRoot: string) {
  const guard = tmp('guard-installed-');
  mkdirSync(join(guard, 'evolve', 'docker'), { recursive: true });
  writeFileSync(join(guard, 'evolve', 'docker', 'app.Dockerfile'), 'FROM trusted\n');
  writeFileSync(join(guard, 'evolve', 'docker', 'deps.Dockerfile'), 'FROM trusted-deps\n');
  writeFileSync(join(guard, 'evolve', 'docker', 'browsers.Dockerfile'), 'FROM trusted-browsers\n');
  writeFileSync(join(guard, 'evolve', 'docker', 'checks.Dockerfile'), 'FROM trusted-checks\n');
  writeFileSync(join(guard, '.dockerignore'), 'trusted-ignore\n');
  mkdirSync(join(cfgRoot, 'repo.git', 'info'), { recursive: true });
  writeFileSync(join(cfgRoot, 'repo.git', 'info', 'attributes'), ATTRS);
  return loadConfig({ AXION_GUARD_ROOT: cfgRoot }, join(guard, 'evolve'));
}
const lsTree = (files: string) => (c: Call) => (c.cmd === 'git' && c.args[2] === 'ls-tree' ? { stdout: files } : idUser(c));

test('build: tree checked for .gitattributes, git archive, evolve/ and .dockerignore replaced by the installed copy, app then checks image', async () => {
  const c2 = installedGuard(tmpCfg().root);
  let seen: { evolve: string[]; ignore: string; dockerfile: string } | null = null;
  const builds: Record<string, string>[] = [];
  const f = fakeHost((c) => {
    if (c.cmd === 'tar') {
      const dir = c.args[c.args.indexOf('-C') + 1];
      mkdirSync(join(dir, 'evolve', 'docker'), { recursive: true });
      writeFileSync(join(dir, 'evolve', 'docker', 'app.Dockerfile'), 'FROM candidate\n');
      writeFileSync(join(dir, 'evolve', 'evil.sh'), 'x');
      writeFileSync(join(dir, '.dockerignore'), 'candidate-ignore\n');
      return {};
    }
    if (c.cmd === 'docker' && c.args[0] === 'build' && !seen) {
      const ctx = c.args.at(-1)!;
      seen = {
        evolve: readdirSync(join(ctx, 'evolve')), ignore: readFileSync(join(ctx, '.dockerignore'), 'utf8'),
        dockerfile: readFileSync(join(ctx, 'evolve', 'docker', 'app.Dockerfile'), 'utf8'),
      };
    }
    if (c.cmd === 'docker' && c.args[0] === 'build') builds.push(c.env ?? {});
    return lsTree('server/src/a.ts\0web/x y.ts\0')(c);
  });
  const tag = await makeEffects(c2, f.host, { frontPort: 5290, database: 'axion' }).build(SHA);
  assert.equal(tag, 'bbbbbbbbbbbb-20261126T120000Z');
  assert.deepEqual(seen, { evolve: ['docker'], ignore: 'trusted-ignore\n', dockerfile: 'FROM trusted\n' });
  const l = f.lines();
  const work = f.calls[1].args[f.calls[1].args.indexOf('-o') + 1];
  const ctx = f.calls[2].args.at(-1)!;
  // fast deploy: the cache keys of the installed deps.Dockerfile (+ the lockfiles, none in this tree) and browsers.Dockerfile
  const dk = depsCacheKeyOf({ 'evolve/docker/deps.Dockerfile': 'FROM trusted-deps\n' }, T0);
  const bk = browsersCacheKeyOf(dk, 'FROM trusted-browsers\n');
  assert.deepEqual(l, [
    `git --git-dir ${c2.repo} ls-tree -r -z --name-only ${SHA}`,
    `git --git-dir ${c2.repo} archive --format=tar -o ${work} ${SHA}`,
    `tar -xf ${work} -C ${ctx}`,
    // R31: the worker user the candidate's web build runs as (never the image's node = uid 1000)
    'id -u axion-ws', 'id -g axion-ws', 'getent passwd 998',
    // I2: network only for the dependency and browser images (no candidate file but the lockfiles); every image with the
    // candidate tree is built with --network none. Fast deploy: each of the two is built only when its cached tag is missing
    `docker image inspect --format {{.Id}} axion-build:deps-${dk}`,
    `docker build --force-rm -f ${ctx}/evolve/docker/deps.Dockerfile -t axion-build:deps-${dk} ${ctx}`,
    `docker build --force-rm --network none -f ${ctx}/evolve/docker/app.Dockerfile --build-arg DEPS_IMAGE=axion-build:deps-${dk} --build-arg AXION_COMMIT=${SHA} --build-arg AXION_BUILD_UID=998 --build-arg AXION_BUILD_GID=997 -t axion-app:${tag} ${ctx}`,
    `docker image inspect --format {{.Id}} axion-build:browsers-${bk}`,
    `docker build --force-rm -f ${ctx}/evolve/docker/browsers.Dockerfile --build-arg DEPS_IMAGE=axion-build:deps-${dk} -t axion-build:browsers-${bk} ${ctx}`,
    `docker build --force-rm --network none -f ${ctx}/evolve/docker/checks.Dockerfile --build-arg BROWSERS_IMAGE=axion-build:browsers-${bk} --build-arg APP_IMAGE=axion-app:${tag} --build-arg AXION_COMMIT=${SHA} --build-arg AXION_BUILD_UID=998 --build-arg AXION_BUILD_GID=997 -t axion-checks:${tag} ${ctx}`,
  ]);
  assert.deepEqual(builds, [{ DOCKER_BUILDKIT: '0' }, { DOCKER_BUILDKIT: '0' }, { DOCKER_BUILDKIT: '0' }, { DOCKER_BUILDKIT: '0' }], 'the legacy builder, always');
  assert.ok(!existsSync(ctx) && !existsSync(work), 'build context and archive removed');
  // no installed .dockerignore → fail closed, never the candidate's
  const bare = tmp('guard-installed-');
  mkdirSync(join(bare, 'evolve'));
  const f2 = fakeHost();
  await assert.rejects(makeEffects(loadConfig({ AXION_GUARD_ROOT: c2.root }, join(bare, 'evolve')), f2.host, { frontPort: 5290, database: 'axion' }).build(SHA), /dockerignore/);
  assert.equal(f2.find('docker build').length, 0);
});

test('build (fast deploy): cached dependency and browser images are reused, only the two --network none builds run', async () => {
  const c2 = installedGuard(tmpCfg().root);
  const dk = depsCacheKeyOf({ 'evolve/docker/deps.Dockerfile': 'FROM trusted-deps\n' }, T0);
  const bk = browsersCacheKeyOf(dk, 'FROM trusted-browsers\n');
  const f = fakeHost(lsTree('server/src/a.ts\0'));
  f.sim.images = [`axion-build:deps-${dk}`, `axion-build:browsers-${bk}`];
  const tag = await makeEffects(c2, f.host, { frontPort: 5290, database: 'axion' }).build(SHA);
  const d = f.lines().filter((x) => x.startsWith('docker '));
  assert.deepEqual(d.map((x) => x.replace(/ \/\S+/g, ' <p>')), [
    `docker image inspect --format {{.Id}} axion-build:deps-${dk}`,
    `docker build --force-rm --network none -f <p> --build-arg DEPS_IMAGE=axion-build:deps-${dk} --build-arg AXION_COMMIT=${SHA} --build-arg AXION_BUILD_UID=998 --build-arg AXION_BUILD_GID=997 -t axion-app:${tag} <p>`,
    `docker image inspect --format {{.Id}} axion-build:browsers-${bk}`,
    `docker build --force-rm --network none -f <p> --build-arg BROWSERS_IMAGE=axion-build:browsers-${bk} --build-arg APP_IMAGE=axion-app:${tag} --build-arg AXION_COMMIT=${SHA} --build-arg AXION_BUILD_UID=998 --build-arg AXION_BUILD_GID=997 -t axion-checks:${tag} <p>`,
  ]);
  assert.ok(f.sim.images.includes(`axion-build:deps-${dk}`) && f.sim.images.includes(`axion-build:browsers-${bk}`), 'the cached images stay after the build');
  // a checks image that does not build: the app image goes, the cached images stay
  const g = fakeHost((c) => (c.cmd === 'docker' && c.args[0] === 'build' && c.args.includes(`APP_IMAGE=axion-app:${TAG}`) ? { code: 1, stderr: 'Step 9/12 : RUN x\nThe command returned a non-zero code: 1' } : lsTree('server/src/a.ts\0')(c)));
  g.sim.images = [`axion-build:deps-${dk}`, `axion-build:browsers-${bk}`];
  await assert.rejects(makeEffects(c2, g.host, { frontPort: 5290, database: 'axion' }).build(SHA));
  assert.deepEqual(g.lines().filter((x) => x.startsWith('docker image rm')), [`docker image rm axion-app:${TAG}`]);
});

test('cache keys (fast deploy): the lockfiles, deps.Dockerfile and the UTC ISO week decide the dependency key; links and FIFOs are never followed', async () => {
  const ctx = tmp('guard-key-');
  mkdirSync(join(ctx, 'evolve', 'docker'), { recursive: true });
  mkdirSync(join(ctx, 'server'));
  mkdirSync(join(ctx, 'web'));
  writeFileSync(join(ctx, 'evolve', 'docker', 'deps.Dockerfile'), 'FROM x\n');
  writeFileSync(join(ctx, 'evolve', 'docker', 'browsers.Dockerfile'), 'FROM y\n');
  for (const p of DEPS_INPUTS) writeFileSync(join(ctx, p), `{"v":"${p}"}`);
  const k1 = await depsCacheKey(ctx, T0);
  assert.match(k1, /^[0-9a-f]{16}$/);
  assert.equal(k1, depsCacheKeyOf({ 'evolve/docker/deps.Dockerfile': 'FROM x\n', ...Object.fromEntries(DEPS_INPUTS.map((p) => [p, `{"v":"${p}"}`])) }, T0));
  assert.equal(await depsCacheKey(ctx, T0 + 2 * 86_400_000), k1, 'the same ISO week (Thu 26 → Sat 28 Nov)');
  assert.notEqual(await depsCacheKey(ctx, T0 + 5 * 86_400_000), k1, 'the next ISO week (Mon 1 Dec) rebuilds');
  assert.deepEqual([isoWeek(Date.parse('2026-11-30T00:00:00Z')), isoWeek(Date.parse('2026-11-29T23:59:59Z')), isoWeek(Date.parse('2027-01-01T12:00:00Z')), isoWeek(Date.parse('2026-01-01T00:00:00Z'))],
    ['2026-W49', '2026-W48', '2026-W53', '2026-W01']);
  writeFileSync(join(ctx, 'web', 'package-lock.json'), '{"v":"changed"}');
  const k2 = await depsCacheKey(ctx, T0);
  assert.notEqual(k2, k1, 'a lockfile change rebuilds');
  writeFileSync(join(ctx, 'evolve', 'docker', 'deps.Dockerfile'), 'FROM x2\n');
  assert.notEqual(await depsCacheKey(ctx, T0), k2, 'a deps.Dockerfile change rebuilds');
  assert.notEqual(await browsersCacheKey(ctx, k1), await browsersCacheKey(ctx, k2), 'the browser key follows the dependency key');
  // a missing input is part of the key ("missing"); a link (to a host file), a FIFO or a directory refuses the build as the
  // commit's fault, never read through, never blocking
  rmSync(join(ctx, 'web', 'package.json'));
  assert.match(await depsCacheKey(ctx, T0), /^[0-9a-f]{16}$/);
  const secret = join(tmp('guard-key-secret-'), 'shadow');
  writeFileSync(secret, 'host secret');
  rmSync(join(ctx, 'server', 'package-lock.json'));
  symlinkSync(secret, join(ctx, 'server', 'package-lock.json'));
  await assert.rejects(depsCacheKey(ctx, T0), (e: Error & { image?: string }) => e.constructor.name === 'ImageBuildError' && e.image === 'app' && /server\/package-lock\.json is a symbolic link/.test(e.message));
  rmSync(join(ctx, 'server', 'package-lock.json'));
  assert.equal(spawnSync('mkfifo', [join(ctx, 'server', 'package-lock.json')]).status, 0);
  await assert.rejects(depsCacheKey(ctx, T0), /server\/package-lock\.json is not a regular file/);
  rmSync(join(ctx, 'server', 'package-lock.json'));
  mkdirSync(join(ctx, 'server', 'package-lock.json'));
  await assert.rejects(depsCacheKey(ctx, T0), /is not a regular file/);
});

test('build refuses a candidate tree with a .gitattributes at any depth, before git archive', async () => {
  const c2 = installedGuard(tmpCfg().root);
  for (const files of ['.gitattributes\0', 'a.ts\0server/test/.gitattributes\0', 'web/.gitattributes\0b.ts\0']) {
    const f = fakeHost(lsTree(files));
    await assert.rejects(makeEffects(c2, f.host, { frontPort: 5290, database: 'axion' }).build(SHA), /\.gitattributes/);
    assert.deepEqual(f.lines(), [`git --git-dir ${c2.repo} ls-tree -r -z --name-only ${SHA}`]);
  }
  // a file merely named like it is fine
  const ok = fakeHost(lsTree('docs/my.gitattributes\0.gitattributes.md\0'));
  await makeEffects(c2, ok.host, { frontPort: 5290, database: 'axion' }).build(SHA);
  assert.equal(ok.find('docker build').length, 4);
});

test('build requires <repo>/info/attributes to be exactly "* -export-ignore -export-subst"', async () => {
  const c2 = installedGuard(tmpCfg().root);
  const file = join(c2.repo, 'info', 'attributes');
  for (const bad of [null, '', '* -export-ignore\n', '* -export-ignore -export-subst\nserver/** export-ignore\n']) {
    if (bad === null) rmSyncSafe(file); else writeFileSync(file, bad);
    const f = fakeHost(lsTree(''));
    await assert.rejects(makeEffects(c2, f.host, { frontPort: 5290, database: 'axion' }).build(SHA), /info\/attributes/);
    assert.equal(f.calls.length, 0, 'nothing runs');
  }
  writeFileSync(file, '* -export-ignore -export-subst');
  const f = fakeHost(lsTree(''));
  await makeEffects(c2, f.host, { frontPort: 5290, database: 'axion' }).build(SHA);
});

test('build never writes through candidate symlinks: evolve/ and .dockerignore as links to outside paths', async () => {
  const c2 = installedGuard(tmpCfg().root);
  const outside = tmp('guard-outside-');
  mkdirSync(join(outside, 'docker'));
  writeFileSync(join(outside, 'docker', 'app.Dockerfile'), 'OUTSIDE\n');
  writeFileSync(join(outside, 'ignore'), 'OUTSIDE IGNORE\n');
  let seen: { ignoreLink: boolean; evolveLink: boolean; ignore: string } | null = null;
  const f = fakeHost((c) => {
    if (c.cmd === 'tar') {
      const dir = c.args[c.args.indexOf('-C') + 1];
      symlinkSync(outside, join(dir, 'evolve'));
      symlinkSync(join(outside, 'ignore'), join(dir, '.dockerignore'));
      return {};
    }
    if (c.cmd === 'docker' && c.args[0] === 'build' && !seen) {
      const ctx = c.args.at(-1)!;
      seen = {
        ignoreLink: lstatSync(join(ctx, '.dockerignore')).isSymbolicLink(), evolveLink: lstatSync(join(ctx, 'evolve')).isSymbolicLink(),
        ignore: readFileSync(join(ctx, '.dockerignore'), 'utf8'),
      };
    }
    return lsTree('')(c);
  });
  await makeEffects(c2, f.host, { frontPort: 5290, database: 'axion' }).build(SHA);
  assert.deepEqual(seen, { ignoreLink: false, evolveLink: false, ignore: 'trusted-ignore\n' });
  assert.equal(readFileSync(join(outside, 'docker', 'app.Dockerfile'), 'utf8'), 'OUTSIDE\n');
  assert.equal(readFileSync(join(outside, 'ignore'), 'utf8'), 'OUTSIDE IGNORE\n');
  assert.deepEqual(readdirSync(outside).sort(), ['docker', 'ignore']);
});

test('sweepLeftovers removes only this prefix\'s throw-away containers (with volumes), networks, volumes and the work dir contents', async () => {
  const cfg = tmpCfg();
  mkdirSync(join(cfg.workDir, 'build-0000abcd'), { recursive: true });
  writeFileSync(join(cfg.workDir, 'env-0000abcd.env'), 'x');
  const f = fakeHost((c) => {
    const a = c.args.join(' ');
    if (a === 'ps -a --format {{.Names}}') {
      return { stdout: ['axion-checks-0a1b2c3d-pg', 'axion-checks-0a1b2c3d-run', 'axion-boot-11223344-app', 'axion-migrate-deadbeef',
        'axion-blue', 'axion-front', 'axion-egress', 'axion-trial-checks-0a1b2c3d-pg', 'other-checks-0a1b2c3d', 'axion-checks-xyz'].join('\n') + '\n' };
    }
    if (a === 'network ls --format {{.Name}}') return { stdout: 'bridge\naxion-live\naxion-checks-0a1b2c3d\naxion-boot-11223344\n' };
    if (a === 'volume ls --format {{.Name}}') return { stdout: 'axion-checks-0a1b2c3d-sock\nabc123\n' };
    return undefined;
  });
  const removed = await makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' }).sweepLeftovers();
  assert.deepEqual(f.lines(), [
    'docker ps -a --format {{.Names}}',
    'docker rm -f -v axion-checks-0a1b2c3d-pg axion-checks-0a1b2c3d-run axion-boot-11223344-app axion-migrate-deadbeef',
    'docker network ls --format {{.Name}}',
    'docker network rm axion-checks-0a1b2c3d axion-boot-11223344',
    'docker volume ls --format {{.Name}}',
    'docker volume rm axion-checks-0a1b2c3d-sock',
  ]);
  assert.equal(removed.length, 9);
  assert.deepEqual(readdirSync(cfg.workDir), []);
  // nothing left over: only the three listings
  const g = fakeHost();
  assert.deepEqual(await makeEffects(tmpCfg(), g.host, { frontPort: 5290, database: 'axion' }).sweepLeftovers(), []);
  assert.equal(g.calls.length, 3);
});

test('lock: exclusive with the pid inside; held by a live pid → Busy; a dead pid is stale and taken over (logged)', async () => {
  const dir = tmp();
  const file = join(dir, 'guard.lock');
  const f = fakeHost();
  const release = await acquireLock(file, f.host, { bootId: 'boot-1' });
  assert.equal(readFileSync(file, 'utf8'), `${process.pid}\nboot-1\n`, 'M3: pid and boot id');
  await assert.rejects(acquireLock(file, f.host, { bootId: 'boot-1' }), Busy);
  await release();
  assert.ok(!existsSync(file));
  writeFileSync(file, '999999999\n');
  const r2 = await acquireLock(file, f.host, (pid) => pid === process.pid);
  assert.match(f.logs.join('\n'), /stale lock.*999999999/);
  assert.equal(readFileSync(file, 'utf8').split('\n')[0], String(process.pid));
  await r2();
  writeFileSync(file, 'garbage');
  const e = await acquireLock(file, f.host).then(() => null, (x: Error) => x);
  assert.match(e!.message, /guard\.lock exists but holds no pid/);
  assert.match(e!.message, /rm .*guard\.lock/, 'tells the owner how to clear it');
});

test('lock (M3): a lock from another boot is stale even if its pid is running now; a live pid of this boot is Busy', async () => {
  const file = join(tmp(), 'guard.lock');
  const f = fakeHost();
  // pid 1 is always running; written during another boot, it is some unrelated process now
  writeFileSync(file, '1\nold-boot\n');
  const r = await acquireLock(file, f.host, { bootId: 'this-boot' });
  assert.match(f.logs.join('\n'), /stale lock.*pid 1, written during another boot \(old-boot\)/);
  assert.equal(readFileSync(file, 'utf8'), `${process.pid}\nthis-boot\n`);
  await r();
  writeFileSync(file, '1\nthis-boot\n');
  const busy = await acquireLock(file, f.host, { bootId: 'this-boot' }).then(() => null, (x: Error) => x);
  assert.ok(busy instanceof Busy);
  assert.match(busy.message, /pid 1 holds .*rm .*guard\.lock/);
  // a lock written before M3 (pid only) is judged by its pid
  writeFileSync(file, '1\n');
  await assert.rejects(acquireLock(file, f.host, { bootId: 'this-boot' }), Busy);
});

test('lock (M3): a lock file that vanishes between "exists" and the read is retried, not an error', async () => {
  const file = join(tmp(), 'guard.lock');
  const f = fakeHost();
  writeFileSync(file, '1\nthis-boot\n');
  let calls = 0;
  let raced = 0;
  // the holder releases it right after our exclusive create failed and before we read it
  const r = await acquireLock(file, f.host, {
    bootId: 'this-boot', isAlive: () => { calls++; return true; }, afterExists: () => { if (raced++ === 0) rmSync(file); },
  });
  assert.equal(raced, 1, 'the first attempt saw the file, the retry created it');
  assert.equal(calls, 0, 'never judged a pid: the file was gone, so it simply tried again');
  assert.equal(readFileSync(file, 'utf8'), `${process.pid}\nthis-boot\n`);
  await r();
});

test('record appends one JSON line per entry to history.jsonl', async () => {
  const cfg = tmpCfg();
  const fx = makeEffects(cfg, fakeHost().host, { frontPort: 5290, database: 'axion' });
  await fx.record({ at: '2026-11-26T12:00:00.000Z', sha: SHA, step: 'build', event: 'start' });
  await fx.record({ at: '2026-11-26T12:00:01.000Z', sha: SHA, step: 'build', event: 'end', ok: true, detail: TAG });
  const lines = readFileSync(cfg.historyFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[1].detail, TAG);
});

// ---- fix wave ----

test('front (F3): a front without the log limits is recreated on the same port: the old one is stopped first, then replaced', async () => {
  const { cfg, f, fx } = switchSetup();
  f.sim.ctrs.get('axion-front')!.logOpts = {};
  await fx.switchTo('green');
  const l = f.lines();
  const i = l.indexOf('docker container inspect --format {{json .HostConfig}} axion-front');
  assert.deepEqual(l.slice(i, i + 8), [
    'docker container inspect --format {{json .HostConfig}} axion-front',
    'docker rm -f axion-front-old',
    'docker rename axion-front axion-front-old',
    'docker stop -t 5 axion-front-old',
    `docker create --name axion-front --network axion-edge --restart unless-stopped ${LOGS} -p 0.0.0.0:5290:8080 -v ${cfg.frontDir}:/etc/nginx/conf.d:ro nginx:1.27-alpine`,
    'docker network connect axion-live axion-front',
    'docker start axion-front',
    'docker rm -f axion-front-old',
  ]);
  assert.deepEqual(f.sim.ctrs.get('axion-front')!.logOpts, { 'max-size': '10m', 'max-file': '3' });
  // with the limits in place nothing is recreated
  const again = switchSetup();
  await again.fx.switchTo('green');
  assert.equal(again.f.find('docker rename').length, 0);
});

test('front (F3): if the recreated front cannot start, the old one gets its name back and is started again', async () => {
  const cfg = tmpCfg();
  const sim = new DockerSim();
  const f = fakeHost((c) => (c.args.join(' ') === 'start axion-front' ? { code: 125, stderr: 'driver failed' } : undefined), sim);
  sim.add('axion-blue'); sim.add('axion-green');
  sim.add('axion-front', { ports: '{"8080/tcp":[{"HostIp":"0.0.0.0","HostPort":"5290"}]}', logOpts: {} });
  sim.health.set('axion-green', health({ commit: SHA }));
  await assert.rejects(makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' }).switchTo('green'), /driver failed/);
  const l = f.lines();
  assert.deepEqual(l.slice(l.indexOf('docker rename axion-front axion-front-old')), [
    'docker rename axion-front axion-front-old',
    'docker stop -t 5 axion-front-old',
    `docker create --name axion-front --network axion-edge --restart unless-stopped ${LOGS} -p 0.0.0.0:5290:8080 -v ${cfg.frontDir}:/etc/nginx/conf.d:ro nginx:1.27-alpine`,
    'docker network connect axion-live axion-front',
    'docker start axion-front',
    'docker rm -f axion-front',
    'docker rename axion-front-old axion-front',
    'docker start axion-front',
  ]);
  assert.equal(sim.ctrs.get('axion-blue')!.running, true, 'nothing retired');
});

test('front template (I6): one JSON access-log line per request on stdout, status first, the slot baked in, no query string', () => {
  const tpl = readFileSync(new URL('../front/nginx.conf.tpl', import.meta.url), 'utf8');
  const conf = renderFrontConf(tpl, 'axion-green');
  assert.match(conf, /log_format axion_guard escape=json '\{"status":\$status,"slot":"axion-green",/);
  assert.ok(conf.includes('access_log /dev/stdout axion_guard;'));
  assert.ok(conf.includes('"uri":"$uri"') && !conf.includes('$request_uri') && !conf.includes('$args'));
});

test('smoke (I6): the page and /api/v1/auth/hello (JSON) through the slot; either failing fails the smoke', async () => {
  const f = fakeHost();
  f.sim.add('axion-green');
  f.sim.health.set('axion-green', health({ commit: SHA }));
  const fx = makeEffects(srvCfg(), f.host, { frontPort: 5290, database: 'axion' });
  assert.deepEqual(await fx.smoke('green'), { ok: true, commit: SHA });
  assert.deepEqual(f.lines().slice(-3), [
    'docker exec axion-green curl -sf --max-time 5 http://127.0.0.1:4190/api/v1/health',
    'docker exec axion-green curl -sf --max-time 5 -o /dev/null http://127.0.0.1:4190/',
    'docker exec axion-green curl -sf --max-time 5 http://127.0.0.1:4190/api/v1/auth/hello',
  ]);
  f.sim.pages.set('http://127.0.0.1:4190/api/v1/auth/hello', '<html>not the API</html>');
  assert.deepEqual(await fx.smoke('green'), { ok: false, commit: SHA });
  assert.match(f.logs.at(-1)!, /auth\/hello is not JSON/);
  f.sim.pages.delete('http://127.0.0.1:4190/api/v1/auth/hello');
  assert.equal((await fx.smoke('green')).ok, false, 'an HTTP error (curl -f) fails it');
  const g = fakeHost((c) => (c.args.includes('-o') ? { code: 22 } : undefined));
  g.sim.add('axion-green');
  g.sim.health.set('axion-green', health({ commit: SHA }));
  assert.equal((await makeEffects(srvCfg(), g.host, { frontPort: 5290, database: 'axion' }).smoke('green')).ok, false, 'the page failing fails it');
  assert.equal(g.find('docker exec axion-green curl -sf --max-time 5 http://127.0.0.1:4190/api/v1/auth/hello').length, 0);
});

test('watch (I6): more than 5 5xx answers from the candidate in the front\'s access log since the switch fail; the old slot\'s do not count', async () => {
  const line = (status: number, slot = 'axion-green') => JSON.stringify({ status, slot, time: 't', upstream_status: '', request_time: 0.01, method: 'GET', uri: '/x' });
  const setup = (front: string, extra: Record<string, string> = {}) => {
    const f = fakeHost();
    f.sim.add('axion-green');
    f.sim.logs.set('axion-front', front);
    f.fetchAnswers.set('http://127.0.0.1:5290/api/v1/health', [good]);
    return { f, fx: makeEffects(srvCfg(extra), f.host, { frontPort: 5290, database: 'axion', sha: SHA }) };
  };
  const six = [500, 502, 503, 504, 599, 500].map((s) => line(s)).join('\n');
  const a = setup(`${six}\n${line(200)}\n`);
  const r = await a.fx.watch('green', 60_000);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /6 5xx answers from axion-green in the front's access log since the switch \(limit 5\)/);
  assert.equal(a.f.find('docker logs --since').at(-1)!.args.at(-1), 'axion-front');
  // five are tolerated; the retiring slot's, 4xx and non-JSON lines never count
  const b = setup([500, 502, 503, 504, 500].map((s) => line(s)).concat([line(502, 'axion-blue'), line(502, 'axion-blue'), line(404), line(499),
    '2026/11/26 12:00:00 [error] 29#29: *1 connect() failed', '{"level":50}']).join('\n'));
  assert.deepEqual(await b.fx.watch('green', 60_000), { ok: true });
  // configurable
  const c = setup(line(500), { AXION_GUARD_FRONT_5XX_LIMIT: '0' });
  assert.match((await c.fx.watch('green', 60_000)).reason!, /1 5xx answers .*limit 0/);
  assert.throws(() => srvCfg({ AXION_GUARD_FRONT_5XX_LIMIT: 'many' }), /AXION_GUARD_FRONT_5XX_LIMIT/);
});

test('switchTo with an expected commit (revert) refuses a slot reporting another commit before touching the front', async () => {
  const { f, fx } = switchSetup();
  await assert.rejects(fx.switchTo('green', BASE), /reports commit b{40}, expected a{40}/);
  assert.equal(f.find('docker exec axion-front').length, 0);
  assert.equal(f.find('docker stop').length, 0);
  await fx.switchTo('green', SHA);
  assert.equal(f.find('docker exec axion-front nginx -s reload').length, 1);
});

test('slotImage: the image a slot container was created from; null when missing', async () => {
  const f = fakeHost();
  f.sim.add('axion-blue', { running: false, image: `axion-app:${TAG}` });
  const fx = makeEffects(srvCfg(), f.host, { frontPort: 5290, database: 'axion' });
  assert.equal(await fx.slotImage('blue'), `axion-app:${TAG}`);
  assert.equal(await fx.slotImage('green'), null);
  assert.deepEqual(f.lines()[0], 'docker container inspect --format {{.Config.Image}} axion-blue');
});

test('Dockerfiles (I2): no stage that holds candidate files is built with a network; the checks run the Guard\'s script read-only', () => {
  const read = (f: string) => readFileSync(new URL(`../docker/${f}`, import.meta.url), 'utf8');
  /** stages as { name, lines } (instruction lines only, comments dropped) */
  const stages = (text: string) => {
    const out: { from: string; name: string; lines: string[] }[] = [];
    for (const raw of text.replace(/\\\n/g, ' ').split('\n')) {
      const l = raw.trim();
      if (l === '' || l.startsWith('#')) continue;
      const m = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i.exec(l);
      if (m) { out.push({ from: m[1], name: m[2] ?? '', lines: [] }); continue; }
      out.at(-1)?.lines.push(l);
    }
    return out;
  };
  // fast deploy: the image built with a network (deps.Dockerfile) copies only the lockfiles; the app image is FROM it and is one
  // stage, so no stage of the --network none build needs a network (nothing is rebuilt from a cache)
  const deps = stages(read('deps.Dockerfile'));
  assert.deepEqual(deps.map((s) => [s.from, s.name]), [['node:24-bookworm-slim', '']]);
  const depsCopies = deps[0].lines.filter((x) => /^(COPY|ADD)/i.test(x));
  assert.equal(depsCopies.length, 2);
  for (const l of depsCopies) assert.match(l, /^COPY (server|web)\/package\.json \1\/package-lock\.json \1\/$/);
  // the key inputs are exactly what it copies
  assert.deepEqual(depsCopies.flatMap((l) => l.split(' ').slice(1, 3)), [...DEPS_INPUTS]);
  const appStages = stages(read('app.Dockerfile'));
  assert.deepEqual(appStages.map((s) => [s.from, s.name]), [['${DEPS_IMAGE}', '']]);
  const app = [deps[0], appStages[0]];
  const browsers = stages(read('browsers.Dockerfile'));
  assert.deepEqual(browsers.map((s) => [s.from, s.name]), [['${DEPS_IMAGE}', '']]);
  assert.ok(!browsers[0].lines.some((l) => /^(COPY|ADD)/i.test(l)), 'the browser image (built with a network) has no candidate file');
  const checksStages = stages(read('checks.Dockerfile'));
  assert.deepEqual(checksStages.map((s) => [s.from, s.name]), [['${APP_IMAGE}', 'app'], ['${BROWSERS_IMAGE}', '']]);
  // S4-R33 I2: the web build names the protected config (vite would pick a sibling vite.config.js first); no npm
  const webBuild = 'RUN cd web && HOME=/tmp node node_modules/typescript/bin/tsc --noEmit -p . && HOME=/tmp node node_modules/vite/bin/vite.js build --config vite.config.ts';
  assert.ok(app[1].lines.includes('COPY . .') && app[1].lines.includes(webBuild));
  assert.ok(!app[1].lines.some((l) => /\bnpm run\b/.test(l)));
  assert.ok(!app[1].lines.some((l) => /^COPY --chown/.test(l)), '/app stays root-owned');
  // R31: the candidate's web build runs as the build-arg uid (the Guard's worker user), never as node (uid 1000)
  const userLines = [...app, ...browsers, ...checksStages].flatMap((s) => s.lines).filter((l) => /^USER /i.test(l));
  assert.ok(!userLines.some((l) => /\bnode\b|\b1000\b/.test(l)), userLines.join(' | '));
  const build = app[1].lines.indexOf(webBuild);
  assert.equal(app[1].lines.slice(0, build).filter((l) => /^USER /.test(l)).at(-1), 'USER ${AXION_BUILD_UID}:${AXION_BUILD_GID}');
  assert.ok(app[1].lines.includes('ARG AXION_BUILD_UID=65534') && !app[0].lines.some((l) => l.includes('AXION_BUILD')), 'declared after the deps stage only');
  const ws = stages(read('workshop.Dockerfile'));
  assert.deepEqual(ws.flatMap((s) => s.lines).filter((l) => /^USER /.test(l)), ['USER 65534:65534'], 'the Workshop image bakes no uid but nobody');
  const checks = [browsers[0], ...checksStages];
  assert.ok(checks[2].lines.includes('COPY . .'));
  assert.ok(checks[2].lines.some((l) => l.includes('ln -s /tmp/axion-checks/test.env server/.env')));
  assert.ok(checks[2].lines.includes('CMD ["bash", "/guard/run-checks.sh"]'));
  const script = readFileSync(new URL('../slot/run-checks.sh', import.meta.url), 'utf8');
  assert.ok(script.includes('APP=/app') && !script.includes('$(dirname "$0")'), 'run-checks.sh works from /guard (outside /app)');
  assert.ok(!/>\s*"\$APP\/server\/\.env"/.test(script), 'no write into /app');
  // no npm/npx in the judge: a candidate .npmrc (node-options) would preload code into it
  // every step call, the conditional ones too (step 4: the full-mode steps are inside `if full`, scripts mode adds two)
  const steps = script.split('\n').filter((l) => /^\s*(if .*; then )?step(_here)? /.test(l));
  assert.equal(steps.length, 7);
  for (const l of steps) assert.ok(!/\b(npm|npx)\b/.test(l), l);
  // S4-R33 I2: every vitest run of the checks names the protected config; so does api-e2e.sh's vite and the slot's preview
  const vitestRuns = script.split('\n').filter((l) => l.includes('node_modules/vitest/vitest.mjs run'));
  assert.equal(vitestRuns.length, 2);
  for (const l of vitestRuns) assert.ok(l.includes('vitest.mjs run --config vitest.config.ts '), l);
  const e2e = readFileSync(new URL('../../web/scripts/api-e2e.sh', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('vite/bin/vite.js'));
  assert.deepEqual(e2e.map((l) => /vite\.js --config vite\.config\.ts --host 127\.0\.0\.1 /.test(l)), [true]);
  const entry = readFileSync(new URL('../slot/entry.mjs', import.meta.url), 'utf8');
  assert.ok(entry.includes("'vite.js'), 'preview', '--config', 'vite.config.ts', '--host', '0.0.0.0', '--port', '4190', '--strictPort']"));
  assert.ok(script.includes('unset NODE_OPTIONS NODE_PATH'));
});

// ---- step 2 fix wave, ruling R31: no container runs as a uid that resolves to a login account ----

test('R31 resolveRunAs: a name via id -u/-g, or a numeric uid:gid; refused when the uid is 0 or resolves to a login shell', async () => {
  const { resolveRunAs, loginAccountProblem } = await import('./effects-util.ts');
  const passwd: Record<string, string> = { 1000: 'thomas:x:1000:1000:thomas,,,:/home/thomas:/bin/bash\n', 987: 'axion-ws:x:987:982::/nonexistent:/usr/sbin/nologin\n',
    101: 'messagebus:x:101:102::/nonexistent:/usr/sbin/nologin\n', 999: 'dnsmasq:x:999:65534:dnsmasq:/var/lib/misc:/bin/false\n' };
  const ids: Record<string, [string, string]> = { 'axion-ws': ['987', '982'], thomas: ['1000', '1000'] };
  const calls: string[] = [];
  const run = async (cmd: string, args: string[]) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'id') { const v = ids[args[1]]; return v ? { code: 0, stdout: `${args[0] === '-u' ? v[0] : v[1]}\n`, stderr: '' } : { code: 1, stdout: '', stderr: `id: '${args[1]}': no such user` }; }
    if (cmd === 'getent') { const l = passwd[args[1]]; return l ? { code: 0, stdout: l, stderr: '' } : { code: 2, stdout: '', stderr: '' }; }
    return { code: 99, stdout: '', stderr: '' };
  };
  assert.equal(await resolveRunAs(run, 'axion-ws'), '987:982');
  assert.deepEqual(calls, ['id -u axion-ws', 'id -g axion-ws', 'getent passwd 987']);
  assert.equal(await resolveRunAs(run, '64999:64999'), '64999:64999', 'a uid that does not resolve is fine');
  await assert.rejects(resolveRunAs(run, 'thomas'), /login shell \/bin\/bash/);
  await assert.rejects(resolveRunAs(run, '1000:1000'), /thomas/);
  await assert.rejects(resolveRunAs(run, '0:0'), /uid 0/);
  await assert.rejects(resolveRunAs(run, 'nobody-here'), /cannot look up/);
  assert.equal(await resolveRunAs(run, '999:999'), '999:999', '/bin/false is not a login shell');
  assert.equal(loginAccountProblem('5', { code: 3, stdout: '', stderr: '' })?.includes('getent'), true, 'a failing getent fails closed');
});

test('R31: the checks container runs as the worker user (axion-ws), never the image user node (uid 1000)', async () => {
  const cfg = tmpCfg();
  const f = fakeHost((c) => {
    if (c.cmd === 'id') return { stdout: c.args[0] === '-u' ? '987\n' : '982\n' };
    if (c.cmd === 'getent') return { code: 2 };
    if (c.args[0] === 'run' && c.args.includes(`axion-checks:${TAG}`)) {
      const out = c.args.find((x) => x.endsWith(':/out'))!.slice(0, -':/out'.length);
      writeFileSync(join(out, 'summary.json'), JSON.stringify({ passed: 4836, failed: 0, skipped: 36, seconds: 273, ok: true, steps: {} }));
      return { code: 0 };
    }
    return undefined;
  });
  await makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' }).checks(TAG, E2E);
  assert.ok(f.lines().includes('id -u axion-ws') && f.lines().includes('getent passwd 987'));
  const run = f.calls.find((c) => c.args.includes(`axion-checks:${TAG}`))!;
  assert.equal(run.args[run.args.indexOf('--user') + 1], '987:982');
  assert.equal(loadConfig({}).workerUser, 'axion-ws');
  assert.equal(loadConfig({ AXION_GUARD_WORKER_USER: '64999:64999' }).workerUser, '64999:64999');
  assert.throws(() => loadConfig({ AXION_GUARD_WORKER_USER: '--x' }), /AXION_GUARD_WORKER_USER/);
});

test('m2: the .dockerignore the Guard installs (the repo root\'s, copied into every build context) keeps evolve/bench/ out of every image', () => {
  const lines = readFileSync(new URL('../../.dockerignore', import.meta.url), 'utf8').split('\n').map((l) => l.trim());
  assert.ok(lines.includes('**/evolve/bench'), 'evolve/bench (the task set: requests, revert patches, judge files, the holdout) is ignored');
  assert.ok(!lines.some((l) => l.startsWith('!') && /evolve/.test(l)), 'and never taken back in by a ! line');
  // the build's context gets exactly this file: the Guard's installed copy next to its evolve/, which install.sh takes from the repo root
  assert.equal(loadConfig({}, '/srv/axion-evolve/guard/evolve').dockerignore, '/srv/axion-evolve/guard/.dockerignore');
  assert.match(readFileSync(new URL('../install.sh', import.meta.url), 'utf8'), /archive "\$SHA" evolve \.dockerignore/);
});

// ---- step 5 (S5-R8; rulings P1, P2, C5, D1, D2): `axion-guard test --tails`, the adapter ----

const T5 = { scripts: ['api-pass.mjs', 'api-fail.mjs'], serverTests: ['server/test/x-fail.test.ts', 'server/test/y-pass.test.ts'] };
const T5_SUMMARY = { mode: 'scripts', passed: 2, failed: 2, ok: false, steps: {}, missing: [], badNames: [], swept: true, tests: {
  'web/scripts/api-pass.mjs': { exit: 0, seconds: 1 }, 'web/scripts/api-fail.mjs': { exit: 1, seconds: 2 },
  'server/test/x-fail.test.ts': { exit: 1, seconds: 3 }, 'server/test/y-pass.test.ts': { exit: 0, seconds: 4 } } };
const LIVE_SECRET = 'live-anchor-key-0123456789abcdef';
const LIVE_DB_PW = 'LiveDbPassw0rd-xyz';
const SRV_LOG = (f: string) => join('server-logs', `${f.replaceAll('/', '%')}.log`);
/** the checks container: `plant(out, pw)` writes into /out what the code under test left there; the result line is T5_SUMMARY */
function tailFx(plant: (out: string, pw: string) => void, o: { env?: string | null; summary?: unknown } = {}) {
  const cfg = tmpCfg();
  if (o.env === null) rmSync(cfg.liveEnvFile);
  else writeFileSync(cfg.liveEnvFile, o.env ?? `# live\nDATABASE_URL=postgresql://axion:${LIVE_DB_PW}@/axion?host=/var/run/postgresql\nAUDIT_ANCHOR_KEY=${LIVE_SECRET}\nPORT=4190\n`);
  let outDir = '';
  const f = fakeHost((c) => {
    const a = c.args;
    if (c.cmd === 'id') return idUser(c);
    if (a[0] === 'run' && a.includes(`axion-checks:${TAG}`)) {
      outDir = a.find((x) => x.endsWith(':/out'))!.slice(0, -':/out'.length);
      const pw = /^postgresql:\/\/postgres:([^@]+)@/.exec(c.env!.TEST_DATABASE_URL)![1];
      plant(outDir, pw);
      return { code: 1, stdout: `== summary\nAXION-CHECKS-RESULT ${JSON.stringify(o.summary ?? T5_SUMMARY)}\n` };
    }
    return undefined;
  });
  const fx = makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' });
  return { f, fx, out: () => outDir };
}
const logAt = (out: string, rel: string, text: string) => { mkdirSync(join(out, rel, '..'), { recursive: true }); writeFileSync(join(out, rel), text); };
const plantAll = (out: string, pw: string) => {
  logAt(out, 'e2e/api-pass/run.log', 'pass log\n');
  logAt(out, 'e2e/api-fail/run.log', `step 1 ok\nPOST /api/v1/x answered 500 (expected 403)\nconnected with postgresql://postgres:${pw}@db/axion_e2e\n`);
  logAt(out, SRV_LOG('server/test/x-fail.test.ts'), `AssertionError: expected 200 to be 401\nanchor ${LIVE_SECRET} and ${Buffer.from(LIVE_SECRET).toString('hex')}\npw ${pw}\nlive ${LIVE_DB_PW}\n`);
  logAt(out, SRV_LOG('server/test/y-pass.test.ts'), 'pass log\n');
};

test('checks --tails (step 5): tail only on failing files, from each file\'s own log, redacted with the run\'s password and the live env values; /out still removed', async () => {
  const { f, fx, out } = tailFx(plantAll);
  const r = await fx.testChecks(TAG, T5, { tails: true });
  assert.deepEqual(r.results.map((x) => [x.file, x.pass, x.tail !== undefined]), [
    ['web/scripts/api-pass.mjs', true, false], ['web/scripts/api-fail.mjs', false, true],
    ['server/test/x-fail.test.ts', false, true], ['server/test/y-pass.test.ts', true, false]]);
  const [, b, x] = r.results;
  assert.equal(b.tail, '[untrusted output] step 1 ok\nPOST /api/v1/x answered 500 (expected 403)\nconnected with postgresql://[redacted]@db/axion_e2e');
  assert.equal(x.tail, '[untrusted output] AssertionError: expected 200 to be 401\nanchor [redacted] and [redacted]\npw [redacted]\nlive [redacted]');
  const pw = f.calls.find((c) => c.env?.POSTGRES_PASSWORD)!.env!.POSTGRES_PASSWORD;
  for (const t of [b.tail!, x.tail!]) for (const sec of [pw, LIVE_SECRET, LIVE_DB_PW]) assert.ok(!t.includes(sec));
  assert.ok(!existsSync(out()), '/out is removed after the tails were read');
  // review minor 1: only a --tails run asks run-checks.sh for the per-file logs (the value in env only)
  const run = f.calls.find((c) => c.args.includes(`axion-checks:${TAG}`))!;
  assert.deepEqual(run.args.slice(run.args.indexOf('AXION_SERVER_TESTS') + 1, run.args.indexOf('AXION_SERVER_TESTS') + 3), ['-e', 'AXION_CHECKS_TAILS']);
  assert.equal(run.env?.AXION_CHECKS_TAILS, '1');
  assert.deepEqual(f.lines().slice(-2), [`docker image rm axion-checks:${TAG}`, `docker image rm axion-app:${TAG}`]);
  // without {tails}: no tail, and nothing about tails is even looked at (the missing live env file is never noticed)
  const n = tailFx(plantAll, { env: null });
  const plain = await n.fx.testChecks(TAG, T5);
  assert.ok(plain.results.every((y) => !('tail' in y)));
  assert.deepEqual(plain.results.map((y) => y.pass), [true, false, false, true]);
  const plainRun = n.f.calls.find((c) => c.args.includes(`axion-checks:${TAG}`))!;
  assert.ok(!plainRun.args.includes('AXION_CHECKS_TAILS') && plainRun.env?.AXION_CHECKS_TAILS === undefined, 'no log request without --tails');
  assert.ok(!n.f.logs.some((l) => l.includes('tails')));
  // C5 fail closed: with {tails} but no readable live env file, no tail (and a log line), the results unchanged
  const m = tailFx(plantAll, { env: null });
  const closed = await m.fx.testChecks(TAG, T5, { tails: true });
  assert.ok(closed.results.every((y) => !('tail' in y)));
  assert.ok(m.f.logs.some((l) => /no failure tails .*ENOENT/.test(l)));
});

test('a forged log cannot change pass (checks adapter): a failing file\'s log that prints an all-passed result line stays failed; a passing file\'s log that says FAILED stays passed', async () => {
  const forged = `AXION-CHECKS-RESULT ${JSON.stringify({ ...T5_SUMMARY, tests: Object.fromEntries(Object.keys(T5_SUMMARY.tests).map((k) => [k, { exit: 0, seconds: 1 }])) })}`;
  const { fx } = tailFx((out) => {
    logAt(out, 'e2e/api-fail/run.log', `${forged}\nall 4 files passed\n`);
    logAt(out, 'e2e/api-pass/run.log', 'FAILED browser script api-pass.mjs (exit 1)\n');
    logAt(out, 'summary.json', JSON.stringify({ ok: true, passed: 4 }));
  });
  const r = await fx.testChecks(TAG, T5, { tails: true });
  assert.deepEqual(r.results.map((x) => x.pass), [true, false, false, true]);
  assert.ok(r.results[1].tail!.includes('AXION-CHECKS-RESULT'), 'the forged line is only text in the tail');
  assert.equal(r.results[0].tail, undefined);
});

test('checks --tails (D1): a symlinked log or directory, a FIFO, a hard link or a directory as the log: no tail, never an error, pass unchanged; a huge log is read from its end only', async () => {
  const marker = tmp('guard-marker-');
  writeFileSync(join(marker, 'run.log'), 'MARKER host file content\n');
  writeFileSync(join(marker, 'secret.env'), 'MARKER host secret\n');
  const cases: [string, (out: string) => void][] = [
    ['a symlinked log', (out) => { mkdirSync(join(out, 'e2e', 'api-fail'), { recursive: true }); symlinkSync(join(marker, 'secret.env'), join(out, 'e2e', 'api-fail', 'run.log')); }],
    ['a symlinked e2e/<name>', (out) => { mkdirSync(join(out, 'e2e'), { recursive: true }); symlinkSync(marker, join(out, 'e2e', 'api-fail')); }],
    ['a symlinked e2e', (out) => { mkdirSync(join(marker, 'api-fail'), { recursive: true }); writeFileSync(join(marker, 'api-fail', 'run.log'), 'MARKER via e2e\n'); symlinkSync(marker, join(out, 'e2e')); }],
    ['a relative symlink', (out) => { mkdirSync(join(out, 'e2e', 'api-fail'), { recursive: true }); symlinkSync('../../../../../../../../..' + join(marker, 'run.log'), join(out, 'e2e', 'api-fail', 'run.log')); }],
    ['a hard link', (out) => { mkdirSync(join(out, 'e2e', 'api-fail'), { recursive: true }); linkSync(join(marker, 'run.log'), join(out, 'e2e', 'api-fail', 'run.log')); }],
    ['a directory', (out) => { mkdirSync(join(out, 'e2e', 'api-fail', 'run.log'), { recursive: true }); }],
    ['a FIFO', (out) => { mkdirSync(join(out, 'e2e', 'api-fail'), { recursive: true }); assert.equal(spawnSync('mkfifo', [join(out, 'e2e', 'api-fail', 'run.log')]).status, 0); }],
    ['nothing', () => {}],
  ];
  for (const [what, plant] of cases) {
    const { fx } = tailFx((out, pw) => { plant(out); logAt(out, SRV_LOG('server/test/x-fail.test.ts'), `server says ${pw}\n`); });
    const r = await fx.testChecks(TAG, T5, { tails: true });
    assert.deepEqual(r.results.map((x) => x.pass), [true, false, false, true], what);
    assert.equal(r.results[1].tail, undefined, what);
    assert.equal(r.results[2].tail, '[untrusted output] server says [redacted]', `${what}: the other file's tail is still read`);
    assert.ok(!JSON.stringify(r.results).includes('MARKER'), what);
  }
  // the hard-linked host file is untouched (the Guard only reads)
  assert.equal(readFileSync(join(marker, 'run.log'), 'utf8'), 'MARKER host file content\n');
  // a huge (sparse, 3 GB) log: only its end is read
  const { fx } = tailFx((out) => {
    const file = join(out, 'e2e', 'api-fail', 'run.log');
    logAt(out, 'e2e/api-fail/run.log', 'head of the log\n');
    truncateSync(file, 3 * 1024 ** 3);
    appendFileSync(file, `\n${'a log line\n'.repeat(300)}the very end\n`);
  });
  const big = await fx.testChecks(TAG, T5, { tails: true });
  assert.ok(big.results[1].tail!.endsWith('a log line\nthe very end') && big.results[1].tail!.length <= 2000);
  assert.ok(!big.results[1].tail!.includes('head of the log'));
});

test('readLogTail (D1): the last bytes only, `cut` when the read did not start at the first byte; bad parts refused', async () => {
  const { readLogTail } = await import('./effects-util.ts');
  const d = tmp('guard-tail-');
  mkdirSync(join(d, 'a'));
  writeFileSync(join(d, 'a', 'f.log'), '0123456789');
  assert.deepEqual(await readLogTail(d, ['a', 'f.log'], 4), { text: '6789', cut: true });
  assert.deepEqual(await readLogTail(d, ['a', 'f.log'], 100), { text: '0123456789', cut: false });
  for (const parts of [[], ['..', 'x'], ['a/f.log'], ['a', '.'], ['a', ''], ['a', 'missing.log']]) assert.equal(await readLogTail(d, parts, 4), null, JSON.stringify(parts));
  assert.equal(await readLogTail(d, ['a', 'f.log'], 0), null);
  // the root itself may be reached through a link (it is the Guard's own); below it, no link is followed
  const viaLink = join(tmp('guard-tail-link-'), 'root');
  symlinkSync(d, viaLink);
  assert.deepEqual(await readLogTail(viaLink, ['a', 'f.log'], 3), { text: '789', cut: true });
});

test('envSecretValues (C5): every value of the live env file, plus a URL\'s user:password and password', async () => {
  const { envSecretValues } = await import('./effects-util.ts');
  const v = envSecretValues('# c\nA=1\nexport B="quoted value"\nDATABASE_URL=postgresql://axion:p%40ss@/axion\n\nEMPTY=\nX\n');
  assert.deepEqual(v, ['1', 'quoted value', 'postgresql://axion:p%40ss@/axion', 'p%40ss', 'axion:p%40ss', 'p@ss']);
  // a password with an unencoded '@', on a host: both readings; no password, or a URL without userinfo: the value only
  assert.deepEqual(envSecretValues('U=redis://u:a@b@host:1/0'), ['redis://u:a@b@host:1/0', 'a', 'u:a', 'a@b', 'u:a@b']);
  assert.deepEqual(envSecretValues('U=https://user@host/x\nV=https://host/?q=a:b@c'), ['https://user@host/x', 'https://host/?q=a:b@c']);
});

test('readLogTail (review minor 5): a swap after the lstat is caught by the inode check, a directory swapped for a link by the /proc/self/fd check', async () => {
  const { readLogTail } = await import('./effects-util.ts');
  const { renameSync } = await import('node:fs');
  const d = tmp('guard-swap-');
  mkdirSync(join(d, 'a'));
  writeFileSync(join(d, 'a', 'f.log'), 'the log\n');
  writeFileSync(join(d, 'other'), 'MARKER another file\n');
  assert.deepEqual(await readLogTail(d, ['a', 'f.log'], 100), { text: 'the log\n', cut: false }, 'unswapped');
  // the leaf replaced by another regular file (one link) between lstat and open: only the inode differs
  assert.equal(await readLogTail(d, ['a', 'f.log'], 100, { afterLstat: () => renameSync(join(d, 'other'), join(d, 'a', 'f.log')) }), null);
  // the directory moved away and a link to it put in its place: the same inode, one link, but reached through a link
  writeFileSync(join(d, 'a', 'g.log'), 'MARKER through a link\n');
  assert.equal(await readLogTail(d, ['a', 'g.log'], 100, { afterLstat: () => { renameSync(join(d, 'a'), join(d, 'b')); symlinkSync(join(d, 'b'), join(d, 'a')); } }), null);
  assert.equal(readFileSync(join(d, 'a', 'g.log'), 'utf8'), 'MARKER through a link\n', 'the file was reachable: only the fd path check refused it');
});

test('sweep removes measure leftovers and disconnects the egress first', async () => {
  const cfg = tmpCfg();
  const f = fakeHost((c) => {
    const a = c.args.join(' ');
    if (a === 'ps -a --format {{.Names}}') {
      return { stdout: ['axion-measure-0a1b2c3d-pgb', 'axion-measure-0a1b2c3d-appc', 'axion-measure-0a1b2c3d-jour', 'axion-measure-0a1b2c3d-pers',
        'axion-measure-0a1b2c3d-hash', 'axion-measure-0a1b2c3d-pgc', 'axion-measure-0a1b2c3d-appb', 'axion-measure-0a1b2c3d', 'axion-measure-0a1b2c3d-run',
        'axion-measure-zzzzzzzz-pgb', 'axion-trial-measure-0a1b2c3d-pgb', 'axion-egress', 'axion-blue'].join('\n') + '\n' };
    }
    if (a === 'network ls --format {{.Name}}') return { stdout: 'axion-live\naxion-edge\naxion-measure-0a1b2c3d-nb\naxion-measure-0a1b2c3d-nc\naxion-checks-0a1b2c3d\naxion-measure-0a1b2c3d-nx\n' };
    return undefined;
  });
  const removed = await makeEffects(cfg, f.host, { frontPort: 5290, database: 'axion' }).sweepLeftovers();
  assert.deepEqual(f.lines(), [
    'docker ps -a --format {{.Names}}',
    'docker rm -f -v axion-measure-0a1b2c3d-pgb axion-measure-0a1b2c3d-appc axion-measure-0a1b2c3d-jour axion-measure-0a1b2c3d-pers axion-measure-0a1b2c3d-hash axion-measure-0a1b2c3d-pgc axion-measure-0a1b2c3d-appb',
    'docker network ls --format {{.Name}}',
    // invariant 8: the shared egress leaves only the measure networks, before they go (a network with an endpoint cannot be removed)
    'docker network disconnect -f axion-measure-0a1b2c3d-nb axion-egress',
    'docker network disconnect -f axion-measure-0a1b2c3d-nc axion-egress',
    'docker network rm axion-measure-0a1b2c3d-nb axion-measure-0a1b2c3d-nc axion-checks-0a1b2c3d',
    'docker volume ls --format {{.Name}}',
  ]);
  assert.equal(removed.length, 10);
  // the egress name comes from the configured egress URL (an axion name; anything else is refused by loadConfig)
  assert.equal(cfg.egressName, 'axion-egress');
  assert.equal(loadConfig({ AXION_GUARD_EGRESS: 'http://axion-trial-egress:3128' }).egressName, 'axion-trial-egress');
  for (const bad of ['http://egress:3128', 'http://axion-egress.local:3128', 'http://10.0.0.1:3128']) {
    assert.throws(() => loadConfig({ AXION_GUARD_EGRESS: bad }), /AXION_GUARD_EGRESS/, bad);
  }
});

test('config (step 6): measure timeouts and the measure names', () => {
  const c = loadConfig({});
  assert.deepEqual([c.measureTimeoutMs, c.journeysTimeoutMs, c.personasTimeoutMs, c.restoreTimeoutMs], [45 * 60_000, 20 * 60_000, 30 * 60_000, 15 * 60_000]);
  const m = names(c).measure('0a1b2c3d');
  assert.deepEqual(m, { id: 'axion-measure-0a1b2c3d', nb: 'axion-measure-0a1b2c3d-nb', nc: 'axion-measure-0a1b2c3d-nc', pgb: 'axion-measure-0a1b2c3d-pgb',
    pgc: 'axion-measure-0a1b2c3d-pgc', appb: 'axion-measure-0a1b2c3d-appb', appc: 'axion-measure-0a1b2c3d-appc', hash: 'axion-measure-0a1b2c3d-hash',
    jour: 'axion-measure-0a1b2c3d-jour', pers: 'axion-measure-0a1b2c3d-pers' });
  assert.throws(() => names(c).measure('0A1B2C3D'));
  assert.throws(() => names(c).measure('../x'));
});
