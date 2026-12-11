// Step 4 (Task 5): the replay benchmark's task builder on a fixture repository (a tmp bare repo; never the real one). The
// judge is a fake Guard that reads the tree at the commit it is given: a fixture test file `// needs <path> <token>` passes
// only when <path> holds <token> at that commit (a test with no `needs` line always passes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { buildTasks, CANDIDATES, checkNamesOf, historyFacts, main, missionCommits, nearConstantMissionSets, parseArgs, parseWentLive, selectCandidates, selectTasks, selectV3, splitOf, splitStratified, TRAIN_SHARE } from './build-tasks.ts';
import type { JudgeRun, V3Summary } from './build-tasks.ts';
import { fileKind, parseTaskSet } from '../runner/bench.ts';
import type { BenchTaskSet } from '../runner/bench.ts';

const ENV = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', HOME: '/nonexistent',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (repo: string, args: string[], input?: string) => {
  const r = spawnSync('git', ['--git-dir', repo, ...args], { encoding: 'utf8', input, env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** a bare repo built commit by commit from a work dir; each step writes files (null deletes) and commits with a subject */
function fixture(repoDir?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'bench-build-'));
  const repo = repoDir ?? join(dir, 'repo.git');
  const work = join(dir, 'work');
  mkdirSync(work);
  git(repo, ['init', '-q', '--bare']);
  const env = { ...ENV, GIT_DIR: repo, GIT_WORK_TREE: work, GIT_INDEX_FILE: join(dir, 'idx') };
  const commit = (subject: string, files: Record<string, string | null>) => {
    for (const [p, c] of Object.entries(files)) {
      const f = join(work, p);
      if (c === null) { spawnSync('rm', ['-f', f]); continue; }
      mkdirSync(join(f, '..'), { recursive: true });
      writeFileSync(f, c);
    }
    for (const a of [['add', '-A'], ['commit', '-q', '--allow-empty', '-m', subject]]) {
      const r = spawnSync('git', a, { env, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    }
    return git(repo, ['rev-parse', 'HEAD']);
  };
  return { dir, repo, commit };
}

/** the fake Guard: every judge test file at `sha`; its `// needs <path> <token>` lines decide (missing file → fail) */
function fakeJudge(repo: string, calls: { ref: string; sha: string; judge: string[] }[] = []): JudgeRun {
  return async (ref, sha, judge) => {
    calls.push({ ref, sha, judge });
    // the ref was pushed and points at the commit
    assert.equal(git(repo, ['rev-parse', `refs/heads/${ref}`]), sha);
    const results = new Map<string, boolean>();
    for (const f of judge) {
      const t = spawnSync('git', ['--git-dir', repo, 'show', `${sha}:${f}`], { encoding: 'utf8', env: ENV });
      if (t.status !== 0) { results.set(f, false); continue; }
      const needs = [...t.stdout.matchAll(/^\/\/ needs (\S+) (\S+)$/gm)];
      results.set(f, needs.every(([, p, tok]) => {
        const s = spawnSync('git', ['--git-dir', repo, 'show', `${sha}:${p}`], { encoding: 'utf8', env: ENV });
        return s.status === 0 && s.stdout.includes(tok);
      }));
    }
    return { kind: 'ok', results };
  };
}

const lines = (...l: string[]) => `${l.join('\n')}\n`;

/** the standard history: a clean task (M-201), a conflicting one (M-203), a vacuous judge (M-204), a same-file stack (M-205+M-206) */
function world() {
  const f = fixture();
  f.commit('base', {
    'web/src/a.ts': lines('export const a = 0;'),
    'web/src/c.ts': lines('one', 'two', 'three'),
    'web/src/d.ts': lines('d'),
    'web/src/e.ts': lines('e0', 'x', 'y', 'z'),
    'web/scripts/_helper.mjs': lines('export const h = 1;'),
    'evolve/bench/README': lines('the task set lives here'),
    'web/docs/evolve/review.md': lines('M-201: FEATURE_A goes into web/src/a.ts'),
  });
  f.commit('evolve(M-201): add feature A', {
    'web/src/a.ts': lines('export const a = 0;', 'export const FEATURE_A = true;'),
    'web/scripts/api-a.mjs': lines('// needs web/src/a.ts FEATURE_A'),
    'web/scripts/_helper.mjs': lines('export const h = 2;'),
  });
  f.commit('evolve(M-203): feature C', {
    'web/src/c.ts': lines('one', 'FEATURE_C', 'three'),
    'web/scripts/api-c.mjs': lines('// needs web/src/c.ts FEATURE_C'),
  });
  // Claude Code's own fix on the same line (not a candidate): M-203's revert now conflicts
  f.commit('fix(c): FEATURE_C, renamed', { 'web/src/c.ts': lines('one', 'FEATURE_C_FIXED', 'three') });
  f.commit('evolve(M-204): feature D', {
    'web/src/d.ts': lines('d', 'FEATURE_D'),
    'web/scripts/api-d.mjs': lines('// checks nothing'),
  });
  f.commit('evolve(M-205): feature E1', {
    'web/src/e.ts': lines('e0 E1', 'x', 'y', 'z'),
    'server/test/e1.test.ts': lines('// needs web/src/e.ts E1'),
    'server/test/fixtures-e.ts': lines('export const fx = 1;'),
  });
  f.commit('evolve(M-206): feature E2 on the same line', {
    'web/src/e.ts': lines('e0 E1 E2', 'x', 'y', 'z'),
    'web/scripts/api-e2.mjs': lines('// needs web/src/e.ts E2'),
  });
  f.commit('Revert "evolve(M-207): never a mission commit"', { 'web/src/x.ts': lines('x') });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const requests = { 'M-201': 'Add feature A.', 'M-203': 'Add feature C.', 'M-204': 'Add feature D.', 'M-205': 'Add E1.', 'M-206': 'Add E2.', 'M-207': 'nothing' };
  return { ...f, base, requests, missions: ['M-201', 'M-202', 'M-203', 'M-204', 'M-205', 'M-206', 'M-207'] };
}

test('fileKind: tests, helpers (C5) and product files', () => {
  assert.equal(fileKind('web/scripts/api-a.mjs'), 'test');
  assert.equal(fileKind('web/scripts/_mission.mjs'), 'helper');
  assert.equal(fileKind('server/test/a/b.test.ts'), 'test');
  assert.equal(fileKind('server/test/helpers.ts'), 'helper');
  assert.equal(fileKind('server/test/fakes/x.ts'), 'helper');
  assert.equal(fileKind('web/scripts/api-e2e.sh'), 'product');
  assert.equal(fileKind('web/src/a.tsx'), 'product');
});

test('missionCommits: only subjects that start evolve(M-n): (a Revert "evolve(…)" is not one)', () => {
  const w = world();
  const m = missionCommits({ must: (a: string[]) => git(w.repo, a) + '\n', run: () => ({ code: 0, stdout: '', stderr: '' }) } as never, w.base);
  assert.deepEqual([...m.keys()].sort(), ['M-201', 'M-203', 'M-204', 'M-205', 'M-206']);
});

test('build: a clean revert → task; conflicting → skipped with why; vacuous judge → skipped; a same-file stack → one task', async () => {
  const w = world();
  const calls: { ref: string; sha: string; judge: string[] }[] = [];
  const set = await buildTasks({ repo: w.repo, base: w.base, requests: w.requests, judge: fakeJudge(w.repo, calls), missions: w.missions, log: () => {}, now: () => Date.parse('2026-11-29T12:00:00Z') });
  assert.equal(set.benchBase, w.base);
  assert.equal(set.built, '2026-11-29T12:00:00.000Z');
  assert.deepEqual(set.tasks.map((t) => t.id), ['t201', 't205-206']);

  // the clean task: product files only in the revert (the helper and the test stay as at the base), the judge with its base content
  const a = set.tasks[0];
  assert.deepEqual(a.missions, ['M-201']);
  assert.equal(a.request, 'Add feature A.');
  assert.deepEqual(a.judgeTests, ['web/scripts/api-a.mjs']);
  assert.deepEqual(a.judgeFiles, { 'web/scripts/api-a.mjs': lines('// needs web/src/a.ts FEATURE_A') });
  assert.match(a.revertPatch, /^diff --git a\/web\/src\/a\.ts b\/web\/src\/a\.ts$/m);
  assert.match(a.revertPatch, /^-export const FEATURE_A = true;$/m);
  assert.doesNotMatch(a.revertPatch, /_helper|api-a|evolve\/bench/);

  // the stack: M-205 alone conflicts (M-206 changed the same line); together they revert; the requests joined in order
  const e = set.tasks[1];
  assert.deepEqual(e.missions, ['M-205', 'M-206']);
  assert.equal(e.request, 'Add E1.\n\n---\n\nAdd E2.');
  assert.deepEqual(e.judgeTests.sort(), ['server/test/e1.test.ts', 'web/scripts/api-e2.mjs']);
  assert.match(e.revertPatch, /^-e0 E1 E2$/m);
  assert.match(e.revertPatch, /^\+e0$/m);
  assert.doesNotMatch(e.revertPatch, /fixtures-e/); // a server/test helper is never reverted

  const why = Object.fromEntries(set.skipped.map((s) => [s.mission, s.why]));
  assert.deepEqual(Object.keys(why).sort(), ['M-202', 'M-203', 'M-204', 'M-207']);
  assert.match(why['M-202'], /no commit/);
  assert.match(why['M-203'], /does not apply.*conflicts in web\/src\/c\.ts/);
  assert.match(why['M-204'], /pass on the reverted tree/);
  assert.match(why['M-207'], /no commit/);

  // the Guard ran the base once with every judge test, then each reverted tree with its own; every build ref is gone afterwards
  assert.equal(calls[0].ref, 'incoming/bench-build-base');
  // S4-R26: the base as a bench tree sees it (no web/docs/, no evolve/bench/; every test laid back on)
  assert.equal(git(w.repo, ['rev-parse', `${calls[0].sha}^`]), w.base);
  assert.equal(git(w.repo, ['ls-tree', '-r', '--name-only', calls[0].sha]).split('\n').filter((x) => /^(web\/docs|evolve\/bench)\//.test(x)).length, 0);
  assert.ok(git(w.repo, ['ls-tree', '-r', '--name-only', calls[0].sha]).includes('web/scripts/api-e2.mjs'));
  assert.deepEqual(set.dropTests, ['server/test/e1.test.ts', 'web/scripts/api-a.mjs', 'web/scripts/api-c.mjs', 'web/scripts/api-d.mjs', 'web/scripts/api-e2.mjs']);
  assert.deepEqual(set.tasks.map((t) => t.hiddenTests), [[], []]);
  assert.deepEqual(calls[0].judge, ['server/test/e1.test.ts', 'web/scripts/api-a.mjs', 'web/scripts/api-d.mjs', 'web/scripts/api-e2.mjs']);
  assert.deepEqual(calls.slice(1).map((c) => c.ref).sort(), ['incoming/bench-build-t201', 'incoming/bench-build-t204', 'incoming/bench-build-t205-206']);
  assert.equal(git(w.repo, ['for-each-ref', 'refs/heads/incoming/']), '');

  // the reverted tree the Guard saw: B + the revert (product only)
  const reverted = calls.find((c) => c.ref.endsWith('t201'))!.sha;
  assert.equal(git(w.repo, ['rev-parse', `${reverted}^`]), w.base);
  assert.doesNotMatch(git(w.repo, ['show', `${reverted}:web/src/a.ts`]), /FEATURE_A/);
  assert.equal(git(w.repo, ['show', `${reverted}:web/scripts/_helper.mjs`]), 'export const h = 2;');
  // S4-R26: shaped like its bench tree: no web/docs/, no evolve/bench/, no other candidate's test; its own judge laid back on
  const files = git(w.repo, ['ls-tree', '-r', '--name-only', reverted]).split('\n');
  assert.ok(!files.some((x) => /^(web\/docs|evolve\/bench)\//.test(x)));
  assert.deepEqual(files.filter((x) => x.startsWith('web/scripts/api-') || x.endsWith('.test.ts')), ['web/scripts/api-a.mjs']);

  // the result is a valid task set for the runner
  assert.deepEqual(parseTaskSet(JSON.parse(JSON.stringify(set))).tasks.map((t) => t.id), ['t201', 't205-206']);
});

test('build: a judge test that fails on the base is dropped (S4-R13); when all fail the mission is skipped', async () => {
  const f = fixture();
  f.commit('base', { 'web/src/a.ts': lines('a'), 'web/src/b.ts': lines('b') });
  f.commit('evolve(M-301): A with two tests', {
    'web/src/a.ts': lines('a', 'FEATURE_A'),
    'web/scripts/api-a.mjs': lines('// needs web/src/a.ts FEATURE_A'),
    'web/scripts/api-a-broken.mjs': lines('// needs web/src/a.ts NEVER_THERE'),
  });
  f.commit('evolve(M-302): B, its only test broken', {
    'web/src/b.ts': lines('b', 'FEATURE_B'),
    'web/scripts/api-b.mjs': lines('// needs web/src/b.ts NEVER_THERE'),
  });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const set = await buildTasks({ repo: f.repo, base, requests: { 'M-301': 'A', 'M-302': 'B' }, judge: fakeJudge(f.repo), missions: ['M-301', 'M-302'], log: () => {} });
  assert.deepEqual(set.tasks.map((t) => [t.id, t.judgeTests, t.hiddenTests]), [['t301', ['web/scripts/api-a.mjs'], ['web/scripts/api-a-broken.mjs']]]);
  assert.deepEqual(Object.keys(set.tasks[0].judgeFiles), ['web/scripts/api-a.mjs']);
  assert.match(set.skipped.find((s) => s.mission === 'M-302')!.why, /every judge test fails on the bench base/);
});

test('build: a test-only change, a mission without a request, and a Guard error on the reverted tree are skipped with why', async () => {
  const f = fixture();
  f.commit('base', { 'web/src/a.ts': lines('a'), 'web/src/b.ts': lines('b') });
  f.commit('evolve(M-401): only a test', { 'web/scripts/api-x.mjs': lines('// checks nothing') });
  f.commit('evolve(M-402): no request', { 'web/src/a.ts': lines('a', 'A'), 'web/scripts/api-y.mjs': lines('// needs web/src/a.ts A') });
  f.commit('evolve(M-403): B', { 'web/src/b.ts': lines('b', 'B'), 'web/scripts/api-b.mjs': lines('// needs web/src/b.ts B') });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const ok = fakeJudge(f.repo);
  const judge: JudgeRun = async (ref, sha, j) => (ref.endsWith('t403') ? { kind: 'error', text: 'the build failed' } : ok(ref, sha, j));
  const set = await buildTasks({ repo: f.repo, base, requests: { 'M-401': 'x', 'M-403': 'B' }, judge, missions: ['M-401', 'M-402', 'M-403'], log: () => {} });
  assert.deepEqual(set.tasks, []);
  const why = Object.fromEntries(set.skipped.map((s) => [s.mission, s.why]));
  assert.match(why['M-401'], /no product files/);
  assert.match(why['M-402'], /no request text/);
  assert.match(why['M-403'], /Guard test of the reverted tree failed: the build failed/);
});

test('S4-R28: a clean mission stays single; a conflict is stacked only with the mission that resolves it (history order, not numbers)', async () => {
  const f = fixture();
  f.commit('base', { 'web/src/f.ts': lines('l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10') });
  // history order differs from the numbers: M-702 is older than M-701 (m1)
  f.commit('evolve(M-702): A on line 2', { 'web/src/f.ts': lines('l1', 'A1', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10'), 'web/scripts/api-a.mjs': lines('// needs web/src/f.ts A1') });
  f.commit('evolve(M-701): B on line 9, same file', { 'web/src/f.ts': lines('l1', 'A1', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'B2', 'l10'), 'web/scripts/api-b.mjs': lines('// needs web/src/f.ts B2') });
  f.commit('evolve(M-703): C on line 2, over A', { 'web/src/f.ts': lines('l1', 'A1 C3', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'B2', 'l10'), 'web/scripts/api-c.mjs': lines('// needs web/src/f.ts C3') });
  f.commit('evolve(M-704): D elsewhere', { 'web/src/g.ts': lines('D4'), 'web/scripts/api-d.mjs': lines('// needs web/src/g.ts D4') });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const set = await buildTasks({ repo: f.repo, base, requests: { 'M-701': 'B', 'M-702': 'A', 'M-703': 'C', 'M-704': 'D' }, judge: fakeJudge(f.repo), log: () => {},
    missions: ['M-701', 'M-702', 'M-703', 'M-704'] });
  // M-702 conflicts alone (M-703 rewrote its line); M-701 touches the same file but is clean alone, so it stays single
  assert.deepEqual(set.tasks.map((t) => [t.id, t.missions]).sort(), [['t701', ['M-701']], ['t702-703', ['M-702', 'M-703']], ['t704', ['M-704']]]);
  assert.equal(set.tasks.find((t) => t.id === 't702-703')!.request, 'A\n\n---\n\nC');
  assert.deepEqual(set.skipped, []);
});

test('the split is stable: 70/30 by the seeded shuffle of the sorted ids, whatever their order; 6 tasks → 4 train, 2 holdout', async () => {
  const ids = ['t1', 't2', 't3', 't4', 't5', 't6'];
  const a = splitOf(ids);
  const b = splitOf([...ids].reverse());
  assert.deepEqual([...a.entries()].sort(), [...b.entries()].sort());
  assert.equal([...a.values()].filter((s) => s === 'train').length, 4);
  assert.equal([...splitOf(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10']).values()].filter((s) => s === 'train').length, Math.round(10 * TRAIN_SHARE));
  // another seed gives another order (the seed is used)
  const many = Array.from({ length: 20 }, (_, i) => `t${i + 1}`);
  assert.notDeepEqual([...splitOf(many).entries()].sort(), [...splitOf(many, 1).entries()].sort());
  // two builds of the same repository give the same split
  const w = world();
  const one = await buildTasks({ repo: w.repo, base: w.base, requests: w.requests, judge: fakeJudge(w.repo), missions: w.missions, log: () => {} });
  const two = await buildTasks({ repo: w.repo, base: w.base, requests: w.requests, judge: fakeJudge(w.repo), missions: w.missions, log: () => {} });
  assert.deepEqual(one.tasks.map((t) => [t.id, t.split]), two.tasks.map((t) => [t.id, t.split]));
});

// ---- step 7 (Task 3): the v2 builder: candidates from went-live.jsonl, hard missions first, the stratified split ----

const WL = [
  { at: '2026-11-20T00:00:00.000Z', mission: 'M-150', commit: 'c150' },
  { at: '2026-11-30T00:00:00.000Z', mission: 'M-161', commit: 'c161' },
  { at: '2026-12-01T00:00:00.000Z', mission: 'M-162', commit: 'c162' },
  { at: '2026-12-01T01:00:00.000Z', mission: 'M-163', commit: 'c163' },
  { at: '2026-12-01T02:00:00.000Z', mission: 'M-164', commit: 'c164' },
  { at: '2026-12-01T03:00:00.000Z', mission: 'M-165', commit: 'c165' },
  { at: '2026-12-01T04:00:00.000Z', mission: 'M-166', commit: 'c166' },
  { at: '2026-12-01T05:00:00.000Z', mission: 'M-167', commit: 'c167' },
];
const jsonl = (rows: unknown[]) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

test('went-live candidates skip reverts and injected demos', () => {
  const h = historyFacts(jsonl([
    { mission: 'M-162', event: 'claim', attempt: 1, injected: true },
    { mission: 'M-163', event: 'end', attempt: 1, injected: 'vacuous' },
    { mission: 'M-167', event: 'claim', attempt: 1 },
    { mission: 'M-165', event: 'claim', attempt: 1, origin: 'revert' },
    { mission: 'M-168', event: 'claim', attempt: 1, origin: 'idea' },
  ]));
  assert.deepEqual([...h.injected].sort(), ['M-162', 'M-163']);
  assert.deepEqual([...h.revert], ['M-165']);
  const wl = parseWentLive(`${jsonl(WL)}{"torn`);
  assert.equal(wl.length, WL.length, 'a torn last line is ignored');
  const r = selectCandidates({
    wentLive: wl, injected: h.injected, revert: h.revert, extra: [],
    subjects: { c161: 'evolve(M-161): fine', c162: 'evolve(M-162): injected demo', c163: 'evolve(M-163): fine', c164: 'Revert "evolve(M-160): x"', c165: 'evolve(M-165): wrongly done', c166: 'evolve(M-166): an injected failure', c167: 'evolve(M-167): fine', c150: 'evolve(M-150): old' },
  });
  // M-150 is before M-161; M-162 and M-163 injected (history, true or a kind); M-164 subject Revert; M-165 origin revert (history claim line);
  // M-166 subject contains "injected"
  assert.deepEqual(r.missions, ['M-161', 'M-167']);
  assert.deepEqual(r.excluded.map((e) => e.mission), ['M-162', 'M-163', 'M-164', 'M-165', 'M-166']);
  // the step 4 candidates are added; a mission in both is listed once; no subject (not in the repo) is no exclusion
  const r2 = selectCandidates({ wentLive: wl, injected: h.injected, revert: h.revert, subjects: {} });
  assert.ok(CANDIDATES.every((m) => r2.missions.includes(m)));
  assert.equal(new Set(r2.missions).size, r2.missions.length);
  assert.ok(!r2.missions.includes('M-162') && r2.missions.includes('M-161') && r2.missions.includes('M-164'), 'no subject known: only the history and the origin exclude');
  assert.ok(!r2.missions.includes('M-165'), 'origin revert');
  // the newest went-live line of a mission names its commit; a known injected mission (KNOWN_INJECTED_MISSIONS) is out too
  const again = parseWentLive(jsonl([{ mission: 'M-170', commit: 'old' }, { mission: 'M-173', commit: 'k' }, { mission: 'M-170', commit: 'new' }]));
  assert.deepEqual(again.map((e) => [e.mission, e.commit]).sort(), [['M-170', 'new'], ['M-173', 'k']]);
  assert.deepEqual(selectCandidates({ wentLive: again, injected: new Set(), subjects: {}, extra: [] }).missions, ['M-170']);
});

test('historyFacts: hard = an attempt of 2 or more, or a refused proof (S7-R20)', () => {
  const h = historyFacts(jsonl([
    { mission: 'M-200', event: 'claim', attempt: 1 },
    { mission: 'M-200', event: 'proof', attempt: 1, outcome: 'refused' },
    { mission: 'M-204', event: 'claim', attempt: 2 },
    { mission: 'M-205', event: 'proof', attempt: 1, outcome: 'passed' },
    { mission: 'M-206', event: 'deploy', outcome: 'refused' },
    { mission: 'M-207', event: 'proof', attempt: 1 },
    { mission: 'bad', event: 'claim', attempt: 3 },
  ]) + '{"torn');
  assert.deepEqual([...h.hard].sort(), ['M-200', 'M-204']);
});

const fakeTasks = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${200 + i}`, missions: [`M-${200 + i}`] }));

test('more than max tasks keeps hard missions first, then the seeded shuffle, deterministic', () => {
  const tasks = fakeTasks(30);
  const hard = new Set(['M-203', 'M-210', 'M-229']);
  const a = selectTasks(tasks, { max: 20, hard });
  const b = selectTasks([...tasks].reverse(), { max: 20, hard });
  assert.equal(a.length, 20);
  assert.deepEqual(a.map((t) => t.id), b.map((t) => t.id), 'whatever the order they arrive in');
  for (const m of hard) assert.ok(a.some((t) => t.missions[0] === m), `${m} (hard) is kept`);
  assert.deepEqual(a.map((t) => t.id), [...a.map((t) => t.id)].sort());
  // the fill is the seeded shuffle, not the first 17 by id
  assert.notDeepEqual(a.filter((t) => !hard.has(t.missions[0])).map((t) => t.id), fakeTasks(30).filter((t) => !hard.has(t.missions[0])).slice(0, 17).map((t) => t.id));
  // no more than max: everything stays; more hard than max: the hard ones are cut by the shuffle
  assert.equal(selectTasks(fakeTasks(12), { max: 20, hard }).length, 12);
  const allHard = new Set(tasks.map((t) => t.missions[0]));
  assert.equal(selectTasks(tasks, { max: 20, hard: allHard }).length, 20);
  // a stack is hard when any of its missions is
  const stack = [{ id: 't1-2', missions: ['M-1', 'M-2'] }, ...fakeTasks(25)];
  assert.ok(selectTasks(stack, { max: 20, hard: new Set(['M-2']) }).some((t) => t.id === 't1-2'));
});

test('the split is stratified: hard tasks land in both splits', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `t${i + 1}`);
  const hard = ['t3', 't7', 't11', 't15', 't19'];
  const s = splitStratified(ids, new Set(hard));
  assert.equal(s.size, 20);
  const of = (xs: string[], sp: string) => xs.filter((x) => s.get(x) === sp).length;
  assert.equal(of(hard, 'train'), Math.round(5 * TRAIN_SHARE));
  assert.equal(of(hard, 'holdout'), 5 - Math.round(5 * TRAIN_SHARE));
  const rest = ids.filter((x) => !hard.includes(x));
  assert.equal(of(rest, 'train'), Math.round(15 * TRAIN_SHARE));
  assert.deepEqual([...splitStratified([...ids].reverse(), new Set(hard)).entries()].sort(), [...s.entries()].sort());
  // two hard tasks: one in each split; no hard task: the plain split
  const two = splitStratified(ids, new Set(['t1', 't2']));
  assert.deepEqual([two.get('t1'), two.get('t2')].sort(), ['holdout', 'train']);
  assert.deepEqual([...splitStratified(ids, new Set()).entries()].sort(), [...splitOf(ids).entries()].sort());
});

test('buildTasks with hard missions and max: keeps hard first, stratified split, version 2', async () => {
  const f = fixture();
  const base0: Record<string, string> = {};
  for (let i = 1; i <= 6; i++) base0[`web/src/f${i}.ts`] = lines('export const v = 0;');
  f.commit('base', base0);
  const missions = Array.from({ length: 6 }, (_, i) => `M-${300 + i}`);
  missions.forEach((m, i) => f.commit(`evolve(${m}): feature ${i + 1}`, { [`web/src/f${i + 1}.ts`]: lines(`export const FEAT${i + 1} = 1;`), [`web/scripts/api-f${i + 1}.mjs`]: lines(`// needs web/src/f${i + 1}.ts FEAT${i + 1}`) }));
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const requests = Object.fromEntries(missions.map((m) => [m, `Add ${m}.`]));
  const o = { repo: f.repo, base, requests, judge: fakeJudge(f.repo), missions, log: () => {} };
  const all = await buildTasks(o);
  assert.equal(all.version, undefined, 'the step 4 build writes no version');
  assert.equal(all.tasks.length, 6);
  const hard = new Set(['M-301', 'M-304']);
  const v2 = await buildTasks({ ...o, version: 2, max: 4, hard });
  assert.equal(v2.version, 2);
  assert.equal(v2.tasks.length, 4);
  for (const m of hard) assert.ok(v2.tasks.some((t) => t.missions.includes(m)), `${m} is kept`);
  assert.deepEqual(v2.tasks.filter((t) => t.missions.some((m) => hard.has(m))).map((t) => t.split).sort(), ['holdout', 'train'], 'hard tasks in both splits');
  assert.equal(v2.tasks.filter((t) => t.split === 'train').length, 2, '2 hard: 1+1; 2 others: 1+1');
  const again = await buildTasks({ ...o, version: 2, max: 4, hard });
  assert.deepEqual(again.tasks.map((t) => [t.id, t.split]), v2.tasks.map((t) => [t.id, t.split]));
  // a task cut by max says so in skipped
  assert.equal(v2.skipped.filter((x) => /max/.test(x.why)).length, 2);
  parseTaskSet(JSON.parse(JSON.stringify(v2)));
});

test('parseTaskSet accepts version 2 and a v1 file', () => {
  const v1raw = JSON.parse(readFileSync(new URL('./tasks-v1.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  assert.equal(v1raw.version, undefined);
  const v1 = parseTaskSet(v1raw);
  assert.equal(v1.version, undefined, 'absent = version 1');
  assert.ok(v1.tasks.length > 0);
  // v1 is pinned by itself (tasks.json becomes the v2 set in Task 7): its bytes, base and task count never change
  assert.equal(createHash('sha256').update(readFileSync(new URL('./tasks-v1.json', import.meta.url))).digest('hex'), '26a99dd259a00eaf45730124d3a8cbcf720eff03fbeaefd3cd321fb2018f0490');
  assert.equal(v1.benchBase, '0f0c0de3a9933e0f4743e05b47d778c4125073f9');
  assert.equal(v1.tasks.length, 8);
  assert.equal(parseTaskSet({ ...v1raw, version: 2 }).version, 2);
  assert.equal(parseTaskSet({ ...v1raw, version: 1 }).version, undefined);
  assert.throws(() => parseTaskSet({ ...v1raw, version: 6 }), /version/);
  assert.throws(() => parseTaskSet({ ...v1raw, version: '2' }), /version/);
});

test('parseArgs: --from-went-live needs --history and excludes --missions; --max is a positive integer', () => {
  const base = ['--repo', 'r', '--base', 'a'.repeat(40), '--requests', 'q', '--out', 'o'];
  const p = parseArgs([...base, '--from-went-live', 'w.jsonl', '--history', 'h.jsonl', '--max', '12']);
  assert.deepEqual([p.fromWentLive, p.history, p.max], ['w.jsonl', 'h.jsonl', 12]);
  assert.equal(parseArgs([...base, '--from-went-live', 'w', '--history', 'h']).max, 20);
  assert.throws(() => parseArgs([...base, '--from-went-live', 'w']), /--history/);
  assert.throws(() => parseArgs([...base, '--history', 'h']), /--from-went-live/);
  assert.throws(() => parseArgs([...base, '--from-went-live', 'w', '--history', 'h', '--missions', 'M-1']), /--missions/);
  assert.throws(() => parseArgs([...base, '--from-went-live', 'w', '--history', 'h', '--max', '0']), /--max/);
  assert.equal(parseArgs([...base, '--missions', 'M-1']).fromWentLive, undefined);
});

/** a fake `axion-guard test` CLI (P3): judges like fakeJudge, writes the `test` end event to <root>/history.jsonl, prints nothing useful */
const FAKE_GUARD = `
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.env.AXION_GUARD_ROOT;
if (process.env.AXION_GUARD_PREFIX !== 'axion-t5') process.exit(9); // the prefix reaches the trial Guard
const repo = join(root, 'repo.git');
const [cmd, ref, ...rest] = process.argv.slice(2);
if (cmd !== 'test') process.exit(2);
const opt = (k) => { const i = rest.indexOf(k); return i < 0 ? [] : rest[i + 1].split(','); };
const files = [...opt('--scripts').map((n) => 'web/scripts/' + n), ...opt('--server-tests')];
const show = (spec) => spawnSync('git', ['--git-dir', repo, 'show', spec], { encoding: 'utf8' });
const sha = spawnSync('git', ['--git-dir', repo, 'rev-parse', ref], { encoding: 'utf8' }).stdout.trim();
const results = files.map((file) => {
  const t = show(sha + ':' + file);
  const needs = t.status === 0 ? [...t.stdout.matchAll(/^\\/\\/ needs (\\S+) (\\S+)$/gm)] : null;
  const pass = !!needs && needs.every(([, p, tok]) => { const s = show(sha + ':' + p); return s.status === 0 && s.stdout.includes(tok); });
  return { file, kind: file.startsWith('server/') ? 'server' : 'script', pass, seconds: 1 };
});
appendFileSync(join(root, 'history.jsonl'), JSON.stringify({ at: new Date().toISOString(), sha, step: 'test', event: 'end', ok: true, results }) + '\\n');
console.log(JSON.stringify({ sha, results: [], ok: false })); // stdout never decides
`;

test('main: the trial Guard CLI (results from its history, never its stdout); the live root and a foreign --repo are refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bench-trial-'));
  const f = fixture(join(root, 'repo.git'));
  f.commit('base', { 'web/src/a.ts': lines('a') });
  f.commit('evolve(M-501): A', { 'web/src/a.ts': lines('a', 'FEATURE_A'), 'web/scripts/api-a.mjs': lines('// needs web/src/a.ts FEATURE_A') });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const guardCli = join(root, 'fake-guard.mjs');
  writeFileSync(guardCli, FAKE_GUARD);
  chmodSync(guardCli, 0o755);
  const req = join(root, 'requests.json');
  writeFileSync(req, JSON.stringify({ 'M-501': 'Add feature A.' }));
  const out = join(root, 'tasks.json');
  const args = ['--repo', f.repo, '--base', base, '--requests', req, '--out', out, '--missions', 'M-501', '--guard-cli', guardCli];
  const env = { AXION_GUARD_ROOT: root, AXION_GUARD_PREFIX: 'axion-t5' };
  assert.equal(await main(args, env), 0);
  const set = parseTaskSet(JSON.parse(readFileSync(out, 'utf8')));
  assert.deepEqual(set.tasks.map((t) => [t.id, t.missions, t.judgeTests]), [['t501', ['M-501'], ['web/scripts/api-a.mjs']]]);
  assert.equal(set.tasks[0].split, 'train');
  // P9: only a trial Guard, and only its own repository
  assert.equal(await main(args, {}), 2);
  assert.equal(await main(args, { ...env, AXION_GUARD_ROOT: '/srv/axion-evolve' }), 2);
  assert.equal(await main(args.map((x) => (x === f.repo ? join(root, 'other.git') : x)), env), 2);
  // S4-R29: a root under the live one, or the live docker prefix (or none), is refused before anything runs
  assert.equal(await main(args, { ...env, AXION_GUARD_ROOT: '/srv/axion-evolve/trial' }), 2);
  assert.equal(await main(args, { AXION_GUARD_ROOT: root }), 2);
  assert.equal(await main(args, { ...env, AXION_GUARD_PREFIX: 'axion' }), 2);
  assert.equal(await main(args, { ...env, AXION_GUARD_PREFIX: 'Axion T' }), 2);
});

test('main --from-went-live: candidates from the record (subjects read with git), hard first, version 2', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bench-trial-'));
  const f = fixture(join(root, 'repo.git'));
  const base0: Record<string, string> = {};
  for (let i = 1; i <= 5; i++) base0[`web/src/g${i}.ts`] = lines('export const v = 0;');
  f.commit('base', base0);
  const shas = [1, 2, 3, 4, 5].map((i) => f.commit(`evolve(M-${500 + i}): ${i === 4 ? 'injected demo' : 'feature'} ${i}`,
    { [`web/src/g${i}.ts`]: lines(`export const G${i} = 1;`), [`web/scripts/api-g${i}.mjs`]: lines(`// needs web/src/g${i}.ts G${i}`) }));
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const wl = join(root, 'went-live.jsonl');
  writeFileSync(wl, jsonl(shas.map((c, i) => ({ at: '2026-12-01T00:00:00.000Z', mission: `M-${501 + i}`, commit: c }))));
  const hist = join(root, 'runner-history.jsonl');
  writeFileSync(hist, jsonl([{ mission: 'M-502', event: 'claim', attempt: 2 }, { mission: 'M-505', event: 'claim', attempt: 1, injected: true }]));
  const guardCli = join(root, 'fake-guard.mjs');
  writeFileSync(guardCli, FAKE_GUARD);
  const req = join(root, 'requests.json');
  writeFileSync(req, JSON.stringify(Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`M-${500 + i}`, `Add ${i}.`]))));
  const out = join(root, 'tasks.json');
  const args = ['--repo', f.repo, '--base', base, '--requests', req, '--out', out, '--from-went-live', wl, '--history', hist, '--max', '2', '--guard-cli', guardCli];
  assert.equal(await main(args, { AXION_GUARD_ROOT: root, AXION_GUARD_PREFIX: 'axion-t5' }), 0);
  const set = parseTaskSet(JSON.parse(readFileSync(out, 'utf8')));
  assert.equal(set.version, 2);
  assert.equal(set.tasks.length, 2);
  assert.ok(set.tasks.some((t) => t.missions[0] === 'M-502'), 'the hard mission is kept');
  assert.ok(!set.tasks.some((t) => ['M-504', 'M-505'].includes(t.missions[0])), 'an injected mission and a commit that says injected are no candidates');
  assert.deepEqual(set.tasks.map((t) => t.split), ['train', 'train'], 'one hard and one other task: each stratum of one rounds to train');
});

// ---- step 12 (S12-R1, S12-R3, S12-R4): the builder's pure rules; synthetic fixtures only ----

const names = (judge: string | Record<string, string>, request = '', inTree: (n: string) => boolean = () => false) =>
  checkNamesOf(typeof judge === 'string' ? { 'j.mjs': judge } : judge, request, inTree);

test('checkNamesOf (a): a new data attribute is listed unless the request names it or the tree has it', () => {
  const j = "await p.waitForSelector('[data-foo-stale]');";
  assert.deepEqual(names(j), { names: ['data-foo-stale'], dynamic: false, unsafe: null });
  assert.deepEqual(names(j, 'show it as data-foo-stale').names, []);
  assert.deepEqual(names(j, '', (n) => n === 'data-foo-stale').names, []);
  const v = `await p.locator('[data-forecast="open"]').click(); await p.locator("[data-forecast='shut']").click(); await p.locator('[data-forecast="open"]').click();`;
  assert.deepEqual(names(v).names, ['data-forecast="open"', 'data-forecast="shut"'], 'each value seen, once');
  // final fix wave (I2): the attribute in the tree is not enough; each value must be there too (else it is a new value)
  assert.deepEqual(names(v, '', (n) => n === 'data-forecast').names, ['data-forecast="open"', 'data-forecast="shut"'], 'the attribute is in the tree, its values are not');
  assert.deepEqual(names(v, '', (n) => ['data-forecast', '"open"', "'shut'"].includes(n)).names, [], 'the attribute and both values are in the tree');
  assert.deepEqual(names(v, 'the attribute data-forecast="open" is set').names, ['data-forecast="shut"']);
  // the inTree callback gets the attribute name for a value item, the exact string otherwise
  const asked: string[] = [];
  names(`${v} p.locator('#x-y'); p.getByText('Some text');`, '', (n) => { asked.push(n); return false; });
  assert.deepEqual([...new Set(asked)].sort(), ['#x-y', 'Some text', 'data-forecast'].sort());
});

test('checkNamesOf (I2): a new value of a data attribute the tree has is listed; a value the tree has is not', () => {
  const j = `await p.locator('[data-zq-mode="dense"]').click();`;
  const has = (...xs: string[]) => (n: string) => xs.includes(n);
  assert.deepEqual(names(j, '', has('data-zq-mode')).names, ['data-zq-mode="dense"'], 'the attribute exists, the value is new');
  for (const known of ['data-zq-mode="dense"', "data-zq-mode='dense'", '"dense"', "'dense'"]) {
    assert.deepEqual(names(j, '', has('data-zq-mode', known)).names, [], known);
  }
  assert.deepEqual(names(j, '', has('"dense"')).names, ['data-zq-mode="dense"'], 'the value alone without the attribute: a new attribute');
  assert.deepEqual(names(j, 'mark it data-zq-mode="dense"', has('data-zq-mode')).names, [], 'the request names it');
});

test('checkNamesOf (I2): .class inside a selector string, listed as .class, searched as the bare class name', () => {
  assert.deepEqual(names("await p.locator('.zq-panel-head').click();").names, ['.zq-panel-head']);
  assert.deepEqual(names("p.$$('ul > .zq-a .zq-b'); p.querySelector('li:not(.zq-c)'); p.waitForSelector('#zq-x .zq-d');").names, ['.zq-a', '.zq-b', '.zq-c', '#zq-x', '.zq-d']);
  // the product writes className="zq-panel-head": the tree and the request are searched for the bare name
  const asked: string[] = [];
  names("p.locator('.zq-panel-head')", '', (n) => { asked.push(n); return false; });
  assert.deepEqual(asked, ['zq-panel-head']);
  assert.deepEqual(names("p.locator('.zq-panel-head')", '', (n) => n === 'zq-panel-head').names, [], 'in the tree');
  assert.deepEqual(names("p.locator('.zq-panel-head')", 'give the head the zq-panel-head class').names, [], 'in the request');
  // a decimal, a file name, a quoted value and a text= part are no class
  const none = [
    "p.locator('text=Version 1.5');", "p.locator('a[href$=file.mjs]');", "p.locator('a[href=\"/x/.zq-hidden\"]');",
    "p.locator('li >> text=See .zq-not here');", "p.locator('div:has-text(\"v2.0 .zq-quoted\")');", "const s = '.zq-outside-a-call';",
  ].join('\n');
  assert.deepEqual(names(none).names.filter((n) => n.startsWith('.')), []);
});

test('checkNamesOf (I2): [aria-label="…"] in a selector string is listed as the label text', () => {
  assert.deepEqual(names(`p.locator('[aria-label="Close the zq drawer"]'); p.locator("button[aria-label='Zq menu']");`).names, ['Close the zq drawer', 'Zq menu']);
  assert.deepEqual(names(`p.locator('[aria-label="Close the zq drawer"]')`, '', (n) => n === 'Close the zq drawer').names, [], 'in the tree');
  assert.deepEqual(names(`p.locator('[aria-label="Close the zq drawer"]')`, 'a button to Close the zq drawer').names, [], 'in the request');
});

test('checkNamesOf (I2): getByTestId is listed as data-testid="x", searched as x', () => {
  assert.deepEqual(names("await p.getByTestId('zq-row-total').click();").names, ['data-testid="zq-row-total"']);
  assert.deepEqual(names("p.getByTestId('zq-row-total')", '', (n) => n === 'zq-row-total').names, [], 'in the tree (as JSX writes it)');
  assert.deepEqual(names("p.getByTestId('zq-row-total')", 'the zq-row-total cell').names, [], 'in the request');
  assert.deepEqual(names('p.getByTestId(`zq-row-${i}`)'), { names: [], dynamic: true, unsafe: null });
});

test('checkNamesOf (b): #id inside the string argument of a selector call', () => {
  assert.deepEqual(names("await p.locator('#save-btn').click();").names, ['#save-btn']);
  assert.deepEqual(names("await p.goto(base + '/#/agents');").names, []);
  assert.deepEqual(names("p.querySelector('div #a-1 > #b')", '', (n) => n === '#a-1').names, ['#b']);
  assert.deepEqual(names("await p.$$('#row'); await p.$('#one'); await p.waitForSelector('#w'); document.querySelectorAll('#all');").names, ['#row', '#one', '#w', '#all']);
  assert.deepEqual(names("p.locator('#save-btn')", 'press #save-btn').names, []);
  assert.deepEqual(names("const s = '#not-a-selector-call';").names, [], 'a string outside a selector call is no name');
});

test('checkNamesOf (c): texts of getBy…, getByRole name, hasText, toHaveText, toContainText and text= selectors', () => {
  assert.deepEqual(names("await expect(p.getByText('Feed not synced')).toBeVisible();").names, ['Feed not synced']);
  assert.deepEqual(names("p.getByRole('button', { name: 'Retry' })", 'Press Retry now').names, []);
  assert.deepEqual(names("p.getByRole('button', { name: 'Retry' })").names, ['Retry']);
  const all = [
    "p.getByLabel('Agent label');", 'p.getByPlaceholder("Search here");', "p.getByTitle('A title');",
    "p.locator('li', { hasText: 'Has text one' });", "await expect(l).toHaveText('Have text two');", "await expect(l).toContainText(\"Contain text three\");",
    "p.locator('button >> text=Text four');", "p.locator('text=\"Text five\"');",
  ].join('\n');
  assert.deepEqual(names(all).names, ['Agent label', 'Search here', 'A title', 'Has text one', 'Have text two', 'Contain text three', 'Text four', 'Text five']);
  // the match is a case-sensitive substring of the request
  assert.deepEqual(names("p.getByText('Feed not synced')", 'the feed not synced message').names, ['Feed not synced']);
  assert.deepEqual(names("p.getByText('Feed not synced')", 'say Feed not synced.').names, []);
  assert.deepEqual(names("p.getByText('A text')", '', (n) => n === 'A text').names, []);
});

test('checkNamesOf: escapes in a literal are decoded', () => {
  assert.deepEqual(names("p.getByText('Saved\\u2026 \\u{1F600} \\x41 \\'q\\'');").names, ['Saved\u2026 \u{1F600} A \'q\'']);
});

test('checkNamesOf (d): the literal prefix of a regex used with .test(, kept at 2 words or more', () => {
  assert.deepEqual(names('assert.ok(/Your forecasts may be out of date:\\s*\\S/.test(t));').names, ['Your forecasts may be out of date:']);
  assert.deepEqual(names('assert.ok(/Retry/.test(t));').names, [], 'one word');
  assert.deepEqual(names('assert.ok(/Open a\\/b link.+/i.test(t));').names, ['Open a/b link'], 'an escaped slash is unescaped');
  assert.deepEqual(names('assert.ok(/Two words/.test(t)); assert.ok(/^Two words/.test(t)); assert.ok(/Plain\\s+text here/.test(t));').names, ['Two words'], 'a prefix cut by ^ or \\s has fewer than 2 words');
  assert.deepEqual(names('assert.ok(/Same words here/.test(t));', 'it says Same words here').names, []);
  assert.deepEqual(names('const re = /Not tested here/; re.exec(t);').names, [], 'only a regex used with .test(');
  // the prefix's trailing whitespace is trimmed before the 2-word test and before listing
  assert.deepEqual(names('assert.ok(/Foo bar (baz)/.test(t));').names, ['Foo bar']);
  assert.deepEqual(names('assert.ok(/Foo (bar)/.test(t));').names, [], 'one word once trimmed');
});

test('checkNamesOf: a template literal with ${ is dynamic and lists nothing for that occurrence', () => {
  assert.deepEqual(names('await p.locator(`[data-${k}]`).click();'), { names: [], dynamic: true, unsafe: null });
  assert.deepEqual(names('p.locator(`#row-${i}`); p.getByText(`Count ${n}`);'), { names: [], dynamic: true, unsafe: null });
  assert.deepEqual(names("p.getByRole('b', { name: `Go ${n}` }); p.locator('#kept');"), { names: ['#kept'], dynamic: true, unsafe: null });
  assert.equal(names('p.locator(`#plain-template`)').dynamic, false);
  assert.deepEqual(names('p.locator(`#plain-template`)').names, ['#plain-template']);
  assert.equal(names('p.locator(`[data-${k}-x]`)').dynamic, true);
});

test('checkNamesOf: files by path, names by first appearance, no repeats', () => {
  const r = names({ 'b.mjs': "p.getByText('Bee text'); p.locator('#shared');", 'a.mjs': "p.locator('#shared'); p.getByText('Aye text'); p.locator('[data-zed]'); p.getByText('Aye text');" });
  assert.deepEqual(r.names, ['#shared', 'Aye text', 'data-zed', 'Bee text']);
});

test('checkNamesOf: unsafe is the first listed name over 120 characters or holding a secret marker', () => {
  const long = 'x'.repeat(121);
  const r = names(`p.getByText('${long}');`);
  assert.deepEqual(r.names, [long]);
  assert.equal(typeof r.unsafe, 'string');
  assert.ok(!r.unsafe!.includes(long), 'the reason does not repeat the name');
  assert.equal(names(`p.getByText('${'y'.repeat(120)}');`).unsafe, null, '120 characters are fine');
  for (const marker of ['sk-ant-', 'CLAUDE_CODE_OAUTH', '-----BEGIN']) {
    const m = names(`p.getByText('ok one'); p.getByText('has ${marker} in');`);
    assert.equal(typeof m.unsafe, 'string', marker);
    assert.ok(m.unsafe!.includes(marker), 'the reason names the marker');
    assert.deepEqual(m.names, ['ok one', `has ${marker} in`]);
  }
  assert.equal(names("p.getByText('Fine text');").unsafe, null);
  // a name the request has is not listed, so it is not unsafe
  assert.equal(names(`p.getByText('${long}');`, long).unsafe, null);
});

const V2BASE = 'abcdef012345'.padEnd(40, '0');
const v2Set = (tasks: { id: string; missions: string[]; split?: 'train' | 'holdout' }[]) =>
  ({ benchBase: V2BASE, built: '', tasks: tasks.map((t) => ({ split: 'train', ...t })), skipped: [], dropTests: [] }) as unknown as BenchTaskSet;

/** bench history lines of runs: each run starts (base, split, purpose), holds task results [id, solved][], and ends */
function benchRuns(runs: { id: string; base?: string; split?: string; purpose?: string; end?: string; results: [string, boolean][] }[]): string {
  const rows: unknown[] = [];
  for (const r of runs) {
    rows.push({ event: 'bench', run: r.id, outcome: 'start', split: r.split ?? 'train', purpose: r.purpose ?? 'cycle', strategyVersion: 1, reason: `${r.results.length} tasks on ${r.base ?? V2BASE.slice(0, 12)}` });
    for (const [task, ok] of r.results) rows.push({ event: 'bench', run: r.id, task, outcome: ok ? 'solved' : 'unsolved', seconds: 3 });
    rows.push({ event: 'bench', run: r.id, outcome: r.end ?? 'done', reason: 'x' });
  }
  return `${jsonl(rows)}{"torn`;
}

test('nearConstantMissionSets: v2 train tasks solved 90% or more over at least 10 results, by mission set', () => {
  const v2 = v2Set([
    { id: 'ta', missions: ['M-11'] }, { id: 'tb', missions: ['M-22', 'M-21'] }, { id: 'tc', missions: ['M-33'] }, { id: 'td', missions: ['M-44'] },
    { id: 'te', missions: ['M-55'] }, { id: 'tf', missions: ['M-66'] }, { id: 'tg', missions: ['M-77'] }, { id: 'th', missions: ['M-88'], split: 'holdout' },
  ]);
  const purposes = ['cycle', 'aa', 'seed', 'rejudge', 'repeat', 'cycle', 'aa', 'seed', 'rejudge', 'repeat'];
  const runs = purposes.map((purpose, i) => ({
    id: `r${i}`, purpose,
    results: [
      ['ta', true], ['tb', i !== 0], ['tc', i < 5], ['td', true], ['te', true], ['tg', true], ['th', true], ['not-in-v2', true],
      ...(i === 9 ? [] : [['tf', true] as [string, boolean]]),
    ] as [string, boolean][],
  }));
  // td is left out of the last run: 9 results of 9 (under 10); tf is left out of it too
  runs[9].results = runs[9].results.filter(([t]) => t !== 'td');
  // results that must not count (each one would lift tf from 9 results to 10, all solved): another base, a stopped run, a holdout
  // split, a purpose that is not one of the five, an errored run
  const extra = benchRuns([
    { id: 'x1', base: 'ffffffffffff', results: [['tf', true], ['tc', true], ['tc', true], ['tc', true], ['tc', true], ['tc', true], ['tc', true], ['tc', true], ['tc', true], ['tc', true], ['tc', true]] },
    { id: 'x2', end: 'stopped', results: [['tf', true]] },
    { id: 'x3', split: 'holdout', results: [['tf', true]] },
    { id: 'x4', purpose: 'manual', results: [['tf', true]] },
    { id: 'x5', results: [['tf', true]], end: 'error' },
  ]);
  const text = benchRuns(runs) + extra;
  // ta 10 of 10 and tb 9 of 10 (0.9) are near-constant, and so are te and tg (10 of 10); tc is 5 of 10, td and tf have 9 results,
  // th is a holdout task and not-in-v2 is no v2 task
  assert.deepEqual(nearConstantMissionSets(text, v2), [['M-11'], ['M-21', 'M-22'], ['M-55'], ['M-77']]);
});

test('nearConstantMissionSets: a run without a done line, or on no known base, gives nothing', () => {
  const v2 = v2Set([{ id: 'ta', missions: ['M-11'] }]);
  assert.deepEqual(nearConstantMissionSets('', v2), []);
  const ten = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, results: [['ta', true]] as [string, boolean][], end: 'stopped' }));
  assert.deepEqual(nearConstantMissionSets(benchRuns(ten), v2), []);
  const nine = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, results: [['ta', i < 8] as [string, boolean]] }));
  assert.deepEqual(nearConstantMissionSets(benchRuns(nine), v2), [], '8 of 10');
});

