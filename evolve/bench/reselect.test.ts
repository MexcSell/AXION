// Step 13 (Task 6, S13-R3): the v4 selection on synthetic fixtures only (ids t101…; never an id of a real file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectV4, main } from './reselect.ts';
import { seededOrder, SPLIT_SEED } from './build-tasks.ts';
import { parseTaskSet } from '../runner/bench.ts';
import type { BenchTask, BenchTaskSet } from '../runner/bench.ts';

const B12 = 'a'.repeat(40);
const B13 = 'b'.repeat(40);
const DROP = ['server/test/x-drop.test.ts'];
const task = (n: number, split: 'train' | 'holdout' = 'train', missions = [`M-${n}`]): BenchTask => ({
  id: `t${n}`, missions, request: `request ${n}`, revertPatch: `diff --git a/x b/x\n${n}\n`,
  judgeTests: [`web/scripts/api-j${n}.mjs`], judgeFiles: { [`web/scripts/api-j${n}.mjs`]: `// ${n}\n` }, hiddenTests: [], split,
});
const v3Set = (train: number[], holdout: number[], skipped: { mission: string; why: string }[] = []): BenchTaskSet => ({
  benchBase: B12, built: 'v3', tasks: [...train.map((n) => task(n)), ...holdout.map((n) => task(n, 'holdout'))], skipped, dropTests: DROP, version: 3,
});
const reserveSet = (ns: number[]): BenchTaskSet => ({ benchBase: B13, built: 'r', tasks: ns.map((n) => task(n)), skipped: [], dropTests: DROP, version: 3 });
const counts = (m: Record<number, [number, number]>) => Object.fromEntries(Object.entries(m).map(([n, [solved, of]]) => [`t${n}`, { solved, of }]));
const o = { benchBase: B13, built: '2026-12-06T00:00:00.000Z' };
const ids = (s: BenchTaskSet) => s.tasks.map((t) => t.id);

test('selectV4: varying tasks first by information, then the rest; 9 of 10 beats 3 of 3', () => {
  const v3 = v3Set([101, 102, 103], [901, 902]);
  const reserve = reserveSet([201, 202, 203]);
  // varying: 101 (9/10 -> 10/12 -> info 20/144), 201 (1/2 -> 2/4 -> 4/16 = max), 202 (1/10 -> same info as 9/10)
  // not varying: 102 (3/3 -> 4/5 -> 4/25), 203 (0/3 -> 1/5 -> 4/25), 103 (0/10 -> 1/12 -> 11/144)
  const r = selectV4({ ...o, v3, reserve, train: 4, counts: counts({ 101: [9, 10], 102: [3, 3], 103: [0, 10], 201: [1, 2], 202: [1, 10], 203: [0, 3] }) });
  assert.equal(ids(r.set)[0], 't201');
  assert.deepEqual(new Set(ids(r.set).slice(1, 3)), new Set(['t101', 't202']));
  assert.equal(ids(r.set)[3] === 't102' || ids(r.set)[3] === 't203', true);
  assert.equal(r.observedVarying, 3);
  assert.equal(r.v3ObservedVarying, 1);
});

test('selectV4: ties follow the seeded order of the sorted candidate ids, deterministically', () => {
  const v3 = v3Set([101, 102, 103, 104], [901]);
  const reserve = reserveSet([201, 202, 203, 204]);
  const all = [101, 102, 103, 104, 201, 202, 203, 204];
  const c = counts(Object.fromEntries(all.map((n) => [n, [1, 2]])));
  const pos = new Map(seededOrder([...all].map((n) => `t${n}`).sort().map((id) => ({ id })), SPLIT_SEED).map((x, i) => [x.id, i]));
  const expected = [...all.map((n) => `t${n}`)].sort((a, b) => pos.get(a)! - pos.get(b)!).slice(0, 5);
  const a = selectV4({ ...o, v3, reserve, counts: c, train: 5 });
  assert.deepEqual(ids(a.set).slice(0, 5), expected);
  // the same inputs in another order give the same pick
  const b = selectV4({ ...o, v3: { ...v3, tasks: [...v3.tasks].reverse() }, reserve: { ...reserve, tasks: [...reserve.tasks].reverse() }, counts: c, train: 5 });
  assert.deepEqual(new Set(ids(b.set).slice(0, 5)), new Set(expected));
  assert.equal(a.observedVarying, 5);
});

