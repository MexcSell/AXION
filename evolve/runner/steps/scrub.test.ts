// Evolution step 15 (S15-R9): the step scrubber and the summary scrub. Fixtures are synthetic (9xx ids and missions); nothing real is named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCRUB_UNREADABLE, scrubSummary, stepScrubber } from './scrub.ts';

const task = (id: string, mission: string, extra: Record<string, unknown> = {}) =>
  ({ id, split: 'train', missions: [mission], request: 'r', revertPatch: 'p', judgeTests: ['server/test/synthetic-check-9xx.test.ts'], judgeFiles: {}, hiddenTests: [], ...extra });
function dirs() {
  const root = mkdtempSync(join(tmpdir(), 'scrub-test-'));
  const bench = join(root, 'evolve', 'bench');
  const stepsDir = join(root, 'steps');
  mkdirSync(bench, { recursive: true });
  mkdirSync(join(stepsDir, '901'), { recursive: true });
  writeFileSync(join(bench, 'tasks.json'), JSON.stringify({ benchBase: 'a'.repeat(40), version: 5, tasks: [task('t901', 'M-9001')], skipped: [] }));
  writeFileSync(join(bench, 'reserve.json'), JSON.stringify({ benchBase: 'a'.repeat(40), version: 4, tasks: [task('t902', 'M-9002')] }));
  return { root, stepsDir, bench, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('stepScrubber hides the committed sets and reserves', () => {
  const d = dirs();
  try {
    const s = stepScrubber(d.root, d.stepsDir);
    assert.equal(s('see t901 and t902 and mission M-9001, M-9002'), 'see [task] and [task] and mission [task], [task]');
    assert.equal(s('nothing to hide t903'), 'nothing to hide t903');
  } finally { d.done(); }
});

test('stepScrubber hides a 9xx id that appears only in steps/<n>/qualified.json, and in a build output of a subdirectory', () => {
  const d = dirs();
  try {
    assert.equal(stepScrubber(d.root, d.stepsDir)('t903 is new'), 't903 is new', 'before the file exists, nothing hides it');
    writeFileSync(join(d.stepsDir, '901', 'qualified.json'), JSON.stringify([task('t903', 'M-9003')]));
    mkdirSync(join(d.stepsDir, '901', 'out'));
    writeFileSync(join(d.stepsDir, '901', 'out', 'reserve-out.json'), JSON.stringify({ tasks: [task('t904', 'M-9004', { checkNames: ['synthetic check name 9xx'] })], dropTests: ['server/test/dropped-9xx.test.ts'] }));
    writeFileSync(join(d.stepsDir, '901', 'build.log'), 'not json at all');
    const s = stepScrubber(d.root, d.stepsDir);
    assert.equal(s('t903 and M-9003'), '[task] and [task]');
    assert.equal(s('t904, M-9004, "synthetic check name 9xx" and dropped-9xx.test.ts'), '[task], [task], "[task]" and [task]');
    assert.equal(s('t905'), 't905');
  } finally { d.done(); }
});

test('stepScrubber stops (a fixed text, no content) on a task file it cannot parse, and works with no steps directory', () => {
  const d = dirs();
  try {
    writeFileSync(join(d.stepsDir, '901', 'qualified.json'), '{ "id": "t903", broken');
    assert.throws(() => stepScrubber(d.root, d.stepsDir), (e: Error) => e.message === SCRUB_UNREADABLE && !/t903/.test(e.message));
    assert.equal(stepScrubber(d.root, join(d.root, 'no-such-dir'))('t901'), '[task]');
  } finally { d.done(); }
});

test('scrubSummary drops an object value, scrubs a string, keeps numbers, booleans and number lists', () => {
  const scrub = (x: string) => x.replace(/t901/g, '[task]');
  const r = scrubSummary({ n: 3, ok: true, rates: [0.5, 1], reason: 'ran t901 twice', nested: { a: 1 }, nothing: null, mixed: [1, 'a'], bad: Number.NaN }, scrub);
  assert.deepEqual(r, { n: 3, ok: true, rates: [0.5, 1], reason: 'ran [task] twice' });
  assert.deepEqual(scrubSummary({ t902: 1, keep: 2 }, scrub), { t902: 1, keep: 2 }, 'a key the scrubber does not change stays');
  assert.deepEqual(scrubSummary({ reason: 'x'.repeat(200) }, scrub), { reason: 'x'.repeat(80) }, 'a string is cut to the summary limit');
});

test('scrubSummary is null when the shape is wrong (not an object, a bad key, too many keys, a string under a key outside the allow-list)', () => {
  const id = (x: string) => x;
  assert.equal(scrubSummary({ other: 'x' }, id), null);
  assert.equal(scrubSummary([] as never, id), null);
  assert.equal(scrubSummary(null as never, id), null);
  assert.equal(scrubSummary({ 'bad key': 1 }, id), null);
  assert.equal(scrubSummary(Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`k${i}`, i])), id), null);
});

test('a key the scrubber would change is dropped', () => {
  assert.deepEqual(scrubSummary({ t901x: 1, ok: 2 }, (x) => x.replace('t901x', '[task]')), { ok: 2 });
});

test('stepScrubber normalizes like cleanText: an id split by a zero-width space, a fullwidth id and a soft-hyphen mission are all hidden', () => {
  const d = dirs();
  try {
    const s = stepScrubber(d.root, d.stepsDir);
    assert.equal(s('a t9\u200B01 b'), 'a [task] b');
    assert.equal(s('a \uFF54\uFF19\uFF10\uFF11 b'), 'a [task] b', 'fullwidth t901');
    assert.equal(s('M\u200B-9001 and M-90\u00AD02'), '[task] and [task]');
    assert.deepEqual(scrubSummary({ reason: 'ran t9\u200B01' }, s), { reason: 'ran [task]' });
  } finally { d.done(); }
});

test('stepScrubber reads build-tasks\' --qualified-out shape ({version, benchBase, dropTests, qualifying}) and every list of a file at once', () => {
  const d = dirs();
  try {
    writeFileSync(join(d.stepsDir, '901', 'qualified-out.json'), JSON.stringify({ version: 3, benchBase: 'a'.repeat(40), dropTests: [], qualifying: [task('t906', 'M-9006', { checkNames: ['synthetic qualifying check 9xx'] })] }));
    let s = stepScrubber(d.root, d.stepsDir);
    assert.equal(s('t906, M-9006 and "synthetic qualifying check 9xx"'), '[task], [task] and "[task]"');
    writeFileSync(join(d.stepsDir, '901', 'both.json'), JSON.stringify({ tasks: [task('t907', 'M-9007')], qualifying: [task('t908', 'M-9008')], qualified: [task('t909', 'M-9009')] }));
    s = stepScrubber(d.root, d.stepsDir);
    assert.equal(s('t907 t908 t909 M-9007 M-9008 M-9009'), '[task] [task] [task] [task] [task] [task]');
  } finally { d.done(); }
});
