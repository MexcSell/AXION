// axion-evolve's command line (cli.ts): argument parsing, exit codes, and the file-only commands against fake effects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { main, onceCode, parseArgs, UsageError, USAGE } from './cli.ts';
import type { OutcomeRecord } from './outcome.ts';
import type { HistoryEntry, RunnerEffects } from './loop.ts';
import { SEED_STRATEGY } from './strategy.ts';
import { HOST_LIMITS } from './limits.ts';
import { isQuotaError } from './limits.ts';
import { courtesyOf } from './oneoff.ts';
import { SEQUENTIAL, barText } from './calibrate.ts';
import { parseTaskSet, TASK_SET_UNUSABLE } from './bench.ts';

test('parseArgs: the commands; run takes nothing (never --inject-failure); once takes only --inject-failure', () => {
  assert.deepEqual(parseArgs(['run']), { cmd: 'run' });
  assert.deepEqual(parseArgs(['once']), { cmd: 'once', inject: false });
  assert.deepEqual(parseArgs(['once', '--inject-failure']), { cmd: 'once', inject: true });
  assert.deepEqual(parseArgs(['once', '--inject-vacuous']), { cmd: 'once', inject: false, vacuous: true });
  assert.deepEqual(parseArgs(['approve', 'M-12']), { cmd: 'approve', mission: 'M-12' });
  // S11-R2: --wait <minutes>, 0..240, either side of the id
  assert.deepEqual(parseArgs(['approve', 'M-1', '--wait', '0']), { cmd: 'approve', mission: 'M-1', waitMin: 0 });
  assert.deepEqual(parseArgs(['approve', 'M-1', '--wait', '240']), { cmd: 'approve', mission: 'M-1', waitMin: 240 });
  assert.deepEqual(parseArgs(['approve', '--wait', '5', 'M-1']), { cmd: 'approve', mission: 'M-1', waitMin: 5 });
  for (const bad of [['approve', 'M-1', '--wait', '241'], ['approve', 'M-1', '--wait'], ['approve', 'M-1', '--wait', '-1'], ['approve', 'M-1', '--wait', '1.5'], ['approve', 'M-1', '--wait', 'x'],
    ['approve', '--wait', '5'], ['approve', 'M-1', '--wait', '5', '--wait', '6'], ['approve', 'M-1', '--now']]) {
    assert.throws(() => parseArgs(bad), UsageError, bad.join(' '));
  }
  assert.deepEqual(parseArgs(['pause', 'owner', ' says  so']), { cmd: 'pause', reason: 'owner says so' });
  assert.deepEqual(parseArgs([]), { cmd: 'help' });
  assert.deepEqual(parseArgs(['sweep']), { cmd: 'sweep' });
  for (const bad of [['sweep', 'x'], ['run', '--inject-failure'], ['run', 'x'], ['once', '--inject'], ['once', '--inject-failure', 'x'], ['once', '--inject-failure', '--inject-vacuous'], ['run', '--inject-vacuous'], ['approve'], ['approve', 'a', 'b'], ['status', 'x'], ['resume', 'x'], ['deploy']]) {
    assert.throws(() => parseArgs(bad), UsageError, bad.join(' '));
  }
});

test('onceCode: 0 live or noop, 1 any other end, 3 needs owner, 4 busy, 5 nothing claimed', () => {
  const ch = (outcome: string) => ({ kind: 'change' as const, outcome: { mission: 'M-1', outcome: outcome as 'live', attempt: 1, reason: '' } });
  assert.equal(onceCode(ch('live')), 0);
  assert.equal(onceCode(ch('needs_owner')), 3);
  assert.equal(onceCode(ch('noop')), 0, 'a revert with nothing to undo is no failure (S3-R11)');
  for (const o of ['rolled_back', 'rejected', 'failed', 'stopped', 'gone', 'error']) assert.equal(onceCode(ch(o)), 1, o);
  assert.equal(onceCode({ kind: 'busy' }), 4);
  for (const k of [{ kind: 'idle' as const }, { kind: 'paused' as const, reason: 'x' }, { kind: 'halted' as const, reason: 'x' }, { kind: 'cap' as const, count: 12 }]) assert.equal(onceCode(k), 5);
});

function fakeFx(o: { config?: () => unknown; quota?: { until: number; reason: string } | null; churn?: unknown[] } = {}) {
  const hist: HistoryEntry[] = [];
  let paused: string | null = null;
  let quota = o.quota ?? null;
  const cliCalls: { cmd: string; reason?: string }[] = [];
  const fx = {
    missions: {
      async config() { cliCalls.push({ cmd: 'config' }); if (o.config) return o.config(); return { settings: null, revertRequests: [], queuedIdeas: 0 }; },
      async settingsPause(reason: string) { cliCalls.push({ cmd: 'settings-pause', reason }); },
      async settingsResume() { cliCalls.push({ cmd: 'settings-resume' }); },
    },
    async quotaPause() { return quota; },
    async clearQuotaPause() { quota = null; },
    async readChurn() { return o.churn ?? []; },
    async paused() { return paused; },
    async writePaused(r: string) { paused = r; },
    async clearPaused() { const w = paused !== null; paused = null; return w; },
    async readHistory() { return hist; },
    async appendHistory(e: Omit<HistoryEntry, 'at'>) { hist.push({ at: '2026-11-27T00:00:00Z', ...e }); },
    async approveWaiting() { return null; },
    async markApproveWaiting() {},
    async clearApproveWaiting() {},
    async guardBusy() { return false; },
    now: () => Date.parse('2026-11-27T12:00:00Z'),
    lockFree: false,
    log() {},
    killed: 0,
    async lock() { return (fx as any).lockFree ? async () => {} : null; },
    async killWorkers() { (fx as any).killed++; return ['axion-workshop-M-1-a1']; },
    holds: true,
    holdsLock() { return (fx as any).holds; },
  } as unknown as RunnerEffects;
  return { fx, hist, isPaused: () => paused, cliCalls, quota: () => quota };
}

test('pause / resume / status: PAUSED written and removed, history lines, status text; usage errors exit 2', async () => {
  const f = fakeFx();
  const out: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => out.push(s), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['pause', 'testing'], deps), 0);
  assert.match(f.isPaused()!, /paused by the owner at .*: testing/);
  assert.equal(await main(['status'], deps), 0);
  assert.match(out.join('\n'), /paused: YES/);
  assert.match(out.join('\n'), /changes today \(UTC\): 0 of 48/);
  assert.equal(await main(['resume'], deps), 0);
  assert.equal(f.isPaused(), null);
  assert.deepEqual(f.hist.map((h) => h.event), ['pause', 'resume']);
  assert.equal(await main(['run', '--inject-failure'], deps), 2);
  assert.equal(await main(['once'], deps), 4, 'the lock is held → busy');
  assert.match(out.at(-1)!, /"kind":"busy"/);
});

test('bin/axion-evolve runs the installed copy of cli.ts with node; the unit runs it as a restartable service that is never killed with the Guard', () => {
  const bin = readFileSync(new URL('../bin/axion-evolve', import.meta.url), 'utf8');
  assert.match(bin, /^exec node \/srv\/axion-evolve\/guard\/evolve\/runner\/cli\.ts "\$@"$/m);
  const unit = readFileSync(new URL('./axion-evolve.service', import.meta.url), 'utf8');
  for (const l of ['ExecStart=/usr/local/bin/axion-evolve run', 'Restart=on-failure', 'RestartSec=30', 'KillMode=process', 'WantedBy=multi-user.target',
    // the Guard started from the unit runs backup.sh, which needs /usr/sbin/runuser
    'Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin']) {
    assert.ok(unit.split('\n').includes(l), l);
  }
});

test('sweep: skipped while a live runner holds the lock; otherwise removes the workers; the unit runs it after every stop', async () => {
  const f = fakeFx();
  const out: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => out.push(s), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['sweep'], deps), 0);
  assert.match(out.at(-1)!, /holds runner\.lock; nothing removed/);
  assert.equal((f.fx as any).killed, 0);
  (f.fx as any).lockFree = true;
  assert.equal(await main(['sweep'], deps), 0);
  assert.match(out.at(-1)!, /removed axion-workshop-M-1-a1/);
  const unit = readFileSync(new URL('./axion-evolve.service', import.meta.url), 'utf8');
  assert.ok(unit.split('\n').includes('ExecStopPost=/usr/local/bin/axion-evolve sweep'));
});

