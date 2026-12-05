// Step 13 (Task 6, S13-R1): the reserve transform on synthetic fixtures only (ids t101…; never an id of a real file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reserveOf, main } from './reserve.ts';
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
