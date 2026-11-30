// The proof check (S4-R14, proof.ts): the classification of a change's files, the verdict, the Guard's `test` end event, and
// runProof against fake effects (busy waits, the base ref deleted after use, the test-only path, errors fail closed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyChange, isTestFile, parseTestEnd, proofRef, proofVerdict, runProof, VACUOUS_SCRIPT, vacuousPath } from './proof.ts';
import type { GuardTestAnswer, ProofFx } from './proof.ts';
import type { HistoryEntry } from './loop.ts';
import { TIMING } from './config.ts';
import { fileKind, judgeArgs } from './bench.ts';
import { testFilesProblems } from '../guard/test-run.ts';

const BASE = 'b'.repeat(40);
const CAND = 'c'.repeat(40);
const PB = 'd'.repeat(40);

test('classifyChange: tests, helpers (web/scripts/_*.mjs, server/test non-tests) and product; a deleted test is not counted', () => {
  const c = classifyChange([
    { status: 'A', path: 'web/scripts/_x.mjs' },
    { status: 'A', path: 'server/test/a.test.ts' },
    { status: 'M', path: 'web/src/x.tsx' },
    { status: 'D', path: 'web/scripts/old-check.mjs' },
    { status: 'M', path: 'web/scripts/api-auth-flow.mjs' },
    { status: 'A', path: 'server/test/sub/deep.test.ts' },
    { status: 'A', path: 'server/test/fixtures/rows.ts' },
    { status: 'R', path: 'server/test/renamed.test.ts' },
    { status: 'A', path: 'web/scripts/sub/nested.mjs' },
    { status: 'D', path: 'server/src/gone.ts' },
    { status: 'D', path: 'web/scripts/_gone.mjs' },
  ]);
  assert.deepEqual(c.tests, [
    { path: 'server/test/a.test.ts', isNew: true },
    { path: 'web/scripts/api-auth-flow.mjs', isNew: false },
    { path: 'server/test/sub/deep.test.ts', isNew: true },
    { path: 'server/test/renamed.test.ts', isNew: false },
  ]);
  assert.deepEqual(c.helpers, ['web/scripts/_x.mjs', 'server/test/fixtures/rows.ts']);
  // a deleted product file is still a product change; a nested web/scripts file is not a test file (web/scripts/*.mjs)
  assert.deepEqual(c.product, ['web/src/x.tsx', 'web/scripts/sub/nested.mjs', 'server/src/gone.ts']);
  assert.equal(isTestFile('web/scripts/_h.mjs'), false);
  assert.equal(isTestFile('server/src/x.test.ts'), false);
  assert.equal(isTestFile('web/scripts/a.mjs'), true);
});

const m = (o: Record<string, boolean>) => new Map(Object.entries(o));

test('proofVerdict: a new test that passes on the base is refused, with its file named', () => {
  const v = proofVerdict({ product: ['web/src/x.tsx'], tests: [{ path: 'web/scripts/x.mjs', isNew: true }],
    base: m({ 'web/scripts/x.mjs': true }), cand: m({ 'web/scripts/x.mjs': true }) });
  assert.equal(v.ok, false);
  assert.ok(!v.ok && v.feedback.includes('the test web/scripts/x.mjs passes without your change: it does not prove the change'), JSON.stringify(v));
});

test('proofVerdict: a changed old test that passes on the base and a new test that fails on the base → ok', () => {
  const v = proofVerdict({ product: ['web/src/x.tsx'], tests: [{ path: 'web/scripts/old.mjs', isNew: false }, { path: 'server/test/n.test.ts', isNew: true }],
    base: m({ 'web/scripts/old.mjs': true, 'server/test/n.test.ts': false }), cand: m({ 'web/scripts/old.mjs': true, 'server/test/n.test.ts': true }) });
  assert.deepEqual(v, { ok: true });
});