const stackTasks = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${100 + i}`, missions: [`M-${300 + i}`] }));
const orderOf = (tasks: { id: string; missions: string[] }[], hard: ReadonlySet<string>, seed?: number) => {
  const r = selectV3(tasks, { trainOnly: new Set(), hard, train: tasks.length, holdout: 0, seed });
  return r.train;
};

test('selectV3: 16 train starting with the hard ones, 8 holdout with no train-only task, the rest left', () => {
  const tasks = stackTasks(30);
  const hard = new Set(['M-303', 'M-311', 'M-327']);
  // the train-only tasks are chosen from the computed order (independent of the seed's exact output): 5 inside the first 16
  // (every 3rd from the 2nd) and 5 after them
  const order = orderOf(tasks, hard);
  const trainOnly = new Set(order.filter((_, i) => i % 3 === 1).map((t) => t.missions[0]));
  assert.equal(trainOnly.size, 10);
  assert.equal(order.slice(0, 16).filter((t) => trainOnly.has(t.missions[0])).length, 5);
  const r = selectV3(tasks, { trainOnly, hard, train: 16, holdout: 8 });
  assert.equal(r.train.length, 16);
  assert.equal(r.holdout.length, 8);
  assert.equal(r.left.length, 6);
  assert.deepEqual(new Set(r.train.slice(0, 3).map((t) => t.missions[0])), hard, 'the hard tasks come first');
  assert.ok(r.holdout.every((t) => !trainOnly.has(t.missions[0])), 'no train-only task in holdout');
  assert.equal(r.left.filter((t) => trainOnly.has(t.missions[0])).length, 5, 'the train-only tasks the train part does not reach are left');
  assert.deepEqual([...r.train, ...r.holdout, ...r.left].map((t) => t.id).sort(), tasks.map((t) => t.id).sort(), 'every task is in exactly one part');
  // the order is the hard group then the rest, each by the seeded shuffle; the holdout follows it
  assert.deepEqual(r.train.map((t) => t.id), order.slice(0, 16).map((t) => t.id));
  assert.deepEqual(r.holdout.map((t) => t.id), order.slice(16).filter((t) => !trainOnly.has(t.missions[0])).slice(0, 8).map((t) => t.id));
  assert.ok(order.slice(3).some((t, i) => t.id !== tasks.filter((x) => !hard.has(x.missions[0]))[i].id), 'the rest is shuffled, not in id order');
  // deterministic for a seed, whatever the arrival order; another seed gives another order
  const again = selectV3([...tasks].reverse(), { trainOnly, hard, train: 16, holdout: 8 });
  assert.deepEqual(again.train.map((t) => t.id), r.train.map((t) => t.id));
  assert.deepEqual(again.holdout.map((t) => t.id), r.holdout.map((t) => t.id));
  assert.notDeepEqual(orderOf(tasks, hard, 7).map((t) => t.id), order.map((t) => t.id));
  // a stack is hard or train-only when any of its missions is
  const stacked = [{ id: 'stk', missions: ['M-1', 'M-2'] }, ...stackTasks(25)];
  const s = selectV3(stacked, { trainOnly: new Set(['M-2']), hard: new Set(['M-2']), train: 16, holdout: 8 });
  assert.equal(s.train[0].id, 'stk');
  assert.ok(!s.holdout.some((t) => t.id === 'stk'));
  // a non-hard stack holding one train-only mission, past the train part (placed from the computed order): left, never holdout
  const withStack = [...stackTasks(29), { id: 'stk2', missions: ['M-401', 'M-402'] }];
  const pos = orderOf(withStack, new Set()).findIndex((t) => t.id === 'stk2');
  const p = selectV3(withStack, { trainOnly: new Set(['M-402']), hard: new Set(), train: pos, holdout: 30 - pos });
  assert.deepEqual([p.train.length, p.holdout.length, p.left.map((t) => t.id)], [pos, 29 - pos, ['stk2']]);
});

test('selectV3: fewer than train + holdout tasks give train two thirds (rounded up), the rest holdout where allowed', () => {
  const tasks = stackTasks(12);
  const order = orderOf(tasks, new Set());
  const trainOnly = new Set(order.slice(0, 8).filter((_, i) => i % 2 === 0).map((t) => t.missions[0]));
  assert.equal(trainOnly.size, 4);
  const r = selectV3(tasks, { trainOnly, hard: new Set(), train: 16, holdout: 8 });
  assert.equal(r.train.length, 8);
  assert.equal(r.holdout.length, 4);
  assert.equal(r.left.length, 0);
  assert.ok(r.holdout.every((t) => !trainOnly.has(t.missions[0])));
  // 20 tasks: train ceil(2/3 × 20) = 14 (at most 16), holdout the 6 left
  const r20 = selectV3(stackTasks(20), { trainOnly: new Set(), hard: new Set(), train: 16, holdout: 8 });
  assert.deepEqual([r20.train.length, r20.holdout.length, r20.left.length], [14, 6, 0]);
  // 13 tasks: ceil(26 / 3) = 9
  assert.equal(selectV3(stackTasks(13), { trainOnly: new Set(), hard: new Set(), train: 16, holdout: 8 }).train.length, 9);
  // a train-only task that falls after the train part is never holdout; a short build tops train up with it (final fix wave M3)
  const late = selectV3(stackTasks(12), { trainOnly: new Set([order[11].missions[0]]), hard: new Set(), train: 16, holdout: 8 });
  assert.deepEqual([late.train.map((t) => t.id), late.holdout.length, late.left], [[...order.slice(0, 8), order[11]].map((t) => t.id), 3, []]);
  // the holdout is capped at its size: 24 or more tasks with plenty of room
  const big = selectV3(stackTasks(40), { trainOnly: new Set(), hard: new Set(), train: 16, holdout: 8 });
  assert.deepEqual([big.train.length, big.holdout.length, big.left.length], [16, 8, 16]);
  assert.deepEqual(selectV3([], { trainOnly: new Set(), hard: new Set(), train: 16, holdout: 8 }), { train: [], holdout: [], left: [] });
});

test('selectV3 (M3): a short build tops train up from the train-only leftovers, in order, to at most train; the rest is left', () => {
  const tasks = stackTasks(12);
  const order = orderOf(tasks, new Set());
  // train two thirds (8); the 4 after it are all train-only: no holdout, all 4 top train up (12 of at most 16)
  const after4 = new Set(order.slice(8).map((t) => t.missions[0]));
  const r = selectV3(tasks, { trainOnly: after4, hard: new Set(), train: 16, holdout: 8 });
  assert.deepEqual([r.train.map((t) => t.id), r.holdout, r.left], [order.map((t) => t.id), [], []]);
  // at most train: train 9, holdout 8 (12 < 17): two thirds is 8, one leftover fits, the other 3 are left (in order)
  const capped = selectV3(tasks, { trainOnly: after4, hard: new Set(), train: 9, holdout: 8 });
  assert.deepEqual([capped.train.map((t) => t.id), capped.holdout, capped.left.map((t) => t.id)], [order.slice(0, 9).map((t) => t.id), [], order.slice(9).map((t) => t.id)]);
  // a full build is unchanged: no top-up (the train part is full already)
  const full = selectV3(stackTasks(30), { trainOnly: new Set(orderOf(stackTasks(30), new Set()).slice(16).map((t) => t.missions[0])), hard: new Set(), train: 16, holdout: 8 });
  assert.deepEqual([full.train.length, full.holdout.length, full.left.length], [16, 0, 14]);
});

// ---- step 12 (Task 2): the v3 build (S12-R1, S12-R2, S12-R5); synthetic fixtures only (missions M-9xxx) ----

const OLD_BASE = '0123456789ab'.padEnd(40, '2');
/** an old task set (v1: no version; v2: version 2) with full, valid tasks (parseTaskSet accepts it) */
const oldSet = (version: 2 | undefined, tasks: { id: string; missions: string[]; split: 'train' | 'holdout' }[], benchBase = OLD_BASE): BenchTaskSet => ({
  ...(version ? { version } : {}), benchBase, built: '', skipped: [], dropTests: [],
  tasks: tasks.map((t) => ({ request: 'Old request.', revertPatch: 'diff --git a/x b/x\n', judgeTests: ['web/scripts/api-old.mjs'], judgeFiles: { 'web/scripts/api-old.mjs': '' }, hiddenTests: [], ...t })),
});
const V1_EMPTY = oldSet(undefined, []);
const V2_EMPTY = oldSet(2, []);

/** independent missions M-<from+i>, each with its own product file and one judge test needing its token */
function v3World(n: number, from: number, repoDir?: string) {
  const f = fixture(repoDir);
  const base0: Record<string, string> = {};
  for (let i = 0; i < n; i++) base0[`web/src/v${from + i}.ts`] = lines('export const v = 0;');
  f.commit('base', base0);
  const missions = Array.from({ length: n }, (_, i) => `M-${from + i}`);
  missions.forEach((m, i) => f.commit(`evolve(${m}): feature ${from + i}`, {
    [`web/src/v${from + i}.ts`]: lines(`export const V${from + i} = 1;`), [`web/scripts/api-v${from + i}.mjs`]: lines(`// needs web/src/v${from + i}.ts V${from + i}`),
  }));
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  return { ...f, base, missions, requests: Object.fromEntries(missions.map((m) => [m, `Add ${m}.`])) };
}

