// Step 6 (Task 1): the Docker side of `axion-guard measure` (effects-measure.ts) on the fake host (R13: no real Docker; argv
// pinned like effects.test.ts). Every Security invariant 1-9 of the step 6 plan has its own test below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from './config.ts';
import type { GuardConfig } from './config.ts';
import { makeEffects } from './effects.ts';
import { main } from './cli.ts';
import { fakeHost, health } from './testing.ts';
import type { Call } from './testing.ts';
import type { HistoryEntry } from './deploy.ts';
import type { GuardState } from './state.ts';
import { JOURNEYS_RESULT_MARK, MEASURE_BOUNDS, PERSONAS_RESULT_MARK, roundOrder } from './measure-types.ts';
import type { JourneyRun, PersonaTranscript, Side } from './measure-types.ts';
import { ACCOUNTS, FACTS_SQL, HASH_JS, runMeasure, STAMP_SQL } from './measure.ts';
import { depsCacheKeyOf, browsersCacheKeyOf, DEPS_INPUTS } from './effects-docker.ts';

const CAND = 'c'.repeat(40);
const BASE = 'b'.repeat(40);
const CAND_IMG = 'cccccccccccc-20261201T100000Z';
const BASE_IMG = 'bbbbbbbbbbbb-20261130T100000Z';
const I = 'axion-measure-00000001';
const LOG = ['--log-opt', 'max-size=10m', '--log-opt', 'max-file=3'];
const ISO = ['--internal', '-o', 'com.docker.network.bridge.inhibit_ipv4=true'];
const DEPS = 'axion-build:deps-0123456789abcdef';
const BROWSERS = 'axion-build:browsers-fedcba9876543210';
const HASH = `$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(22)}$${'B'.repeat(43)}`;
const LIVE_DB = 'postgresql://axion:live-db-pass-777@127.0.0.1:5432/axion';
const TOKEN = 'sk-ant-oat01-LIVE-TOKEN-VALUE-abcdef';
const LIVE_ENV = `DATABASE_URL=${LIVE_DB}\nAUDIT_ANCHOR_KEY=anchor-key-secret-1\nCHAT_MODEL=claude-2\nCLAUDE_CODE_OAUTH_TOKEN2=${TOKEN}\nCLOUD_MODEL2=claude-opus-5-5\n`;
const NAMES = ['sign-in', 'missions'];
const PERSONAS = ACCOUNTS.map((a) => a.persona);
const FACTS = { missionsByStatus: { running: 2, completed: 5 }, agents: 7, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [{ title: 'Ship the Q4 plan', shared: true }], pendingApprovals: 1 };
const WORKER = '996:995';
const AXION = '998:997';

type World = {
  personas?: boolean; chatOnly?: boolean; aa?: boolean; liveEnv?: string | null; noBaseImage?: boolean;
  journeys?: (c: Call) => { code?: number; stdout?: string; stderr?: string };
  personasOut?: (c: Call) => { code?: number; stdout?: string; stderr?: string };
  caused?: Partial<Record<'pgb' | 'pgc', number>>; asked?: number;
  health?: Partial<Record<'appb' | 'appc', string | null>>;
  /** the fact sheet each pg answers (S6-P8: only the base copy's may be used) */
  factsOf?: Partial<Record<'pgb' | 'pgc', unknown>>;
  manifest?: unknown | null; restoredCounts?: Record<string, number>;
};

const run = (round: number, side: Side, journey: string, o: Partial<JourneyRun> = {}): JourneyRun =>
  ({ round, side, journey, ok: true, readyMs: 900, failedRequests: 0, consoleErrors: [], ...o });
const allRuns = (o: (r: JourneyRun) => Partial<JourneyRun> = () => ({})) => roundOrder().flatMap((sides, i) => sides.flatMap((side) => NAMES.map((j) => {
  const r = run(i + 1, side, j);
  return { ...r, ...o(r) };
})));
const jOut = (runs = allRuns()) => ({ stdout: `launching chromium\n${JOURNEYS_RESULT_MARK}${JSON.stringify({ v: 1, runs })}\n` });
const TURNS = (p: string) => [1, 2, 3].map((t) => `${p} question ${t}?`);
const transcript = (persona: string, answer = 'an answer', why = 'grounded'): PersonaTranscript => ({
  persona, judgeError: null,
  answers: TURNS(persona).map((q, i) => ({ turn: (i + 1) as 1 | 2 | 3, question: q, answer, ms: 1500, failed: false, score: 4, why })),
});
const pOut = (sides: Side[], answer?: string, why?: string) => ({
  stdout: `${PERSONAS_RESULT_MARK}${JSON.stringify({ v: 1, questions: Object.fromEntries(PERSONAS.map((p) => [p, TURNS(p)])),
    sides: Object.fromEntries(sides.map((s) => [s, { personas: PERSONAS.map((p) => transcript(p, answer, why)) }])) })}\n`,
});

