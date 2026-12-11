// Evolution step 15 (S15-R2): the pool selector, the rules hash and the code pins. Fixtures are synthetic (9xx ids, made-up shas); nothing real is named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPoolOf, checkPins, checkPool, codePins, PINNED, POOL_UNREADABLE, resolveBuildPool, resolvePool, rulesSha256, stepPoolPath } from './rules.ts';
import type { StepRules, StepRules2 } from '../../../shared/contracts/src/evolve-steps.ts';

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

// ---- step 16 (S16-R3): a build pool is the step's pool file ----

const PBASE = 'c'.repeat(40);
const POOL_IDS = ['t923', 't921', 't922', 't924'];
const poolFile = (o: { ids?: string[]; base?: string; version?: number; split?: string } = {}) => JSON.stringify({ version: o.version ?? 3, benchBase: o.base ?? PBASE, tasks: (o.ids ?? POOL_IDS).map((id) => ({ ...task(id, 'train'), split: o.split ?? 'train' })) });
const buildRules = (pin: boolean, bytes = poolFile()): StepRules2 => ({
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA'] },
  pool: { source: 'build', build: { base: PBASE, missionFrom: 900, missionTo: 950, excludeCommitted: true, maxCandidates: 50 },
    ...(pin ? { poolSha256: sha([...POOL_IDS].sort()), poolCount: POOL_IDS.length, poolFileSha256: createHash('sha256').update(bytes).digest('hex') } : {}) },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 8, powerBound: 0.5, currentSet: { version: 5, base: BASE } }, calibration: { trainRuns: 16 }, reviews: { perDay: 0 },
});
/** a runner root with <root>/steps/<n>/pool.json */
function runnerRoot(n: number, bytes: string | null): string {
  const root = mkdtempSync(join(tmpdir(), 'rules-runner-root-'));
  if (bytes !== null) { mkdirSync(dirname(stepPoolPath(root, n)), { recursive: true }); writeFileSync(stepPoolPath(root, n), bytes); }
  return root;
}

test('step 16: resolvePool on a build pool reads <root>/steps/<n>/pool.json: sorted ids, the ids\' hash, the count; checkPool is ok only for the pinned file', () => {
  const bytes = poolFile();
  const root = runnerRoot(916, bytes);
  try {
    assert.equal(stepPoolPath(root, 916), join(root, 'steps', '916', 'pool.json'));
    assert.deepEqual(buildPoolOf(buildRules(true))?.build.base, PBASE);
    assert.equal(buildPoolOf(rules()), null);
    const r = resolvePool(buildRules(true), root, 916);
    assert.deepEqual(r.ids, [...POOL_IDS].sort());
    assert.deepEqual([r.count, r.sha256], [4, sha([...POOL_IDS].sort())]);
    assert.equal(checkPool(buildRules(true), root, 916), 'ok');
    // the step number is part of the path; without it, or for another step, there is no pool
    assert.equal(checkPool(buildRules(true), root), 'pool-changed');
    assert.equal(checkPool(buildRules(true), root, 917), 'pool-changed');
    assert.throws(() => resolvePool(buildRules(true), root), new RegExp(POOL_UNREADABLE.slice(0, 20)));
    // an unpinned build pool has no pool yet: never ok, never resolved
    assert.equal(checkPool(buildRules(false), root, 916), 'pool-changed');
    assert.throws(() => resolvePool(buildRules(false), root, 916), /cannot be resolved/);
    // a reserve pool ignores `step`
    assert.equal(checkPool(rules(), tree(), 916), 'ok');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('step 16: a build pool file that differs from its pins, or is not a pool, is pool-changed with a fixed text (no id, no content)', () => {
  const pinnedOn = poolFile();
  const cases: [string, string | null, StepRules2][] = [
    ['the bytes changed (same ids)', pinnedOn.replace('"version":3', '"version": 3'), buildRules(true, pinnedOn)],
    ['an id added (the file hash is its own, the ids\' hash and the count are the pinned ones)', poolFile({ ids: [...POOL_IDS, 't925'] }), buildRules(true, poolFile({ ids: [...POOL_IDS, 't925'] }))],
    ['another base', poolFile({ base: 'd'.repeat(40) }), buildRules(true, poolFile({ base: 'd'.repeat(40) }))],
    ['version 4', poolFile({ version: 4 }), buildRules(true, poolFile({ version: 4 }))],
    ['a holdout task', poolFile({ split: 'holdout' }), buildRules(true, poolFile({ split: 'holdout' }))],
    ['a repeated id', poolFile({ ids: ['t921', 't921', 't922', 't923'] }), buildRules(true, poolFile({ ids: ['t921', 't921', 't922', 't923'] }))],
    ['not JSON', '{"tasks":[{"id":"t921', buildRules(true)],
    ['missing', null, buildRules(true)],
  ];
  for (const [name, bytes, rules] of cases) {
    const root = runnerRoot(916, bytes);
    try {
      assert.equal(checkPool(rules, root, 916), 'pool-changed', name);
      try { resolvePool(rules, root, 916); assert.fail(`${name}: resolved`); } catch (e) { assert.equal((e as Error).message, POOL_UNREADABLE, name); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  // the pure checker takes what fx.stepPool answers
  const r = buildRules(true);
  const raw = JSON.parse(poolFile()) as unknown;
  const fileSha = (r.pool as { poolFileSha256: string }).poolFileSha256;
  assert.equal(resolveBuildPool(r, { raw, sha256: fileSha }).count, 4);
  assert.throws(() => resolveBuildPool(r, { raw, sha256: 'f'.repeat(64) }), new RegExp(POOL_UNREADABLE.slice(0, 20)));
  assert.throws(() => resolveBuildPool(rules(), { raw, sha256: fileSha }), /cannot be resolved/);
});

test('step 16: rulesSha256 takes schema 2 rules; the pin fields are part of a version\'s hash', () => {
  assert.notEqual(rulesSha256(buildRules(true)), rulesSha256(buildRules(false)));
  assert.equal(rulesSha256(buildRules(true)), rulesSha256(structuredClone(buildRules(true))));
});

test('final review M9: every PINNED path is a file of the real tree (from the repository root), is shipped by install.sh (never in its rm list), and the real tree\'s pins cover exactly PINNED', () => {
  const repo = fileURLToPath(new URL('../../..', import.meta.url));
  for (const p of PINNED) assert.ok(existsSync(join(repo, p)) && statSync(join(repo, p)).isFile(), `a pinned path is missing from the tree: ${p}`);
  // install.sh exports evolve/ only: a pinned path elsewhere would never be installed
  for (const p of PINNED) assert.ok(p.startsWith('evolve/'), `a pinned path outside evolve/: ${p}`);
  const removed = [...readFileSync(join(repo, 'evolve', 'install.sh'), 'utf8').matchAll(/^\s*rm -f ([^\n]*)$/gm)].flatMap((m) => [...m[1]!.matchAll(/"\$tmp\/([^"]+)"/g)].map((x) => x[1]!));
  assert.ok(removed.length > 0, 'install.sh\'s removal list is read');
  for (const p of PINNED) assert.ok(!removed.includes(p), `install.sh removes a pinned path: ${p}`);
  const pins = codePins(repo);
  assert.deepEqual(Object.keys(pins).sort(), [...PINNED].sort());
  assert.deepEqual(checkPins(pins, repo), []);
});
