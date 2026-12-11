// Evolution step 15, F2 (S15-R4): the build against a fake mission CLI, a fake child and a fake docker. Fixtures are synthetic (9xx ids);
// no test reaches /srv/axion-evolve, /var/lib/axion-trial or a real docker (every directory is a temp one, every effect injected).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupTrial, groupSpawner, runF2, run, scanTexts, trialPaths } from './f2-build.ts';
import { EventEmitter } from 'node:events';
import { VERSION_FLOOR } from '../../bench/build-tasks.ts';
import type { Docker, F2Deps, Spawner } from './f2-build.ts';
import type { RunnerEffects } from '../loop.ts';
import type { Proc } from '../effects.ts';

const BASE = 'b'.repeat(40);
const SECRET = 'Zq7Lm2Xp9Rk4Vt8Wn3Hd6Bc1';
const task = (id: string, mission: string) => ({ id, split: 'train', missions: [mission], request: 'r', revertPatch: 'p', judgeTests: [], judgeFiles: {}, hiddenTests: [] });

function setup(o: { state?: string; texts?: Record<string, string>; history?: unknown[]; secrets?: string[]; tasksJson?: unknown } = {}) {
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
  const state = { containers: new Set(['axion-t915t-web', 'axion-x', 'axion-t915t-db', 'axion-t91t-z']), images: new Map([['axion-t915t-img:latest', 'id1'], ['axion:live', 'id2'], ['axion-t915t-old:<none>', 'id3']]), failAll: false, keepContainers: false };
  const spawn: Spawner = async (cmd, args, so) => {
    spawned.push({ cmd, args, ...so });
    state.containers.add('axion-t915t-built');
    state.images.set('axion-t915t-built:latest', 'id4');
    const set = o.tasksJson ?? { tasks: [task('t911', 'M-901')], skipped: [{ mission: 'M-902', why: 'the revert does not apply to the bench base (alone: x)' }, { mission: 'M-903', why: 'something else' }, { mission: 'M-950', why: 'no request text in --requests' }] };
    writeFileSync(join(outDir, 'tasks.json'), JSON.stringify(set));
    writeFileSync(so.log, '{"out":"x","tasks":1,"hard":2}\n');
    return 0;
  };
  const docker: Docker = async (args) => {
    dockerCalls.push(args);
    if (state.failAll) return { code: 1, stdout: '' };
    if (args[0] === 'ps') return { code: 0, stdout: `${[...state.containers].join('\n')}\n` };
    if (args[0] === 'images') return { code: 0, stdout: `${[...state.images].map(([n, id]) => `${n} ${id}`).join('\n')}\n` };
    if (args[0] === 'rm') { if (!state.keepContainers) state.containers.delete(args.at(-1)!); return { code: state.keepContainers ? 1 : 0, stdout: '' }; }
    if (args[0] === 'rmi') {
      const ref = args.at(-1)!, force = args.includes('-f');
      // by id: docker refuses without -f when another tag shares the id; with -f it untags them all
      const hit = [...state.images].filter(([n, id]) => n === ref || id === ref);
      if (!force && hit.length > 0 && !state.images.has(ref) && [...state.images].filter(([, id]) => id === ref).length > 1) return { code: 1, stdout: '' };
      for (const [n] of hit) state.images.delete(n);
      return { code: 0, stdout: '' };
    }
    return { code: 0, stdout: '' };
  };
  const out: string[] = [], err: string[] = [];
  const deps = (x: F2Deps = {}): F2Deps => ({ uid: () => 0, spawn, docker, trialRoot: trial, outDir, installedRoot: tree, ...x });
  const go = (args: string[], x: F2Deps = {}) => runF2(fx, args, (s) => out.push(s), (s) => err.push(s), deps(x));
  return { dir, outDir, trial, tree, events, requested, spawned, dockerCalls, state, out, err, go, fx, docker, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const ARGS = ['build', '--base', BASE, '--missions', 'M-901..M-905'];

test('scanTexts counts a token-shaped string, a marker, a secret value and an email, and returns only numbers', () => {
  const r = scanTexts({ a: 'use sk-ant-api03-abcdefghijklmnop here', b: `has ${SECRET} inside`, c: 'mail me: someone@example.org', d: 'plain words', e: 'ghp_abcdefghijklmnopqrstuvwxyz0123' }, [SECRET]);
  assert.deepEqual(r, { secretHits: 3, emailHits: 1 });
  assert.deepEqual(Object.keys(r).sort(), ['emailHits', 'secretHits']);
  assert.deepEqual(scanTexts({ a: 'pin react@18.2.0 and vite@5.1 and node@20', b: 'a@b.example' }, [SECRET]), { secretHits: 0, emailHits: 1 });
  assert.deepEqual(scanTexts({ a: 'a sha 0123456789abcdef0123456789abcdef01234567 is fine' }, [SECRET]), { secretHits: 0, emailHits: 0 });
  assert.deepEqual(scanTexts({ a: Buffer.from(SECRET).toString('hex') }, [SECRET]), { secretHits: 1, emailHits: 0 });
});

test('trialPaths(15) names the trial root, the Guard prefix and the step directory', () => {
  assert.deepEqual(trialPaths(15), { root: '/var/lib/axion-trial/15', prefix: 'axion-t15t', out: '/srv/axion-evolve/steps/15' });
});

test('cleanupTrial removes only names that start with the trial prefix (containers with -v, an untagged image by id), lists again and reports what is left', async () => {
  const t = setup();
  try {
    const r = await cleanupTrial(t.fx, 'axion-t915t', t.docker);
    assert.deepEqual(r, { images: 2, containers: 2, imagesLeft: 0, containersLeft: 0, ok: true });
    const rm = t.dockerCalls.filter((c) => c[0] === 'rm' || c[0] === 'rmi').map((c) => c.join(' '));
    assert.deepEqual(rm, ['rm -f -v axion-t915t-web', 'rm -f -v axion-t915t-db', 'rmi -f axion-t915t-img:latest', 'rmi id3']);
    assert.deepEqual([...t.state.containers].sort(), ['axion-t91t-z', 'axion-x']);
    assert.deepEqual([...t.state.images.keys()], ['axion:live']);
    for (const bad of ['axion', 'axion-', 'axion-t', 'axion-t915', 'axion-t915t-x', '', 'axion-t15t;ls']) await assert.rejects(() => cleanupTrial(t.fx, bad, t.docker), bad);
  } finally { t.done(); }
});

test('cleanupTrial: a failed list or a container that stays is not ok, with the leftover counted', async () => {
  const t = setup();
  try {
    t.state.keepContainers = true;
    assert.deepEqual(await cleanupTrial(t.fx, 'axion-t915t', t.docker), { images: 2, containers: 0, imagesLeft: 0, containersLeft: 2, ok: false });
    t.state.failAll = true;
    const r = await cleanupTrial(t.fx, 'axion-t915t', t.docker);
    assert.equal(r.ok, false);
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
      ['build', '--base', BASE, '--missions', `M-${VERSION_FLOOR - 1}..M-905`, '--version', '2'], ['build', '--base', BASE, '--missions', 'M-1', '--version', '2', '--old-sets', '/a,/b'],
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
    process.env.AXION_GUARD_LIVE_ENV = '/live/env';
    try { assert.equal(await t.go(ARGS), 0, t.err.join('\n')); } finally { delete process.env.AXION_GUARD_LIVE_ENV; }
    assert.deepEqual(t.requested, [['M-901', 'M-902']], 'M-904 is a revert (history origin), M-903 and M-905 never went live');
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(t.outDir, 'requests.json'), 'utf8'))), ['M-901', 'M-902']);
    const [c] = t.spawned;
    assert.equal(c.cmd, process.execPath);
    assert.equal(c.env.AXION_GUARD_ROOT, t.trial);
    assert.equal(c.env.AXION_GUARD_PREFIX, 'axion-t915t');
    assert.equal(c.cwd, t.tree);
    assert.ok(c.args.every((a) => typeof a === 'string'));
    assert.ok(!('AXION_GUARD_LIVE_ENV' in c.env) && !('AXION_GUARD_ROOT_X' in c.env), 'no inherited AXION_GUARD_* variable');
    assert.deepEqual(Object.keys(c.env).filter((k) => k.startsWith('AXION_GUARD_')).sort(), ['AXION_GUARD_PREFIX', 'AXION_GUARD_ROOT']);
    assert.deepEqual(JSON.parse(readFileSync(join(t.outDir, 'candidates.json'), 'utf8')), { tasks: [], skipped: [{ mission: 'M-901' }, { mission: 'M-902' }] });
    assert.ok(t.dockerCalls.findIndex((x) => x[0] === 'rm') >= 0, 'a pre-clean ran');
    assert.ok(!existsSync(join(t.outDir, 'f2.lock')), 'the lock is released');
    const at = (k: string) => c.args[c.args.indexOf(k) + 1];
    assert.equal(at('--base'), BASE);
    assert.equal(at('--missions'), 'M-901,M-902');
    assert.equal(at('--repo'), join(t.trial, 'repo.git'));
    assert.equal(at('--guard-cli'), join(t.tree, 'evolve', 'guard', 'cli.ts'));
    assert.ok(!c.args.includes('--version'));
    assert.equal(statSync(t.outDir).mode & 0o777, 0o700);
    for (const f of ['requests.json', 'build.log', 'tasks.json', 'candidates.json']) assert.equal(statSync(join(t.outDir, f)).mode & 0o777, 0o600, f);
    assert.deepEqual(t.events.map((e) => e.summary.stage), ['start', 'build', 'cleanup']);
    assert.ok(t.events.every((e) => e.fn === 'F2' && e.actor === 'controller'));
    const b = t.events[1].summary;
    assert.deepEqual([b.candidates, b.tasks, b.qualified, b.hard, b.skipped, b.skipRevert, b.skipOther, b.skipNoRequest], [2, 1, 1, 2, 1, 1, 0, 0], 'a skip of a mission that is not a candidate is not counted');
    const cl = t.events[2].summary;
    assert.deepEqual([cl.images, cl.containers, cl.imagesLeft, cl.containersLeft, cl.cleanupOk], [1, 1, 0, 0, true]);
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
    const b = t.events.find((e) => e.summary.stage === 'build')!.summary;
    assert.deepEqual([b.skipped, b.skipNoRequest], [1, 0], 'the fixed candidates build-tasks adds do not inflate the skip counts');
    assert.equal(await t.go(['build', '--base', BASE, '--missions', `M-${VERSION_FLOOR - 1}..M-905`, '--version', '3', '--old-sets', '/a,/b']), 2);
    assert.equal(await t.go(['build', '--base', BASE, '--missions', `M-${VERSION_FLOOR - 1},M-901`, '--version', '2']), 2);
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

test('an email in the outputs stops the build with a count; a version pin does not', async () => {
  const t = setup({ tasksJson: { tasks: [{ id: 't911', missions: ['M-901'], revertPatch: '+ "react@18.2.0"' }], skipped: [] } });
  try {
    assert.equal(await t.go(ARGS), 0, t.err.join('\n'));
  } finally { t.done(); }
  const u = setup({ tasksJson: { tasks: [{ id: 't911', missions: ['M-901'], revertPatch: '+ mail("x@y.example")' }], skipped: [] } });
  try {
    assert.equal(await u.go(ARGS), 1);
    const e = u.events.find((x) => x.summary.stage === 'build')!;
    assert.deepEqual([e.summary.outputEmailHits, e.summary.outputSecretHits], [1, 0]);
    assert.ok(!JSON.stringify([u.events, u.out, u.err]).includes('y.example'));
    assert.deepEqual(u.events.at(-1)!.summary.stage, 'cleanup');
  } finally { u.done(); }
});

test('cleanup trouble: a container that stays gives exit 1 with the leftover in the event; a failed pre-clean refuses before the build', async () => {
  const t = setup();
  try {
    const keep: Spawner = async (_c, _a, so) => { t.state.keepContainers = true; t.state.containers.add('axion-t915t-stuck'); writeFileSync(join(t.outDir, 'tasks.json'), '{"tasks":[],"skipped":[]}'); writeFileSync(so.log, ''); return 0; };
    assert.equal(await t.go(ARGS, { spawn: keep }), 1);
    const cl = t.events.at(-1)!.summary;
    assert.deepEqual([cl.cleanupOk, cl.containersLeft], [false, 1]);
  } finally { t.done(); }
  const u = setup();
  try {
    u.state.failAll = true;
    assert.equal(await u.go(ARGS), 1);
    assert.equal(u.spawned.length, 0);
    assert.equal(u.events.at(-1)!.summary.cleanupOk, false);
  } finally { u.done(); }
});

test('a string-valued injected marker in the history excludes the mission', async () => {
  const t = setup({ history: [{ at: 'x', event: 'claim', mission: 'M-902', injected: 'true' }] });
  try {
    assert.equal(await t.go(ARGS), 0, t.err.join('\n'));
    assert.deepEqual(t.requested, [['M-901', 'M-904']]);
  } finally { t.done(); }
});

test('a second F2 on the same step is refused while the lock is held; a lock of a dead pid is taken over; the lock goes at the end', async () => {
  const t = setup();
  try {
    mkdirSync(t.outDir, { recursive: true });
    writeFileSync(join(t.outDir, 'f2.lock'), `${process.pid}\n`);
    assert.equal(await t.go(ARGS), 1);
    assert.match(t.err.join('\n'), /another F2 run/);
    assert.equal(t.spawned.length, 0);
    assert.ok(existsSync(join(t.outDir, 'f2.lock')), 'the other run keeps its lock');
    writeFileSync(join(t.outDir, 'f2.lock'), '999999999\n');
    assert.equal(await t.go(ARGS), 0, t.err.join('\n'));
    assert.ok(!existsSync(join(t.outDir, 'f2.lock')));
  } finally { t.done(); }
});

test('an untagged trial image that shares its id with a live tag is removed without -f, so it stays and is reported', async () => {
  const t = setup();
  try {
    t.state.images.set('axion:live2', 'id3');
    const r = await cleanupTrial(t.fx, 'axion-t915t', t.docker);
    assert.equal(r.ok, false);
    assert.equal(r.imagesLeft, 1);
    assert.ok(t.dockerCalls.filter((c) => c[0] === 'rmi').every((c) => c.includes('-f') === (c.at(-1) === 'axion-t915t-img:latest')), 'only the tagged name is forced');
    assert.ok(t.state.images.has('axion:live2'), 'the live tag is untouched');
  } finally { t.done(); }
});

function fakeSignals() {
  const fns = new Map<string, Set<() => void>>();
  return {
    on: (sig: string, fn: () => void) => { (fns.get(sig) ?? fns.set(sig, new Set()).get(sig)!).add(fn); },
    off: (sig: string, fn: () => void) => { fns.get(sig)?.delete(fn); },
    fire: (sig: string) => { for (const f of [...(fns.get(sig) ?? [])]) f(); },
    count: () => [...fns.values()].reduce((a, b) => a + b.size, 0),
  };
}

test('a signal stops the child, the one cleanup runs, the lock goes and the run returns 143; a second signal does nothing', async () => {
  for (const second of [false, true]) {
    const t = setup();
    try {
      const sig = fakeSignals();
      let killed = 0;
      const spawn: Spawner = (_c, _a, so) => new Promise((done) => {
        so.onKill(() => { killed++; done(143); });
        setImmediate(() => { sig.fire('SIGTERM'); if (second) { sig.fire('SIGINT'); sig.fire('SIGTERM'); } });
      });
      assert.equal(await t.go(ARGS, { spawn, signals: sig }), 143);
      assert.equal(killed, 1);
      assert.equal(t.events.filter((e) => e.summary.stage === 'cleanup' && e.summary.phase === 'after').length, 1, 'one cleanup');
      assert.equal(t.dockerCalls.filter((c) => c[0] === 'ps').length, 6, 'the pre-clean and one cleanup, three listings each');
      assert.ok(!existsSync(join(t.outDir, 'f2.lock')));
      assert.equal(sig.count(), 0, 'the handlers are removed');
    } finally { t.done(); }
  }
  const t = setup();
  try {
    const sig = fakeSignals();
    const spawn: Spawner = (_c, _a, so) => new Promise((done) => { so.onKill(() => done(130)); setImmediate(() => sig.fire('SIGINT')); });
    assert.equal(await t.go(ARGS, { spawn, signals: sig }), 130);
  } finally { t.done(); }
});

test('two runs reclaiming one stale lock: the one that loses the create refuses and the winner keeps its lock', async () => {
  const t = setup();
  try {
    mkdirSync(t.outDir, { recursive: true });
    writeFileSync(join(t.outDir, 'f2.lock'), '999999999\n');
    const winner = () => writeFileSync(join(t.outDir, 'f2.lock'), `${process.pid}\n`, { flag: 'wx' });
    assert.equal(await t.go(ARGS, { afterStaleLock: winner }), 1);
    assert.match(t.err.join('\n'), /another F2 run/);
    assert.equal(t.spawned.length, 0);
    assert.equal(readFileSync(join(t.outDir, 'f2.lock'), 'utf8').trim(), String(process.pid), 'the winner\'s lock is not removed');
  } finally { t.done(); }
});

// ---- step 16 (S16-R3, R4): `build --step <n> --attempt <k>`, every value from the step's frozen rules; run as its own unit ----

const LIVE_BASE = 'e'.repeat(40);
const sha = (c: string) => c.repeat(40);
const RULES2 = (o: { build?: Record<string, unknown>; pool?: Record<string, unknown> } = {}) => ({
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'select'] },
  pool: { source: 'build', build: { base: LIVE_BASE, missionFrom: VERSION_FLOOR - 1, missionTo: 960, excludeCommitted: true, maxCandidates: 2, ...o.build }, ...o.pool },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 3, base: LIVE_BASE } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 3 },
});
const qtask = (id: string, mission: string) => ({ id, missions: [mission], request: 'r', revertPatch: 'p', judgeTests: [], judgeFiles: {}, hiddenTests: [], checkNames: [] });

