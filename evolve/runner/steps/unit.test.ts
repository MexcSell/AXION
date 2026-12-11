// Evolution step 16 (S16-R4): the build unit's helpers against a fake proc. No test runs systemd-run, systemctl or docker, and nothing reaches
// /srv/axion-evolve or /var/lib/axion-trial (the heartbeat test uses a temp directory). Synthetic step numbers (9xx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Proc, ProcResult } from '../effects.ts';
import { BUILD_RUNTIME_MAX_SEC, heartbeatAgeMs, installedCli, removeTrialLeftovers, startBuildUnit, stopBuildUnit, sweepTrial, trialLeftovers, trialPrefix, unitActive, unitName, withDeadline } from './unit.ts';
import type { Docker } from './unit.ts';

const CLI = '/opt/synthetic/guard/evolve/runner/cli.ts';
const ok = (stdout = ''): ProcResult => ({ code: 0, stdout, stderr: '', truncated: false });

/** a fake proc: answers by the program and its first argument; records every call */
function fakeProc(answer: (cmd: string, args: string[]) => ProcResult | Error) {
  const calls: { cmd: string; args: string[] }[] = [];
  const p: Proc = async (cmd, args) => {
    calls.push({ cmd, args });
    const r = answer(cmd, args);
    if (r instanceof Error) throw r;
    return r;
  };
  return { p, calls };
}

/** a fake docker world: names with and without the trial prefix; rm and rmi remove */
function dockerWorld(n: number) {
  const pre = `axion-t${n}t`;
  const s = { containers: new Set([`${pre}-web`, 'axion-live', `${pre}-db`, 'axion-t9t-x']), images: new Map([[`${pre}-img:latest`, 'i1'], ['axion:live', 'i2'], [`${pre}-old:<none>`, 'i3']]), failList: false, stuck: false };
  const f = fakeProc((cmd, args) => {
    if (cmd !== 'docker') return new Error('not docker');
    if (args[0] === 'ps' || args[0] === 'images') {
      if (s.failList) return { code: 1, stdout: '', stderr: 'down', truncated: false };
      return ok(args[0] === 'ps' ? [...s.containers].join('\n') : [...s.images].map(([k, v]) => `${k} ${v}`).join('\n'));
    }
    if (args[0] === 'rm') { if (s.stuck) return { code: 1, stdout: '', stderr: '', truncated: false }; s.containers.delete(args.at(-1)!); return ok(); }
    if (args[0] === 'rmi') { for (const [k, v] of [...s.images]) if (k === args.at(-1) || v === args.at(-1)) s.images.delete(k); return ok(); }
    return ok();
  });
  return { s, ...f };
}

test('unitName and trialPrefix come from the step number (and the attempt) alone', () => {
  assert.equal(unitName(916, 2), 'axion-step916-f2-2');
  assert.equal(trialPrefix(916), 'axion-t916t');
  for (const bad of [0, -1, 1.5, 10_000, Number.NaN]) assert.throws(() => trialPrefix(bad));
  assert.match(installedCli(), /\/evolve\/runner\/cli\.ts$/);
});

test('startBuildUnit: the exact systemd-run argv, after a busy check that finds no build unit', async () => {
  const f = fakeProc((cmd) => (cmd === 'systemctl' ? ok('') : ok('Running as unit: axion-step916-f2-1.service')));
  assert.equal(await startBuildUnit(f.p, { n: 916, attempt: 1, cli: CLI }), 'started');
  assert.deepEqual(f.calls[0], { cmd: 'systemctl', args: ['list-units', '--state=active,activating,deactivating', '--plain', '--no-legend', 'axion-step*-f2-*'] });
  assert.deepEqual(f.calls[1], {
    cmd: 'systemd-run',
    args: ['--unit', 'axion-step916-f2-1', '--collect', '--property=KillMode=mixed', '--property=TimeoutStopSec=300', '--property=RuntimeMaxSec=86400', 'node', CLI, 'step', 'run', 'F2', 'build', '--step', '916', '--attempt', '1'],
  });
  assert.equal(f.calls.length, 2);
});

test('final review M1: the build unit has a wall-clock limit (RuntimeMaxSec) of 24 h, above the longest build the rules allow (200 candidates at 5.4 min)', () => {
  assert.equal(BUILD_RUNTIME_MAX_SEC, 24 * 3600);
  assert.ok(BUILD_RUNTIME_MAX_SEC > 200 * 5.4 * 60, 'the limit never cuts a build of maxCandidates 200 at the slowest estimated pace');
});

test('startBuildUnit: busy when another build unit is active (any step); nothing is started', async () => {
  const f = fakeProc((cmd) => (cmd === 'systemctl' ? ok('axion-step915-f2-3.service loaded active running axion-step915-f2-3\n') : ok()));
  assert.equal(await startBuildUnit(f.p, { n: 916, attempt: 1, cli: CLI }), 'busy');
  assert.ok(!f.calls.some((c) => c.cmd === 'systemd-run'));
});