/** a judge that answers like fakeJudge, then lets `edit` change the answer per call (calls counted per ref) */
function scriptedJudge(repo: string, edit: (ref: string, call: number, results: Map<string, boolean>) => ReturnType<JudgeRun> | void, calls: { ref: string; sha: string; judge: string[] }[] = []): JudgeRun {
  const inner = fakeJudge(repo, calls);
  const count = new Map<string, number>();
  return async (ref, sha, judge) => {
    const n = (count.get(ref) ?? 0) + 1;
    count.set(ref, n);
    const a = await inner(ref, sha, judge);
    if (a.kind !== 'ok') return a;
    return (await edit(ref, n, a.results)) ?? a;
  };
}

const v3Opts = { version: 3 as const, oldSets: [V1_EMPTY, V2_EMPTY], history: '', train: 16, holdout: 8 };

test('v3: a judge test must pass in all three base runs (else hidden); every task has checkNames; version 3', async () => {
  const f = fixture();
  f.commit('base', { 'web/src/a.ts': lines('a'), 'web/src/b.ts': lines('b') });
  f.commit('evolve(M-9101): A with two tests', {
    'web/src/a.ts': lines('a', 'FEATURE_A'),
    'web/scripts/api-p.mjs': lines('// needs web/src/a.ts FEATURE_A'),
    'web/scripts/api-q.mjs': lines('// needs web/src/a.ts FEATURE_A'),
  });
  f.commit('evolve(M-9102): B, its only test flaky on the base', { 'web/src/b.ts': lines('b', 'FEATURE_B'), 'web/scripts/api-b.mjs': lines('// needs web/src/b.ts FEATURE_B') });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const calls: { ref: string; sha: string; judge: string[] }[] = [];
  // the base: api-q true, true, false; api-b false in the 2nd run only
  const judge = scriptedJudge(f.repo, (ref, n, res) => {
    if (!ref.endsWith('-base')) return;
    if (n === 3) res.set('web/scripts/api-q.mjs', false);
    if (n === 2) res.set('web/scripts/api-b.mjs', false);
  }, calls);
  const set = await buildTasks({ repo: f.repo, base, requests: { 'M-9101': 'A', 'M-9102': 'B' }, judge, missions: ['M-9101', 'M-9102'], log: () => {}, ...v3Opts });
  assert.equal(set.version, 3);
  assert.equal(calls.filter((c) => c.ref === 'incoming/bench-build-base').length, 3, 'the base runs three times');
  assert.ok(calls.filter((c) => c.ref === 'incoming/bench-build-base').every((c) => c.sha === calls[0].sha && c.judge.length === 3), 'the same shaped base, every judge test');
  assert.deepEqual(set.tasks.map((t) => [t.id, t.judgeTests, t.hiddenTests, t.checkNames]), [['t9101', ['web/scripts/api-p.mjs'], ['web/scripts/api-q.mjs'], []]]);
  assert.match(set.skipped.find((s) => s.mission === 'M-9102')!.why, /every judge test fails on the bench base or gave no result/);
  assert.deepEqual(parseTaskSet(JSON.parse(JSON.stringify(set))).tasks.map((t) => t.checkNames), [[]]);
});