test('proofVerdict: product files and only changed old tests, all passing on the base → refused (at least one must fail on the base)', () => {
  const v = proofVerdict({ product: ['web/src/x.tsx'], tests: [{ path: 'web/scripts/old.mjs', isNew: false }],
    base: m({ 'web/scripts/old.mjs': true }), cand: m({ 'web/scripts/old.mjs': true }) });
  assert.equal(v.ok, false);
  assert.match(!v.ok ? v.feedback : '', /none of the test files fails without your change/);
});

test('proofVerdict: a test-only change → only the candidate pass matters', () => {
  assert.deepEqual(proofVerdict({ product: [], tests: [{ path: 'web/scripts/x.mjs', isNew: true }], base: new Map(), cand: m({ 'web/scripts/x.mjs': true }) }), { ok: true });
  // the base results, even when given, do not count for a test-only change
  assert.deepEqual(proofVerdict({ product: [], tests: [{ path: 'web/scripts/x.mjs', isNew: true }], base: m({ 'web/scripts/x.mjs': true }), cand: m({ 'web/scripts/x.mjs': true }) }), { ok: true });
  const v = proofVerdict({ product: [], tests: [{ path: 'web/scripts/x.mjs', isNew: true }], base: new Map(), cand: m({ 'web/scripts/x.mjs': false }) });
  assert.equal(v.ok, false);
  assert.match(!v.ok ? v.feedback : '', /the test web\/scripts\/x\.mjs fails on your change/);
});

test('proofVerdict: no test files → ok (skipped)', () => {
  assert.deepEqual(proofVerdict({ product: ['web/src/x.tsx'], tests: [], base: new Map(), cand: new Map() }), { ok: true });
});

test('proofVerdict: a new test that fails on the candidate → refused; a missing result is never read as a failure on the base', () => {
  const v = proofVerdict({ product: ['web/src/x.tsx'], tests: [{ path: 'server/test/n.test.ts', isNew: true }],
    base: m({ 'server/test/n.test.ts': false }), cand: m({ 'server/test/n.test.ts': false }) });
  assert.equal(v.ok, false);
  assert.match(!v.ok ? v.feedback : '', /the test server\/test\/n\.test\.ts fails on your change/);
  const missing = proofVerdict({ product: ['web/src/x.tsx'], tests: [{ path: 'server/test/n.test.ts', isNew: true }], base: new Map(), cand: m({ 'server/test/n.test.ts': true }) });
  assert.equal(missing.ok, false);
  assert.match(!missing.ok ? missing.feedback : '', /no result without your change/);
});

test('parseTestEnd: the newest `test` end line of that sha (torn lines and other shas skipped); results keyed by repo path', () => {
  const lines = [
    JSON.stringify({ at: '1', sha: CAND, step: 'test', event: 'start' }),
    '{"torn',
    JSON.stringify({ at: '2', sha: BASE, step: 'test', event: 'end', ok: true, results: [{ file: 'web/scripts/x.mjs', kind: 'script', pass: true, seconds: 1 }] }),
    JSON.stringify({ at: '3', sha: CAND, step: 'checks', event: 'end', ok: true }),
    JSON.stringify({ at: '4', sha: CAND, step: 'test', event: 'end', ok: true, detail: '1 of 2', results: [
      { file: 'web/scripts/x.mjs', kind: 'script', pass: false, seconds: 2 }, { file: 'server/test/a.test.ts', kind: 'server', pass: true, seconds: 3 }] }),
  ].join('\n');
  const e = parseTestEnd(lines, CAND);
  assert.ok(e);
  assert.equal(e.ok, true);
  assert.deepEqual([...(e.results ?? new Map())], [['web/scripts/x.mjs', false], ['server/test/a.test.ts', true]]);
  assert.equal(parseTestEnd(lines, PB), null);
  const bad = parseTestEnd(JSON.stringify({ sha: CAND, step: 'test', event: 'end', ok: true, results: [{ file: 'a', pass: 'yes' }] }), CAND);
  assert.equal(bad?.results, null, 'a malformed result list is no result list');
  const failed = parseTestEnd(JSON.stringify({ sha: CAND, step: 'test', event: 'end', ok: false, detail: 'no summary.json' }), CAND);
  assert.deepEqual(failed, { ok: false, detail: 'no summary.json', results: null });
  // S4-R27: the structured failedStep (the bench's unsolved('build')); a file listed twice passes only if every entry passed
  const build = parseTestEnd(JSON.stringify({ sha: CAND, step: 'test', event: 'end', ok: false, failedStep: 'build', detail: 'vite failed' }), CAND);
  assert.deepEqual(build, { ok: false, detail: 'vite failed', failedStep: 'build', results: null });
  const twice = parseTestEnd(JSON.stringify({ sha: CAND, step: 'test', event: 'end', ok: true, results: [{ file: 'a', pass: false }, { file: 'a', pass: true }] }), CAND);
  assert.deepEqual([...(twice?.results ?? new Map())], [['a', false]]);
});