test('selectV4: equal information from different rates is a tie (exact arithmetic)', () => {
  const v3 = v3Set([101, 102], []);
  const c = counts({ 101: [9, 10], 102: [1, 10] });
  const a = selectV4({ ...o, v3, reserve: reserveSet([]), counts: c, train: 2 });
  const pos = new Map(seededOrder([{ id: 't101' }, { id: 't102' }], SPLIT_SEED).map((x, i) => [x.id, i]));
  assert.equal(ids(a.set)[0], pos.get('t101')! < pos.get('t102')! ? 't101' : 't102');
});

test('selectV4: holdout is v3 holdout byte for byte, after the train in rank order; version 4 and fields', () => {
  const v3 = v3Set([101, 102], [901, 902]);
  const r = selectV4({ ...o, v3, reserve: reserveSet([201]), train: 2, counts: counts({ 101: [1, 3], 102: [2, 3], 201: [3, 3] }) });
  assert.deepEqual(ids(r.set).slice(2), ['t901', 't902']);
  assert.deepEqual(r.set.tasks.slice(2).map((t) => JSON.stringify(t)), v3.tasks.slice(2).map((t) => JSON.stringify(t)));
  assert.equal(r.set.version, 4);
  assert.equal(r.set.benchBase, B13);
  assert.equal(r.set.built, o.built);
  assert.deepEqual(r.set.dropTests, DROP);
  assert.ok(r.set.tasks.slice(0, 2).every((t) => t.split === 'train'));
  assert.deepEqual(parseTaskSet(JSON.parse(JSON.stringify(r.set))), r.set);
});

test('selectV4: skipped keeps v3 entries of no candidate, adds the fixed reason once per unchosen mission, never a chosen mission', () => {
  const why = 'left out: less informative';
  const v3: BenchTaskSet = { ...v3Set([101, 102], [901]), skipped: [{ mission: 'M-300', why: 'old reason' }, { mission: 'M-201', why: 'no room' }, { mission: 'M-101', why: 'no room' }] };
  v3.tasks[1] = task(102, 'train', ['M-102', 'M-112']);
  const reserve = reserveSet([201, 202]);
  const r = selectV4({ ...o, v3, reserve, train: 2, counts: counts({ 101: [0, 3], 102: [0, 3], 201: [1, 3], 202: [2, 3] }) });
  assert.deepEqual(ids(r.set).slice(0, 2).sort(), ['t201', 't202']);
  assert.deepEqual(r.set.skipped[0], { mission: 'M-300', why: 'old reason' });
  assert.deepEqual(r.set.skipped.slice(1).sort((a, b) => a.mission.localeCompare(b.mission)), [{ mission: 'M-101', why }, { mission: 'M-102', why }, { mission: 'M-112', why }]);
  assert.equal(r.set.skipped.length, 4);
  assert.ok(!r.set.skipped.some((s) => s.mission === 'M-201' || s.mission === 'M-202'));
});

test('selectV4: errors name no id', () => {
  const text = (f: () => unknown) => { try { f(); } catch (e) { return (e as Error).message; } return assert.fail('did not throw'); };
  const v3 = v3Set([101, 102], [901]);
  const full = counts({ 101: [1, 2], 102: [1, 2], 201: [1, 2] });
  const msgs = [
    text(() => selectV4({ ...o, v3, reserve: reserveSet([101]), counts: full, train: 2 })),
    text(() => selectV4({ ...o, v3, reserve: reserveSet([201]), counts: counts({ 101: [1, 2], 102: [1, 2] }), train: 2 })),
    text(() => selectV4({ ...o, v3, reserve: reserveSet([201]), counts: { ...full, t201: { solved: 3, of: 2 } }, train: 2 })),
    text(() => selectV4({ ...o, v3, reserve: reserveSet([201]), counts: full, train: 9 })),
  ];
  for (const m of msgs) assert.ok(!/t\d\d\d|M-\d\d\d/.test(m), m);
});

test('selectV4: the default train size is 16', () => {
  const v3 = v3Set(Array.from({ length: 16 }, (_, i) => 101 + i), [901]);
  const reserve = reserveSet([201, 202, 203]);
  const c = counts(Object.fromEntries([...Array.from({ length: 16 }, (_, i) => 101 + i), 201, 202, 203].map((n) => [n, [1, 2]])));
  const r = selectV4({ ...o, v3, reserve, counts: c });
  assert.equal(r.set.tasks.filter((t) => t.split === 'train').length, 16);
  assert.equal(r.set.tasks.length, 17);
});