test('v3: the reverted tree runs twice; kept only when one and the same kept test fails in both; a Guard error is retried once', async () => {
  const f = fixture();
  f.commit('base', { 'web/src/a.ts': lines('a'), 'web/src/b.ts': lines('b'), 'web/src/c.ts': lines('c'), 'web/src/d.ts': lines('d'), 'web/src/e.ts': lines('e') });
  // M-9201: two tests; the reverted tree fails api-a1 in run 1 and api-a2 in run 2 (a different test each time)
  f.commit('evolve(M-9201): A', { 'web/src/a.ts': lines('a', 'A'), 'web/scripts/api-a1.mjs': lines('// needs web/src/a.ts A'), 'web/scripts/api-a2.mjs': lines('// needs web/src/a.ts A') });
  // M-9202: fails in both runs (kept)
  f.commit('evolve(M-9202): B', { 'web/src/b.ts': lines('b', 'B'), 'web/scripts/api-b.mjs': lines('// needs web/src/b.ts B') });
  // M-9203: a Guard error on the first reverted run, ok on its retry (kept)
  f.commit('evolve(M-9203): C', { 'web/src/c.ts': lines('c', 'C'), 'web/scripts/api-c.mjs': lines('// needs web/src/c.ts C') });
  // M-9204: a Guard error twice (skipped with the Guard's text)
  f.commit('evolve(M-9204): D', { 'web/src/d.ts': lines('d', 'D'), 'web/scripts/api-d.mjs': lines('// needs web/src/d.ts D') });
  // M-9205: fails in run 1, passes in run 2 (skipped)
  f.commit('evolve(M-9205): E', { 'web/src/e.ts': lines('e', 'E'), 'web/scripts/api-e.mjs': lines('// needs web/src/e.ts E') });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const calls: { ref: string; sha: string; judge: string[] }[] = [];
  const judge = scriptedJudge(f.repo, (ref, n, res) => {
    if (ref.endsWith('t9201')) {
      res.set(n === 1 ? 'web/scripts/api-a2.mjs' : 'web/scripts/api-a1.mjs', true);
      return;
    }
    if (ref.endsWith('t9203') && n === 1) return Promise.resolve({ kind: 'error', text: 'docker hiccup' });
    if (ref.endsWith('t9204')) return Promise.resolve({ kind: 'error', text: 'boom from the Guard' });
    if (ref.endsWith('t9205') && n === 2) res.set('web/scripts/api-e.mjs', true);
  }, calls);
  const missions = ['M-9201', 'M-9202', 'M-9203', 'M-9204', 'M-9205'];
  const set = await buildTasks({ repo: f.repo, base, requests: Object.fromEntries(missions.map((m) => [m, `Do ${m}.`])), judge, missions, log: () => {}, ...v3Opts });
  assert.deepEqual(set.tasks.map((t) => t.id), ['t9202', 't9203']);
  assert.ok(set.tasks.every((t) => Array.isArray(t.checkNames)));
  const why = Object.fromEntries(set.skipped.map((s) => [s.mission, s.why]));
  assert.deepEqual(Object.keys(why).sort(), ['M-9201', 'M-9204', 'M-9205']);
  assert.match(why['M-9201'], /does not fail reliably when reverted/);
  assert.match(why['M-9205'], /does not fail reliably when reverted/);
  assert.match(why['M-9204'], /the Guard test of the reverted tree failed: boom from the Guard/);
  const count = (id: string) => calls.filter((c) => c.ref === `incoming/bench-build-${id}`).length;
  // two runs each; the error is retried once on the same ref (3 calls: error, ok, ok); error twice stops at the retry
  assert.deepEqual([count('t9201'), count('t9202'), count('t9203'), count('t9204'), count('t9205')], [2, 2, 3, 2, 2]);
  const t9203 = calls.filter((c) => c.ref === 'incoming/bench-build-t9203');
  assert.ok(t9203.every((c) => c.sha === t9203[0].sha), 'the retry uses the same ref and commit');
  assert.equal(git(f.repo, ['for-each-ref', 'refs/heads/incoming/']), '');
});