test('proofRef and the vacuous script', () => {
  assert.equal(proofRef('M-7', 2), 'incoming/evolve-proof-M-7-a2-base');
  assert.equal(vacuousPath('M-7'), 'web/scripts/inject-vacuous-M-7.mjs');
  assert.match(VACUOUS_SCRIPT, /process\.exit\(0\)/);
});

type Call = { ref: string; scripts: string[]; serverTests: string[]; approve?: { sha: string; base: string } };
function proofFx(answers: ((c: Call) => GuardTestAnswer)[], o: { stop?: () => string | null; approveBase?: string } = {}) {
  const calls: string[] = [];
  const tests: Call[] = [];
  const history: Omit<HistoryEntry, 'at'>[] = [];
  const said: string[] = [];
  let now = 0;
  const queue = [...answers];
  const fx: ProofFx = {
    async guardTest(ref, scripts, serverTests, approve) {
      calls.push(`test:${ref}`);
      const c = { ref, scripts, serverTests, ...(approve ? { approve } : {}) };
      tests.push(c);
      const a = queue.shift();
      if (!a) throw new Error('no more answers');
      return a(c);
    },
    async baseWithTests(base, cand, paths) { calls.push(`baseWithTests:${paths.join(',')}`); assert.equal(base, BASE); assert.equal(cand, CAND); return PB; },
    async setRef(ref, sha) { calls.push(`setRef:${ref}`); assert.equal(sha, PB); },
    async deleteRef(ref) { calls.push(`deleteRef:${ref}`); },
    async sleep(ms) { calls.push(`sleep:${ms}`); now += ms; },
    now: () => now,
    log() {},
  };
  const run = (files: { status: string; path: string }[]) => runProof(fx, {
    mission: 'M-1', attempt: 1, base: BASE, sha: CAND, files: files as never,
    hist: async (e) => { history.push(e); }, say: async (t) => { said.push(t); }, stop: async () => o.stop?.() ?? null,
    ...(o.approveBase ? { approveBase: o.approveBase } : {}),
  });
  return { fx, calls, tests, history, said, run };
}
const all = (pass: boolean) => (c: Call): GuardTestAnswer => ({ kind: 'ok', results: new Map([...c.scripts.map((s) => `web/scripts/${s}`), ...c.serverTests].map((f) => [f, pass])) });
const FILES = [{ status: 'M', path: 'web/src/x.tsx' }, { status: 'A', path: 'web/scripts/x-check.mjs' }, { status: 'A', path: 'web/scripts/_h.mjs' }, { status: 'A', path: 'server/test/n.test.ts' }];

