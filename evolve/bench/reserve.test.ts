// Step 13 (Task 6, S13-R1): the reserve transform on synthetic fixtures only (ids t101…; never an id of a real file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reserveOf, reserveNext, poolOf, parsePoolArgs, main } from './reserve.ts';
import { parseTaskSet } from '../runner/bench.ts';
import type { BenchTask, BenchTaskSet } from '../runner/bench.ts';

const B12 = 'a'.repeat(40);
const R = 'b'.repeat(40);
const DROP = ['server/test/x-drop.test.ts', 'web/scripts/api-y-drop.mjs'];
const task = (n: number, split: 'train' | 'holdout' = 'train'): BenchTask => ({
  id: `t${n}`, missions: [`M-${n}`], request: `request ${n}`, revertPatch: `diff --git a/x b/x\n${n}\n`,
  judgeTests: [`web/scripts/api-j${n}.mjs`], judgeFiles: { [`web/scripts/api-j${n}.mjs`]: `// ${n}\n` }, hiddenTests: [], split,
});
const noSplit = (t: BenchTask) => { const { split: _s, ...rest } = t; return rest; };
const qualified = (ns: number[], o: { version?: number; benchBase?: string; dropTests?: string[] } = {}) => ({
  version: o.version ?? 3, benchBase: o.benchBase ?? B12, dropTests: o.dropTests ?? DROP, qualifying: ns.map((n) => noSplit(task(n))),
});
const current = (ns: number[], o: { benchBase?: string; dropTests?: string[] } = {}): BenchTaskSet => ({
  benchBase: o.benchBase ?? B12, built: 'x', tasks: ns.map((n) => task(n)), skipped: [], dropTests: o.dropTests ?? [...DROP].reverse(), version: 3,
});

test('reserveOf: the qualifying tasks not in the current set, in file order, all train, base set, parses', () => {
  const r = reserveOf(qualified([105, 101, 104, 102, 103]), current([101, 102]), { benchBase: R, built: '2026-12-06T00:00:00.000Z' });
  assert.deepEqual(r.tasks.map((t) => t.id), ['t105', 't104', 't103']);
  assert.ok(r.tasks.every((t) => t.split === 'train'));
  assert.equal(r.benchBase, R);
  assert.equal(r.built, '2026-12-06T00:00:00.000Z');
  assert.equal(r.version, 3);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.dropTests, DROP);
  assert.deepEqual(parseTaskSet(JSON.parse(JSON.stringify(r))), r);
});

test('reserveOf: a base mismatch, a drop mismatch, a wrong version or a bad shape throws, with no id in the text', () => {
  const o = { benchBase: R, built: 'now' };
  const text = (f: () => unknown) => { try { f(); } catch (e) { return (e as Error).message; } return assert.fail('did not throw'); };
  const msgs = [
    text(() => reserveOf(qualified([101, 103], { benchBase: 'c'.repeat(40) }), current([101]), o)),
    text(() => reserveOf(qualified([101, 103], { dropTests: [DROP[0]] }), current([101]), o)),
    text(() => reserveOf(qualified([101, 103], { version: 2 }), current([101]), o)),
    text(() => reserveOf({ version: 3 }, current([101]), o)),
    text(() => reserveOf(null, current([101]), o)),
    text(() => reserveOf(qualified([103, 103]), current([101]), o)),
    text(() => reserveOf(qualified([103]), current([101]), { benchBase: 'nope', built: 'now' })),
  ];
  for (const m of msgs) assert.ok(!/t10\d|M-10\d|api-j10/.test(m), m);
  assert.equal(new Set(msgs).size >= 3, true);
});