test('a stop signal in once/approve/run removes the Workshop containers at once and stops after the step; a second one exits 130', async () => {
  for (const cmd of [['once'], ['approve', 'M-1'], ['run']]) {
    const f = fakeFx();
    const box: { h?: (sig: string) => void } = {};
    const exits: number[] = [];
    let stopping: (() => boolean) | null = null;
    const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: () => {}, err: () => {}, onSignal: (h: (s: string) => void) => { box.h = h; },
      exit: (c: number) => { exits.push(c); },
      effects: (o: { stopping: () => boolean }) => { stopping = o.stopping; (f.fx as any).stopping = o.stopping; (f.fx as any).sleep = async () => {}; return f.fx; } };
    const p = main(cmd, deps);
    assert.ok(box.h, `${cmd[0]} installs a handler`);
    box.h!('SIGINT');
    assert.equal(stopping!(), true);
    await p;
    await new Promise((r) => setImmediate(r));
    assert.equal((f.fx as any).killed, 1, cmd[0]);
    box.h!('SIGINT');
    assert.deepEqual(exits, [130]);
  }
});

test('the stop handler removes containers only while this process holds runner.lock', async () => {
  const f = fakeFx();
  (f.fx as any).holds = false;
  const box: { h?: (sig: string) => void } = {};
  const msgs: string[] = [];
  await main(['once'], { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: () => {}, err: (m: string) => msgs.push(m), onSignal: (h) => { box.h = h; }, exit: () => {}, effects: () => f.fx });
  box.h!('SIGTERM');
  await new Promise((r) => setImmediate(r));
  assert.equal((f.fx as any).killed, 0);
  assert.ok(msgs.some((m) => /not holding runner\.lock/.test(m)));
});

test('step 9 (S9-R4): status prints "no limit" for a stored 0, and the set limits as before', async () => {
  const f = fakeFx({ config: () => ({ settings: { changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0, ideasEnabled: true, paused: false, pauseReason: null,
    updatedAt: 'x', updatedBy: 'u' }, revertRequests: [], queuedIdeas: 0 }) });
  const out: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => out.push(s), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['status'], deps), 0);
  const t = out.join('\n');
  assert.match(t, /limits in force: no limit on changes\/day, wall no limit, engineer no limit, no pause after rolled-back changes \(no limit\), ideas on/);
  assert.match(t, /changes today \(UTC\): 0 \(no limit\)/);
  assert.match(t, /rolled back in a row: 0 \(never pauses: no limit\)/);
  assert.ok(!/null|Infinity|NaN/.test(t), t);
  // the golive.sh lines are unchanged
  assert.match(t, /^runner lock: (free|held by pid .*)$/m);
  assert.match(t, /^guard: (idle|deploying \(its lock is held\))$/m);
  // one of them at 0
  out.length = 0;
  const g = fakeFx({ config: () => ({ settings: { changesPerDay: 4, wallMinutes: 0, engineerMinutes: 50, rollbacksToPause: 1, ideasEnabled: false, paused: false, pauseReason: null,
    updatedAt: 'x', updatedBy: 'u' }, revertRequests: [], queuedIdeas: 0 }) });
  assert.equal(await main(['status'], { ...deps, effects: () => g.fx }), 0);
  assert.match(out.join('\n'), /limits in force: 4 changes\/day, wall no limit, engineer 30 min, pause after 1 rolled back, ideas off/);
});

test('step 9 (exit check 1): status prints cycles per day and bench minutes per week: N, "no limit" for 0, "off" when self-improvement is off or the value is absent', async () => {
  const base = { changesPerDay: 4, wallMinutes: 20, engineerMinutes: 30, rollbacksToPause: 1, ideasEnabled: false, paused: false, pauseReason: null, updatedAt: 'x', updatedBy: 'u' };
  const statusOf = async (settings: Record<string, unknown> | null, throws = false) => {
    const f = fakeFx({ config: () => { if (throws) throw new Error('exit 2'); return { settings, revertRequests: [], queuedIdeas: 0 }; } });
    const out: string[] = [];
    const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => out.push(s), effects: () => f.fx, noSignals: true };
    assert.equal(await main(['status'], deps), 0);
    const t = out.join('\n');
    const line = (k: string) => t.split('\n').find((l) => l.startsWith(k)) ?? '(missing)';
    return [line('cycles per day: '), line('bench minutes per week: ')];
  };
  assert.deepEqual(await statusOf({ ...base, selfImproveEnabled: true, benchCyclesPerDay: 20, benchWeeklyMinutes: 600 }), ['cycles per day: 20', 'bench minutes per week: 600']);
  assert.deepEqual(await statusOf({ ...base, selfImproveEnabled: true, benchCyclesPerDay: 0, benchWeeklyMinutes: 0 }), ['cycles per day: no limit', 'bench minutes per week: no limit']);
  // off: the switch off, or the value absent (an older image); the weekly budget absent: 240 (S9-R3)
  assert.deepEqual(await statusOf({ ...base, selfImproveEnabled: false, benchCyclesPerDay: 0 }), ['cycles per day: off', 'bench minutes per week: 240']);
  assert.deepEqual(await statusOf({ ...base, selfImproveEnabled: true }), ['cycles per day: off', 'bench minutes per week: 240']);
  assert.deepEqual(await statusOf(null), ['cycles per day: off', 'bench minutes per week: 240']);
  const [c, w] = await statusOf({ ...base, selfImproveEnabled: true, benchCyclesPerDay: 1, benchWeeklyMinutes: -5 });
  assert.equal(c, 'cycles per day: 1');
  assert.match(w, /^bench minutes per week: \? \(.*negative.*; no cycle starts\)$/);
  assert.deepEqual(await statusOf(null, true), ['cycles per day: ? (the settings cannot be read)', 'bench minutes per week: ? (the settings cannot be read)']);
});

// ---- step 3 (Task 5) ----

test('status prints the effective limits, quota until, blocked areas; resume removes QUOTA-PAUSE.json too', async () => {
  const until = Date.parse('2026-11-27T14:00:00Z');
  const churn = [
    { at: 'x', kind: 'rolled_back', mission: 'M-1', commit: 'a'.repeat(40), patchId: 'p', areas: ['web/src/a'] },
    { at: 'x', kind: 'reverted', mission: 'M-2', commit: 'b'.repeat(40), patchId: 'q', areas: ['web/src/a'] },
  ];
  const f = fakeFx({ quota: { until, reason: 'usage limit' }, churn,
    config: () => ({ settings: { changesPerDay: 4, wallMinutes: 20, engineerMinutes: 50, rollbacksToPause: 1, ideasEnabled: true, paused: false, pauseReason: null, updatedAt: 'x', updatedBy: 'u' }, revertRequests: [], queuedIdeas: 0 }) });
  const out: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => out.push(s), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['status'], deps), 0);
  const t = out.join('\n');
  assert.match(t, /changes today \(UTC\): 0 of 4/);
  assert.match(t, /limits in force: 4 changes\/day, wall 20 min, engineer 30 min, pause after 1 rolled back, ideas on/);
  assert.match(t, /quota pause: until 2026-11-27T14:00:00\.000Z \(usage limit\)/);
  assert.match(t, /blocked areas \(anti-churn\): web\/src\/a/);
  out.length = 0;
  assert.equal(await main(['resume'], deps), 0);
  assert.equal(f.quota(), null);
  assert.match(out.join('\n'), /QUOTA-PAUSE\.json removed/);
  // unreadable settings: status says so (and the runner stays paused)
  const g = fakeFx({ config: () => { throw new Error('exit 2 usage'); } });
  const o2: string[] = [];
  await main(['status'], { ...deps, out: (s: string) => o2.push(s), effects: () => g.fx });
  assert.match(o2.join('\n'), /the Evolution settings cannot be read/);
});

test('pause --settings "C7 proof" → one settings-pause CLI call with the reason (stdin, no --by: effects.ts); no reason → "paused from the host"; resume --settings → settings-resume; neither touches PAUSED', async () => {
  assert.deepEqual(parseArgs(['pause', '--settings', 'C7', 'proof']), { cmd: 'pause', reason: 'C7 proof', settings: true });
  assert.deepEqual(parseArgs(['resume', '--settings']), { cmd: 'resume', settings: true });
  assert.throws(() => parseArgs(['resume', '--settings', 'x']), UsageError);
  const f = fakeFx();
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: () => {}, err: () => {}, effects: () => f.fx, noSignals: true };
  assert.equal(await main(['pause', '--settings', 'C7', 'proof'], deps), 0);
  assert.deepEqual(f.cliCalls, [{ cmd: 'settings-pause', reason: 'C7 proof' }]);
  assert.equal(await main(['pause', '--settings'], deps), 0);
  assert.deepEqual(f.cliCalls.at(-1), { cmd: 'settings-pause', reason: 'paused from the host' });
  assert.equal(await main(['resume', '--settings'], deps), 0);
  assert.deepEqual(f.cliCalls.at(-1), { cmd: 'settings-resume' });
  assert.equal(f.isPaused(), null, 'PAUSED untouched');
  assert.deepEqual(f.hist, [], 'no host pause/resume line');
});