/**
 * A step-16 world: step 916 frozen with a build pool; a went-live file; a fake git over the live repo (ancestry, the base's committed sets); a fake
 * child (build-tasks writes qualified.json, reserve.ts writes pool.json); a fake docker. Went-live (all M-9xx but the one below the floor):
 *   M-901 kept · M-902 in tasks-v2.json · M-903 not an ancestor · M-904 a revert · M-905 kept · M-906 cut by maxCandidates 2 · M-907 in reserve-v1.json
 *   · M-970 out of range · M-<floor-1> below the floor
 */
function setup16(o: { rules?: unknown; state?: string; number?: number; qualifying?: unknown[]; gitFail?: string; spawn?: Spawner; hang?: 'git'; noAttributes?: boolean } = {}) {
  const t = setup({ texts: { 'M-901': 'make the thing faster', 'M-905': 'fix the other thing' } });
  const live = join(t.dir, 'live', 'repo.git');
  const wentLive = join(t.dir, 'live', 'went-live.jsonl');
  mkdirSync(live, { recursive: true });
  mkdirSync(join(t.trial, 'repo.git', 'info'), { recursive: true });
  if (!o.noAttributes) writeFileSync(join(t.trial, 'repo.git', 'info', 'attributes'), '* -export-ignore -export-subst\n');
  mkdirSync(join(t.tree, 'evolve', 'bench'), { recursive: true });
  writeFileSync(join(t.tree, 'evolve', 'bench', 'reserve.ts'), '// fake\n');
  const wl: [string, string][] = [['M-901', sha('1')], ['M-902', sha('2')], ['M-903', sha('3')], ['M-904', sha('4')], ['M-905', sha('5')], ['M-906', sha('6')], ['M-907', sha('7')], ['M-970', sha('8')], [`M-${VERSION_FLOOR - 1}`, sha('9')]];
  writeFileSync(wentLive, `${wl.map(([m, c]) => JSON.stringify({ at: 'x', mission: m, commit: c })).join('\n')}\n{torn\n`);
  const committed: Record<string, unknown> = {
    'evolve/bench/tasks.json': { version: 4, tasks: [task('t990', 'M-990')] },
    'evolve/bench/tasks-v1.json': { tasks: [task('t991', 'M-991')] },
    'evolve/bench/tasks-v2.json': { version: 2, tasks: [{ ...task('t992', 'M-902'), missions: ['M-902', 'M-992'] }] },
    'evolve/bench/reserve-v1.json': { version: 1, tasks: [task('t997', 'M-907')] },
    'evolve/bench/calibration.json': { tasks: [task('t995', 'M-905')] },
  };
  const gitCalls: string[][] = [];
  let release: (() => void) | null = null;
  const proc: Proc = async (cmd, args) => {
    gitCalls.push([cmd, ...args]);
    assert.equal(cmd, 'git');
    assert.deepEqual(args.slice(0, 2), ['--git-dir', live], 'git runs only against the live repo given');
    const a = args.slice(2);
    if (o.hang === 'git') await new Promise<void>((r) => { release = r; });
    if (o.gitFail && a[0] === o.gitFail) return { code: 128, stdout: '', stderr: 'fatal: synthetic', truncated: false };
    if (a[0] === 'merge-base') return { code: [sha('3'), sha('8')].includes(a[2]) ? 1 : 0, stdout: '', stderr: '', truncated: false };
    if (a[0] === 'ls-tree') return { code: 0, stdout: `${[...Object.keys(committed), 'evolve/bench/build-tasks.ts'].join('\n')}\n`, stderr: '', truncated: false };
    if (a[0] === 'show') { const f = a[1].slice(LIVE_BASE.length + 1); return f in committed ? { code: 0, stdout: JSON.stringify(committed[f]), stderr: '', truncated: false } : { code: 128, stdout: '', stderr: '', truncated: false }; }
    return { code: 1, stdout: '', stderr: '', truncated: false };
  };
  const qualifying = o.qualifying ?? [qtask('t911', 'M-901'), qtask('t915', 'M-905'), qtask('t912', 'M-902')];
  const spawn16: Spawner = async (cmd, args, so) => {
    t.spawned.push({ cmd, args, ...so });
    if (args[0].endsWith('build-tasks.ts')) {
      t.state.containers.add('axion-t916t-built');
      writeFileSync(args[args.indexOf('--qualified-out') + 1], JSON.stringify({ version: 3, benchBase: LIVE_BASE, dropTests: [], qualifying }));
      writeFileSync(so.log, '{"out":"x","version":3,"hard":0}\n');
      return 0;
    }
    const q = JSON.parse(readFileSync(args[args.indexOf('--qualified') + 1], 'utf8')) as { qualifying: { id: string }[] };
    writeFileSync(args[args.indexOf('--out') + 1], JSON.stringify({ version: 3, benchBase: LIVE_BASE, built: 'x', dropTests: [], tasks: q.qualifying.map((x) => ({ ...x, split: 'train' })) }));
    return 0;
  };
  const outDir = join(t.dir, 'steps', '916');
  const fx = t.fx as unknown as { missions: Record<string, unknown> };
  fx.missions.stepState = async () => ({
    step: { number: o.number ?? 916, state: o.state ?? 'frozen', title: 't', goal: 'g', designMd: null, designState: 'published', golive: null },
    rules: { version: 1, rules: o.rules ?? RULES2(), sha256: 'f'.repeat(64), codePins: {}, frozenAt: '2026-12-11T00:00:00.000Z' }, requests: [], claimed: [], ended: [], planRequests: [],
  });
  (t.fx as unknown as { readHistory: () => Promise<unknown[]> }).readHistory = async () => [{ at: 'x', event: 'claim', mission: 'M-904', origin: 'revert' }];
  for (const name of ['axion-t915t-web', 'axion-t915t-db']) t.state.containers.delete(name);
  t.state.containers.add('axion-t916t-left');
  const go16 = (args: string[], x: F2Deps = {}) => t.go(args, { proc, liveRepo: live, wentLiveFile: wentLive, outDir, spawn: o.spawn ?? spawn16, heartbeatMs: 60_000, ...x });
  return { ...t, live, outDir16: outDir, gitCalls, go16, spawn16, release: () => release?.() };
}
const STEP = ['build', '--step', '916', '--attempt', '2'];