test('reserveOf: the same set again gives the same bytes', () => {
  const a = reserveOf(qualified([103, 104]), current([101]), { benchBase: R, built: 'now' });
  const b = reserveOf(qualified([103, 104]), current([101]), { benchBase: R, built: 'now' });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('reserve CLI: writes like build-tasks and prints only the count line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reserve-'));
  writeFileSync(join(dir, 'q.json'), JSON.stringify(qualified([101, 102, 103, 104, 105])));
  writeFileSync(join(dir, 'tasks.json'), JSON.stringify(current([101, 102])));
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(['--qualified', join(dir, 'q.json'), '--tasks', join(dir, 'tasks.json'), '--base', R, '--out', join(dir, 'reserve.json')],
    { out: (s) => out.push(s), err: (s) => err.push(s), now: () => 0 });
  assert.equal(code, 0);
  assert.deepEqual(out, ['reserve: 3 tasks\n']);
  const text = readFileSync(join(dir, 'reserve.json'), 'utf8');
  assert.ok(text.endsWith('}\n'));
  assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 1)}\n`);
  const set = parseTaskSet(JSON.parse(text));
  assert.deepEqual(set.tasks.map((t) => t.id), ['t103', 't104', 't105']);
  assert.equal(set.built, '1970-01-01T00:00:00.000Z');
});

test('reserve CLI: usage and failures print fixed texts only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reserve-'));
  writeFileSync(join(dir, 'q.json'), JSON.stringify(qualified([101, 103], { benchBase: 'c'.repeat(40) })));
  writeFileSync(join(dir, 'tasks.json'), JSON.stringify(current([101])));
  writeFileSync(join(dir, 'bad.json'), '{ "t101": nope');
  const run = async (argv: string[]) => { const out: string[] = []; const err: string[] = []; const code = await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s) }); return { code, out, err }; };
  const ok = ['--qualified', join(dir, 'q.json'), '--tasks', join(dir, 'tasks.json'), '--base', R, '--out', join(dir, 'o.json')];
  assert.equal((await run(ok.slice(0, 6))).code, 2);
  assert.equal((await run([...ok.slice(0, 4), '--base', 'abc', '--out', 'x'])).code, 2);
  assert.equal((await run([...ok, '--out', 'y'])).code, 2);
  const mismatch = await run(ok);
  assert.equal(mismatch.code, 1);
  const bad = await run(['--qualified', join(dir, 'bad.json'), ...ok.slice(2)]);
  assert.equal(bad.code, 1);
  const missing = await run(['--qualified', join(dir, 'none.json'), ...ok.slice(2)]);
  assert.equal(missing.code, 1);
  for (const r of [mismatch, bad, missing]) assert.ok(!/t10\d|M-10\d|nope/.test(r.err.join('')), r.err.join(''));
});

// ---- Step 14: reserveNext (synthetic ids t9xx, missions M-9xx; the cut is 940) ----
const CUT = 940;
const R14 = 'd'.repeat(40);
const mtask = (id: string, missions: string[], judge = `web/scripts/api-j${id}.mjs`): BenchTask => ({
  id, missions, request: `request ${id}`, revertPatch: `diff --git a/x b/x\n${id}\n`,
  judgeTests: [judge], judgeFiles: { [judge]: `// ${id}\n` }, hiddenTests: [], split: 'train',
});
const qset = (ts: BenchTask[], o: { version?: number } = {}) => ({ version: o.version ?? 3, benchBase: 'e'.repeat(40), dropTests: DROP, qualifying: ts.map(noSplit) });
const setOf = (ts: BenchTask[], version: number): BenchTaskSet => ({ benchBase: B12, built: 'x', tasks: ts, skipped: [], dropTests: DROP, version });
const nextO = { benchBase: R14, built: '2026-12-06T00:00:00.000Z', cut: CUT };
const throwsText = (f: () => unknown) => { try { f(); } catch (e) { return (e as Error).message; } return assert.fail('did not throw'); };

