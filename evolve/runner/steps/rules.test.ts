// Evolution step 15 (S15-R2): the pool selector, the rules hash and the code pins. Fixtures are synthetic (9xx ids, made-up shas); nothing real is named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkPins, checkPool, codePins, PINNED, resolvePool, rulesSha256 } from './rules.ts';
import type { StepRules } from '../../../shared/contracts/src/evolve-steps.ts';

const BASE = 'a'.repeat(40);
const task = (id: string, split: 'train' | 'holdout') => ({ id, split, missions: ['M-9'], request: 'r', revertPatch: 'p', judgeTests: [], judgeFiles: {}, hiddenTests: [] });
/** a temp tree with evolve/bench/: reserve v4 (901..905), tasks v5 (train 901, holdout 902; 950 only here), and v4 of the tasks (train 903) */
function tree(): string {
  const root = mkdtempSync(join(tmpdir(), 'rules-test-'));
  const bench = join(root, 'evolve', 'bench');
  mkdirSync(bench, { recursive: true });
  const put = (n: string, o: unknown) => writeFileSync(join(bench, n), JSON.stringify(o));
  put('reserve.json', { benchBase: BASE, version: 4, tasks: ['t901', 't902', 't903', 't904', 't905'].map((id) => task(id, 'train')) });
  put('reserve-v1.json', { benchBase: 'b'.repeat(40), version: 3, tasks: [task('t999', 'train')] });
  put('tasks.json', { benchBase: BASE, version: 5, tasks: [task('t901', 'train'), task('t902', 'holdout'), task('t950', 'train')] });
  put('tasks-v4.json', { benchBase: BASE, version: 4, tasks: [task('t903', 'train')] });
  return root;
}
const sha = (ids: string[]) => createHash('sha256').update(ids.join('\n')).digest('hex');
const rules = (o: { splits?: ('train' | 'holdout')[]; sha?: string; count?: number; exclude?: number } = {}): StepRules => {
  const splits = o.splits ?? ['train', 'holdout'];
  return {
    schema: 1,
    pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: o.exclude ?? 5, splits }, poolSha256: o.sha ?? sha(['t903', 't904', 't905']), poolCount: o.count ?? 3 },
    screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
    select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
    calibration: { trainRuns: 16 },
    reviews: { perDay: 3 },
  };
};

test('resolvePool subtracts both splits of the excluded set (and only the named ones)', () => {
  const root = tree();
  try {
    const both = resolvePool(rules(), root);
    assert.deepEqual(both.ids, ['t903', 't904', 't905']);
    assert.equal(both.count, 3);
    assert.equal(both.sha256, sha(['t903', 't904', 't905']));
    assert.deepEqual(resolvePool(rules({ splits: ['train'] }), root).ids, ['t902', 't903', 't904', 't905'], 'only the train split is subtracted');
    assert.deepEqual(resolvePool(rules({ splits: ['holdout'] }), root).ids, ['t901', 't903', 't904', 't905']);
    // the excluded set of another version (a file of its own: version 4 of the tasks)
    assert.deepEqual(resolvePool(rules({ exclude: 4 }), root).ids, ['t901', 't902', 't904', 't905']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('resolvePool reads an old reserve by its version field (reserve-v1.json holds version 3), and refuses a missing version with a fixed text', () => {
  const root = tree();
  try {
    const r = rules();
    r.pool.reserveVersion = 3;
    assert.deepEqual(resolvePool(r, root).ids, ['t999']);
    r.pool.reserveVersion = 7;
    assert.throws(() => resolvePool(r, root), (e: Error) => /cannot be resolved/.test(e.message) && !/t9\d\d/.test(e.message));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('checkPool: ok when the hash and count match; a changed reserve, count, hash or base gives pool-changed', () => {
  const root = tree();
  try {
    assert.equal(checkPool(rules(), root), 'ok');
    assert.equal(checkPool(rules({ count: 4 }), root), 'pool-changed');
    assert.equal(checkPool(rules({ sha: 'c'.repeat(64) }), root), 'pool-changed');
    const other = rules();
    other.pool.benchBase = 'd'.repeat(40);
    assert.equal(checkPool(other, root), 'pool-changed');
    // the reserve gains a task: the same rules no longer resolve to the same pool
    const f = join(root, 'evolve', 'bench', 'reserve.json');
    writeFileSync(f, JSON.stringify({ benchBase: BASE, version: 4, tasks: ['t901', 't902', 't903', 't904', 't905', 't906'].map((id) => task(id, 'train')) }));
    assert.equal(checkPool(rules(), root), 'pool-changed');
    writeFileSync(f, '{ not json');
    assert.equal(checkPool(rules(), root), 'pool-changed', 'an unreadable file is a changed pool');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rulesSha256 is the sha256 of the canonical JSON and is stable under key order', () => {
  const a = rules();
  const b = JSON.parse(JSON.stringify(a)) as StepRules;
  const reordered = { reviews: b.reviews, calibration: b.calibration, select: { powerBound: 0.5, trainSize: 16, pickHigh: 0.85, pickLow: 0.2 }, screening: b.screening, pool: b.pool, schema: 1 } as StepRules;
  assert.equal(rulesSha256(reordered), rulesSha256(a));
  assert.match(rulesSha256(a), /^[0-9a-f]{64}$/);
  const changed = rules({ count: 4 });
  assert.notEqual(rulesSha256(changed), rulesSha256(a));
});

test('codePins equal `git hash-object` of each pinned file; checkPins names a changed, a missing and an unpinned one', () => {
  const root = mkdtempSync(join(tmpdir(), 'pins-test-'));
  try {
    PINNED.forEach((p, i) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), `// synthetic module ${i}\nexport const x = ${i};\n`); });
    const pins = codePins(root);
    assert.deepEqual(Object.keys(pins).sort(), [...PINNED].sort());
    for (const p of PINNED) assert.equal(pins[p], execFileSync('git', ['hash-object', join(root, p)], { encoding: 'utf8' }).trim(), p);
    assert.deepEqual(checkPins(pins, root), []);
    writeFileSync(join(root, PINNED[1]), '// changed\n');
    assert.deepEqual(checkPins(pins, root), [PINNED[1]]);
    const missingPin = { ...pins };
    delete missingPin[PINNED[0]];
    assert.deepEqual(checkPins(missingPin, root), [PINNED[0], PINNED[1]].sort(), 'a pinned path the pins lack differs');
    rmSync(join(root, PINNED[2]));
    assert.ok(checkPins(pins, root).includes(PINNED[2]), 'a file that is gone differs');
    assert.deepEqual(checkPins({ ...pins, '../etc/passwd': '1'.repeat(40) }, root).includes('../etc/passwd'), true, 'a path outside the tree is never read, it differs');
    assert.throws(() => codePins(root), /cannot be read/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('checkPins({}) names every pinned path (an empty pin set is never ok)', () => {
  const root = mkdtempSync(join(tmpdir(), 'pins-empty-test-'));
  try {
    PINNED.forEach((p) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), 'x\n'); });
    assert.deepEqual(checkPins({}, root), [...PINNED].sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});