test('--step: the candidates come from the went-live file and git: in range, ancestors of base, no revert, no committed mission, the lowest maxCandidates', async () => {
  const t = setup16();
  try {
    assert.equal(await t.go16(STEP), 0, t.err.join('\n'));
    assert.deepEqual(t.requested, [['M-901', 'M-905']], 'M-906 is cut by maxCandidates; M-902, M-907 are committed; M-903 is no ancestor; M-904 a revert');
    const anc = t.gitCalls.filter((c) => c[3] === 'merge-base');
    assert.ok(anc.every((c) => c.slice(3, 5).join(' ') === 'merge-base --is-ancestor' && c[6] === LIVE_BASE));
    assert.ok(!anc.some((c) => c[5] === sha('8') || c[5] === sha('9')), 'out of range and below the floor are never asked');
    assert.deepEqual(t.gitCalls.find((c) => c[3] === 'ls-tree'), ['git', '--git-dir', t.live, 'ls-tree', '--name-only', LIVE_BASE, 'evolve/bench/']);
    const shown = t.gitCalls.filter((c) => c[3] === 'show').map((c) => c[4]);
    for (const f of ['tasks.json', 'tasks-v1.json', 'tasks-v2.json', 'reserve-v1.json']) assert.ok(shown.includes(`${LIVE_BASE}:evolve/bench/${f}`), f);
    assert.ok(!shown.includes(`${LIVE_BASE}:evolve/bench/calibration.json`), 'only tasks*.json and reserve*.json');
    const start = t.events.find((e) => e.summary.stage === 'start')!.summary;
    assert.deepEqual([start.attempt, start.wentLive, start.belowFloor, start.notAncestor, start.excluded, start.committed, start.leftOut, start.candidates], [2, 8, 1, 1, 1, 2, 1, 2]);
  } finally { t.done(); }
});