test('reserveNext: a rebuilt task (id in prev) is counted, even with other judge tests; a stack with a new mission is kept', () => {
  const prev = setOf([mtask('t901', ['M-900']), mtask('t902', ['M-901'])], 4);
  const rebuiltDiff = mtask('t901', ['M-900'], 'web/scripts/api-other.mjs');
  const stack = mtask('t903-950', ['M-900', 'M-950']);
  const fresh = mtask('t904', ['M-951']);
  const r = reserveNext(qset([rebuiltDiff, stack, fresh, mtask('t902', ['M-901'])]), prev, [setOf([mtask('t905', ['M-910'])], 3)], nextO);
  assert.equal(r.rebuilt, 2);
  assert.equal(r.leftOutOld, 0);
  assert.deepEqual(r.reserve.tasks.map((t) => t.id), ['t903-950', 't904']);
  assert.ok(r.reserve.tasks.every((t) => t.split === 'train'));
});

test('reserveNext: tasks of missions all at or below the cut and not in prev are left out and counted', () => {
  const prev = setOf([mtask('t901', ['M-900'])], 4);
  const r = reserveNext(qset([mtask('t910', ['M-939']), mtask('t911', ['M-940']), mtask('t912', ['M-941']), mtask('t901', ['M-900'])]), prev, [], nextO);
  assert.equal(r.leftOutOld, 2);
  assert.equal(r.rebuilt, 1);
  assert.deepEqual(r.reserve.tasks.map((t) => t.id), ['t912']);
});

test('reserveNext: a kept id found in an older set throws a fixed text with no id; the output parses, is version 4 and keeps file order', () => {
  const prev = setOf([mtask('t901', ['M-900'])], 4);
  const o1 = setOf([mtask('t930', ['M-910'])], 1);
  const o2 = setOf([mtask('t931', ['M-911'])], 3);
  const msg = throwsText(() => reserveNext(qset([mtask('t931', ['M-960'])]), prev, [o1, o2], nextO));
  assert.ok(!/t9\d\d|M-9\d\d|api-j/.test(msg), msg);
  // an old id whose missions are all at or below the cut is left out, not a collision
  assert.equal(reserveNext(qset([mtask('t931', ['M-911'])]), prev, [o1, o2], nextO).leftOutOld, 1);
  const r = reserveNext(qset([mtask('t943', ['M-943']), mtask('t941', ['M-941']), mtask('t942', ['M-942'])]), prev, [o1, o2], nextO);
  assert.deepEqual(r.reserve.tasks.map((t) => t.id), ['t943', 't941', 't942']);
  assert.equal(r.reserve.version, 4);
  assert.equal(r.reserve.benchBase, R14);
  assert.deepEqual(r.reserve.skipped, []);
  assert.deepEqual(r.reserve.dropTests, DROP);
  assert.deepEqual(parseTaskSet(JSON.parse(JSON.stringify(r.reserve))), r.reserve);
});

test('reserveNext: a wrong version or shape throws fixed texts', () => {
  const prev = setOf([mtask('t901', ['M-900'])], 4);
  const msgs = [
    throwsText(() => reserveNext(qset([mtask('t950', ['M-950'])], { version: 4 }), prev, [], nextO)),
    throwsText(() => reserveNext({ version: 3, dropTests: DROP }, prev, [], nextO)),
    throwsText(() => reserveNext(null, prev, [], nextO)),
    throwsText(() => reserveNext({ ...qset([]), qualifying: [{ id: 't950' }] }, prev, [], nextO)),
    throwsText(() => reserveNext(qset([mtask('t950', ['M-950'])]), prev, [], { ...nextO, cut: -1 })),
    throwsText(() => reserveNext(qset([mtask('t950', ['M-950']), mtask('t950', ['M-950'])]), prev, [], nextO)),
  ];
  for (const m of msgs) assert.ok(!/t9\d\d|M-9\d\d|api-j/.test(m), m);
  assert.ok(new Set(msgs).size >= 3);
});