test('v3: checkNames on the shaped reverted tree: product files only (no helper, no dropped path), not in the request', async () => {
  const f = fixture();
  f.commit('base', {
    'web/src/x.ts': lines('export const x = 0;', '// data-old-one, -x (y)*'),
    'web/src/y.ts': lines('y'),
    'web/scripts/_h.mjs': lines('// data-helper-only'),
    'evolve/bench/tasks.json': lines('{"note": "data-new-thing"}'),
    'web/docs/n.md': lines('Docs only text'),
    'server/test/fixture-x.ts': lines('// Fixture only text'),
  });
  f.commit('evolve(M-9301): X', {
    'web/src/x.ts': lines('export const x = 0;', '// data-old-one, -x (y)*', 'export const FEATX = "data-new-thing";'),
    'web/scripts/api-x.mjs': lines('// needs web/src/x.ts FEATX',
      "p.locator('[data-new-thing]'); p.locator('[data-old-one]'); p.locator('[data-helper-only]');",
      "p.getByText('Docs only text'); p.getByText('Asked in request'); p.getByText('-x (y)*'); p.getByText('-q [z]+'); p.getByText('Fixture only text');"),
  });
  f.commit('evolve(M-9302): Y, a name built at run time', {
    'web/src/y.ts': lines('y', 'FEATY'),
    'web/scripts/api-y.mjs': lines('// needs web/src/y.ts FEATY', 'p.getByText(`Count ${n}`);'),
  });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const log: string[] = [];
  const summaries: V3Summary[] = [];
  const set = await buildTasks({ repo: f.repo, base, requests: { 'M-9301': 'Add X. Asked in request.', 'M-9302': 'Add Y.' }, judge: fakeJudge(f.repo), missions: ['M-9301', 'M-9302'],
    log: (m) => log.push(m), ...v3Opts, v3Summary: (x) => summaries.push(x) });
  assert.deepEqual(set.tasks.map((t) => [t.id, t.checkNames]), [
    ['t9301', ['data-new-thing', 'data-helper-only', 'Docs only text', '-q [z]+', 'Fixture only text']],
    ['t9302', []],
  ]);
  // the dynamic name is counted, never named; no check name reaches the log; the counts line (final fix wave I2) and the summary
  assert.ok(log.includes('check names: 2 tasks; 1 with listed names; 1 with a name built at run time (counted, not listed)'), log.join('\n'));
  assert.equal(summaries.length, 1);
  assert.deepEqual([summaries[0].withNames, summaries[0].withDynamicNames, summaries[0].qualifying.map((t) => t.id)], [1, 1, ['t9301', 't9302']]);
  assert.deepEqual(summaries[0].qualifying[0], (({ split, ...t }) => t)(set.tasks[0]), 'the full task, before the selection');
  for (const n of ['data-new-thing', 'data-helper-only', 'Docs only text', '-q [z]+', 'Fixture only text', 'Count ']) assert.ok(!log.some((l) => l.includes(n)), n);
});