test('--step: build-tasks runs in version 3 --qualified-only mode with the base\'s old sets; then reserve.ts --pool writes pool.json; the files are 0600', async () => {
  const t = setup16();
  try {
    assert.equal(await t.go16(STEP), 0, t.err.join('\n'));
    assert.equal(t.spawned.length, 2);
    const [b, r] = t.spawned;
    const v1 = join(t.outDir16, 'old-tasks-v1.json'), v2 = join(t.outDir16, 'old-tasks-v2.json');
    assert.deepEqual(b.args, [join(t.tree, 'evolve', 'bench', 'build-tasks.ts'), '--repo', join(t.trial, 'repo.git'), '--base', LIVE_BASE, '--requests', join(t.outDir16, 'requests.json'),
      '--out', join(t.outDir16, 'tasks.json'), '--guard-cli', join(t.tree, 'evolve', 'guard', 'cli.ts'), '--from-went-live', join(t.outDir16, 'went-live.jsonl'), '--history', join(t.outDir16, 'history.jsonl'),
      '--version', '3', '--old-sets', `${v1},${v2}`, '--qualified-out', join(t.outDir16, 'qualified.json'), '--qualified-only']);
    assert.equal(b.env.AXION_GUARD_ROOT, t.trial);
    assert.equal(b.env.AXION_GUARD_PREFIX, 'axion-t916t');
    assert.deepEqual(JSON.parse(readFileSync(v2, 'utf8')).version, 2, 'the old sets are the base\'s committed files');
    assert.deepEqual(r.args, [join(t.tree, 'evolve', 'bench', 'reserve.ts'), '--pool', '--qualified', join(t.outDir16, 'qualified.json'), '--base', LIVE_BASE, '--out', join(t.outDir16, 'pool.json')]);
    for (const f of ['pool.json', 'qualified.json', 'requests.json', 'went-live.jsonl', 'history.jsonl', 'old-tasks-v1.json', 'old-tasks-v2.json', 'f2.heartbeat']) assert.equal(statSync(join(t.outDir16, f)).mode & 0o777, 0o600, f);
    assert.equal(statSync(t.outDir16).mode & 0o777, 0o700);
    const q = JSON.parse(readFileSync(join(t.outDir16, 'qualified.json'), 'utf8')) as { qualifying: { missions: string[] }[] };
    assert.deepEqual(q.qualifying.map((x) => x.missions[0]), ['M-901', 'M-905'], 'an entry of a mission that is not a candidate (build-tasks\' own additions) is dropped');
    assert.equal(JSON.parse(readFileSync(join(t.outDir16, 'pool.json'), 'utf8')).tasks.length, 2);
  } finally { t.done(); }
});