test('reserve CLI --next: prints counts and the out path only; usage errors are fixed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reserve-'));
  const wr = (n: string, v: unknown) => { writeFileSync(join(dir, n), JSON.stringify(v)); return join(dir, n); };
  const q = wr('q.json', qset([mtask('t901', ['M-900']), mtask('t960', ['M-930']), mtask('t961', ['M-961']), mtask('t962', ['M-962'])]));
  const tasks = wr('tasks.json', setOf([mtask('t901', ['M-900'])], 4));
  const o1 = wr('o1.json', setOf([mtask('t970', ['M-910'])], 3));
  const o2 = wr('o2.json', setOf([mtask('t971', ['M-911'])], 2));
  const outFile = join(dir, 'reserve.json');
  const run = async (argv: string[]) => { const out: string[] = []; const err: string[] = []; const code = await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s), now: () => 0 }); return { code, out, err }; };
  const ok = ['--next', '--qualified', q, '--tasks', tasks, '--old', `${o1},${o2}`, '--cut', String(CUT), '--base', R14, '--out', outFile];
  const good = await run(ok);
  assert.equal(good.code, 0);
  assert.deepEqual(JSON.parse(good.out.join('')), { out: outFile, tasks: 2, rebuilt: 1, leftOutOld: 1 });
  assert.ok(!/t9\d\d|M-9\d\d|request/.test(good.out.join('')));
  const set = parseTaskSet(JSON.parse(readFileSync(outFile, 'utf8')));
  assert.equal(set.version, 4);
  assert.deepEqual(set.tasks.map((t) => t.id), ['t961', 't962']);
  assert.equal(set.built, '1970-01-01T00:00:00.000Z');
  assert.equal((await run(ok.slice(0, 11))).code, 2);
  assert.equal((await run([...ok.slice(0, 7), '--cut', 'x', ...ok.slice(9)])).code, 2);
  assert.equal((await run([...ok, '--out', 'y'])).code, 2);
  assert.equal((await run(['--next', ...ok.slice(1, 5), '--old', '', ...ok.slice(7)])).code, 2);
  const missing = await run([...ok.slice(0, 5), '--old', join(dir, 'none.json'), ...ok.slice(7)]);
  assert.equal(missing.code, 1);
  const coll = await run([...ok.slice(0, 5), '--old', wr('o3.json', setOf([mtask('t961', ['M-912'])], 1)), ...ok.slice(7)]);
  assert.equal(coll.code, 1);
  for (const r of [missing, coll]) assert.ok(!/t9\d\d|M-\d\d\d|none/.test(r.err.join('')), r.err.join(''));
});

// ---- Step 16 (S16-R3): poolOf (synthetic ids t921..; the base is the build's) ----
const PB = 'e'.repeat(40);
const pq = (ns: number[], o: { version?: number; benchBase?: string; dropTests?: unknown } = {}) => ({
  version: o.version ?? 3, benchBase: o.benchBase ?? PB, dropTests: o.dropTests ?? DROP, qualifying: ns.map((n) => noSplit(task(n))),
});
const poolO = { benchBase: PB, built: '2026-12-12T00:00:00.000Z' };

test('poolOf: every qualifying task, in file order, all train, version 3 on the build\'s base, the drop list as the file has it; parses', () => {
  const r = poolOf(pq([925, 921, 923]), poolO);
  assert.deepEqual(r.tasks.map((t) => t.id), ['t925', 't921', 't923']);
  assert.ok(r.tasks.every((t) => t.split === 'train'));
  assert.deepEqual([r.version, r.benchBase, r.built, r.skipped, r.dropTests], [3, PB, poolO.built, [], DROP]);
  assert.deepEqual(parseTaskSet(JSON.parse(JSON.stringify(r))), r);
  assert.equal(JSON.stringify(poolOf(pq([921, 922]), poolO)), JSON.stringify(poolOf(pq([921, 922]), poolO)));
  // a task that arrives with a split is a train task all the same (the file says what the pool is)
  const withSplit = { ...pq([921]), qualifying: [task(921, 'holdout')] };
  assert.equal(poolOf(withSplit, poolO).tasks[0].split, 'train');
});