test('runProof: base-plus-tests (tests + helpers) on the P1 ref, then the candidate by sha; the ref is deleted; a proof history line', async () => {
  const f = proofFx([all(false), all(true)]);
  const r = await f.run(FILES);
  assert.equal(r.kind, 'ok');
  assert.deepEqual(f.calls, ['baseWithTests:web/scripts/x-check.mjs,server/test/n.test.ts,web/scripts/_h.mjs', 'setRef:incoming/evolve-proof-M-1-a1-base',
    'test:incoming/evolve-proof-M-1-a1-base', 'deleteRef:incoming/evolve-proof-M-1-a1-base', `test:${CAND}`]);
  assert.deepEqual(f.tests[0].scripts, ['x-check.mjs'], 'plain names to the Guard (never the helper)');
  assert.deepEqual(f.tests[0].serverTests, ['server/test/n.test.ts']);
  assert.equal(f.history.length, 1);
  assert.equal(f.history[0].event, 'proof');
  assert.equal(f.history[0].outcome, 'passed');
  assert.deepEqual(f.history[0].results, [{ file: 'web/scripts/x-check.mjs', isNew: true, base: false, cand: true }, { file: 'server/test/n.test.ts', isNew: true, base: false, cand: true }]);
});

test('runProof: a vacuous new test is refused with its file named; no test file → skipped without any effect', async () => {
  const f = proofFx([all(true), all(true)]);
  const r = await f.run(FILES);
  assert.equal(r.kind, 'refused');
  assert.match(r.kind === 'refused' ? r.feedback : '', /web\/scripts\/x-check\.mjs passes without your change/);
  assert.equal(f.history[0].outcome, 'refused');
  const s = proofFx([]);
  assert.deepEqual(await s.run([{ status: 'M', path: 'web/src/x.tsx' }, { status: 'A', path: 'web/scripts/_h.mjs' }]), { kind: 'skipped' });
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.history, []);
});

/** m8: one name table through every acceptor of the runner and the Guard's own refusal rule */
const NAMES: [string, boolean][] = [
  ['web/scripts/api-a.mjs', true], ['web/scripts/a.b.mjs', true], ['web/scripts/-x.mjs', true], ['web/scripts/A_9-z.mjs', true],
  ['web/scripts/a b.mjs', false], ['web/scripts/.x.mjs', false], ['web/scripts/..mjs', false], ['web/scripts/é.mjs', false], ['web/scripts/a$b.mjs', false], ['web/scripts/x@check.mjs', false], ['web/scripts/a+b.mjs', false],
  ['server/test/a.test.ts', true], ['server/test/sub/deep.test.ts', true], ['server/test/a b.test.ts', false], ['server/test/sub/./x.test.ts', false],
  ['server/test/sub//x.test.ts', false], ['server/test/../x.test.ts', false], ['server/test/ä.test.ts', false],
];

test('m8: a test name the runner takes (proof check, bench) is one the Guard takes, and the other way round', () => {
  for (const [p, ok] of NAMES) {
    const guard = p.startsWith('web/scripts/') ? testFilesProblems({ scripts: [p.slice('web/scripts/'.length)], serverTests: [] }) : testFilesProblems({ scripts: [], serverTests: [p] });
    assert.equal(guard.length === 0, ok, `the Guard on ${p}`);
    assert.equal(isTestFile(p), ok, `isTestFile ${p}`);
    assert.equal(fileKind(p) === 'test', ok, `fileKind ${p}`);
    if (ok) assert.doesNotThrow(() => judgeArgs([p]), p);
    else assert.throws(() => judgeArgs([p]), p);
    // a refused name in a test location is never a helper or a product file: the proof check sends it back
    const c = classifyChange([{ status: 'A', path: p }]);
    assert.equal(c.misnamed.length === 1, !ok, p);
    assert.ok(ok ? c.tests.length === 1 : c.tests.length === 0 && c.product.length === 0, p);
  }
});

