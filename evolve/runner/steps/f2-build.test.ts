// Evolution step 15, F2 (S15-R4): the build against a fake mission CLI, a fake child and a fake docker. Fixtures are synthetic (9xx ids);
// no test reaches /srv/axion-evolve, /var/lib/axion-trial or a real docker (every directory is a temp one, every effect injected).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupTrial, runF2, run, scanTexts, trialPaths } from './f2-build.ts';
import type { Docker, F2Deps, Spawner } from './f2-build.ts';
import type { RunnerEffects } from '../loop.ts';

const BASE = 'b'.repeat(40);
const SECRET = 'Zq7Lm2Xp9Rk4Vt8Wn3Hd6Bc1';
const task = (id: string, mission: string) => ({ id, split: 'train', missions: [mission], request: 'r', revertPatch: 'p', judgeTests: [], judgeFiles: {}, hiddenTests: [] });

function setup(o: { state?: string; texts?: Record<string, string>; history?: unknown[]; secrets?: string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'f2-build-test-'));
  const tree = join(dir, 'tree'), trial = join(dir, 'trial'), outDir = join(dir, 'steps', '915');
  for (const f of ['evolve/bench/build-tasks.ts', 'evolve/guard/cli.ts']) { mkdirSync(join(tree, f, '..'), { recursive: true }); writeFileSync(join(tree, f), '// fake\n'); }
  mkdirSync(join(trial, 'repo.git'), { recursive: true });
  const events: { fn: string; actor: string; summary: Record<string, unknown>; textMd: string | null }[] = [];
  const requested: string[][] = [];
  const texts = o.texts ?? { 'M-901': 'make the thing faster', 'M-902': 'fix the other thing', 'M-904': 'a revert request' };
  const live: Record<string, string> = { 'M-901': 'c1', 'M-902': 'c2', 'M-904': 'c4' };
  const fx = {
    secrets: async () => o.secrets ?? [SECRET],
    wentLive: async (m: string) => live[m] ?? null,
    readHistory: async () => o.history ?? [{ at: 'x', event: 'claim', mission: 'M-904', origin: 'revert' }],
    missions: {
      stepState: async () => ({ step: { number: 915, state: o.state ?? 'frozen', title: 't', goal: 'g', designMd: null, designState: 'published', golive: null }, rules: null, requests: [] }),
      stepEvent: async (b: { fn: string; actor: string; summary: Record<string, unknown>; textMd: string | null }) => { events.push(b); return { ok: true as const }; },
      stepRequestsText: async (q: { missions: string[] }) => { requested.push(q.missions); return Object.fromEntries(q.missions.filter((m) => m in texts).map((m) => [m, texts[m]])); },
    },
  } as unknown as RunnerEffects;
  const spawned: { cmd: string; args: string[]; env: Record<string, string>; cwd: string; log: string }[] = [];
  const dockerCalls: string[][] = [];
  const spawn: Spawner = async (cmd, args, so) => {
    spawned.push({ cmd, args, ...so });
    writeFileSync(join(outDir, 'tasks.json'), JSON.stringify({ tasks: [task('t911', 'M-901')], skipped: [{ mission: 'M-902', why: 'the revert does not apply to the bench base (alone: x)' }, { mission: 'M-903', why: 'something else' }] }));
    writeFileSync(so.log, '{"out":"x","tasks":1,"hard":2}\n');
    return 0;
  };
  const names = ['axion-t915t-web', 'axion-x', 'axion-t915t-db', 'axion-t91t-z'];
  const docker: Docker = async (args) => {
    dockerCalls.push(args);
    if (args[0] === 'ps') return { code: 0, stdout: `${names.join('\n')}\n` };
    if (args[0] === 'images') return { code: 0, stdout: 'axion-t915t-img:latest\naxion:live\n<none>:<none>\n' };
    return { code: 0, stdout: '' };
  };
  const out: string[] = [], err: string[] = [];
  const deps = (x: F2Deps = {}): F2Deps => ({ uid: () => 0, spawn, docker, trialRoot: trial, outDir, installedRoot: tree, ...x });
  const go = (args: string[], x: F2Deps = {}) => runF2(fx, args, (s) => out.push(s), (s) => err.push(s), deps(x));
  return { dir, outDir, trial, tree, events, requested, spawned, dockerCalls, out, err, go, fx, docker, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const ARGS = ['build', '--base', BASE, '--missions', 'M-901..M-905'];

test('scanTexts counts a token-shaped string, a marker, a secret value and an email, and returns only numbers', () => {
  const r = scanTexts({ a: 'use sk-ant-api03-abcdefghijklmnop here', b: `has ${SECRET} inside`, c: 'mail me: someone@example.org', d: 'plain words', e: 'ghp_abcdefghijklmnopqrstuvwxyz0123' }, [SECRET]);
  assert.deepEqual(r, { secretHits: 3, emailHits: 1 });
  assert.deepEqual(Object.keys(r).sort(), ['emailHits', 'secretHits']);
  assert.deepEqual(scanTexts({ a: 'a sha 0123456789abcdef0123456789abcdef01234567 is fine' }, [SECRET]), { secretHits: 0, emailHits: 0 });
  assert.deepEqual(scanTexts({ a: Buffer.from(SECRET).toString('hex') }, [SECRET]), { secretHits: 1, emailHits: 0 });
});

test('trialPaths(15) names the trial root, the Guard prefix and the step directory', () => {
  assert.deepEqual(trialPaths(15), { root: '/var/lib/axion-trial/15', prefix: 'axion-t15t', out: '/srv/axion-evolve/steps/15' });
});

test('cleanupTrial removes only names that start with the trial prefix, containers first; another prefix throws', async () => {
  const t = setup();
  try {
    const r = await cleanupTrial(t.fx, 'axion-t915t', t.docker);
    assert.deepEqual(r, { images: 1, containers: 2 });
    const rm = t.dockerCalls.filter((c) => c[0] === 'rm' || c[0] === 'rmi').map((c) => c.join(' '));
    assert.deepEqual(rm, ['rm -f axion-t915t-web', 'rm -f axion-t915t-db', 'rmi -f axion-t915t-img:latest']);
    for (const bad of ['axion', 'axion-', 'axion-t', 'axion-t915', 'axion-t915t-x', '', 'axion-t15t;ls']) await assert.rejects(() => cleanupTrial(t.fx, bad, t.docker), bad);
  } finally { t.done(); }
});

test('refuses when not root: exit 1, nothing read, spawned or written', async () => {
  const t = setup();
  try {
    assert.equal(await t.go(ARGS, { uid: () => 1000 }), 1);
    assert.match(t.err.join('\n'), /root only/);
    assert.deepEqual([t.spawned.length, t.requested.length, t.events.length, t.dockerCalls.length], [0, 0, 0, 0]);
    assert.equal(existsSync(t.outDir), false);
  } finally { t.done(); }
});

test('refuses when the step is not frozen, or the trial Guard is missing', async () => {
  for (const state of ['draft', 'closed']) {
    const t = setup({ state });
    try {
      assert.equal(await t.go(ARGS), 1, state);
      assert.match(t.err.join('\n'), /no frozen step/);
      assert.deepEqual([t.spawned.length, t.events.length, existsSync(t.outDir)], [0, 0, false]);
    } finally { t.done(); }
  }
  const t = setup();
  try {
    rmSync(join(t.trial, 'repo.git'), { recursive: true });
    assert.equal(await t.go(ARGS), 1);
    assert.equal(t.spawned.length, 0);
  } finally { t.done(); }
});

test('usage errors exit 2: a bad base, a bad mission, a backward range, an unknown option, --old-sets without --version 3', async () => {
  const t = setup();
  try {
    for (const a of [['build', '--base', 'abc', '--missions', 'M-1'], ['build', '--base', BASE, '--missions', 'M-1;rm'], ['build', '--base', BASE, '--missions', 'M-9..M-2'],
      ['build', '--base', BASE, '--missions', 'M-1234567'], ['build', '--base', BASE], ['build', '--base', BASE, '--missions', 'M-1', '--x', 'y'], ['build', '--base', BASE, '--base', BASE, '--missions', 'M-1'],
      ['build', '--base', BASE, '--missions', 'M-1', '--old-sets', '/a,/b'], ['build', '--base', BASE, '--missions', 'M-1', '--version', '3'], ['build', '--base', BASE, '--missions', 'M-1', '--version', '3', '--old-sets', 'a,b'],
      ['nope'], []]) assert.equal(await t.go(a), 2, a.join(' '));
    assert.deepEqual([t.spawned.length, t.events.length], [0, 0]);
  } finally { t.done(); }
});

test('a scan hit builds nothing: exit 1, one scan event with counts, no requests file, no text anywhere', async () => {
  const t = setup({ texts: { 'M-901': `leak ${SECRET}`, 'M-902': 'write to a@b.example', 'M-904': 'fine' } });
  try {
    assert.equal(await t.go(ARGS), 1);
    assert.equal(t.spawned.length, 0);
    assert.equal(existsSync(join(t.outDir, 'requests.json')), false);
    const scan = t.events.find((e) => e.summary.stage === 'scan')!;
    assert.deepEqual([scan.summary.secretHits, scan.summary.emailHits], [1, 1]);
    const all = JSON.stringify([t.events, t.out, t.err]);
    assert.ok(!all.includes(SECRET) && !all.includes('a@b.example'));
  } finally { t.done(); }
});

test('an empty or unreadable secrets list refuses (nothing could be scanned)', async () => {
  const t = setup({ secrets: [] });
  try {
    assert.equal(await t.go(ARGS), 1);
    assert.equal(t.spawned.length, 0);
  } finally { t.done(); }
});

test('the build: reverts are left out, the child gets the two env values and no shell, files are 0600 in a 0700 directory, events carry counts, cleanup runs', async () => {
  const t = setup();
  try {
    assert.equal(await t.go(ARGS), 0, t.err.join('\n'));
    assert.deepEqual(t.requested, [['M-901', 'M-902']], 'M-904 is a revert (history origin), M-903 and M-905 never went live');
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(t.outDir, 'requests.json'), 'utf8'))), ['M-901', 'M-902']);
    const [c] = t.spawned;
    assert.equal(c.cmd, process.execPath);
    assert.equal(c.env.AXION_GUARD_ROOT, t.trial);
    assert.equal(c.env.AXION_GUARD_PREFIX, 'axion-t915t');
    assert.equal(c.cwd, t.tree);
    assert.ok(c.args.every((a) => typeof a === 'string'));
    const at = (k: string) => c.args[c.args.indexOf(k) + 1];
    assert.equal(at('--base'), BASE);
    assert.equal(at('--missions'), 'M-901,M-902');
    assert.equal(at('--repo'), join(t.trial, 'repo.git'));
    assert.equal(at('--guard-cli'), join(t.tree, 'evolve', 'guard', 'cli.ts'));
    assert.ok(!c.args.includes('--version'));
    assert.equal(statSync(t.outDir).mode & 0o777, 0o700);
    for (const f of ['requests.json', 'build.log']) assert.equal(statSync(join(t.outDir, f)).mode & 0o777, 0o600, f);
    assert.deepEqual(t.events.map((e) => e.summary.stage), ['start', 'build', 'cleanup']);
    assert.ok(t.events.every((e) => e.fn === 'F2' && e.actor === 'controller'));
    const b = t.events[1].summary;
    assert.deepEqual([b.candidates, b.tasks, b.qualified, b.hard, b.skipped, b.skipRevert, b.skipOther], [2, 1, 1, 2, 2, 1, 1]);
    assert.deepEqual([t.events[2].summary.images, t.events[2].summary.containers], [1, 2]);
    assert.ok(!JSON.stringify([t.events, t.out, t.err]).match(/t911|M-90\d/), 'no id in events or output');
  } finally { t.done(); }
});