function world(o: World = {}) {
  const root = mkdtempSync(join(tmpdir(), 'axion-t6-measure-'));
  // the Guard's installed evolve/ (trusted): the two cached-image Dockerfiles and the outcomes scripts
  const evolve = join(mkdtempSync(join(tmpdir(), 'axion-t6-guard-')), 'evolve');
  mkdirSync(join(evolve, 'docker'), { recursive: true });
  mkdirSync(join(evolve, 'outcomes'), { recursive: true });
  writeFileSync(join(evolve, 'docker', 'deps.Dockerfile'), 'FROM node\n');
  writeFileSync(join(evolve, 'docker', 'browsers.Dockerfile'), 'FROM deps\n');
  writeFileSync(join(evolve, 'outcomes', 'journeys.mjs'), '// journeys\n');
  writeFileSync(join(evolve, 'outcomes', 'journey-contract.json'), JSON.stringify({ version: 1, journeys: [
    { name: 'sign-in', route: '/missions', ready: 'missions-list' }, { name: 'missions', route: '/missions', ready: 'missions-list', open: 'mission-row', then: 'mission-overview' }] }));
  writeFileSync(join(evolve, 'outcomes', 'personas.mjs'), '// personas\n');
  writeFileSync(join(evolve, 'outcomes', 'personas.json'), '{}\n');
  writeFileSync(join(evolve, 'outcomes', 'judge.md'), '# rubric\n');
  mkdirSync(join(root, 'secrets'));
  if (o.liveEnv !== null) writeFileSync(join(root, 'secrets', 'live.env'), o.liveEnv ?? LIVE_ENV);
  mkdirSync(join(root, 'backups'));
  const dump = join(root, 'backups', 'axion-20261201T090000Z.dump');
  writeFileSync(dump, 'PGDMP', { mode: 0o600 });
  if (o.manifest !== null) writeFileSync(dump.replace(/\.dump$/, '.json'), JSON.stringify(o.manifest ?? { createdAt: 'x', counts: { missions: 7, users: 3 } }));
  const cfg: GuardConfig = loadConfig({ AXION_GUARD_ROOT: root }, evolve);
  const state: GuardState = o.aa
    ? { active: 'green', activeImage: CAND_IMG, activeSha: CAND, previousImage: BASE_IMG, previousSha: BASE }
    : { active: 'green', activeImage: CAND_IMG, activeSha: CAND, previousImage: BASE_IMG, previousSha: BASE };
  writeFileSync(join(root, 'state.json'), JSON.stringify(state));
  const historyText = `${JSON.stringify({ at: 'x', sha: CAND, step: 'backup', event: 'end', ok: true, detail: dump })}\n`;
  writeFileSync(join(root, 'history.jsonl'), historyText);
  const sqlOf = (args: string[]) => args[args.length - 1];
  const f = fakeHost((c) => {
    const a = c.args;
    if (c.cmd === 'id') return { stdout: a[1] === 'axion-ws' ? (a[0] === '-u' ? '996\n' : '995\n') : (a[0] === '-u' ? '998\n' : '997\n') };
    if (c.cmd === 'git') return { code: 128, stderr: 'fatal: path does not exist' };
    if (a[0] === 'run' && a.includes(`${I}-hash`)) return { stdout: `${HASH}\n` };
    if (a[0] === 'start' && a.at(-1) === `${I}-jour`) return o.journeys ? o.journeys(c) : jOut();
    if (a[0] === 'start' && a.at(-1) === `${I}-pers`) return o.personasOut ? o.personasOut(c) : pOut(o.chatOnly ? ['cand'] : ['base', 'cand']);
    return undefined;
  });
  f.sim.images = [`axion-app:${CAND_IMG}`, ...(o.noBaseImage ? [] : [`axion-app:${BASE_IMG}`]), DEPS, 'axion-build:deps-1111111111111111', BROWSERS];
  f.sim.add('axion-egress', { networks: ['axion-edge', 'axion-live'], image: 'node:24-bookworm-slim' });
  f.sim.add('axion-green', { networks: ['axion-live'], image: `axion-app:${CAND_IMG}` });
  f.sim.add('axion-front', { networks: ['axion-edge', 'axion-live'], image: 'nginx' });
  const commitOf = { appb: o.aa ? CAND : BASE, appc: CAND };
  for (const k of ['appb', 'appc'] as const) {
    const h = o.health?.[k];
    if (h !== null) f.sim.health.set(`${I}-${k}`, h ?? health({ commit: commitOf[k] }));
  }
  f.sim.pg = (ctr, args) => {
    const pg = ctr.endsWith('-pgb') ? 'pgb' : 'pgc';
    if (args[0] === 'pg_restore') return {};
    const sql = sqlOf(args);
    if (sql === FACTS_SQL) return { stdout: `${JSON.stringify(o.factsOf?.[pg] ?? FACTS)}\n` };
    if (sql.startsWith('select json_build_object(\'missions\'') || sql.includes('(select count(*) from missions)')) {
      return { stdout: `${JSON.stringify(o.restoredCounts ?? { missions: 7, users: 3 })}\n` };
    }
    if (sql.includes('max(id)')) return { stdout: '41\n' };
    if (sql.includes("author_kind = 'agent'")) return { stdout: `${o.caused?.[pg] ?? 9}\n` };
    if (sql.includes("author_kind = 'human'")) return { stdout: `${o.asked ?? 9}\n` };
    return {};
  };
  const ctx = { frontPort: 5290, database: 'axion' };
  const req = { cand: CAND, base: o.chatOnly ? null : o.aa ? CAND : BASE, personas: o.personas === true && !o.chatOnly, chatOnly: o.chatOnly === true, state, historyText, now: f.host.now() };
  const history = (): HistoryEntry[] => readFileSync(cfg.historyFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as HistoryEntry).filter((e) => e.step === 'measure');
  return {
    cfg, f, req, dump, root, evolve, history,
    run: (opts: { timeoutMs?: number } = {}) => runMeasure(makeEffects(cfg, f.host, ctx).measure(), req, opts),
    docker: () => f.calls.filter((c) => c.cmd === 'docker'),
    lines: () => f.lines().filter((l) => l.startsWith('docker ')),
  };
}

const ofRun = (c: Call) => c.args.some((x) => x.startsWith(I));
const appRuns = (calls: Call[]) => calls.filter((c) => c.args[0] === 'run' && c.args.some((x) => x.startsWith('axion-app:')));
const execSql = (calls: Call[], sql: string) => calls.filter((c) => c.args[0] === 'exec' && c.args.at(-1) === sql);

test('a base image that is not kept is error \'image\' (nothing started)', async () => {
  const w = world({ noBaseImage: true });
  const r = await w.run();
  assert.equal(!r.ok && r.failedStep, 'image');
  assert.match(!r.ok ? r.reason : '', /base image .* not kept/);
  assert.deepEqual(w.lines(), [`docker image inspect --format {{.Id}} axion-app:${CAND_IMG}`, `docker image inspect --format {{.Id}} axion-app:${BASE_IMG}`]);
  assert.deepEqual(w.history().map((e) => [e.event, e.ok, e.failedStep]), [['start', undefined, undefined], ['end', false, 'image']]);
});

test('A/A: base == cand uses one image, both copies migrate', async () => {
  const w = world({ aa: true });
  const r = await w.run();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(w.lines().filter((l) => l.startsWith('docker image inspect --format {{.Id}} axion-app:')).length, 1);
  const apps = appRuns(w.docker());
  assert.deepEqual(apps.map((c) => [c.args[c.args.indexOf('--name') + 1], c.args.find((x) => x.startsWith('axion-app:')), c.args.find((x) => x.startsWith('AXION_MIGRATE_ON_START='))]),
    [[`${I}-appb`, `axion-app:${CAND_IMG}`, 'AXION_MIGRATE_ON_START=1'], [`${I}-appc`, `axion-app:${CAND_IMG}`, 'AXION_MIGRATE_ON_START=1']]);
  // a different base boots without migrating (S6-P7)
  const d = world();
  await d.run();
  assert.deepEqual(appRuns(d.docker()).map((c) => c.args.find((x) => x.startsWith('AXION_MIGRATE_ON_START='))), ['AXION_MIGRATE_ON_START=0', 'AXION_MIGRATE_ON_START=1']);
});