test('pause cuts its reason to 200 characters', () => {
  const r = parseArgs(['pause', 'x'.repeat(500)]);
  assert.equal(r.cmd === 'pause' && r.reason.length, 200);
  const s = parseArgs(['pause', '--settings', 'y'.repeat(500)]);
  assert.equal(s.cmd === 'pause' && s.reason.length, 200);
});

// ---- step 3 (Task 6): ideas ----

test('ideas --dry-run writes nothing (history, PAUSED, quota file and missions unchanged) and prints one JSON line; ideas --on / --off → one settings-set call with stdin {"ideasEnabled":true|false}; ideas with no flag or two flags is a usage error', async () => {
  assert.deepEqual(parseArgs(['ideas', '--dry-run']), { cmd: 'ideas', mode: 'dry-run' });
  assert.deepEqual(parseArgs(['ideas', '--on']), { cmd: 'ideas', mode: 'on' });
  assert.deepEqual(parseArgs(['ideas', '--off']), { cmd: 'ideas', mode: 'off' });
  for (const bad of [['ideas'], ['ideas', '--on', '--off'], ['ideas', '--dry-run', '--on'], ['ideas', 'on'], ['ideas', '--dry-run', 'x']]) assert.throws(() => parseArgs(bad), UsageError, bad.join(' '));

  const idea = { title: 'Collapse the files list after 20 files', goal: 'Long file lists push the change report off the screen.', check: 'a web test with 25 files', area: ['web/src/features/mission'], why: 'backlog' };
  const writes: string[] = [];
  const mk = (o: { idea?: () => unknown; judge?: () => unknown; lockFree?: boolean } = {}) => {
    const f = fakeFx();
    Object.assign(f.fx, {
      lockFree: o.lockFree ?? true,
      async secrets() { return ['s'.repeat(20)]; },
      async liveSha() { return 'b'.repeat(40); },
      async exportTree(id: string, n: number) { writes.push(`export:${id}`); return `/changes/${id}/a${n}`; },
      async removeChange(id: string) { writes.push(`remove:${id}`); },
      async rawSignals() { return { guard: [], runner: [], logs: '', backlog: '', cli: { halts: [], missions: [] } }; },
      async idea() { return o.idea ? o.idea() : { ok: true, text: `<ideas>[${JSON.stringify(idea)}, ${JSON.stringify({ ...idea, title: 'Touch the Guard itself', area: ['evolve'] })}]</ideas>`, timedOut: false }; },
      async judge() { return o.judge ? o.judge() : { ok: true, text: '{"ok": true, "concerns": ["small"]}', timedOut: false }; },
      async writeQuotaPause() { writes.push('quota'); },
      async appendHistory() { writes.push('history'); },
      async writePaused() { writes.push('PAUSED'); },
    });
    Object.assign(f.fx.missions, {
      async fileIdea() { writes.push('fileIdea'); return { id: 'M-1' }; },
      async settingsSet(p: unknown) { f.cliCalls.push({ cmd: 'settings-set', reason: JSON.stringify(p) }); },
    });
    return f;
  };
  const out: string[] = [];
  const errs: string[] = [];
  const deps = (f: ReturnType<typeof mk>) => ({ env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => errs.push(s), effects: () => f.fx, noSignals: true });
  // the dry run: one JSON line, the pick, the judge's verdict, wouldFile; nothing written (only the idea's own tree, removed)
  const f = mk();
  assert.equal(await main(['ideas', '--dry-run'], deps(f)), 0);
  assert.equal(out.length, 1);
  const j = JSON.parse(out[0]);
  assert.deepEqual(Object.keys(j).sort(), ['dropped', 'ideas', 'judged', 'picked', 'signalsBytes', 'wouldFile']);
  assert.equal(j.ideas.length, 2);
  assert.equal(j.picked.title, idea.title);
  assert.deepEqual(j.dropped.map((d: { title: string }) => d.title), []);
  assert.deepEqual(j.judged, { ok: true, concerns: ['small'] });
  assert.equal(j.wouldFile, true);
  assert.ok(typeof j.signalsBytes === 'number' && j.signalsBytes > 0);
  assert.deepEqual(writes.filter((w) => !w.startsWith('export:') && !w.startsWith('remove:')), [], 'no history, PAUSED, quota or mission');
  assert.deepEqual(writes.filter((w) => w.startsWith('export:')).map((w) => w.slice(7)), writes.filter((w) => w.startsWith('remove:')).map((w) => w.slice(7)));
  assert.equal(f.isPaused(), null);
  // ideas off in the DB does not matter for the dry run; a dropped pick, a judged-out pick and a quota answer write nothing either
  for (const o of [{ idea: () => ({ ok: true, text: `<ideas>[${JSON.stringify({ ...idea, area: ['evolve'] })}]</ideas>`, timedOut: false }) },
    { judge: () => ({ ok: true, text: '{"ok": false, "concerns": ["cosmetic"]}', timedOut: false }) }]) {
    out.length = 0; writes.length = 0;
    assert.equal(await main(['ideas', '--dry-run'], deps(mk(o))), 0);
    assert.equal(JSON.parse(out[0]).wouldFile, false);
    assert.deepEqual(writes.filter((w) => !w.startsWith('export:') && !w.startsWith('remove:')), []);
  }
  out.length = 0; writes.length = 0;
  assert.equal(await main(['ideas', '--dry-run'], deps(mk({ idea: () => ({ ok: false, text: '', timedOut: false, error: 'CLI error', quota: { until: Date.now() + 3_600_000 } }) }))), 1);
  assert.deepEqual(writes.filter((w) => !w.startsWith('export:') && !w.startsWith('remove:')), [], 'no quota pause from a dry run');
  assert.equal(out.length, 1);
  assert.match(JSON.parse(out[0]).error, /usage limit/);
  // busy: the runner lock is held → exit 4, nothing run
  out.length = 0; writes.length = 0;
  assert.equal(await main(['ideas', '--dry-run'], deps(mk({ lockFree: false }))), 4);
  assert.deepEqual(writes, []);
  // --on / --off: one settings-set call each, then the stored settings line
  const g = mk();
  out.length = 0;
  assert.equal(await main(['ideas', '--on'], deps(g)), 0);
  assert.equal(await main(['ideas', '--off'], deps(g)), 0);
  assert.deepEqual(g.cliCalls.filter((c) => c.cmd === 'settings-set'), [{ cmd: 'settings-set', reason: '{"ideasEnabled":true}' }, { cmd: 'settings-set', reason: '{"ideasEnabled":false}' }]);
  assert.match(out[0], /ideas on/);
  assert.match(out[1], /ideas off/);
  assert.deepEqual(writes.filter((w) => w === 'history' || w === 'PAUSED'), [], 'setting up is not a runner event');
});

test('step 4: strategy status prints the active version and both guidance slots (redacted), writes nothing; none / unreadable say so', async () => {
  const secret = 'pw-' + 'z'.repeat(24);
  const answers: (() => unknown)[] = [
    () => ({ version: 3, engineerGuidance: `Read the nearest test first.\nKeep diffs small. ${secret}`, ideaGuidance: 'Two signals per idea.' }),
    () => null,
    () => { throw new Error(`evolve-missions strategy-active: exit 1 ${secret}`); },
  ];
  let i = 0;
  const writes: string[] = [];
  const fx = {
    missions: {
      async strategyActive() { return answers[i++](); },
      async strategySeed() { writes.push('strategySeed'); return true; },
    },
    async secrets() { return [secret]; },
    async appendHistory() { writes.push('history'); },
    log() {},
  } as unknown as RunnerEffects;
  const out: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => out.push(`ERR ${s}`), effects: () => fx, noSignals: true };
  assert.deepEqual(parseArgs(['strategy', 'status']), { cmd: 'strategy', action: 'status' });
  for (const bad of [['strategy'], ['strategy', 'x'], ['strategy', 'status', 'x']]) assert.throws(() => parseArgs(bad), UsageError, bad.join(' '));
  assert.equal(await main(['strategy', 'status'], deps), 0);
  assert.match(out[0], /^active strategy: v3\n/);
  assert.match(out[0], /engineer guidance \(\d+ characters\):\n {2}Read the nearest test first\.\n {2}Keep diffs small\. \[redacted\]/);
  assert.match(out[0], /idea guidance \(21 characters\):\n {2}Two signals per idea\./);
  assert.equal(await main(['strategy', 'status'], deps), 0);
  assert.match(out[1], /none in the database .*\nv1 \(the seed\):\nengineer guidance .*\n {2}Make one small, focused change/);
  assert.equal(await main(['strategy', 'status'], deps), 1);
  assert.match(out[2], /^ERR active strategy: cannot be read .*\[redacted\]/);
  assert.ok(!out.join('\n').includes(secret));
  assert.deepEqual(writes, [], 'status never seeds and writes no history');
});