test('v3: a name over 120 characters skips the task with the reason (never the name)', async () => {
  const f = fixture();
  f.commit('base', { 'web/src/a.ts': lines('a') });
  const long = 'L'.repeat(121);
  f.commit('evolve(M-9351): A', { 'web/src/a.ts': lines('a', 'A'), 'web/scripts/api-a.mjs': lines('// needs web/src/a.ts A', `p.getByText('${long}');`) });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const calls: { ref: string; sha: string; judge: string[] }[] = [];
  const set = await buildTasks({ repo: f.repo, base, requests: { 'M-9351': 'A' }, judge: fakeJudge(f.repo, calls), missions: ['M-9351'], log: () => {}, ...v3Opts });
  assert.deepEqual(set.tasks, []);
  assert.equal(set.skipped[0].why, 'a check name is longer than 120 characters');
  assert.equal(calls.filter((c) => c.ref !== 'incoming/bench-build-base').length, 0, 'no reverted run');
});

test('v3: a task whose mission set formed a near-constant v2 train task is left out (by mission set, any order)', async () => {
  const f = fixture();
  f.commit('base', { 'web/src/s.ts': lines('s0', 'x'), 'web/src/u.ts': lines('u'), 'web/src/w.ts': lines('w') });
  // a same-line stack M-9411 + M-9412 (one task), and two single ones
  f.commit('evolve(M-9411): S1', { 'web/src/s.ts': lines('s0 S1', 'x'), 'web/scripts/api-s1.mjs': lines('// needs web/src/s.ts S1') });
  f.commit('evolve(M-9412): S2', { 'web/src/s.ts': lines('s0 S1 S2', 'x'), 'web/scripts/api-s2.mjs': lines('// needs web/src/s.ts S2') });
  f.commit('evolve(M-9413): U', { 'web/src/u.ts': lines('u', 'U'), 'web/scripts/api-u.mjs': lines('// needs web/src/u.ts U') });
  f.commit('evolve(M-9414): W', { 'web/src/w.ts': lines('w', 'W'), 'web/scripts/api-w.mjs': lines('// needs web/src/w.ts W') });
  const base = git(f.repo, ['rev-parse', 'HEAD']);
  const v2 = oldSet(2, [{ id: 'tv1', missions: ['M-9412', 'M-9411'], split: 'train' }, { id: 'tv2', missions: ['M-9413'], split: 'train' }, { id: 'tv3', missions: ['M-9414'], split: 'train' }], V2BASE);
  // tv1 and tv2 solved 10 of 10 (near-constant); tv3 5 of 10
  const history = benchRuns(Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, results: [['tv1', true], ['tv2', true], ['tv3', i < 5]] as [string, boolean][] })));
  const missions = ['M-9411', 'M-9412', 'M-9413', 'M-9414'];
  const set = await buildTasks({ repo: f.repo, base, requests: Object.fromEntries(missions.map((m) => [m, `Do ${m}.`])), judge: fakeJudge(f.repo), missions, log: () => {},
    ...v3Opts, oldSets: [V1_EMPTY, v2], history });
  assert.deepEqual(set.tasks.map((t) => t.id), ['t9414']);
  assert.deepEqual(set.skipped.map((s) => [s.mission, s.why]), [['M-9411', 'left out'], ['M-9412', 'left out'], ['M-9413', 'left out']]);
  // a train-only task may still be train
  assert.equal(set.tasks[0].split, 'train');
});

