// axion-evolve's command line (cli.ts): argument parsing, exit codes, and the file-only commands against fake effects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { main, onceCode, parseArgs, UsageError } from './cli.ts';
import type { HistoryEntry, RunnerEffects } from './loop.ts';
import { SEED_STRATEGY } from './strategy.ts';
import { HOST_LIMITS } from './limits.ts';

test('parseArgs: the commands; run takes nothing (never --inject-failure); once takes only --inject-failure', () => {
  assert.deepEqual(parseArgs(['run']), { cmd: 'run' });
  assert.deepEqual(parseArgs(['once']), { cmd: 'once', inject: false });
  assert.deepEqual(parseArgs(['once', '--inject-failure']), { cmd: 'once', inject: true });
  assert.deepEqual(parseArgs(['once', '--inject-vacuous']), { cmd: 'once', inject: false, vacuous: true });
  assert.deepEqual(parseArgs(['approve', 'M-12']), { cmd: 'approve', mission: 'M-12' });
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
    (f.fx as { lockFree: boolean }).lockFree = true;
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