test('S4-R21: ideas --dry-run never seeds: no strategy in the DB → the seed text is used, strategy-seed is never called; a real idea round seeds once', async () => {
  const idea = { title: 'Collapse the files list after 20 files', goal: 'Long file lists push the report off the screen; collapse them.', check: 'a web test renders 25 files', area: ['web/src/features/mission'], why: 'BACKLOG.md' };
  const seeds: string[] = [];
  const prompts: string[] = [];
  const f = fakeFx();
  Object.assign(f.fx, {
    lockFree: true,
    async secrets() { return ['s'.repeat(20)]; },
    async liveSha() { return 'b'.repeat(40); },
    async exportTree(id: string, n: number) { return `/changes/${id}/a${n}`; },
    async removeChange() {},
    async rawSignals() { return { guard: [], runner: [], logs: '', backlog: '', cli: { halts: [], missions: [] } }; },
    async idea(o: { prompt: string }) { prompts.push(o.prompt); return { ok: true, text: `<ideas>[${JSON.stringify(idea)}]</ideas>`, timedOut: false }; },
    async judge() { return { ok: true, text: '{"ok": true, "concerns": []}', timedOut: false }; },
    async readChurn() { return []; },
  });
  Object.assign(f.fx.missions, {
    async strategyActive() { return null; },
    async strategySeed(g: unknown) { seeds.push(JSON.stringify(g)); return true; },
  });
  const out: string[] = [];
  assert.equal(await main(['ideas', '--dry-run'], { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s) => out.push(s), err: () => {}, effects: () => f.fx, noSignals: true }), 0);
  assert.deepEqual(seeds, [], 'a dry run writes no strategy');
  assert.ok(prompts[0].endsWith(SEED_STRATEGY.ideaGuidance), 'the seed text is the guidance');
  // the idea round of a tick does seed (once per runner)
  const { ideaTick } = await import('./ideas.ts');
  await ideaTick(f.fx, { ...HOST_LIMITS, ideasEnabled: true }, { settings: null, revertRequests: [], queuedIdeas: 0 }, { inject: false, cadence: false });
  assert.equal(seeds.length, 1);
});

test('step 5: parseArgs once --inject-defect and attacker --on|--off; attacker --on sets the switch and starts the brake window (D4); an older image is refused (C6)', async () => {
  assert.deepEqual(parseArgs(['once', '--inject-defect']), { cmd: 'once', inject: false, defect: true });
  assert.deepEqual(parseArgs(['attacker', '--on']), { cmd: 'attacker', on: true });
  assert.deepEqual(parseArgs(['attacker', '--off']), { cmd: 'attacker', on: false });
  for (const bad of [['attacker'], ['attacker', '--on', '--off'], ['attacker', 'on'], ['once', '--inject-defect', '--inject-failure'], ['run', '--inject-defect']]) {
    assert.throws(() => parseArgs(bad), UsageError, bad.join(' '));
  }
  let attackerEnabled: boolean | undefined = false;
  const f = fakeFx({ config: () => ({ settings: attackerEnabled === undefined ? { ideasEnabled: false } : { attackerEnabled }, revertRequests: [], queuedIdeas: 0 }) });
  const sets: unknown[] = [];
  (f.fx.missions as { settingsSet: unknown }).settingsSet = async (p: { attackerEnabled?: boolean }) => { sets.push(p); attackerEnabled = p.attackerEnabled; };
  const out: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => out.push(s), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['attacker', '--on'], deps), 0);
  assert.deepEqual(sets, [{ attackerEnabled: true }]);
  assert.deepEqual(f.hist.map((e) => [e.event, e.outcome]), [['note', 'attacker_on']]);
  assert.match(out.join('\n'), /the Attacker on in Settings › Evolution; stored settings: \{"attackerEnabled":true\}/);
  assert.equal(await main(['attacker', '--off'], deps), 0);
  assert.deepEqual(sets.at(-1), { attackerEnabled: false });
  assert.deepEqual(f.hist.map((e) => e.outcome), ['attacker_on', 'attacker_off'], 'the switch as recorded (S5-R14)');
  attackerEnabled = undefined;
  assert.equal(await main(['attacker', '--on'], deps), 1);
  assert.equal(sets.length, 2, 'never settings-set to an image whose settings lack the switch');
  assert.match(out.at(-1) ?? '', /older than step 5/);
});

test('M5: no settings row: attacker --on creates it through settings-set (a step 5 image); an older image refuses the write → exit 1, nothing recorded', async () => {
  let settings: Record<string, unknown> | null = null;
  const f = fakeFx({ config: () => ({ settings, revertRequests: [], queuedIdeas: 0 }) });
  let refuse = false;
  (f.fx.missions as { settingsSet: unknown }).settingsSet = async (p: { attackerEnabled?: boolean }) => {
    if (refuse) throw new Error('evolve-missions settings-set: exit 2 {"error":"bad_input"}');
    settings = { attackerEnabled: p.attackerEnabled };
  };
  const out: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => out.push(s), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['attacker', '--on'], deps), 0);
  assert.deepEqual(settings, { attackerEnabled: true });
  assert.deepEqual(f.hist.map((e) => e.outcome), ['attacker_on']);
  settings = null;
  refuse = true;
  assert.equal(await main(['attacker', '--on'], deps), 1);
  assert.match(out.at(-1) ?? '', /refused the switch \(no settings row yet/);
  assert.equal(f.hist.length, 1);
});

test('step 5 (P7): once --inject-defect is refused while the Attacker is off (or unknown); nothing claimed, no lock taken', async () => {
  for (const settings of [{ attackerEnabled: false }, null, { ideasEnabled: true }]) {
    const f = fakeFx({ config: () => ({ settings, revertRequests: [], queuedIdeas: 0 }) });
    (f.fx as unknown as { lockFree: boolean }).lockFree = true;
    let locked = 0;
    const lock = f.fx.lock.bind(f.fx);
    (f.fx as { lock: unknown }).lock = async () => { locked++; return lock(); };
    const out: string[] = [];
    const code = await main(['once', '--inject-defect'], { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => out.push(s), effects: () => f.fx, noSignals: true });
    assert.equal(code, 1, JSON.stringify(settings));
    assert.match(out.join('\n'), /refused/);
    assert.equal(locked, 0);
  }
});

// ---- step 6 (Task 4b): outcomes, chat-check, measure, the outcome demos ----

test('step 6: parseArgs once --inject-slowdown | --inject-chat-break, outcomes --on|--off, chat-check --on|--off|--now, measure <cand> [--base <sha>] [--personas]', () => {
  const C = 'c'.repeat(40);
  const B = 'b'.repeat(40);
  assert.deepEqual(parseArgs(['once', '--inject-slowdown']), { cmd: 'once', inject: false, outcomeDemo: 'slowdown' });
  assert.deepEqual(parseArgs(['once', '--inject-chat-break']), { cmd: 'once', inject: false, outcomeDemo: 'chat-break' });
  assert.deepEqual(parseArgs(['outcomes', '--on']), { cmd: 'outcomes', on: true });
  assert.deepEqual(parseArgs(['outcomes', '--off']), { cmd: 'outcomes', on: false });
  assert.deepEqual(parseArgs(['chat-check', '--on']), { cmd: 'chat-check', mode: 'on' });
  assert.deepEqual(parseArgs(['chat-check', '--now']), { cmd: 'chat-check', mode: 'now' });
  assert.deepEqual(parseArgs(['measure', C]), { cmd: 'measure', cand: C, personas: false });
  assert.deepEqual(parseArgs(['measure', C, '--base', B, '--personas']), { cmd: 'measure', cand: C, base: B, personas: true });
  assert.deepEqual(parseArgs(['measure', C, '--personas', '--base', C]), { cmd: 'measure', cand: C, base: C, personas: true });
  for (const bad of [['once', '--inject-slowdown', '--inject-chat-break'], ['run', '--inject-slowdown'], ['outcomes'], ['outcomes', 'on'], ['chat-check'], ['chat-check', '--now', '--on'],
    ['measure'], ['measure', 'HEAD'], ['measure', C.toUpperCase()], ['measure', C, '--base'], ['measure', C, '--base', 'main'], ['measure', C, '--chat-only'], ['measure', C, '--personas', '--personas'], ['measure', C, B]]) {
    assert.throws(() => parseArgs(bad), UsageError, bad.join(' '));
  }
  assert.match(USAGE, /axion-evolve outcomes --on \| --off/);
  assert.match(USAGE, /axion-evolve chat-check --on \| --off \| --now/);
  assert.match(USAGE, /axion-evolve measure <cand> \[--base <sha>\] \[--personas\]/);
  assert.match(USAGE, /once --inject-slowdown/);
  assert.match(USAGE, /once --inject-chat-break/);
  const head = readFileSync(new URL('./cli.ts', import.meta.url), 'utf8').split('\nimport ')[0];
  for (const c of ['axion-evolve outcomes --on | --off', 'axion-evolve chat-check --on | --off | --now', 'axion-evolve measure <cand>', 'once --inject-slowdown']) assert.ok(head.includes(c), c);
});