test('runProof (m8): a test file whose name the Guard refuses is sent back to be renamed: refused at once, no Guard run, never skipped or an error', async () => {
  for (const files of [[{ status: 'M', path: 'web/src/x.tsx' }, { status: 'A', path: 'web/scripts/x check.mjs' }],
    [{ status: 'A', path: 'server/test/a b.test.ts' }], [...FILES, { status: 'A', path: 'web/scripts/.hidden.mjs' }]]) {
    const f = proofFx([]);
    const r = await f.run(files);
    assert.equal(r.kind, 'refused', JSON.stringify(files));
    assert.match(r.kind === 'refused' ? r.feedback : '', /has a name the Guard cannot run: rename it/);
    assert.deepEqual(f.calls, [], 'no Guard run');
    assert.deepEqual(f.history.map((e) => e.outcome), ['refused']);
  }
  // a deleted misnamed file is nothing
  const g = proofFx([]);
  assert.deepEqual(await g.run([{ status: 'D', path: 'web/scripts/x check.mjs' }]), { kind: 'skipped' });
});

test('runProof (S4-R27): a `build` answer (the image did not build) is an error at once: never busy, never "fails on the base"', async () => {
  const build = (): GuardTestAnswer => ({ kind: 'build', text: 'vite: cannot resolve ./x.css' });
  const f = proofFx([build]);
  const r = await f.run(FILES);
  assert.equal(r.kind, 'error');
  assert.match(r.kind === 'error' ? r.text : '', /could not build the image of incoming\/evolve-proof-M-1-a1-base: vite: cannot resolve/);
  assert.ok(!f.calls.some((c) => c.startsWith('sleep')), 'no busy wait');
  assert.ok(f.calls.includes('deleteRef:incoming/evolve-proof-M-1-a1-base'));
  const c = proofFx([all(false), build]);
  assert.equal((await c.run(FILES)).kind, 'error', 'on the candidate too');
});

test('runProof: a test-only change runs only on the candidate', async () => {
  const f = proofFx([all(true)]);
  const r = await f.run([{ status: 'A', path: 'web/scripts/x-check.mjs' }]);
  assert.equal(r.kind, 'ok');
  assert.deepEqual(f.calls, [`test:${CAND}`]);
  assert.deepEqual(f.history[0].results, [{ file: 'web/scripts/x-check.mjs', isNew: true, cand: true }]);
});

test('runProof: busy waits in place (busyWaitMs) and retries the same run; a stop while waiting; busy past busyMaxMs is `busy`, never a refusal', async () => {
  const busy = (): GuardTestAnswer => ({ kind: 'busy' });
  const f = proofFx([busy, busy, all(false), all(true)]);
  const r = await f.run(FILES);
  assert.equal(r.kind, 'ok');
  assert.deepEqual(f.calls.filter((c) => c.startsWith('sleep')), [`sleep:${TIMING.busyWaitMs}`, `sleep:${TIMING.busyWaitMs}`]);
  assert.equal(f.said.filter((t) => /busy/.test(t)).length, 1, 'said once');
  assert.ok(f.calls.includes('deleteRef:incoming/evolve-proof-M-1-a1-base'));

  const st = proofFx([busy], { stop: () => 'the runner is paused' });
  const rs = await st.run(FILES);
  assert.deepEqual(rs, { kind: 'stopped', why: 'the runner is paused' });
  assert.ok(st.calls.includes('deleteRef:incoming/evolve-proof-M-1-a1-base'), 'the base ref is deleted on a stop too');

  const n = Math.ceil(TIMING.busyMaxMs / TIMING.busyWaitMs) + 2;
  const long = proofFx(Array.from({ length: n }, () => busy));
  const rl = await long.run(FILES);
  assert.equal(rl.kind, 'busy');
  assert.match(rl.kind === 'busy' ? rl.text : '', /stayed busy for 30 min/);
});

