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

// ---- Step 14 (Task 4, S14-R4): selectNext on synthetic fixtures only (ids t9xx, missions M-9xx: outside the real mission range). The logic tests run prev v3 → v4
// (parseTaskSet accepts both today); the version 5 output has its own test.
import { selectNext } from './reselect.ts';

const B14 = 'c'.repeat(40);
const LEFT = 'left out: less informative';
type V = 2 | 3 | 4;
const prevSet = (train: number[], holdout: number[], version: V = 3, skipped: { mission: string; why: string }[] = []): BenchTaskSet => ({
  benchBase: B12, built: 'prev', tasks: [...train.map((n) => task(n)), ...holdout.map((n) => task(n, 'holdout'))], skipped, dropTests: DROP, version,
});
const reserveOf = (ns: (number | BenchTask)[], version: V = 3): BenchTaskSet => ({ benchBase: B13, built: 'r', tasks: ns.map((n) => (typeof n === 'number' ? task(n) : n)), skipped: [], dropTests: DROP, version });
/** the rebuilt content of task n: other texts and judge paths, the same missions; no split (as the build writes it) */
const rebuiltOf = (n: number, missions = [`M-${n}`]) => ({
  id: `t${n}`, missions, request: `rebuilt request ${n}`, revertPatch: `diff --git a/y b/y\nrebuilt ${n}\n`,
  judgeTests: [`web/scripts/api-r${n}.mjs`], judgeFiles: { [`web/scripts/api-r${n}.mjs`]: `// rebuilt ${n}\n` }, hiddenTests: [], checkNames: [`name-${n}`],
});
const qualifiedOf = (ns: number[], extra: Record<string, unknown>[] = []) => ({ version: 3, benchBase: 'd'.repeat(40), dropTests: DROP, qualifying: [...ns.map((n) => rebuiltOf(n)), ...extra] });
const nx = { benchBase: B14, built: '2026-12-06T00:00:00.000Z' };
/** the older sets selectNext needs for a prev of version v (v1 has no version field; one old reserve per version 3..v-1): synthetic ids 970 and up */
const oldFor = (v: number): BenchTaskSet[] => {
  let n = 970;
  const mk = (ver: V | undefined): BenchTaskSet => { const x = prevSet([n], [n + 1]); n += 2; return { ...x, version: ver }; };
  const out: BenchTaskSet[] = [mk(undefined)];
  for (let k = 2; k < v; k++) { out.push(mk(k as V)); if (k >= 3) out.push(mk(k as V)); }
  return out;
};
const OLD3 = oldFor(3);
const trainIds = (s: BenchTaskSet) => s.tasks.filter((t) => t.split === 'train').map((t) => t.id);
const holdIds = (s: BenchTaskSet) => s.tasks.filter((t) => t.split === 'holdout').map((t) => t.id);
const msg = (f: () => unknown) => { try { f(); } catch (e) { return (e as Error).message; } return assert.fail('did not throw'); };
const noId = (m: string) => assert.ok(!/t\d\d\d|M-\d\d\d/.test(m), m);

test('selectNext: train candidates are prev\'s rebuilt train tasks (qualified content, prev id) and the reserve, with their counts', () => {
  const prev = prevSet([901, 902, 903], [951]);
  const r = selectNext({ ...nx, prev, qualified: qualifiedOf([901, 902, 951]), reserve: reserveOf([921]), old: OLD3, train: 3, holdout: 1,
    counts: counts({ 901: [1, 3], 902: [2, 3], 903: [1, 2], 921: [1, 2] }) });
  // 903 did not requalify: never a candidate, whatever its counts
  assert.deepEqual(new Set(trainIds(r.set)), new Set(['t901', 't902', 't921']));
  const t901 = r.set.tasks.find((t) => t.id === 't901')!;
  assert.deepEqual(t901, { ...rebuiltOf(901), split: 'train' });
  assert.deepEqual(r.set.tasks.find((t) => t.id === 't921'), task(921));
});