test('startBuildUnit: failed when the busy check or systemd-run fails or cannot run; bad inputs start nothing', async () => {
  for (const answer of [
    (cmd: string) => (cmd === 'systemctl' ? { code: 1, stdout: '', stderr: '', truncated: false } : ok()),
    (cmd: string) => (cmd === 'systemctl' ? ok('') : { code: 1, stdout: '', stderr: 'unit exists', truncated: false }),
    (cmd: string) => (cmd === 'systemctl' ? ok('') : new Error('systemd-run: ENOENT')),
  ]) assert.equal(await startBuildUnit(fakeProc(answer).p, { n: 916, attempt: 1, cli: CLI }), 'failed');
  const f = fakeProc(() => ok(''));
  for (const o of [{ n: 0, attempt: 1, cli: CLI }, { n: 916, attempt: 0, cli: CLI }, { n: 916, attempt: 4, cli: CLI }, { n: 916, attempt: 1, cli: 'cli.ts' },
    { n: 916, attempt: 1, cli: '/tmp/other.ts' }, { n: 916, attempt: 1, cli: '/x/evolve/runner/cli.ts --y' }]) assert.equal(await startBuildUnit(f.p, o), 'failed', JSON.stringify(o));
  assert.equal(f.calls.length, 0);
});

test('unitActive asks systemctl is-active for the one unit; activating and deactivating count as active; no answer rejects (never read as gone)', async () => {
  for (const [state, want] of [['active', true], ['activating', true], ['deactivating', true], ['inactive', false], ['failed', false]] as const) {
    const f = fakeProc(() => ({ code: state === 'active' ? 0 : 3, stdout: `${state}\n`, stderr: '', truncated: false }));
    assert.equal(await unitActive(f.p, 916, 2), want, state);
    assert.deepEqual(f.calls, [{ cmd: 'systemctl', args: ['is-active', 'axion-step916-f2-2'] }]);
  }
  await assert.rejects(() => unitActive(fakeProc(() => new Error('no systemctl')).p, 916, 2));
  await assert.rejects(() => unitActive(fakeProc(() => ({ code: 1, stdout: '', stderr: 'bus', truncated: false })).p, 916, 2));
  const f = fakeProc(() => ok('active'));
  for (const [n, k] of [[0, 1], [916, 0], [916, 4], [1.5, 1]]) await assert.rejects(() => unitActive(f.p, n, k), `${n}/${k} is never read as gone`);
  assert.equal(f.calls.length, 0);
});

test('stopBuildUnit runs systemctl stop on the unit', async () => {
  const f = fakeProc(() => ok());
  await stopBuildUnit(f.p, 916, 3);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].cmd, 'systemctl');
  assert.deepEqual(f.calls[0].args, ['stop', 'axion-step916-f2-3']);
});

test('trialLeftovers counts the images and containers with the prefix; removeTrialLeftovers removes them and answers what is left', async () => {
  const w = dockerWorld(916);
  assert.equal(await trialLeftovers(w.p, 916), 4);
  assert.equal(await removeTrialLeftovers(w.p, 916), 0);
  assert.deepEqual([...w.s.containers].sort(), ['axion-live', 'axion-t9t-x']);
  assert.deepEqual([...w.s.images.keys()], ['axion:live']);
  assert.equal(await trialLeftovers(w.p, 916), 0);
  assert.ok(w.calls.every((c) => c.cmd === 'docker'));
  const u = dockerWorld(916);
  u.s.stuck = true;
  assert.equal(await removeTrialLeftovers(u.p, 916), 2, 'two containers stay');
});

test('a failed docker list is never read as nothing left: both reject', async () => {
  const w = dockerWorld(916);
  w.s.failList = true;
  await assert.rejects(() => trialLeftovers(w.p, 916));
  await assert.rejects(() => removeTrialLeftovers(w.p, 916));
  await assert.rejects(() => trialLeftovers(fakeProc(() => new Error('no docker')).p, 916));
});

test('heartbeatAgeMs: now minus the file mtime, null without a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unit-hb-'));
  try {
    assert.equal(heartbeatAgeMs(dir, Date.now()), null);
    writeFileSync(join(dir, 'f2.heartbeat'), 'x');
    const t = 1_800_000_000_000;
    utimesSync(join(dir, 'f2.heartbeat'), t / 1000, t / 1000);
    assert.equal(heartbeatAgeMs(dir, t + 61_000), 61_000);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('withDeadline: a call past the deadline is not made, and a call that runs into it answers 124; sweepTrial then stops in time with ok false', async () => {
  let now = 1000;
  const calls: string[][] = [];
  const hang: Docker = (args) => { calls.push(args); return args[0] === 'rm' ? new Promise(() => { /* never answers */ }) : Promise.resolve({ code: 0, stdout: 'axion-t916t-a\naxion-t916t-b\n' }); };
  const late = withDeadline(hang, () => 999, () => now);
  assert.deepEqual(await late(['ps']), { code: 124, stdout: '' });
  assert.equal(calls.length, 0);
  now = Date.now();
  const t0 = Date.now();
  const r = await sweepTrial('axion-t916t', withDeadline(hang, () => t0 + 40));
  assert.ok(Date.now() - t0 < 2000, 'the sweep returns at its deadline');
  assert.equal(r.ok, false);
  assert.equal(calls.filter((c) => c[0] === 'rm').length, 1, 'no call is started after the deadline');
});