test('the dump is the candidate\'s backup line; a path outside backups, a symlink or a non-.dump is refused', async () => {
  const w = world();
  assert.equal((await w.run()).ok, true);
  const pgs = w.docker().filter((c) => c.args[0] === 'run' && c.args.includes('postgres:16-alpine'));
  assert.deepEqual(pgs.map((c) => c.args), ['b', 'c'].map((s) => ['run', '-d', '--name', `${I}-pg${s}`, '--network', `${I}-n${s}`, ...LOG,
    '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=axion', '-v', `${w.dump}:/guard/backup.dump:ro`, 'postgres:16-alpine']));
  // a symlinked dump, a symlinked parent, a directory: refused before anything starts
  const cases: [string, (x: ReturnType<typeof world>) => string][] = [
    ['symlink', (x) => { const p = join(x.root, 'backups', 'axion-20261201T100000Z.dump'); symlinkSync('/etc/hostname', p); return p; }],
    ['directory', (x) => { const p = join(x.root, 'backups', 'axion-20261201T100000Z.dump'); mkdirSync(p); return p; }],
    ['missing', (x) => join(x.root, 'backups', 'axion-20261201T100000Z.dump')],
    ['a colon (S6-P13 allows it; a -v spec does not)', (x) => { const p = join(x.root, 'backups', 'axion-2026:ro.dump'); writeFileSync(p, 'PGDMP'); return p; }],
  ];
  for (const [why, make] of cases) {
    const x = world();
    const p = make(x);
    const r = await runMeasure(makeEffects(x.cfg, x.f.host, { frontPort: 5290, database: 'axion' }).measure(),
      { ...x.req, historyText: JSON.stringify({ at: 'x', sha: CAND, step: 'backup', event: 'end', ok: true, detail: p }) });
    assert.equal(!r.ok && r.failedStep, 'backup', why);
    assert.ok(!x.lines().some((l) => / (run|create|network create) /.test(l)), why);
  }
  // a symlink among the parents of the backups dir
  const y = world();
  const linked = join(mkdtempSync(join(tmpdir(), 'axion-t6-link-')), 'root');
  symlinkSync(y.root, linked);
  const cfg = loadConfig({ AXION_GUARD_ROOT: linked }, y.evolve);
  const r = await runMeasure(makeEffects(cfg, y.f.host, { frontPort: 5290, database: 'axion' }).measure(),
    { ...y.req, historyText: JSON.stringify({ at: 'x', sha: CAND, step: 'backup', event: 'end', ok: true, detail: join(linked, 'backups', 'axion-20261201T090000Z.dump') }) });
  assert.equal(!r.ok && r.failedStep, 'backup');
});

