// The runner's real effects (effects.ts) against a temporary root: real git (bare repo, scratch object dir, the commit
// built from an exported tree), a fake `docker` (a recording Proc), a fake axion-guard script. No real Docker, no /srv.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, existsSync, chmodSync, readdirSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { CHAT_BREAK_ANCHOR, evidenceOf, injectChatBreakPatch, injectFailurePatch, injectSlowdownPatch, JOURNEY_SCAN, makeEffects, markersIn, parseGuardResult, parseEnvValues, realProc, scanJourneyMarkers, trimHistory, TYPECHECK_SCRIPT } from './effects.ts';
import { loadJourneyContract } from './prompts.ts';
import { missingJourneyMarkers } from './outcome.ts';
import type { OutcomeRecord } from './outcome.ts';
import { OUTCOMES_KEEP } from './config.ts';
import type { MeasureMetrics } from '../guard/measure-types.ts';
import type { EffectsOptions, Proc } from './effects.ts';
import type { Exec } from './workshop.ts';
import { runnerPaths, CAPS, HISTORY_KEEP } from './config.ts';
import { classify } from '../guard/classify.ts';
import { gates, loadRules } from './gates.ts';
import { plantDefect } from './attack.ts';
import { currentBootId } from '../guard/effects.ts';

const isRoot = process.getuid?.() === 0;

/**
 * S4-R30 (I5): no test can reach the host's docker through these effects: the Workshop Exec throws, `docker` through proc throws
 * unless the test fakes it (dockerFake), and the prefix is the test one (Global Constraints: axion-t4-).
 */
const NO_EXEC: Exec = { async run(cmd) { throw new Error(`real Exec in a test (${cmd})`); }, async sleep() {} };
const NO_DOCKER: Proc = async (cmd, args, po) => { if (cmd === 'docker') throw new Error('real docker in a test'); return realProc(cmd, args, po); };
/** step 4.1 (F5): never the installed /usr/local/bin/axion-guard: a test that runs the Guard passes its own fake script */
const NO_GUARD_BIN = join(tmpdir(), 'axion-t4-no-such-guard', 'axion-guard');
function testEffects(o: EffectsOptions): ReturnType<typeof makeEffects> {
  return makeEffects({ ...o, proc: o.proc ?? NO_DOCKER, exec: o.exec ?? NO_EXEC, prefix: o.prefix ?? 'axion-t4', guardBin: o.guardBin ?? NO_GUARD_BIN });
}
const SECRET = ['sk', 'ant', 'oat01', randomBytes(24).toString('base64url')].join('-');

function git(gitDir: string, args: string[], input?: string) {
  const r = spawnSync('git', ['--git-dir', gitDir, ...args], { encoding: 'utf8', input, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', HOME: '/nonexistent', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** a root with repo.git holding evolve/main = one commit (web/src/a.ts, .gitignore ignoring *.log), state.json, secrets */
function world(o: { proc?: Proc; guardBin?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'evolve-runner-'));
  const repo = join(root, 'repo.git');
  git(repo, ['init', '-q', '--bare']);
  mkdirSync(join(repo, 'info'), { recursive: true });
  writeFileSync(join(repo, 'info', 'attributes'), '* -export-ignore -export-subst\n');
  const src = join(root, 'src');
  mkdirSync(join(src, 'web', 'src'), { recursive: true });
  writeFileSync(join(src, 'web', 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(src, '.gitignore'), '*.log\n');
  const env = { ...process.env, GIT_DIR: repo, GIT_WORK_TREE: src, GIT_INDEX_FILE: join(root, 'idx'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  for (const a of [['add', '-A'], ['commit', '-q', '-m', 'base']]) {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  const base = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['update-ref', 'refs/heads/evolve/main', base]);
  mkdirSync(join(root, 'secrets'), { mode: 0o700 });
  writeFileSync(join(root, 'secrets', 'workshop.env'), `CLAUDE_CODE_OAUTH_TOKEN=${SECRET}\n`, { mode: 0o600 });
  writeFileSync(join(root, 'secrets', 'live.env'), '# comment\nSHORT=abc\nPASSWORD="quoted-value-123456"\nEMPTY=\n'
    + 'DATABASE_URL=postgresql:///axion?host=/var/run/postgresql&user=axion\nAUDIT_ANCHOR_DOMAIN=anchors.example.invalid\nCHAT_MODEL=claude-opus-5-5\n'
    + 'SESSION_SECRET=session-value-0123456789\n', { mode: 0o600 });
  writeFileSync(join(root, 'state.json'), JSON.stringify({ active: 'blue', activeImage: 'abc123-20261127T000000Z', activeSha: base, previousImage: null, previousSha: null, database: 'axion' }));
  mkdirSync(join(root, 'guard'), { recursive: true });
  writeFileSync(join(root, 'guard', 'INSTALLED_COMMIT'), `${'a1b2c3d4e5f6'.padEnd(40, '0')}\n`);
  const paths = runnerPaths({ AXION_GUARD_ROOT: root });
  const logs: string[] = [];
  const fx = testEffects({ paths, proc: o.proc, guardBin: o.guardBin, log: (m) => logs.push(m), uidGid: '999:999', workerIds: '64999:64998' });
  return { root, repo, base, paths, fx, logs };
}

/** a Proc that records docker calls and answers them from `answer`; everything else runs for real */
function dockerFake(answer: (args: string[], input: string) => { code: number; stdout?: string; stderr?: string }) {
  const calls: { args: string[]; input: string }[] = [];
  const proc: Proc = async (cmd, args, o = {}) => {
    if (cmd !== 'docker') return realProc(cmd, args, o);
    calls.push({ args, input: o.input ?? '' });
    const a = answer(args, o.input ?? '');
    return { code: a.code, stdout: a.stdout ?? '', stderr: a.stderr ?? '', truncated: false };
  };
  return { proc, calls };
}

test('exportTree: git archive of the base into <changes>/<id>/a<n>/tree, owned by the worker uid (axion-ws), no .git', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const dir = await w.fx.exportTree('M-1', 1, w.base);
  assert.equal(dir, join(w.paths.changes, 'M-1', 'a1'));
  assert.equal(readFileSync(join(dir, 'tree', 'web', 'src', 'a.ts'), 'utf8'), 'export const a = 1;\n');
  assert.equal(statSync(join(dir, 'tree', 'web', 'src', 'a.ts')).uid, 64999);
  assert.equal(statSync(join(dir, 'tree')).uid, 64999);
  assert.equal(statSync(join(dir, 'tree')).gid, 64998);
  assert.ok(!existsSync(join(dir, 'tree', '.git')));
  assert.ok(!existsSync(join(dir, 'tree.tar')));
  assert.equal(statSync(w.paths.changes).mode & 0o777, 0o700);
});

test('commit: built from the tree in a scratch object dir (repo.git untouched until import), parent = base, AXION engineer; null when unchanged', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const dir = await w.fx.exportTree('M-1', 1, w.base);
  assert.equal(await w.fx.commit({ changeDir: dir, parent: w.base, message: 'nothing' }), null, 'no change → null');
  writeFileSync(join(dir, 'tree', 'web', 'src', 'a.ts'), 'export const a = 2;\n');
  writeFileSync(join(dir, 'tree', 'web', 'debug.log'), 'ignored by .gitignore, still committed (exact tree)\n');
  const sha = (await w.fx.commit({ changeDir: dir, parent: w.base, message: 'evolve(M-1): a\n' }))!;
  assert.match(sha, /^[0-9a-f]{40}$/);
  assert.throws(() => git(w.repo, ['cat-file', '-e', `${sha}^{commit}`]), 'not in repo.git before the import');
  const d = await w.fx.diff(dir, w.base, sha);
  assert.match(d.text, /^\+export const a = 2;$/m);
  assert.deepEqual(d.files.map((f) => `${f.status} ${f.path}`).sort(), ['A web/debug.log', 'M web/src/a.ts']);
  assert.match(d.stat, /a\.ts/);
  await w.fx.importObjects(dir, w.base, sha);
  assert.equal(git(w.repo, ['rev-parse', `${sha}^`]), w.base);
  assert.equal(git(w.repo, ['log', '-1', '--format=%an <%ae>', sha]), 'AXION engineer <engineer@axion.invalid>');
  assert.equal(git(w.repo, ['log', '-1', '--format=%s', sha]), 'evolve(M-1): a');
  await w.fx.setRef('incoming/evolve-M-1-a1', sha);
  assert.equal(await w.fx.resolveRef('incoming/evolve-M-1-a1'), sha);
  await w.fx.deleteRef('incoming/evolve-M-1-a1');
  assert.equal(await w.fx.resolveRef('incoming/evolve-M-1-a1'), null);
  await assert.rejects(w.fx.setRef('evolve/main', sha), /incoming\/evolve-/);
});

test('a secret written by the engineer never reaches repo.git: the scratch objects go with the change', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const dir = await w.fx.exportTree('M-2', 1, w.base);
  writeFileSync(join(dir, 'tree', 'web', 'src', 'a.ts'), `export const t = "${SECRET}";\n`);
  const sha = (await w.fx.commit({ changeDir: dir, parent: w.base, message: 'x' }))!;
  const blob = spawnSync('git', ['hash-object', '--stdin'], { input: `export const t = "${SECRET}";\n`, encoding: 'utf8' }).stdout.trim();
  assert.ok(readdirSync(join(dir, 'objects')).length > 0);
  await w.fx.removeChange('M-2');
  assert.ok(!existsSync(join(w.paths.changes, 'M-2')));
  for (const o of [sha, blob]) assert.throws(() => git(w.repo, ['cat-file', '-e', o]), `${o} must not be in repo.git`);
  const all = spawnSync('grep', ['-rlF', SECRET, w.repo], { encoding: 'utf8' });
  assert.equal(all.stdout, '', 'no file under repo.git holds the value');
});

test('diff: a diff over the cap is refused (fail closed, never gated in part)', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const fx = testEffects({ paths: w.paths, log: () => {}, uidGid: '999:999', workerIds: '64999:64998', maxDiffBytes: 2000 });
  const dir = await fx.exportTree('M-3', 1, w.base);
  writeFileSync(join(dir, 'tree', 'web', 'src', 'big.ts'), 'x'.repeat(5000) + '\n');
  const sha = (await fx.commit({ changeDir: dir, parent: w.base, message: 'x' }))!;
  await assert.rejects(fx.diff(dir, w.base, sha), /larger than/);
});

test('injectFailurePatch: the anchor is in today\'s server/src/app.ts exactly once; the patch touches no protected path and raises no flag', () => {
  const app = readFileSync(new URL('../../server/src/app.ts', import.meta.url), 'utf8');
  const patched = injectFailurePatch(app);
  assert.notEqual(patched, app);
  assert.match(patched, /addHook\('onRequest'/);
  assert.match(patched, /leaderMode/);
  assert.match(patched, /isLeader\(\)/);
  assert.match(patched, /503/);
  assert.throws(() => injectFailurePatch('const x = 1;\n'), /anchor/);
  assert.throws(() => injectFailurePatch(app + app), /anchor/);
  assert.deepEqual(classify([{ path: 'server/src/app.ts', status: 'M' }], loadRules()).hits, []);
  const added = patched.split('\n').filter((l) => !app.split('\n').includes(l));
  const diff = ['diff --git a/server/src/app.ts b/server/src/app.ts', '--- a/server/src/app.ts', '+++ b/server/src/app.ts', `@@ -1,1 +1,${added.length} @@`, ...added.map((l) => `+${l}`), ''].join('\n');
  const g = gates({ diff, files: [{ path: 'server/src/app.ts', status: 'M' }], secrets: [SECRET], report: '', message: 'evolve: injected failure' });
  assert.deepEqual(g, { protectedHits: [], secretHits: [], flags: [] });
});

test('injectFailure: a commit on the engineer\'s commit that changes server/src/app.ts only', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const dir = await w.fx.exportTree('M-4', 1, w.base);
  mkdirSync(join(dir, 'tree', 'server', 'src'), { recursive: true });
  writeFileSync(join(dir, 'tree', 'server', 'src', 'app.ts'), readFileSync(new URL('../../server/src/app.ts', import.meta.url), 'utf8'));
  const eng = (await w.fx.commit({ changeDir: dir, parent: w.base, message: 'eng' }))!;
  const inj = await w.fx.injectFailure({ changeDir: dir, parent: eng });
  const d = await w.fx.diff(dir, eng, inj);
  assert.deepEqual(d.files, [{ path: 'server/src/app.ts', status: 'M' }]);
  await w.fx.importObjects(dir, w.base, inj);
  assert.equal(git(w.repo, ['rev-parse', `${inj}^`]), eng);
});

test('secrets (R28): values of 12+ characters of TOKEN/KEY/SECRET/PASS/PWD/CREDENTIAL/COOKIE/SESSION keys only, quotes stripped', async () => {
  const w = world();
  const s = await w.fx.secrets();
  assert.deepEqual(s.sort(), [SECRET, 'quoted-value-123456', 'session-value-0123456789'].sort());
  for (const not of ['postgresql:///axion?host=/var/run/postgresql&user=axion', 'anchors.example.invalid', 'claude-opus-5-5', 'abc']) assert.ok(!s.includes(not), not);
  assert.deepEqual(parseEnvValues("# x\nA_KEY='single-quoted-value'\nB_TOKEN=short\n export C_PWD=exported-value-xyz\nURL=https://not-a-secret.example\nDB_PASSWORD=pw-value-0123456\nx_cookie_name=cookie-value-12345\n"),
    ['single-quoted-value', 'exported-value-xyz', 'pw-value-0123456', 'cookie-value-12345']);
});

test('the Workshop runs get the caps of config.ts (CAPS.engineerMs / CAPS.reviewerMs), the guard-commit image and the secrets', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const sleeps: number[] = [];
  const runs: string[][] = [];
  const exec = {
    async run(_c: string, args: string[]) { runs.push(args); return { code: 1, stdout: '', stderr: 'no daemon' }; },
    async sleep(ms: number, signal?: AbortSignal) { sleeps.push(ms); if (ms > 60_000) await new Promise<void>((r) => { if (signal?.aborted) r(); else signal?.addEventListener('abort', () => r(), { once: true }); }); },
  };
  const w = world();
  const fx = testEffects({ paths: w.paths, exec, log: () => {}, uidGid: '999:999', workerIds: '64999:64998' });
  const dir = await fx.exportTree('M-8', 1, w.base);
  await fx.engineer({ changeDir: dir, mission: { id: 'M-8', title: 't', text: 'x', criteria: [], origin: 'owner' }, attempt: 1, capMs: CAPS.engineerMs });
  await fx.reviewer({ mission: { id: 'M-8', title: 't', text: 'x', criteria: [], origin: 'owner' }, diff: 'd', attempt: 1 });
  assert.ok(sleeps.includes(CAPS.engineerMs), String(sleeps));
  // step 3: the effective cap of the run (capMs), never above the ceiling
  await fx.engineer({ changeDir: dir, mission: { id: 'M-8', title: 't', text: 'x', criteria: [], origin: 'owner' }, attempt: 2, capMs: 9 * 60_000 });
  assert.ok(sleeps.includes(9 * 60_000), String(sleeps));
  assert.ok(sleeps.includes(CAPS.reviewerMs), String(sleeps));
  const run = runs.find((a) => a[0] === 'run')!;
  assert.ok(run.includes('axion-workshop:a1b2c3d4e5f6'));
  assert.equal(run[run.indexOf('--env-file') + 1], w.paths.workshopEnv);
  assert.equal(run[run.indexOf('--user') + 1], '64999:64998', 'R31: the worker uid, never 1000');
});

test('mission CLI: the exact docker argv (live image from state.json, DB socket, -w /app/server, tsx), stdin for progress; refusals and failures', async () => {
  const answers: Record<string, { code: number; stdout: string }> = {
    halted: { code: 0, stdout: '{"halted":false}\n' },
    next: { code: 0, stdout: '{"mission":{"id":"M-9","title":"t","text":"x","criteria":["c"],"owner":"Luca"}}\n' },
    progress: { code: 1, stdout: '{"error":"mission_not_running","status":"paused"}\n' },
    finish: { code: 2, stdout: '{"error":"bad_input","detail":"x"}\n' },
    recover: { code: 0, stdout: '{"recovered":["M-1"]}\n' },
  };
  const envSeen: { file: string; text: string; mode: number }[] = [];
  const f = dockerFake((args) => {
    const i = args.indexOf('--env-file');
    if (i > 0) envSeen.push({ file: args[i + 1], text: readFileSync(args[i + 1], 'utf8'), mode: statSync(args[i + 1]).mode & 0o777 });
    return answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' };
  });
  const w = world({ proc: f.proc });
  assert.deepEqual(await w.fx.missions.halted(), { halted: false });
  const a = f.calls[0].args;
  const name = a[a.indexOf('--name') + 1];
  assert.match(name, /^axion-evolve-cli-[0-9a-f]{8}$/);
  const envFile = a[a.indexOf('--env-file') + 1];
  assert.deepEqual(a, ['run', '--rm', '-i', '--name', name, '--network', 'none', '--user', '999:999', '--log-opt', 'max-size=10m', '--log-opt', 'max-file=3',
    '-v', '/var/run/postgresql:/var/run/postgresql', '--env-file', envFile,
    '-w', '/app/server', 'axion-t4-app:abc123-20261127T000000Z', 'node', '--import', 'tsx', 'src/cli/evolve-missions.ts', 'halted']);
  // M8: DATABASE_URL comes from secrets/live.env (never rebuilt, never in argv), in a root-only file removed after the run
  assert.ok(envFile.startsWith(join(w.root, 'runner-cli') + '/'), envFile);
  assert.deepEqual(envSeen[0], { file: envFile, text: 'DATABASE_URL=postgresql:///axion?host=/var/run/postgresql&user=axion\n', mode: 0o600 });
  assert.ok(!existsSync(envFile), 'removed right after the run');
  assert.equal(statSync(join(w.root, 'runner-cli')).mode & 0o777, 0o700);
  assert.ok(!a.some((x) => x.includes('DATABASE_URL')));
  assert.deepEqual(await w.fx.missions.next(), { mission: { id: 'M-9', title: 't', text: 'x', criteria: ['c'], owner: 'Luca', origin: 'owner' } });
  const body = { by: 'gm', text: 'hi', evolve: { state: 'working' as const } };
  assert.deepEqual(await w.fx.missions.progress('M-9', body), { ok: false, refusal: { error: 'mission_not_running', status: 'paused' } });
  const p = f.calls.at(-1)!;
  assert.deepEqual(p.args.slice(-2), ['progress', 'M-9']);
  assert.deepEqual(JSON.parse(p.input), body);
  await assert.rejects(w.fx.missions.finish('M-9', { outcome: 'failed', text: 'x', evolve: {} }), /exit 2/);
  assert.deepEqual(await w.fx.missions.recover(), ['M-1']);
  // fail closed: a failing halt check is a halt
  answers.halted = { code: 1, stdout: '{"error":"failed","code":"ECONNREFUSED"}\n' };
  assert.equal((await w.fx.missions.halted()).halted, true);
  answers.halted = { code: 0, stdout: 'garbage\n' };
  assert.equal((await w.fx.missions.halted()).halted, true);
  for (const c of f.calls) assert.ok(!JSON.stringify(c.args).includes(SECRET));
  // M7: next reports the run halt itself
  answers.next = { code: 0, stdout: '{"mission":null,"halted":true,"reason":"global: owner"}\n' };
  assert.deepEqual(await w.fx.missions.next(), { mission: null, halted: 'global: owner' });
  answers.next = { code: 0, stdout: '{"mission":null}\n' };
  assert.deepEqual(await w.fx.missions.next(), { mission: null });
  // M6: file --owner --text (argv; not secret)
  answers.file = { code: 0, stdout: '{"id":"M-12"}\n' };
  assert.deepEqual(await w.fx.missions.file('admin', 'Make it denser.'), { id: 'M-12' });
  assert.deepEqual(f.calls.at(-1)!.args.slice(-5), ['src/cli/evolve-missions.ts', 'file', '--owner', 'admin', '--text', 'Make it denser.'].slice(-5));
  answers.file = { code: 1, stdout: '{"error":"owner_not_admin"}\n' };
  await assert.rejects(w.fx.missions.file('mina', 'x'), /owner_not_admin/);
  // M8: DATABASE_SCHEMA is passed too; a --database in state.json replaces only the database name
  writeFileSync(join(w.root, 'secrets', 'live.env'), 'DATABASE_URL=postgresql:///axion?host=/var/run/postgresql&user=axion\nDATABASE_SCHEMA=s1\nSESSION_SECRET=session-value-0123456789\n', { mode: 0o600 });
  writeFileSync(join(w.root, 'state.json'), JSON.stringify({ active: 'blue', activeImage: 'abc123-20261127T000000Z', activeSha: w.base, previousImage: null, database: 'axion_trial' }));
  await w.fx.missions.recover();
  assert.equal(envSeen.at(-1)!.text, 'DATABASE_URL=postgresql:///axion_trial?host=/var/run/postgresql&user=axion\nDATABASE_SCHEMA=s1\n');
  assert.ok(!envSeen.at(-1)!.text.includes('session-value'), 'only the two DB keys');
  writeFileSync(join(w.root, 'secrets', 'live.env'), 'SESSION_SECRET=session-value-0123456789\n', { mode: 0o600 });
  const n = f.calls.length;
  await assert.rejects(w.fx.missions.recover(), /no DATABASE_URL/);
  assert.equal(f.calls.length, n, 'nothing run without the live DATABASE_URL');
});

test('M2 guardDeploying: state.json deploying → the reason; none → null; an unreadable state.json → a reason (fail closed)', async () => {
  const w = world();
  assert.equal(await w.fx.guardDeploying(), null);
  writeFileSync(join(w.root, 'state.json'), JSON.stringify({ active: 'blue', activeImage: 'x', activeSha: null, previousImage: null, deploying: { sha: 'c'.repeat(40), step: 'watch', startedAt: '2026-11-27T10:00:00Z' } }));
  assert.match((await w.fx.guardDeploying())!, /deploying cccccccccccc at watch since 2026-11-27T10:00:00Z/);
  writeFileSync(join(w.root, 'state.json'), '{bad');
  assert.match((await w.fx.guardDeploying())!, /cannot be read/);
});

test('mission CLI: no live image in state.json → an error, nothing run', async () => {
  const f = dockerFake(() => ({ code: 0, stdout: '{}' }));
  const w = world({ proc: f.proc });
  writeFileSync(join(w.root, 'state.json'), JSON.stringify({ active: 'blue', activeImage: null, activeSha: null, previousImage: null }));
  await assert.rejects(w.fx.missions.next(), /live image/);
  assert.equal((await w.fx.missions.halted()).halted, true);
  assert.equal(f.calls.length, 0);
});

