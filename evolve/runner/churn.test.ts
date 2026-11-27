// Anti-churn (churn.ts): areas of a change, blocked patches and blocked areas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaBlocked, areasOf, blockedAreas, blockedPatch, CHURN_STEPS, churnKind } from './churn.ts';
import type { ChurnEntry } from './churn.ts';

const sha = (c: string) => c.repeat(40);
const pid = (c: string) => c.repeat(40);
const e = (kind: ChurnEntry['kind'], commit: string, areas: string[], patchId = pid('9'), mission = 'M-1'): ChurnEntry =>
  ({ at: '2026-11-27T10:00:00.000Z', kind, mission, commit, patchId, areas });

test('areasOf: web/src/features/mission/EvolveReport.tsx → web/src/features/mission; README.md → .; a rename gives both dirs', () => {
  assert.deepEqual(areasOf([{ path: 'web/src/features/mission/EvolveReport.tsx', status: 'M' }]), ['web/src/features/mission']);
  assert.deepEqual(areasOf([{ path: 'README.md', status: 'M' }]), ['.']);
  assert.deepEqual(areasOf([{ path: 'web/src/features/mission/deep/er/x.tsx', status: 'A' }]), ['web/src/features/mission'], 'cut to 4 segments');
  assert.deepEqual(areasOf([{ path: 'server/src/b.ts', status: 'R', oldPath: 'web/src/a.ts' }]), ['server/src', 'web/src']);
  assert.deepEqual(areasOf([{ path: 'web/src/a.ts', status: 'M' }, { path: 'web/src/b.ts', status: 'M' }, { path: 'a.md', status: 'D' }]), ['.', 'web/src']);
  assert.deepEqual(areasOf([]), []);
});

test('blockedAreas needs two distinct rolled_back|reverted commits; rejected entries never block an area', () => {
  const A = 'web/src/features/mission';
  assert.deepEqual(blockedAreas([e('rolled_back', sha('1'), [A])]), []);
  assert.deepEqual(blockedAreas([e('rolled_back', sha('1'), [A]), e('rolled_back', sha('1'), [A])]), [], 'the same commit twice is one');
  assert.deepEqual(blockedAreas([e('rolled_back', sha('1'), [A, 'web/src']), e('reverted', sha('2'), [A])]), [A]);
  assert.deepEqual(blockedAreas([e('rejected', sha('1'), [A]), e('rejected', sha('2'), [A]), e('rejected', sha('3'), [A])]), []);
  assert.deepEqual(blockedAreas([e('rejected', sha('1'), [A]), e('rolled_back', sha('2'), [A])]), []);
  assert.deepEqual(blockedAreas([e('rolled_back', sha('1'), ['b', 'a']), e('rolled_back', sha('2'), ['a', 'b'])]), ['a', 'b'], 'sorted');
});

test('areaBlocked matches parent, child and equal paths, not siblings', () => {
  const ent = [e('rolled_back', sha('1'), ['web/src/a']), e('reverted', sha('2'), ['web/src/a'])];
  assert.equal(areaBlocked(ent, ['web/src/a']), 'web/src/a');
  assert.equal(areaBlocked(ent, ['web/src/a/x.tsx']), 'web/src/a', 'child');
  assert.equal(areaBlocked(ent, ['web/src']), 'web/src/a', 'parent');
  assert.equal(areaBlocked(ent, ['web/src/a/**']), 'web/src/a', 'glob suffix stripped');
  assert.equal(areaBlocked(ent, ['web/src/a/']), 'web/src/a');
  assert.equal(areaBlocked(ent, ['web/src/ab']), null, 'sibling');
  assert.equal(areaBlocked(ent, ['web/src/ab/x.ts', 'server/src']), null);
  assert.equal(areaBlocked([e('rejected', sha('1'), ['web/src/a']), e('rejected', sha('2'), ['web/src/a'])], ['web/src/a']), null);
});

test('M4 (Task 5 review): a whole-repo area (**, *, ., /, ./, empty) is the repo root and overlaps every blocked directory; a leading ./ is normalised', () => {
  const ent = [e('rolled_back', sha('1'), ['web/src/a']), e('reverted', sha('2'), ['web/src/a'])];
  for (const a of ['**', '*', '.', '/', './', '', './**', '/**', './/']) assert.equal(areaBlocked(ent, [a]), 'web/src/a', JSON.stringify(a));
  assert.equal(areaBlocked(ent, ['./web/src/a/x.tsx']), 'web/src/a', 'a leading ./ is stripped');
  assert.equal(areaBlocked(ent, ['./web/src/ab']), null, 'still not a sibling');
  // a blocked root ('.': root files reverted twice) is overlapped by a whole-repo area
  const root = [e('rolled_back', sha('1'), ['.']), e('reverted', sha('2'), ['.'])];
  assert.equal(areaBlocked(root, ['**']), '.');
  assert.equal(areaBlocked([], ['**']), null, 'nothing blocked → nothing to overlap');
});

test('blockedPatch: the newest entry with the same patch id (any kind); an empty id never matches', () => {
  const ent = [e('rejected', sha('1'), ['x'], pid('a'), 'M-1'), e('rolled_back', sha('2'), ['x'], pid('a'), 'M-2'), e('rejected', sha('3'), ['x'], '', 'M-3')];
  assert.equal(blockedPatch(ent, pid('a'))?.mission, 'M-2');
  assert.equal(blockedPatch(ent, pid('b')), null);
  assert.equal(blockedPatch(ent, ''), null);
});

test('churnKind: rejected at checks → rejected; at backup → null; rolled_back → rolled_back; live → null', () => {
  assert.deepEqual([...CHURN_STEPS], ['build', 'checks', 'boot', 'start', 'smoke']);
  assert.equal(churnKind('rejected', 'checks'), 'rejected');
  assert.equal(churnKind('rejected', 'build'), 'rejected');
  assert.equal(churnKind('rejected', 'smoke'), 'rejected');
  for (const s of ['lock', 'classify', 'base', 'backup', 'migrate', 'drain', undefined]) assert.equal(churnKind('rejected', s), null, String(s));
  assert.equal(churnKind('rolled_back', 'watch'), 'rolled_back');
  assert.equal(churnKind('reverted'), 'reverted');
  for (const o of ['live', 'needs_owner', 'failed', 'unclear']) assert.equal(churnKind(o, 'checks'), null, o);
});