test('v3: a v1 or v2 train mission is never in holdout; the left ones are skipped with why; train and holdout counts are logged', async () => {
  const w = v3World(6, 9501);
  const ids = w.missions.map((m) => ({ id: `t${m.slice(2)}`, missions: [m] }));
  // the order selectV3 uses (no hard missions): train the first 3; train-only the 4th (v1 train) and the 5th (v2 train, in a
  // stack-free set); the 6th is a v2 holdout mission, which may be holdout
  const order = selectV3(ids, { trainOnly: new Set(), hard: new Set(), train: 6, holdout: 0 }).train;
  const v1 = oldSet(undefined, [{ id: 'to1', missions: [order[3].missions[0]], split: 'train' }]);
  const v2 = oldSet(2, [{ id: 'to2', missions: ['M-1', order[4].missions[0]], split: 'train' }, { id: 'to3', missions: [order[5].missions[0]], split: 'holdout' }]);
  const log: string[] = [];
  const set = await buildTasks({ repo: w.repo, base: w.base, requests: w.requests, judge: fakeJudge(w.repo), missions: w.missions, log: (m) => log.push(m),
    ...v3Opts, oldSets: [v1, v2], train: 3, holdout: 2 });
  assert.equal(set.version, 3);
  const split = Object.fromEntries(set.tasks.map((t) => [t.id, t.split]));
  assert.deepEqual(split, { [order[0].id]: 'train', [order[1].id]: 'train', [order[2].id]: 'train', [order[5].id]: 'holdout' });
  assert.deepEqual(set.skipped.map((s) => s.mission).sort(), [order[3].missions[0], order[4].missions[0]].sort());
  for (const s of set.skipped) assert.equal(s.why, 'left out: more than 3 train and 2 holdout tasks qualify (the hard missions first, then the seeded shuffle)');
  assert.ok(log.some((l) => /3 train and 1 holdout/.test(l)), log.join('\n'));
  assert.ok(set.tasks.every((t) => Array.isArray(t.checkNames)));
  parseTaskSet(JSON.parse(JSON.stringify(set)));
});

test('v3 (M3): a short build skips what neither part may take with its own reason; train is topped up first', async () => {
  const w = v3World(5, 9551);
  const ids = w.missions.map((m) => ({ id: `t${m.slice(2)}`, missions: [m] }));
  const order = selectV3(ids, { trainOnly: new Set(), hard: new Set(), train: 5, holdout: 0 }).train;
  // the 4th and 5th of the order are v1 train missions (train-only)
  const v1 = oldSet(undefined, [{ id: 'to1', missions: [order[3].missions[0], order[4].missions[0]], split: 'train' }]);
  const run = (train: number, holdout: number) => buildTasks({ repo: w.repo, base: w.base, requests: w.requests, judge: fakeJudge(w.repo), missions: w.missions, log: () => {},
    ...v3Opts, oldSets: [v1, V2_EMPTY], train, holdout });
  // 5 < 3 + 3: train ceil(10 / 3) = 4 at most 3 → 3; the two train-only ones cannot be holdout and train is full: no room
  const a = await run(3, 3);
  assert.deepEqual(a.tasks.map((t) => [t.id, t.split]).sort(), order.slice(0, 3).map((t) => [t.id, 'train']).sort());
  assert.deepEqual(a.skipped.map((s) => [s.mission, s.why]).sort(), [order[3], order[4]].map((t) => [t.missions[0], 'left out: no room in train or holdout']).sort());
  // 5 < 5 + 3: train 4, then the 5th tops it up to 5
  const b = await run(5, 3);
  assert.deepEqual([b.tasks.length, b.tasks.every((t) => t.split === 'train'), b.skipped], [5, true, []]);
});

test('v3: the old sets must be one v1 and one v2; max is not used with version 3', async () => {
  const w = v3World(1, 9601);
  const o = { repo: w.repo, base: w.base, requests: w.requests, judge: fakeJudge(w.repo), missions: w.missions, log: () => {}, ...v3Opts };
  await assert.rejects(buildTasks({ ...o, oldSets: [V1_EMPTY] }), /v1.*v2/);
  await assert.rejects(buildTasks({ ...o, oldSets: [V2_EMPTY, V2_EMPTY] }), /v1.*v2/);
  await assert.rejects(buildTasks({ ...o, max: 20 }), /max/);
});