test('step 6: outcomes --on|--off sets the switch and records it (a switch-on restarts the brake); chat-check --on|--off; an older image is refused (C6)', async () => {
  let s: Record<string, unknown> = { outcomeEnabled: false, chatCheckEnabled: false };
  const f = fakeFx({ config: () => ({ settings: s, revertRequests: [], queuedIdeas: 0 }) });
  const sets: unknown[] = [];
  const recs: unknown[] = [];
  (f.fx.missions as { settingsSet: unknown }).settingsSet = async (p: Record<string, unknown>) => { sets.push(p); s = { ...s, ...p }; };
  (f.fx as { appendOutcome: unknown }).appendOutcome = async (r: unknown) => { recs.push(r); };
  const out: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (x: string) => out.push(x), err: (x: string) => out.push(x), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['outcomes', '--on'], deps), 0);
  assert.equal(await main(['outcomes', '--off'], deps), 0);
  assert.equal(await main(['chat-check', '--on'], deps), 0);
  assert.deepEqual(sets, [{ outcomeEnabled: true }, { outcomeEnabled: false }, { chatCheckEnabled: true }]);
  assert.deepEqual(recs.map((r) => [(r as OutcomeRecord).kind, (r as OutcomeRecord).on]), [['switch', true], ['switch', false]]);
  assert.match(out.join('\n'), /the outcome check on in Settings › Evolution/);
  assert.match(out.join('\n'), /the daily chat check on in Settings › Evolution/);
  // an older image (its settings have no outcomeEnabled): nothing sent, nothing recorded
  s = { ideasEnabled: true };
  for (const a of [['outcomes', '--on'], ['chat-check', '--off'], ['chat-check', '--now']]) {
    assert.equal(await main(a, deps), 1, a.join(' '));
    assert.match(out.at(-1) ?? '', /older than step 6/);
  }
  assert.equal(sets.length, 3);
  assert.equal(recs.length, 2);
});

test('step 6 (S6-R11): once --inject-slowdown | --inject-chat-break are refused while the outcome check is off or unknown (chat-break also when the persona cap is used); no lock taken', async () => {
  const today = new Date(Date.parse('2026-11-27T12:00:00Z') - 60_000).toISOString();
  const used: OutcomeRecord[] = [1, 2, 3, 4].map((k) => ({ at: today, kind: 'change', commit: String(k).repeat(40), verdict: 'kept', personas: true }));
  for (const [settings, flag, records, why] of [
    [{ outcomeEnabled: false }, '--inject-slowdown', [], /the outcome check is off \(axion-evolve outcomes --on\)/],
    [null, '--inject-chat-break', [], /the live image has no outcome check/],
    [{ ideasEnabled: true }, '--inject-slowdown', [], /the live image has no outcome check/],
    [{ outcomeEnabled: true }, '--inject-chat-break', used, /persona A\/B runs of today are used up/],
  ] as [Record<string, unknown> | null, string, OutcomeRecord[], RegExp][]) {
    const f = fakeFx({ config: () => ({ settings, revertRequests: [], queuedIdeas: 0 }) });
    (f.fx as { readOutcomes: unknown }).readOutcomes = async () => records;
    (f.fx as unknown as { lockFree: boolean }).lockFree = true;
    let locked = 0;
    const lock = f.fx.lock.bind(f.fx);
    (f.fx as { lock: unknown }).lock = async () => { locked++; return lock(); };
    const out: string[] = [];
    const code = await main(['once', flag], { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (x: string) => out.push(x), err: (x: string) => out.push(x), effects: () => f.fx, noSignals: true });
    assert.equal(code, 1, `${flag} ${JSON.stringify(settings)}`);
    assert.match(out.join('\n'), why);
    assert.equal(locked, 0);
  }
});

test('step 6 (S6-P14): measure runs under runner.lock, prints the verdict JSON, records kind manual; never a revert or a mission write; busy lock → 4', async () => {
  const C = 'c'.repeat(40);
  const B = 'b'.repeat(40);
  const f = fakeFx();
  (f.fx as unknown as { lockFree: boolean }).lockFree = true;
  const recs: OutcomeRecord[] = [];
  const asked: unknown[] = [];
  const journeys = (['base', 'cand'] as const).flatMap((side) => [1, 2, 3].map((round) => ({ round, side, journey: 'overview', ok: true, readyMs: 1000 + round, failedRequests: 0, consoleErrors: [] })));
  Object.assign(f.fx, {
    async secrets() { return ['a-secret-value-of-24-chars']; },
    async guardState() { return { activeSha: C, previousSha: B }; },
    async readOutcomes() { return recs; },
    async appendOutcome(r: OutcomeRecord) { recs.push(r); },
    async guardMeasure(o: { base: string }) { asked.push(o); return { kind: 'ok', metrics: { v: 1, kind: 'ab', cand: C, base: o.base, order: [], journeys, chat: null, facts: null, seconds: 222 } }; },
  });
  const out: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (x: string) => out.push(x), err: (x: string) => out.push(x), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['measure', C], deps), 0);
  assert.deepEqual(asked, [{ cand: C, base: B }], 'the base defaults to the previous live commit');
  const line = JSON.parse(out.at(-1)!);
  assert.deepEqual([line.cand, line.base, line.verdict, line.personas, line.seconds], [C, B, 'kept', false, 222]);
  assert.deepEqual(recs.map((r) => [r.kind, r.commit, r.base, r.verdict]), [['manual', C, B, 'kept']]);
  // the A/A of S6-R13: --base <live> = <live>; --personas counts toward the cap and is refused once it is used up
  assert.equal(await main(['measure', C, '--base', C], deps), 0);
  assert.deepEqual(asked.at(-1), { cand: C, base: C });
  for (let k = 0; k < 4; k++) recs.push({ at: '2026-11-27T11:00:00.000Z', kind: 'manual', commit: C, verdict: 'kept', personas: true });
  assert.equal(await main(['measure', C, '--personas'], deps), 1);
  assert.match(out.at(-1) ?? '', /persona A\/B runs of today/);
  // the lock held (a change runs): busy
  (f.fx as unknown as { lockFree: boolean }).lockFree = false;
  assert.equal(await main(['measure', C], deps), 4);
});

// ---- step 9 (final review I1): axion-evolve outcome --now ----

const LIVE9 = 'c'.repeat(40);
const BASE9 = 'b'.repeat(40);
/** a world with M-9 live (deployed on BASE9 an hour ago, no outcome yet) and every effect the outcome check uses; `next`/`finish` throw */
function outcomeWorld(o: { settings?: Record<string, unknown> | null; measure?: (n: number) => unknown; outcomeLine?: boolean; paused?: string; quota?: { until: number; reason: string } } = {}) {
  const settings = o.settings === undefined ? { outcomeEnabled: true, paused: false } : o.settings;
  const f = fakeFx({ config: () => ({ settings, revertRequests: [], queuedIdeas: 0 }), quota: o.quota ?? null });
  (f.fx as unknown as { lockFree: boolean }).lockFree = true;
  if (o.paused) void f.fx.writePaused(o.paused);
  const now = Date.parse('2026-11-27T12:00:00Z');
  const wentAt = new Date(now - 3_600_000).toISOString();
  f.hist.push({ at: wentAt, event: 'deploy', mission: 'M-9', commit: LIVE9, base: BASE9, origin: 'owner' } as HistoryEntry,
    { at: wentAt, event: 'end', mission: 'M-9', outcome: 'live', commit: LIVE9 } as HistoryEntry);
  if (o.outcomeLine) f.hist.push({ at: wentAt, event: 'outcome', mission: 'M-9', commit: LIVE9, outcome: 'kept', reason: 'kept' } as HistoryEntry);
  const recs: OutcomeRecord[] = [];
  const calls: string[] = [];
  const journeys = (bad: boolean) => (['base', 'cand'] as const).flatMap((side) => [1, 2, 3].map((round) => ({ round, side, journey: 'overview',
    ok: !(bad && side === 'cand'), readyMs: 1000 + round, failedRequests: 0, consoleErrors: [] })));
  let measures = 0;
  Object.assign(f.fx, {
    async secrets() { return ['a-secret-value-of-24-chars']; },
    async guardState() { return { activeSha: LIVE9, previousSha: BASE9 }; },
    async lastWentLive() { return { at: wentAt, mission: 'M-9', commit: LIVE9 }; },
    async readOutcomes() { return recs; },
    async appendOutcome(r: OutcomeRecord) { recs.push(r); },
    async diff() { return { files: [{ path: 'web/src/x.ts' }] }; },
    async sleep() { calls.push('sleep'); },
    stopping: () => false,
    async guardMeasure(m: { cand: string; base: string }) {
      calls.push('measure');
      const a = o.measure?.(++measures);
      if (a) return a;
      return { kind: 'ok', metrics: { v: 1, kind: 'ab', cand: m.cand, base: m.base, order: [], journeys: journeys(false), chat: null, facts: null, seconds: 200 } };
    },
  });
  Object.assign(f.fx.missions, {
    async halted() { return { halted: false }; },
    async fileRevert() { calls.push('fileRevert'); return { id: 'M-70' }; },
    async recordOutcome() { calls.push('recordOutcome'); return { ok: true }; },
    async next() { calls.push('next'); throw new Error('outcome --now must never claim'); },
    async finish() { calls.push('finish'); throw new Error('outcome --now must never finish a mission'); },
    async settingsSet() { calls.push('settingsSet'); },
  });
  const out: string[] = [];
  const errs: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (x: string) => out.push(x), err: (x: string) => errs.push(x), effects: () => f.fx, noSignals: true };
  return { ...f, recs, calls, out, errs, deps, badJourneys: () => journeys(true) };
}
const outcomeLinesOf = (h: HistoryEntry[]) => h.filter((e) => e.event === 'outcome');
const noWorkLines = (h: HistoryEntry[]) => assert.deepEqual(h.filter((e) => ['claim', 'start', 'idea', 'bench', 'population'].includes(e.event as string)), []);