test('poolOf: a duplicate id, no task, another base, a wrong version or a bad shape throws a fixed text with no id', () => {
  const text = (f: () => unknown) => { try { f(); } catch (e) { return (e as Error).message; } return assert.fail('did not throw'); };
  const msgs = [
    text(() => poolOf(pq([921, 921]), poolO)),
    text(() => poolOf(pq([]), poolO)),
    text(() => poolOf(pq([921], { benchBase: 'c'.repeat(40) }), poolO)),
    text(() => poolOf(pq([921], { version: 2 }), poolO)),
    text(() => poolOf(pq([921], { dropTests: ['not-a-test-path'] }), poolO)),
    text(() => poolOf(pq([921], { dropTests: [1] }), poolO)),
    text(() => poolOf({ version: 3 }, poolO)),
    text(() => poolOf(null, poolO)),
    text(() => poolOf(pq([921]), { benchBase: 'nope', built: 'now' })),
  ];
  for (const m of msgs) assert.ok(!/t92\d|M-92\d|api-j92|not-a-test-path/.test(m), m);
  assert.equal(new Set(msgs).size >= 4, true);
});

test('reserve CLI --pool: writes the pool file and prints a count line only; usage and failures print fixed texts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reserve-pool-'));
  writeFileSync(join(dir, 'q.json'), JSON.stringify(pq([921, 922, 923])));
  writeFileSync(join(dir, 'q0.json'), JSON.stringify(pq([])));
  writeFileSync(join(dir, 'qd.json'), JSON.stringify(pq([921, 921])));
  writeFileSync(join(dir, 'bad.json'), '{ "t921": nope');
  const run = async (argv: string[]) => { const out: string[] = []; const err: string[] = []; const code = await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s), now: () => 0 }); return { code, out, err }; };
  const ok = ['--pool', '--qualified', join(dir, 'q.json'), '--base', PB, '--out', join(dir, 'pool.json')];
  const good = await run(ok);
  assert.equal(good.code, 0);
  assert.deepEqual(good.out, [`${JSON.stringify({ out: join(dir, 'pool.json'), tasks: 3 })}\n`]);
  const text = readFileSync(join(dir, 'pool.json'), 'utf8');
  assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 1)}\n`);
  assert.deepEqual(parseTaskSet(JSON.parse(text)).tasks.map((t) => t.id), ['t921', 't922', 't923']);
  assert.equal(parseTaskSet(JSON.parse(text)).built, '1970-01-01T00:00:00.000Z');
  assert.equal((await run(ok.slice(0, 5))).code, 2);
  assert.equal((await run([...ok.slice(0, 3), '--base', 'abc', '--out', 'x'])).code, 2);
  assert.equal((await run([...ok, '--out', 'y'])).code, 2);
  assert.equal((await run([...ok, '--tasks', 'z'])).code, 2);
  assert.throws(() => parsePoolArgs(['--qualified', 'a', '--base', PB, '--out', 'o']));
  const failures = [await run([...ok.slice(0, 2), join(dir, 'q0.json'), ...ok.slice(3)]), await run([...ok.slice(0, 2), join(dir, 'qd.json'), ...ok.slice(3)]),
    await run([...ok.slice(0, 2), join(dir, 'bad.json'), ...ok.slice(3)]), await run([...ok.slice(0, 2), join(dir, 'none.json'), ...ok.slice(3)]),
    await run([...ok.slice(0, 3), '--base', 'c'.repeat(40), '--out', join(dir, 'p2.json')])];
  for (const r of failures) { assert.equal(r.code, 1); assert.ok(!/t92\d|M-92\d|nope/.test(r.err.join('')), r.err.join('')); }
});