test('--step: every event is the runner\'s, counts only, and the last is end {ok, qualified, left}', async () => {
  const t = setup16();
  try {
    assert.equal(await t.go16(STEP), 0, t.err.join('\n'));
    assert.ok(t.events.length >= 3);
    assert.ok(t.events.every((e) => e.fn === 'F2' && e.actor === 'runner'));
    assert.ok(t.events.every((e) => e.summary.attempt === 2));
    assert.deepEqual(t.events.map((e) => e.summary.stage), ['start', 'build', 'cleanup', 'end']);
    const b = t.events[1].summary;
    assert.deepEqual([b.qualified, b.notCandidate], [2, 1]);
    const end = t.events.at(-1)!.summary;
    assert.deepEqual([end.ok, end.qualified, end.left], [true, 2, 0]);
    assert.ok(!t.state.containers.has('axion-t916t-left'), 'the leftover of an earlier run is removed by the pre-clean');
    assert.ok(!JSON.stringify([t.events, t.out, t.err]).match(/t9\d\d|M-9\d\d/), 'no id in events or output');
    assert.ok(!JSON.stringify([t.events, t.out, t.err]).includes(`M-${VERSION_FLOOR - 1}`), 'the below-floor fixture id is in no event and no output');
    assert.ok(!existsSync(join(t.outDir16, 'f2.lock')));
  } finally { t.done(); }
});