test('typecheck: the exported commit read-only at /cand in a no-network read-only container of the live image; tsc via node, never npm/npx, never over /app', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const f = dockerFake((args) => (args[0] === 'run'
    ? { code: 2, stdout: '== server\nsrc/x.ts(1,1): error TS2322: nope\nAXION-TC server=2 web=0\n' }
    : { code: 0 }));
  const w = world({ proc: f.proc });
  const r = await w.fx.typecheck({ changeDir: join(w.paths.changes, 'M-5', 'a1'), sha: w.base, name: 'M-5-a1' });
  assert.equal(r.ok, false);
  assert.match(r.log, /TS2322/);
  const run = f.calls.find((c) => c.args[0] === 'run')!.args;
  for (const flag of ['--network', 'none', '--read-only', '--cap-drop', 'ALL', '--user', '64999:64998']) assert.ok(run.includes(flag), flag);
  assert.ok(!run.includes('1000:1000'));
  const v = run[run.indexOf('-v') + 1];
  assert.equal(v, `${join(w.paths.changes, 'M-5', 'a1', 'check')}:/cand:ro`);
  assert.equal(run.filter((x) => x === '-v').length, 1, 'one mount only');
  assert.ok(!run.some((x) => /:\/app(\/|:|$)/.test(x)), 'nothing mounted over /app');
  assert.ok(run.includes('axion-t4-app:abc123-20261127T000000Z'));
  assert.equal(run.at(-1), TYPECHECK_SCRIPT);
  assert.match(TYPECHECK_SCRIPT, /node \/app\/server\/node_modules\/typescript\/bin\/tsc --noEmit -p \./);
  assert.match(TYPECHECK_SCRIPT, /node \/app\/web\/node_modules\/typescript\/bin\/tsc --noEmit -p \./);
  assert.doesNotMatch(TYPECHECK_SCRIPT, /\bnpm\b|\bnpx\b/);
  assert.ok(!existsSync(join(w.paths.changes, 'M-5', 'a1', 'check')), 'the exported check tree goes');
  const ok = dockerFake(() => ({ code: 0, stdout: 'AXION-TC server=0 web=0\n' }));
  const w2 = world({ proc: ok.proc });
  assert.equal((await w2.fx.typecheck({ changeDir: join(w2.paths.changes, 'M-5', 'a1'), sha: w2.base, name: 'M-5-a1' })).ok, true);
});

test('deploy: runs axion-guard with --approve, mirrors its history.jsonl steps for the sha, parses the JSON result line among others', async () => {
  const w = world();
  const sha = 'c'.repeat(40);
  const hist = join(w.root, 'history.jsonl');
  writeFileSync(hist, `${JSON.stringify({ at: '2026-11-27T00:00:00Z', sha, step: 'build', event: 'start' })}\n`); // older line: not mirrored
  const bin = join(w.root, 'fake-guard.mjs');
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
import { fstatSync, readFileSync as rf } from 'node:fs';
writeFileSync(${JSON.stringify(join(w.root, 'guard-argv.json'))}, JSON.stringify(process.argv.slice(2)));
const st = rf('/proc/self/stat', 'utf8'); const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
writeFileSync(${JSON.stringify(join(w.root, 'guard-proc.json'))}, JSON.stringify({ pid: process.pid, pgrp: Number(f[2]), sid: Number(f[3]),
  out: fstatSync(1).isFile(), err: fstatSync(2).isFile(), stdin: fstatSync(0).isCharacterDevice() }));
console.error('axion-guard: a log line on stderr');
console.error('{"outcome":"needs_owner","hits":["forged on stderr"]}');
const line = (o) => appendFileSync(${JSON.stringify(hist)}, JSON.stringify({ at: new Date().toISOString(), ...o }) + '\\n');
line({ sha: ${JSON.stringify(sha)}, step: 'build', event: 'start' });
line({ sha: 'd'.repeat(40), step: 'build', event: 'start' });
line({ sha: ${JSON.stringify(sha)}, step: 'build', event: 'end', ok: true, detail: 'axion-app:t' });
line({ sha: ${JSON.stringify(sha)}, step: 'record', event: 'outcome', outcome: 'live' });
console.log('deploying ...');
console.log(JSON.stringify({ outcome: 'live', image: 'axion-app:t' }));
console.log('live: {"outcome":"rolled_back"}');
console.log('{"outcome":"rejected","reason":"a later line, e.g. a candidate test printing JSON"}');
`);
  chmodSync(bin, 0o755);
  const fx = testEffects({ paths: w.paths, guardBin: bin, log: () => {}, uidGid: '999:999' });
  const steps: unknown[] = [];
  const a = await fx.deploy({ ref: 'incoming/evolve-M-1-a1', sha, approve: { sha, base: w.base } }, (s) => steps.push(s));
  assert.equal(a.code, 0);
  assert.deepEqual(a.result, { outcome: 'live', image: 'axion-app:t' });
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')), ['deploy', 'incoming/evolve-M-1-a1', '--approve', sha, '--approve-base', w.base]);
  assert.deepEqual(steps, [{ step: 'build', event: 'start' }, { step: 'build', event: 'end', ok: true, detail: 'axion-app:t' }]);
  // I4: its own session and process group, stdout/stderr into a file (no pipe), stdin /dev/null; the file goes afterwards
  const p = JSON.parse(readFileSync(join(w.root, 'guard-proc.json'), 'utf8'));
  const me = readFileSync('/proc/self/stat', 'utf8'); const mf = me.slice(me.lastIndexOf(')') + 2).split(' ');
  assert.equal(p.pgrp, p.pid, 'a process group leader');
  assert.equal(p.sid, p.pid, 'a session leader (setsid)');
  assert.notEqual(p.sid, Number(mf[3]));
  assert.deepEqual([p.out, p.err, p.stdin], [true, true, true]);
  assert.match(a.stderr, /a log line on stderr/);
  assert.equal(a.result!.outcome, 'live', 'stdout only, first JSON line: the forged stderr and later stdout lines are ignored');
  assert.deepEqual(readdirSync(join(w.root, 'runner-guard')), []);
  assert.deepEqual(await fx.guardOutcome(sha), { outcome: 'live' });
  assert.equal(await fx.guardOutcome(sha, '2999-01-01T00:00:00Z'), null);
  // only the FIRST JSON line of stdout counts (display only); a later one (the reason with candidate output) never
  assert.deepEqual(parseGuardResult('x\n{"outcome":"rejected","failedStep":"checks","reason":"r"}\nrejected at checks: r\n{"outcome":"live"}\n'), { outcome: 'rejected', failedStep: 'checks', reason: 'r' });
  assert.equal(parseGuardResult('x\n{"not":"it"}\n{"outcome":"live"}\n'), null, 'the first JSON line is not a result: nothing');
  assert.equal(parseGuardResult('axion-guard: error\n'), null);
});

test('guardBusy: a lock file of a live pid of this boot is busy; a dead pid or no file is not', async () => {
  const w = world();
  assert.equal(await w.fx.guardBusy(), false);
  writeFileSync(w.paths.guardLock, `${process.pid}\n\n`);
  assert.equal(await w.fx.guardBusy(), true);
  writeFileSync(w.paths.guardLock, '999999999\n\n');
  assert.equal(await w.fx.guardBusy(), false);
});

test('F5 guardLock and guardDeployState: the lock file as found (pid, its boot id, this boot, alive); state.json\'s deploying as it stands', async () => {
  const w = world();
  assert.equal(await w.fx.guardLock(), null);
  const boot = currentBootId();
  writeFileSync(w.paths.guardLock, `${process.pid}\n${boot}\n`);
  assert.deepEqual(await w.fx.guardLock(), { pid: process.pid, lockBoot: boot, currentBoot: boot, alive: true });
  const other = '0a1b2c3d-0000-4000-8000-000000000000';
  writeFileSync(w.paths.guardLock, `999999999\n${other}\n`);
  assert.deepEqual(await w.fx.guardLock(), { pid: 999999999, lockBoot: other, currentBoot: boot, alive: false });
  writeFileSync(w.paths.guardLock, '999999999\n');
  assert.equal((await w.fx.guardLock())!.lockBoot, '', 'a lock written before M3 has no boot id');
  writeFileSync(w.paths.guardLock, 'busy\nnot a boot id!\n');
  assert.deepEqual(await w.fx.guardLock(), { pid: null, lockBoot: '', currentBoot: boot, alive: false });
  assert.equal(await w.fx.guardDeployState(), null);
  writeFileSync(join(w.root, 'state.json'), JSON.stringify({ active: 'blue', activeImage: 'x', activeSha: null, previousImage: null, deploying: { sha: 'c'.repeat(40), step: 'build', startedAt: '2026-11-30T03:50:00Z' } }));
  assert.deepEqual(await w.fx.guardDeployState(), { sha: 'c'.repeat(40), step: 'build', startedAt: '2026-11-30T03:50:00Z' });
  writeFileSync(join(w.root, 'state.json'), '{bad');
  await assert.rejects(w.fx.guardDeployState(), /state\.json/);
});

test('F5 guardRollback: `axion-guard rollback` (argv only, a fake Guard); its exit code and output; its log files go; the default bin is never the installed Guard', async () => {
  const w = world();
  // world() passes no guardBin: the test default is a path that does not exist (never /usr/local/bin/axion-guard)
  const none = await w.fx.guardRollback();
  assert.equal(none.code, 1);
  assert.match(none.text, /could not be started/);
  const bin = join(w.root, 'fake-guard');
  writeFileSync(bin, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(w.root, 'guard-argv.json'))}, JSON.stringify(process.argv.slice(2)));
const f = ${JSON.stringify(join(w.root, 'state.json'))};
const { deploying, ...rest } = JSON.parse(readFileSync(f, 'utf8'));
writeFileSync(f, JSON.stringify(rest));
console.log('rolled back the unfinished deploy of ' + deploying.sha + ' (step ' + deploying.step + '): stopped the candidate slot green; blue unchanged');
`);
  chmodSync(bin, 0o755);
  writeFileSync(join(w.root, 'state.json'), JSON.stringify({ active: 'blue', activeImage: 'x', activeSha: null, previousImage: null, deploying: { sha: 'c'.repeat(40), step: 'build', startedAt: '2026-11-30T03:50:00Z' } }));
  const fx = testEffects({ paths: w.paths, guardBin: bin, log: () => {}, uidGid: '999:999' });
  const r = await fx.guardRollback();
  assert.equal(r.code, 0);
  assert.match(r.text, /rolled back the unfinished deploy of c{40} \(step build\)/);
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')), ['rollback']);
  assert.equal(await fx.guardDeployState(), null);
  assert.deepEqual(readdirSync(join(w.root, 'runner-guard')), []);
});

test('runner lock: a second holder gets null while the first holds it; released → free again', async () => {
  const w = world();
  const a = await w.fx.lock();
  assert.ok(a);
  assert.equal(await w.fx.lock(), null);
  await a!();
  const b = await w.fx.lock();
  assert.ok(b);
  await b!();
});

test('history: appended lines (mode 600) read back; trimmed to the newest HISTORY_KEEP', async () => {
  const w = world();
  for (let i = 0; i < HISTORY_KEEP + HISTORY_KEEP / 4 + 5; i++) await w.fx.appendHistory({ event: 'note', reason: `n${i}` });
  const h = await w.fx.readHistory();
  assert.ok(h.length <= HISTORY_KEEP + HISTORY_KEEP / 4, String(h.length));
  assert.equal(h.at(-1)!.reason, `n${HISTORY_KEEP + HISTORY_KEEP / 4 + 4}`);
  assert.equal(statSync(w.paths.history).mode & 0o777, 0o600);
  assert.ok(typeof h[0].at === 'string');
});

test('paused / writePaused / clearPaused', async () => {
  const w = world();
  assert.equal(await w.fx.paused(), null);
  await w.fx.writePaused('owner said so');
  assert.match((await w.fx.paused())!, /owner said so/);
  assert.equal(await w.fx.clearPaused(), true);
  assert.equal(await w.fx.paused(), null);
});

test('S11-R2: the approve marker: written 0600 in the runner root, read while its pid lives; a dead pid, an old or unparsable file is ignored and removed; clear removes only its own pid', async () => {
  const w = world();
  const file = join(w.root, 'APPROVE-WAITING');
  const fresh = () => new Date().toISOString();
  assert.equal(await w.fx.approveWaiting(), null);
  await w.fx.markApproveWaiting({ mission: 'M-7', pid: process.pid, since: fresh() });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const m = await w.fx.approveWaiting();
  assert.deepEqual({ mission: m?.mission, pid: m?.pid }, { mission: 'M-7', pid: process.pid });
  // another pid's clear leaves it; its own removes it
  await w.fx.clearApproveWaiting(process.pid + 1);
  assert.ok(existsSync(file));
  await w.fx.clearApproveWaiting(process.pid);
  assert.ok(!existsSync(file));
  // a dead pid (a process that has ended)
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  await w.fx.markApproveWaiting({ mission: 'M-7', pid: Number(dead.stdout), since: fresh() });
  assert.equal(await w.fx.approveWaiting(), null);
  assert.ok(!existsSync(file), 'the stale file is removed');
  // older than 3 h, though the pid lives
  await w.fx.markApproveWaiting({ mission: 'M-7', pid: process.pid, since: new Date(Date.now() - 4 * 3_600_000).toISOString() });
  assert.equal(await w.fx.approveWaiting(), null);
  assert.ok(!existsSync(file));
  // just under 3 h still counts
  await w.fx.markApproveWaiting({ mission: 'M-7', pid: process.pid, since: new Date(Date.now() - 2.9 * 3_600_000).toISOString() });
  assert.ok(await w.fx.approveWaiting());
  // unparsable or malformed
  for (const text of ['not json', '{"mission":"M-7"}', JSON.stringify({ mission: 'M 7;x', pid: process.pid, since: fresh() }), JSON.stringify({ mission: 'M-7', pid: process.pid, since: 'yesterday' })]) {
    writeFileSync(file, text);
    assert.equal(await w.fx.approveWaiting(), null, text);
    assert.ok(!existsSync(file), text);
  }
});

test('sweep: removes only the runner\'s own leftover containers and every change tree', async () => {
  const f = dockerFake((args) => (args[0] === 'ps'
    ? { code: 0, stdout: 'axion-front\naxion-blue\naxion-workshop-M-1-a1\naxion-evolve-tc-M-1-a1\naxion-evolve-cli-0a1b2c3d\naxion-egress\nother\n' }
    : { code: 0 }));
  const w = world({ proc: f.proc });
  mkdirSync(join(w.paths.changes, 'M-7', 'a1'), { recursive: true });
  const removed = await w.fx.sweep();
  const rm = f.calls.filter((c) => c.args[0] === 'rm').flatMap((c) => c.args.slice(2));
  assert.deepEqual(rm.sort(), ['axion-evolve-cli-0a1b2c3d', 'axion-evolve-tc-M-1-a1', 'axion-workshop-M-1-a1']);
  assert.ok(!existsSync(join(w.paths.changes, 'M-7')));
  assert.ok(removed.length >= 4);
});

test('commit refuses an engineer-made .git entry or an embedded repository (gitlink); injectFailure refuses a symlinked app.ts', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const a = await w.fx.exportTree('M-9', 1, w.base);
  mkdirSync(join(a, 'tree', 'web', 'sub', '.git'), { recursive: true });
  writeFileSync(join(a, 'tree', 'web', 'sub', '.git', 'HEAD'), 'ref: refs/heads/x\n');
  await assert.rejects(w.fx.commit({ changeDir: a, parent: w.base, message: 'x' }), /\.git entry/);
  const b = await w.fx.exportTree('M-9', 2, w.base);
  writeFileSync(join(b, 'tree', 'web', '.GIT'), 'gitdir: /etc\n');
  await assert.rejects(w.fx.commit({ changeDir: b, parent: w.base, message: 'x' }), /\.git entry/);
  const c = await w.fx.exportTree('M-9', 3, w.base);
  mkdirSync(join(c, 'tree', 'server', 'src'), { recursive: true });
  writeFileSync(join(w.root, 'app-real.ts'), readFileSync(new URL('../../server/src/app.ts', import.meta.url), 'utf8'));
  symlinkSync(join(w.root, 'app-real.ts'), join(c, 'tree', 'server', 'src', 'app.ts'));
  const eng = (await w.fx.commit({ changeDir: c, parent: w.base, message: 'eng' }))!;
  await assert.rejects(w.fx.injectFailure({ changeDir: c, parent: eng }), /not a regular file/);
  assert.equal(readFileSync(join(w.root, 'app-real.ts'), 'utf8'), readFileSync(new URL('../../server/src/app.ts', import.meta.url), 'utf8'), 'the link target is untouched');
});

test('killWorkers: removes the Workshop and typecheck containers only (never the Guard, the CLI or live objects)', async () => {
  const f = dockerFake((args) => (args[0] === 'ps'
    ? { code: 0, stdout: 'axion-front\naxion-blue\naxion-workshop-M-1-a1\naxion-workshop-M-1-a1-review\naxion-evolve-tc-M-1-a1\naxion-evolve-cli-0a1b2c3d\naxion-egress\naxion-workshop\n' }
    : { code: 0 }));
  const w = world({ proc: f.proc });
  const k = await w.fx.killWorkers();
  assert.deepEqual(k.sort(), ['axion-evolve-tc-M-1-a1', 'axion-workshop-M-1-a1', 'axion-workshop-M-1-a1-review']);
  assert.deepEqual(f.calls.filter((c) => c.args[0] === 'rm').map((c) => c.args.slice(2).sort()), [k.sort()]);
});

test('R31: the worker ids are looked up at run time (id -u/-g axion-ws), checked against getent (no login shell), never 1000 by default', async () => {
  const seen: string[] = [];
  const passwd: Record<string, string> = { 1000: 'thomas:x:1000:1000::/home/thomas:/bin/bash', 987: 'axion-ws:x:987:982::/nonexistent:/usr/sbin/nologin' };
  const mk = (ids: Record<string, string>) => async (cmd: string, args: string[]) => {
    seen.push([cmd, ...args].join(' '));
    if (cmd === 'id') return { code: ids[args.join(' ')] ? 0 : 1, stdout: `${ids[args.join(' ')] ?? ''}\n`, stderr: '', truncated: false };
    if (cmd === 'getent') return passwd[args[1]] ? { code: 0, stdout: `${passwd[args[1]]}\n`, stderr: '', truncated: false } : { code: 2, stdout: '', stderr: '', truncated: false };
    return realProc(cmd, args);
  };
  const { workerIdsOf } = await import('./effects.ts');
  assert.equal(await workerIdsOf(mk({ '-u axion-ws': '987', '-g axion-ws': '982' })), '987:982');
  assert.deepEqual(seen, ['id -u axion-ws', 'id -g axion-ws', 'getent passwd 987']);
  await assert.rejects(workerIdsOf(mk({ '-u axion-ws': '1000', '-g axion-ws': '1000' })), /login shell \/bin\/bash/);
  await assert.rejects(workerIdsOf(mk({})), /axion-ws/);
});

// ---- follow-up round (R41) ----

test('R41: every end live is also appended to went-live.jsonl (mode 600, never trimmed); wentLive reads the newest commit of a mission', async () => {
  const w = world();
  assert.equal(await w.fx.wentLive('M-1'), null);
  await w.fx.appendHistory({ event: 'end', mission: 'M-1', attempt: 1, commit: 'a'.repeat(40), outcome: 'live', reason: 'x' });
  await w.fx.appendHistory({ event: 'end', mission: 'M-2', attempt: 1, commit: 'b'.repeat(40), outcome: 'rolled_back', reason: 'x' });
  assert.equal(await w.fx.wentLive('M-1'), 'a'.repeat(40));
  assert.equal(await w.fx.wentLive('M-2'), null);
  assert.equal(await w.fx.wentLive('M-11'), null, 'no prefix match');
  assert.equal(statSync(w.paths.wentLive).mode & 0o777, 0o600);
  for (let i = 0; i < HISTORY_KEEP + HISTORY_KEEP / 4 + 5; i++) await w.fx.appendHistory({ event: 'note', reason: `n${i}` });
  assert.ok(!(await w.fx.readHistory()).some((e) => e.mission === 'M-1'), 'the history line is trimmed away');
  assert.equal(await w.fx.wentLive('M-1'), 'a'.repeat(40), 'the went-live record is not');
});

test('m5 (S3-R12): wentLive: no record file (ENOENT) → null; a record that cannot be read (a directory in its place) throws', async () => {
  const w = world();
  assert.ok(!existsSync(w.paths.wentLive));
  assert.equal(await w.fx.wentLive('M-1'), null);
  mkdirSync(w.paths.wentLive);
  await assert.rejects(w.fx.wentLive('M-1'), /EISDIR/);
});

test('R41 trimHistory: the newest lines plus every older held line that is still open; a closed or superseded held line goes', () => {
  const L = (e: Record<string, unknown>) => JSON.stringify({ at: '2026-11-27T10:00:00Z', ...e });
  const lines = [
    L({ event: 'held', mission: 'M-1', ref: 'incoming/evolve-M-1-a1' }),
    L({ event: 'held', mission: 'M-2', ref: 'incoming/evolve-M-2-a1' }),
    L({ event: 'end', mission: 'M-2', ref: 'incoming/evolve-M-2-a1', outcome: 'live' }),
    L({ event: 'held', mission: 'M-3', ref: 'incoming/evolve-M-3-a1' }),
    L({ event: 'claim', mission: 'M-3' }),
    ...Array.from({ length: 10 }, (_, i) => L({ event: 'note', reason: `n${i}` })),
  ];
  const t = trimHistory(lines, 10);
  assert.deepEqual(t, [lines[0], ...lines.slice(-10)]);
  assert.deepEqual(trimHistory(lines.slice(0, 3), 10), lines.slice(0, 3));
});

test('S11-R3 trimHistory: an end of a replay of the change (…-a1-r2) closes its held line; another attempt\'s or mission\'s end does not', () => {
  const L = (e: Record<string, unknown>) => JSON.stringify({ at: '2026-12-03T10:00:00Z', ...e });
  const lines = [
    L({ event: 'held', mission: 'M-1', ref: 'incoming/evolve-M-1-a1' }),
    L({ event: 'held', mission: 'M-2', ref: 'incoming/evolve-M-2-a1' }),
    L({ event: 'held', mission: 'M-3', ref: 'incoming/evolve-M-3-a1' }),
    L({ event: 'replayed', mission: 'M-1', ref: 'incoming/evolve-M-1-a1-r2' }),
    L({ event: 'end', mission: 'M-1', ref: 'incoming/evolve-M-1-a1-r2', outcome: 'live' }),
    L({ event: 'end', mission: 'M-2', ref: 'incoming/evolve-M-2-a2-r1', outcome: 'live' }),
    L({ event: 'end', mission: 'M-1', ref: 'incoming/evolve-M-3-a1-r1', outcome: 'live' }),
    ...Array.from({ length: 10 }, (_, i) => L({ event: 'note', reason: `n${i}` })),
  ];
  assert.deepEqual(trimHistory(lines, 10), [lines[1], lines[2], ...lines.slice(-10)]);
});