test('--version 3 hands build-tasks a went-live and a history file of the candidates, the old sets and a qualified file', async () => {
  const t = setup();
  try {
    writeFileSync(join(t.dir, 'o1.json'), '{}');
    assert.equal(await t.go([...ARGS, '--version', '3', '--old-sets', `${join(t.dir, 'o1.json')},${join(t.dir, 'o2.json')}`]), 0, t.err.join('\n'));
    const a = t.spawned[0].args;
    const at = (k: string) => a[a.indexOf(k) + 1];
    assert.ok(!a.includes('--missions'));
    assert.equal(at('--version'), '3');
    assert.equal(at('--from-went-live'), join(t.outDir, 'went-live.jsonl'));
    assert.equal(at('--qualified-out'), join(t.outDir, 'qualified.json'));
    assert.equal(at('--old-sets'), `${join(t.dir, 'o1.json')},${join(t.dir, 'o2.json')}`);
    const wl = readFileSync(join(t.outDir, 'went-live.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).mission);
    assert.deepEqual(wl, ['M-901', 'M-902']);
    assert.equal(statSync(join(t.outDir, 'went-live.jsonl')).mode & 0o777, 0o600);
  } finally { t.done(); }
});

test('a failing child ends in exit 1 with a fixed text, and the cleanup still runs; a secret in the outputs stops with a count', async () => {
  const t = setup();
  try {
    assert.equal(await t.go(ARGS, { spawn: async () => 3 }), 1);
    assert.deepEqual(t.events.map((e) => e.summary.stage), ['start', 'build', 'cleanup']);
    assert.equal(t.events[1].summary.exitCode, 3);
    assert.ok(t.dockerCalls.some((c) => c[0] === 'rm'));
  } finally { t.done(); }
  const u = setup();
  try {
    const leaky: Spawner = async (_c, _a, so) => { writeFileSync(join(u.outDir, 'tasks.json'), `{"tasks":[],"x":"${SECRET}"}`); writeFileSync(so.log, ''); return 0; };
    assert.equal(await u.go(ARGS, { spawn: leaky }), 1);
    assert.equal(u.events[1].summary.outputSecretHits, 1);
    assert.ok(!JSON.stringify([u.events, u.out, u.err]).includes(SECRET));
    assert.ok(u.dockerCalls.some((c) => c[0] === 'rmi'));
  } finally { u.done(); }
});

test('the real run() refuses before touching anything when not root', async (t) => {
  if (process.getuid?.() === 0) return t.skip('running as root: the real defaults would be reached');
  const err: string[] = [];
  const fx = { missions: { stepState: async () => { throw new Error('must not be called'); } } } as unknown as RunnerEffects;
  assert.equal(await run(fx, ARGS, () => {}, (s) => err.push(s)), 1);
  assert.match(err.join('\n'), /root only/);
});