test('selectNext: step 13\'s order; a prev task at 14 of 14 is replaced by a reserve task at 1 of 3', () => {
  const prev = prevSet([901, 902], [951]);
  const q = qualifiedOf([901, 902, 951]);
  const r = selectNext({ ...nx, prev, qualified: q, reserve: reserveOf([921, 922]), old: OLD3, train: 2, holdout: 1,
    counts: counts({ 901: [14, 14], 902: [9, 10], 921: [1, 3], 922: [0, 3] }) });
  // varying 921 (2/5: 6/25) beats varying 902 (10/12: 20/144); 901 (15/16) and 922 (1/5) do not vary
  assert.deepEqual(trainIds(r.set), ['t921', 't902']);
  assert.equal(r.replaced, 1);
  assert.equal(r.observedVarying, 2);
  assert.equal(r.prevObservedVarying, 1);
});

test('selectNext: ties follow the seeded order of the sorted candidate ids only (a dropped prev task is no candidate)', () => {
  const prev = prevSet([901, 902, 903, 904, 905], [951]);
  const reserve = reserveOf([921, 922, 923, 924, 925]);
  const cand = [901, 902, 903, 904, 921, 922, 923, 924, 925].map((n) => `t${n}`);
  const c = counts(Object.fromEntries([901, 902, 903, 904, 905, 921, 922, 923, 924, 925].map((n) => [n, [1, 2]])));
  const pos = new Map(seededOrder([...cand].sort().map((id) => ({ id })), SPLIT_SEED).map((x, i) => [x.id, i]));
  const expected = [...cand].sort((a, b) => pos.get(a)! - pos.get(b)!).slice(0, 5);
  const q = qualifiedOf([901, 902, 903, 904, 951]);
  const a = selectNext({ ...nx, prev, qualified: q, reserve, old: OLD3, counts: c, train: 5, holdout: 1 });
  assert.deepEqual(trainIds(a.set), expected);
  const b = selectNext({ ...nx, prev: { ...prev, tasks: [...prev.tasks].reverse() }, qualified: { ...q, qualifying: [...q.qualifying].reverse() }, reserve: { ...reserve, tasks: [...reserve.tasks].reverse() }, old: OLD3, counts: c, train: 5, holdout: 1 });
  assert.deepEqual(trainIds(b.set), expected);
});

test('selectNext: holdout is prev\'s holdout rebuilt, in prev\'s order, then the fill', () => {
  const prev = prevSet([901, 902], [953, 951, 952]);
  const r = selectNext({ ...nx, prev, qualified: qualifiedOf([901, 902, 951, 952, 953]), reserve: reserveOf([921]), old: OLD3, train: 2, holdout: 3,
    counts: counts({ 901: [1, 3], 902: [2, 3], 921: [3, 3] }) });
  assert.deepEqual(holdIds(r.set), ['t953', 't951', 't952']);
  assert.deepEqual(r.set.tasks.find((t) => t.id === 't951'), { ...rebuiltOf(951), split: 'holdout' });
  assert.equal(r.holdoutFilled, 0);
  // 921 was not chosen, holds no train mission, and is not needed: left out
  assert.deepEqual(r.set.skipped, [{ mission: 'M-921', why: LEFT }]);
});