test('restore and accounts run only in the measure pgs', async () => {
  const w = world({ personas: true });
  assert.equal((await w.run()).ok, true);
  const calls = w.f.calls;
  assert.ok(!calls.some((c) => c.cmd !== 'docker' && /psql|pg_restore/.test(c.cmd)), 'the host never runs psql or pg_restore itself');
  const sql = calls.filter((c) => c.args.includes('psql') || c.args.includes('pg_restore'));
  assert.ok(sql.length > 0);
  for (const c of sql) {
    assert.equal(c.args[0], 'exec');
    const ctr = c.args[1] === '-u' ? c.args[3] : c.args[1];
    assert.match(ctr, /^axion-measure-00000001-pg[bc]$/, c.args.join(' '));
  }
  for (const s of ['b', 'c']) {
    const pg = `${I}-pg${s}`;
    assert.ok(w.lines().includes(`docker exec ${pg} psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d axion -c drop schema if exists public cascade; create schema public;`));
    assert.ok(w.lines().includes(`docker exec -u root ${pg} pg_restore --no-owner --no-acl -U postgres -d axion /guard/backup.dump`));
    const acc = calls.filter((c) => c.args[1] === pg && c.args.at(-1)!.startsWith('begin;'));
    assert.equal(acc.length, 1, `accounts in ${pg}`);
    for (const a of ACCOUNTS) assert.ok(acc[0].args.at(-1)!.includes(`'${a.id}'`));
    assert.ok(acc[0].args.at(-1)!.includes(HASH));
  }
  // the hash container: no network, the deps image, the password in its env only
  const hash = calls.find((c) => c.args.includes(`${I}-hash`))!;
  assert.deepEqual(hash.args, ['run', '--rm', '--name', `${I}-hash`, '--network', 'none', ...LOG, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--user', WORKER, '-e', 'AXION_MEASURE_PW', DEPS, 'node', '-e', HASH_JS]);
  assert.match(hash.env!.AXION_MEASURE_PW, /^[0-9a-f]{48}$/);
  assert.ok(!calls.some((c) => c.args.join(' ').includes(hash.env!.AXION_MEASURE_PW)), 'the sandbox password is never in argv');
  // a restore whose counts differ from the manifest is error restore; a failing pg_restore too
  const bad = world({ restoredCounts: { missions: 6, users: 3 } });
  const r = await bad.run();
  assert.equal(!r.ok && r.failedStep, 'restore');
  assert.match(!r.ok ? r.reason : '', /missions/);
  const fail = world();
  fail.f.sim.pg = (_c, args) => (args[0] === 'pg_restore' ? { code: 1, stderr: 'pg_restore: error: unsupported version (1.16) in file header' } : {});
  const r2 = await fail.run();
  assert.equal(!r2.ok && r2.failedStep, 'restore');
  assert.match(!r2.ok ? r2.reason : '', /unsupported version/);
  // an accounts insert that fails is error accounts
  const acc = world();
  const pg0 = acc.f.sim.pg!;
  acc.f.sim.pg = (c, args) => (args.at(-1)!.startsWith('begin;') ? { code: 1, stderr: 'ERROR: duplicate key value violates unique constraint' } : pg0(c, args));
  const r3 = await acc.run();
  assert.equal(!r3.ok && r3.failedStep, 'accounts');
});

test('stamping runs before every token boot', async () => {
  for (const o of [{ personas: true }, { chatOnly: true }]) {
    const w = world(o);
    assert.equal((await w.run()).ok, true, JSON.stringify(o));
    const calls = w.docker();
    const tokenBoots = appRuns(calls).filter((c) => c.env && 'CLAUDE_CODE_OAUTH_TOKEN2' in c.env);
    assert.equal(tokenBoots.length, o.chatOnly ? 1 : 2);
    for (const boot of tokenBoots) {
      const side = boot.args[boot.args.indexOf('--name') + 1].slice(-1);
      const at = calls.indexOf(boot);
      const stamps = execSql(calls, STAMP_SQL).filter((c) => c.args[1] === `${I}-pg${side}`).map((c) => calls.indexOf(c));
      const lastPlainBoot = Math.max(-1, ...appRuns(calls).filter((c) => !c.env || !('CLAUDE_CODE_OAUTH_TOKEN2' in c.env)).filter((c) => c.args.includes(`${I}-app${side}`)).map((c) => calls.indexOf(c)));
      assert.ok(stamps.some((s) => s < at && s > lastPlainBoot), `a stamp of pg${side} after the token-less app went and before the token boot (${JSON.stringify(o)})`);
      // the answer count starts after the stamp
      const maxId = calls.findIndex((c, i) => i < at && c.args[1] === `${I}-pg${side}` && c.args.at(-1)!.includes('max(id)'));
      assert.ok(maxId > Math.max(...stamps.filter((s) => s < at)) - 1 && maxId < at);
    }
  }
});

test('facts are read before any app container exists', async () => {
  const w = world({ personas: true, factsOf: { pgb: FACTS, pgc: { ...FACTS, agents: 99 } } });
  assert.equal((await w.run()).ok, true);
  const calls = w.docker();
  const facts = execSql(calls, FACTS_SQL);
  assert.equal(facts.length, 1, 'read once');
  assert.equal(facts[0].args[1], `${I}-pgb`, 'S6-P8: from the base copy');
  assert.ok(calls.indexOf(facts[0]) < calls.indexOf(appRuns(calls)[0]));
  const pers = calls.find((c) => c.args[0] === 'create' && c.args.includes(`${I}-pers`))!;
  assert.deepEqual(JSON.parse(pers.env!.PERSONA_FACTS), FACTS);
  assert.deepEqual(w.history().at(-1)!.metrics!.facts, FACTS);
  // --chat-only: the only copy
  const c = world({ chatOnly: true });
  assert.equal((await c.run()).ok, true);
  assert.equal(execSql(c.docker(), FACTS_SQL)[0].args[1], `${I}-pgc`);
});

/** I4: every address the DockerSim answered for a container (in the order they were read: one per boot) */
function recordIps(w: ReturnType<typeof world>) {
  const seen: { app: string; ip: string }[] = [];
  const handle = w.f.sim.handle.bind(w.f.sim);
  w.f.sim.handle = (c) => {
    const r = handle(c);
    if (r && r.code === 0 && c.cmd === 'docker' && c.args[0] === 'container' && c.args[1] === 'inspect' && /IPAddress/.test(c.args[3] ?? '')) seen.push({ app: c.args.at(-1)!, ip: r.stdout.trim() });
    return r;
  };
  return (app: string) => seen.filter((x) => x.app === app).map((x) => x.ip);
}

test('journeys get URLs by IP, the plan alternates, the script is mounted read-only from the installed evolve/outcomes', async () => {
  const w = world();
  const ipsOf = recordIps(w);
  const r = await w.run();
  assert.equal(r.ok, true, JSON.stringify(r));
  const calls = w.docker();
  const ipOf = (app: string, net: string) => {
    const i = calls.findIndex((c) => c.args.join(' ') === `container inspect --format {{(index .NetworkSettings.Networks "${net}").IPAddress}} ${app}`);
    assert.ok(i >= 0, `${app} on ${net} inspected`);
  };
  ipOf(`${I}-appb`, `${I}-nb`);
  ipOf(`${I}-appc`, `${I}-nc`);
  const jour = calls.find((c) => c.args[0] === 'create' && c.args.includes(`${I}-jour`))!;
  assert.deepEqual(jour.args, ['create', '--name', `${I}-jour`, '--network', `${I}-nb`, '--init', ...LOG, '--shm-size=1g',
    '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=1g', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', WORKER,
    '-v', `${join(w.evolve, 'outcomes')}:/guard:ro`,
    '-e', 'JOURNEY_TARGETS', '-e', 'JOURNEY_PLAN', '-e', 'JOURNEY_ACCOUNT', '-e', 'JOURNEY_CONTRACT=/guard/journey-contract.json',
    BROWSERS, 'node', '/guard/journeys.mjs']);
  const targets = JSON.parse(jour.env!.JOURNEY_TARGETS) as { base: string; cand: string };
  assert.deepEqual(Object.keys(targets), ['base', 'cand']);
  assert.match(targets.base, /^http:\/\/10\.89\.0\.\d+:4190$/);
  assert.match(targets.cand, /^http:\/\/10\.89\.0\.\d+:4190$/);
  assert.notEqual(targets.base, targets.cand);
  // I4 (final review, M3): verdict-critical, base is the base copy (appb) and cand the candidate (appc), by the address Docker gave each
  assert.deepEqual(targets, { base: `http://${ipsOf(`${I}-appb`)[0]}:4190`, cand: `http://${ipsOf(`${I}-appc`)[0]}:4190` });
  assert.deepEqual(JSON.parse(jour.env!.JOURNEY_PLAN), [['base', 'cand'], ['cand', 'base'], ['base', 'cand']]);
  const acct = JSON.parse(jour.env!.JOURNEY_ACCOUNT) as { name: string; password: string; dev: string };
  assert.deepEqual(Object.keys(acct), ['name', 'password', 'dev']);
  assert.equal(acct.name, ACCOUNTS[0].name);
  assert.deepEqual(Object.keys(jour.env!).sort(), ['JOURNEY_ACCOUNT', 'JOURNEY_PLAN', 'JOURNEY_TARGETS']);
  const i = calls.indexOf(jour);
  assert.deepEqual([calls[i + 1].args, calls[i + 2].args], [['network', 'connect', `${I}-nc`, `${I}-jour`], ['start', '-a', `${I}-jour`]]);
  const end = w.history().at(-1)!;
  assert.deepEqual(end.metrics!.journeys, allRuns());
  assert.deepEqual(end.metrics!.order, roundOrder());
  // a missing script or contract fails closed before anything starts (docker -v would create a root-owned directory)
  for (const f of ['journeys.mjs', 'journey-contract.json']) {
    const x = world();
    const p = join(x.evolve, 'outcomes', f);
    writeFileSync(p, '');
    rmSync(p);
    const rr = await x.run();
    assert.equal(!rr.ok && rr.failedStep, 'prepare', f);
    assert.ok(!x.lines().some((l) => / (run|create|network create) /.test(l)), f);
  }
});

test('a --personas run boots token-less for journeys, then again with the token', async () => {
  const w = world({ personas: true });
  const ipsOf = recordIps(w);
  const r = await w.run();
  assert.equal(r.ok, true, JSON.stringify(r));
  const calls = w.docker();
  const seq = calls.filter((c) => (c.args[0] === 'run' && c.args.some((x) => x.startsWith('axion-app:')))
    || (c.args[0] === 'rm' && c.args.includes(`${I}-appb`)) || c.args[0] === 'start' || (c.args[0] === 'network' && c.args.includes('axion-egress')))
    .map((c) => (c.args[0] === 'run' ? `run ${c.args[c.args.indexOf('--name') + 1].slice(-4)} ${c.env && 'CLAUDE_CODE_OAUTH_TOKEN2' in c.env ? 'token' : 'plain'}` : c.args.join(' ')));
  assert.deepEqual(seq, [
    'run appb plain', 'run appc plain', `start -a ${I}-jour`,
    `rm -f -v ${I}-appb ${I}-appc`,
    `network connect ${I}-nb axion-egress`, `network connect ${I}-nc axion-egress`,
    'run appb token', 'run appc token', `start -a ${I}-pers`,
    `rm -f -v ${I}-hash ${I}-jour ${I}-pers ${I}-appb ${I}-appc ${I}-pgb ${I}-pgc`,
    `network disconnect -f ${I}-nb axion-egress`, `network disconnect -f ${I}-nc axion-egress`,
  ]);
  const pers = calls.find((c) => c.args[0] === 'create' && c.args.includes(`${I}-pers`))!;
  const ips = (pers.args.find((x) => x.startsWith('NO_PROXY=')) ?? '').split(',').slice(2);
  assert.deepEqual(pers.args, ['create', '--name', `${I}-pers`, '--network', `${I}-nb`, '--init', ...LOG,
    '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', WORKER,
    '-v', `${join(w.evolve, 'outcomes')}:/guard:ro`,
    '-e', 'PERSONA_TARGETS', '-e', 'PERSONA_ACCOUNTS', '-e', 'PERSONA_FACTS', '-e', 'PERSONA_MODEL', '-e', 'CLAUDE_CODE_OAUTH_TOKEN',
    '-e', 'HTTPS_PROXY=http://axion-egress:3128', '-e', `NO_PROXY=127.0.0.1,localhost,${ips.join(',')}`, '-e', 'HOME=/tmp/home',
    DEPS, 'node', '/guard/personas.mjs']);
  assert.equal(ips.length, 2);
  assert.deepEqual(Object.keys(pers.env!).sort(), ['CLAUDE_CODE_OAUTH_TOKEN', 'PERSONA_ACCOUNTS', 'PERSONA_FACTS', 'PERSONA_MODEL', 'PERSONA_TARGETS']);
  assert.equal(pers.env!.CLAUDE_CODE_OAUTH_TOKEN, TOKEN);
  assert.equal(pers.env!.PERSONA_MODEL, 'claude-opus-5-5');
  const targets = JSON.parse(pers.env!.PERSONA_TARGETS) as Record<string, string>;
  assert.deepEqual(Object.keys(targets), ['base', 'cand']);
  assert.deepEqual(Object.values(targets).map((u) => u.slice(7, -5)).sort(), [...ips].sort(), 'the token boots\' addresses, read again');
  // I4 (final review, M3): base is the base copy's token boot (appb), cand the candidate's (appc): the second address each got
  const appb = ipsOf(`${I}-appb`); const appc = ipsOf(`${I}-appc`);
  assert.deepEqual([appb.length, appc.length], [2, 2], 'each copy booted (and was read) twice: plain, then with the token');
  assert.deepEqual(targets, { base: `http://${appb[1]}:4190`, cand: `http://${appc[1]}:4190` });
  const jt = JSON.parse(calls.find((c) => c.args[0] === 'create' && c.args.includes(`${I}-jour`))!.env!.JOURNEY_TARGETS) as Record<string, string>;
  assert.deepEqual(jt, { base: `http://${appb[0]}:4190`, cand: `http://${appc[0]}:4190` });
  const accounts = JSON.parse(pers.env!.PERSONA_ACCOUNTS) as { persona: string; name: string; password: string; dev: string }[];
  assert.deepEqual(accounts.map((a) => Object.keys(a)), ACCOUNTS.map(() => ['persona', 'name', 'password', 'dev']));
  assert.deepEqual(accounts.map((a) => a.persona), PERSONAS);
  assert.equal(new Set(accounts.map((a) => a.password)).size, 1, 'one sandbox password');
  assert.equal(calls[calls.indexOf(pers) + 1].args.join(' '), `network connect ${I}-nc ${I}-pers`);
  const chat = w.history().at(-1)!.metrics!.chat!;
  assert.deepEqual([chat.base!.answersAsked, chat.base!.answersCaused, chat.cand.answersAsked, chat.cand.answersCaused], [9, 9, 9, 9]);
  assert.deepEqual(chat.cand.personas.map((p) => p.persona), PERSONAS);
  // --chat-only: one copy of the live image, token boot straight after stamping, no journeys
  const c = world({ chatOnly: true });
  const rc = await c.run();
  assert.equal(rc.ok, true, JSON.stringify(rc));
  const cl = c.lines();
  assert.ok(!cl.some((l) => /-(nb|pgb|appb|jour)\b/.test(l)), 'one copy');
  assert.deepEqual(appRuns(c.docker()).map((x) => [x.args.find((y) => y.startsWith('axion-app:')), x.env && 'CLAUDE_CODE_OAUTH_TOKEN2' in x.env]), [[`axion-app:${CAND_IMG}`, true]]);
  const cm = c.history().at(-1)!.metrics!;
  assert.deepEqual([cm.kind, cm.base, cm.journeys, cm.chat!.base], ['chat', null, [], null]);
});

test('answers caused beyond the asked count is error \'count\'', async () => {
  const w = world({ personas: true, caused: { pgc: 10 } });
  const r = await w.run();
  assert.equal(!r.ok && r.failedStep, 'count');
  assert.match(!r.ok ? r.reason : '', /10 .*9/);
  assert.equal(w.history().at(-1)!.metrics, undefined);
  const caused = w.docker().filter((c) => c.args.at(-1)!.includes("author_kind = 'agent'"));
  assert.deepEqual(caused.map((c) => [c.args[1], / m\.id > 41\b/.test(c.args.at(-1)!)]), [[`${I}-pgb`, true], [`${I}-pgc`, true]]);
});

test('a malformed or oversized result line is an error, never metrics', async () => {
  const cases: [World, string][] = [
    [{ journeys: () => ({ stdout: 'chromium crashed\n' }) }, 'journeys'],
    [{ journeys: () => ({ stdout: `${JOURNEYS_RESULT_MARK}{"v":1,"runs":[]}\n` }) }, 'journeys'],
    [{ journeys: () => ({ ...jOut(), code: 1 }) }, 'journeys'],
    [{ journeys: () => ({ stdout: `${JOURNEYS_RESULT_MARK}${JSON.stringify({ v: 1, runs: allRuns() })}${' '.repeat(600_000)}x\n` }) }, 'journeys'],
    [{ personas: true, personasOut: () => ({ stdout: `${PERSONAS_RESULT_MARK}${'['.repeat(10)}\n` }) }, 'personas'],
    [{ personas: true, personasOut: () => pOut(['cand']) }, 'personas'],
    [{ personas: true, personasOut: () => ({ ...pOut(['base', 'cand']), code: 3 }) }, 'personas'],
  ];
  for (const [o, step] of cases) {
    const w = world(o);
    const r = await w.run();
    assert.equal(!r.ok && r.failedStep, step, JSON.stringify(o).slice(0, 80));
    const end = w.history().at(-1)!;
    assert.equal(end.metrics, undefined);
    assert.equal(end.ok, false);
    assert.equal(w.f.sim.nets.size, 0, 'cleaned up');
  }
});

test('answers and signatures are redacted and bounded in the end line', async () => {
  let pw = '';
  const w = world({
    personas: true,
    journeys: (c) => {
      pw = (JSON.parse(c.env?.JOURNEY_ACCOUNT ?? '{}') as { password?: string }).password ?? pw;
      return jOut(allRuns((r) => (r.side === 'cand' ? { consoleErrors: [`Error: ${TOKEN} live-db-pass-777 \u0007${'x'.repeat(500)}`] } : {})));
    },
    personasOut: () => pOut(['base', 'cand'], `Here: ${TOKEN} ${pw} and anchor-key-secret-1 ${'y'.repeat(2000)}`, `why ${TOKEN} ${'z'.repeat(900)}`),
  });
  const origStart = w.f.host.run;
  w.f.host.run = async (cmd, args, opts) => {
    if (cmd === 'docker' && args[0] === 'create' && args.includes(`${I}-jour`)) pw = (JSON.parse(opts?.env?.JOURNEY_ACCOUNT ?? '{}') as { password: string }).password;
    return origStart(cmd, args, opts);
  };
  const r = await w.run();
  assert.equal(r.ok, true, JSON.stringify(r));
  const text = readFileSync(w.cfg.historyFile, 'utf8');
  for (const s of [TOKEN, 'live-db-pass-777', 'anchor-key-secret-1', pw]) assert.ok(s && !text.includes(s), `${s.slice(0, 12)}… never in history`);
  const end = w.history().at(-1)!;
  assert.ok(Buffer.byteLength(JSON.stringify(end)) <= MEASURE_BOUNDS.endLineBytes);
  const sig = end.metrics!.journeys.find((j) => j.side === 'cand')!.consoleErrors[0];
  assert.ok(sig.length <= MEASURE_BOUNDS.signature && sig.includes('[redacted]') && !sig.includes('\u0007'));
  const a = end.metrics!.chat!.cand.personas[0].answers[0];
  assert.ok(a.answer.length <= MEASURE_BOUNDS.answer && a.answer.includes('[redacted]'));
  assert.ok(a.why.length <= MEASURE_BOUNDS.why);
});

// ---- the Security invariants of the step 6 plan, one test each ----

test('invariant 1: measure argv never publishes a port or mounts live data', async () => {
  for (const o of [{}, { personas: true }, { chatOnly: true }]) {
    const w = world(o);
    assert.equal((await w.run()).ok, true);
    for (const c of w.docker()) {
      // the docker options of a container (psql's own -v ON_ERROR_STOP after `exec` is not a mount)
      const a = c.args[0] === 'run' || c.args[0] === 'create' ? c.args : [];
      const l = c.args.join(' ');
      assert.ok(!a.includes('-p') && !a.some((x) => x.startsWith('--publish')) && !a.includes('-P'), l);
      assert.ok(!/--network[ =]host\b/.test(l), l);
      assert.ok(!a.includes('--env-file'), l);
      a.forEach((x, i) => {
        if (x !== '-v' && x !== '--volume' && x !== '--mount') return;
        const v = a[i + 1];
        assert.ok(v.endsWith(':ro'), `every mount is read-only: ${v}`);
        assert.ok(!v.startsWith(w.cfg.dataDir) && !v.startsWith(w.cfg.socketDir) && !v.startsWith(w.cfg.root + '/secrets'), v);
        if (v.startsWith(w.cfg.backupsDir)) assert.equal(v, `${w.dump}:/guard/backup.dump:ro`, 'only the one dump file');
      });
    }
  }
});

test('invariant 2: the live database URL never reaches the sandbox', async () => {
  const w = world({ personas: true });
  assert.equal((await w.run()).ok, true);
  let urls = 0;
  for (const c of w.f.calls) {
    const all = [...c.args, ...Object.values(c.env ?? {})].join('\n');
    assert.ok(!all.includes(LIVE_DB) && !all.includes('live-db-pass-777'), c.args.join(' '));
    if (c.env?.DATABASE_URL !== undefined) {
      urls++;
      assert.match(c.env.DATABASE_URL, /^postgresql:\/\/postgres:[0-9a-f]{48}@axion-measure-00000001-pg[bc]:5432\/axion$/);
    }
  }
  assert.equal(urls, 4, 'two boots of two copies');
});

test('invariant 3: app env is the allow-list; the token only with --personas', async () => {
  const plain = world();
  assert.equal((await plain.run()).ok, true);
  const app = appRuns(plain.docker())[1];
  assert.deepEqual(app.args, ['run', '-d', '--init', '--name', `${I}-appc`, '--network', `${I}-nc`, ...LOG, '--user', AXION,
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '-e', 'DATABASE_URL', '-e', 'AXION_MIGRATE_ON_START=1', '-e', 'AXION_LEADER=lock', '-e', 'UPLOAD_DIR=/tmp/uploads',
    '-e', 'AUDIT_ANCHOR_FILE=/tmp/audit-anchors.jsonl', '-e', 'CLOUD_MODEL_HOME=/tmp/cloud-home', '-e', 'BACKUP_DIR=/tmp/backups',
    `axion-app:${CAND_IMG}`, 'node', 'evolve/slot/entry.mjs']);
  assert.deepEqual(Object.keys(app.env!), ['DATABASE_URL']);
  assert.ok(!plain.f.calls.some((c) => [...c.args, ...Object.values(c.env ?? {})].join(' ').includes(TOKEN)), 'no token without --personas');
  assert.ok(!plain.lines().some((l) => l.includes('axion-egress')), 'no egress without --personas');
  const p = world({ personas: true });
  assert.equal((await p.run()).ok, true);
  const tokenApp = appRuns(p.docker()).at(-1)!;
  assert.deepEqual(tokenApp.args.slice(tokenApp.args.indexOf('DATABASE_URL') - 1, -3), ['-e', 'DATABASE_URL', '-e', 'AXION_MIGRATE_ON_START=1', '-e', 'AXION_LEADER=lock',
    '-e', 'UPLOAD_DIR=/tmp/uploads', '-e', 'AUDIT_ANCHOR_FILE=/tmp/audit-anchors.jsonl', '-e', 'CLOUD_MODEL_HOME=/tmp/cloud-home', '-e', 'BACKUP_DIR=/tmp/backups',
    '-e', 'CHAT_MODEL', '-e', 'CLAUDE_CODE_OAUTH_TOKEN2', '-e', 'CLOUD_MODEL2', '-e', 'HTTPS_PROXY=http://axion-egress:3128', '-e', 'NO_PROXY=127.0.0.1,localhost']);
  assert.deepEqual(Object.keys(tokenApp.env!).sort(), ['CHAT_MODEL', 'CLAUDE_CODE_OAUTH_TOKEN2', 'CLOUD_MODEL2', 'DATABASE_URL']);
  const withToken = p.f.calls.filter((c) => Object.values(c.env ?? {}).includes(TOKEN));
  assert.deepEqual(withToken.map((c) => c.args[c.args.indexOf('--name') + 1]), [`${I}-appb`, `${I}-appc`, `${I}-pers`]);
  assert.ok(!p.f.calls.some((c) => c.args.join(' ').includes(TOKEN)), 'never in argv');
  assert.ok(!readFileSync(p.cfg.historyFile, 'utf8').includes(TOKEN), 'never in history');
  // CHAT_MODEL other than claude-<n>: refused before anything starts
  const bad = world({ personas: true, liveEnv: LIVE_ENV.replace('CHAT_MODEL=claude-2', 'CHAT_MODEL=gpt-5') });
  const r = await bad.run();
  assert.equal(!r.ok && r.failedStep, 'prepare');
  assert.ok(!bad.lines().some((l) => / (run|create|network create) /.test(l)));
});

test('invariant 4: no candidate file in the judge (journeys in the browsers image, personas and the hash in the deps image, the scripts :ro from the installed outcomes, hardened)', async () => {
  const w = world({ personas: true });
  assert.equal((await w.run()).ok, true);
  const judge = w.docker().filter((c) => (c.args[0] === 'run' || c.args[0] === 'create') && /-(hash|jour|pers)$/.test(c.args[c.args.indexOf('--name') + 1]));
  assert.equal(judge.length, 3);
  for (const c of judge) {
    const name = c.args[c.args.indexOf('--name') + 1];
    assert.ok(!c.args.some((x) => x.startsWith('axion-app:')), `${name}: never an app image`);
    assert.ok(c.args.includes(name.endsWith('-jour') ? BROWSERS : DEPS), name);
    for (const flag of [['--read-only'], ['--cap-drop', 'ALL'], ['--security-opt', 'no-new-privileges'], ['--user', WORKER]]) {
      const i = c.args.indexOf(flag[0]);
      assert.ok(i > 0 && (flag.length === 1 || c.args[i + 1] === flag[1]), `${name}: ${flag.join(' ')}`);
    }
    const v = c.args.indexOf('-v');
    if (v > 0) assert.equal(c.args[v + 1], `${join(w.cfg.evolveDir, 'outcomes')}:/guard:ro`);
  }
  // the cached images (S6-P12): the key of the candidate's package files and the installed Dockerfiles, else the newest tag
  const files = Object.fromEntries([...DEPS_INPUTS.map((p) => [p, `content of ${p}`]), ['evolve/docker/deps.Dockerfile', 'FROM node\n']]);
  const depsKey = depsCacheKeyOf(files, w.req.now);
  const exact = world();
  const show = exact.f.host.run;
  exact.f.host.run = async (cmd, args, opts) => {
    const r = await show(cmd, args, opts);
    return cmd === 'git' && args[2] === 'show' ? { code: 0, stdout: `content of ${args[3].slice(41)}`, stderr: '' } : r;
  };
  exact.f.sim.images.push(`axion-build:deps-${depsKey}`, `axion-build:browsers-${browsersCacheKeyOf(depsKey, 'FROM deps\n')}`);
  assert.equal((await exact.run()).ok, true);
  assert.ok(exact.f.lines().includes(`git --git-dir ${exact.cfg.repo} show ${CAND}:server/package-lock.json`));
  const jour = exact.docker().find((c) => c.args.includes(`${I}-jour`))!;
  assert.ok(jour.args.includes(`axion-build:browsers-${browsersCacheKeyOf(depsKey, 'FROM deps\n')}`), 'the exact browser image');
  const none = world();
  none.f.sim.images = none.f.sim.images.filter((i) => !i.startsWith('axion-build:browsers-'));
  const r = await none.run();
  assert.deepEqual([!r.ok && r.failedStep, !r.ok && r.reason], ['image', 'no cached browser image']);
  assert.ok(!none.lines().some((l) => / (run|create|network create) /.test(l)));
});

test('invariant 5: untrusted text is stripped, redacted and bounded before history (reasons and logs too)', async () => {
  const w = world({ personas: true, health: { appc: health({ ok: false, commit: CAND }) } });
  w.f.sim.logs.set(`${I}-appc`, `{"level":50,"msg":"cannot start ${TOKEN} live-db-pass-777"}\n`);
  const r = await w.run();
  assert.equal(!r.ok && r.failedStep, 'boot');
  for (const text of [readFileSync(w.cfg.historyFile, 'utf8'), w.f.logs.join('\n')]) {
    assert.ok(!text.includes(TOKEN) && !text.includes('live-db-pass-777'));
  }
  const p = world({ personas: true, personasOut: () => ({ code: 2, stdout: '', stderr: `claude failed with ${TOKEN}\u0000\u001b[31m and ${'e'.repeat(5000)}` }) });
  const r2 = await p.run();
  assert.equal(!r2.ok && r2.failedStep, 'personas');
  const end = p.history().at(-1)!;
  assert.ok(!JSON.stringify(end).includes(TOKEN) && !end.reason!.includes('\u0000') && end.reason!.length <= 600);
  // redacted BEFORE any cut: a secret straddling a cut leaves no piece of itself (any 8 characters of it) anywhere
  const pieces = (secret: string) => Array.from({ length: secret.length - 7 }, (_, i) => secret.slice(i, i + 8));
  const leaks = (text: string, secret: string) => pieces(secret).filter((x) => text.includes(x));
  // each input puts the token across the cut the old code made (slice(-4000) then the first 400; slice(0, 200); slice(0, 80))
  const straddles: [string, World, string][] = [
    ['container output cut 4000 from its end', { personas: true, personasOut: () => ({ code: 2, stdout: '', stderr: `${'x'.repeat(10)}${TOKEN}${'e'.repeat(3959)} the real error at the end` }) }, 'personas'],
    ['a health body cut at 200', { personas: true, health: { appc: JSON.stringify({ ok: false, pad: 'p'.repeat(165), t: TOKEN }) } }, 'boot'],
    ['the token in the commit, cut at 80', { personas: true, health: { appc: health({ commit: `${'x'.repeat(70)}${TOKEN}` }) } }, 'boot'],
  ];
  for (const [why, o, step] of straddles) {
    const x = world(o);
    const r = await x.run();
    assert.equal(!r.ok && r.failedStep, step, why);
    for (const text of [readFileSync(x.cfg.historyFile, 'utf8'), x.f.logs.join('\n'), !r.ok ? r.reason : '']) {
      assert.deepEqual(leaks(text, TOKEN), [], why);
    }
    if (why === 'container output cut 4000 from its end') assert.match(!r.ok ? r.reason : '', /the real error at the end$/, 'the end of the output is what is kept');
  }
});

test('invariant 6: the verdict inputs come only from the history end line: stdout is display only, nothing read from a container file', async () => {
  const w = world();
  const out: string[] = [];
  const code = await main(['measure', CAND, '--base', BASE], { env: { AXION_GUARD_ROOT: w.root }, evolveDir: w.evolve, host: w.f.host, out: (s) => out.push(s), err: () => {} });
  assert.equal(code, 0);
  assert.deepEqual(out.filter((l) => l.startsWith('{')), [JSON.stringify({ sha: CAND, ok: true })]);
  assert.ok(w.history().at(-1)!.metrics, 'the metrics are in the end line');
  assert.ok(!w.lines().some((l) => / (cp|export|commit) /.test(l)), 'no file is copied out of a container');
});

test('invariant 7: measure never touches state.json, slots or the front', async () => {
  const w = world({ personas: true });
  const before = readFileSync(join(w.root, 'state.json'), 'utf8');
  const code = await main(['measure', CAND, '--base', BASE, '--personas'], { env: { AXION_GUARD_ROOT: w.root }, evolveDir: w.evolve, host: w.f.host, out: () => {}, err: () => {} });
  assert.equal(code, 0);
  assert.equal(readFileSync(join(w.root, 'state.json'), 'utf8'), before);
  assert.ok(!w.f.lines().some((l) => /axion-(blue|green|front)\b/.test(l) || l.includes('update-ref') || l.includes('/backup.sh')), w.f.lines().join('\n'));
  assert.ok(w.f.sim.ctrs.get('axion-green')!.running && w.f.sim.ctrs.get('axion-front')!.running);
  const all = readFileSync(w.cfg.historyFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as HistoryEntry);
  assert.ok(!all.some((e) => e.event === 'outcome'));
  assert.deepEqual(all.filter((e) => e.step === 'measure').map((e) => e.event), ['start', 'end']);
  assert.ok(!existsSync(join(w.root, 'guard.lock')), 'the lock is released');
});

test('invariant 8: the egress is connected and disconnected only on the run\'s measure networks', async () => {
  for (const o of [{ personas: true }, { chatOnly: true }, { personas: true, personasOut: () => ({ code: 1, stdout: '' }) }] as World[]) {
    const w = world(o);
    await w.run();
    const eg = w.lines().filter((l) => / axion-egress$/.test(l));
    assert.ok(eg.length > 0);
    for (const l of eg) assert.match(l, /^docker network (connect|disconnect -f) axion-measure-00000001-n[bc] axion-egress$/, l);
    assert.equal(eg.filter((l) => l.includes(' connect ')).length, eg.filter((l) => l.includes(' disconnect ')).length);
    assert.deepEqual(w.f.sim.ctrs.get('axion-egress')!.networks, ['axion-edge', 'axion-live'], 'back on its own networks only');
  }
});

test('invariant 9: everything of the run is removed, also after a boot failure', async () => {
  const cases: World[] = [{}, { personas: true }, { health: { appc: null } }, { health: { appb: health({ commit: 'f'.repeat(40) }) } }, { personas: true, caused: { pgb: 12 } }];
  for (const o of cases) {
    const w = world(o);
    const r = await w.run();
    if (o.health) {
      assert.equal(!r.ok && r.failedStep, 'boot', JSON.stringify(o));
    }
    assert.deepEqual([...w.f.sim.ctrs.keys()].filter((n) => n.startsWith('axion-measure-')), [], JSON.stringify(o));
    assert.deepEqual([...w.f.sim.nets], [], JSON.stringify(o));
    const l = w.lines();
    assert.ok(l.some((x) => x.startsWith('docker rm -f -v ')) && l.at(-1)!.startsWith('docker network rm '), JSON.stringify(o));
  }
  // a pg that never gets ready: still removed
  const w = world();
  const run0 = w.f.host.run;
  w.f.host.run = async (cmd, args, opts) => (args[0] === 'exec' && args.includes('pg_isready') ? { code: 2, stdout: '', stderr: 'no response' } : run0(cmd, args, opts));
  const r = await w.run();
  assert.equal(!r.ok && r.failedStep, 'restore');
  assert.deepEqual([...w.f.sim.ctrs.keys()].filter((n) => n.startsWith('axion-measure-')), []);
  assert.deepEqual([...w.f.sim.nets], []);
});

// ---- fix round 1 (I2): the run's time limits ----

test('fix round 1 (I2): the restore, journeys and personas limits are pinned, and every docker call of the run is bounded by the deadline', async () => {
  const w = world({ personas: true });
  assert.equal((await w.run()).ok, true);
  const calls = w.docker();
  const cleanupAt = calls.findIndex((c) => c.args[0] === 'rm' && c.args.includes(`${I}-pgb`));
  const inRun = calls.slice(0, cleanupAt);
  assert.ok(inRun.length > 30 && inRun.every((c) => typeof c.timeoutMs === 'number' && c.timeoutMs > 0), 'every docker call of the run has a limit');
  const limitOf = (pred: (c: Call) => boolean) => [...new Set(inRun.filter(pred).map((c) => c.timeoutMs))];
  assert.deepEqual(limitOf((c) => c.args.includes('pg_restore')), [15 * 60_000], 'restoreTimeoutMs');
  assert.deepEqual(limitOf((c) => c.args.join(' ') === `start -a ${I}-jour`), [20 * 60_000], 'journeysTimeoutMs');
  assert.deepEqual(limitOf((c) => c.args.join(' ') === `start -a ${I}-pers`), [30 * 60_000], 'personasTimeoutMs');
  assert.deepEqual(limitOf((c) => c.args.includes('psql')), [120_000]);
  // a 10-minute run: nothing may be given more than the time left (the fake clock stands still here, so exactly 10 minutes)
  const s = world({ personas: true });
  assert.equal((await s.run({ timeoutMs: 10 * 60_000 })).ok, true);
  const sc = s.docker();
  const sIn = sc.slice(0, sc.findIndex((c) => c.args[0] === 'rm' && c.args.includes(`${I}-pgb`)));
  assert.deepEqual([...new Set(sIn.filter((c) => c.args.includes('pg_restore') || c.args[0] === 'start').map((c) => c.timeoutMs))], [10 * 60_000]);
  assert.ok(sIn.every((c) => c.timeoutMs! <= 10 * 60_000));
  assert.ok(s.f.calls.filter((c) => c.cmd === 'git').every((c) => c.timeoutMs === 60_000));
  // the time left shrinks: 9.5 of 10 minutes gone after the first restore; every later docker call (psql, the hash, the boots,
  // the health polls, network connect, the judge containers) gets at most the 30 s left, never its own 120 s default
  const d = world();
  const run0 = d.f.host.run;
  let mark = -1;
  d.f.host.run = async (cmd, args, o) => {
    const r = await run0(cmd, args, o);
    if (mark < 0 && args.includes('pg_restore')) { mark = d.f.calls.length; d.f.advance(9.5 * 60_000); }
    return r;
  };
  await d.run({ timeoutMs: 10 * 60_000 });
  const later = d.f.calls.slice(mark).filter((c) => c.cmd === 'docker');
  const end = later.findIndex((c) => c.args[0] === 'rm' && c.args.includes(`${I}-pgb`));
  assert.ok(end > 3, 'the run went on after the restore');
  for (const c of later.slice(0, end)) assert.ok(c.timeoutMs! <= 30_000, `${c.args.slice(0, 3).join(' ')}: ${c.timeoutMs}`);
});

test('fix round 1 (I2): once the deadline passes mid-run, the step running fails (ok:false) and everything of the run is removed', async () => {
  const cases: [string, World, (w: ReturnType<typeof world>) => void, number, string][] = [
    ['during the restore', {}, (w) => {
      const run0 = w.f.host.run;
      w.f.host.run = async (cmd, args, o) => { const r = await run0(cmd, args, o); if (args.includes('pg_restore')) w.f.advance(46 * 60_000); return r; };
    }, 45 * 60_000, 'restore'],
    ['waiting for health (no answer): the wait ends at the deadline, not after 180 s', { health: { appc: null } }, () => {}, 60_000, 'boot'],
    ['a journeys container that came back after the deadline', { personas: true }, (w) => {
      const run0 = w.f.host.run;
      w.f.host.run = async (cmd, args, o) => { const r = await run0(cmd, args, o); if (args.join(' ') === `start -a ${I}-jour`) w.f.advance(46 * 60_000); return r; };
    }, 45 * 60_000, 'boot'],
  ];
  for (const [why, o, rig, limit, step] of cases) {
    const w = world(o);
    rig(w);
    const t0 = w.f.host.now();
    const r = await w.run({ timeoutMs: limit });
    assert.equal(!r.ok && r.failedStep, step, why);
    const end = w.history().at(-1)!;
    assert.deepEqual([end.event, end.ok, end.failedStep, end.metrics], ['end', false, step, undefined], why);
    assert.deepEqual([...w.f.sim.ctrs.keys()].filter((n) => n.startsWith('axion-measure-')), [], why);
    assert.deepEqual([...w.f.sim.nets], [], why);
    assert.deepEqual(w.f.sim.ctrs.get('axion-egress')!.networks, ['axion-edge', 'axion-live'], why);
    if (step === 'boot' && !o.personas) {
      assert.ok(w.f.host.now() - t0 <= limit + w.cfg.healthIntervalMs, `${why}: stopped at the deadline (${w.f.host.now() - t0} ms)`);
    }
    // the cleanup itself runs past the deadline
    assert.ok(w.lines().some((l) => l.startsWith('docker rm -f -v ')) && w.lines().at(-1)!.startsWith('docker network rm '), why);
  }
});