test('step 9: parseArgs outcome --now (nothing else); the usage text and the header name it', () => {
  assert.deepEqual(parseArgs(['outcome', '--now']), { cmd: 'outcome', now: true });
  for (const bad of [['outcome'], ['outcome', '--on'], ['outcome', '--now', 'x'], ['outcome', 'now']]) assert.throws(() => parseArgs(bad), UsageError, bad.join(' '));
  assert.match(USAGE, /axion-evolve outcome --now/);
  const head = readFileSync(new URL('./cli.ts', import.meta.url), 'utf8').split('\nimport ')[0];
  assert.ok(head.includes('axion-evolve outcome --now'));
});

test('step 9: outcome --now measures the pending live change (kept) under runner.lock, writes its outcome line, claims nothing', async () => {
  const w = outcomeWorld();
  let locked = 0;
  const lock = w.fx.lock.bind(w.fx);
  (w.fx as { lock: unknown }).lock = async () => { locked++; const r = await lock(); return r ? async () => { locked--; await r(); } : r; };
  assert.equal(await main(['outcome', '--now'], w.deps), 0, w.errs.join('\n'));
  assert.equal(locked, 0, 'the lock was taken and released');
  assert.deepEqual(JSON.parse(w.out.at(-1)!), { mission: 'M-9', outcome: 'kept' });
  assert.deepEqual(outcomeLinesOf(w.hist).map((e) => [e.mission, e.commit, e.outcome]), [['M-9', LIVE9, 'kept']]);
  assert.deepEqual(w.recs.filter((r) => r.kind === 'change').map((r) => [r.mission, r.verdict]), [['M-9', 'kept']]);
  assert.deepEqual(w.calls.filter((c) => c !== 'recordOutcome'), ['measure'], 'one measurement, no claim, no revert');
  noWorkLines(w.hist);
});

test('step 9: outcome --now with a reverted verdict files the revert as the tick would (and still claims it not)', async () => {
  const w = outcomeWorld();
  (w.fx as { guardMeasure: unknown }).guardMeasure = async (m: { cand: string; base: string }) => ({ kind: 'ok', metrics: { v: 1, kind: 'ab', cand: m.cand, base: m.base, order: [], journeys: w.badJourneys(), chat: null, facts: null, seconds: 200 } });
  assert.equal(await main(['outcome', '--now'], w.deps), 0, w.errs.join('\n'));
  assert.deepEqual(JSON.parse(w.out.at(-1)!), { mission: 'M-9', outcome: 'reverted', revert: 'M-70' });
  assert.deepEqual(outcomeLinesOf(w.hist).map((e) => [e.mission, e.outcome]), [['M-9', 'reverted'], ['M-9', 'revert_filed']]);
  assert.ok(w.calls.includes('fileRevert'));
  assert.equal(w.calls.includes('next'), false);
  noWorkLines(w.hist);
});

test('step 9: outcome --now with nothing pending prints {mission: null}, exit 0, measures nothing', async () => {
  const w = outcomeWorld({ outcomeLine: true });
  assert.equal(await main(['outcome', '--now'], w.deps), 0, w.errs.join('\n'));
  assert.deepEqual(JSON.parse(w.out.at(-1)!), { mission: null });
  assert.equal(w.calls.length, 0);
  assert.equal(outcomeLinesOf(w.hist).length, 1, 'no new line');
});

test('step 9: outcome --now while the runner lock is held: exit 4, nothing measured', async () => {
  const w = outcomeWorld();
  (w.fx as unknown as { lockFree: boolean }).lockFree = false;
  assert.equal(await main(['outcome', '--now'], w.deps), 4);
  assert.match(w.errs.at(-1)!, /runner lock is held/);
  assert.equal(w.calls.length, 0);
  assert.equal(outcomeLinesOf(w.hist).length, 0);
});

test('step 9: outcome --now measures while PAUSED: a busy Guard is waited through (PAUSED is no stop for it), the line is written', async () => {
  const w = outcomeWorld({ paused: 'paused by the owner at 2026-11-27T11:00:00.000Z: golive cccccccccccc', measure: (n) => (n === 1 ? { kind: 'busy' } : undefined) });
  assert.equal(await main(['outcome', '--now'], w.deps), 0, w.errs.join('\n'));
  assert.deepEqual(w.calls.filter((c) => c !== 'recordOutcome'), ['measure', 'sleep', 'measure'], 'asked again after the busy wait');
  assert.deepEqual(JSON.parse(w.out.at(-1)!), { mission: 'M-9', outcome: 'kept' });
  assert.notEqual(w.isPaused(), null, 'PAUSED is left as it was');
  noWorkLines(w.hist);
});

test('step 9: outcome --now with the outcome check off writes the tick\'s skipped line (switch off), exit 0', async () => {
  const w = outcomeWorld({ settings: { outcomeEnabled: false, paused: false } });
  assert.equal(await main(['outcome', '--now'], w.deps), 0, w.errs.join('\n'));
  assert.deepEqual(JSON.parse(w.out.at(-1)!), { mission: 'M-9', outcome: 'skipped' });
  const [line] = outcomeLinesOf(w.hist);
  assert.equal(line.outcome, 'skipped'); assert.match(line.reason ?? '', /off/);
  assert.equal(w.calls.includes('measure'), false);
  assert.equal(w.calls.includes('recordOutcome'), false, 'FW-a: the switch off is not written on the mission (as the tick)');
});

test('step 9: outcome --now refuses (exit 1, nothing written) on an image without the outcome check, under the Settings pause or a quota pause; a run halt is "not measured"', async () => {
  for (const [o, why] of [
    [{ settings: { ideasEnabled: true } }, /no outcome check/],
    [{ settings: { outcomeEnabled: true, paused: true, pauseReason: 'x' } }, /paused in Settings › Evolution/],
    [{ quota: { until: Date.parse('2026-11-27T15:00:00Z'), reason: 'usage limit' } }, /usage limit was reached/],
  ] as [Parameters<typeof outcomeWorld>[0], RegExp][]) {
    const w = outcomeWorld(o);
    assert.equal(await main(['outcome', '--now'], w.deps), 1, JSON.stringify(o));
    assert.match(w.errs.at(-1)!, why);
    assert.equal(outcomeLinesOf(w.hist).length, 0); assert.equal(w.calls.length, 0);
  }
  const h = outcomeWorld();
  (h.fx.missions as { halted: unknown }).halted = async () => ({ halted: true, reason: 'owner halt' });
  assert.equal(await main(['outcome', '--now'], h.deps), 1);
  assert.match(h.errs.at(-1)!, /M-9 was not measured/);
  assert.equal(outcomeLinesOf(h.hist).length, 0); assert.equal(h.calls.includes('measure'), false);
});

// ---- step 7 (Task 4b): axion-evolve population and self-improve --now ----

const BASE7 = 'b'.repeat(40);
const TASKS7 = { benchBase: BASE7, built: '2026-12-01T00:00:00.000Z', version: 2, dropTests: [], skipped: [],
  tasks: ['t1', 't2', 't3', 't4'].map((id, i) => ({ id, missions: [`M-${i + 1}`], request: `Rebuild ${id}.`, revertPatch: 'diff --git a/x b/x\n',
    judgeTests: [`web/scripts/api-${id}.mjs`], judgeFiles: { [`web/scripts/api-${id}.mjs`]: '// judge\n' }, hiddenTests: [], split: i < 3 ? 'train' : 'holdout' })) };
const SETTINGS7 = { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false, paused: false, pauseReason: null,
  updatedAt: '2026-11-27T00:00:00Z', updatedBy: 'u-1', selfImproveEnabled: true, benchCyclesPerDay: 1, lastRollbackAt: null };