test('selectNext: a missing holdout task is filled in seeded order, skipping a train mission of prev, of an older set and of the new train (Review Focus 5)', () => {
  // prev: train 901 (did not requalify), 902; holdout 951 (did not requalify), 952
  const prev = prevSet([901, 902], [951, 952], 4);
  const unchosen = [931, 932, 933, 934, 935];
  const order = seededOrder(unchosen.map((n) => ({ id: `t${n}` })), SPLIT_SEED).map((x) => Number(x.id.slice(1)));
  // the first three in seeded order each hold one kind of train mission; the fourth fills the slot
  const holds: Record<number, string[]> = {
    [order[0]]: [`M-${order[0]}`, 'M-901'], // a train mission of prev (a task that did not requalify)
    [order[1]]: [`M-${order[1]}`, 'M-941'], // a train mission of an older set
    [order[2]]: [`M-${order[2]}`, 'M-921'], // a mission of the new train
  };
  const reserve = reserveOf([921, ...unchosen.map((n) => task(n, 'train', holds[n] ?? [`M-${n}`]))], 4);
  // prev v4: tasks-v1..v3 and the old reserve (reserve-v1, version 3)
  const old: BenchTaskSet[] = [{ ...prevSet([941], [942]), version: undefined }, { ...prevSet([961], [962]), version: 2 }, { ...prevSet([963], [964]), version: 3 }, reserveOf([943])];
  const c = counts({ 901: [1, 2], 902: [1, 3], 921: [1, 2], 931: [0, 3], 932: [0, 3], 933: [0, 3], 934: [0, 3], 935: [0, 3] });
  const r = selectNext({ ...nx, prev, qualified: qualifiedOf([902, 952]), reserve, old, counts: c, train: 2, holdout: 2 });
  assert.deepEqual(trainIds(r.set).sort(), ['t902', 't921']);
  assert.deepEqual(holdIds(r.set), ['t952', `t${order[3]}`]);
  assert.equal(r.holdoutFilled, 1);
  // a holdout mission of an older set does not block the fill
  const holdOld = reserveOf([921, task(order[0], 'train', [`M-${order[0]}`, 'M-942']), ...unchosen.filter((n) => n !== order[0])], 4);
  const r2 = selectNext({ ...nx, prev, qualified: qualifiedOf([902, 952]), reserve: holdOld, old, counts: c, train: 2, holdout: 2 });
  assert.deepEqual(holdIds(r2.set), ['t952', `t${order[0]}`]);
  // an older reserve's tasks are train tasks: their missions block the fill too
  const holdRes = reserveOf([921, task(order[0], 'train', [`M-${order[0]}`, 'M-943']), ...unchosen.filter((n) => n !== order[0])], 4);
  const r3 = selectNext({ ...nx, prev, qualified: qualifiedOf([902, 952]), reserve: holdRes, old, counts: c, train: 2, holdout: 2 });
  assert.notEqual(holdIds(r3.set)[1], `t${order[0]}`);
});

test('selectNext: fewer fillable reserve tasks than the holdout needs throws a fixed text', () => {
  const prev = prevSet([901], [951, 952]);
  const reserve = reserveOf([921, task(922, 'train', ['M-922', 'M-901'])]);
  const m = msg(() => selectNext({ ...nx, prev, qualified: qualifiedOf([901]), reserve, old: OLD3, train: 1, holdout: 2, counts: counts({ 901: [1, 2], 921: [0, 3], 922: [0, 3] }) }));
  assert.equal(m, 'too few reserve tasks can fill the holdout');
});

test('selectNext: counts errors and repeated ids throw fixed texts with no id', () => {
  const prev = prevSet([901, 902], [951]);
  const q = qualifiedOf([901, 902, 951]);
  const full = counts({ 901: [1, 2], 902: [1, 2], 921: [1, 2] });
  const run = (over: Partial<Parameters<typeof selectNext>[0]>) => msg(() => selectNext({ ...nx, prev, qualified: q, reserve: reserveOf([921]), old: OLD3, counts: full, train: 2, holdout: 1, ...over }));
  const noCounts = run({ counts: counts({ 901: [1, 2], 902: [1, 2] }) });
  assert.equal(noCounts, 'a candidate has no counts');
  const dup = run({ reserve: reserveOf([902]) });
  assert.equal(dup, 'a task id is repeated among the previous set and the reserve');
  // a prev train task that did not requalify, and a prev holdout task, are checked too
  assert.equal(run({ qualified: qualifiedOf([901, 951]), reserve: reserveOf([902]) }), 'a task id is repeated among the previous set and the reserve');
  assert.equal(run({ reserve: reserveOf([951]) }), 'a task id is repeated among the previous set and the reserve');
  assert.equal(run({ benchBase: 'abc' }), 'the bench base is not a 40-hex commit id');
  const prevNoCounts = msg(() => selectNext({ ...nx, prev: prevSet([901, 902, 903], [951]), qualified: q, reserve: reserveOf([921]), old: OLD3, counts: full, train: 2, holdout: 1 }));
  assert.equal(prevNoCounts, 'a train task of the previous set has no counts');
  const others = [
    run({ counts: { ...full, t921: { solved: 3, of: 2 } } }),
    run({ train: 9 }),
    run({ qualified: { ...q, version: 2 } }),
    run({ qualified: { ...q, qualifying: [...q.qualifying, rebuiltOf(901)] } }),
    run({ qualified: { ...q, qualifying: [{ ...rebuiltOf(901), missions: ['M-999'] }, rebuiltOf(902), rebuiltOf(951)] } }),
    run({ qualified: { ...q, qualifying: [{ ...rebuiltOf(901), request: '' }, rebuiltOf(902), rebuiltOf(951)] } }),
    run({ reserve: { ...reserveOf([921]), version: 4 } }),
    run({ reserve: { ...reserveOf([921]), dropTests: ['server/test/other.test.ts'] } }),
    run({ holdout: 0 }),
  ];
  for (const m of [noCounts, dup, prevNoCounts, ...others]) noId(m);
  assert.equal(new Set(others).size, others.length);
});