test('--step: 0 qualified is ok:false, reserve.ts is not run, an older pool.json is removed first', async () => {
  const t = setup16({ qualifying: [qtask('t912', 'M-902')] });
  try {
    mkdirSync(t.outDir16, { recursive: true });
    writeFileSync(join(t.outDir16, 'pool.json'), '{"version":3,"tasks":[{"id":"t999"}]}');
    assert.equal(await t.go16(STEP), 1);
    assert.equal(t.spawned.length, 1, 'only build-tasks');
    assert.ok(!existsSync(join(t.outDir16, 'pool.json')));
    const end = t.events.at(-1)!.summary;
    assert.deepEqual([end.stage, end.ok, end.qualified, end.left], ['end', false, 0, 0]);
  } finally { t.done(); }
});

test('--step: a failing child, a git failure, no candidate or a missing trial attributes file still ends with the end event (ok:false)', async () => {
  for (const [what, o, x] of [
    ['child exit 3', {}, { spawn: (async () => 3) as Spawner }],
    ['ls-tree fails', { gitFail: 'ls-tree' }, {}],
    ['merge-base fails', { gitFail: 'merge-base' }, {}],
    ['no candidate', { rules: RULES2({ build: { missionFrom: 980, missionTo: 990 } }) }, {}],
    ['no info/attributes', { noAttributes: true }, {}],
  ] as const) {
    const t = setup16(o);
    try {
      assert.equal(await t.go16(STEP, x), 1, what);
      const end = t.events.at(-1)!.summary;
      assert.deepEqual([end.stage, end.ok], ['end', false], what);
      assert.ok(t.events.every((e) => e.actor === 'runner'), what);
      assert.ok(!JSON.stringify([t.events, t.out, t.err]).match(/t9\d\d|M-9\d\d|synthetic/), `${what}: no id or git text`);
    } finally { t.done(); }
  }
});

test('--step: SIGTERM during the build stops the child, the cleanup runs, then the end event, and the run returns 143', async () => {
  const t = setup16();
  try {
    const sig = fakeSignals();
    let killed = 0;
    const spawn: Spawner = (_c, args, so) => new Promise((done) => {
      t.spawned.push({ cmd: _c, args, ...so });
      t.state.containers.add('axion-t916t-mid');
      so.onKill(() => { killed++; done(143); });
      setImmediate(() => sig.fire('SIGTERM'));
    });
    assert.equal(await t.go16(STEP, { spawn, signals: sig }), 143);
    assert.equal(killed, 1);
    assert.deepEqual(t.events.slice(-2).map((e) => e.summary.stage), ['cleanup', 'end']);
    assert.equal(t.events.at(-2)!.summary.phase, 'after');
    const end = t.events.at(-1)!.summary;
    assert.deepEqual([end.ok, end.left], [false, 0]);
    assert.ok(!t.state.containers.has('axion-t916t-mid'));
    assert.equal(sig.count(), 0, 'the handlers are removed');
    assert.ok(!existsSync(join(t.outDir16, 'f2.lock')));
  } finally { t.done(); }
});