test('R41: an open held entry survives the history trim in appendHistory, so approve still finds it', async () => {
  const w = world();
  await w.fx.appendHistory({ event: 'held', mission: 'M-4', attempt: 1, ref: 'incoming/evolve-M-4-a1', commit: 'c'.repeat(40), base: w.base });
  for (let i = 0; i < HISTORY_KEEP + HISTORY_KEEP / 4 + 5; i++) await w.fx.appendHistory({ event: 'note', reason: `n${i}` });
  const h = await w.fx.readHistory();
  assert.ok(h.length <= HISTORY_KEEP + 1 + HISTORY_KEEP / 4);
  assert.equal(h[0].event, 'held');
  assert.equal(h[0].mission, 'M-4');
});

test('N5: the mission CLI env file is never left behind when the uid lookup fails (it is created after it)', async () => {
  const f = dockerFake(() => ({ code: 0, stdout: '{"halted":false}\n' }));
  const w = world({ proc: f.proc });
  const fx = testEffects({ paths: w.paths, proc: async (cmd, args, o) => (cmd === 'id' ? { code: 1, stdout: '', stderr: 'no such user', truncated: false } : f.proc(cmd, args, o)), log: () => {}, workerIds: '64999:64998' });
  await assert.rejects(fx.missions.recover(), /cannot look up the axion user/);
  const dir = join(w.root, 'runner-cli');
  assert.ok(!existsSync(dir) || readdirSync(dir).length === 0, 'no env file left');
  assert.equal(f.calls.length, 0);
});

// ---- step 3 (Task 5) ----

test('mission CLI step 3: next maps origin/idea/revertOf; an unknown origin → error; a revertOf with a short sha is dropped (the loop refuses it as unusable)', async () => {
  const idea = { title: 'Collapse the files list', goal: 'g'.repeat(20), check: 'a test checks it', area: ['web/src/features/mission'], why: 'signals' };
  const answers: Record<string, { code: number; stdout: string }> = {};
  const f = dockerFake((args) => answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' });
  const w = world({ proc: f.proc });
  const m = (extra: Record<string, unknown>) => ({ code: 0, stdout: `${JSON.stringify({ mission: { id: 'M-9', title: 't', text: 'x', criteria: [], owner: 'Luca', ...extra } })}\n` });
  answers.next = m({ origin: 'idea', idea });
  assert.deepEqual((await w.fx.missions.next()).mission, { id: 'M-9', title: 't', text: 'x', criteria: [], owner: 'Luca', origin: 'idea', idea });
  answers.next = m({ origin: 'idea', idea: { ...idea, area: 'web' } });
  assert.equal((await w.fx.missions.next()).mission!.idea, undefined, 'a malformed idea is dropped');
  answers.next = m({ origin: 'revert', revertOf: { mission: 'M-3', commit: 'a'.repeat(40) } });
  assert.deepEqual((await w.fx.missions.next()).mission!.revertOf, { mission: 'M-3', commit: 'a'.repeat(40) });
  for (const bad of [{ mission: 'M-3', commit: 'abc1234' }, { mission: 'X-3', commit: 'a'.repeat(40) }, { mission: 'M-3', commit: 'A'.repeat(40) }, 'M-3']) {
    answers.next = m({ origin: 'revert', revertOf: bad });
    const r = (await w.fx.missions.next()).mission!;
    assert.equal(r.origin, 'revert');
    assert.equal(r.revertOf, undefined, JSON.stringify(bad));
  }
  answers.next = m({});
  assert.equal((await w.fx.missions.next()).mission!.origin, 'owner', 'none → owner');
  answers.next = m({ origin: 'gm' });
  await assert.rejects(w.fx.missions.next(), /origin/);
});

test('mission CLI step 3: config (shape checked, throws on failure), sync (stdin, logged), settings-pause (reason on stdin ≤ 200, no --by, not in argv) and settings-resume', async () => {
  const answers: Record<string, { code: number; stdout: string }> = {
    config: { code: 0, stdout: '{"settings":null,"revertRequests":[{"mission":"M-1","commit":"' + 'a'.repeat(40) + '","by":"u-1"},{"mission":3}],"queuedIdeas":0}\n' },
    sync: { code: 0, stdout: '{"ok":true,"upserted":2,"skipped":0}\n' },
    'settings-pause': { code: 0, stdout: '{"ok":true,"settings":{}}\n' },
    'settings-resume': { code: 0, stdout: '{"ok":true,"settings":{}}\n' },
  };
  const f = dockerFake((args) => answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' });
  const logs: string[] = [];
  const w = world({ proc: f.proc });
  const fx = testEffects({ paths: w.paths, proc: f.proc, log: (m) => logs.push(m), uidGid: '999:999', workerIds: '64999:64998' });
  assert.deepEqual(await fx.missions.config(), { settings: null, revertRequests: [{ mission: 'M-1', commit: 'a'.repeat(40), by: 'u-1' }], queuedIdeas: 0 });
  for (const bad of [{ code: 2, stdout: '{"error":"usage","detail":"commands: …"}\n' }, { code: 1, stdout: '{"error":"failed","code":"ECONNREFUSED"}\n' },
    { code: 0, stdout: '{"settings":[],"revertRequests":[],"queuedIdeas":0}\n' }, { code: 0, stdout: '{"settings":null,"revertRequests":[],"queuedIdeas":-1}\n' }, { code: 0, stdout: 'garbage\n' }]) {
    answers.config = bad;
    await assert.rejects(fx.missions.config(), /config/, bad.stdout);
  }
  const payload = { changes: [], runner: { at: '2026-11-27T10:00:00.000Z', paused: null, quotaUntil: null, streak: 0, changesToday: 0,
    limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false }, blockedAreas: [], lastIdeaAt: null } };
  await fx.missions.sync(payload);
  assert.deepEqual(JSON.parse(f.calls.at(-1)!.input), payload);
  assert.ok(logs.some((l) => l === 'sync: {"ok":true,"upserted":2,"skipped":0}'), logs.join(' | '));
  answers.sync = { code: 2, stdout: '{"error":"bad_input"}\n' };
  await assert.rejects(fx.missions.sync(payload), /sync/);
  await fx.missions.settingsPause(`C7 proof ${'r'.repeat(300)}`);
  const sp = f.calls.at(-1)!;
  assert.deepEqual(sp.args.slice(sp.args.indexOf('src/cli/evolve-missions.ts') + 1), ['settings-pause']);
  assert.equal(JSON.parse(sp.input).reason.length, 200);
  assert.ok(JSON.parse(sp.input).reason.startsWith('C7 proof'));
  await fx.missions.settingsResume();
  assert.deepEqual(f.calls.at(-1)!.args.slice(-1), ['settings-resume']);
  answers['settings-pause'] = { code: 1, stdout: '{"error":"no_admin"}\n' };
  await assert.rejects(fx.missions.settingsPause('x'), /no_admin/);
});

test('patchId: the same change on two different bases gives the same id', async () => {
  const w = world();
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const mk = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'evolve-pid-'));
    for (const [f, t] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), t); }
    const idx = join(dir, '..', `idx-${randomBytes(4).toString('hex')}`);
    const e = { ...env, GIT_DIR: w.repo, GIT_WORK_TREE: dir, GIT_INDEX_FILE: idx };
    spawnSync('git', ['add', '-A'], { env: e });
    const tree = spawnSync('git', ['write-tree'], { env: e, encoding: 'utf8' }).stdout.trim();
    return spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', tree, '-m', 'x'], { env: e, encoding: 'utf8' }).stdout.trim();
  };
  // base 2 moved the changed lines further down (other line numbers and blob ids; the same three context lines)
  const ctx = 'const p1 = 1;\nconst p2 = 2;\nconst p3 = 3;\n';
  const pad = Array.from({ length: 12 }, (_, i) => `const q${i} = ${i};`).join('\n') + '\n';
  const base1 = mk({ 'web/src/a.ts': `${ctx}export const a = 1;\n`, 'web/src/b.ts': 'b\n' });
  const ch1 = mk({ 'web/src/a.ts': `${ctx}export const a = 2;\n`, 'web/src/b.ts': 'b\n' });
  const base2 = mk({ 'web/src/a.ts': `${pad}${ctx}export const a = 1;\n`, 'web/src/b.ts': 'other\n', 'c.md': 'c\n' });
  const ch2 = mk({ 'web/src/a.ts': `${pad}${ctx}export const a = 2;\n`, 'web/src/b.ts': 'other\n', 'c.md': 'c\n' });
  const ch3 = mk({ 'web/src/a.ts': `${ctx}export const a = 3;\n`, 'web/src/b.ts': 'b\n' });
  const d1 = (await w.fx.diff(join(w.root, 'nochange'), base1, ch1)).text;
  const d2 = (await w.fx.diff(join(w.root, 'nochange'), base2, ch2)).text;
  const d3 = (await w.fx.diff(join(w.root, 'nochange'), base1, ch3)).text;
  assert.notEqual(d1, d2, 'different bases give different diff texts');
  const p1 = await w.fx.patchId(d1);
  assert.match(p1, /^[0-9a-f]{40}$/);
  assert.equal(await w.fx.patchId(d2), p1);
  assert.notEqual(await w.fx.patchId(d3), p1);
  await assert.rejects(w.fx.patchId(''), /patch-id/);
});

test('quota and churn files are mode 600; churn is never trimmed (2000 lines kept); an unreadable quota file is a pause', async () => {
  const w = world();
  assert.equal(await w.fx.quotaPause(), null);
  await w.fx.writeQuotaPause(Date.parse('2026-11-27T12:00:00Z'), 'usage limit');
  assert.deepEqual(await w.fx.quotaPause(), { until: Date.parse('2026-11-27T12:00:00Z'), reason: 'usage limit' });
  assert.equal(statSync(w.paths.quota).mode & 0o777, 0o600);
  writeFileSync(w.paths.quota, '{torn');
  const q = await w.fx.quotaPause();
  assert.ok(q && q.until > Date.now(), 'fail closed: an unreadable quota file pauses');
  assert.match(q!.reason, /cannot be read/);
  await w.fx.clearQuotaPause();
  assert.equal(await w.fx.quotaPause(), null);
  await w.fx.clearQuotaPause();
  for (let i = 0; i < 2000; i++) await w.fx.appendChurn({ kind: 'rejected', mission: `M-${i}`, commit: 'a'.repeat(40), patchId: 'b'.repeat(40), areas: ['web/src'] });
  assert.equal(statSync(w.paths.churn).mode & 0o777, 0o600);
  const c = await w.fx.readChurn();
  assert.equal(c.length, 2000);
  assert.equal(c[0].mission, 'M-0');
  assert.equal(c[1999].mission, 'M-1999');
  assert.ok(typeof c[0].at === 'string');
  writeFileSync(w.paths.churn, `${readFileSync(w.paths.churn, 'utf8')}{torn\n{"kind":"bogus"}\n`);
  assert.equal((await w.fx.readChurn()).length, 2000, 'torn or malformed lines are skipped');
});

test('guardLines: the parsed lines of the last 4 MB of the Guard history (a cut first line dropped); writeScorecard is mode 600', async () => {
  const w = world();
  assert.deepEqual(await w.fx.guardLines(), []);
  const line = (i: number) => JSON.stringify({ at: '2026-11-27T10:00:00.000Z', sha: 'a'.repeat(40), step: 'checks', event: 'end', ok: true, detail: `passed ${i} (baseline 1) ${'p'.repeat(200)}` });
  const n = Math.ceil((5 * 1024 * 1024) / line(0).length);
  writeFileSync(w.paths.guardHistory, `${Array.from({ length: n }, (_, i) => line(i)).join('\n')}\n{torn`);
  const g = await w.fx.guardLines() as { detail: string }[];
  assert.ok(g.length < n && g.length > n / 2, String(g.length));
  assert.match(g.at(-1)!.detail, new RegExp(`^passed ${n - 1} `));
  await w.fx.writeScorecard({ changes: [], runner: { at: 'x' } as never });
  assert.equal(statSync(w.paths.scorecard).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(w.paths.scorecard, 'utf8')).changes, []);
});

// ---- step 3 (Task 6) ----

