// Evolution step 15 (S15-R1, R3, R7, ruling R6, R9): the step tick against a fake mission CLI (every call recorded) and fake step functions.
// Fixtures are synthetic (9xx ids and missions); nothing real is named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { F5_REFRESH_MS, STALE_CLAIM_MS, STEP_TICK_QUIET_MS, TICK_REASONS, stepTick, stepTickKnown } from './tick.ts';
import type { StepTickDeps } from './tick.ts';
import { PINNED, rulesSha256 } from './rules.ts';
import type { RunnerEffects } from '../loop.ts';

const BASE = 'a'.repeat(40), SHA_B = 'b'.repeat(40), SHA_C = 'c'.repeat(40);
const T0 = Date.parse('2026-12-10T12:00:00.000Z');
const iso = (t: number) => new Date(t).toISOString();
const task = (id: string, split: string, mission: string) => ({ id, split, missions: [mission], request: 'r', revertPatch: 'p', judgeTests: [], judgeFiles: {}, hiddenTests: [] });
const POOL = ['t903', 't904'];
const RULES = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] },
    poolSha256: createHash('sha256').update(POOL.join('\n')).digest('hex'), poolCount: POOL.length },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 3 },
};

type Req = { id: string; fn: string; params: Record<string, unknown>; requestedBy: string; at: string };
type Step = { number: number; state: string; title: string; goal: string; designMd: string | null; designState: string; golive: { gitDir: string; incomingRef: string } | null };