const run7 = (id: string, v: number, state: string) => ({ id, strategyVersion: v, split: 'train', benchBase: BASE7, state, purpose: 'cycle', solved: 1, total: 3, engineerSeconds: 60,
  startedAt: '2026-11-27T08:00:00.000Z', endedAt: '2026-11-27T08:10:00.000Z', results: [] });

function popFx(o: { population?: boolean; history?: HistoryEntry[]; settings?: Record<string, unknown>; screening?: boolean } = {}) {
  const f = fakeFx({ config: () => ({ settings: { ...SETTINGS7, ...(o.settings ?? {}) }, revertRequests: [], queuedIdeas: 0, ...(o.population === false ? {} : { population: true }),
    ...(o.screening ? { screening: true } : {}) }) });
  const calls: string[] = [];
  for (const e of o.history ?? []) f.hist.push(e);
  Object.assign(f.fx.missions, {
    async benchMargin() { calls.push('benchMargin'); return { margin: 3, flips: 2 }; },
    async populationList() {
      calls.push('populationList');
      return [
        // v2: two runs (mean 2.5 of 3) and a re-judge; v5: an older row (no runs, no mean: its first run over 1 run)
        { version: 2, inPool: true, joinedAt: '2026-11-20T10:00:00.000Z', leftAt: null, leftReason: null, fitness: 2 / 3, novelty: 0.4216, trainSolved: 2, trainTotal: 3, engineerSeconds: 120,
          runs: 2, meanSolved: 2.5, rejudgedAt: '2026-11-25T10:00:00.000Z', rejudgeReason: `re-judged: refused: mean ${'x'.repeat(200)}` },
        { version: 5, inPool: true, joinedAt: '2026-11-26T10:00:00.000Z', leftAt: null, leftReason: null, fitness: 1 / 3, novelty: 0.9, trainSolved: 1, trainTotal: 3, engineerSeconds: 90,
          runs: null, meanSolved: null, rejudgedAt: null, rejudgeReason: null },
        { version: 4, inPool: false, joinedAt: '2026-11-21T10:00:00.000Z', leftAt: '2026-11-26T10:00:00.000Z', leftReason: 'left', fitness: 0, novelty: 0.5, trainSolved: 0, trainTotal: 3, engineerSeconds: 30,
          runs: 1, meanSolved: 0, rejudgedAt: null, rejudgeReason: null },
      ];
    },
    async benchUsage() { calls.push('benchUsage'); return { weekSeconds: 0, oneOffSeconds: 0, rejudgeSeconds: 1350 }; },
    async strategyActive() { return { version: 2, engineerGuidance: 'g', ideaGuidance: 'i' }; },
    async strategyList() { calls.push('strategyList'); return [6, 5, 4, 3, 2, 1].map((version) => ({ version, engineerGuidance: 'g', ideaGuidance: 'i', state: version === 2 ? 'active' : 'refused' })); },
    async benchResults(q: { strategyVersion: number }) {
      calls.push(`benchResults:v${q.strategyVersion}`);
      // v2, v4, v5 have done runs; v6 a raced-out run (archive too); v3 and v1 none on this base
      return q.strategyVersion === 6 ? [run7('b20261127080000-aaaaaa', 6, 'raced-out')] : [2, 4, 5].includes(q.strategyVersion) ? [run7(`b20261127080000-${q.strategyVersion}aaaaa`, q.strategyVersion, 'done')] : [];
    },
  });
  Object.assign(f.fx, { async benchTasks() { return TASKS7; }, async secrets() { return ['a-secret-of-twelve-chars']; } });
  return { ...f, calls };
}

test('step 12 (S12-R5): population prints the task set version: v3 for a v3 set, v2 for a v2 set', async () => {
  for (const version of [3, 2]) {
    const f = popFx();
    Object.assign(f.fx, { async benchTasks() { return { ...TASKS7, version }; } });
    const out: string[] = [];
    const err: string[] = [];
    assert.equal(await main(['population'], { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => err.push(s), effects: () => f.fx, noSignals: true }), 0, err.join('\n'));
    assert.ok(out.join('\n').includes(`bench base: ${BASE7} (task set v${version}, built 2026-12-01T00:00:00.000Z; 3 train tasks)`), out.join('\n'));
  }
});

test('final fix wave M1: population on an unusable task set prints only the fixed text (exit 1), never the parse or read error', async () => {
  const PLANTED = 't9933';
  // the parser's own message names the planted task (so the test is not vacuous)
  const bad = { ...TASKS7, tasks: [{ ...TASKS7.tasks[0], id: PLANTED, request: '' }] };
  assert.throws(() => parseTaskSet(bad), new RegExp(PLANTED));
  const torn = popFx();
  Object.assign(torn.fx, { async benchTasks() { throw new Error(`Unexpected token in "{${PLANTED}" is not valid JSON`); } });
  for (const [what, f] of [['unusable', (() => { const u = popFx(); Object.assign(u.fx, { async benchTasks() { return bad; } }); return u; })()], ['unreadable', torn]] as const) {
    const out: string[] = [];
    const err: string[] = [];
    assert.equal(await main(['population'], { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => err.push(s), effects: () => f.fx, noSignals: true }), 1, what);
    assert.deepEqual([out, err], [[], [`axion-evolve population: ${TASK_SET_UNUSABLE}`]], what);
    assert.ok(!f.calls.includes('populationList'), 'nothing else is read');
  }
});

test('step 7: parseArgs population and self-improve --now', () => {
  assert.deepEqual(parseArgs(['population']), { cmd: 'population' });
  assert.deepEqual(parseArgs(['self-improve', '--now']), { cmd: 'self-improve', now: true });
  assert.deepEqual(parseArgs(['self-improve', '--on']), { cmd: 'self-improve', on: true });
  for (const bad of [['population', 'x'], ['self-improve', '--now', '--on'], ['self-improve']]) assert.throws(() => parseArgs(bad), UsageError, bad.join(' '));
  assert.match(USAGE, /axion-evolve population/);
  assert.match(USAGE, /self-improve --now/);
});

test("population prints each member's mean over its runs (an older row: its first run over 1 run), the judge line and the re-judge minutes", async () => {
  const draw: HistoryEntry = { at: '2026-11-27T09:00:00.000Z', event: 'self-improve', cycle: 's20261127090000', outcome: 'refused',
    selection: { versions: [2, 5], weights: [0.62, 0.38], seed: 's20261127090000', chosen: 5 } };
  const f = popFx({ history: [{ at: '2026-11-26T09:00:00.000Z', event: 'self-improve', cycle: 's20261126090000', outcome: 'refused', selection: { versions: [2], weights: [1], seed: 's20261126090000', chosen: 2 } }, draw] });
  const out: string[] = [];
  const err: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => err.push(s), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['population'], deps), 0, err.join('\n'));
  const text = out.join('\n');
  assert.match(text, new RegExp(`bench base: ${BASE7}`));
  const [go, c2, p2, p3] = [barText(SEQUENTIAL.go), barText(SEQUENTIAL.continue2), barText(SEQUENTIAL.pass2), barText(SEQUENTIAL.pass3)];
  assert.ok(text.split('\n').includes(`judge: sequential (${go} to continue after run 1; ${p2} passes after run 2, under ${c2} refused; ${p3} passes after run 3); M 3 recorded (A/A flips 2), no longer decides`), text);
  assert.ok(!/^margin:/m.test(text), 'the old margin line is gone');
  assert.match(text, /pool \(2 of 5\):/);
  // the stored reason already starts with "re-judged: " (rejudge.ts): printed once, never "re-judged: re-judged: "
  assert.match(text, /^ {2}v2 \(active\) {2}mean 2\.5\/3 over 2 runs {2}novelty 0\.42 {2}joined 2026-11-20T10:00:00\.000Z {2}re-judged: refused: mean x+$/m);
  assert.ok(!/re-judged: re-judged/.test(text), text);
  const rj = / {2}(re-judged: .*)$/m.exec(text)![1]!;
  assert.ok(rj.length <= 120, `the reason is cut to 120 characters (${rj.length})`);
  assert.match(text, /^ {2}v5 {2}mean 1\.0\/3 over 1 run {2}novelty 0\.90 {2}joined 2026-11-26T10:00:00\.000Z$/m);
  assert.ok(!/over 1 runs/.test(text) && !/v5 .*re-judged/.test(text));
  assert.match(text, /^re-judge: 22\.5 of 320 engineer-minutes used on this base$/m);
  assert.ok(!/v4 .*fitness/.test(text), 'a member that left is not in the pool list');
  assert.match(text, /archive: 4 strategies with a train run on this base/);
  assert.match(text, /last draw: 2026-11-27T09:00:00\.000Z \(cycle s20261127090000, seed s20261127090000\): v5 chosen; weights v2 0\.62, v5 0\.38/);
  // an older live image (no population: true in config): refused, no population command sent
  const g = popFx({ population: false });
  assert.equal(await main(['population'], { ...deps, effects: () => g.fx }), 1);
  assert.match(err.at(-1)!, /older than step 7/);
  assert.deepEqual(g.calls, []);
  // M not set yet: the judge line says so
  const u = popFx();
  (u.fx.missions as unknown as { benchMargin: () => Promise<unknown> }).benchMargin = async () => ({ margin: null, flips: 0 });
  const out2: string[] = [];
  assert.equal(await main(['population'], { ...deps, out: (s: string) => out2.push(s), effects: () => u.fx }), 0);
  assert.ok(out2.join('\n').split('\n').some((l) => l.endsWith(`${p3} passes after run 3); M not set yet (the one-off work is not done), no longer decides`)), out2.join('\n'));
  assert.match(USAGE, /axion-evolve population .*mean.*runs/i);
});