test('mission CLI step 3: signals (shape checked, no text kept), file --origin idea (the idea on stdin only), settings-set (the patch on stdin, no --by)', async () => {
  const idea = { title: 'Collapse the files list', goal: 'g'.repeat(20), check: 'a test checks it', area: ['web/src/features/mission'], why: 'signals' };
  const answers: Record<string, { code: number; stdout: string }> = {
    signals: { code: 0, stdout: `${JSON.stringify({ halts: [{ scope: 'global', target: '*', halted: true, reason: 'r', at: '2026-11-27T09:00:00.000Z' }, { scope: 3 }],
      missions: [{ id: 'M-1', title: 't', origin: 'idea', state: null, status: 'running', updatedAt: '2026-11-27T09:00:00.000Z', text: 'MEMBER TEXT' },
        { id: 'M-2', title: 'u', origin: 'revert', state: 'live', status: 'completed', updatedAt: '2026-11-27T09:00:00.000Z', revertOf: { mission: 'M-1', commit: 'a'.repeat(40) } }, { id: 4 }] })}\n` },
    file: { code: 0, stdout: '{"id":"M-12"}\n' },
    'settings-set': { code: 0, stdout: '{"ok":true,"settings":{"ideasEnabled":true}}\n' },
  };
  const f = dockerFake((args) => answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' });
  const w = world({ proc: f.proc });
  const s = await w.fx.missions.signals();
  assert.deepEqual(s.halts, [{ scope: 'global', target: '*', halted: true, reason: 'r', at: '2026-11-27T09:00:00.000Z' }]);
  assert.deepEqual(s.missions, [{ id: 'M-1', title: 't', origin: 'idea', state: null, status: 'running', updatedAt: '2026-11-27T09:00:00.000Z' },
    { id: 'M-2', title: 'u', origin: 'revert', state: 'live', status: 'completed', updatedAt: '2026-11-27T09:00:00.000Z', revertOf: { mission: 'M-1', commit: 'a'.repeat(40) } }]);
  assert.ok(!JSON.stringify(s).includes('MEMBER TEXT'));
  const args = (c: { args: string[] }) => c.args.slice(c.args.indexOf('src/cli/evolve-missions.ts') + 1);
  assert.deepEqual(await w.fx.missions.fileIdea(idea), { id: 'M-12' });
  assert.deepEqual(args(f.calls.at(-1)!), ['file', '--origin', 'idea']);
  assert.deepEqual(JSON.parse(f.calls.at(-1)!.input), idea);
  await w.fx.missions.settingsSet({ ideasEnabled: false });
  assert.deepEqual(args(f.calls.at(-1)!), ['settings-set']);
  assert.equal(f.calls.at(-1)!.input, '{"ideasEnabled":false}');
  for (const [cmd, bad] of [['signals', { code: 0, stdout: '{"halts":{},"missions":[]}\n' }], ['signals', { code: 1, stdout: '{"error":"failed"}\n' }],
    ['file', { code: 2, stdout: '{"error":"bad_input"}\n' }], ['file', { code: 0, stdout: '{"id":"x y"}\n' }], ['settings-set', { code: 2, stdout: '{"error":"bad_input"}\n' }]] as const) {
    answers[cmd] = bad;
    const p = cmd === 'signals' ? w.fx.missions.signals() : cmd === 'file' ? w.fx.missions.fileIdea(idea) : w.fx.missions.settingsSet({ ideasEnabled: true });
    await assert.rejects(p, new RegExp(cmd), `${cmd} ${bad.stdout}`);
  }
  // S3-R12 (m2): a filing that stopped partway names the mission that now exists (the error carries it for the idea line)
  answers.file = { code: 1, stdout: '{"error":"staffing_unfinished","id":"M-13","code":"ERROR"}\n' };
  const e = await w.fx.missions.fileIdea(idea).then(() => null, (x: unknown) => x as Error & { mission?: string });
  assert.match(e?.message ?? '', /staffing_unfinished \(mission M-13\)/);
  assert.equal(e?.mission, 'M-13');
  answers.file = { code: 1, stdout: '{"error":"staffing_unfinished","id":"--x"}\n' };
  const e2 = await w.fx.missions.fileIdea(idea).then(() => null, (x: unknown) => x as Error & { mission?: string });
  assert.equal(e2?.mission, undefined, 'only a mission id is carried');
});

test('rawSignals: docker logs --tail 2000 of the active slot (no secret in argv), the Guard and runner history, BACKLOG.md from the exported tree (a regular file only), the CLI signals', async () => {
  const f = dockerFake((args) => {
    if (args[0] === 'logs') return { code: 0, stdout: '{"level":50,"msg":"boom"}\n', stderr: '{"level":60,"msg":"fatal"}\n' };
    if (args.includes('signals')) return { code: 0, stdout: '{"halts":[],"missions":[]}\n' };
    return { code: 1, stdout: '' };
  });
  const w = world({ proc: f.proc });
  writeFileSync(w.paths.guardHistory, `${JSON.stringify({ at: '2026-11-27T10:00:00.000Z', sha: 'a'.repeat(40), event: 'outcome', outcome: 'live' })}\n`);
  await w.fx.appendHistory({ event: 'note', reason: 'n' });
  const dir = join(w.paths.changes, 'idea-20261127100000', 'a1');
  mkdirSync(join(dir, 'tree', 'web', 'docs', 'improve'), { recursive: true });
  writeFileSync(join(dir, 'tree', 'web', 'docs', 'improve', 'BACKLOG.md'), '# Backlog\n- collapse long lists\n');
  const r = await w.fx.rawSignals(dir);
  const logs = f.calls.find((c) => c.args[0] === 'logs')!;
  assert.deepEqual(logs.args, ['logs', '--tail', '2000', 'axion-t4-blue']);
  for (const c of f.calls) assert.ok(!c.args.join(' ').includes(SECRET));
  assert.match(r.logs, /"msg":"boom"/);
  assert.match(r.logs, /"msg":"fatal"/);
  assert.deepEqual(r.guard, [{ at: '2026-11-27T10:00:00.000Z', sha: 'a'.repeat(40), event: 'outcome', outcome: 'live' }]);
  assert.equal(r.runner.at(-1)!.reason, 'n');
  assert.equal(r.backlog, '# Backlog\n- collapse long lists\n');
  assert.deepEqual(r.cli, { halts: [], missions: [] });
  // a symlinked BACKLOG.md is not followed; a failing docker logs leaves the logs empty (its output never reaches a log line)
  const g = dockerFake((args) => (args[0] === 'logs' ? { code: 1, stdout: '', stderr: `Error: ${SECRET}` } : { code: 0, stdout: '{"halts":[],"missions":[]}\n' }));
  const w2 = world({ proc: g.proc });
  const dir2 = join(w2.paths.changes, 'idea-20261127100000', 'a1');
  mkdirSync(join(dir2, 'tree', 'web', 'docs', 'improve'), { recursive: true });
  symlinkSync(join(w2.root, 'secrets', 'workshop.env'), join(dir2, 'tree', 'web', 'docs', 'improve', 'BACKLOG.md'));
  const r2 = await w2.fx.rawSignals(dir2);
  assert.equal(r2.backlog, '');
  assert.equal(r2.logs, '');
  assert.ok(!w2.logs.join('\n').includes(SECRET), 'the docker logs error text is never logged');
});

// ---- step 3 (Task 7): the thumbs-down revert, built in the bare repo.git (merge-tree + commit-tree, no worktree) ----

/** a commit on `parent` in repo.git with `files` changed (null = deleted), built with a temporary index (no worktree) */
function commitOn(w: ReturnType<typeof world>, parent: string, files: Record<string, string | null>, subject = 'change', parents: string[] = [parent]): string {
  const idx = join(w.root, `idx-${randomBytes(4).toString('hex')}`);
  const env = { PATH: process.env.PATH, GIT_DIR: w.repo, GIT_INDEX_FILE: idx, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', HOME: '/nonexistent',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const run = (args: string[], input?: string) => {
    const r = spawnSync('git', args, { env, encoding: 'utf8', input });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  run(['read-tree', parent]);
  for (const [f, text] of Object.entries(files)) {
    if (text === null) run(['update-index', '--force-remove', '--', f]);
    else run(['update-index', '--add', '--cacheinfo', `100644,${run(['hash-object', '-w', '--stdin'], text)},${f}`]);
  }
  const tree = run(['write-tree']);
  return run(['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-F', '-'], `${subject}\n`);
}
const treeOf = (w: ReturnType<typeof world>, c: string) => git(w.repo, ['rev-parse', `${c}^{tree}`]);
const fileAt = (w: ReturnType<typeof world>, c: string, f: string) => spawnSync('git', ['--git-dir', w.repo, 'show', `${c}:${f}`], { encoding: 'utf8' });

test('revertCommit: a clean revert of the tip and of a commit under a later unrelated commit → ok, parent = live, tree = live minus the target\'s change', async () => {
  const w = world();
  const T = commitOn(w, w.base, { 'web/src/a.ts': 'export const a = 2;\n', 'web/src/b.ts': 'export const b = 1;\n' }, 'evolve(M-1): Make a two');
  const message = `This reverts commit ${T} (owner thumbs-down on M-1).\n`;
  // the tip
  const r1 = await w.fx.revertCommit({ id: 'M-5', target: T, live: T, message });
  assert.equal(r1.kind, 'ok', JSON.stringify(r1));
  if (r1.kind !== 'ok') return;
  assert.equal(git(w.repo, ['rev-parse', `${r1.sha}^`]), T, 'parent = live');
  assert.equal(git(w.repo, ['rev-list', '--parents', '-n', '1', r1.sha]).split(' ').length, 2, 'one parent');
  assert.equal(treeOf(w, r1.sha), treeOf(w, w.base), 'the tip reverted = its parent\'s tree');
  assert.equal(r1.parent, w.base);
  assert.equal(git(w.repo, ['log', '-1', '--format=%B', r1.sha]), `Revert "evolve(M-1): Make a two"\n\nThis reverts commit ${T} (owner thumbs-down on M-1).`);
  assert.equal(git(w.repo, ['log', '-1', '--format=%an <%ae>|%cn <%ce>', r1.sha]), 'axion-evolve revert <evolve@axion.invalid>|axion-evolve revert <evolve@axion.invalid>');
  assert.equal(r1.changeDir, join(w.paths.changes, 'M-5', 'a1'));
  assert.deepEqual(readdirSync(r1.changeDir), [], 'the change directory is created empty (no objects dir: F14)');
  // under a later unrelated commit
  const U = commitOn(w, T, { 'web/src/c.ts': 'export const c = 1;\n' }, 'evolve(M-2): add c');
  const r2 = await w.fx.revertCommit({ id: 'M-6', target: T, live: U, message });
  assert.equal(r2.kind, 'ok', JSON.stringify(r2));
  if (r2.kind !== 'ok') return;
  assert.equal(git(w.repo, ['rev-parse', `${r2.sha}^`]), U);
  assert.equal(fileAt(w, r2.sha, 'web/src/a.ts').stdout, 'export const a = 1;\n');
  assert.notEqual(fileAt(w, r2.sha, 'web/src/b.ts').status, 0, 'b.ts (added by the target) is gone');
  assert.equal(fileAt(w, r2.sha, 'web/src/c.ts').stdout, 'export const c = 1;\n', 'the later change stays');
  assert.equal(git(w.repo, ['rev-parse', 'refs/heads/evolve/main']), w.base, 'no ref moved');
  assert.equal(await w.fx.isAncestor(T, U), true);
  assert.equal(await w.fx.isAncestor(U, T), false);
  // the revert's diff reads repo.git directly (the empty change directory has no scratch objects)
  const d = await w.fx.diff(r2.changeDir, U, r2.sha);
  assert.deepEqual(d.files.map((f) => `${f.status} ${f.path}`).sort(), ['D web/src/b.ts', 'M web/src/a.ts']);
});

// ---- step 11 (S11-R3): approve replays the held commit onto a moved evolve/main (a throw-away worktree, git patch-id bound) ----

/** `git diff a b | git patch-id --stable` computed by the test itself */
function patchIdOf(w: ReturnType<typeof world>, a: string, b: string): string {
  const d = git(w.repo, ['diff', a, b]);
  return git(w.repo, ['patch-id', '--stable'], `${d}\n`).split(/\s+/)[0];
}
/** the repo's worktrees (porcelain): a bare repo with no extra worktree lists exactly one */
const worktrees = (w: ReturnType<typeof world>) => git(w.repo, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree '));
const replayDirs = (w: ReturnType<typeof world>) => (existsSync(w.paths.changes) ? readdirSync(w.paths.changes).filter((x) => x.startsWith('.replay-')) : []);
const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
const linesWith = (o: Record<number, string>) => `${TEN.map((l, i) => o[i + 1] ?? l).join('\n')}\n`;

test('S11-R3 replayHeld (real git): a clean pick onto a moved main → ok, equal patch ids (as git computes them), the ref set, parent = live, author kept; no worktree left', async () => {
  const w = world();
  const held = commitOn(w, w.base, { 'web/src/a.ts': 'export const a = 2;\n', 'web/src/b.ts': 'export const b = 1;\n' }, 'evolve(M-1): a two');
  const live = commitOn(w, w.base, { 'web/src/c.ts': 'export const c = 1;\n' }, 'evolve(M-2): add c');
  git(w.repo, ['update-ref', 'refs/heads/evolve/main', live]);
  const headBefore = readFileSync(join(w.repo, 'HEAD'), 'utf8');
  const r = await w.fx.replayHeld({ commit: held, base: w.base, onto: live, ref: 'incoming/evolve-M-1-a1-r1' });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) return;
  assert.equal(r.heldPatchId, r.replayedPatchId);
  assert.equal(r.heldPatchId, patchIdOf(w, w.base, held), 'the held id is git\'s id of base..commit');
  assert.equal(r.replayedPatchId, patchIdOf(w, live, r.sha), 'the replayed id is git\'s id of live..replayed');
  assert.equal(git(w.repo, ['rev-parse', 'refs/heads/incoming/evolve-M-1-a1-r1']), r.sha);
  assert.equal(git(w.repo, ['rev-parse', `${r.sha}^`]), live, 'one commit on the live commit');
  assert.equal(git(w.repo, ['rev-list', '--parents', '-n', '1', r.sha]).split(' ').length, 2);
  assert.equal(fileAt(w, r.sha, 'web/src/a.ts').stdout, 'export const a = 2;\n');
  assert.equal(fileAt(w, r.sha, 'web/src/c.ts').stdout, 'export const c = 1;\n');
  assert.equal(git(w.repo, ['log', '-1', '--format=%an|%cn <%ce>|%s', r.sha]), 't|axion-evolve replay <evolve@axion.invalid>|evolve(M-1): a two');
  assert.equal(git(w.repo, ['rev-parse', 'refs/heads/evolve/main']), live, 'evolve/main untouched');
  assert.equal(readFileSync(join(w.repo, 'HEAD'), 'utf8'), headBefore, 'repo.git HEAD untouched');
  assert.equal(worktrees(w).length, 1, 'only the main entry');
  assert.deepEqual(replayDirs(w), []);
  // the ref is create-only: a second replay to the same ref is refused and changes nothing
  const again = await w.fx.replayHeld({ commit: held, base: w.base, onto: live, ref: 'incoming/evolve-M-1-a1-r1' });
  assert.deepEqual(again, { ok: false, reason: 'the replay ref exists already' });
  assert.equal(git(w.repo, ['rev-parse', 'refs/heads/incoming/evolve-M-1-a1-r1']), r.sha);
});

test('S11-R3 replayHeld (real git): a conflicting pick → ok:false (conflicts in 1 file), no ref, no worktree left; a clean pick whose patch id differs → ok:false, no ref', async () => {
  const w = world();
  const held = commitOn(w, w.base, { 'web/src/a.ts': 'export const a = 2;\n' }, 'evolve(M-1): a two');
  const live = commitOn(w, w.base, { 'web/src/a.ts': 'export const a = 3;\n' }, 'evolve(M-2): a three');
  const r = await w.fx.replayHeld({ commit: held, base: w.base, onto: live, ref: 'incoming/evolve-M-1-a1-r1' });
  assert.deepEqual(r, { ok: false, reason: 'the cherry-pick conflicts in 1 file' });
  assert.throws(() => git(w.repo, ['rev-parse', '--verify', 'refs/heads/incoming/evolve-M-1-a1-r1']), 'no ref');
  assert.equal(worktrees(w).length, 1, 'git worktree list: only the main entry');
  assert.deepEqual(replayDirs(w), []);
  assert.ok(!existsSync(join(w.repo, 'worktrees')) || readdirSync(join(w.repo, 'worktrees')).length === 0, 'no worktree admin dir left');

  // Review Focus 3: git merges cleanly, but the live change sits in the held patch's context: another patch id → nothing kept
  const w2 = world();
  const b2 = commitOn(w2, w2.base, { 'web/src/t.txt': linesWith({}) }, 'ten lines');
  const held2 = commitOn(w2, b2, { 'web/src/t.txt': linesWith({ 6: 'line six (held)' }) }, 'evolve(M-1): six');
  const live2 = commitOn(w2, b2, { 'web/src/t.txt': linesWith({ 4: 'line four (live)' }) }, 'evolve(M-2): four');
  const r2 = await w2.fx.replayHeld({ commit: held2, base: b2, onto: live2, ref: 'incoming/evolve-M-1-a1-r1' });
  assert.deepEqual(r2, { ok: false, reason: 'the replayed patch differs from the approved one (git patch-id)' });
  assert.throws(() => git(w2.repo, ['rev-parse', '--verify', 'refs/heads/incoming/evolve-M-1-a1-r1']), 'no ref');
  assert.equal(worktrees(w2).length, 1);
  assert.deepEqual(replayDirs(w2), []);
  // the same pick with the live change outside the context: the same patch id → ok
  const live3 = commitOn(w2, b2, { 'web/src/t.txt': linesWith({ 1: 'line one (live)' }) }, 'evolve(M-3): one');
  const r3 = await w2.fx.replayHeld({ commit: held2, base: b2, onto: live3, ref: 'incoming/evolve-M-1-a1-r2' });
  assert.equal(r3.ok, true, JSON.stringify(r3));
  assert.equal(worktrees(w2).length, 1);
});

test('revert of a commit later commits depend on → conflict with the file', async () => {
  const w = world();
  const T = commitOn(w, w.base, { 'web/src/a.ts': 'export const a = 2;\n' }, 'evolve(M-1): a two');
  const D = commitOn(w, T, { 'web/src/a.ts': 'export const a = 3;\n' }, 'evolve(M-2): a three');
  const r = await w.fx.revertCommit({ id: 'M-5', target: T, live: D, message: 'x\n' });
  assert.deepEqual(r, { kind: 'conflict', files: ['web/src/a.ts'] });
  assert.ok(!existsSync(join(w.paths.changes, 'M-5')), 'no change directory for a conflict');
});

test('an already reverted change → noop', async () => {
  const w = world();
  const T = commitOn(w, w.base, { 'web/src/a.ts': 'export const a = 2;\n' }, 'evolve(M-1): a two');
  const U = commitOn(w, T, { 'web/src/c.ts': 'c\n' });
  const r1 = await w.fx.revertCommit({ id: 'M-5', target: T, live: U, message: 'x\n' });
  assert.equal(r1.kind, 'ok');
  if (r1.kind !== 'ok') return;
  // the target is still an ancestor of the revert: only the tree tells it is gone
  assert.equal(await w.fx.isAncestor(T, r1.sha), true);
  const r2 = await w.fx.revertCommit({ id: 'M-6', target: T, live: r1.sha, message: 'x\n' });
  assert.equal(r2.kind, 'noop');
  assert.match(r2.kind === 'noop' ? r2.why : '', /already gone from the live code/);
});

test('a merge commit → refused (also a root commit); a non-sha is an error', async () => {
  const w = world();
  const A1 = commitOn(w, w.base, { 'web/src/a.ts': 'export const a = 2;\n' });
  const B1 = commitOn(w, w.base, { 'web/src/b.ts': 'b\n' });
  const M = commitOn(w, A1, { 'web/src/b.ts': 'b\n' }, 'merge', [A1, B1]);
  const r = await w.fx.revertCommit({ id: 'M-5', target: M, live: M, message: 'x\n' });
  assert.deepEqual(r, { kind: 'refused', why: 'a merge commit is not reverted automatically' });
  const root = await w.fx.revertCommit({ id: 'M-5', target: w.base, live: A1, message: 'x\n' });
  assert.equal(root.kind, 'refused');
  await assert.rejects(w.fx.revertCommit({ id: 'M-5', target: `${A1}^`, live: A1, message: 'x\n' }), /40-char/);
  await assert.rejects(w.fx.isAncestor('HEAD', A1), /40-char/);
});

test('mission CLI step 3: file --origin revert (--of/--commit/--by in argv, never stdin), revert_exists → {exists}, staffing_unfinished and other refusals throw', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { file: { code: 0, stdout: '{"id":"M-21"}\n' } };
  const f = dockerFake((args) => answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' });
  const w = world({ proc: f.proc });
  const req = { mission: 'M-3', commit: 'c'.repeat(40), by: 'u-abc123' };
  assert.deepEqual(await w.fx.missions.fileRevert(req), { id: 'M-21' });
  const c = f.calls.at(-1)!;
  assert.deepEqual(c.args.slice(c.args.indexOf('src/cli/evolve-missions.ts') + 1), ['file', '--origin', 'revert', '--of', 'M-3', '--commit', 'c'.repeat(40), '--by', 'u-abc123']);
  answers.file = { code: 1, stdout: '{"error":"revert_exists","id":"M-20"}\n' };
  assert.deepEqual(await w.fx.missions.fileRevert(req), { exists: 'M-20' });
  answers.file = { code: 1, stdout: '{"error":"staffing_unfinished","id":"M-22","code":"ERROR"}\n' };
  await assert.rejects(w.fx.missions.fileRevert(req), /staffing_unfinished.*M-22/);
  answers.file = { code: 1, stdout: '{"error":"not_live"}\n' };
  await assert.rejects(w.fx.missions.fileRevert(req), /not_live/);
  const n = f.calls.length;
  for (const bad of [{ ...req, mission: 'M-3; rm' }, { ...req, commit: 'c'.repeat(39) }, { ...req, by: '--help' }]) {
    await assert.rejects(w.fx.missions.fileRevert(bad), /revert request/);
  }
  assert.equal(f.calls.length, n, 'a malformed request never reaches the CLI');
});

// ---- step 4 (Task 4): the proof check's effects ----
/** a fake axion-guard: records its argv, appends `lines` to history.jsonl (with `at`), prints `stdout`, exits `code` */
function fakeGuard(w: ReturnType<typeof world>, o: { code: number; lines?: object[]; stdout?: string }) {
  const bin = join(w.root, `fake-guard-${randomBytes(3).toString('hex')}.mjs`);
  const hist = join(w.root, 'history.jsonl');
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(w.root, 'guard-argv.json'))}, JSON.stringify(process.argv.slice(2)));
for (const l of ${JSON.stringify(o.lines ?? [])}) appendFileSync(${JSON.stringify(hist)}, JSON.stringify({ at: new Date().toISOString(), ...l }) + '\\n');
console.log(${JSON.stringify(o.stdout ?? '')});
console.error('axion-guard: test log');
process.exit(${o.code});
`);
  chmodSync(bin, 0o755);
  return testEffects({ paths: w.paths, guardBin: bin, log: () => {}, uidGid: '999:999' });
}

test('guardTest: the argv (plain script names, empty lists omitted); results from the history `test` end event of the sha, never stdout; exit 4 busy; errors fail closed', async () => {
  const w = world();
  const sha = 'c'.repeat(40);
  const results = [{ file: 'web/scripts/x-check.mjs', kind: 'script', pass: false, seconds: 3 }, { file: 'server/test/n.test.ts', kind: 'server', pass: true, seconds: 9 }];
  // an older end line of the same sha (before this run) must not count
  writeFileSync(join(w.root, 'history.jsonl'), `${JSON.stringify({ at: '2026-11-27T00:00:00Z', sha, step: 'test', event: 'end', ok: true, results: [{ file: 'web/scripts/x-check.mjs', pass: true }] })}\n`);
  const ok = fakeGuard(w, { code: 0, stdout: JSON.stringify({ sha, ok: true, results: results.map((r) => ({ ...r, pass: true })) }),
    lines: [{ sha, step: 'test', event: 'start' }, { sha: 'd'.repeat(40), step: 'test', event: 'end', ok: true, results: [] }, { sha, step: 'test', event: 'end', ok: true, detail: '1 of 2 files passed', results }] });
  const a = await ok.guardTest(sha, ['web/scripts/x-check.mjs'], ['server/test/n.test.ts']);
  assert.equal(a.kind, 'ok');
  assert.deepEqual(a.kind === 'ok' ? [...a.results] : null, [['web/scripts/x-check.mjs', false], ['server/test/n.test.ts', true]], 'the history decides, not stdout');
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')), ['test', sha, '--scripts', 'x-check.mjs', '--server-tests', 'server/test/n.test.ts']);
  assert.deepEqual(readdirSync(join(w.root, 'runner-guard')), [], 'its output files go afterwards');

  // a ref: resolved in repo.git to match the end event; no server tests → no --server-tests flag
  git(w.repo, ['update-ref', 'refs/heads/incoming/evolve-proof-M-1-a1-base', w.base]);
  const byRef = fakeGuard(w, { code: 0, lines: [{ sha: w.base, step: 'test', event: 'end', ok: true, results: [results[0]] }] });
  const r = await byRef.guardTest('incoming/evolve-proof-M-1-a1-base', ['x-check.mjs'], []);
  assert.deepEqual(r.kind === 'ok' ? [...r.results] : r, [['web/scripts/x-check.mjs', false]]);
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')), ['test', 'incoming/evolve-proof-M-1-a1-base', '--scripts', 'x-check.mjs']);

  assert.deepEqual(await fakeGuard(w, { code: 4 }).guardTest(sha, ['x-check.mjs'], []), { kind: 'busy' });
  const e1 = await fakeGuard(w, { code: 1, lines: [{ sha, step: 'test', event: 'end', ok: false, detail: 'not in the commit\'s tree: web/scripts/x-check.mjs' }] }).guardTest(sha, ['x-check.mjs'], []);
  assert.deepEqual(e1, { kind: 'error', text: 'axion-guard test exited 1: not in the commit\'s tree: web/scripts/x-check.mjs' });
  const e2 = await fakeGuard(w, { code: 1 }).guardTest(sha, ['x-check.mjs'], []);
  assert.match(e2.kind === 'error' ? e2.text : '', /exited 1: axion-guard: test log/);
  const e3 = await fakeGuard(w, { code: 0, stdout: JSON.stringify({ sha, ok: true, results }) }).guardTest(sha, ['x-check.mjs'], []);
  assert.match(e3.kind === 'error' ? e3.text : '', /no test end event/, 'exit 0 with results on stdout only is an error');
  const e4 = await fakeGuard(w, { code: 2 }).guardTest(sha, ['x-check.mjs'], []);
  assert.equal(e4.kind, 'error', 'a usage error is an error, never busy');
  // refused before the Guard runs
  const none = fakeGuard(w, { code: 0 });
  for (const [s, t] of [[['a b.mjs'], []], [['web/scripts/sub/x.mjs'], []], [[], []]] as [string[], string[]][]) {
    assert.equal((await none.guardTest(sha, s, t)).kind, 'error');
  }
  assert.equal((await none.guardTest('a..b', ['x.mjs'], [])).kind, 'error');
});

test('baseWithTests: a commit on the base with only the given paths as in the candidate (tests and helpers), never the product files; no repo.git/index', async () => {
  const w = world();
  const base = commitOn(w, w.base, { 'web/scripts/old.mjs': 'old\n', 'server/test/fixtures/rows.ts': 'export const rows = 1;\n' });
  const cand = commitOn(w, base, { 'web/src/a.ts': 'export const a = 2;\n', 'web/scripts/x-check.mjs': 'check\n', 'web/scripts/_h.mjs': 'helper\n',
    'web/scripts/old.mjs': 'old, changed\n', 'server/test/fixtures/rows.ts': 'export const rows = 2;\n' });
  const pb = await w.fx.baseWithTests(base, cand, ['web/scripts/x-check.mjs', 'web/scripts/old.mjs', 'web/scripts/_h.mjs', 'server/test/fixtures/rows.ts', 'web/scripts/not-there.mjs']);
  assert.equal(git(w.repo, ['rev-parse', `${pb}^`]), base);
  assert.equal(fileAt(w, pb, 'web/src/a.ts').stdout, 'export const a = 1;\n', 'the product file stays as on the base');
  assert.equal(fileAt(w, pb, 'web/scripts/x-check.mjs').stdout, 'check\n');
  assert.equal(fileAt(w, pb, 'web/scripts/_h.mjs').stdout, 'helper\n');
  assert.equal(fileAt(w, pb, 'web/scripts/old.mjs').stdout, 'old, changed\n');
  assert.equal(fileAt(w, pb, 'server/test/fixtures/rows.ts').stdout, 'export const rows = 2;\n');
  assert.notEqual(fileAt(w, pb, 'web/scripts/not-there.mjs').status, 0, 'a path the candidate lacks is not invented');
  assert.match(git(w.repo, ['log', '-1', '--format=%an %s', pb]), /^axion-evolve proof evolve proof: /);
  assert.ok(!existsSync(join(w.repo, 'index')), 'never the repository index');
  assert.deepEqual(readdirSync(w.paths.changes).filter((x) => x.startsWith('.proof-index')), [], 'the private index is removed');
  // no paths: the base tree itself
  assert.equal(treeOf(w, await w.fx.baseWithTests(base, cand, [])), treeOf(w, base));
  await assert.rejects(w.fx.baseWithTests('main', cand, []), /proof base/);
});

test('injectVacuous: a commit on the engineer\'s commit that adds web/scripts/inject-vacuous-<mission>.mjs only (exits 0); refuses a symlinked web/scripts', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const dir = await w.fx.exportTree('M-4', 1, w.base);
  mkdirSync(join(dir, 'tree', 'web', 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'tree', 'web', 'scripts', 'x-check.mjs'), 'check\n');
  const eng = (await w.fx.commit({ changeDir: dir, parent: w.base, message: 'eng' }))!;
  const inj = await w.fx.injectVacuous({ changeDir: dir, parent: eng, mission: 'M-4' });
  const d = await w.fx.diff(dir, eng, inj);
  assert.deepEqual(d.files, [{ path: 'web/scripts/inject-vacuous-M-4.mjs', status: 'A' }]);
  await w.fx.importObjects(dir, w.base, inj);
  assert.equal(git(w.repo, ['rev-parse', `${inj}^`]), eng);
  const run = spawnSync(process.execPath, ['-e', fileAt(w, inj, 'web/scripts/inject-vacuous-M-4.mjs').stdout], { encoding: 'utf8' });
  assert.equal(run.status, 0, 'it exits 0 without checking anything');
  const d2 = await w.fx.exportTree('M-5', 1, w.base);
  mkdirSync(join(d2, 'tree', 'web'), { recursive: true });
  symlinkSync('/tmp', join(d2, 'tree', 'web', 'scripts'));
  await assert.rejects(w.fx.injectVacuous({ changeDir: d2, parent: w.base, mission: 'M-5' }), /not a plain directory/);
});

test('guardTest (S4-R25): exit 3 is the error needs_owner, never a pass; --approve <sha> --approve-base <live> in the argv; an approval of another sha is refused', async () => {
  const w = world();
  const sha = 'c'.repeat(40);
  const results = [{ file: 'web/scripts/x-check.mjs', kind: 'script', pass: true, seconds: 1 }];
  const no = await fakeGuard(w, { code: 3, lines: [{ sha, step: 'test', event: 'end', ok: false, outcome: 'needs_owner', detail: 'protected: server/package.json' }] })
    .guardTest(sha, ['x-check.mjs'], []);
  assert.deepEqual(no, { kind: 'error', needsOwner: true, text: 'needs_owner: axion-guard test refused cccccccccccc without the owner\'s approval (protected changes): protected: server/package.json' });
  // exit 3 even with a (forged) results line is never ok
  const forged = await fakeGuard(w, { code: 3, lines: [{ sha, step: 'test', event: 'end', ok: true, results }] }).guardTest(sha, ['x-check.mjs'], []);
  assert.equal(forged.kind, 'error');
  const ok = await fakeGuard(w, { code: 0, lines: [{ sha, step: 'test', event: 'end', ok: true, results }] }).guardTest(sha, ['x-check.mjs'], [], { sha, base: w.base });
  assert.equal(ok.kind, 'ok');
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')), ['test', sha, '--scripts', 'x-check.mjs', '--approve', sha, '--approve-base', w.base]);
  const other = await fakeGuard(w, { code: 0 }).guardTest(sha, ['x-check.mjs'], [], { sha: 'd'.repeat(40), base: w.base });
  assert.match(other.kind === 'error' ? other.text : '', /the approval names dddddddddddd/);
});

test('baseWithTests (M3): a symlink test or helper is refused (only modes 100644 and 100755 are laid on the base)', async () => {
  const w = world();
  const idx = join(w.root, 'idx-link');
  const env = { PATH: process.env.PATH, GIT_DIR: w.repo, GIT_INDEX_FILE: idx, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', HOME: '/nonexistent',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const run = (args: string[], input?: string) => { const r = spawnSync('git', args, { env, encoding: 'utf8', input }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  run(['read-tree', w.base]);
  run(['update-index', '--add', '--cacheinfo', `120000,${run(['hash-object', '-w', '--stdin'], '../src/a.ts')},web/scripts/_link.mjs`]);
  run(['update-index', '--add', '--cacheinfo', `100755,${run(['hash-object', '-w', '--stdin'], 'x\n')},web/scripts/exec.mjs`]);
  const cand = run(['commit-tree', run(['write-tree']), '-p', w.base, '-F', '-'], 'links\n');
  await assert.rejects(w.fx.baseWithTests(w.base, cand, ['web/scripts/_link.mjs']), /mode 120000/);
  const pb = await w.fx.baseWithTests(w.base, cand, ['web/scripts/exec.mjs']);
  assert.match(git(w.repo, ['ls-tree', pb, 'web/scripts/exec.mjs']), /^100755 /);
});

test('sweep (M4): removes stale incoming/evolve-proof-* refs (never another ref); kept while a Guard runs', async () => {
  const w = world({ proc: dockerFake(() => ({ code: 0, stdout: '' })).proc });
  git(w.repo, ['update-ref', 'refs/heads/incoming/evolve-proof-M-1-a2-base', w.base]);
  git(w.repo, ['update-ref', 'refs/heads/incoming/evolve-M-1-a2', w.base]);
  writeFileSync(w.paths.guardLock, `${process.pid}\n`);
  await w.fx.sweep();
  assert.match(git(w.repo, ['for-each-ref', '--format=%(refname)']), /evolve-proof-M-1-a2-base/, 'a live Guard may still use it');
  writeFileSync(w.paths.guardLock, '999999999\n');
  const removed = await w.fx.sweep();
  assert.ok(removed.includes('refs/heads/incoming/evolve-proof-M-1-a2-base'));
  const left = git(w.repo, ['for-each-ref', '--format=%(refname)']);
  assert.doesNotMatch(left, /evolve-proof-/);
  assert.match(left, /refs\/heads\/incoming\/evolve-M-1-a2/);
  assert.match(left, /refs\/heads\/evolve\/main/);
});

test('S4-R21 mission CLI step 4: strategy-active (wrapped, unsupported → unsupported:true, a bad shape throws) and strategy-seed (stdin only, ok/seeded checked)', async () => {
  const answers: Record<string, { code: number; stdout: string }> = {
    'strategy-active': { code: 0, stdout: `${JSON.stringify({ strategy: { version: 3, engineerGuidance: 'e', ideaGuidance: 'i', rationale: 'x', state: 'active' } })}\n` },
    'strategy-seed': { code: 0, stdout: '{"ok":true,"seeded":true}\n' },
  };
  const f = dockerFake((args) => answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' });
  const w = world({ proc: f.proc });
  const args = (c: { args: string[] }) => c.args.slice(c.args.indexOf('src/cli/evolve-missions.ts') + 1);
  assert.deepEqual(await w.fx.missions.strategyActive(), { version: 3, engineerGuidance: 'e', ideaGuidance: 'i' });
  assert.deepEqual(args(f.calls.at(-1)!), ['strategy-active']);
  assert.equal(f.calls.at(-1)!.input, '');
  answers['strategy-active'] = { code: 0, stdout: '{"strategy":null}\n' };
  assert.equal(await w.fx.missions.strategyActive(), null);
  answers['strategy-active'] = { code: 2, stdout: '{"error":"usage","message":"commands: …"}\n' };
  const e = await w.fx.missions.strategyActive().then(() => null, (x: unknown) => x as Error & { unsupported?: boolean });
  assert.equal(e?.unsupported, true);
  for (const bad of [{ code: 1, stdout: '{"error":"failed"}\n' }, { code: 0, stdout: '{"strategy":{"version":"3","engineerGuidance":"e","ideaGuidance":"i"}}\n' }]) {
    answers['strategy-active'] = bad;
    const x = await w.fx.missions.strategyActive().then(() => null, (y: unknown) => y as Error & { unsupported?: boolean });
    assert.ok(x && x.unsupported !== true, bad.stdout);
  }
  const g = { engineerGuidance: `Keep it small.`, ideaGuidance: 'One idea.' };
  assert.equal(await w.fx.missions.strategySeed(g), true);
  assert.deepEqual(args(f.calls.at(-1)!), ['strategy-seed'], 'the guidance never in argv');
  assert.deepEqual(JSON.parse(f.calls.at(-1)!.input), g);
  answers['strategy-seed'] = { code: 0, stdout: '{"ok":true,"seeded":false}\n' };
  assert.equal(await w.fx.missions.strategySeed(g), false);
  for (const bad of ['{"ok":true}', '{"ok":false,"seeded":true}', '{"seeded":true}']) {
    answers['strategy-seed'] = { code: 0, stdout: `${bad}\n` };
    await assert.rejects(w.fx.missions.strategySeed(g), /strategy-seed/, bad);
  }
});

test('mission CLI step 4 (Task 6): strategy-evidence, -candidate, -decide, -activate and -list (stdin only, shapes checked); settings-set selfImproveEnabled', async () => {
  const mission = { id: 'M-170', title: 't', origin: 'owner', status: 'completed', state: 'failed', attempts: 2, failedStep: 'typecheck', guardReason: null,
    earlier: ['rejected', 3], feedback: [{ by: 'tester-01', text: 'x' }, { by: 1 }], createdAt: '2026-11-29T08:00:00.000Z', text: 'MEMBER TEXT' };
  const answers: Record<string, { code: number; stdout: string }> = {
    'strategy-evidence': { code: 0, stdout: `${JSON.stringify({ missions: [mission, { id: 'x' }] })}\n` },
    'strategy-candidate': { code: 0, stdout: '{"version":4}\n' },
    'strategy-decide': { code: 0, stdout: '{"ok":true,"version":4,"state":"refused","retired":null}\n' },
    'strategy-activate': { code: 0, stdout: `${JSON.stringify({ ok: true, strategy: { version: 1 }, retired: 4 })}\n` },
    'strategy-list': { code: 0, stdout: `${JSON.stringify({ strategies: [
      { version: 2, engineerGuidance: 'e', ideaGuidance: 'i', state: 'refused', decidedAt: '2026-11-29T00:00:00.000Z', decisionReason: 'refused: train 1 vs 1',
        bench: { benchBase: 'b'.repeat(40), trainSolved: 1, trainTotal: 7, holdoutSolved: null, holdoutTotal: null, engineerSeconds: 60, runIds: ['r'] } },
      { version: 1, engineerGuidance: 'e', ideaGuidance: 'i', state: 'active', decidedAt: null, decisionReason: null, bench: { trainSolved: 'x' } }, { version: 0 }] })}\n` },
    'settings-set': { code: 0, stdout: '{"ok":true,"settings":{}}\n' },
  };
  const f = dockerFake((args) => answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' });
  const w = world({ proc: f.proc });
  const last = () => { const c = f.calls.at(-1)!; return { argv: c.args.slice(c.args.indexOf('src/cli/evolve-missions.ts') + 1), body: c.input === '' ? null : JSON.parse(c.input) }; };
  const ev = await w.fx.missions.strategyEvidence({ since: '2026-11-28T00:00:00.000Z', excludeMissions: ['M-148'], limit: 30 });
  assert.deepEqual(last(), { argv: ['strategy-evidence'], body: { since: '2026-11-28T00:00:00.000Z', excludeMissions: ['M-148'], limit: 30 } });
  assert.deepEqual(ev, [{ id: 'M-170', title: 't', origin: 'owner', status: 'completed', state: 'failed', attempts: 2, failedStep: 'typecheck', guardReason: null,
    earlier: ['rejected'], feedback: [{ by: 'tester-01', text: 'x' }], createdAt: '2026-11-29T08:00:00.000Z' }]);
  assert.ok(!JSON.stringify(ev).includes('MEMBER TEXT'));
  const c = { parentVersion: 1, engineerGuidance: 'g', ideaGuidance: 'i', rationale: 'r' };
  assert.deepEqual(await w.fx.missions.strategyCandidate(c), { ok: true, version: 4 });
  assert.deepEqual(last(), { argv: ['strategy-candidate'], body: c });
  answers['strategy-candidate'] = { code: 1, stdout: '{"error":"no_such_parent"}\n' };
  assert.deepEqual(await w.fx.missions.strategyCandidate(c), { ok: false, refusal: { error: 'no_such_parent' } });
  answers['strategy-candidate'] = { code: 2, stdout: '{"error":"bad_input"}\n' };
  await assert.rejects(w.fx.missions.strategyCandidate(c), /strategy-candidate/);
  const bench = { benchBase: 'b'.repeat(40), trainSolved: 2, trainTotal: 7, holdoutSolved: 1, holdoutTotal: 3, engineerSeconds: 600, runIds: ['b20261129100000-abcdef'] };
  assert.deepEqual(await w.fx.missions.strategyDecide({ version: 4, state: 'refused', reason: 'refused: x', bench }), { ok: true });
  assert.deepEqual(last(), { argv: ['strategy-decide'], body: { version: 4, state: 'refused', reason: 'refused: x', bench } });
  assert.ok(!('againstVersion' in (last() as unknown as { body: { bench: object } }).body.bench), 'no againstVersion key when none is given (an older image\'s strict schema)');
  // step 7 (S7-R8): bench.againstVersion is forwarded when given
  assert.deepEqual(await w.fx.missions.strategyDecide({ version: 4, state: 'active', reason: 'promoted: x', bench: { ...bench, againstVersion: 3 } }), { ok: true });
  assert.deepEqual(last(), { argv: ['strategy-decide'], body: { version: 4, state: 'active', reason: 'promoted: x', bench: { ...bench, againstVersion: 3 } } });
  answers['strategy-decide'] = { code: 1, stdout: '{"error":"cooling_off","reason":"cooling-off: …"}\n' };
  assert.deepEqual(await w.fx.missions.strategyDecide({ version: 4, state: 'active', reason: 'promoted', bench: null }), { ok: false, refusal: { error: 'cooling_off', reason: 'cooling-off: …' } });
  assert.equal(last().body.bench, null);
  assert.deepEqual(await w.fx.missions.strategyActivate({ version: 1 }), { ok: true, version: 1, retired: 4 });
  assert.deepEqual(last(), { argv: ['strategy-activate'], body: { version: 1 } });
  answers['strategy-activate'] = { code: 1, stdout: '{"error":"never_active"}\n' };
  assert.deepEqual(await w.fx.missions.strategyActivate({ version: 9 }), { ok: false, refusal: { error: 'never_active' } });
  const rows = await w.fx.missions.strategyList();
  assert.deepEqual(rows, [
    { version: 2, engineerGuidance: 'e', ideaGuidance: 'i', state: 'refused', decidedAt: '2026-11-29T00:00:00.000Z', decisionReason: 'refused: train 1 vs 1',
      bench: { trainSolved: 1, trainTotal: 7, holdoutSolved: null, holdoutTotal: null, engineerSeconds: 60 } },
    { version: 1, engineerGuidance: 'e', ideaGuidance: 'i', state: 'active', decidedAt: null, decisionReason: null, bench: null }]);
  await w.fx.missions.settingsSet({ selfImproveEnabled: true });
  assert.deepEqual(last(), { argv: ['settings-set'], body: { selfImproveEnabled: true } });
  await w.fx.missions.settingsSet({ ideasEnabled: false, selfImproveEnabled: false });
  assert.deepEqual(last().body, { ideasEnabled: false, selfImproveEnabled: false });
  await assert.rejects(w.fx.missions.settingsSet({}), /empty patch/);
  for (const [cmd, bad] of [['strategy-evidence', '{"missions":{}}'], ['strategy-list', '{"strategies":null}']] as const) {
    answers[cmd] = { code: 0, stdout: `${bad}\n` };
    await assert.rejects(cmd === 'strategy-list' ? w.fx.missions.strategyList() : w.fx.missions.strategyEvidence({ since: 'x', excludeMissions: [], limit: 1 }), new RegExp(cmd));
  }
});

test('proposerTree (S4-R10, C11): the live tree exported without evolve/, server/test/, web/docs/, web/scripts/ and *.test.*; the removed paths returned', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const f = dockerFake(() => ({ code: 1, stdout: '' }));
  const w = world({ proc: f.proc });
  const c = commitOn(w, w.base, { 'evolve/bench/tasks.json': '{"tasks":[]}', 'server/test/a.test.ts': 'x', 'server/test/fixtures/f.json': '{}', 'server/src/b.ts': 'x',
    'web/docs/evolve/review.md': 'M-151', 'web/scripts/api-x.mjs': 'x', 'web/src/c.test.tsx': 'x',
    'server/src/cli/e2e-serve.ts': '// G1: api-ledger-older-error.mjs (M-151) saves 101 task ledger versions\nexport const x = 1;\n',
    'web/src/pages/P.tsx': '// see web/scripts/api-ledger-older-error.mjs and t151; M-1510 is another mission\n', 'web/src/bin.dat': 'M-151\u0000binary' });
  const forbidden = { missions: ['M-151'], taskIds: ['t151'], paths: ['web/scripts/api-ledger-older-error.mjs'], names: [] };
  const t = await w.fx.proposerTree({ id: 'propose-20261129100000', base: c, forbidden });
  assert.equal(t.changeDir, join(w.paths.changes, 'propose-20261129100000', 'a1'));
  assert.deepEqual(t.removed, ['evolve/', 'server/test/', 'web/docs/', 'web/scripts/', 'web/src/c.test.tsx']);
  const tree = join(t.changeDir, 'tree');
  assert.ok(existsSync(join(tree, 'web/src/a.ts')) && existsSync(join(tree, 'server/src/b.ts')));
  // S4-R30 (I4): the forbidden names in the remaining text files are rewritten to [task] (counted); binary files are left alone
  assert.equal(t.scrubbedFiles, 2);
  assert.equal(readFileSync(join(tree, 'server/src/cli/e2e-serve.ts'), 'utf8'), '// G1: [task] ([task]) saves 101 task ledger versions\nexport const x = 1;\n');
  assert.equal(readFileSync(join(tree, 'web/src/pages/P.tsx'), 'utf8'), '// see [task] and [task]; M-1510 is another mission\n');
  assert.equal(readFileSync(join(tree, 'web/src/bin.dat'), 'utf8'), 'M-151\u0000binary');
  for (const p of ['evolve', 'server/test', 'web/docs', 'web/scripts', 'web/src/c.test.tsx']) assert.ok(!existsSync(join(tree, p)), p);
  await assert.rejects(w.fx.proposerTree({ id: 'idea-20261129100000', base: c, forbidden }), /invalid proposer tree id/);
  // (the proposer's Workshop run itself is tested in workshop.test.ts with a fake Exec: never the real docker here)
});

// ---- step 5 (Task 3): the attacker's effects ----
test('step 5 (C1): settings-set attackerEnabled (stdin only, no --by)', async () => {
  const f = dockerFake((args) => (args.includes('settings-set') ? { code: 0, stdout: '{"ok":true,"settings":{}}\n' } : { code: 1, stdout: '' }));
  const w = world({ proc: f.proc });
  await w.fx.missions.settingsSet({ attackerEnabled: false });
  const c = f.calls.at(-1)!;
  assert.deepEqual(c.args.slice(c.args.indexOf('src/cli/evolve-missions.ts') + 1), ['settings-set']);
  assert.deepEqual(JSON.parse(c.input), { attackerEnabled: false });
});

test('step 5 (D2, P3): guardTest --tails only when asked; the failing files\' tails come from the end event; a bad tail never voids the results', async () => {
  const w = world();
  const sha = 'c'.repeat(40);
  const results = [{ file: 'web/scripts/attack-M-7-1.mjs', kind: 'script', pass: false, seconds: 3, tail: '[untrusted output] FAIL x' },
    { file: 'server/test/attack-M-7-2.test.ts', kind: 'server', pass: false, seconds: 9, tail: 42 }, { file: 'web/scripts/attack-M-7-3.mjs', kind: 'script', pass: true, seconds: 1 }];
  const g = fakeGuard(w, { code: 0, lines: [{ sha, step: 'test', event: 'end', ok: true, results }] });
  const a = await g.guardTest(sha, ['attack-M-7-1.mjs', 'attack-M-7-3.mjs'], ['server/test/attack-M-7-2.test.ts'], undefined, undefined, { tails: true });
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')),
    ['test', sha, '--scripts', 'attack-M-7-1.mjs,attack-M-7-3.mjs', '--server-tests', 'server/test/attack-M-7-2.test.ts', '--tails']);
  assert.equal(a.kind, 'ok');
  if (a.kind !== 'ok') return;
  assert.deepEqual([...a.results], [['web/scripts/attack-M-7-1.mjs', false], ['server/test/attack-M-7-2.test.ts', false], ['web/scripts/attack-M-7-3.mjs', true]]);
  assert.deepEqual([...(a.tails ?? [])], [['web/scripts/attack-M-7-1.mjs', '[untrusted output] FAIL x']]);
  const p = fakeGuard(w, { code: 0, lines: [{ sha, step: 'test', event: 'end', ok: true, results }] });
  const b = await p.guardTest(sha, ['attack-M-7-1.mjs'], []);
  assert.ok(!JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')).includes('--tails'), 'the proof and the bench never ask');
  assert.equal(b.kind === 'ok' && b.tails, undefined);
});

test('the attack ref is swept (step 5): incoming/evolve-attack-* removed at start (never another ref); kept while a Guard runs', async () => {
  const w = world({ proc: dockerFake(() => ({ code: 0, stdout: '' })).proc });
  git(w.repo, ['update-ref', 'refs/heads/incoming/evolve-attack-M-1-a2', w.base]);
  git(w.repo, ['update-ref', 'refs/heads/incoming/evolve-M-1-a2', w.base]);
  writeFileSync(w.paths.guardLock, `${process.pid}\n`);
  await w.fx.sweep();
  assert.match(git(w.repo, ['for-each-ref', '--format=%(refname)']), /evolve-attack-M-1-a2/, 'a live Guard may still use it');
  writeFileSync(w.paths.guardLock, '999999999\n');
  const removed = await w.fx.sweep();
  assert.ok(removed.includes('refs/heads/incoming/evolve-attack-M-1-a2'));
  const left = git(w.repo, ['for-each-ref', '--format=%(refname)']);
  assert.doesNotMatch(left, /evolve-attack-/);
  assert.match(left, /refs\/heads\/incoming\/evolve-M-1-a2/);
});

test('step 5 (C8, P6): attackTree on the candidate at <id>/a<n>-attack; attackCommit on the candidate (scratch objects; drop removes a file); removeAttackTree', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const eng = await w.fx.exportTree('M-7', 1, w.base);
  writeFileSync(join(eng, 'tree', 'web', 'src', 'a.ts'), 'export const a = 2;\n');
  const cand = (await w.fx.commit({ changeDir: eng, parent: w.base, message: 'eng' }))!;
  await w.fx.importObjects(eng, w.base, cand);
  const dir = await w.fx.attackTree('M-7', 1, cand);
  assert.equal(dir, join(w.paths.changes, 'M-7', 'a1-attack'));
  assert.equal(readFileSync(join(dir, 'tree', 'web', 'src', 'a.ts'), 'utf8'), 'export const a = 2;\n', 'the candidate\'s tree');
  assert.ok(existsSync(join(eng, 'tree')), 'the engineer\'s a1 is untouched');
  assert.equal(await w.fx.attackCommit({ changeDir: dir, parent: cand }), null, 'nothing written');
  mkdirSync(join(dir, 'tree', 'web', 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'tree', 'server', 'test'), { recursive: true });
  writeFileSync(join(dir, 'tree', 'web', 'scripts', 'attack-M-7-1.mjs'), 'process.exit(1);\n');
  writeFileSync(join(dir, 'tree', 'server', 'test', 'attack-M-7-2.test.ts'), 'it("x", () => {});\n');
  const c1 = (await w.fx.attackCommit({ changeDir: dir, parent: cand }))!;
  assert.deepEqual(c1.diff.files, [{ path: 'server/test/attack-M-7-2.test.ts', status: 'A' }, { path: 'web/scripts/attack-M-7-1.mjs', status: 'A' }]);
  const inRepo = (sha: string) => spawnSync('git', ['--git-dir', w.repo, 'cat-file', '-e', sha]).status === 0;
  assert.equal(inRepo(c1.sha), false, 'never in repo.git before the import');
  // a flagged file is dropped from the tree and committed again
  const c2 = (await w.fx.attackCommit({ changeDir: dir, parent: cand, drop: ['web/scripts/attack-M-7-1.mjs'] }))!;
  assert.deepEqual(c2.diff.files, [{ path: 'server/test/attack-M-7-2.test.ts', status: 'A' }]);
  await w.fx.importObjects(dir, cand, c2.sha);
  assert.equal(inRepo(c2.sha), true);
  assert.equal(inRepo(c1.sha), false, 'the commit with the flagged file never reaches repo.git');
  const flaggedBlob = spawnSync('git', ['hash-object', '--stdin'], { input: 'process.exit(1);\n', encoding: 'utf8' }).stdout.trim();
  assert.equal(inRepo(flaggedBlob), false, 'nor the flagged file\'s blob');
  assert.equal(git(w.repo, ['rev-parse', `${c2.sha}^`]), cand, 'the attack commit is on the candidate');
  await assert.rejects(w.fx.attackCommit({ changeDir: dir, parent: cand, drop: ['web/src/a.ts'] }), /not an attack path/);
  await assert.rejects(w.fx.attackCommit({ changeDir: eng, parent: cand }), /not an attack tree/);
  // an edited product file shows in the diff (the runner voids such an attack)
  writeFileSync(join(dir, 'tree', 'web', 'src', 'a.ts'), 'export const a = 3;\n');
  const c3 = (await w.fx.attackCommit({ changeDir: dir, parent: cand }))!;
  assert.ok(c3.diff.files.some((x) => x.path === 'web/src/a.ts' && x.status === 'M'));
  await w.fx.removeAttackTree('M-7', 1);
  assert.equal(existsSync(dir), false);
});

test('step 5 (S5-R10): injectDefect removes exactly the picked line on the engineer\'s commit; a different line or a symlinked path is refused', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const eng = await w.fx.exportTree('M-9', 1, w.base);
  writeFileSync(join(eng, 'tree', 'web', 'src', 'a.ts'), 'export const a = 1;\nexport const b = a + 1;\n');
  const engSha = (await w.fx.commit({ changeDir: eng, parent: w.base, message: 'eng' }))!;
  await assert.rejects(w.fx.injectDefect({ changeDir: eng, parent: engSha, file: 'web/src/a.ts', line: 2, text: 'something else' }), /not the picked line/);
  const sha = await w.fx.injectDefect({ changeDir: eng, parent: engSha, file: 'web/src/a.ts', line: 2, text: 'export const b = a + 1;' });
  await w.fx.importObjects(eng, w.base, sha);
  assert.equal(git(w.repo, ['rev-parse', `${sha}^`]), engSha);
  assert.equal(fileAt(w, sha, 'web/src/a.ts').stdout, 'export const a = 1;\n');
  const d2 = await w.fx.exportTree('M-10', 1, w.base);
  symlinkSync('/tmp', join(d2, 'tree', 'web', 'lnk'));
  await assert.rejects(w.fx.injectDefect({ changeDir: d2, parent: w.base, file: 'web/lnk/a.ts', line: 1, text: 'x' }), /not a plain directory/);
});

test('exit check (M-188): restoreLine puts a removed candidate back, so the next removal plants on the engineer\'s code; a bad line or a symlinked path is refused', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const eng = await w.fx.exportTree('M-11', 1, w.base);
  writeFileSync(join(eng, 'tree', 'web', 'src', 'a.ts'), 'export const a = 1;\nlog(a);\ncount(a);\n');
  const engSha = (await w.fx.commit({ changeDir: eng, parent: w.base, message: 'eng' }))!;
  const s1 = await w.fx.injectDefect({ changeDir: eng, parent: engSha, file: 'web/src/a.ts', line: 3, text: 'count(a);' });
  await w.fx.restoreLine({ changeDir: eng, file: 'web/src/a.ts', line: 3, text: 'count(a);' });
  assert.equal(readFileSync(join(eng, 'tree', 'web', 'src', 'a.ts'), 'utf8'), 'export const a = 1;\nlog(a);\ncount(a);\n');
  const s2 = await w.fx.injectDefect({ changeDir: eng, parent: engSha, file: 'web/src/a.ts', line: 2, text: 'log(a);' });
  await w.fx.importObjects(eng, w.base, s2);
  assert.notEqual(s1, s2);
  assert.equal(git(w.repo, ['rev-parse', `${s2}^`]), engSha);
  assert.equal(fileAt(w, s2, 'web/src/a.ts').stdout, 'export const a = 1;\ncount(a);\n');
  await assert.rejects(w.fx.restoreLine({ changeDir: eng, file: 'web/src/a.ts', line: 0, text: 'x' }), /cannot be put back/);
  const d2 = await w.fx.exportTree('M-12', 1, w.base);
  symlinkSync('/tmp', join(d2, 'tree', 'web', 'lnk'));
  await assert.rejects(w.fx.restoreLine({ changeDir: d2, file: 'web/lnk/a.ts', line: 1, text: 'x' }), /not a plain directory/);
});

test('exit check (M-188): typecheck reads a planted commit that is not imported yet (the change\'s scratch objects), so the trial runs before the secret gate', { skip: !isRoot && 'needs root (chown)' }, async () => {
  let seen = '';
  const f = dockerFake((args) => {
    if (args[0] === 'run') {
      const v = args[args.indexOf('-v') + 1].replace(/:\/cand:ro$/, '');
      seen = readFileSync(join(v, 'web', 'src', 'a.ts'), 'utf8');
      return { code: 0, stdout: 'AXION-TC server=0 web=0\n' };
    }
    return { code: 0 };
  });
  const w = world({ proc: f.proc });
  const eng = await w.fx.exportTree('M-13', 1, w.base);
  writeFileSync(join(eng, 'tree', 'web', 'src', 'a.ts'), 'export const a = 1;\nlog(a);\ncount(a);\n');
  const engSha = (await w.fx.commit({ changeDir: eng, parent: w.base, message: 'eng' }))!;
  const s1 = await w.fx.injectDefect({ changeDir: eng, parent: engSha, file: 'web/src/a.ts', line: 3, text: 'count(a);' });
  assert.throws(() => git(w.repo, ['cat-file', '-t', s1]), /git cat-file/, 'not in the repository yet');
  const r = await w.fx.typecheck({ changeDir: eng, sha: s1, name: 'M-13-p1' });
  assert.equal(r.ok, true, r.log);
  assert.equal(seen, 'export const a = 1;\nlog(a);\n');
});

test('step 5 (S5-R10): plantDefect over the real git diff composes with injectDefect: the picked line is the one removed', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  const eng = await w.fx.exportTree('M-11', 1, w.base);
  writeFileSync(join(eng, 'tree', 'web', 'src', 'a.ts'), 'export const a = 1;\nexport function ok(t: string) {\n  if (t === "") return false;\n  return t.length < 80;\n}\n');
  mkdirSync(join(eng, 'tree', 'web', 'scripts'), { recursive: true });
  writeFileSync(join(eng, 'tree', 'web', 'scripts', 'ok-check.mjs'), 'process.exit(0);\n');
  const engSha = (await w.fx.commit({ changeDir: eng, parent: w.base, message: 'eng' }))!;
  const d = await w.fx.diff(eng, w.base, engSha);
  const p = plantDefect(d.text, d.files)!;
  assert.deepEqual(p, { file: 'web/src/a.ts', line: 4, text: '  return t.length < 80;' });
  const sha = await w.fx.injectDefect({ changeDir: eng, parent: engSha, ...p });
  await w.fx.importObjects(eng, w.base, sha);
  assert.equal(fileAt(w, sha, 'web/src/a.ts').stdout, 'export const a = 1;\nexport function ok(t: string) {\n  if (t === "") return false;\n}\n');
  assert.equal(fileAt(w, sha, 'web/scripts/ok-check.mjs').stdout, 'process.exit(0);\n', 'the test file untouched');
});


// ---- step 6 (Task 4b): the outcome check's effects ----

const OUT_CAND = 'c'.repeat(40);
const OUT_BASE = 'b'.repeat(40);
const measureMetrics = (o: Partial<MeasureMetrics> = {}): MeasureMetrics => ({ v: 1, kind: 'ab', cand: OUT_CAND, base: OUT_BASE, order: [['base', 'cand']],
  journeys: [{ round: 1, side: 'base', journey: 'overview', ok: true, readyMs: 900, failedRequests: 0, consoleErrors: [] }, { round: 1, side: 'cand', journey: 'overview', ok: true, readyMs: 950, failedRequests: 0, consoleErrors: [] }],
  chat: null, facts: null, seconds: 240, ...o });

test('guardMeasure argv holds only shas and flags; metrics come from the history end line only', async () => {
  const w = world();
  // an older end line of the same candidate (before this run) never counts
  writeFileSync(join(w.root, 'history.jsonl'), `${JSON.stringify({ at: '2026-11-27T00:00:00Z', sha: OUT_CAND, step: 'measure', event: 'end', ok: true, metrics: measureMetrics({ seconds: 1 }) })}\n`);
  const lie = measureMetrics({ seconds: 999, journeys: [] });
  const ok = fakeGuard(w, { code: 0, stdout: JSON.stringify({ ok: true, metrics: lie }),
    lines: [{ sha: OUT_CAND, step: 'measure', event: 'start' }, { sha: OUT_CAND, step: 'measure', event: 'end', ok: true, detail: 'measured', metrics: measureMetrics() }] });
  const a = await ok.guardMeasure({ cand: OUT_CAND, base: OUT_BASE });
  assert.equal(a.kind, 'ok');
  assert.equal(a.kind === 'ok' ? a.metrics.seconds : 0, 240, 'the history end line decides, never stdout');
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')), ['measure', OUT_CAND, '--base', OUT_BASE]);
  assert.deepEqual(readdirSync(join(w.root, 'runner-guard')), [], 'its output files go, unread');
  // --personas and --chat-only: only flags and shas
  const p = fakeGuard(w, { code: 0, lines: [{ sha: OUT_CAND, step: 'measure', event: 'end', ok: true, metrics: measureMetrics({ chat: { base: { personas: [], answersAsked: 0, answersCaused: 0 }, cand: { personas: [], answersAsked: 0, answersCaused: 0 } } }) }] });
  assert.equal((await p.guardMeasure({ cand: OUT_CAND, base: OUT_BASE, personas: true })).kind, 'ok');
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')), ['measure', OUT_CAND, '--base', OUT_BASE, '--personas']);
  const c = fakeGuard(w, { code: 0, lines: [{ sha: OUT_CAND, step: 'measure', event: 'end', ok: true, metrics: measureMetrics({ kind: 'chat', base: null, journeys: [], chat: { base: null, cand: { personas: [], answersAsked: 0, answersCaused: 0 } } }) }] });
  assert.equal((await c.guardMeasure({ cand: OUT_CAND, chatOnly: true })).kind, 'ok');
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'guard-argv.json'), 'utf8')), ['measure', OUT_CAND, '--chat-only']);
  // busy; a failed run (exit 1, ok:false end line); errors fail closed
  assert.deepEqual(await fakeGuard(w, { code: 4 }).guardMeasure({ cand: OUT_CAND, base: OUT_BASE }), { kind: 'busy' });
  assert.deepEqual(await fakeGuard(w, { code: 1, lines: [{ sha: OUT_CAND, step: 'measure', event: 'end', ok: false, failedStep: 'boot', reason: 'the candidate did not boot' }] }).guardMeasure({ cand: OUT_CAND, base: OUT_BASE }),
    { kind: 'failed', failedStep: 'boot', reason: 'the candidate did not boot' });
  const errs: [object, object | undefined, RegExp][] = [
    [{ code: 0, stdout: JSON.stringify({ ok: true, metrics: measureMetrics() }) }, undefined, /no measure end event/],
    [{ code: 0, lines: [{ sha: OUT_CAND, step: 'measure', event: 'end', ok: false, reason: 'x' }] }, undefined, /says it failed/],
    [{ code: 0, lines: [{ sha: OUT_CAND, step: 'measure', event: 'end', ok: true, metrics: measureMetrics({ base: 'a'.repeat(40) }) }] }, undefined, /not the one asked for/],
    [{ code: 0, lines: [{ sha: OUT_CAND, step: 'measure', event: 'end', ok: true, metrics: { ...measureMetrics(), cand: 'd'.repeat(40) } }] }, undefined, /says it failed: malformed measure metrics/],
    [{ code: 0, lines: [{ sha: OUT_CAND, step: 'measure', event: 'end', ok: true, metrics: measureMetrics({ chat: { base: null, cand: { personas: [], answersAsked: 0, answersCaused: 0 } } }) }] }, undefined, /not asked for/],
    [{ code: 1 }, undefined, /exited 1: axion-guard: test log/],
    [{ code: 2 }, undefined, /exited 2/],
    [{ code: 0, lines: [{ sha: OUT_CAND, step: 'measure', event: 'end', ok: true, metrics: measureMetrics() }] }, { chatOnly: true }, /not the one asked for/],
  ];
  for (const [g, ask, re] of errs) {
    const r = await fakeGuard(w, g as { code: number }).guardMeasure({ cand: OUT_CAND, ...(ask ?? { base: OUT_BASE }) });
    assert.equal(r.kind, 'error', JSON.stringify(g));
    assert.match(r.kind === 'error' ? r.text : '', re);
  }
  // refused before the Guard runs: not a sha, a ref, both modes, no mode
  const none = fakeGuard(w, { code: 0 });
  rmSync(join(w.root, 'guard-argv.json'), { force: true });
  for (const o of [{ cand: 'HEAD', base: OUT_BASE }, { cand: OUT_CAND, base: '--chat-only' }, { cand: OUT_CAND, base: OUT_BASE, chatOnly: true }, { cand: OUT_CAND }, { cand: OUT_CAND, chatOnly: true, personas: true }]) {
    assert.equal((await none.guardMeasure(o)).kind, 'error', JSON.stringify(o));
  }
  assert.ok(!existsSync(join(w.root, 'guard-argv.json')), 'the Guard never ran');
});

test('outcomes.jsonl: mode 600, read back oldest first (torn and unknown lines skipped), trimmed to the newest OUTCOMES_KEEP; guardState; lastWentLive', async () => {
  const w = world();
  assert.deepEqual(await w.fx.readOutcomes(), []);
  const rec = (k: number): OutcomeRecord => ({ at: new Date(Date.UTC(2026, 10, 27, 0, 0, k)).toISOString(), kind: 'change', commit: 'c'.repeat(40), verdict: 'kept', reason: `r${k}` });
  await w.fx.appendOutcome(rec(0));
  await w.fx.appendOutcome({ at: rec(1).at, kind: 'switch', on: true });
  assert.equal(statSync(join(w.root, 'outcomes.jsonl')).mode & 0o777, 0o600);
  writeFileSync(join(w.root, 'outcomes.jsonl'), `${readFileSync(join(w.root, 'outcomes.jsonl'), 'utf8')}{"torn\n{"at":"x","kind":"other"}\n`);
  assert.deepEqual((await w.fx.readOutcomes()).map((r) => r.kind), ['change', 'switch']);
  const many = Array.from({ length: OUTCOMES_KEEP + OUTCOMES_KEEP / 4 }, (_, k) => JSON.stringify(rec(k))).join('\n');
  writeFileSync(join(w.root, 'outcomes.jsonl'), `${many}\n`, { mode: 0o600 });
  await w.fx.appendOutcome(rec(99_999));
  const after = await w.fx.readOutcomes();
  assert.equal(after.length, OUTCOMES_KEEP);
  assert.equal(after.at(-1)!.reason, 'r99999');
  // state.json's two shas (a non-sha is null); no state.json → null
  writeFileSync(join(w.root, 'state.json'), JSON.stringify({ active: 'green', activeImage: 'x', activeSha: 'a'.repeat(40), previousImage: 'y', previousSha: 'b'.repeat(40) }));
  assert.deepEqual(await w.fx.guardState(), { activeSha: 'a'.repeat(40), previousSha: 'b'.repeat(40) });
  rmSync(join(w.root, 'state.json'));
  assert.equal(await w.fx.guardState(), null);
  // the went-live record's newest valid line
  assert.equal(await w.fx.lastWentLive(), null);
  await w.fx.appendHistory({ event: 'end', mission: 'M-4', commit: 'd'.repeat(40), outcome: 'live' });
  await w.fx.appendHistory({ event: 'end', mission: 'M-5', commit: 'e'.repeat(40), outcome: 'live' });
  writeFileSync(join(w.root, 'went-live.jsonl'), `${readFileSync(join(w.root, 'went-live.jsonl'), 'utf8')}{"torn`);
  const last = await w.fx.lastWentLive();
  assert.deepEqual([last?.mission, last?.commit], ['M-5', 'e'.repeat(40)]);
});