test('parseArgs: --version 3 needs --from-went-live, --old-sets (v1,v2); --max is not allowed with it; --train 16 --holdout 8', () => {
  const base = ['--repo', 'r', '--base', 'a'.repeat(40), '--requests', 'q', '--out', 'o', '--from-went-live', 'w', '--history', 'h'];
  const p = parseArgs([...base, '--version', '3', '--old-sets', 'v1.json,v2.json', '--train', '16', '--holdout', '8']);
  assert.deepEqual([p.version, p.oldSets, p.train, p.holdout], [3, ['v1.json', 'v2.json'], 16, 8]);
  const d = parseArgs([...base, '--version', '3', '--old-sets', 'v1.json,v2.json']);
  assert.deepEqual([d.train, d.holdout], [16, 8]);
  assert.throws(() => parseArgs([...base, '--version', '3']), /--old-sets/);
  assert.throws(() => parseArgs([...base, '--version', '3', '--old-sets', 'v1.json,v2.json', '--max', '20']), /--max/);
  assert.throws(() => parseArgs([...base, '--version', '3', '--old-sets', 'v1.json']), /--old-sets/);
  assert.throws(() => parseArgs([...base, '--version', '4', '--old-sets', 'v1.json,v2.json']), /--version/);
  assert.throws(() => parseArgs([...base, '--old-sets', 'v1.json,v2.json']), /--version 3/);
  assert.throws(() => parseArgs([...base, '--train', '16']), /--version 3/);
  assert.throws(() => parseArgs([...base, '--version', '3', '--old-sets', 'a,b', '--train', '0']), /--train/);
  assert.throws(() => parseArgs(['--repo', 'r', '--base', 'a'.repeat(40), '--requests', 'q', '--out', 'o', '--version', '3', '--old-sets', 'a,b']), /--from-went-live/);
  assert.equal(parseArgs(base).version, undefined, 'v2 as today');
  // final fix wave (M3): --qualified-out <file> with --version 3 only
  assert.equal(parseArgs([...base, '--version', '3', '--old-sets', 'a,b', '--qualified-out', 'q.json']).qualifiedOut, 'q.json');
  assert.equal(parseArgs([...base, '--version', '3', '--old-sets', 'a,b']).qualifiedOut, undefined);
  assert.throws(() => parseArgs([...base, '--qualified-out', 'q.json']), /--version 3/);
  assert.throws(() => parseArgs([...base, '--version', '3', '--old-sets', 'a,b', '--qualified-out', '']), /--qualified-out/);
});

test('main --version 3: the old sets are read, version 3 written with checkNames; usage errors exit 2', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bench-trial-'));
  const w = v3World(2, 9701, join(root, 'repo.git'));
  const wl = join(root, 'went-live.jsonl');
  writeFileSync(wl, jsonl(w.missions.map((m) => ({ at: '2026-12-04T00:00:00.000Z', mission: m, commit: git(w.repo, ['log', '-1', '--format=%H', `--grep=^evolve(${m})`, w.base]) }))));
  const hist = join(root, 'runner-history.jsonl');
  writeFileSync(hist, jsonl([{ mission: 'M-9702', event: 'claim', attempt: 1 }]));
  const guardCli = join(root, 'fake-guard.mjs');
  writeFileSync(guardCli, FAKE_GUARD);
  const req = join(root, 'requests.json');
  writeFileSync(req, JSON.stringify(w.requests));
  const v1 = join(root, 'tasks-v1.json');
  const v2 = join(root, 'tasks-v2.json');
  writeFileSync(v1, JSON.stringify(oldSet(undefined, [{ id: 't9701', missions: ['M-9701'], split: 'train' }])));
  writeFileSync(v2, JSON.stringify(oldSet(2, [])));
  const out = join(root, 'tasks.json');
  const env = { AXION_GUARD_ROOT: root, AXION_GUARD_PREFIX: 'axion-t5' };
  const args = ['--repo', w.repo, '--base', w.base, '--requests', req, '--out', out, '--from-went-live', wl, '--history', hist, '--guard-cli', guardCli, '--version', '3', '--old-sets', `${v1},${v2}`];
  const qualified = join(root, 'qualified.json');
  const stdout: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  // only the builder's summary line is taken (the test runner writes to stdout too)
  process.stdout.write = ((c: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof c === 'string' && c.startsWith('{"out":')) { stdout.push(c); return true; }
    return (write as (...a: unknown[]) => boolean)(c, ...rest);
  }) as typeof process.stdout.write;
  let code: number;
  try { code = await main([...args, '--train', '1', '--holdout', '1', '--qualified-out', qualified], env); } finally { process.stdout.write = write; }
  assert.equal(code, 0);
  const set = parseTaskSet(JSON.parse(readFileSync(out, 'utf8')));
  // the summary line: counts only (final fix wave I2), never a task id
  const line = JSON.parse(stdout.join('')) as Record<string, unknown>;
  assert.deepEqual([line.tasks, line.withNames, line.withDynamicNames], [set.tasks.length, set.tasks.filter((t) => t.checkNames!.length > 0).length, 0]);
  assert.ok(!/\bt97\d\d\b|M-97/.test(stdout.join('')), stdout.join(''));
  // --qualified-out: every qualifying task, full, before the selection (both qualify; --train 1 --holdout 1 keeps them as well)
  const q = JSON.parse(readFileSync(qualified, 'utf8')) as { version: number; benchBase: string; dropTests: string[]; qualifying: { id: string; judgeFiles: Record<string, string> }[] };
  assert.deepEqual([q.version, q.benchBase, q.dropTests, q.qualifying.map((t) => t.id).sort()], [3, set.benchBase, set.dropTests, ['t9701', 't9702']]);
  assert.ok(q.qualifying.every((t) => Object.keys(t.judgeFiles).length > 0 && !('split' in t)));
  assert.equal(set.version, 3);
  assert.ok(set.tasks.length > 0 && set.tasks.every((t) => Array.isArray(t.checkNames)));
  assert.equal(set.tasks.find((t) => t.missions.includes('M-9701'))?.split ?? 'train', 'train', 'a v1 train mission is never holdout');
  // usage errors: --version 3 without --old-sets, or with --max; an old set that is not one v1 and one v2
  assert.equal(await main(args.slice(0, -2), env), 2);
  assert.equal(await main([...args, '--max', '20'], env), 2);
  assert.equal(await main([...args.slice(0, -1), `${v2},${v2}`], env), 2);
  assert.equal(await main([...args.slice(0, -1), `${v1},${join(root, 'missing.json')}`], env), 2);
});

// ---- step 16 (S16-R3): --qualified-only ----

test('v3 qualifiedOnly: the selection is not run (more tasks qualify than train + holdout would take): every qualifying task is told, the set holds none', async () => {
  const w = v3World(3, 9801);
  const summaries: V3Summary[] = [];
  const log: string[] = [];
  const opts = { repo: w.repo, base: w.base, requests: w.requests, judge: fakeJudge(w.repo), missions: w.missions, log: (m: string) => log.push(m), v3Summary: (x: V3Summary) => summaries.push(x) };
  // train 1 + holdout 1 would keep two of the three; qualifiedOnly keeps none and tells all three
  const sel = await buildTasks({ ...opts, ...v3Opts, train: 1, holdout: 1 });
  assert.equal(sel.tasks.length, 2);
  assert.equal(summaries[0].qualifying.length, 3);
  summaries.length = 0;
  const set = await buildTasks({ ...opts, ...v3Opts, train: 1, holdout: 1, qualifiedOnly: true });
  assert.deepEqual([set.version, set.tasks.length, set.benchBase], [3, 0, w.base]);
  assert.equal(summaries.length, 1);
  assert.deepEqual(summaries[0].qualifying.map((t) => t.id).sort(), ['t9801', 't9802', 't9803']);
  assert.ok(summaries[0].qualifying.every((t) => Array.isArray(t.checkNames) && !('split' in t)));
  assert.equal(summaries[0].withNames, summaries[0].qualifying.filter((t) => (t.checkNames ?? []).length > 0).length);
  assert.ok(log.some((l) => l.includes('no selection (qualified only)')) && !log.slice(log.indexOf(log.find((l) => l.includes('no selection'))!)).some((l) => l.includes('the v3 selection')));
  // train and holdout are not needed without a selection
  const bare = await buildTasks({ ...opts, ...v3Opts, train: undefined, holdout: undefined, qualifiedOnly: true });
  assert.equal(bare.tasks.length, 0);
});

test('parseArgs --qualified-only: a flag with --version 3 and --qualified-out; --out is optional; no --train or --holdout', () => {
  const base = ['--repo', 'r', '--base', 'a'.repeat(40), '--requests', 'q', '--from-went-live', 'w', '--history', 'h', '--version', '3', '--old-sets', 'a,b', '--qualified-out', 'q.json'];
  const p = parseArgs([...base, '--qualified-only']);
  assert.deepEqual([p.qualifiedOnly, p.out, p.qualifiedOut], [true, undefined, 'q.json']);
  assert.equal(parseArgs([...base, '--out', 'o', '--qualified-only']).out, 'o');
  assert.equal(parseArgs(['--qualified-only', ...base]).qualifiedOnly, true, 'the flag may come first');
  assert.equal(parseArgs([...base, '--out', 'o']).qualifiedOnly, undefined);
  assert.throws(() => parseArgs([...base, '--qualified-only', '--qualified-only']), /repeated/);
  assert.throws(() => parseArgs([...base.slice(0, -2), '--qualified-only']), /--qualified-out/);
  assert.throws(() => parseArgs([...base.filter((x, i) => i < 10 || i > 11), '--qualified-only']), /--version 3/);
  assert.throws(() => parseArgs([...base, '--train', '4', '--qualified-only']), /--train/);
  assert.throws(() => parseArgs([...base, '--holdout', '4', '--qualified-only']), /--train/);
  // without the flag --out is still required
  assert.throws(() => parseArgs(base), /--out/);
});

test('main --qualified-only: writes the qualified file and no tasks file (even when --out is named); the summary line holds counts only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bench-trial-'));
  const w = v3World(3, 9811, join(root, 'repo.git'));
  const wl = join(root, 'went-live.jsonl');
  writeFileSync(wl, jsonl(w.missions.map((m) => ({ at: '2026-12-04T00:00:00.000Z', mission: m, commit: git(w.repo, ['log', '-1', '--format=%H', `--grep=^evolve(${m})`, w.base]) }))));
  const hist = join(root, 'runner-history.jsonl');
  writeFileSync(hist, jsonl([{ mission: 'M-9812', event: 'claim', attempt: 1 }]));
  const guardCli = join(root, 'fake-guard.mjs');
  writeFileSync(guardCli, FAKE_GUARD);
  const req = join(root, 'requests.json');
  writeFileSync(req, JSON.stringify(w.requests));
  const v1 = join(root, 'tasks-v1.json');
  const v2 = join(root, 'tasks-v2.json');
  writeFileSync(v1, JSON.stringify(oldSet(undefined, [])));
  writeFileSync(v2, JSON.stringify(oldSet(2, [])));
  const env = { AXION_GUARD_ROOT: root, AXION_GUARD_PREFIX: 'axion-t5' };
  const qualified = join(root, 'qualified.json');
  const out = join(root, 'tasks.json');
  const args = ['--repo', w.repo, '--base', w.base, '--requests', req, '--from-went-live', wl, '--history', hist, '--guard-cli', guardCli, '--version', '3', '--old-sets', `${v1},${v2}`, '--qualified-out', qualified, '--qualified-only'];
  const stdout: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((c: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof c === 'string' && c.startsWith('{"benchBase":')) { stdout.push(c); return true; }
    return (write as (...a: unknown[]) => boolean)(c, ...rest);
  }) as typeof process.stdout.write;
  let code: number;
  try { code = await main(args, env); } finally { process.stdout.write = write; }
  assert.equal(code, 0);
  assert.ok(!existsSync(out), 'no tasks file');
  const q = JSON.parse(readFileSync(qualified, 'utf8')) as { version: number; benchBase: string; qualifying: { id: string }[] };
  assert.deepEqual([q.version, q.benchBase, q.qualifying.map((t) => t.id).sort()], [3, w.base, ['t9811', 't9812', 't9813']]);
  const line = JSON.parse(stdout.join('')) as Record<string, unknown>;
  assert.deepEqual([line.qualified, line.version, line.benchBase], [3, 3, w.base]);
  assert.ok(!/\bt98\d\d\b|M-98/.test(stdout.join('')), stdout.join(''));
  // --out named: still not written
  assert.equal(await main([...args, '--out', out], env), 0);
  assert.ok(!existsSync(out), 'no tasks file even with --out');
  // usage errors exit 2: no --qualified-out
  assert.equal(await main(args.filter((x, i) => i < args.length - 3 || i === args.length - 1), env), 2);
});