test('selectNext: skipped keeps prev entries of no candidate, adds the fixed reason once per mission of each candidate left out, never a chosen mission', () => {
  const prev = prevSet([901, 902], [951], 3, [{ mission: 'M-960', why: 'old reason' }, { mission: 'M-921', why: 'no room' }, { mission: 'M-901', why: 'no room' }]);
  prev.tasks[1] = task(902, 'train', ['M-902', 'M-912']);
  const q = qualifiedOf([901, 951], [rebuiltOf(902, ['M-902', 'M-912'])]);
  // 951 did not requalify? no: it did; 923 fills nothing. 922 shares M-921 with the chosen 921
  const reserve = reserveOf([921, task(922, 'train', ['M-922', 'M-921']), 923]);
  const r = selectNext({ ...nx, prev, qualified: q, reserve, old: OLD3, train: 1, holdout: 1, counts: counts({ 901: [0, 3], 902: [0, 3], 921: [1, 3], 922: [0, 3], 923: [0, 3] }) });
  assert.deepEqual(trainIds(r.set), ['t921']);
  assert.deepEqual(r.set.skipped[0], { mission: 'M-960', why: 'old reason' });
  assert.deepEqual(r.set.skipped.slice(1).map((s) => s.mission).sort(), ['M-901', 'M-902', 'M-912', 'M-922', 'M-923']);
  assert.ok(r.set.skipped.slice(1).every((s) => s.why === LEFT));
  assert.ok(!r.set.skipped.some((s) => s.mission === 'M-921'));
});

test('selectNext: the output\'s drop list is the qualified file\'s (the build\'s), not the previous set\'s', () => {
  const NEW_DROP = ['server/test/x-drop-new.test.ts', 'web/scripts/api-drop-new.mjs'];
  const prev = prevSet([901, 902], [951]);
  const r = selectNext({ ...nx, prev, qualified: { ...qualifiedOf([901, 902, 951]), dropTests: NEW_DROP }, reserve: { ...reserveOf([921]), dropTests: NEW_DROP }, old: OLD3,
    train: 2, holdout: 1, counts: counts({ 901: [1, 2], 902: [1, 2], 921: [1, 2] }) });
  assert.notDeepEqual(prev.dropTests, NEW_DROP);
  assert.deepEqual(r.set.dropTests, NEW_DROP);
});

test('selectNext: a filled holdout task is chosen: its missions are never in skipped', () => {
  const prev = prevSet([901], [951]);
  const r = selectNext({ ...nx, prev, qualified: qualifiedOf([901]), reserve: reserveOf([921]), old: OLD3, train: 1, holdout: 1, counts: counts({ 901: [1, 2], 921: [0, 3] }) });
  assert.deepEqual(holdIds(r.set), ['t921']);
  assert.equal(r.set.tasks.find((t) => t.id === 't921')!.split, 'holdout');
  assert.deepEqual(r.set.skipped, []);
});