test('runProof: an error (the Guard, or building the base commit) is `error`, never a verdict; the ref is still deleted', async () => {
  const f = proofFx([() => ({ kind: 'error', text: 'axion-guard test exited 1: no summary.json' })]);
  const r = await f.run(FILES);
  assert.deepEqual(r, { kind: 'error', text: 'axion-guard test exited 1: no summary.json' });
  assert.ok(f.calls.includes('deleteRef:incoming/evolve-proof-M-1-a1-base'));
  assert.equal(f.history[0].outcome, 'error');
  // a result missing from the Guard's answer fails closed
  const g = proofFx([() => ({ kind: 'ok', results: new Map() })]);
  const rg = await g.run(FILES);
  assert.equal(rg.kind, 'error');
  assert.match(rg.kind === 'error' ? rg.text : '', /no result for web\/scripts\/x-check\.mjs/);
  const h = proofFx([]);
  h.fx.baseWithTests = async () => { throw new Error('git read-tree: bad object'); };
  const rh = await h.run(FILES);
  assert.equal(rh.kind, 'error');
  assert.match(rh.kind === 'error' ? rh.text : '', /bad object/);
});

test('runProof (fix round 1): a stop between the base run and the candidate run starts no candidate build and writes a `stopped` line', async () => {
  let stop: string | null = null;
  const f = proofFx([(c) => { stop = 'the runner is paused (PAUSED: x)'; return all(false)(c); }], { stop: () => stop });
  const r = await f.run(FILES);
  assert.deepEqual(r, { kind: 'stopped', why: 'the runner is paused (PAUSED: x)' });
  assert.ok(!f.calls.includes(`test:${CAND}`), 'no candidate run');
  assert.equal(f.history.length, 1);
  assert.equal(f.history[0].outcome, 'stopped');
  assert.deepEqual(f.history[0].results, [{ file: 'web/scripts/x-check.mjs', isNew: true, base: false }, { file: 'server/test/n.test.ts', isNew: true, base: false }], 'the base results are kept');
  // a stop while waiting for a busy Guard writes the line too
  const b = proofFx([() => ({ kind: 'busy' })], { stop: () => 'the runner is stopping' });
  assert.equal((await b.run(FILES)).kind, 'stopped');
  assert.deepEqual(b.history.map((e) => e.outcome), ['stopped']);
});

test('runProof (S4-R25): after the approval each run carries --approve <its own sha> --approve-base <live>; before it, none', async () => {
  const f = proofFx([all(false), all(true)], { approveBase: BASE });
  assert.equal((await f.run(FILES)).kind, 'ok');
  assert.deepEqual(f.tests.map((t) => t.approve), [{ sha: PB, base: BASE }, { sha: CAND, base: BASE }]);
  const g = proofFx([all(false), all(true)]);
  await g.run(FILES);
  assert.ok(g.tests.every((t) => !('approve' in t)));
});

test('step 5 (P3): parseTestEnd keeps a failing file\'s string `tail` (bounded); a non-string tail is ignored, never a reason to drop the results', () => {
  const C = 'c'.repeat(40);
  const e = parseTestEnd(JSON.stringify({ sha: C, step: 'test', event: 'end', ok: true, results: [
    { file: 'web/scripts/attack-M-1-1.mjs', pass: false, tail: `[untrusted output] ${'x'.repeat(5000)}END` },
    { file: 'server/test/attack-M-1-2.test.ts', pass: false, tail: { forged: true } },
    { file: 'web/scripts/attack-M-1-3.mjs', pass: true }] }), C)!;
  assert.deepEqual([...e.results!], [['web/scripts/attack-M-1-1.mjs', false], ['server/test/attack-M-1-2.test.ts', false], ['web/scripts/attack-M-1-3.mjs', true]]);
  assert.deepEqual([...e.tails!.keys()], ['web/scripts/attack-M-1-1.mjs']);
  assert.ok(e.tails!.get('web/scripts/attack-M-1-1.mjs')!.endsWith('END') && e.tails!.get('web/scripts/attack-M-1-1.mjs')!.length === 4000);
  assert.equal(parseTestEnd(JSON.stringify({ sha: C, step: 'test', event: 'end', ok: true, results: [{ file: 'a', pass: true }] }), C)!.tails, undefined);
});