test('journeyMarkers: today\'s web/src carries every marker of the installed contract (literals and JSX expressions); symlinks and big files are never read', async () => {
  // the real app: the gate passes on evolve/main as it is (a literal-only scan would refuse every change)
  const found = await scanJourneyMarkers(new URL('../../web/src', import.meta.url).pathname);
  assert.deepEqual(missingJourneyMarkers(loadJourneyContract(), found), []);
  assert.deepEqual(markersIn(`<div data-journey="a-one" /><p data-journey={x ? 'b-two' : undefined} />{...{ 'data-journey': 'c-three' }}<i data-journey={y && "d-four"}/> data-journeyX="no"`), ['a-one', 'b-two', 'c-three', 'd-four']);
  // a change tree: web/src with a symlinked file, a symlinked directory and an oversized file; only plain files count
  const w = world();
  const dir = join(w.paths.changes, 'M-6', 'a1');
  mkdirSync(join(dir, 'tree', 'web', 'src', 'pages'), { recursive: true });
  writeFileSync(join(dir, 'tree', 'web', 'src', 'pages', 'A.tsx'), '<div data-journey="overview-ready" />');
  const outside = mkdtempSync(join(tmpdir(), 'axion-t6-outside-'));
  writeFileSync(join(outside, 'B.tsx'), '<div data-journey="missions-ready" />');
  symlinkSync(join(outside, 'B.tsx'), join(dir, 'tree', 'web', 'src', 'B.tsx'));
  symlinkSync(outside, join(dir, 'tree', 'web', 'src', 'linked'));
  writeFileSync(join(dir, 'tree', 'web', 'src', 'Big.tsx'), `<div data-journey="settings-ready" />${' '.repeat(JOURNEY_SCAN.maxFileBytes)}`);
  writeFileSync(join(dir, 'tree', 'web', 'src', 'note.md'), '<div data-journey="agents-ready" />');
  assert.deepEqual([...await w.fx.journeyMarkers(dir)], ['overview-ready']);
  // web/src itself a symlink, or a directory outside the changes: refused
  const d2 = join(w.paths.changes, 'M-7', 'a1');
  mkdirSync(join(d2, 'tree', 'web'), { recursive: true });
  symlinkSync(join(dir, 'tree', 'web', 'src'), join(d2, 'tree', 'web', 'src'));
  await assert.rejects(w.fx.journeyMarkers(d2), /not a plain directory/);
  await assert.rejects(w.fx.journeyMarkers(outside), /not a change directory/);
});