test('selectNext: the results are exact on a fixture', () => {
  // prev train 901..104 (904 did not requalify), holdout 951, 952 (952 did not requalify)
  const prev = prevSet([901, 902, 903, 904], [951, 952]);
  const reserve = reserveOf([921, 922, 923, 924]);
  const c = counts({ 901: [16, 16], 902: [3, 16], 903: [0, 16], 904: [8, 16], 921: [1, 3], 922: [2, 3], 923: [3, 3], 924: [0, 3] });
  const r = selectNext({ ...nx, prev, qualified: qualifiedOf([901, 902, 903, 951]), reserve, old: OLD3, counts: c, train: 4, holdout: 2 });
  // varying: 921 (2/5 → 6/25), 922 (3/5 → 6/25), 902 (4/18 → 56/324); the rest: 923, 924 (4/25) beat 901, 903 (17/324)
  assert.equal(r.observedVarying, 3);
  assert.equal(r.prevObservedVarying, 2);
  assert.equal(r.replaced, 3);
  assert.equal(r.prevDropped, 2);
  assert.equal(r.holdoutFilled, 1);
  assert.deepEqual(new Set(trainIds(r.set).slice(0, 2)), new Set(['t921', 't922']));
  assert.equal(trainIds(r.set)[2], 't902');
  const fourth = trainIds(r.set)[3];
  assert.ok(fourth === 't923' || fourth === 't924');
  assert.deepEqual(holdIds(r.set), ['t951', fourth === 't923' ? 't924' : 't923']);
  assert.equal(r.set.version, 4);
  assert.equal(r.set.benchBase, B14);
  assert.equal(r.set.built, nx.built);
  assert.deepEqual(r.set.dropTests, DROP);
  assert.deepEqual(parseTaskSet(JSON.parse(JSON.stringify(r.set))), r.set);
});

test('selectNext: v4 to v5 with the default sizes (16 train, 8 holdout); the output parses as version 5', () => {
  const tr = Array.from({ length: 16 }, (_, i) => 901 + i);
  const ho = Array.from({ length: 8 }, (_, i) => 951 + i);
  const prev = prevSet(tr, ho, 4);
  const res = Array.from({ length: 6 }, (_, i) => 921 + i);
  // 921, 922 (1 of 2) rank first, then prev's train (1 of 3); 923..206 (0 of 3) are left for the holdout fill
  const c = counts(Object.fromEntries([...tr.map((n) => [n, [1, 3]]), ...res.map((n) => [n, n <= 922 ? [1, 2] : [0, 3]])]));
  // one train and one holdout task did not requalify
  const r = selectNext({ ...nx, prev, qualified: qualifiedOf([...tr.slice(1), ...ho.slice(1)]), reserve: reserveOf(res, 4), old: oldFor(4), counts: c });
  assert.equal(r.set.version, 5);
  assert.equal(trainIds(r.set).length, 16);
  assert.equal(holdIds(r.set).length, 8);
  assert.equal(r.holdoutFilled, 1);
  assert.equal(r.prevDropped, 2);
  assert.equal(r.replaced, 2);
  assert.equal(r.observedVarying, 16);
  assert.equal(r.prevObservedVarying, 16);
  const parsed = parseTaskSet(JSON.parse(JSON.stringify(r.set)));
  assert.equal(parsed.version, 5);
  assert.deepEqual(parsed, r.set);
});