test('--step: SIGTERM while the child writes the qualified file (torn JSON) still ends with the end event; an earlier torn file does not swallow it either', async () => {
  const t = setup16();
  try {
    const sig = fakeSignals();
    const spawn: Spawner = (_c, args, so) => new Promise((done) => {
      writeFileSync(args[args.indexOf('--qualified-out') + 1], '{"version":3,"qualifying":[');
      so.onKill(() => done(143));
      setImmediate(() => sig.fire('SIGTERM'));
    });
    assert.equal(await t.go16(STEP, { spawn, signals: sig }), 143);
    assert.deepEqual(t.events.slice(-2).map((e) => e.summary.stage), ['cleanup', 'end']);
    assert.ok(!existsSync(join(t.outDir16, 'qualified.json')), 'the torn file is removed');
  } finally { t.done(); }
  const u = setup16({ noAttributes: true });
  try {
    mkdirSync(u.outDir16, { recursive: true });
    writeFileSync(join(u.outDir16, 'tasks.json'), '{"tasks":[');
    assert.equal(await u.go16(STEP), 1);
    assert.deepEqual(u.events.at(-1)!.summary.stage, 'end');
  } finally { u.done(); }
});

test('--step: SIGTERM before the build (while git is read) builds nothing and still ends with the end event', async () => {
  const t = setup16({ hang: 'git' });
  try {
    const sig = fakeSignals();
    const run = t.go16(STEP, { signals: sig });
    await new Promise((r) => setTimeout(r, 20));
    sig.fire('SIGTERM');
    t.release();
    assert.equal(await run, 143);
    assert.equal(t.spawned.length, 0);
    assert.deepEqual(t.events.at(-1)!.summary.stage, 'end');
    assert.equal(t.events.at(-1)!.summary.ok, false);
  } finally { t.done(); }
});

test('--step: the heartbeat file is written at the start and again while the build runs', async () => {
  const t = setup16();
  try {
    const seen: string[] = [];
    const hb = join(t.outDir16, 'f2.heartbeat');
    const spawn: Spawner = async (c, a, so) => {
      seen.push(readFileSync(hb, 'utf8'));
      await new Promise((r) => setTimeout(r, 60));
      seen.push(readFileSync(hb, 'utf8'));
      return t.spawn16(c, a, so);
    };
    assert.equal(await t.go16(STEP, { spawn, heartbeatMs: 10 }), 0, t.err.join('\n'));
    assert.match(seen[0], /^\d{4}-\d\d-\d\dT/);
    assert.notEqual(seen[0], seen[1], 'rewritten while running');
  } finally { t.done(); }
});

test('--step usage (exit 2, nothing written): not frozen, another step, schema 1, a reserve pool, already pinned, bad flags', async () => {
  const pinned = RULES2({ pool: { poolSha256: 'a'.repeat(64), poolCount: 3, poolFileSha256: 'b'.repeat(64) } });
  const reserve = { ...RULES2(), plan: { kind: 'measure', phases: ['batchA'] }, pool: { source: 'reserve', reserveFile: 'reserve.json', reserveVersion: 1, benchBase: LIVE_BASE, excludeSet: { file: 'tasks.json', version: 3, splits: ['train'] }, poolSha256: 'a'.repeat(64), poolCount: 3 } };
  const schema1 = { schema: 1, pool: { reserveFile: 'reserve.json', reserveVersion: 1, benchBase: LIVE_BASE, excludeSet: { file: 'tasks.json', version: 3, splits: ['train'] }, poolSha256: 'a'.repeat(64), poolCount: 3 },
    screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 }, select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 }, calibration: { trainRuns: 16 }, reviews: { perDay: 3 } };
  for (const [what, o] of [['draft', { state: 'draft' }], ['other step', { number: 915 }], ['schema 1', { rules: schema1 }], ['reserve', { rules: reserve }], ['pinned', { rules: pinned }]] as const) {
    const t = setup16(o);
    try {
      assert.equal(await t.go16(STEP), 2, what);
      assert.deepEqual([t.events.length, t.spawned.length, t.gitCalls.length, existsSync(t.outDir16)], [0, 0, 0, false], what);
    } finally { t.done(); }
  }
  const t = setup16();
  try {
    for (const a of [['build', '--step', '916'], ['build', '--step', '916', '--attempt', '4'], ['build', '--step', '916', '--attempt', '0'], ['build', '--step', 'x', '--attempt', '1'],
      ['build', '--step', '916', '--attempt', '1', '--base', BASE], ['build', '--step', '916', '--step', '916', '--attempt', '1'], ['build', '--step', '0916', '--attempt', '1'], ['build', '--step', '916', '--attempt', '1.5']]) assert.equal(await t.go16(a), 2, a.join(' '));
    assert.deepEqual([t.events.length, t.spawned.length], [0, 0]);
  } finally { t.done(); }
});

test('--step: a lock held by a live run refuses with exit 1 and writes no event (that run is still going)', async () => {
  const t = setup16();
  try {
    mkdirSync(t.outDir16, { recursive: true });
    writeFileSync(join(t.outDir16, 'f2.lock'), `${process.pid}\n`);
    assert.equal(await t.go16(STEP), 1);
    assert.deepEqual([t.events.length, t.spawned.length], [0, 0]);
    assert.ok(existsSync(join(t.outDir16, 'f2.lock')));
  } finally { t.done(); }
});