// ---- step 13 (Task 4, S13-R2): the population line of the screening (synthetic reserve ids t501..t534) ----

const RBASE13 = `5630c7c9dd89${'a'.repeat(28)}`;
const RESERVE13 = { ...TASKS7, version: 3, benchBase: RBASE13, tasks: Array.from({ length: 34 }, (_, i) => `t${501 + i}`).map((id) => ({ ...TASKS7.tasks[0], id,
  judgeTests: [`web/scripts/api-${id}.mjs`], judgeFiles: { [`web/scripts/api-${id}.mjs`]: '// judge\n' }, split: 'train' })) };
/** a v3 set (its old sets beside it), the reserve on RBASE13, an image with screening: true, and bench-task-counts' answer */
function screenFx(counts: () => unknown, o: { screening?: boolean } = {}) {
  const f = popFx({ screening: o.screening ?? true });
  Object.assign(f.fx, {
    async benchTasks() { return { ...TASKS7, version: 3 }; },
    async benchTasksOld(k: number) { return k === 1 ? { ...TASKS7, version: undefined } : { ...TASKS7, version: 2 }; },
    async benchReserve() { return RESERVE13; },
    async benchReserveOld() { return null; },
  });
  Object.assign(f.fx.missions, { async benchTaskCounts(q: { benchBase: string; purpose: string }) { f.calls.push(`benchTaskCounts:${q.benchBase.slice(0, 12)}:${q.purpose}`); return counts(); } });
  return f;
}

test('step 13 (S13-R2): population prints the screening line while screening is open (k of n × 3, m = round(seconds / 60)); none when done, off or unreadable', async () => {
  const run = async (f: ReturnType<typeof popFx>) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(['population'], { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => err.push(s), effects: () => f.fx, noSignals: true });
    return { code, lines: out.join('\n').split('\n'), err };
  };
  // t501 has 4 results (counts 3), t502 has 2: k = 5; 1049 seconds → 17 minutes
  const open = screenFx(() => ({ tasks: [{ taskId: 't501', solved: 1, of: 4 }, { taskId: 't502', solved: 0, of: 2 }], seconds: 1049 }));
  const r = await run(open);
  assert.equal(r.code, 0, r.err.join('\n'));
  const at = r.lines.indexOf('screening: 5 of 102 task results on 5630c7c9dd89 (17 of 200 engineer-minutes)');
  assert.ok(at > 0, r.lines.join('\n'));
  assert.match(r.lines[at - 1], /^re-judge: /, 'right after the re-judge line');
  assert.ok(open.calls.includes('benchTaskCounts:5630c7c9dd89:screen'));
  assert.ok(!r.lines.join('\n').includes('t50'), 'no reserve id printed');
  // done (the cap used), off (no flag) and an unreadable count: no screening line, the rest prints as before
  const done = screenFx(() => ({ tasks: [], seconds: 12_000 }));
  const off = screenFx(() => ({ tasks: [], seconds: 0 }), { screening: false });
  const bad = screenFx(() => { throw new Error('bench-task-counts failed: t517'); });
  for (const [name, f] of [['done', done], ['off', off], ['unreadable', bad]] as const) {
    const x = await run(f);
    assert.equal(x.code, 0, name);
    assert.ok(!x.lines.some((l) => l.startsWith('screening')), `${name}: ${x.lines.join('\n')}`);
    assert.ok(x.lines.some((l) => l.startsWith('re-judge: ')), name);
    assert.ok(!JSON.stringify([x.lines, x.err]).includes('t517'), name);
  }
  assert.ok(!off.calls.some((c) => c.startsWith('benchTaskCounts')), 'off: no count read');
});

test('step 15 (fix round 1, M3): population passes the config\'s steps and prints one step screening line (counts only); it writes nothing', async () => {
  const f = screenFx(() => ({ tasks: [], seconds: 0 }));
  const cfg0 = f.fx.missions.config.bind(f.fx.missions);
  const events: unknown[] = [];
  const rules = { schema: 1, pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: RBASE13, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: '0'.repeat(64), poolCount: 26 },
    screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
    select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 }, calibration: { trainRuns: 16 }, reviews: { perDay: 3 } };
  Object.assign(f.fx.missions, {
    async config() { return { ...(await cfg0()), steps: true }; },
    // empty pins: the installed tree never matches, so the state is a refusal (and population must not write its event)
    async stepState() { return { step: { number: 915, state: 'frozen', title: 'S', goal: 'G', designMd: null, designState: 'published', golive: null }, rules: { version: 1, rules, sha256: 'a'.repeat(64), codePins: {} }, requests: [] }; },
    async stepEvent(e: unknown) { events.push(e); return { ok: true }; },
  });
  const out: string[] = [];
  const err: string[] = [];
  assert.equal(await main(['population'], { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => err.push(s), effects: () => f.fx, noSignals: true }), 0, err.join('\n'));
  const lines = out.join('\n').split('\n').filter((l) => l.startsWith('screening'));
  // the hash of these rules is not 'a' x 64: refused before anything is counted
  assert.deepEqual(lines, ['screening: step 915 on 5630c7c9dd89: refused (rules)']);
  assert.deepEqual(events, []);
});

test('S7-R22: self-improve --clear-courtesy writes one population/courtesy-cleared line (no quota text) and ends the courtesy', async () => {
  assert.deepEqual(parseArgs(['self-improve', '--clear-courtesy']), { cmd: 'self-improve', clearCourtesy: true });
  assert.throws(() => parseArgs(['self-improve', '--clear-courtesy', '--now']), UsageError);
  assert.match(USAGE, /self-improve --clear-courtesy/);
  const T = Date.parse('2026-11-27T01:00:00Z'); // the fake stamps every appended line 2026-11-27T00:00:00Z
  const quota: HistoryEntry = { at: '2026-11-26T23:00:00.000Z', event: 'idea', outcome: 'quota', reason: "Claude 1's usage limit was reached" };
  const f = popFx({ history: [quota] });
  const out: string[] = [];
  const err: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => err.push(s), effects: () => f.fx, noSignals: true };
  assert.ok(courtesyOf(f.hist, T), 'the courtesy holds before');
  assert.equal(await main(['self-improve', '--clear-courtesy'], deps), 0);
  assert.equal(f.hist.length, 2);
  const line = f.hist[1];
  assert.equal(line.event, 'population');
  assert.equal(line.outcome, 'courtesy-cleared');
  assert.ok(!isQuotaError(String(line.reason)) && !/usage limit was reached/i.test(String(line.reason)), String(line.reason));
  assert.deepEqual(f.calls, [], 'no mission CLI call');
  assert.match(out.at(-1)!, /ended the quota courtesy early/);
  assert.equal(courtesyOf(f.hist, T), null, 'the courtesy is over');
});

test('step 7: self-improve --now refuses when self-improvement is off or absent with the reason; nothing runs (step 9: the day cap is the tick\'s, selfimprove.test.ts)', async () => {
  const f = popFx({ settings: { benchCyclesPerDay: undefined } });
  (f.fx as unknown as { lockFree: boolean }).lockFree = true;
  const out: string[] = [];
  const err: string[] = [];
  const deps = { env: { AXION_GUARD_ROOT: '/nonexistent-root' }, out: (s: string) => out.push(s), err: (s: string) => err.push(s), effects: () => f.fx, noSignals: true };
  assert.equal(await main(['self-improve', '--now'], deps), 1);
  assert.match(err.at(-1)!, /refused: benchCyclesPerDay is missing or not a usable number in the settings \(an older live image\?\); no cycle runs/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.hist.length, 0, 'no history line');
  const off = popFx({ settings: { selfImproveEnabled: false } });
  (off.fx as unknown as { lockFree: boolean }).lockFree = true;
  assert.equal(await main(['self-improve', '--now'], { ...deps, effects: () => off.fx }), 1);
  assert.match(err.at(-1)!, /refused: self-improvement is off/);
  // the lock held: busy
  const busy = popFx();
  assert.equal(await main(['self-improve', '--now'], { ...deps, effects: () => busy.fx }), 4);
});