function setup(o: { steps?: boolean; step?: Partial<Step> | null; requests?: Req[]; claimed?: { id: string; fn: string; claimedAt: string }[]; exit?: number | 'throws'; claimRefused?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'step-tick-test-'));
  const root = join(dir, 'tree');
  const bench = join(root, 'evolve', 'bench');
  mkdirSync(bench, { recursive: true });
  writeFileSync(join(bench, 'reserve.json'), JSON.stringify({ benchBase: BASE, version: 4, tasks: [task('t901', 'train', 'M-9001'), task('t903', 'train', 'M-9003'), task('t904', 'train', 'M-9004')] }));
  writeFileSync(join(bench, 'tasks.json'), JSON.stringify({ benchBase: BASE, version: 5, tasks: [task('t901', 'train', 'M-9001')] }));
  PINNED.forEach((p, i) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), `// synthetic ${i}\n`); });
  const stepsDir = join(dir, 'steps');
  mkdirSync(stepsDir);
  let now = T0;
  const calls: { cmd: string; arg?: unknown }[] = [];
  const logs: string[] = [];
  const ran: { fn: string; args: string[] }[] = [];
  const world = {
    steps: o.steps ?? true,
    step: o.step === null ? null : { number: 915, state: 'frozen', title: 'A step', goal: 'A goal', designMd: '# Design', designState: 'published', golive: null, ...(o.step ?? {}) } as Step | null,
    requests: [...(o.requests ?? [])], claimed: [...(o.claimed ?? [])],
    exit: o.exit ?? 0, claimRefused: o.claimRefused ?? false, stateThrows: false,
  };
  const fx = {
    now: () => now,
    log: (s: string) => { logs.push(s); },
    missions: {
      async config() { calls.push({ cmd: 'config' }); return { settings: null, revertRequests: [], queuedIdeas: 0, ...(world.steps ? { steps: true } : {}) }; },
      async stepState() {
        calls.push({ cmd: 'stepState' });
        if (world.stateThrows) throw new Error('evolve-missions step-state: failed (exit 1 ["error"])');
        return { step: world.step, rules: null, requests: world.requests.map((r) => ({ ...r })), claimed: world.claimed.map((c) => ({ ...c })) };
      },
      async stepPublish(b: unknown) { calls.push({ cmd: 'stepPublish', arg: b }); if (world.step) world.step.designState = 'published'; return { ok: true as const }; },
      async stepRequest(b: { id: string; state: string; reason?: string }) {
        calls.push({ cmd: 'stepRequest', arg: b });
        const i = world.requests.findIndex((r) => r.id === b.id);
        if (b.state === 'claimed') {
          if (world.claimRefused || i < 0) return { ok: false as const, refusal: { error: 'bad_transition' } };
          const [r] = world.requests.splice(i, 1);
          world.claimed.push({ id: r.id, fn: r.fn, claimedAt: iso(now) });
          return { ok: true as const, id: r.id, state: 'claimed', fn: r.fn, params: r.params, requestedBy: r.requestedBy };
        }
        if (i >= 0) world.requests.splice(i, 1);
        world.claimed = world.claimed.filter((c) => c.id !== b.id);
        return { ok: true as const, id: b.id, state: b.state, fn: 'F5', params: {}, requestedBy: 'u-owner' };
      },
      async stepFreeze(b: { rules: unknown }) { calls.push({ cmd: 'stepFreeze', arg: b }); return { ok: true as const, version: 1, sha256: rulesSha256(b.rules as never), previous: null }; },
      async stepEvent(b: unknown) { calls.push({ cmd: 'stepEvent', arg: b }); return { ok: true as const }; },
    },
  } as unknown as RunnerEffects;
  const fake = (fn: string) => async (_fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> => {
    ran.push({ fn, args });
    out('a function output line that names t901'); err('an error line that names t901');
    if (world.exit === 'throws') throw new Error('a failure that names t901');
    return world.exit;
  };
  const deps: StepTickDeps = { steps: o.steps === undefined ? true : o.steps, root, stepsDir, fns: { F3: fake('F3'), F4: fake('F4'), F5: fake('F5'), F6: fake('F6') } };
  const cmds = () => calls.map((c) => c.cmd);
  const reqCalls = () => calls.filter((c) => c.cmd === 'stepRequest').map((c) => c.arg as { id: string; state: string; reason?: string });
  return {
    dir, root, stepsDir, calls, cmds, reqCalls, logs, ran, world, fx, deps,
    tick: (d: Partial<StepTickDeps> = {}) => stepTick(fx, { ...deps, ...d }),
    advance: (ms: number) => { now += ms; },
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}
const req = (id: string, fn: string, params: Record<string, unknown> = {}, at = '2026-12-10T11:00:00.000Z'): Req => ({ id, fn, params, requestedBy: 'u-owner', at });
/** no 9xx id, mission or check name in any log line, request reason or call argument */
const clean = (t: ReturnType<typeof setup>) => {
  const all = JSON.stringify([t.logs, t.calls.filter((c) => c.cmd !== 'stepFreeze')]);
  assert.ok(!/t90\d|M-900\d/.test(all), all.slice(0, 400));
};

test('without steps: true the tick is none and asks the mission CLI nothing; read from config, only the config call', async () => {
  const t = setup({ steps: false, requests: [req('q1', 'F5')], step: { designState: 'pending-scrub' } });
  try {
    assert.equal(await t.tick(), 'none');
    assert.deepEqual(t.calls, []);
    assert.equal(await t.tick({ steps: undefined }), 'none');
    assert.deepEqual(t.cmds(), ['config'], 'the flag read from config; no step call');
    assert.deepEqual(t.ran, []);
  } finally { t.done(); }
});

test('no step: none; an unreadable step state: none, with one fixed log line a day and no text of the error', async () => {
  const t = setup({ step: null });
  try {
    assert.equal(await t.tick(), 'none');
    const u = setup();
    try {
      u.world.stateThrows = true;
      assert.equal(await u.tick(), 'none');
      u.advance(STEP_TICK_QUIET_MS);
      assert.equal(await u.tick(), 'none');
      assert.equal(u.logs.length, 1);
      assert.ok(!/exit 1|error/.test(u.logs[0]), u.logs[0]);
    } finally { u.done(); }
  } finally { t.done(); }
});

test('a pending draft is published scrubbed (design, title and goal), and nothing else is done in that tick', async () => {
  const t = setup({ step: { designState: 'pending-scrub', designMd: '# Design\nIt names t901 and M-9001.', title: 'About t903', goal: 'Keep M-9004 out' }, requests: [req('q1', 'F5')] });
  try {
    assert.equal(await t.tick(), 'published');
    const p = t.calls.find((c) => c.cmd === 'stepPublish')!.arg as Record<string, unknown>;
    assert.deepEqual(p, { number: 915, designMd: '# Design\nIt names [task] and [task].', title: 'About [task]', goal: 'Keep [task] out' });
    assert.deepEqual(t.reqCalls(), [], 'the request waits for the next tick');
    assert.deepEqual(t.ran, []);
    assert.equal(await t.tick(), 'served', 'the next tick serves the request');
    assert.deepEqual(t.ran.map((r) => r.fn), ['F5']);
    clean(t);
  } finally { t.done(); }
});

test('a draft whose scrubber cannot be built is not published (fail closed); the requests are still served', async () => {
  const t = setup({ step: { designState: 'pending-scrub', designMd: '# Design' }, requests: [req('q1', 'F5')] });
  try {
    mkdirSync(join(t.stepsDir, '915'));
    writeFileSync(join(t.stepsDir, '915', 'qualified.json'), '{ broken');
    assert.equal(await t.tick(), 'served');
    assert.ok(!t.cmds().includes('stepPublish'));
    assert.deepEqual(t.ran.map((r) => r.fn), ['F5']);
    assert.equal(t.logs.filter((l) => /not published/.test(l)).length, 1);
  } finally { t.done(); }
});

test('hostile request parameters (stored by an older route) are refused with a fixed reason, unclaimed, and nothing runs', async () => {
  const hostile: Req[] = [
    req('h1', 'F3', { base: '/etc/passwd', n: 16 }), req('h2', 'F3', { base: `${BASE}; rm -rf /`, n: 16 }), req('h3', 'F3', { base: BASE, n: -1 }),
    req('h4', 'F3', { base: BASE, n: '16' }), req('h5', 'F4', { model: true, from: 'x'.repeat(2_000_000), to: SHA_B }), req('h6', 'F5', { fn: 'F9' }),
    req('h7', 'F5', { extra: 1 }), req('h8', 'F4', { model: 'yes' }), req('h9', 'F6', { fn: 'F3', base: BASE, n: 16 }), req('h10', 'F1', { rules: { schema: 1 } }),
    req('h11', 'F4', { from: SHA_B, model: false }), req('h12', 'F3', { base: BASE, n: 99 }),
  ];
  const t = setup({ requests: hostile });
  try {
    for (let i = 0; i < hostile.length; i++) assert.equal(await t.tick(), 'served');
    assert.deepEqual(t.reqCalls(), hostile.map((h) => ({ id: h.id, state: 'refused', reason: TICK_REASONS.invalid })));
    assert.deepEqual(t.ran, []);
    assert.ok(!t.cmds().includes('stepFreeze'));
    assert.ok(TICK_REASONS.invalid.length <= 300 && !/\$|;|\//.test(TICK_REASONS.invalid));
    clean(t);
  } finally { t.done(); }
});

test('an F2 request is refused: F2 runs from the command line only; nothing runs', async () => {
  const t = setup({ requests: [req('q2', 'F2', {})] });
  try {
    assert.equal(await t.tick(), 'served');
    assert.deepEqual(t.reqCalls(), [{ id: 'q2', state: 'refused', reason: 'F2 runs from the command line only' }]);
    assert.deepEqual(t.ran, []);
  } finally { t.done(); }
});

test('a valid request is claimed, run with in-process arguments built from its parsed parameters, then marked done; the oldest goes first', async () => {
  const t = setup({ requests: [req('q3', 'F3', { base: BASE, n: 16 }), req('q4', 'F4', { from: SHA_B, to: SHA_C, model: true }), req('q5', 'F4', { model: false }), req('q6', 'F6'), req('q7', 'F5')] });
  try {
    assert.equal(await t.tick(), 'served');
    assert.deepEqual(t.reqCalls(), [{ id: 'q3', state: 'claimed' }, { id: 'q3', state: 'done' }]);
    for (let i = 0; i < 4; i++) assert.equal(await t.tick(), 'served');
    assert.deepEqual(t.ran, [
      { fn: 'F3', args: ['--base', BASE, '--n', '16'] }, { fn: 'F4', args: ['--from', SHA_B, '--to', SHA_C, '--model'] }, { fn: 'F4', args: [] }, { fn: 'F6', args: [] }, { fn: 'F5', args: [] },
    ]);
    assert.deepEqual(t.reqCalls().filter((r) => r.state !== 'claimed').map((r) => [r.id, r.state]), [['q3', 'done'], ['q4', 'done'], ['q5', 'done'], ['q6', 'done'], ['q7', 'done']]);
    assert.equal(await t.tick(), 'none', 'nothing left');
    clean(t);
  } finally { t.done(); }
});

test('a function that refuses (exit 1), rejects its arguments (exit 2) or throws marks the request refused with a fixed reason (no output or error text)', async () => {
  for (const exit of [1, 2, 'throws'] as const) {
    const t = setup({ requests: [req('q8', 'F6')], exit });
    try {
      assert.equal(await t.tick(), 'served');
      const last = t.reqCalls().at(-1)!;
      assert.deepEqual([last.id, last.state], ['q8', 'refused']);
      assert.equal(last.reason, exit === 1 ? TICK_REASONS.refused('F6') : exit === 2 ? TICK_REASONS.usage('F6') : TICK_REASONS.threw('F6'));
      clean(t);
    } finally { t.done(); }
  }
});

test('a claim that is refused (another runner moved it) runs nothing', async () => {
  const t = setup({ requests: [req('q9', 'F5')], claimRefused: true });
  try {
    assert.equal(await t.tick(), 'served');
    assert.deepEqual(t.reqCalls(), [{ id: 'q9', state: 'claimed' }]);
    assert.deepEqual(t.ran, []);
  } finally { t.done(); }
});

test('ruling R6: an F1 request is frozen with the pool and the pins of the installed tree, by the requesting owner; a pool that differs is refused', async () => {
  const t = setup({ requests: [req('f1', 'F1', { rules: RULES })] });
  try {
    assert.equal(await t.tick(), 'served');
    const f = t.calls.find((c) => c.cmd === 'stepFreeze')!.arg as { number: number; rules: unknown; codePins: Record<string, string>; by: string };
    assert.equal(f.number, 915);
    assert.deepEqual(f.rules, RULES);
    assert.equal(f.by, 'u-owner');
    assert.deepEqual(Object.keys(f.codePins).sort(), [...PINNED].sort());
    assert.deepEqual(t.reqCalls(), [{ id: 'f1', state: 'claimed' }, { id: 'f1', state: 'done' }]);
  } finally { t.done(); }
  const u = setup({ requests: [req('f2', 'F1', { rules: { ...RULES, pool: { ...RULES.pool, poolCount: 3 } } })] });
  try {
    assert.equal(await u.tick(), 'served');
    assert.ok(!u.cmds().includes('stepFreeze'));
    assert.deepEqual(u.reqCalls().at(-1), { id: 'f2', state: 'refused', reason: TICK_REASONS.poolDiffers });
    clean(u);
  } finally { u.done(); }
});

test('ruling R9: a request claimed more than an hour ago is refused (the runner restarted while serving it); one claimed 59 minutes ago is left', async () => {
  const t = setup({ claimed: [{ id: 'c1', fn: 'F4', claimedAt: iso(T0 - 61 * 60_000) }, { id: 'c2', fn: 'F3', claimedAt: iso(T0 - 59 * 60_000) }] });
  try {
    assert.equal(STALE_CLAIM_MS, 3_600_000);
    await t.tick();
    assert.deepEqual(t.reqCalls(), [{ id: 'c1', state: 'refused', reason: 'the runner restarted while serving it' }]);
    t.advance(2 * 60_000 + STEP_TICK_QUIET_MS);
    await t.tick();
    assert.deepEqual(t.reqCalls().at(-1), { id: 'c2', state: 'refused', reason: 'the runner restarted while serving it' }, 'over the hour now');
  } finally { t.done(); }
});

test('F5 refreshes the go-live line at most once per 10 minutes while the step has golive; without golive it never runs', async () => {
  const t = setup({ step: { golive: { gitDir: '/w/s915/.git', incomingRef: 'evolve-step915' } } });
  try {
    assert.equal(F5_REFRESH_MS, 600_000);
    assert.equal(await t.tick(), 'served');
    assert.deepEqual(t.ran, [{ fn: 'F5', args: [] }]);
    for (const ms of [30_000, 4 * 60_000, 5 * 60_000]) {
      t.advance(ms);
      assert.equal(await t.tick(), 'none');
    }
    assert.equal(t.ran.length, 1, 'not again within 10 minutes');
    t.advance(30_000);
    assert.equal(await t.tick(), 'served');
    assert.equal(t.ran.length, 2, 'again at 10 minutes');
    // a failing F5 is not run again at once either
    t.world.exit = 1;
    t.advance(F5_REFRESH_MS);
    assert.equal(await t.tick(), 'served');
    t.advance(30_000);
    assert.equal(await t.tick(), 'none');
    assert.equal(t.ran.length, 3);
    assert.ok(!t.cmds().includes('stepRequest'), 'a refresh is no request');
  } finally { t.done(); }
  const u = setup();
  try {
    assert.equal(await u.tick(), 'none');
    u.advance(F5_REFRESH_MS + STEP_TICK_QUIET_MS);
    assert.equal(await u.tick(), 'none');
    assert.deepEqual(u.ran, []);
  } finally { u.done(); }
});

test('stepTickKnown: a none is known for the quiet window (no CLI call), never while the F5 refresh is due; anything else clears it', async () => {
  const t = setup({ step: { golive: { gitDir: '/w/s915/.git', incomingRef: 'evolve-step915' } } });
  try {
    assert.equal(stepTickKnown(t.fx), null);
    assert.equal(await t.tick(), 'served'); // the refresh
    assert.equal(stepTickKnown(t.fx), null);
    t.advance(30_000);
    assert.equal(await t.tick(), 'none');
    assert.equal(stepTickKnown(t.fx), 'none');
    const n = t.calls.length;
    t.advance(30_000);
    assert.equal(await t.tick(), 'none');
    assert.equal(t.calls.length, n, 'a known none asks nothing');
    t.advance(STEP_TICK_QUIET_MS);
    assert.equal(stepTickKnown(t.fx), null, 'the window is over');
    assert.equal(await t.tick(), 'none');
    t.advance(F5_REFRESH_MS - 30_000 - STEP_TICK_QUIET_MS - 30_000);
    assert.equal(stepTickKnown(t.fx), null, 'the refresh is due: never known');
    assert.equal(await t.tick(), 'served');
  } finally { t.done(); }
});

test('the real step functions behind the tick accept the arguments it builds: F3, F4 and F5 stop at their own step gates (exit 1), F6 needs flags a request cannot carry (exit 2)', async () => {
  // no fakes for the functions: the tick's own function table. Each stops before any file, git, tmux or Guard access: F3 at its step read, F4 and F5
  // at the config check, F6 at its flags (a usage error from F3, F4 or F5 would mean the tick builds arguments their parsers refuse)
  const t = setup({ requests: [req('r3', 'F3', { base: BASE, n: 16 }), req('r4', 'F4', { from: SHA_B, to: SHA_C, model: true }), req('r5', 'F5'), req('r6', 'F6')] });
  try {
    const m = t.fx.missions as unknown as { stepState: () => Promise<unknown>; config: () => Promise<unknown> };
    const state0 = m.stepState.bind(m);
    let reads = 0;
    // the tick's own read answers the step and its requests; a step function's read answers no step; config answers no steps
    m.stepState = async () => (reads++ % 2 === 0 ? state0() : { step: null, rules: null, requests: [], claimed: [] });
    m.config = async () => ({ settings: null, revertRequests: [], queuedIdeas: 0 });
    for (let i = 0; i < 4; i++) {
      reads = 0;
      assert.equal(await t.tick({ fns: undefined }), 'served');
    }
    assert.deepEqual(t.reqCalls().filter((r) => r.state !== 'claimed'), [
      { id: 'r3', state: 'refused', reason: TICK_REASONS.refused('F3') }, { id: 'r4', state: 'refused', reason: TICK_REASONS.refused('F4') },
      { id: 'r5', state: 'refused', reason: TICK_REASONS.refused('F5') }, { id: 'r6', state: 'refused', reason: TICK_REASONS.usage('F6') },
    ]);
    assert.ok(!t.cmds().includes('stepEvent'), 'no function got as far as an event');
  } finally { t.done(); }
});