// ---- fix round 1 (I-1, m2): a stop reaches the child's whole process group; the final sweep has a deadline ----

/** a fake child process group: `members` processes alive in the group; SIGTERM ends `onTerm` of them, SIGKILL ends all; the leader closes when its turn comes */
function fakeGroup(o: { ignoreTerm?: number; orphan?: boolean } = {}) {
  const kills: [number, string | number][] = [];
  const child = new EventEmitter() as EventEmitter & { pid: number };
  child.pid = 4242;
  let alive = 1 + (o.ignoreTerm ?? 0) + (o.orphan ? 1 : 0);
  let leaderUp = true;
  const closeLeader = () => { if (leaderUp) { leaderUp = false; alive--; setImmediate(() => child.emit('close', 143)); } };
  const kill = (pid: number, sig: string | number) => {
    kills.push([pid, sig]);
    if (pid !== -4242) throw Object.assign(new Error('only the group is signalled'), { code: 'EINVAL' });
    if (alive <= 0) throw Object.assign(new Error('no such group'), { code: 'ESRCH' });
    if (sig === 'SIGTERM') { closeLeader(); if (o.orphan && !o.ignoreTerm) alive = leaderUp ? 1 : 0; }
    if (sig === 'SIGKILL') { closeLeader(); alive = 0; }
  };
  const spawned: { opts: Record<string, unknown> }[] = [];
  const spawnFn = (_c: string, _a: string[], opts: Record<string, unknown>) => { spawned.push({ opts }); return child; };
  return { kills, child, spawnFn, kill, spawned, exitLeader: (code: number) => { leaderUp = false; alive--; child.emit('close', code); }, alive: () => alive };
}

test('groupSpawner: the child starts detached; a stop sends SIGTERM to its whole group, SIGKILL after the grace, and the spawn answers only once the group is gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'f2-group-'));
  try {
    const g = fakeGroup({ ignoreTerm: 1 });
    const sp = groupSpawner({ spawn: g.spawnFn as never, kill: g.kill, graceMs: 30, pollMs: 5 });
    let kill: (() => void) | null = null;
    const run = sp('node', ['x'], { env: {}, cwd: dir, log: join(dir, 'build.log'), onKill: (k) => { kill = k; } });
    assert.equal(g.spawned[0].opts.detached, true);
    kill!();
    const code = await run;
    assert.equal(code, 143);
    assert.deepEqual(g.kills.filter(([, s]) => s !== 0), [[-4242, 'SIGTERM'], [-4242, 'SIGKILL']], 'the group, never the bare pid');
    assert.equal(g.alive(), 0, 'nothing of the group is left when the spawn answers');
    assert.equal(statSync(join(dir, 'build.log')).mode & 0o777, 0o600);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('groupSpawner: a group that ends on SIGTERM gets no SIGKILL; a normal exit that leaves a group member behind has it stopped too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'f2-group-'));
  try {
    const g = fakeGroup();
    const sp = groupSpawner({ spawn: g.spawnFn as never, kill: g.kill, graceMs: 30, pollMs: 5 });
    let kill: (() => void) | null = null;
    const run = sp('node', ['x'], { env: {}, cwd: dir, log: join(dir, 'a.log'), onKill: (k) => { kill = k; } });
    kill!();
    assert.equal(await run, 143);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(g.kills.filter(([, s]) => s !== 0), [[-4242, 'SIGTERM']]);
    const h = fakeGroup({ orphan: true });
    const sp2 = groupSpawner({ spawn: h.spawnFn as never, kill: h.kill, graceMs: 30, pollMs: 5 });
    const run2 = sp2('node', ['x'], { env: {}, cwd: dir, log: join(dir, 'b.log'), onKill: () => {} });
    h.exitLeader(0);
    assert.equal(await run2, 0);
    assert.equal(h.alive(), 0);
    assert.deepEqual(h.kills.filter(([, s]) => s !== 0)[0], [-4242, 'SIGTERM']);
    const q = fakeGroup();
    const sp3 = groupSpawner({ spawn: q.spawnFn as never, kill: q.kill, graceMs: 30, pollMs: 5 });
    const run3 = sp3('node', ['x'], { env: {}, cwd: dir, log: join(dir, 'c.log'), onKill: () => {} });
    q.exitLeader(0);
    assert.equal(await run3, 0);
    assert.deepEqual(q.kills.filter(([, s]) => s !== 0), [], 'a clean exit signals nothing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--step: after a stop the final sweep has a deadline: a docker that hangs still gives the end event, with cleanupOk false', async () => {
  const t = setup16();
  try {
    const sig = fakeSignals();
    let stopped = false;
    const spawn: Spawner = (_c, args, so) => new Promise((done) => {
      t.spawned.push({ cmd: _c, args, ...so });
      t.state.containers.add('axion-t916t-mid');
      so.onKill(() => { stopped = true; done(143); });
      setImmediate(() => sig.fire('SIGTERM'));
    });
    const docker: Docker = async (args) => (stopped && args[0] !== 'ps' && args[0] !== 'images' ? new Promise(() => { /* hangs */ }) : t.docker(args));
    const t0 = Date.now();
    assert.equal(await t.go16(STEP, { spawn, signals: sig, docker, sweepBudgetMs: 60 }), 143);
    assert.ok(Date.now() - t0 < 5000);
    const end = t.events.at(-1)!.summary;
    assert.deepEqual([end.stage, end.ok, end.cleanupOk, end.stopped], ['end', false, false, true]);
  } finally { t.done(); }
});