test('reselect --next CLI: prints only the count line; writes like build-tasks; fixed texts on failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reselect-next-'));
  const w = (f: string, v: unknown) => { writeFileSync(join(dir, f), JSON.stringify(v)); return join(dir, f); };
  const prev = w('prev.json', prevSet([901, 902], [951, 952]));
  const qual = w('qualified.json', qualifiedOf([901, 902, 951]));
  const reserve = w('reserve.json', reserveOf([921, 922]));
  const oldFiles = OLD3.map((x, i) => w(`o${i}.json`, x));
  const old = oldFiles.join(',');
  const cnt = w('counts.json', counts({ 901: [0, 3], 902: [1, 3], 921: [1, 3], 922: [3, 3] }));
  const outFile = join(dir, 'next.json');
  const argv = ['--next', '--prev', prev, '--qualified', qual, '--reserve', reserve, '--old', old, '--counts', cnt, '--base', B14, '--out', outFile];
  const run = async (a: string[]) => { const out: string[] = []; const err: string[] = []; const code = await main(a, { out: (s) => out.push(s), err: (s) => err.push(s), now: () => 0, train: 2, holdout: 2 }); return { code, out, err }; };
  const ok = await run(argv);
  assert.equal(ok.code, 0, ok.err.join(''));
  assert.deepEqual(ok.out, ['v4: 2 train (2 observed varying; v3 had 1; 1 replaced), 2 holdout (1 filled); 1 of v3 did not requalify\n', 'ships: true\n']);
  const text = readFileSync(outFile, 'utf8');
  assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 1)}\n`);
  assert.equal(parseTaskSet(JSON.parse(text)).version, 4);
  // usage errors exit 2; a failure exits 1 with a fixed text and nothing on stdout
  assert.equal((await run(argv.slice(0, -2))).code, 2);
  assert.equal((await run(argv.map((x) => (x === B14 ? 'abc' : x)))).code, 2);
  assert.equal((await run(argv.map((x) => (x === old ? `${old},` : x)))).code, 2);
  w('counts.json', counts({ 901: [0, 3], 902: [1, 3], 921: [1, 3] }));
  const bad = await run(argv);
  assert.equal(bad.code, 1);
  assert.deepEqual(bad.out, []);
  assert.deepEqual(bad.err, ['reselect: a candidate has no counts\n']);
  // the step 13 form is unchanged
  assert.equal((await run(['--v3', prev, '--reserve', reserve, '--counts', cnt, '--base', B14])).code, 2);
});

// ---- Step 14 final fix wave: the too-few rule in code (S14-R4), one task per mission, the older sets complete ----
import { nextShips, NEXT_MIN_VARYING } from './reselect.ts';

test('nextShips (S14-R4 "if too few vary"): ships with at least 14 observed-varying train tasks, or more than the previous set has', () => {
  assert.equal(NEXT_MIN_VARYING, 14);
  assert.equal(nextShips(14, 15), true);
  assert.equal(nextShips(15, 15), true);
  assert.equal(nextShips(13, 12), true);
  assert.equal(nextShips(13, 13), false);
  assert.equal(nextShips(13, 14), false);
  assert.equal(nextShips(0, 0), false);
  // the default is the 16-task train; a smaller train cannot ask for more varying tasks than it has
  assert.equal(nextShips(13, 13, 16), false);
  assert.equal(nextShips(2, 2, 2), true);
  assert.equal(nextShips(1, 1, 2), false);
});

test('reselect --next CLI: a set that does not ship prints its counts and ships: false, exits 1 with a fixed text and writes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reselect-noship-'));
  const w = (f: string, v: unknown) => { writeFileSync(join(dir, f), JSON.stringify(v)); return join(dir, f); };
  const prev = w('prev.json', prevSet([901, 902], [951, 952]));
  const qual = w('qualified.json', qualifiedOf([901, 902, 951]));
  const reserve = w('reserve.json', reserveOf([921, 922]));
  const old = OLD3.map((x, i) => w(`o${i}.json`, x)).join(',');
  // 2 train tasks of 2 can vary at most 2; here only one chosen task varies and prev had one too: 1 vs 1 does not ship
  const cnt = w('counts.json', counts({ 901: [0, 3], 902: [1, 3], 921: [0, 3], 922: [3, 3] }));
  const outFile = join(dir, 'next.json');
  const out: string[] = []; const err: string[] = [];
  const code = await main(['--next', '--prev', prev, '--qualified', qual, '--reserve', reserve, '--old', old, '--counts', cnt, '--base', B14, '--out', outFile],
    { out: (s) => out.push(s), err: (s) => err.push(s), now: () => 0, train: 2, holdout: 2 });
  assert.equal(code, 1);
  assert.equal(out.length, 2);
  assert.ok(out[0].startsWith('v4: 2 train (1 observed varying; v3 had 1;'), out[0]);
  assert.equal(out[1], 'ships: false\n');
  assert.deepEqual(err, ['reselect: the new set does not ship: too few train tasks vary and not more than the previous set has; nothing written\n']);
  assert.throws(() => readFileSync(outFile, 'utf8'), /ENOENT/);
});

test('selectNext: a mission in two tasks of the output (train and holdout together) throws a fixed text with no id', () => {
  // the reserve's task 921 holds a mission of prev's kept holdout task 951
  const prev = prevSet([901], [951]);
  const reserve = reserveOf([task(921, 'train', ['M-921', 'M-951'])]);
  const m = msg(() => selectNext({ ...nx, prev, qualified: qualifiedOf([901, 951]), reserve, old: OLD3, train: 1, holdout: 1, counts: counts({ 901: [0, 3], 921: [1, 2] }) }));
  assert.equal(m, 'a mission is in more than one task of the new set');
  noId(m);
  // no shared mission: no throw
  assert.equal(selectNext({ ...nx, prev, qualified: qualifiedOf([901, 951]), reserve: reserveOf([921]), old: OLD3, train: 1, holdout: 1, counts: counts({ 901: [0, 3], 921: [1, 2] }) }).set.version, 4);
});

test('selectNext and the --next CLI: the older sets must be exactly one per version 1..prev-1 plus one old reserve per version 3..prev-1', async () => {
  const prev = prevSet([901], [951], 4);
  const base = { ...nx, prev, qualified: qualifiedOf([901, 951]), reserve: reserveOf([921], 4), train: 1, holdout: 1, counts: counts({ 901: [0, 3], 921: [1, 2] }) };
  const full = oldFor(4);
  assert.equal(full.length, 4);
  assert.equal(selectNext({ ...base, old: full }).set.version, 5);
  const FIXED = 'the older sets are not the sets and old reserves of every earlier version';
  // each one missing (v1, v2, v3, the old reserve: an old reserve is the second version-3 set) throws
  for (let i = 0; i < full.length; i++) assert.equal(msg(() => selectNext({ ...base, old: full.filter((_, j) => j !== i) })), FIXED, `without set ${i}`);
  assert.equal(msg(() => selectNext({ ...base, old: [] })), FIXED);
  assert.equal(msg(() => selectNext({ ...base, old: [...full, full[0]] })), FIXED);
  noId(FIXED);
  // the CLI refuses the same way: exit 1, the fixed text, nothing written
  const dir = mkdtempSync(join(tmpdir(), 'reselect-old-'));
  const w = (f: string, v: unknown) => { writeFileSync(join(dir, f), JSON.stringify(v)); return join(dir, f); };
  const files = full.map((x, i) => w(`o${i}.json`, x));
  const outFile = join(dir, 'next.json');
  const run = async (list: string[]) => {
    const out: string[] = []; const err: string[] = [];
    const code = await main(['--next', '--prev', w('prev.json', prev), '--qualified', w('q.json', qualifiedOf([901, 951])), '--reserve', w('r.json', reserveOf([921], 4)), '--old', list.join(','),
      '--counts', w('c.json', counts({ 901: [0, 3], 921: [1, 2] })), '--base', B14, '--out', outFile], { out: (s) => out.push(s), err: (s) => err.push(s), now: () => 0, train: 1, holdout: 1 });
    return { code, out, err };
  };
  const short = await run(files.slice(1));
  assert.equal(short.code, 1);
  assert.deepEqual(short.out, []);
  assert.deepEqual(short.err, [`reselect: ${FIXED}\n`]);
  assert.throws(() => readFileSync(outFile, 'utf8'), /ENOENT/);
  assert.equal((await run(files)).code, 0);
});