test('reselect CLI: prints only the one count line; writes like build-tasks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reselect-'));
  const w = (f: string, v: unknown) => writeFileSync(join(dir, f), JSON.stringify(v));
  w('v3.json', v3Set([101, 102], [901]));
  w('reserve.json', reserveSet([201, 202]));
  w('counts.json', counts({ 101: [0, 3], 102: [1, 3], 201: [1, 3], 202: [3, 3] }));
  const out: string[] = [];
  const err: string[] = [];
  const argv = ['--v3', join(dir, 'v3.json'), '--reserve', join(dir, 'reserve.json'), '--counts', join(dir, 'counts.json'), '--base', B13, '--out', join(dir, 'v4.json')];
  const code = await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s), now: () => 0, train: 2 });
  assert.equal(code, 0);
  assert.deepEqual(out, ['v4: 2 train (2 observed varying; v3 had 1), 1 holdout\n']);
  const text = readFileSync(join(dir, 'v4.json'), 'utf8');
  assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 1)}\n`);
  assert.equal(parseTaskSet(JSON.parse(text)).version, 4);
});

test('reselect CLI: usage and failures print fixed texts only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reselect-'));
  const w = (f: string, v: unknown) => writeFileSync(join(dir, f), JSON.stringify(v));
  w('v3.json', v3Set([101, 102], [901]));
  w('reserve.json', reserveSet([101]));
  w('counts.json', counts({ 101: [0, 3], 102: [1, 3] }));
  const run = async (argv: string[]) => { const out: string[] = []; const err: string[] = []; const code = await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s), train: 1 }); return { code, out, err }; };
  const ok = ['--v3', join(dir, 'v3.json'), '--reserve', join(dir, 'reserve.json'), '--counts', join(dir, 'counts.json'), '--base', B13, '--out', join(dir, 'v4.json')];
  assert.equal((await run(ok.slice(0, 8))).code, 2);
  assert.equal((await run([...ok.slice(0, 6), '--base', 'abc', '--out', 'x'])).code, 2);
  const dup = await run(ok);
  assert.equal(dup.code, 1);
  assert.deepEqual(dup.out, []);
  assert.ok(!/t\d\d\d|M-\d\d\d/.test(dup.err.join('')), dup.err.join(''));
});

test('seededOrder is exported and unchanged for an existing input', () => {
  const xs = ['t5', 't1', 't9', 't3', 't7', 't2', 't8'].map((id) => ({ id }));
  const a = seededOrder(xs).map((x) => x.id);
  assert.deepEqual([...a].sort(), ['t1', 't2', 't3', 't5', 't7', 't8', 't9']);
  assert.deepEqual(seededOrder([...xs].reverse()).map((x) => x.id), a);
  assert.deepEqual(a, PINNED);
});
// pinned from the function as it was before it was exported (only `export` was added)
const PINNED = ['t7', 't8', 't5', 't9', 't2', 't3', 't1'];

test('reselect CLI: the written holdout is v3\'s raw task objects, byte for byte (build-tasks key order with checkNames before split)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reselect-'));
  // the order build-tasks writes: …, hiddenTests, checkNames, split (parseTaskSet rebuilds it as …, hiddenTests, split, checkNames)
  const real = (n: number, split: 'train' | 'holdout'): Record<string, unknown> => {
    const { split: _s, ...rest } = task(n, split);
    return { ...rest, checkNames: [`name-${n}`], split };
  };
  const v3raw = { ...v3Set([], []), tasks: [real(101, 'train'), real(102, 'train'), real(901, 'holdout'), real(902, 'holdout')] };
  writeFileSync(join(dir, 'v3.json'), `${JSON.stringify(v3raw, null, 1)}\n`);
  writeFileSync(join(dir, 'reserve.json'), JSON.stringify(reserveSet([201])));
  writeFileSync(join(dir, 'counts.json'), JSON.stringify(counts({ 101: [0, 3], 102: [1, 3], 201: [1, 3] })));
  const argv = ['--v3', join(dir, 'v3.json'), '--reserve', join(dir, 'reserve.json'), '--counts', join(dir, 'counts.json'), '--base', B13, '--out', join(dir, 'v4.json')];
  assert.equal(await main(argv, { out: () => {}, err: () => {}, train: 2 }), 0);
  const written = JSON.parse(readFileSync(join(dir, 'v4.json'), 'utf8')) as { tasks: Record<string, unknown>[] };
  // the parsed form really differs from the raw one, so this test can fail
  assert.notEqual(JSON.stringify(parseTaskSet(v3raw).tasks[2]), JSON.stringify(v3raw.tasks[2]));
  assert.deepEqual(written.tasks.slice(2).map((t) => JSON.stringify(t)), v3raw.tasks.slice(2).map((t) => JSON.stringify(t)));
  assert.equal(parseTaskSet(written).version, 4);
});