test('the outcome demos: each anchor is in today\'s file exactly once; the patch touches no protected path and raises no flag; the slowdown is lock mode on GET /api/v1/missions only', () => {
  const app = readFileSync(new URL('../../server/src/app.ts', import.meta.url), 'utf8');
  const ctx = readFileSync(new URL('../../server/src/conversations/company-context.ts', import.meta.url), 'utf8');
  const cases: [string, string, string, (s: string) => string][] = [['server/src/app.ts', app, 'app', injectSlowdownPatch], ['server/src/conversations/company-context.ts', ctx, 'ctx', injectChatBreakPatch]];
  for (const [path, src, , patch] of cases) {
    const patched = patch(src);
    assert.notEqual(patched, src);
    assert.throws(() => patch(patched), /already carries/);
    assert.throws(() => patch('const x = 1;\n'), /anchor/);
    assert.throws(() => patch(src + src), /anchor/);
    assert.deepEqual(classify([{ path, status: 'M' }], loadRules()).hits, [], path);
    const added = patched.split('\n').filter((l) => !src.split('\n').includes(l));
    const diff = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -1,1 +1,${added.length} @@`, ...added.map((l) => `+${l}`), ''].join('\n');
    assert.deepEqual(gates({ diff, files: [{ path, status: 'M' }], secrets: [SECRET], report: '', message: 'evolve: injected demo' }), { protectedHits: [], secretHits: [], flags: [] }, path);
  }
  const slow = injectSlowdownPatch(app);
  assert.match(slow, /leaderMode \?\? 'always'\) === 'lock' && req\.method === 'GET' && req\.url\.split\('\?'\)\[0\] === '\/api\/v1\/missions'/);
  assert.match(slow, /setTimeout\(resolve, 1500\)/);
  assert.ok(!/health|auth\/hello|process\.env/.test(slow.split('\n').filter((l) => !app.includes(l)).join('\n')), 'never the health or hello routes; never the environment');
  assert.equal(ctx.split(CHAT_BREAK_ANCHOR).length, 2);
  // S6-R20: the break is lock mode only (the Guard's boot, slots and measure copies; never the checks' server tests, which assert the
  // company data and rejected the unconditional break 3 of 3 times on 2026-12-01, M-211); it reads the mode through configFromEnv
  const brk = injectChatBreakPatch(ctx);
  assert.match(brk, /^import \{ configFromEnv \} from '\.\.\/config\.ts';/m);
  assert.match(brk, /configFromEnv\(\)\.leaderMode === 'lock'/);
  assert.match(brk, /\? 'No company data is available right now\.' : out\.join\('\\n\\n'\)/);
  assert.ok(!/process\.env|process\?\.env|from 'node:process'/.test(brk.split('\n').filter((l) => !ctx.includes(l)).join('\n')), 'never the environment directly');
  assert.ok(!ctx.includes("from '../config.ts'"), 'company-context.ts does not import config today (the import anchor would double)');
});

test('injectSlowdown / injectChatBreak: a commit on the engineer\'s commit changing only the demo\'s file; a symlinked file is refused', { skip: !isRoot && 'needs root (chown)' }, async () => {
  const w = world();
  for (const [file, inject] of [['server/src/app.ts', 'injectSlowdown'], ['server/src/conversations/company-context.ts', 'injectChatBreak']] as const) {
    const dir = await w.fx.exportTree('M-8', 1, w.base);
    mkdirSync(join(dir, 'tree', ...file.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(join(dir, 'tree', ...file.split('/')), readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'));
    const eng = (await w.fx.commit({ changeDir: dir, parent: w.base, message: 'eng' }))!;
    const sha = await w.fx[inject]({ changeDir: dir, parent: eng });
    assert.deepEqual((await w.fx.diff(dir, eng, sha)).files, [{ path: file, status: 'M' }]);
    // a symlink in place of the file: refused, nothing written through it
    const d2 = await w.fx.exportTree('M-9', 1, w.base);
    mkdirSync(join(d2, 'tree', ...file.split('/').slice(0, -1)), { recursive: true });
    const target = join(mkdtempSync(join(tmpdir(), 'axion-t6-target-')), 'x.ts');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(d2, 'tree', ...file.split('/')));
    await assert.rejects(w.fx[inject]({ changeDir: d2, parent: w.base }), /not a regular file/);
    assert.equal(readFileSync(target, 'utf8'), 'keep');
  }
});

test('mission CLI step 6: outcome <id> and chat-alert (stdin only), file --origin revert --by-system evolve-outcome --why (argv), settings-set outcome keys', async () => {
  const answers: Record<string, { code: number; stdout: string }> = {
    outcome: { code: 0, stdout: '{"ok":true,"id":"M-3"}\n' }, 'chat-alert': { code: 0, stdout: '{"ok":true,"created":true,"id":"n-4"}\n' },
    file: { code: 0, stdout: '{"id":"M-21"}\n' }, 'settings-set': { code: 0, stdout: '{"ok":true,"settings":{}}\n' },
  };
  const f = dockerFake((args) => answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' });
  const w = world({ proc: f.proc });
  const argv = () => { const c = f.calls.at(-1)!; return c.args.slice(c.args.indexOf('src/cli/evolve-missions.ts') + 1); };
  const outcome = { verdict: 'kept' as const, reason: 'Live as cccccccccccc: no journey got worse', numbers: { maxRatio: 1.01 }, at: '2026-11-27T10:00:00.000Z' };
  assert.deepEqual(await w.fx.missions.recordOutcome('M-3', { commit: 'c'.repeat(40), outcome }), { ok: true });
  assert.deepEqual(argv(), ['outcome', 'M-3']);
  assert.deepEqual(JSON.parse(f.calls.at(-1)!.input), { commit: 'c'.repeat(40), outcome });
  answers.outcome = { code: 1, stdout: '{"error":"not_live"}\n' };
  assert.deepEqual(await w.fx.missions.recordOutcome('M-3', { commit: 'c'.repeat(40), outcome }), { ok: false, refusal: { error: 'not_live' } });
  answers.outcome = { code: 2, stdout: '{"error":"bad_input"}\n' };
  await assert.rejects(w.fx.missions.recordOutcome('M-3', { commit: 'c'.repeat(40), outcome }), /exit 2/);
  assert.deepEqual(await w.fx.missions.chatAlert({ at: '2026-11-27T10:00:00.000Z', score: 2.5, failed: 1 }), { created: true, id: 'n-4' });
  assert.deepEqual(argv(), ['chat-alert']);
  assert.deepEqual(JSON.parse(f.calls.at(-1)!.input), { at: '2026-11-27T10:00:00.000Z', score: 2.5, failed: 1 });
  assert.deepEqual(await w.fx.missions.fileRevert({ mission: 'M-3', commit: 'c'.repeat(40), bySystem: 'evolve-outcome', why: 'slower' }), { id: 'M-21' });
  assert.deepEqual(argv(), ['file', '--origin', 'revert', '--of', 'M-3', '--commit', 'c'.repeat(40), '--by-system', 'evolve-outcome', '--why', 'slower']);
  assert.equal(f.calls.at(-1)!.input, '', 'no stdin');
  const n = f.calls.length;
  for (const bad of [{ mission: 'M-3', commit: 'c'.repeat(40), bySystem: 'someone', why: 'slower' }, { mission: 'M-3', commit: 'c'.repeat(40), bySystem: 'evolve-outcome', why: 'boring' },
    { mission: '--of', commit: 'c'.repeat(40), bySystem: 'evolve-outcome' }]) {
    await assert.rejects(w.fx.missions.fileRevert(bad as never), /not a valid revert request/);
  }
  assert.equal(f.calls.length, n, 'a malformed request never reaches the CLI');
  await w.fx.missions.settingsSet({ outcomeEnabled: false });
  assert.deepEqual(JSON.parse(f.calls.at(-1)!.input), { outcomeEnabled: false }, 'the brake\'s patch is sent (never dropped as an empty patch)');
  await w.fx.missions.settingsSet({ chatCheckEnabled: true });
  assert.deepEqual(JSON.parse(f.calls.at(-1)!.input), { chatCheckEnabled: true });
  // strategy-evidence: the outcome reaches cleanEvidence (an unknown value is dropped)
  const ev = evidenceOf({ missions: [{ id: 'M-5', title: 't', origin: 'owner', status: 'completed', state: 'live', attempts: 1, failedStep: null, guardReason: null, earlier: [], feedback: [], createdAt: '2026-11-27T00:00:00.000Z', outcome: 'reverted' },
    { id: 'M-6', title: 't', origin: 'owner', status: 'completed', state: 'live', attempts: 1, failedStep: null, guardReason: null, earlier: [], feedback: [], createdAt: '2026-11-27T00:00:00.000Z', outcome: 'weird' }] });
  assert.deepEqual(ev.map((m) => m.outcome), ['reverted', undefined]);
});

test('mission CLI step 7 (Task 4a): config passes population: true; bench-results, bench-usage, population-list/-set, selection-record, bench-margin (stdin only, shapes checked)', async () => {
  const B = 'b'.repeat(40);
  const run = { id: 'b20261202100000-abcdef', strategyVersion: 2, split: 'train', benchBase: B, state: 'done', purpose: 'aa', solved: 1, total: 2, engineerSeconds: 60,
    startedAt: '2026-12-02T10:00:00.000Z', endedAt: '2026-12-02T10:30:00.000Z', results: [{ taskId: 't1', solved: true, failedStep: null, engineerSeconds: 30, filesChanged: 1 }] };
  const member = { version: 2, inPool: true, joinedAt: '2026-12-02T11:00:00.000Z', leftAt: null, leftReason: null, fitness: 0.5, novelty: 1, trainSolved: 1, trainTotal: 2, engineerSeconds: 60 };
  const answers: Record<string, { code: number; stdout: string }> = {
    config: { code: 0, stdout: '{"settings":null,"revertRequests":[],"queuedIdeas":0,"population":true}\n' },
    'bench-results': { code: 0, stdout: `${JSON.stringify({ runs: [run, { ...run, id: 'b20261202110000-abcdef', state: 'raced-out', purpose: 'seed' }] })}\n` },
    'bench-usage': { code: 0, stdout: '{"weekSeconds":600,"oneOffSeconds":120,"rejudgeSeconds":30}\n' },
    'population-list': { code: 0, stdout: `${JSON.stringify({ members: [member, { version: 'x' }, { ...member, version: 3, inPool: false, leftAt: '2026-12-02T12:00:00.000Z', leftReason: 'evicted', fitness: null, novelty: null, trainSolved: null, trainTotal: null }] })}\n` },
    'population-set': { code: 0, stdout: '{"ok":true}\n' },
    'selection-record': { code: 0, stdout: '{"ok":true}\n' },
    'bench-margin': { code: 0, stdout: '{"margin":3,"flips":3}\n' },
  };
  const f = dockerFake((args) => answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' });
  const w = world({ proc: f.proc });
  const last = () => { const c = f.calls.at(-1)!; return { argv: c.args.slice(c.args.indexOf('src/cli/evolve-missions.ts') + 1), body: c.input === '' ? null : JSON.parse(c.input) }; };
  assert.equal((await w.fx.missions.config()).population, true);
  answers.config = { code: 0, stdout: '{"settings":null,"revertRequests":[],"queuedIdeas":0}\n' };
  assert.equal('population' in (await w.fx.missions.config()), false, 'an older image: no population key');
  const runs = await w.fx.missions.benchResults({ strategyVersion: 2, benchBase: B, split: 'train' });
  assert.deepEqual(last(), { argv: ['bench-results'], body: { strategyVersion: 2, benchBase: B, split: 'train' } });
  assert.deepEqual(runs.map((r) => [r.purpose, r.state, r.results?.length]), [['aa', 'done', 1], ['seed', 'raced-out', 1]]);
  assert.deepEqual(await w.fx.missions.benchUsage({ benchBase: B }), { weekSeconds: 600, oneOffSeconds: 120, rejudgeSeconds: 30 });
  assert.deepEqual(last(), { argv: ['bench-usage'], body: { benchBase: B } });
  const members = await w.fx.missions.populationList({ benchBase: B });
  assert.deepEqual(last(), { argv: ['population-list'], body: { benchBase: B } });
  assert.deepEqual(members.map((m) => [m.version, m.inPool, m.fitness, m.leftReason]), [[2, true, 0.5, null], [3, false, null, 'evicted']]);
  const set = { benchBase: B, version: 2, inPool: true, reason: 'one-off: the A/A', fitness: 0.5, novelty: 1, trainSolved: 1, trainTotal: 2, engineerSeconds: 60 };
  assert.deepEqual(await w.fx.missions.populationSet(set), { ok: true });
  assert.deepEqual(last(), { argv: ['population-set'], body: set });
  // only the given numbers are sent (a missing one keeps the stored value)
  await w.fx.missions.populationSet({ benchBase: B, version: 3, inPool: true, reason: 'r' });
  assert.deepEqual(last().body, { benchBase: B, version: 3, inPool: true, reason: 'r' });
  answers['population-set'] = { code: 1, stdout: '{"error":"active_stays"}\n' };
  assert.deepEqual(await w.fx.missions.populationSet({ ...set, inPool: false }), { ok: false, refusal: { error: 'active_stays' } });
  const sel = { id: 'b20261202100000-abcdef', benchBase: B, cycleId: 's20261202100000', seed: 's20261202100000', weights: [{ version: 2, fitness: 0.5, novelty: 1, weight: 1 }], chosenVersion: 2, neighbours: [] };
  assert.deepEqual(await w.fx.missions.selectionRecord(sel), { ok: true });
  assert.deepEqual(last(), { argv: ['selection-record'], body: sel });
  assert.deepEqual(await w.fx.missions.benchMargin({ benchBase: B, raiseTo: 3, flips: 3 }), { margin: 3, flips: 3 });
  assert.deepEqual(last(), { argv: ['bench-margin'], body: { benchBase: B, raiseTo: 3, flips: 3 } });
  answers['bench-margin'] = { code: 0, stdout: '{"margin":null,"flips":0}\n' };
  assert.deepEqual(await w.fx.missions.benchMargin({ benchBase: B }), { margin: null, flips: 0 });
  assert.deepEqual(last().body, { benchBase: B });
  for (const [cmd, bad, call] of [
    ['bench-results', '{"runs":{}}', () => w.fx.missions.benchResults({ strategyVersion: 2, benchBase: B, split: 'train' })],
    ['bench-usage', '{"weekSeconds":-1,"oneOffSeconds":0}', () => w.fx.missions.benchUsage({ benchBase: B })],
    ['population-list', '{"members":null}', () => w.fx.missions.populationList({ benchBase: B })],
    ['bench-margin', '{"margin":"3","flips":0}', () => w.fx.missions.benchMargin({ benchBase: B })],
  ] as const) {
    answers[cmd] = { code: 0, stdout: `${bad}\n` };
    await assert.rejects(call(), new RegExp(cmd));
  }
});

const B8 = 'b'.repeat(40);
const bench8 = { benchBase: B8, trainSolved: 3, trainTotal: 4, holdoutSolved: null, holdoutTotal: null, engineerSeconds: 900, runIds: ['r1', 'r2'] };
function cliWorld(answers: Record<string, { code: number; stdout: string }>) {
  const f = dockerFake((args) => answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' });
  const w = world({ proc: f.proc });
  const last = () => { const c = f.calls.at(-1)!; return { argv: c.args.slice(c.args.indexOf('src/cli/evolve-missions.ts') + 1), body: c.input === '' ? null : JSON.parse(c.input) }; };
  return { w, last, count: () => f.calls.length };
}

test('mission CLI step 8: config passes sequential: true only when the CLI says so', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { config: { code: 0, stdout: '{"settings":null,"revertRequests":[],"queuedIdeas":0,"population":true,"sequential":true}\n' } };
  const { w } = cliWorld(answers);
  const c = await w.fx.missions.config();
  assert.deepEqual([c.population, c.sequential], [true, true]);
  for (const out of ['{"settings":null,"revertRequests":[],"queuedIdeas":0,"population":true}', '{"settings":null,"revertRequests":[],"queuedIdeas":0,"population":true,"sequential":false}',
    '{"settings":null,"revertRequests":[],"queuedIdeas":0,"population":true,"sequential":"yes"}']) {
    answers.config = { code: 0, stdout: `${out}\n` };
    assert.equal('sequential' in (await w.fx.missions.config()), false, out);
  }
});

test('mission CLI step 8: bench-usage needs rejudgeSeconds', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'bench-usage': { code: 0, stdout: '{"weekSeconds":600,"oneOffSeconds":120}\n' } };
  const { w } = cliWorld(answers);
  await assert.rejects(w.fx.missions.benchUsage({ benchBase: B8 }), /bench-usage/);
  for (const bad of ['-1', '1.5', '"3"', 'null']) {
    answers['bench-usage'] = { code: 0, stdout: `{"weekSeconds":600,"oneOffSeconds":120,"rejudgeSeconds":${bad}}\n` };
    await assert.rejects(w.fx.missions.benchUsage({ benchBase: B8 }), /bench-usage/, bad);
  }
  answers['bench-usage'] = { code: 0, stdout: '{"weekSeconds":600,"oneOffSeconds":120,"rejudgeSeconds":0}\n' };
  assert.deepEqual(await w.fx.missions.benchUsage({ benchBase: B8 }), { weekSeconds: 600, oneOffSeconds: 120, rejudgeSeconds: 0 });
});

test('mission CLI step 8: strategy-rejudge sends the body and maps exit 1 refusals', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'strategy-rejudge': { code: 0, stdout: '{"ok":true,"version":4,"outcome":"active","retired":2}\n' } };
  const { w, last } = cliWorld(answers);
  const body = { version: 4, benchBase: B8, againstVersion: 2, outcome: 'active' as const, reason: 'sequential: mean 3.5 vs 3', bench: { ...bench8, againstVersion: 2, runs: 3, meanSolved: 3.5, againstMean: 3 } };
  assert.deepEqual(await w.fx.missions.strategyRejudge(body), { ok: true });
  assert.deepEqual(last(), { argv: ['strategy-rejudge'], body });
  // the bench goes field by field: an extra field never reaches the strict CLI; the optional numbers only when given
  await w.fx.missions.strategyRejudge({ ...body, outcome: 'refused', bench: { ...bench8, extra: 1 } as never });
  assert.deepEqual(last().body, { ...body, outcome: 'refused', bench: bench8 });
  for (const error of ['already_rejudged', 'not_in_pool', 'cooling_off']) {
    answers['strategy-rejudge'] = { code: 1, stdout: `{"error":"${error}","reason":"x"}\n` };
    assert.deepEqual(await w.fx.missions.strategyRejudge(body), { ok: false, refusal: { error, reason: 'x' } });
  }
  answers['strategy-rejudge'] = { code: 2, stdout: '{"error":"bad_input"}\n' };
  await assert.rejects(w.fx.missions.strategyRejudge(body), /strategy-rejudge: exit 2/);
  answers['strategy-rejudge'] = { code: 1, stdout: '{"error":"failed"}\n' };
  await assert.rejects(w.fx.missions.strategyRejudge(body), /strategy-rejudge/);
});

test('mission CLI step 8: population-set and strategy-decide send runs, meanSolved and againstMean only when given', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'population-set': { code: 0, stdout: '{"ok":true}\n' }, 'strategy-decide': { code: 0, stdout: '{"ok":true}\n' } };
  const { w, last } = cliWorld(answers);
  const set = { benchBase: B8, version: 2, inPool: true, reason: 'r' };
  await w.fx.missions.populationSet({ ...set, trainSolved: 3, trainTotal: 4, runs: 3, meanSolved: 3.5 });
  assert.deepEqual(last(), { argv: ['population-set'], body: { ...set, trainSolved: 3, trainTotal: 4, runs: 3, meanSolved: 3.5 } });
  await w.fx.missions.populationSet({ ...set, meanSolved: 0 });
  assert.deepEqual(last().body, { ...set, meanSolved: 0 }, 'a zero is given, not dropped');
  await w.fx.missions.populationSet(set);
  assert.deepEqual(last().body, set);
  const d = { version: 4, state: 'active' as const, reason: 'r' };
  await w.fx.missions.strategyDecide({ ...d, bench: { ...bench8, againstVersion: 2, runs: 2, meanSolved: 3.5, againstMean: 3 } });
  assert.deepEqual(last(), { argv: ['strategy-decide'], body: { ...d, bench: { ...bench8, againstVersion: 2, runs: 2, meanSolved: 3.5, againstMean: 3 } } });
  await w.fx.missions.strategyDecide({ ...d, bench: { ...bench8, againstMean: 0 } });
  assert.deepEqual(last().body.bench, { ...bench8, againstMean: 0 });
  await w.fx.missions.strategyDecide({ ...d, bench: bench8 });
  assert.deepEqual(last().body.bench, bench8);
});

test('mission CLI step 8: population-list reads runs, meanSolved, rejudgedAt and rejudgeReason (absent -> null)', async () => {
  const member = { version: 2, inPool: true, joinedAt: '2026-12-02T11:00:00.000Z', leftAt: null, leftReason: null, fitness: 0.5, novelty: 1, trainSolved: 1, trainTotal: 2, engineerSeconds: 60 };
  const full = { ...member, version: 3, runs: 3, meanSolved: 3.5, rejudgedAt: '2026-12-03T10:00:00.000Z', rejudgeReason: 'sequential: mean 3.5 vs 3' };
  const answers: Record<string, { code: number; stdout: string }> = { 'population-list': { code: 0, stdout: `${JSON.stringify({ members: [member, full, { ...member, version: 4, runs: null, meanSolved: null, rejudgedAt: null, rejudgeReason: null },
    { ...member, version: 5, runs: 'x' }, { ...member, version: 6, meanSolved: -1 }, { ...member, version: 7, rejudgedAt: 5 }] })}\n` } };
  const { w } = cliWorld(answers);
  const rows = await w.fx.missions.populationList({ benchBase: B8 });
  assert.deepEqual(rows.map((m) => [m.version, m.runs, m.meanSolved, m.rejudgedAt, m.rejudgeReason]), [
    [2, null, null, null, null], [3, 3, 3.5, '2026-12-03T10:00:00.000Z', 'sequential: mean 3.5 vs 3'], [4, null, null, null, null]]);
});

test('mission CLI step 13 (S13-R2): bench-task-counts sends {benchBase, purpose} on stdin; the answer is checked field by field (solved <= of, a task id, counts, seconds)', async () => {
  const ok = '{"tasks":[{"taskId":"t7","solved":1,"of":3},{"taskId":"t8-9","solved":0,"of":2}],"seconds":120}\n';
  const answers: Record<string, { code: number; stdout: string }> = { 'bench-task-counts': { code: 0, stdout: ok } };
  const { w, last } = cliWorld(answers);
  assert.deepEqual(await w.fx.missions.benchTaskCounts({ benchBase: B8, purpose: 'screen' }),
    { tasks: [{ taskId: 't7', solved: 1, of: 3 }, { taskId: 't8-9', solved: 0, of: 2 }], seconds: 120 });
  assert.deepEqual(last(), { argv: ['bench-task-counts'], body: { benchBase: B8, purpose: 'screen' } });
  const row = (r: string) => `{"tasks":[${r}],"seconds":5}\n`;
  for (const bad of [
    row('{"taskId":"t7","solved":4,"of":3}'), row('{"taskId":"nope","solved":0,"of":1}'), row('{"taskId":"t7","solved":-1,"of":1}'),
    row('{"taskId":"t7","solved":0,"of":-1}'), row('{"taskId":"t7","solved":0.5,"of":1}'), row('{"taskId":"t7","solved":"1","of":1}'), row('{"taskId":"t7","solved":0}'),
    row('null'), '{"tasks":{},"seconds":5}\n', '{"tasks":[],"seconds":-1}\n', '{"tasks":[],"seconds":1.5}\n', '{"tasks":[]}\n',
  ]) {
    answers['bench-task-counts'] = { code: 0, stdout: bad };
    await assert.rejects(w.fx.missions.benchTaskCounts({ benchBase: B8, purpose: 'screen' }), /bench-task-counts/, bad);
  }
  // a repeated task id is refused (the screening step sums the counts); the text names no id
  answers['bench-task-counts'] = { code: 0, stdout: '{"tasks":[{"taskId":"t7","solved":1,"of":3},{"taskId":"t7","solved":0,"of":2}],"seconds":5}\n' };
  await assert.rejects(w.fx.missions.benchTaskCounts({ benchBase: B8, purpose: 'screen' }), (e: Error) => /bench-task-counts: a task id is repeated$/.test(e.message) && !e.message.includes('t7'));
  answers['bench-task-counts'] = { code: 1, stdout: '{"error":"x"}\n' };
  await assert.rejects(w.fx.missions.benchTaskCounts({ benchBase: B8, purpose: 'screen' }), /bench-task-counts/);
});

test('mission CLI step 15 (S15-R4, R10): bench-task-counts with a step sends the filter and requires secondsToday and running; without it the body and answer stay step 13\'s', async () => {
  const RUN = 'b20261210080000-abcdef';
  const answers: Record<string, { code: number; stdout: string }> = { 'bench-task-counts': { code: 0, stdout: `{"tasks":[{"taskId":"t901","solved":1,"of":3}],"seconds":120,"secondsToday":60,"running":[{"id":"${RUN}","startedAt":"2026-12-10T08:00:00.000Z","seconds":30,"solved":1,"total":2}]}\n` } };
  const { w, last } = cliWorld(answers);
  const step = { number: 901, batch: 'A' as const, includeUnstamped: true };
  assert.deepEqual(await w.fx.missions.benchTaskCounts({ benchBase: B8, purpose: 'screen', step }), { tasks: [{ taskId: 't901', solved: 1, of: 3 }], seconds: 120, secondsToday: 60,
    running: [{ id: RUN, startedAt: '2026-12-10T08:00:00.000Z', seconds: 30, solved: 1, total: 2 }] });
  assert.deepEqual(last(), { argv: ['bench-task-counts'], body: { benchBase: B8, purpose: 'screen', step } });
  // without a step: no step in the body, no secondsToday in the answer (even when the CLI sends one)
  assert.deepEqual(await w.fx.missions.benchTaskCounts({ benchBase: B8, purpose: 'screen' }), { tasks: [{ taskId: 't901', solved: 1, of: 3 }], seconds: 120 });
  assert.deepEqual(last(), { argv: ['bench-task-counts'], body: { benchBase: B8, purpose: 'screen' } });
  const runRow = (o: Record<string, unknown>) => `{"tasks":[],"seconds":5,"secondsToday":1,"running":[${JSON.stringify({ id: RUN, startedAt: '2026-12-10T08:00:00.000Z', seconds: 3, solved: 0, total: 1, ...o })}]}\n`;
  for (const bad of ['{"tasks":[],"seconds":5,"running":[]}\n', '{"tasks":[],"seconds":5,"secondsToday":-1,"running":[]}\n', '{"tasks":[],"seconds":5,"secondsToday":1.5,"running":[]}\n',
    '{"tasks":[],"seconds":5,"secondsToday":"1","running":[]}\n', '{"tasks":[],"seconds":5,"secondsToday":1}\n', '{"tasks":[],"seconds":5,"secondsToday":1,"running":{}}\n',
    runRow({ id: 'no such/id' }), runRow({ startedAt: 'never' }), runRow({ seconds: -1 }), runRow({ solved: 2, total: 1 }), runRow({ total: 0.5 })]) {
    answers['bench-task-counts'] = { code: 0, stdout: bad };
    await assert.rejects(w.fx.missions.benchTaskCounts({ benchBase: B8, purpose: 'screen', step: { number: 901, batch: 'B', includeUnstamped: false } }), /bench-task-counts/, bad);
  }
});

test('mission CLI step 13 (S13-R2): config passes screening: true only when the CLI says so', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { config: { code: 0, stdout: '{"settings":null,"revertRequests":[],"queuedIdeas":0,"population":true,"screening":true}\n' } };
  const { w } = cliWorld(answers);
  assert.equal((await w.fx.missions.config()).screening, true);
  for (const x of ['', ',"screening":false', ',"screening":"yes"']) {
    answers.config = { code: 0, stdout: `{"settings":null,"revertRequests":[],"queuedIdeas":0,"population":true${x}}\n` };
    assert.equal('screening' in (await w.fx.missions.config()), false, x);
  }
});

// ---- step 15 (S15-R1, R2, R11): the step-* wrappers and bench-start's stamp (synthetic shas; no task id) ----
const STEP_SHA = 'e'.repeat(64);
const STEP_RULES = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: B8, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'd'.repeat(64), poolCount: 26 },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 3 },
} as const;
const STEP_PINS = { 'evolve/runner/screen.ts': '1'.repeat(40) };
const ok1 = (o: unknown) => ({ code: 0, stdout: `${JSON.stringify(o)}\n` });
const refused = (error: string) => ({ code: 1, stdout: `${JSON.stringify({ error })}\n` });

test('mission CLI step 15: config passes steps: true only when the CLI says so', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { config: ok1({ settings: null, revertRequests: [], queuedIdeas: 0, population: true, steps: true }) };
  const { w } = cliWorld(answers);
  assert.equal((await w.fx.missions.config()).steps, true);
  for (const x of [{}, { steps: false }, { steps: 'yes' }, { steps: 1 }]) {
    answers.config = ok1({ settings: null, revertRequests: [], queuedIdeas: 0, population: true, ...x });
    assert.equal('steps' in (await w.fx.missions.config()), false, JSON.stringify(x));
  }
});

test('mission CLI step 15: bench-start carries the step stamp on stdin only when given; a bad_stamp refusal comes back as { ok: false }', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'bench-start': ok1({ ok: true, id: 'r1' }) };
  const { w, last } = cliWorld(answers);
  const b = { id: 'r1', strategyVersion: 3, split: 'train' as const, benchBase: B8, purpose: 'screen' as const };
  assert.deepEqual(await w.fx.missions.benchStart(b), { ok: true });
  assert.deepEqual(last(), { argv: ['bench-start'], body: b }, 'no step key without a stamp');
  assert.deepEqual(await w.fx.missions.benchStart({ ...b, step: { number: 915, rulesSha256: STEP_SHA, batch: 'A' } }), { ok: true });
  assert.deepEqual(last(), { argv: ['bench-start'], body: { ...b, step: { number: 915, rulesSha256: STEP_SHA, batch: 'A' } } });
  answers['bench-start'] = refused('bad_stamp');
  assert.deepEqual(await w.fx.missions.benchStart({ ...b, step: { number: 915, rulesSha256: 'f'.repeat(64), batch: 'B' } }), { ok: false, refusal: { error: 'bad_stamp' } });
});

test('mission CLI step 15: step-state is shape-checked (step, rules with their pins, requests), and a bad shape throws without a value', async () => {
  const state = {
    step: { number: 915, state: 'frozen', title: 'A step', goal: 'A goal', designMd: '# D', designState: 'published', golive: { gitDir: '/srv/x/repo.git', incomingRef: 'evolve-step915' } },
    rules: { version: 2, rules: STEP_RULES, sha256: STEP_SHA, codePins: STEP_PINS },
    requests: [
      { id: 'q1', fn: 'F3', params: { base: B8, n: 16 }, requestedBy: 'u-1', at: '2026-12-10T10:00:00.000Z' },
      { id: 'q2', fn: 'F3', params: { base: 'nope', n: 99 }, requestedBy: 'u-1', at: '2026-12-10T11:00:00.000Z' },
      { id: 'q3', fn: 'F1', params: { rules: STEP_RULES }, requestedBy: 'u-owner', at: '2026-12-10T12:00:00.000Z' },
    ],
  };
  const answers: Record<string, { code: number; stdout: string }> = { 'step-state': ok1(state) };
  const { w, last } = cliWorld(answers);
  const r = await w.fx.missions.stepState();
  assert.deepEqual(last(), { argv: ['step-state'], body: null });
  assert.equal(r.step?.number, 915);
  assert.deepEqual(r.step?.golive, { gitDir: '/srv/x/repo.git', incomingRef: 'evolve-step915' });
  assert.deepEqual(r.rules, { version: 2, rules: STEP_RULES, sha256: STEP_SHA, codePins: STEP_PINS, frozenAt: null }); // step 16: an answer without frozenAt (an older image) reads null
  assert.deepEqual(r.requests.map((q) => [q.id, q.fn, q.requestedBy, q.at]), [['q1', 'F3', 'u-1', '2026-12-10T10:00:00.000Z'], ['q2', 'F3', 'u-1', '2026-12-10T11:00:00.000Z'], ['q3', 'F1', 'u-owner', '2026-12-10T12:00:00.000Z']]);
  assert.deepEqual(r.requests[0].params, { base: B8, n: 16 }); // the stored params as they are (the step functions check them against the allow-list)
  // no step: empty
  answers['step-state'] = ok1({ step: null, rules: null, requests: [] });
  assert.deepEqual(await w.fx.missions.stepState(), { step: null, rules: null, requests: [], claimed: [], ended: [], planRequests: [] }, 'an answer without claimed reads as none claimed (step 16: nor ended, nor plan requests)');
  answers['step-state'] = ok1({ step: null, rules: null, requests: [], claimed: [] });
  assert.deepEqual(await w.fx.missions.stepState(), { step: null, rules: null, requests: [], claimed: [], ended: [], planRequests: [] });
  // bad shapes throw
  const bads: unknown[] = [
    { ...state, step: { ...state.step, state: 'open' } }, { ...state, step: { ...state.step, designState: 'x' } }, { ...state, step: { ...state.step, golive: { gitDir: 1 } } },
    { ...state, rules: { ...state.rules, sha256: 'xyz' } }, { ...state, rules: { ...state.rules, codePins: {} } }, { ...state, rules: { ...state.rules, codePins: { 'a.ts': 'xyz' } } }, { ...state, rules: { ...state.rules, rules: 'x' } },
    { ...state, requests: {} }, { ...state, requests: [{ ...state.requests[0], fn: 'F9' }] }, { ...state, requests: [{ ...state.requests[0], requestedBy: 5 }] },
    { step: null, rules: state.rules, requests: [] }, { step: null, rules: null, requests: [state.requests[0]] },
  ];
  for (const b of bads) {
    answers['step-state'] = ok1(b);
    await assert.rejects(w.fx.missions.stepState(), /step-state/, JSON.stringify(b).slice(0, 60));
  }
  answers['step-state'] = { code: 2, stdout: '{"error":"usage"}\n' };
  await assert.rejects(w.fx.missions.stepState(), /step-state/);
});

test('mission CLI step 15 (review I1): step-state\'s pendingDraft (a newer draft waiting for the scrub) is read when present, absent reads as none; a bad one throws', async () => {
  const step = { number: 915, state: 'frozen', title: 'A step', goal: 'A goal', designMd: '# D', designState: 'published', golive: null };
  const draft = { number: 916, title: 'Next', goal: 'Its goal', designMd: '# Raw', designState: 'pending-scrub' };
  const answers: Record<string, { code: number; stdout: string }> = { 'step-state': ok1({ step, rules: null, requests: [], claimed: [], pendingDraft: draft }) };
  const { w } = cliWorld(answers);
  assert.deepEqual((await w.fx.missions.stepState()).pendingDraft, draft);
  answers['step-state'] = ok1({ step, rules: null, requests: [], claimed: [] });
  assert.equal('pendingDraft' in (await w.fx.missions.stepState()), false, 'absent: none');
  answers['step-state'] = ok1({ step, rules: null, requests: [], claimed: [], pendingDraft: { ...draft, designMd: null } });
  assert.equal((await w.fx.missions.stepState()).pendingDraft?.designMd, null);
  for (const b of [
    { step, rules: null, requests: [], pendingDraft: { ...draft, designState: 'published' } }, { step, rules: null, requests: [], pendingDraft: { ...draft, number: 'x' } },
    { step, rules: null, requests: [], pendingDraft: { ...draft, title: 5 } }, { step, rules: null, requests: [], pendingDraft: { ...draft, number: 915 } },
    { step, rules: null, requests: [], pendingDraft: 'x' }, { step: null, rules: null, requests: [], pendingDraft: draft },
  ]) {
    answers['step-state'] = ok1(b);
    await assert.rejects(w.fx.missions.stepState(), (e: Error) => /step-state/.test(e.message) && !/# Raw|Next/.test(e.message), JSON.stringify(b).slice(0, 80));
  }
});

test('mission CLI step 15 (review I1): step-close sends {number, outcome} on stdin; the answer is checked; a refusal comes back as { ok: false }', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'step-close': ok1({ ok: true, number: 915, state: 'closed', from: 'frozen' }) };
  const { w, last } = cliWorld(answers);
  assert.deepEqual(await w.fx.missions.stepClose({ number: 915, outcome: 'closed' }), { ok: true, state: 'closed', from: 'frozen' });
  assert.deepEqual(last(), { argv: ['step-close'], body: { number: 915, outcome: 'closed' } });
  answers['step-close'] = ok1({ ok: true, number: 916, state: 'abandoned', from: 'draft' });
  assert.deepEqual(await w.fx.missions.stepClose({ number: 916, outcome: 'abandoned' }), { ok: true, state: 'abandoned', from: 'draft' });
  for (const error of ['bad_transition', 'no_such_step']) {
    answers['step-close'] = refused(error);
    assert.deepEqual(await w.fx.missions.stepClose({ number: 915, outcome: 'closed' }), { ok: false, refusal: { error } });
  }
  for (const bad of [{ ok: true, number: 915, state: 'open', from: 'frozen' }, { ok: true, number: 915, state: 'abandoned', from: 'frozen' }, { ok: true, number: 915, state: 'closed' }, { ok: true, number: 915, state: 'closed', from: 'nowhere' }]) {
    answers['step-close'] = ok1(bad);
    await assert.rejects(w.fx.missions.stepClose({ number: 915, outcome: 'closed' }), /step-close/, JSON.stringify(bad));
  }
  answers['step-close'] = { code: 2, stdout: '{"error":"bad_input"}\n' };
  await assert.rejects(w.fx.missions.stepClose({ number: 915, outcome: 'closed' }), /step-close/);
});

test('mission CLI step 15 (ruling R9): step-state\'s claimed requests are read as id, fn and claimedAt; a bad one throws without a value', async () => {
  const state = { step: { number: 915, state: 'frozen', title: 'A step', goal: 'A goal', designMd: null, designState: 'published', golive: null }, rules: null, requests: [],
    claimed: [{ id: 'q7', fn: 'F4', claimedAt: '2026-12-10T09:00:00.000Z' }, { id: 'q8', fn: 'F1', claimedAt: '2026-12-10T09:30:00.000Z' }] };
  const answers: Record<string, { code: number; stdout: string }> = { 'step-state': ok1(state) };
  const { w } = cliWorld(answers);
  assert.deepEqual((await w.fx.missions.stepState()).claimed, state.claimed.map((c) => ({ ...c, phase: null, attempt: null }))); // step 16: no phase without a plan
  const bads: unknown[] = [
    { ...state, claimed: {} }, { ...state, claimed: [{ id: 'q7', fn: 'F9', claimedAt: '2026-12-10T09:00:00.000Z' }] }, { ...state, claimed: [{ id: 5, fn: 'F4', claimedAt: '2026-12-10T09:00:00.000Z' }] },
    { ...state, claimed: [{ id: 'q7', fn: 'F4', claimedAt: 'yesterday' }] }, { ...state, claimed: [{ id: 'q7', fn: 'F4' }] },
    { step: null, rules: null, requests: [], claimed: state.claimed },
  ];
  for (const b of bads) {
    answers['step-state'] = ok1(b);
    await assert.rejects(w.fx.missions.stepState(), /step-state/, JSON.stringify(b).slice(0, 60));
  }
});

test('mission CLI step 15: step-events sends {number, kind?, since?} and reads id, kind, at, actor and summary; a bad row throws without a value', async () => {
  const ev = (id: string, o: Record<string, unknown> = {}) => ({ id, kind: 'F4', at: '2026-12-10T10:00:00.000Z', actor: 'runner', summary: { model: true, ok: true, part: 1 }, ...o });
  const answers: Record<string, { code: number; stdout: string }> = { 'step-events': ok1({ events: [ev('12'), ev('11', { kind: 'note', actor: 'owner', summary: {} })], firstAt: '2026-12-09T09:00:00.000Z' }) };
  const { w, last, count } = cliWorld(answers);
  assert.deepEqual(await w.fx.missions.stepEvents({ number: 915 }), { events: [ev('12'), ev('11', { kind: 'note', actor: 'owner', summary: {} })], firstAt: '2026-12-09T09:00:00.000Z' });
  assert.deepEqual(last(), { argv: ['step-events'], body: { number: 915 } });
  await w.fx.missions.stepEvents({ number: 915, kind: 'F4', since: '2026-12-10T00:00:00.000Z' });
  assert.deepEqual(last(), { argv: ['step-events'], body: { number: 915, kind: 'F4', since: '2026-12-10T00:00:00.000Z' } });
  answers['step-events'] = ok1({ events: [], firstAt: null });
  assert.deepEqual(await w.fx.missions.stepEvents({ number: 915 }), { events: [], firstAt: null });
  for (const bad of [
    { events: [ev('x1')], firstAt: null }, { events: [ev('1', { kind: 'F9' })], firstAt: null }, { events: [ev('1', { actor: 'anyone' })], firstAt: null },
    { events: [ev('1', { at: 'nope' })], firstAt: null }, { events: [ev('1', { summary: { nested: { a: 1 } } })], firstAt: null }, { events: [ev('1', { summary: { reason: 'x'.repeat(81) } })], firstAt: null },
    { events: [ev('1', { textMd: 'a text body' })], firstAt: null }, { events: [ev('1')], firstAt: 'nope' }, { events: [ev('1')] }, { events: {}, firstAt: null }, {},
    { events: Array.from({ length: 501 }, (_, i) => ev(String(i))), firstAt: null },
  ]) {
    answers['step-events'] = ok1(bad);
    await assert.rejects(w.fx.missions.stepEvents({ number: 915 }), (e: Error) => /step-events/.test(e.message) && !/a text body|x{81}/.test(e.message), JSON.stringify(bad).slice(0, 80));
  }
  answers['step-events'] = refused('no_such_step');
  await assert.rejects(w.fx.missions.stepEvents({ number: 915 }), /step-events/);
  // review M10 / ledger N3: since is a strict ISO-8601 UTC time with milliseconds, checked before the CLI is called (another form is never sent)
  answers['step-events'] = ok1({ events: [], firstAt: null });
  const n = count();
  for (const since of ['2026-12-10', '2026-02-30T00:00:00.000Z', '1969-12-31T00:00:00.000Z', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00.000+01:00', 'yesterday', '2026-13-40T00:00:00.000Z', '']) {
    await assert.rejects(w.fx.missions.stepEvents({ number: 915, since }), (e: Error) => /step-events/.test(e.message) && !e.message.includes(since || '\u0000'), since);
  }
  assert.equal(count(), n, 'no CLI call for a bad since');
});

test('mission CLI step 15: step-create, -publish, -golive and -event send their bodies on stdin and map refusals; the event summary is checked before it is sent', async () => {
  const answers: Record<string, { code: number; stdout: string }> = {};
  const { w, last } = cliWorld(answers);
  answers['step-create'] = ok1({ ok: true, number: 915 });
  assert.deepEqual(await w.fx.missions.stepCreate({ number: 915, title: 'T', goal: 'G', designMd: '# D' }), { ok: true });
  assert.deepEqual(last(), { argv: ['step-create'], body: { number: 915, title: 'T', goal: 'G', designMd: '# D' } });
  answers['step-create'] = refused('step_exists');
  assert.deepEqual(await w.fx.missions.stepCreate({ number: 915, title: 'T', goal: 'G', designMd: '# D' }), { ok: false, refusal: { error: 'step_exists' } });

  answers['step-publish'] = ok1({ ok: true, number: 915 });
  await w.fx.missions.stepPublish({ number: 915, designMd: '# Scrubbed' });
  assert.deepEqual(last(), { argv: ['step-publish'], body: { number: 915, designMd: '# Scrubbed' } });
  await w.fx.missions.stepPublish({ number: 915, designMd: '# S', title: 'T2', goal: 'G2' });
  assert.deepEqual(last().body, { number: 915, designMd: '# S', title: 'T2', goal: 'G2' });
  answers['step-publish'] = refused('not_pending');
  assert.deepEqual(await w.fx.missions.stepPublish({ number: 915, designMd: '# S' }), { ok: false, refusal: { error: 'not_pending' } });

  answers['step-golive'] = ok1({ ok: true, number: 915 });
  await w.fx.missions.stepGolive({ number: 915, gitDir: '/srv/x/repo.git', incomingRef: 'evolve-step915' });
  assert.deepEqual(last(), { argv: ['step-golive'], body: { number: 915, gitDir: '/srv/x/repo.git', incomingRef: 'evolve-step915' } });

  answers['step-event'] = ok1({ ok: true, number: 915 });
  const ev = { number: 915, fn: 'F3' as const, actor: 'runner' as const, summary: { runs: 16, power: 0.62, ok: true, rates: [0.5, 0.75], reason: 'short' }, textMd: null };
  assert.deepEqual(await w.fx.missions.stepEvent(ev), { ok: true });
  assert.deepEqual(last(), { argv: ['step-event'], body: ev });
  for (const summary of [{ nested: { a: 1 } }, { reason: 'x'.repeat(81) }, { bad: null }, { list: [1, 'a'] }, { 'bad key': 1 }]) {
    answers['step-event'] = ok1({ ok: true });
    await assert.rejects(w.fx.missions.stepEvent({ ...ev, summary: summary as never }), /summary is not valid/);
  }
  answers['step-event'] = refused('no_such_step');
  assert.deepEqual(await w.fx.missions.stepEvent(ev), { ok: false, refusal: { error: 'no_such_step' } });
  answers['step-event'] = { code: 2, stdout: '{"error":"bad_input"}\n' };
  await assert.rejects(w.fx.missions.stepEvent(ev), /step-event/);
});

test('mission CLI step 15: step-freeze sends rules and pins (by only when given) and checks the answer; step-request carries requestedBy', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'step-freeze': ok1({ ok: true, version: 1, sha256: STEP_SHA, previous: null }) };
  const { w, last } = cliWorld(answers);
  assert.deepEqual(await w.fx.missions.stepFreeze({ number: 915, rules: STEP_RULES as never, codePins: STEP_PINS }), { ok: true, version: 1, sha256: STEP_SHA, previous: null });
  assert.deepEqual(last(), { argv: ['step-freeze'], body: { number: 915, rules: STEP_RULES, codePins: STEP_PINS } });
  answers['step-freeze'] = ok1({ ok: true, version: 2, sha256: STEP_SHA, previous: 'a'.repeat(64) });
  assert.equal((await w.fx.missions.stepFreeze({ number: 915, rules: STEP_RULES as never, codePins: STEP_PINS, by: 'u-owner' }) as { previous: string }).previous, 'a'.repeat(64));
  assert.deepEqual(last().body, { number: 915, rules: STEP_RULES, codePins: STEP_PINS, by: 'u-owner' });
  answers['step-freeze'] = refused('design_pending');
  assert.deepEqual(await w.fx.missions.stepFreeze({ number: 915, rules: STEP_RULES as never, codePins: STEP_PINS }), { ok: false, refusal: { error: 'design_pending' } });
  for (const bad of [{ ok: true, version: 0.5, sha256: STEP_SHA, previous: null }, { ok: true, version: 1, sha256: 'x', previous: null }, { ok: true, version: 1, sha256: STEP_SHA }]) {
    answers['step-freeze'] = ok1(bad);
    await assert.rejects(w.fx.missions.stepFreeze({ number: 915, rules: STEP_RULES as never, codePins: STEP_PINS }), /step-freeze/);
  }
  answers['step-freeze'] = { code: 2, stdout: '{"error":"bad_input"}\n' };
  await assert.rejects(w.fx.missions.stepFreeze({ number: 915, rules: STEP_RULES as never, codePins: STEP_PINS }), /step-freeze/);

  answers['step-request'] = ok1({ ok: true, id: 'q3', state: 'claimed', fn: 'F1', params: { rules: STEP_RULES }, requestedBy: 'u-owner' });
  const r = await w.fx.missions.stepRequest({ id: 'q3', state: 'claimed' });
  assert.deepEqual(last(), { argv: ['step-request'], body: { id: 'q3', state: 'claimed' } });
  assert.deepEqual(r, { ok: true, id: 'q3', state: 'claimed', fn: 'F1', params: { rules: STEP_RULES }, requestedBy: 'u-owner' });
  answers['step-request'] = ok1({ ok: true, id: 'q3', state: 'refused', fn: 'F1', params: {}, requestedBy: 'u-owner' });
  await w.fx.missions.stepRequest({ id: 'q3', state: 'refused', reason: 'out of range' });
  assert.deepEqual(last().body, { id: 'q3', state: 'refused', reason: 'out of range' });
  answers['step-request'] = refused('bad_transition');
  assert.deepEqual(await w.fx.missions.stepRequest({ id: 'q3', state: 'done' }), { ok: false, refusal: { error: 'bad_transition' } });
  answers['step-request'] = ok1({ ok: true, id: 'q3', state: 'done', fn: 'F9', params: {}, requestedBy: 'u' });
  await assert.rejects(w.fx.missions.stepRequest({ id: 'q3', state: 'done' }), /step-request/);
});

test('mission CLI step 15: step-train-runs sends {base, n}; every run is checked and every solved list has the first one\'s length', async () => {
  const run = (id: string, solved: unknown[], o: Record<string, unknown> = {}) => ({ id, purpose: 'cycle', strategyVersion: 1, engineerSeconds: 120, solved, ...o });
  const answers: Record<string, { code: number; stdout: string }> = { 'step-train-runs': ok1({ runs: [run('r1', [1, 0, 1]), run('r2', [0, 0, 1], { engineerSeconds: 0 })] }) };
  const { w, last } = cliWorld(answers);
  assert.deepEqual(await w.fx.missions.stepTrainRuns({ base: B8, n: 16 }), [run('r1', [1, 0, 1]), run('r2', [0, 0, 1], { engineerSeconds: 0 })]);
  assert.deepEqual(last(), { argv: ['step-train-runs'], body: { base: B8, n: 16 } });
  answers['step-train-runs'] = ok1({ runs: [] });
  assert.deepEqual(await w.fx.missions.stepTrainRuns({ base: B8, n: 16 }), []);
  for (const bad of [
    { runs: [run('r1', [1, 0]), run('r2', [1])] }, { runs: [run('r1', [2])] }, { runs: [run('r1', [true])] }, { runs: [run('r1', 'x')] },
    { runs: [run('r1', [1], { engineerSeconds: -1 })] }, { runs: [run('r1', [1], { engineerSeconds: 1.5 })] }, { runs: [run('r1', [1], { strategyVersion: 'v1' })] }, { runs: {} }, {},
  ]) {
    answers['step-train-runs'] = ok1(bad);
    await assert.rejects(w.fx.missions.stepTrainRuns({ base: B8, n: 16 }), /step-train-runs/, JSON.stringify(bad));
  }
  answers['step-train-runs'] = refused('task_sets_differ');
  await assert.rejects(w.fx.missions.stepTrainRuns({ base: B8, n: 16 }), /step-train-runs/);
});

test('mission CLI step 15: step-requests-text sends the mission ids and returns only the named missions\' texts; step-notify sends {key, title, body} and reads created and id', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'step-requests-text': ok1({ texts: { 'M-1': 'Make the list denser.', 'M-3': 'Another request.' } }) };
  const { w, last } = cliWorld(answers);
  assert.deepEqual(await w.fx.missions.stepRequestsText({ missions: ['M-1', 'M-2', 'M-3'] }), { 'M-1': 'Make the list denser.', 'M-3': 'Another request.' });
  assert.deepEqual(last(), { argv: ['step-requests-text'], body: { missions: ['M-1', 'M-2', 'M-3'] } });
  for (const bad of [{ texts: { 'M-9': 'not asked' } }, { texts: { 'M-1': 5 } }, { texts: { 'not an id': 'x' } }, { texts: [] }, {}]) {
    answers['step-requests-text'] = ok1(bad);
    await assert.rejects(w.fx.missions.stepRequestsText({ missions: ['M-1'] }), /step-requests-text/, JSON.stringify(bad));
  }
  answers['step-notify'] = ok1({ ok: true, created: true, id: 'n-7' });
  assert.deepEqual(await w.fx.missions.stepNotify({ key: 'step15-ready', title: 'Steps are ready', body: 'Open the Steps tab.' }), { created: true, id: 'n-7' });
  assert.deepEqual(last(), { argv: ['step-notify'], body: { key: 'step15-ready', title: 'Steps are ready', body: 'Open the Steps tab.' } });
  answers['step-notify'] = ok1({ ok: true, created: false, id: null });
  assert.deepEqual(await w.fx.missions.stepNotify({ key: 'step15-ready', title: 'T', body: 'B' }), { created: false, id: null });
  answers['step-notify'] = ok1({ ok: true, id: 'n-7' });
  await assert.rejects(w.fx.missions.stepNotify({ key: 'k', title: 'T', body: 'B' }), /step-notify/);
  answers['step-notify'] = { code: 2, stdout: '{"error":"bad_input"}\n' };
  await assert.rejects(w.fx.missions.stepNotify({ key: 'k', title: 'T', body: 'B' }), /step-notify/);
});
