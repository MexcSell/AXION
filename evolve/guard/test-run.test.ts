// Step 4 (Task 2): `axion-guard test`: argument rules, results from a summary, the lock, the history lines, and
// run-checks.sh's scripts mode on its own (a fake /app and a fake node).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { main, parseArgs, UsageError } from './cli.ts';
import { candidateBuildFailed, failureTail, ImageBuildError, redactUntrusted, isServerTestPath, resultsFromSummary, runTest, SERVER_TEST_RE, summaryFromStdout, TAIL_MAX_CHARS,
  TAIL_MAX_FILES, TAIL_PREFIX, tailLogParts, tailSecretForms, TestFailed, testChanges, withTails } from './test-run.ts';
import type { TestFileResult } from './test-run.ts';
import type { TestEffects } from './test-run.ts';
import type { HistoryEntry } from './deploy.ts';
import { fakeHost } from './testing.ts';

const SHA = 'c'.repeat(40);
const LIVE = 'b'.repeat(40);
const SRV = 'server/test/evolve2-web-files-limit.test.ts';
/** the diff live → SHA of the fake repo (git diff --name-status -z -M): a new test file and a product file, none protected */
const DIFF_OK = `A\0${SRV}\0M\0web/src/app.ts\0`;

function root() {
  const dir = mkdtempSync(join(tmpdir(), 'guard-test-'));
  mkdirSync(join(dir, 'repo.git', 'info'), { recursive: true });
  writeFileSync(join(dir, 'repo.git', 'info', 'attributes'), '* -export-ignore -export-subst\n');
  return dir;
}
const history = (dir: string): HistoryEntry[] => (existsSync(join(dir, 'history.jsonl'))
  ? readFileSync(join(dir, 'history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as HistoryEntry) : []);

function run(dir: string, f: ReturnType<typeof fakeHost>, argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  return main(argv, { env: { AXION_GUARD_ROOT: dir }, host: f.host, out: (s) => out.push(s), err: (s) => err.push(s) })
    .then((code) => ({ code, out, err }));
}

/**
 * a fake host for one whole test run: git resolves the ref (evolve/main or the sha itself) and the live commit LIVE, the diff
 * LIVE → SHA is `diff`, build succeeds unless `failBuild` names the nth docker build (1 = the first) to fail, and the checks
 * container writes `summary`
 */
/** the legacy builder's output of a RUN step of the candidate that failed (DOCKER_BUILDKIT=0) */
const STEP_FAIL = 'Step 9/12 : RUN cd web && vite build\n ---> Running in 0123456789ab\nvite: cannot resolve ./x.css\nThe command \'/bin/sh -c cd web && vite build\' returned a non-zero code: 1';

function testHost(summary: unknown | null, code = 1, o: { diff?: string; failBuild?: number; lsTree?: string; diffs?: Record<string, string>; ancestors?: string[];
  buildFail?: { code: number; stderr: string } | 'timeout'; plant?: (out: string) => void } = {}) {
  let builds = 0;
  return fakeHost((c) => {
    const a = c.args;
    if (c.cmd === 'id') return { stdout: a[0] === '-u' ? '998\n' : '997\n' };
    if (c.cmd === 'tar') return {};
    if (c.cmd === 'docker' && a[0] === 'build' && ++builds === o.failBuild) {
      if (o.buildFail === 'timeout') throw new Error('docker build timed out after 1800000 ms');
      return o.buildFail ?? { code: 1, stderr: STEP_FAIL };
    }
    if (c.cmd === 'git') {
      const g = a.slice(2).join(' ');
      if (g === 'rev-parse --verify evolve/main^{commit}' || g === `rev-parse --verify ${SHA}^{commit}`) return { stdout: `${SHA}\n` };
      if (g === 'rev-parse --verify refs/heads/evolve/main^{commit}') return { stdout: `${LIVE}\n` };
      if (g === `diff --name-status -z -M ${LIVE} ${SHA}`) return { stdout: o.diff ?? DIFF_OK };
      // S4-R34: the diff from another base, and whether a commit is an ancestor of LIVE
      const dm = /^diff --name-status -z -M ([0-9a-f]{40}) [0-9a-f]{40}$/.exec(g);
      if (dm && o.diffs?.[dm[1]] !== undefined) return { stdout: o.diffs[dm[1]] };
      const am = /^merge-base --is-ancestor ([0-9a-f]{40}) ([0-9a-f]{40})$/.exec(g);
      if (am) return { code: am[2] === LIVE && (o.ancestors ?? []).includes(am[1]) ? 0 : 1 };
      if (g === `ls-tree -r -z --name-only ${SHA}`) return { stdout: o.lsTree ?? `${SRV}\0` };
      if (g.startsWith('archive ')) return {};
      return { code: 128, stderr: `fatal: unexpected git ${g}` };
    }
    if (a[0] === 'run' && a.some((x) => x.startsWith('axion-checks:'))) {
      // step 5: what the checks container leaves in /out (the per-file logs)
      o.plant?.(a.find((x) => x.endsWith(':/out'))!.slice(0, -':/out'.length));
      // I1: the result is the last stdout line (a summary.json in /out is never read)
      return { code, stdout: summary === null ? '== summary\n' : `== summary\nAXION-CHECKS-RESULT ${JSON.stringify(summary)}\n` };
    }
    return undefined;
  });
}

const SUMMARY = {
  mode: 'scripts', passed: 1, failed: 1, ok: false, steps: {}, missing: [], badNames: [], swept: true,
  tests: { 'web/scripts/api-dimensions-retry.mjs': { exit: 0, seconds: 41 }, [SRV]: { exit: 1, seconds: 7 } },
};

test('parseArgs test: comma lists, an empty value means none; bad names, `..`, duplicates and no file at all are usage errors', () => {
  assert.deepEqual(parseArgs(['test', 'evolve/main', '--scripts', 'a.mjs,b.mjs', '--server-tests', `${SRV},server/test/sub/x.test.ts`]), {
    cmd: 'test', ref: 'evolve/main', scripts: ['a.mjs', 'b.mjs'], serverTests: [SRV, 'server/test/sub/x.test.ts'],
  });
  assert.deepEqual(parseArgs(['test', SHA, '--server-tests', SRV, '--scripts', '']), { cmd: 'test', ref: SHA, scripts: [], serverTests: [SRV] });
  assert.deepEqual(parseArgs(['test', 'incoming/evolve-proof-m1-a1-base', '--scripts', 'x_helper.mjs']),
    { cmd: 'test', ref: 'incoming/evolve-proof-m1-a1-base', scripts: ['x_helper.mjs'], serverTests: [] });
  const bad: string[][] = [
    ['test'], ['test', '--scripts', 'a.mjs'], ['test', 'main'], ['test', 'main', '--scripts', ''], ['test', 'a', 'b', '--scripts', 'a.mjs'],
    ['test', 'main', '--scripts', 'web/scripts/a.mjs'], ['test', 'main', '--scripts', '../a.mjs'], ['test', 'main', '--scripts', 'a b.mjs'],
    ['test', 'main', '--scripts', 'a.js'], ['test', 'main', '--scripts', '_helper.mjs'], ['test', 'main', '--scripts', 'a.mjs,_session.mjs'], ['test', 'main', '--scripts', 'a.mjs,'], ['test', 'main', '--scripts', 'a.mjs,a.mjs'],
    ['test', 'main', '--scripts', '..mjs'], ['test', 'main', '--scripts'], ['test', 'main', '--scripts', 'a.mjs', '--scripts', 'b.mjs'],
    ['test', 'main', '--server-tests', 'server/test/../src/x.test.ts'], ['test', 'main', '--server-tests', 'server/test/a..b.test.ts'],
    ['test', 'main', '--server-tests', 'server/src/x.test.ts'], ['test', 'main', '--server-tests', 'server/test/x.ts'],
    ['test', 'main', '--server-tests', 'server/test//x.test.ts'], ['test', 'main', '--server-tests', 'server/test/./x.test.ts'],
    ['test', 'main', '--server-tests', 'server/test/x y.test.ts'], ['test', 'main', '--server-tests', '/app/server/test/x.test.ts'],
    ['test', 'main', '--server-tests', `${SRV},${SRV}`], ['test', 'main..x', '--scripts', 'a.mjs'], ['test', 'main', '--scripts', 'a.mjs', '--watch', '1'],
  ];
  for (const argv of bad) assert.throws(() => parseArgs(argv), UsageError, argv.join(' '));
  assert.ok(isServerTestPath(SRV) && SERVER_TEST_RE.test(SRV));
});

test('main test: a bad script name or `..` in a server path → exit 2 with the usage text; nothing runs', async () => {
  for (const argv of [['test', 'evolve/main', '--scripts', 'x;y.mjs'], ['test', 'evolve/main', '--server-tests', 'server/test/../../etc/x.test.ts']]) {
    const dir = root();
    const f = fakeHost();
    const r = await run(dir, f, argv);
    assert.equal(r.code, 2, argv.join(' '));
    assert.match(r.err.join('\n'), /usage: axion-guard/);
    assert.match(r.err.join('\n'), /axion-guard test <ref>/);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(history(dir), []);
  }
});

test('resultsFromSummary: one result per requested file, keyed by repo path, in request order; anything untrustworthy throws', () => {
  const req = { scripts: ['api-dimensions-retry.mjs'], serverTests: [SRV] };
  assert.deepEqual(resultsFromSummary(SUMMARY, req), [
    { file: 'web/scripts/api-dimensions-retry.mjs', kind: 'script', pass: true, seconds: 41 },
    { file: SRV, kind: 'server', pass: false, seconds: 7 },
  ]);
  // a compile failure is a result (exit non-zero), not an error
  assert.equal(resultsFromSummary({ ...SUMMARY, tests: { ...SUMMARY.tests, [SRV]: { exit: 1, seconds: 2 } } }, req)[1].pass, false);
  const throws: [unknown, RegExp][] = [
    [{ ...SUMMARY, mode: 'full' }, /scripts mode/], [null, /scripts mode/],
    [{ ...SUMMARY, missing: [SRV] }, /not in the commit's tree: server\/test/],
    [{ ...SUMMARY, badNames: ['x y'] }, /refused/],
    [{ ...SUMMARY, tests: { [SRV]: { exit: 0, seconds: 1 } } }, /no result for web\/scripts\/api-dimensions-retry\.mjs/],
    [{ ...SUMMARY, tests: { ...SUMMARY.tests, [SRV]: { exit: 1, seconds: 1, reported: false } } }, /no result for server\/test/],
    [{ ...SUMMARY, tests: { ...SUMMARY.tests, [SRV]: { exit: 'x', seconds: 1 } } }, /no result/],
    // I1: a report that said passed for a non-zero exit is an error; a container that was not swept cannot be trusted
    [{ ...SUMMARY, tests: { ...SUMMARY.tests, [SRV]: { exit: 1, seconds: 1, conflict: true } } }, /says passed but vitest exited non-zero/],
    [{ ...SUMMARY, swept: false }, /did not sweep/], [{ ...SUMMARY, swept: undefined }, /did not sweep/],
  ];
  for (const [s, re] of throws) assert.throws(() => resultsFromSummary(s, req), re, JSON.stringify(s));
});

test('main test end to end (fake host): builds, scripts-mode checks, prints {sha, results, ok}, exit 0 though a file failed; history has only `test` lines', async () => {
  const dir = root();
  const f = testHost(SUMMARY);
  const r = await run(dir, f, ['test', 'evolve/main', '--scripts', 'api-dimensions-retry.mjs', '--server-tests', SRV]);
  assert.equal(r.code, 0, r.err.join('\n'));
  const results = [
    { file: 'web/scripts/api-dimensions-retry.mjs', kind: 'script', pass: true, seconds: 41 },
    { file: SRV, kind: 'server', pass: false, seconds: 7 },
  ];
  assert.deepEqual(r.out, [JSON.stringify({ sha: SHA, results, ok: false })], 'stdout is the one JSON line');
  const h = history(dir);
  assert.deepEqual(h.map((e) => [e.step, e.event, e.ok]), [['test', 'start', undefined], ['test', 'end', true]]);
  assert.ok(h.every((e) => e.sha === SHA));
  assert.deepEqual(h[1].results, results, 'P3: the per-file results are on the end event');
  assert.ok(!h.some((e) => e.event === 'outcome' || 'outcome' in e), 'no outcome is ever written');
  assert.ok(!existsSync(join(dir, 'state.json')), 'state.json is never written');
  assert.ok(!existsSync(join(dir, 'guard.lock')), 'the lock is released');
  // the scripts-mode checks: the env names in argv, the values in env; the checks and the app image removed afterwards
  const checks = f.calls.find((c) => c.cmd === 'docker' && c.args[0] === 'run' && c.args.some((x) => x.startsWith('axion-checks:')))!;
  const tag = checks.args.find((x) => x.startsWith('axion-checks:'))!.slice('axion-checks:'.length);
  assert.equal(checks.env?.AXION_CHECKS_MODE, 'scripts');
  assert.equal(checks.env?.AXION_E2E_SCRIPTS, 'api-dimensions-retry.mjs');
  assert.equal(checks.env?.AXION_SERVER_TESTS, SRV);
  assert.ok(f.lines().includes(`docker image rm axion-app:${tag}`), 'P2: the app image goes too');
  assert.ok(f.lines().includes(`docker image rm axion-checks:${tag}`));
  // never a slot, the front or evolve/main
  assert.ok(!f.lines().some((l) => /axion-(blue|green|front)\b|update-ref|evolve\/main\^\{commit\} .*update/.test(l)), f.lines().join('\n'));
  assert.ok(!f.lines().some((l) => l.includes('update-ref')));
});

test('main test: every file passing → ok true', async () => {
  const dir = root();
  const all = { ...SUMMARY, tests: { ...SUMMARY.tests, [SRV]: { exit: 0, seconds: 7 } } };
  const r = await run(dir, testHost(all, 0), ['test', 'evolve/main', '--scripts', 'api-dimensions-retry.mjs', '--server-tests', SRV]);
  assert.equal(r.code, 0);
  assert.equal((JSON.parse(r.out[0]) as { ok: boolean }).ok, true);
});

test('main test: a held lock → exit 4 (busy); nothing runs, no history', async () => {
  const dir = root();
  writeFileSync(join(dir, 'guard.lock'), `${process.pid}\n`);
  const f = fakeHost();
  const r = await run(dir, f, ['test', 'evolve/main', '--server-tests', SRV]);
  assert.equal(r.code, 4);
  assert.match(r.err.at(-1)!, /busy|already running/i);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(history(dir), []);
  assert.equal(readFileSync(join(dir, 'guard.lock'), 'utf8').trim(), String(process.pid), 'someone else\'s lock is left alone');
});

test('main test: no summary.json, or a file without a result → exit 1, end event ok:false without results; never a failing result', async () => {
  for (const summary of [null, { ...SUMMARY, tests: { 'web/scripts/api-dimensions-retry.mjs': { exit: 0, seconds: 1 } } }, { ...SUMMARY, missing: [SRV] }]) {
    const dir = root();
    const f = testHost(summary, 1);
    const r = await run(dir, f, ['test', 'evolve/main', '--scripts', 'api-dimensions-retry.mjs', '--server-tests', SRV]);
    assert.equal(r.code, 1, JSON.stringify(summary));
    assert.deepEqual(r.out, [], 'no result line');
    const h = history(dir);
    assert.deepEqual(h.map((e) => [e.step, e.event, e.ok]), [['test', 'start', undefined], ['test', 'end', false]]);
    assert.equal(h[1].results, undefined);
    assert.equal(h[1].failedStep, 'checks', 'S4-R27: a checks error is never failedStep build');
    assert.ok(!h.some((e) => e.event === 'outcome' || 'outcome' in e));
    const checks = f.calls.find((c) => c.args.some((x) => x.startsWith('axion-checks:')) && c.args[0] === 'run')!;
    const tag = checks.args.find((x) => x.startsWith('axion-checks:'))!.slice('axion-checks:'.length);
    assert.ok(f.lines().includes(`docker image rm axion-app:${tag}`), 'the app image goes on an error too');
  }
});

test('runTest: an unresolvable ref throws before any history line; a failed build records the end ok:false with failedStep build (S4-R27); other errors their own step', async () => {
  const hist: HistoryEntry[] = [];
  const fx = (o: Partial<TestEffects>): TestEffects => ({
    resolve: async () => SHA, liveSha: async () => LIVE, diff: async () => [], build: async () => 'tag', testChecks: async () => ({ results: [] }),
    record: async (e) => { hist.push(e); }, ...o,
  });
  const one = { scripts: ['a.mjs'], serverTests: [] };
  const opts = { rules: ['server/migrations/**'] };
  await assert.rejects(runTest(fx({ resolve: async () => { throw new Error('git rev-parse: unknown revision'); } }), 'nope', one, opts), /unknown revision/);
  assert.equal(hist.length, 0);
  await assert.rejects(runTest(fx({ build: async () => { throw new ImageBuildError('app', 'docker build: no space'); } }), 'evolve/main', one, opts),
    (e: unknown) => e instanceof TestFailed && e.failedStep === 'build' && /no space/.test(e.message));
  assert.deepEqual(hist.map((e) => [e.step, e.event, e.ok, e.failedStep]), [['test', 'start', undefined, undefined], ['test', 'end', false, 'build']]);
  assert.match(hist[1].detail ?? '', /no space/);
  assert.match(hist[1].reason ?? '', /^docker build: no space/);
  hist.length = 0;
  // any other build() failure is the Guard's preparation, never the commit's build (S4-R27 ruling)
  await assert.rejects(runTest(fx({ build: async () => { throw new Error('the Guard\'s installed .dockerignore is missing'); } }), 'evolve/main', one, opts),
    (e: unknown) => e instanceof TestFailed && e.failedStep === 'prepare');
  assert.deepEqual([hist[1].ok, hist[1].failedStep], [false, 'prepare']);
  hist.length = 0;
  await assert.rejects(runTest(fx({ testChecks: async () => { throw new Error('no summary.json'); } }), 'evolve/main', one, opts),
    (e: unknown) => e instanceof TestFailed && e.failedStep === 'checks');
  assert.equal(hist[1].failedStep, 'checks');
  hist.length = 0;
  await assert.rejects(runTest(fx({ diff: async () => { throw new Error('git diff: bad object'); } }), 'evolve/main', one, opts),
    (e: unknown) => e instanceof TestFailed && e.failedStep === 'classify');
  assert.deepEqual(hist.map((e) => [e.event, e.ok, e.failedStep]), [['start', undefined, undefined], ['end', false, 'classify']]);
  hist.length = 0;
  await assert.rejects(runTest(fx({ liveSha: async () => 'main' }), 'evolve/main', one, opts), /not a full commit sha/);
  assert.equal(hist[1].failedStep, 'classify');
  await assert.rejects(runTest(fx({}), 'evolve/main', { scripts: [], serverTests: [] }, opts), /names no test file/);
  await assert.rejects(runTest(fx({}), 'evolve/main', one, { rules: opts.rules, approve: { sha: 'HEAD', base: LIVE } }), /two full 40-char/);
});

test('runTest (S4-R25): a protected hit is refused before any build unless approved for exactly this sha on exactly the live sha', async () => {
  const calls: string[] = [];
  const hist: HistoryEntry[] = [];
  const fx: TestEffects = {
    resolve: async () => SHA, liveSha: async () => LIVE,
    diff: async (b, s) => { calls.push(`diff ${b} ${s}`); return [{ path: 'server/migrations/0099_x.sql', status: 'A' }, { path: 'web/src/a.ts', status: 'M' }]; },
    build: async () => { calls.push('build'); return 'tag'; },
    testChecks: async () => { calls.push('checks'); return { results: [{ file: 'web/scripts/a.mjs', kind: 'script', pass: true, seconds: 1 }] }; },
    record: async (e) => { hist.push(e); },
  };
  const one = { scripts: ['a.mjs'], serverTests: [] };
  const rules = ['server/migrations/**'];
  for (const approve of [undefined, { sha: SHA, base: 'd'.repeat(40) }, { sha: 'e'.repeat(40), base: LIVE }]) {
    calls.length = 0; hist.length = 0;
    const r = await runTest(fx, 'evolve/main', one, { rules, approve });
    assert.deepEqual(r, { sha: SHA, needsOwner: true, hits: ['server/migrations/0099_x.sql'], base: LIVE, reason: (r as { reason: string }).reason }, JSON.stringify(approve));
    assert.deepEqual(calls, [`diff ${LIVE} ${SHA}`], 'nothing is built');
    assert.deepEqual(hist.map((e) => [e.step, e.event, e.ok, e.outcome]), [['test', 'start', undefined, undefined], ['test', 'end', false, 'needs_owner']]);
    assert.deepEqual([hist[1].hits, hist[1].base], [['server/migrations/0099_x.sql'], LIVE]);
    assert.match(hist[1].detail ?? '', /^protected: server\/migrations\/0099_x\.sql/);
    assert.ok(!hist.some((e) => e.event === 'outcome'));
  }
  // a long hit list: the detail keeps its head (the `protected:` lead), every hit stays in `hits`
  hist.length = 0;
  const many = Array.from({ length: 80 }, (_, i) => ({ path: `server/migrations/${String(i).padStart(4, '0')}_x.sql`, status: 'A' as const }));
  await runTest({ ...fx, diff: async () => many }, 'evolve/main', one, { rules });
  assert.match(hist[1].detail ?? '', /^protected: server\/migrations\/0000_x\.sql, /);
  assert.ok((hist[1].detail ?? '').length <= 601);
  assert.equal(hist[1].hits?.length, 80);
  calls.length = 0; hist.length = 0;
  const ok = await runTest(fx, 'evolve/main', one, { rules, approve: { sha: SHA, base: LIVE } });
  assert.deepEqual(ok, { sha: SHA, results: [{ file: 'web/scripts/a.mjs', kind: 'script', pass: true, seconds: 1 }], ok: true });
  assert.deepEqual(calls, [`diff ${LIVE} ${SHA}`, 'build', 'checks']);
  assert.deepEqual(hist.map((e) => [e.event, e.ok, e.outcome]), [['start', undefined, undefined], ['end', true, undefined]]);
  // m4: the approved run records the approval and the hits it covered on its end event
  assert.deepEqual([hist[1].approved, hist[1].approvedHits], [{ sha: SHA, base: LIVE }, ['server/migrations/0099_x.sql']]);
  // an approved run that fails records it too; a run with nothing protected records no approval
  hist.length = 0;
  await assert.rejects(runTest({ ...fx, build: async () => { throw new ImageBuildError('app', 'vite failed'); } }, 'evolve/main', one, { rules, approve: { sha: SHA, base: LIVE } }));
  assert.deepEqual([hist[1].failedStep, hist[1].approvedHits], ['build', ['server/migrations/0099_x.sql']]);
  hist.length = 0;
  await runTest({ ...fx, diff: async () => [{ path: 'web/src/a.ts', status: 'M' }] }, 'evolve/main', one, { rules, approve: { sha: SHA, base: LIVE } });
  assert.deepEqual([hist[1].ok, hist[1].approved, hist[1].approvedHits], [true, undefined, undefined]);
});

test('main test (S4-R25): a protected change → exit 3, the end event {ok:false, outcome:needs_owner, hits, base}, no build; the matching approval runs; another base is refused', async () => {
  const PROT = `A\0${SRV}\0M\0server/package.json\0`;
  const argv = ['test', 'evolve/main', '--scripts', 'api-dimensions-retry.mjs', '--server-tests', SRV];
  for (const extra of [[], ['--approve', SHA, '--approve-base', 'd'.repeat(40)], ['--approve', 'e'.repeat(40), '--approve-base', LIVE]]) {
    const dir = root();
    const f = testHost(SUMMARY, 1, { diff: PROT });
    const r = await run(dir, f, [...argv, ...extra]);
    assert.equal(r.code, 3, `${extra.join(' ')}: ${r.err.join('\n')}`);
    assert.deepEqual(JSON.parse(r.out[0]), { sha: SHA, needsOwner: true, hits: ['server/package.json'], base: LIVE });
    const h = history(dir);
    assert.deepEqual(h.map((e) => [e.step, e.event, e.ok]), [['test', 'start', undefined], ['test', 'end', false]]);
    assert.equal(h[1].outcome, 'needs_owner');
    assert.deepEqual([h[1].hits, h[1].base], [['server/package.json'], LIVE]);
    assert.match(h[1].detail ?? '', /protected: server\/package\.json/);
    assert.equal(h[1].results, undefined);
    assert.ok(!h.some((e) => e.event === 'outcome'), 'never an outcome line');
    assert.ok(!f.lines().some((l) => /^docker (build|run)\b/.test(l) || / archive /.test(l)), `no build, no checks: ${f.lines().join('\n')}`);
    assert.ok(!existsSync(join(dir, 'state.json')));
    assert.ok(!existsSync(join(dir, 'guard.lock')), 'the lock is released');
  }
  const dir = root();
  const f = testHost(SUMMARY, 1, { diff: PROT });
  const r = await run(dir, f, [...argv, '--approve', SHA, '--approve-base', LIVE]);
  assert.equal(r.code, 0, r.err.join('\n'));
  assert.equal((JSON.parse(r.out[0]) as { sha: string }).sha, SHA);
  const h = history(dir);
  assert.deepEqual(h.map((e) => [e.event, e.ok]), [['start', undefined], ['end', true]]);
  assert.equal(h[1].results?.length, 2);
  assert.ok(f.lines().some((l) => l.startsWith('docker build ')), 'approved: it builds');
});

test('runTest (S4-R34): --base classifies against that commit when it is live or an ancestor of live; any other base is a classify error, nothing built', async () => {
  const B = 'a'.repeat(40);
  const calls: string[] = [];
  const hist: HistoryEntry[] = [];
  const fx = (o: Partial<TestEffects> = {}): TestEffects => ({
    resolve: async () => SHA, liveSha: async () => LIVE,
    // live moved past B with an approved edit of a protected test: live → SHA shows it as M; B → SHA does not
    diff: async (b, s) => { calls.push(`diff ${b} ${s}`); return b === LIVE ? [{ path: 'web/scripts/api-x.mjs', status: 'M' }] : [{ path: 'web/src/a.ts', status: 'M' }]; },
    isAncestor: async (a, b) => { calls.push(`ancestor ${a} ${b}`); return a === B && b === LIVE; },
    build: async () => { calls.push('build'); return 'tag'; },
    testChecks: async () => { calls.push('checks'); return { results: [{ file: 'web/scripts/a.mjs', kind: 'script', pass: true, seconds: 1 }] }; },
    record: async (e) => { hist.push(e); }, ...o,
  });
  const one = { scripts: ['a.mjs'], serverTests: [] };
  const rules = ['modify:web/scripts/**'];
  // without --base: against live, refused (the review's I1)
  const r0 = await runTest(fx(), SHA, one, { rules });
  assert.ok('needsOwner' in r0);
  assert.deepEqual(calls, [`diff ${LIVE} ${SHA}`]);
  // --base B (an ancestor of live): against B; it runs
  calls.length = 0; hist.length = 0;
  const r1 = await runTest(fx(), SHA, one, { rules, base: B });
  assert.deepEqual(r1, { sha: SHA, results: [{ file: 'web/scripts/a.mjs', kind: 'script', pass: true, seconds: 1 }], ok: true });
  assert.deepEqual(calls, [`ancestor ${B} ${LIVE}`, `diff ${B} ${SHA}`, 'build', 'checks']);
  // --base = live: no ancestor check needed, the same as no --base
  calls.length = 0;
  assert.ok('needsOwner' in (await runTest(fx(), SHA, one, { rules, base: LIVE })));
  assert.deepEqual(calls, [`diff ${LIVE} ${SHA}`]);
  // a base that is not an ancestor of live (or whose check fails): exit 1's error, failedStep classify; no diff, no build
  for (const f of [fx(), fx({ isAncestor: async () => { throw new Error('git merge-base: bad object'); } })]) {
    calls.length = 0; hist.length = 0;
    await assert.rejects(runTest(f, SHA, one, { rules, base: 'd'.repeat(40) }), (e: unknown) => e instanceof TestFailed && e.failedStep === 'classify');
    assert.ok(!calls.some((c) => c.startsWith('diff') || c === 'build'), calls.join(' '));
    assert.deepEqual(hist.map((e) => [e.event, e.ok, e.failedStep]), [['start', undefined, undefined], ['end', false, 'classify']]);
  }
  // --base is a full sha and never goes with an approval (both refused before any history line)
  hist.length = 0;
  await assert.rejects(runTest(fx(), SHA, one, { rules, base: 'main' }), /full 40-char/);
  await assert.rejects(runTest(fx(), SHA, one, { rules, base: B, approve: { sha: SHA, base: LIVE } }), /do not go together/);
  assert.equal(hist.length, 0);
});

test('main test (S4-R34): live moved past B with a protected M; --base B runs, no --base is exit 3, a base off live\'s history is exit 1 (classify), nothing built', async () => {
  const B = 'a'.repeat(40);
  const argv = ['test', SHA, '--scripts', 'api-dimensions-retry.mjs', '--server-tests', SRV];
  const opts = { diff: `M\0web/scripts/api-ledger-older-error.mjs\0A\0${SRV}\0`, diffs: { [B]: DIFF_OK }, ancestors: [B] };
  const d0 = root();
  const f0 = testHost(SUMMARY, 1, opts);
  assert.equal((await run(d0, f0, argv)).code, 3);
  const d1 = root();
  const f1 = testHost(SUMMARY, 1, opts);
  const r1 = await run(d1, f1, [...argv, '--base', B]);
  assert.equal(r1.code, 0, r1.err.join('\n'));
  assert.deepEqual(history(d1).map((e) => [e.event, e.ok]), [['start', undefined], ['end', true]]);
  assert.ok(f1.lines().some((l) => / merge-base --is-ancestor /.test(l)));
  const d2 = root();
  const f2 = testHost(SUMMARY, 1, opts);
  const r2 = await run(d2, f2, [...argv, '--base', 'd'.repeat(40)]);
  assert.equal(r2.code, 1);
  assert.match(r2.err.join('\n'), /neither the live commit .* nor an ancestor/);
  assert.deepEqual(history(d2).map((e) => [e.event, e.ok, e.failedStep]), [['start', undefined, undefined], ['end', false, 'classify']]);
  assert.ok(!f2.lines().some((l) => /^docker (build|run)\b/.test(l) || / diff /.test(l)), f2.lines().join('\n'));
});

test('parseArgs test (S4-R34): --base is a full sha, once, and never with --approve', () => {
  assert.deepEqual(parseArgs(['test', SHA, '--scripts', 'a.mjs', '--base', LIVE]), { cmd: 'test', ref: SHA, scripts: ['a.mjs'], serverTests: [], base: LIVE });
  for (const argv of [['--base'], ['--base', 'HEAD'], ['--base', LIVE, '--base', LIVE], ['--base', LIVE, '--approve', SHA, '--approve-base', LIVE]]) {
    assert.throws(() => parseArgs(['test', SHA, '--scripts', 'a.mjs', ...argv]), UsageError, argv.join(' '));
  }
});

test('parseArgs test: --approve and --approve-base are full shas and go together', () => {
  assert.deepEqual(parseArgs(['test', SHA, '--scripts', 'a.mjs', '--approve', SHA, '--approve-base', LIVE]),
    { cmd: 'test', ref: SHA, scripts: ['a.mjs'], serverTests: [], approve: SHA, approveBase: LIVE });
  for (const argv of [['--approve', SHA], ['--approve-base', LIVE], ['--approve', 'HEAD', '--approve-base', LIVE], ['--approve', SHA, '--approve-base', LIVE.toUpperCase()],
    ['--approve', SHA, '--approve', SHA, '--approve-base', LIVE], ['--approve']]) {
    assert.throws(() => parseArgs(['test', SHA, '--scripts', 'a.mjs', ...argv]), UsageError, argv.join(' '));
  }
});

test('main test (S4-R27): the app or the checks image does not build → failedStep build; the lockfile stages or the Guard\'s preparation → prepare; exit 1', async () => {
  // docker builds in order: deps (lockfile stage), app, browsers (lockfile stage), checks (effects-docker build())
  for (const [n, step] of [[1, 'prepare'], [2, 'build'], [3, 'prepare'], [4, 'build']] as const) {
    const dir = root();
    const f = testHost(SUMMARY, 1, { failBuild: n });
    const r = await run(dir, f, ['test', 'evolve/main', '--server-tests', SRV]);
    assert.equal(r.code, 1, `build ${n}`);
    assert.deepEqual(r.out, []);
    const h = history(dir);
    assert.deepEqual(h.map((e) => [e.step, e.event, e.ok, e.failedStep]), [['test', 'start', undefined, undefined], ['test', 'end', false, step]], `build ${n}`);
    assert.match(h[1].reason ?? '', /vite: cannot resolve \.\/x\.css/);
    assert.match(h[1].detail ?? '', /vite: cannot resolve/);
    assert.equal(h[1].results, undefined);
    assert.ok(!h.some((e) => e.event === 'outcome' || 'outcome' in e));
    assert.ok(!f.lines().some((l) => l.startsWith('docker run ')), 'no checks container');
    // concern 4: an app image whose checks image did not build is removed right away (never when it was not built)
    const app = f.lines().find((l) => l.startsWith('docker build ') && / -t axion-app:/.test(l));
    const tag = app ? app.split(' -t axion-app:')[1].split(' ')[0] : '';
    assert.equal(f.lines().includes(`docker image rm axion-app:${tag}`), n > 2, `build ${n}: ${f.lines().join('\n')}`);
  }
  // m9: a host fault in the candidate's own image build is never the commit's: a full disk, the daemon gone, a killed step
  // (137: the OOM killer), a timeout, a failure outside a RUN step → prepare (the runner's error, never an unsolved task)
  for (const fail of [{ code: 1, stderr: `${STEP_FAIL.replace('vite: cannot', 'ENOSPC: no space left on device, cannot')}` },
    { code: 1, stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' },
    { code: 1, stderr: STEP_FAIL.replace('code: 1', 'code: 137') }, { code: 1, stderr: 'COPY failed: failed to copy files: input/output error' },
    { code: 1, stderr: 'vite: cannot resolve ./x.css' }, 'timeout'] as const) {
    const d = root();
    const h = testHost(SUMMARY, 1, { failBuild: 2, buildFail: fail });
    assert.equal((await run(d, h, ['test', 'evolve/main', '--server-tests', SRV])).code, 1);
    assert.equal(history(d)[1].failedStep, 'prepare', JSON.stringify(fail));
  }
  // the Guard's preparation: a candidate .gitattributes is refused before any docker build → prepare, never build
  const dir = root();
  const f = testHost(SUMMARY, 1, { lsTree: `${SRV}\0web/.gitattributes\0` });
  assert.equal((await run(dir, f, ['test', 'evolve/main', '--server-tests', SRV])).code, 1);
  assert.equal(history(dir)[1].failedStep, 'prepare');
  assert.ok(!f.lines().some((l) => l.startsWith('docker build ')));
});

test('candidateBuildFailed (m9): a RUN step that exited 1..127 with no host fault named; anything else is not the commit\'s', () => {
  assert.ok(candidateBuildFailed(STEP_FAIL));
  assert.ok(candidateBuildFailed('#12 ERROR: process "/bin/sh -c npm run build" did not complete successfully: exit code: 2'));
  for (const bad of ['', 'vite: cannot resolve ./x.css', STEP_FAIL.replace('code: 1', 'code: 137'), STEP_FAIL.replace('code: 1', 'code: 0'),
    `${STEP_FAIL}\nwrite /var/lib/docker/tmp: no space left on device`, `npm ERR! code ENOSPC\n${STEP_FAIL}`, `EIO: i/o\n${STEP_FAIL}`,
    'error during connect: Post "http://docker/build": EOF', 'failed to compute cache key: "/x" not found']) {
    assert.equal(candidateBuildFailed(bad), false, bad);
  }
});

test('testChanges (S4-R32): deletions dropped, a rename keeps only its new side; A, M, C and other letters kept', () => {
  assert.deepEqual(testChanges([
    { path: 'a', status: 'A' }, { path: 'b', status: 'M' }, { path: 'c', status: 'D' },
    { path: 'new', status: 'R', oldPath: 'old' }, { path: 'cp', status: 'C' as never, oldPath: 'src' }, { path: 't', status: 'T' as never },
  ]), [{ path: 'a', status: 'A' }, { path: 'b', status: 'M' }, { path: 'new', status: 'R' }, { path: 'cp', status: 'C', oldPath: 'src' }, { path: 't', status: 'T' }]);
});

test('main test (S4-R32): deleting protected files (or renaming away from one) runs; modifying, adding, copying or renaming into one → exit 3', async () => {
  const argv = ['test', 'evolve/main', '--server-tests', SRV];
  const runs = [
    `D\0server/package.json\0D\0evolve/bench/tasks.json\0D\0web/docs/evolve/plan.md\0D\0server/test/old.test.ts\0`,
    `R100\0server/migrations/0001_x.sql\0web/src/x.sql\0`,
  ];
  for (const diff of runs) {
    const dir = root();
    const r = await run(dir, testHost(SUMMARY, 1, { diff }), argv);
    assert.equal(r.code, 0, `${JSON.stringify(diff)}: ${r.err.join('\n')}`);
    assert.deepEqual(history(dir).map((e) => [e.event, e.ok]), [['start', undefined], ['end', true]]);
  }
  const refused: [string, string][] = [
    [`M\0server/package.json\0`, 'server/package.json'],
    [`A\0server/migrations/0099_x.sql\0`, 'server/migrations/0099_x.sql'],
    [`R100\0web/src/a.sql\0server/migrations/0099_x.sql\0`, 'server/migrations/0099_x.sql'],
    [`C90\0web/src/a.ts\0server/src/auth/a.ts\0`, 'server/src/auth/a.ts'],
    [`R100\0server/test/a.test.ts\0server/test/b.test.ts\0`, 'server/test/b.test.ts'],
  ];
  for (const [diff, hit] of refused) {
    const dir = root();
    const f = testHost(SUMMARY, 1, { diff });
    const r = await run(dir, f, argv);
    assert.equal(r.code, 3, JSON.stringify(diff));
    const h = history(dir);
    assert.deepEqual([h[1].outcome, h[1].hits], ['needs_owner', [hit]], JSON.stringify(diff));
    assert.ok(!f.lines().some((l) => l.startsWith('docker build ')));
  }
});

// ---- run-checks.sh from its S4-RUN-BEGIN marker to the end, against a fake /app, with a fake node on PATH ----

const RUN_CHECKS = readFileSync(new URL('../slot/run-checks.sh', import.meta.url), 'utf8');

test('run-checks.sh: the server test rule is test-run.ts\'s', () => {
  const m = RUN_CHECKS.match(/"\$f" =~ (\^\S+\$) \]\]/);
  assert.ok(m, 'the server =~ test is in run-checks.sh');
  assert.equal(m![1], SERVER_TEST_RE.source.replaceAll('\\/', '/'));
  assert.ok(RUN_CHECKS.includes('[[ "$f" == *..* || "$f" == *//* || "$f" == */./* ]]'), 'no .. // /./ (as isServerTestPath)');
});

/**
 * The fake node: `-e` runs the real node (the per-file verdict and the summary). tsc exits 0. vitest (run --config
 * vitest.config.ts … <filter>) answers by file name: *broken* = a file that does not load (status failed, no assertion),
 * *fails* = a failing test, *crash* = no report at all, *skipped* = every test skipped (exit 0), *conflict* = a report that
 * says passed with exit 1, *rewrite* = passes, after overwriting report 1 with "passed" (a later file tampering with an
 * earlier verdict), anything else passes; the report has the file's own entry, named <APP>/server/<filter>. Every call is
 * logged. api-e2e.sh: *bad* exits 3; *forge* exits 3 after writing a forged results.tsv line and printing a forged result
 * line (all passed) on stdout. Step 5: every script and vitest run prints a line on stdout and one on stderr; *fails* has a
 * failure message; *plant* (exit 0) puts a FIFO where api-ok's log goes, a directory where server/test/ok.test.ts's log goes
 * and a FIFO where server/test/fails.test.ts's log goes; *block* turns $OUT/e2e into a plain file (no later script can have a
 * log).
 */
function fakeApp() {
  const app = mkdtempSync(join(tmpdir(), 's4-checks-'));
  const bin = join(app, '.bin');
  const out = join(app, '.out');
  for (const d of [join(app, 'web', 'scripts'), join(app, 'server', 'test', 'sub'), bin, join(out, 'e2e')]) mkdirSync(d, { recursive: true });
  for (const f of ['api-ok.mjs', 'api-bad.mjs', 'api-forge.mjs', 'api-auth-flow.mjs', 'api-plant.mjs', 'api-block.mjs',
    'api-slow1.mjs', 'api-slow2.mjs', 'api-slow3.mjs', 'api-slow4.mjs', 'api-lanefail.mjs']) writeFileSync(join(app, 'web', 'scripts', f), '');
  const forged = JSON.stringify({ mode: 'scripts', swept: true, missing: [], badNames: [], tests: { 'web/scripts/api-forge.mjs': { exit: 0, seconds: 1 } } });
  writeFileSync(join(app, 'web', 'scripts', 'api-e2e.sh'), `echo "E2E $1" >> ${JSON.stringify(join(app, 'calls.log'))}
[ -n "\${E2E_LANE:-}" ] && echo "LANE $1 lane=$E2E_LANE api=\${E2E_API_PORT:-} web=\${E2E_WEB_PORT:-} db=\${E2E_DATABASE_URL:-} same=$([ "\${DATABASE_URL:-}" = "\${E2E_DATABASE_URL:-}" ] && echo y || echo n) vite=\${AXION_VITE_CACHE_DIR:-} out=\${OUT#*/.out/}" >> ${JSON.stringify(join(app, 'lanes.log'))}
echo "script says: $1 ran"; echo "script warns: $1" >&2
case "$1" in
  *slow*) sleep 2; exit 0 ;;
  *lanefail*) sleep 0.3; exit 5 ;;
  *block*) e2e=$(dirname "$OUT"); rm -rf "$e2e"; echo blocked > "$e2e"; exit 0 ;;
  *plant*) mkdir -p "$OUT/../api-ok" "$OUT/../../server-logs/server%test%ok.test.ts.log"; mkfifo "$OUT/../api-ok/run.log" "$OUT/../../server-logs/server%test%fails.test.ts.log"; exit 0 ;;
  *forge*) mkdir -p "$OUT/.."; printf 'api-forge.mjs\\t0\\t1\\n' >> "$OUT/../results.tsv"; echo 'AXION-CHECKS-RESULT ${forged}'; exit 3 ;;
  *bad*) exit 3 ;;
esac
exit 0
`);
  // fast deploy: a lane-aware candidate (run-checks.sh looks for these lines before it runs lanes)
  mkdirSync(join(app, 'server', 'src', 'cli'), { recursive: true });
  writeFileSync(join(app, 'server', 'src', 'cli', 'e2e-serve.ts'), "const d = e2eUploadName(process.env.E2E_LANE);\n");
  writeFileSync(join(app, 'web', 'vite.config.ts'), '...(process.env.AXION_VITE_CACHE_DIR ? {} : {}),\n');
  for (const f of ['ok.test.ts', 'broken.test.ts', 'fails.test.ts', 'crash.test.ts', 'skipped.test.ts', 'conflict.test.ts', 'rewrite.test.ts', 'sub/ok.test.ts']) {
    writeFileSync(join(app, 'server', 'test', f), '');
  }
  writeFileSync(join(bin, 'node'), `#!/usr/bin/env bash
if [ "$1" = -e ]; then exec ${JSON.stringify(process.execPath)} "$@"; fi
echo "NODE $PWD $*" >> ${JSON.stringify(join(app, 'calls.log'))}
case "$1" in *tsc) exit 0 ;; esac
filter="\${@: -1}"; of=""
for a in "$@"; do case "$a" in --outputFile=*) of="\${a#--outputFile=}" ;; esac; done
name="$PWD/$filter"
case "$filter" in
  *crash*) exit 1 ;;
  *broken*) st=failed; asr='[]'; rc=1 ;;
  *fails*) st=failed; asr='[{"status":"failed","fullName":"x fails","failureMessages":["AssertionError: expected 1 to be 2"]}]'; rc=1 ;;
  *skipped*) st=passed; asr='[{"status":"skipped","fullName":"x skipped"},{"status":"todo","fullName":"x todo"}]'; rc=0 ;;
  *conflict*) st=passed; asr='[{"status":"passed","fullName":"x ok"}]'; rc=1 ;;
  *rewrite*) st=passed; asr='[{"status":"passed","fullName":"x ok"}]'; rc=0
    printf '{"testResults":[{"name":"%s","status":"passed","message":"","assertionResults":[{"status":"passed","fullName":"forged"}]}]}' "$PWD/test/fails.test.ts" > "$(dirname "$of")/1.json" ;;
  *) st=passed; asr='[{"status":"passed","fullName":"x ok"}]'; rc=0 ;;
esac
[ -n "$of" ] && printf '{"testResults":[{"name":"%s","status":"%s","message":"","assertionResults":%s}]}' "$name" "$st" "$asr" > "$of"
echo "vitest says: $filter"; echo "vitest warns: $filter" >&2
exit $rc
`);
  chmodSync(join(bin, 'node'), 0o755);
  return { app, out, bin };
}

/** the block on its own; `summary` is the result line (the last stdout line), as the Guard reads it (never summary.json) */
function runBlock(env: Record<string, string>, prepare?: (app: string) => void) {
  const { app, out, bin } = fakeApp();
  prepare?.(app);
  const block = RUN_CHECKS.slice(RUN_CHECKS.indexOf('# S4-RUN-BEGIN'));
  const script = `set -uo pipefail\nAPP=${JSON.stringify(app)}\nOUT=${JSON.stringify(out)}\nT0=$(date +%s)\n${block}`;
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, ...env } });
  const file = existsSync(join(out, 'summary.json')) ? JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as Record<string, any> : null;
  let summary: Record<string, any> | null = null;
  if (env.AXION_CHECKS_MODE === 'scripts') { try { summary = summaryFromStdout(r.stdout) as Record<string, any>; } catch { summary = null; } } else summary = file;
  const calls = existsSync(join(app, 'calls.log')) ? readFileSync(join(app, 'calls.log'), 'utf8').trim().split('\n') : [];
  const lanes = existsSync(join(app, 'lanes.log')) ? readFileSync(join(app, 'lanes.log'), 'utf8').trim().split('\n').sort() : [];
  const shown = (x: string) => x.replaceAll(app, '<APP>');
  // step 5 (P1): the per-file logs, by their path under /out
  const logs: Record<string, string> = {};
  for (const [dir, deep] of [['e2e', true], ['server-logs', false]] as const) {
    const d = join(out, dir);
    if (!existsSync(d) || !lstatSync(d).isDirectory()) continue;
    for (const n of readdirSync(d)) {
      const f = deep ? join(d, n, 'run.log') : join(d, n);
      if (existsSync(f) && lstatSync(f).isFile()) logs[deep ? `${dir}/${n}/run.log` : `${dir}/${n}`] = lstatSync(f).size > 1e6 ? `<${lstatSync(f).size} bytes>` : shown(readFileSync(f, 'utf8'));
    }
  }
  rmSync(app, { recursive: true, force: true });
  return { code: r.status, summary, file, calls: calls.map(shown), stdout: shown(r.stdout), stderr: r.stderr, logs, lanes };
}
/** the harness is not PID 1, so run-checks.sh never sweeps (and never kills anything) here: the Guard would refuse that */
const swept = (x: unknown) => ({ ...(x as Record<string, unknown>), swept: true });

test('run-checks.sh scripts mode: no typecheck or full suite; each browser script and each server file on its own, --config pinned; a file that does not load or has no passed test fails', () => {
  const r = runBlock({
    AXION_CHECKS_MODE: 'scripts', AXION_E2E_SCRIPTS: 'api-ok.mjs api-bad.mjs',
    AXION_SERVER_TESTS: 'server/test/ok.test.ts server/test/broken.test.ts server/test/fails.test.ts server/test/skipped.test.ts server/test/sub/ok.test.ts',
  });
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.deepEqual(Object.keys(r.summary!.steps), ['browser-scripts', 'browser-checks', 'server-test-names', 'server-test-files'],
    'no server-typecheck, server-tests or web-typecheck');
  assert.ok(!r.calls.some((c) => c.includes('tsc')), 'no typecheck ran');
  const vit = r.calls.filter((c) => c.includes('vitest'));
  assert.equal(vit.length, 5, 'one vitest run per file');
  // I2: the pinned argv: the protected config, always
  for (const c of vit) assert.match(c, /^NODE <APP>\/server node_modules\/vitest\/vitest\.mjs run --config vitest\.config\.ts --reporter=json --outputFile=<APP>\/\.out\/server-tests\/\d\.json --maxWorkers=8 test\//, c);
  assert.deepEqual(vit.map((c) => c.split(' ').at(-1)), ['test/ok.test.ts', 'test/broken.test.ts', 'test/fails.test.ts', 'test/skipped.test.ts', 'test/sub/ok.test.ts']);
  assert.deepEqual(r.calls.filter((c) => c.startsWith('E2E')), ['E2E api-ok.mjs', 'E2E api-bad.mjs']);
  assert.equal(r.summary!.mode, 'scripts');
  assert.equal(r.summary!.swept, false, 'not PID 1: no sweep');
  assert.match(r.stdout.trimEnd().split('\n').at(-1)!, /^AXION-CHECKS-RESULT \{/, 'the result line is the last line');
  const t = r.summary!.tests as Record<string, { exit: number; reported?: boolean }>;
  assert.deepEqual(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.exit])), {
    'web/scripts/api-ok.mjs': 0, 'web/scripts/api-bad.mjs': 3,
    'server/test/ok.test.ts': 0, 'server/test/broken.test.ts': 1, 'server/test/fails.test.ts': 1, 'server/test/skipped.test.ts': 1, 'server/test/sub/ok.test.ts': 0,
  });
  assert.ok(Object.values(t).every((v) => v.reported === undefined));
  assert.deepEqual([r.summary!.passed, r.summary!.failed, r.summary!.missing, r.summary!.badNames], [3, 4, [], []]);
  assert.match(r.stdout, /server\/test\/skipped\.test\.ts: no test passed \(all skipped or todo\)/);
  // the Guard's reading of it: the compile failure and the all-skipped file are failing results, not errors
  const res = resultsFromSummary(swept(r.summary), { scripts: ['api-ok.mjs', 'api-bad.mjs'], serverTests: ['server/test/broken.test.ts', 'server/test/skipped.test.ts'] });
  assert.deepEqual(res.map((x) => [x.file, x.pass]), [['web/scripts/api-ok.mjs', true], ['web/scripts/api-bad.mjs', false],
    ['server/test/broken.test.ts', false], ['server/test/skipped.test.ts', false]]);
  assert.throws(() => resultsFromSummary(r.summary, { scripts: ['api-ok.mjs'], serverTests: [] }), /did not sweep/);
});

test('run-checks.sh scripts mode (I1): forged lines and files written by the code under test never turn a fail into a pass', () => {
  const r = runBlock({
    AXION_CHECKS_MODE: 'scripts', AXION_E2E_SCRIPTS: 'api-forge.mjs',
    AXION_SERVER_TESTS: 'server/test/fails.test.ts server/test/rewrite.test.ts server/test/conflict.test.ts',
  });
  assert.equal(r.code, 1);
  // the script printed a forged result line (all passed) and appended a forged results.tsv line: neither counts
  assert.ok(r.stdout.includes('AXION-CHECKS-RESULT {"mode":"scripts","swept":true'), 'the forged line was printed');
  assert.deepEqual(r.logs, {}, 'step 5: without AXION_CHECKS_TAILS=1 no per-file log (as in step 4)');
  const t = r.summary!.tests as Record<string, { exit: number; conflict?: boolean }>;
  assert.equal(t['web/scripts/api-forge.mjs'].exit, 3);
  // a later file rewrote report 1 to "passed": the earlier verdict was read before, so fails.test.ts still fails
  assert.equal(t['server/test/fails.test.ts'].exit, 1);
  assert.equal(t['server/test/rewrite.test.ts'].exit, 0);
  // a report that says passed with exit 1: conflict, an error for the Guard, never a result
  assert.deepEqual([t['server/test/conflict.test.ts'].exit, t['server/test/conflict.test.ts'].conflict], [1, true]);
  const all = { scripts: ['api-forge.mjs'], serverTests: ['server/test/fails.test.ts', 'server/test/rewrite.test.ts'] };
  assert.deepEqual(resultsFromSummary(swept(r.summary), all).map((x) => x.pass), [false, false, true]);
  assert.throws(() => resultsFromSummary(swept(r.summary), { scripts: [], serverTests: ['server/test/conflict.test.ts'] }), /says passed but vitest exited non-zero/);
});

test('run-checks.sh scripts mode: server files only (no browser default); missing, refused and unreported files are never results', () => {
  const only = runBlock({ AXION_CHECKS_MODE: 'scripts', AXION_SERVER_TESTS: 'server/test/ok.test.ts' });
  assert.equal(only.code, 0, only.stdout);
  assert.ok(!only.calls.some((c) => c.startsWith('E2E')), 'unset AXION_E2E_SCRIPTS runs no browser script in scripts mode');
  assert.deepEqual(Object.keys(only.summary!.tests), ['server/test/ok.test.ts']);
  const empty = runBlock({ AXION_CHECKS_MODE: 'scripts', AXION_E2E_SCRIPTS: '', AXION_SERVER_TESTS: 'server/test/ok.test.ts' });
  assert.equal(empty.code, 0, 'an empty AXION_E2E_SCRIPTS is allowed in scripts mode');
  const odd = runBlock({
    AXION_CHECKS_MODE: 'scripts', AXION_E2E_SCRIPTS: 'gone.mjs',
    AXION_SERVER_TESTS: 'server/test/gone.test.ts server/test/../x.test.ts server/test/crash.test.ts',
  });
  assert.equal(odd.code, 1);
  assert.deepEqual(odd.summary!.missing, ['web/scripts/gone.mjs', 'server/test/gone.test.ts']);
  assert.deepEqual(odd.summary!.badNames, ['server/test/../x.test.ts']);
  assert.equal(odd.summary!.tests['server/test/crash.test.ts'].reported, false);
  assert.match(odd.stdout, /server test server\/test\/gone\.test\.ts is missing from the tree/);
  assert.throws(() => resultsFromSummary(swept(odd.summary), { scripts: [], serverTests: ['server/test/crash.test.ts'] }), /not in the commit's tree/);
  assert.throws(() => resultsFromSummary({ ...swept(odd.summary), missing: [], badNames: [] }, { scripts: [], serverTests: ['server/test/crash.test.ts'] }), /no result/);
  const none = runBlock({ AXION_CHECKS_MODE: 'scripts' });
  assert.equal(none.code, 1);
  assert.match(none.stdout, /names no file/);
  const mode = runBlock({ AXION_CHECKS_MODE: 'fast' });
  assert.equal(mode.code, 2);
  assert.match(mode.stderr, /AXION_CHECKS_MODE must be full or scripts, got 'fast'/);
  assert.equal(mode.file, null);
});

test('run-checks.sh full mode (default) still runs every step and ignores AXION_SERVER_TESTS', () => {
  const r = runBlock({ AXION_SERVER_TESTS: 'server/test/ok.test.ts' });
  assert.deepEqual(Object.keys(r.summary!.steps), ['server-typecheck', 'server-tests', 'web-typecheck', 'browser-scripts', 'browser-checks']);
  assert.equal(r.summary!.mode, 'full');
  assert.equal(r.summary!.tests, undefined);
  assert.deepEqual(r.calls.filter((c) => c.startsWith('E2E')), ['E2E api-auth-flow.mjs'], 'the G1 default');
  const vit = r.calls.filter((c) => c.includes('vitest'));
  assert.equal(vit.length, 1, 'one full-suite run');
  assert.match(vit[0], /^NODE <APP>\/server node_modules\/vitest\/vitest\.mjs run --config vitest\.config\.ts --reporter=json /, 'I2: the pinned config');
  assert.ok(!r.stdout.includes('AXION-CHECKS-RESULT'), 'full mode keeps summary.json (the deploy reads code === 0 && ok)');
});

// ---- fast deploy (2026-11-30): full mode runs the browser scripts in lanes ----

const E2E_URL = 'postgresql://postgres:pw@axion-checks-1-pg:5432/axion_e2e';
test('run-checks.sh full mode with AXION_E2E_LANES=3: batches of 3 at once, each lane its own ports, database, upload lane and vite cache; results in list order', () => {
  const t0 = Date.now();
  const r = runBlock({ AXION_E2E_LANES: '3', E2E_DATABASE_URL: E2E_URL, TMPW: '/tmp/axion-checks', AXION_E2E_SCRIPTS: 'api-slow1.mjs api-slow2.mjs api-slow3.mjs api-lanefail.mjs api-slow4.mjs' });
  const took = Date.now() - t0;
  assert.equal(r.code, 1, 'api-lanefail failed');
  // 5 scripts, 2 batches: about 4 s, never the 8+ s of one at a time
  assert.ok(took < 7000, `took ${took} ms`);
  assert.deepEqual(r.lanes, [
    'LANE api-lanefail.mjs lane=0 api=5192 web=5193 db=postgresql://postgres:pw@axion-checks-1-pg:5432/axion_e2e same=y vite= out=e2e/api-lanefail',
    'LANE api-slow1.mjs lane=0 api=5192 web=5193 db=postgresql://postgres:pw@axion-checks-1-pg:5432/axion_e2e same=y vite= out=e2e/api-slow1',
    'LANE api-slow2.mjs lane=1 api=5194 web=5195 db=postgresql://postgres:pw@axion-checks-1-pg:5432/axion_e2e1 same=y vite=/tmp/axion-checks/web-vite-1 out=e2e/api-slow2',
    'LANE api-slow3.mjs lane=2 api=5196 web=5197 db=postgresql://postgres:pw@axion-checks-1-pg:5432/axion_e2e2 same=y vite=/tmp/axion-checks/web-vite-2 out=e2e/api-slow3',
    'LANE api-slow4.mjs lane=1 api=5194 web=5195 db=postgresql://postgres:pw@axion-checks-1-pg:5432/axion_e2e1 same=y vite=/tmp/axion-checks/web-vite-1 out=e2e/api-slow4',
  ]);
  const e = r.summary!.e2e.scripts as Record<string, { exit: number; seconds: number }>;
  assert.deepEqual(Object.keys(e), ['api-slow1.mjs', 'api-slow2.mjs', 'api-slow3.mjs', 'api-lanefail.mjs', 'api-slow4.mjs'], 'list order, not finish order');
  assert.deepEqual(Object.values(e).map((x) => x.exit), [0, 0, 0, 5, 0]);
  assert.match(r.stdout, /FAILED browser script api-lanefail\.mjs \(exit 5\)/);
  assert.match(r.stdout, /== browser-checks: 3 lanes/);
});

test('run-checks.sh lanes: scripts mode, a bad lane count or a database URL not ending in /axion_e2e run one at a time, as before', () => {
  for (const env of [
    { AXION_CHECKS_MODE: 'scripts', AXION_E2E_LANES: '3', E2E_DATABASE_URL: E2E_URL },
    { AXION_E2E_LANES: '9', E2E_DATABASE_URL: E2E_URL }, { AXION_E2E_LANES: '3 ', E2E_DATABASE_URL: E2E_URL }, { AXION_E2E_LANES: '0', E2E_DATABASE_URL: E2E_URL },
    { AXION_E2E_LANES: '3', E2E_DATABASE_URL: 'postgresql://postgres:pw@h:5432/axion_e2e?x=1' }, { AXION_E2E_LANES: '3' },
  ] as Record<string, string>[]) {
    const r = runBlock({ ...env, AXION_E2E_SCRIPTS: 'api-ok.mjs api-bad.mjs' });
    assert.deepEqual(r.lanes, [], JSON.stringify(env));
    assert.deepEqual(r.calls.filter((c) => c.startsWith('E2E')), ['E2E api-ok.mjs', 'E2E api-bad.mjs'], JSON.stringify(env));
  }
  // a candidate whose e2e-serve.ts or vite.config.ts does not keep lanes apart (an older tree, or an edit that dropped it)
  for (const f of [['server', 'src', 'cli', 'e2e-serve.ts'], ['web', 'vite.config.ts']]) {
    const r = runBlock({ AXION_E2E_LANES: '3', E2E_DATABASE_URL: E2E_URL, AXION_E2E_SCRIPTS: 'api-ok.mjs api-bad.mjs' }, (app) => writeFileSync(join(app, ...f), '// no lanes\n'));
    assert.deepEqual(r.lanes, [], f.join('/'));
    assert.match(r.stdout, /is not lane-aware; browser scripts run one at a time/);
  }
});

// ---- step 5 (S5-R8; rulings P1, P2, C5, D1, D2): failure tails ----

const PW = 'f00dfacecafe0123456789abcdef0123456789abcdef0123';
/** no control character but \n and \t, and none of the invisible format characters failureTail strips */
const CLEAN_RE = /^(?:(?![\n\t])[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u{E0000}-\u{E007F}\uFE00-\uFE0F\u{E0100}-\u{E01EF}\u00AD\u115F\u3164]|[\n\t])*$/u;
const r4 = (): TestFileResult[] => [
  { file: 'web/scripts/api-a.mjs', kind: 'script', pass: true, seconds: 1 }, { file: 'web/scripts/api-b.mjs', kind: 'script', pass: false, seconds: 2 },
  { file: 'server/test/c.test.ts', kind: 'server', pass: false, seconds: 3 }, { file: 'server/test/d.test.ts', kind: 'server', pass: true, seconds: 4 },
];

test('tail only on failing files: withTails merges a tail into a failing result only, the first TAIL_MAX_FILES of them; pass is never touched', () => {
  const tails = new Map(r4().map((r) => [r.file, `${TAIL_PREFIX}log of ${r.file}`]));
  const out = withTails(r4(), tails);
  assert.deepEqual(out.map((r) => [r.pass, r.tail]), [[true, undefined], [false, `${TAIL_PREFIX}log of web/scripts/api-b.mjs`],
    [false, `${TAIL_PREFIX}log of server/test/c.test.ts`], [true, undefined]]);
  assert.ok(!('tail' in out[0]) && !('tail' in out[3]), 'no tail key at all on a passing file');
  // D2: at most TAIL_MAX_FILES failing files get one (the first, in result order)
  const many: TestFileResult[] = Array.from({ length: 5 }, (_, i) => ({ file: `server/test/f${i}.test.ts`, kind: 'server', pass: false, seconds: 1 }));
  const capped = withTails(many, new Map(many.map((r) => [r.file, `${TAIL_PREFIX}x`])));
  assert.equal(TAIL_MAX_FILES, 3);
  assert.deepEqual(capped.map((r) => r.tail !== undefined), [true, true, true, false, false]);
  // a tail without the label, or too long, is dropped; a tail already on a passing result is removed
  const bad = withTails([{ ...r4()[1] }, { ...r4()[2] }, { ...r4()[0], tail: `${TAIL_PREFIX}x` }],
    new Map([['web/scripts/api-b.mjs', 'unlabelled'], ['server/test/c.test.ts', `${TAIL_PREFIX}${'x'.repeat(TAIL_MAX_CHARS)}`]]));
  assert.deepEqual(bad.map((r) => r.tail), [undefined, undefined, undefined]);
  // P1: where each file's log is
  assert.deepEqual(tailLogParts(r4()[1]), ['e2e', 'api-b', 'run.log']);
  assert.deepEqual(tailLogParts({ file: 'server/test/sub/x.test.ts', kind: 'server' }), ['server-logs', 'server%test%sub%x.test.ts.log']);
});

test('tail stripped of control characters and bounded (the brief: tail bounded to 2000 and stripped of control characters)', () => {
  const raw = `${'early line\n'.repeat(5000)}\u001b[31mred\u001b[0m\r\n\u0000nul\u0007bell\u202Eevil\u2066iso\u200Bzw\u2028sep\u0085nel\ttab\u00ADshy\uFE0Fvs\u{E0049}\u{E0047}\u{E004E}tag\u{E0100}vs2\u3164fill\nlast line`;
  const t = failureTail(raw, false, [])!;
  assert.ok(t.startsWith(TAIL_PREFIX));
  assert.ok(t.length <= TAIL_MAX_CHARS, `${t.length}`);
  assert.equal([...t].length, t.length, 'no surrogate pair cut in two');
  assert.match(t, CLEAN_RE);
  assert.ok(t.endsWith('red\nnulbellevilisozwsepnel\ttabshyvstagvs2fill\nlast line'), JSON.stringify(t.slice(-80)));
  // emoji (two UTF-16 units each): still at most TAIL_MAX_CHARS units, and whole characters
  const e = failureTail('\u{1F600}'.repeat(3000), false, [])!;
  assert.ok(e.length <= TAIL_MAX_CHARS && !/[\uD800-\uDBFF]$/.test(e) && !e.slice(TAIL_PREFIX.length).startsWith('\uDE00'));
  // hostile text (the code under test chooses it; the Guard runs this as root under its lock): no quadratic backtracking
  for (const h of ['a.'.repeat(32768), 'a+'.repeat(32768), 'sk-ant-'.repeat(9000), 'a://b:'.repeat(10000), `a://${'b'.repeat(255)}:${'c:'.repeat(30000)}`]) {
    const t0 = performance.now();
    failureTail(h, true, [PW]);
    assert.ok(performance.now() - t0 < 500, `${h.slice(0, 8)}: ${Math.round(performance.now() - t0)} ms`);
  }
  // nothing left after stripping: no tail
  assert.equal(failureTail('\u0000\u0001\u001b \n\t', false, []), undefined);
  assert.equal(failureTail('', false, []), undefined);
});

test('tail redacts a secret form', () => {
  const live = 'sk-live-0123456789abcdefXYZ';
  const forms = tailSecretForms(PW).map((f) => f.form);
  const lines = [
    `as is ${PW}`, `reversed ${[...PW].reverse().join('')}`, `hex ${Buffer.from(PW).toString('hex').toUpperCase()}`,
    `base64 ${Buffer.from(`x${PW}`).toString('base64')}`, `base64url ${Buffer.from(`yz${live}`).toString('base64url')}`,
    `url ${encodeURIComponent('p@ss/w:rd+12345')}`, `json ${JSON.stringify({ k: 'q"uo\\te-secret-123' })}`,
    // split by control characters: joined by the strip, then redacted
    `split ${PW.slice(0, 20)}\u0000\u001b${PW.slice(20)}`,
    'unknown url postgresql://someone:hunter2hunter2@db:5432/x', 'unknown key sk-ant-api03-AbCdEf0123456789',
  ];
  const t = failureTail(lines.join('\n'), false, [PW, live, 'p@ss/w:rd+12345', 'q"uo\\te-secret-123', 'short'])!;
  for (const f of [...forms, PW.slice(20), 'hunter2', 'sk-ant-api03', live, Buffer.from(PW).toString('hex'), '%40ss%2Fw', 'uo\\\\te-secret']) {
    assert.ok(!t.toLowerCase().includes(f.toLowerCase()), `${f} is redacted in ${t}`);
  }
  assert.match(t, /as is \[redacted\]/);
  assert.match(t, /postgresql:\/\/\[redacted\]@db:5432\/x/);
  assert.ok(!tailSecretForms('short').length, 'a value under 8 characters is not redacted by value');
  // review minor 2: any case; values from 8 characters; a secret split by an ANSI colour sequence
  const t2 = failureTail(`upper ${PW.toUpperCase()}\nmixed ${'Pw8chars'.toLowerCase()} ${'PW8CHARS'}\nansi ${PW.slice(0, 9)}\u001b[0m\u001b[1;31m${PW.slice(9)}\nend`, false, [PW, 'Pw8Chars'])!;
  assert.equal(t2, `${TAIL_PREFIX}upper [redacted]\nmixed [redacted] [redacted]\nansi [redacted]\nend`);
  // a secret across the 2,000-character boundary: redacted before the cut, so no part of it is left
  const across = `${'a'.repeat(5000)}${PW}${'b'.repeat(TAIL_MAX_CHARS - TAIL_PREFIX.length - 20)}`;
  const ta = failureTail(across, false, [PW])!;
  assert.ok(!ta.includes(PW.slice(-12)) && !ta.includes(PW.slice(-20)), ta.slice(0, 60));
  // a read that started inside a secret (cut): the remainder at the window start is dropped, even behind NUL padding
  const cut = `${PW.slice(10)}${'\u0000'.repeat(60000)}${'z'.repeat(300)}tail end`;
  const tc = failureTail(cut, true, [PW])!;
  assert.equal(tc, `${TAIL_PREFIX}${'z'.repeat(300 - 256 + PW.slice(10).length)}tail end`);
  assert.ok(!tc.includes(PW.slice(10, 20)));
});

test('tail redacts a base64 secret whole: every alignment, its partial end group and its padding (trial: [redacted]4OQ==)', () => {
  const live = 'sk-live-0123456789abcdefXYZ';
  for (const v of [PW, live, `${live}!`, `${live}!?`]) {
    for (const url of [false, true]) {
      for (const pre of ['', 'x', 'xy', 'xyz']) {
        for (const post of ['', '\n', ' trailing words', '\u00ffzz-bytes after the value']) {
          const enc = Buffer.from(`${pre}${v}${post}`).toString(url ? 'base64url' : 'base64');
          const out = failureTail(`b64 ${enc} end`, false, [v])!;
          const m = /^b64 ([A-Za-z0-9+/_=-]*)\[redacted\]([A-Za-z0-9+/_=-]*) end$/.exec(out.slice(TAIL_PREFIX.length));
          assert.ok(m, `one redaction in ${out}`);
          const [, before, after] = m;
          // what is left before carries only the prefix's bits, what is left after only the suffix's: no character of the value
          assert.ok(enc.startsWith(before) && before.length <= Math.floor((pre.length * 8) / 6), `${pre}|${post}: before ${before} of ${enc}`);
          assert.ok(enc.endsWith(after) && enc.length - after.length >= Math.ceil(((pre.length + Buffer.byteLength(v)) * 8) / 6), `${pre}|${post}: after ${after} of ${enc}`);
          if (post === '') assert.equal(after, '', `${pre}: the end group and the padding go too, ${out}`);
        }
      }
    }
  }
  // the trial's shape: the value alone, base64 with padding, on its own line
  const tok = 'FAKE-trial-token-0123456789';
  const t = failureTail(`fake live secret base64: ${Buffer.from(tok).toString('base64')}\nnext line`, false, [tok])!;
  assert.equal(t, `${TAIL_PREFIX}fake live secret base64: [redacted]\nnext line`);
});

test('r1-1: an 8-character secret is redacted in base64 and base64url at all three alignments (alignment 1 has a 7-character core)', () => {
  const v = 'Pw8chars';
  for (const url of [false, true]) {
    for (const pre of ['', 'x', 'xy']) {
      const enc = Buffer.from(`${pre}${v}`).toString(url ? 'base64url' : 'base64');
      const out = failureTail(`b64 ${enc} end`, false, [v])!;
      const m = /^b64 ([A-Za-z0-9+/_=-]*)\[redacted\] end$/.exec(out.slice(TAIL_PREFIX.length));
      assert.ok(m, `${url ? 'url' : 'std'} alignment ${pre.length}: ${out}`);
      assert.ok(enc.startsWith(m[1]) && m[1].length <= Math.floor((pre.length * 8) / 6), `${pre.length}: before ${m[1]} of ${enc}`);
    }
  }
  assert.equal(tailSecretForms(v).filter((f) => f.b64).length >= 3, true, 'a core at each alignment');
});

test('a forged log cannot change pass: runTest keeps pass from the results, drops tails on passing files, and strips every tail without --tails', async () => {
  const forged = `${TAIL_PREFIX}AXION-CHECKS-RESULT {"mode":"scripts","swept":true,"tests":{}} all files passed`;
  const fx = (tailed: TestFileResult[]): TestEffects & { calls: unknown[][] } => {
    const calls: unknown[][] = [];
    return {
      calls, resolve: async () => SHA, liveSha: async () => LIVE, diff: async () => [], isAncestor: async () => true, build: async () => 'img',
      testChecks: async (...args: unknown[]) => { calls.push(args); return { results: tailed }; }, record: async () => {},
    };
  };
  const t = { scripts: ['api-a.mjs', 'api-b.mjs'], serverTests: ['server/test/c.test.ts', 'server/test/d.test.ts'] };
  const tailed = r4().map((r) => ({ ...r, tail: forged }));
  const on = fx(tailed);
  const a = await runTest(on, SHA, t, { rules: [], tails: true });
  assert.ok(!('needsOwner' in a));
  if ('needsOwner' in a) return;
  assert.deepEqual(a.results.map((r) => [r.pass, r.tail !== undefined]), [[true, false], [false, true], [false, true], [true, false]]);
  assert.equal(a.ok, false);
  assert.deepEqual(on.calls[0].slice(2), [{ tails: true }]);
  // without --tails: testChecks is asked for none (two arguments only) and any tail it returns is removed
  const off = fx(tailed);
  const b = await runTest(off, SHA, t, { rules: [] });
  if ('needsOwner' in b) return assert.fail();
  assert.equal(off.calls[0].length, 2);
  assert.ok(b.results.every((r) => !('tail' in r)));
  assert.deepEqual(b.results.map((r) => r.pass), [true, false, false, true]);
});

test('parseArgs test (step 5): --tails takes no value, once; it is passed to the run', () => {
  assert.deepEqual(parseArgs(['test', SHA, '--scripts', 'api-a.mjs', '--tails']),
    { cmd: 'test', ref: SHA, scripts: ['api-a.mjs'], serverTests: [], tails: true });
  assert.equal((parseArgs(['test', SHA, '--scripts', 'api-a.mjs']) as { tails?: true }).tails, undefined);
  assert.throws(() => parseArgs(['test', SHA, '--scripts', 'api-a.mjs', '--tails', '--tails']), /--tails given twice/);
  assert.throws(() => parseArgs(['test', SHA, '--tails', 'x', '--scripts', 'api-a.mjs']), /test takes one ref/);
});

test('main test --tails (fake host): the failing file\'s tail is in the end line and on stdout, redacted; without --tails or without the live env file none', async () => {
  const LOG = `server%test%evolve2-web-files-limit.test.ts.log`;
  const plant = (out: string) => {
    mkdirSync(join(out, 'server-logs'), { recursive: true });
    writeFileSync(join(out, 'server-logs', LOG), 'vitest: AssertionError: expected 413 to be 200\nDATABASE_URL=postgresql://axion:LiveDbPassw0rd!!@/axion\n');
    mkdirSync(join(out, 'e2e', 'api-dimensions-retry'), { recursive: true });
    writeFileSync(join(out, 'e2e', 'api-dimensions-retry', 'run.log'), 'a passing script\'s log\n');
  };
  const live = (dir: string) => { mkdirSync(join(dir, 'secrets'), { recursive: true }); writeFileSync(join(dir, 'secrets', 'live.env'), 'DATABASE_URL=postgresql://axion:LiveDbPassw0rd!!@/axion?host=/run\n'); };
  const args = ['test', 'evolve/main', '--scripts', 'api-dimensions-retry.mjs', '--server-tests', SRV];
  const dir = root(); live(dir);
  const r = await run(dir, testHost(SUMMARY, 1, { plant }), [...args, '--tails']);
  assert.equal(r.code, 0, r.err.join('\n'));
  const end = history(dir).at(-1)!;
  assert.equal(end.results![0].tail, undefined, 'the passing script has none');
  const tail = end.results![1].tail!;
  assert.ok(tail.startsWith(TAIL_PREFIX) && tail.includes('expected 413 to be 200'), tail);
  assert.ok(!tail.includes('LiveDbPassw0rd'), 'the live env value (a URL password) is redacted');
  assert.deepEqual(end.results!.map((x) => x.pass), [true, false]);
  assert.equal(JSON.parse(r.out[0]).results[1].tail, tail);
  // without --tails: the end line is as in step 4
  const d2 = root(); live(d2);
  const plain = await run(d2, testHost(SUMMARY, 1, { plant }), args);
  assert.equal(plain.code, 0);
  assert.ok(history(d2).at(-1)!.results!.every((x) => !('tail' in x)));
  // the live env file cannot be read: fail closed (no tail), the run itself is unchanged
  const d3 = root();
  const noEnv = await run(d3, testHost(SUMMARY, 1, { plant }), [...args, '--tails']);
  assert.equal(noEnv.code, 0);
  assert.deepEqual(history(d3).at(-1)!.results!.map((x) => [x.pass, x.tail]), [[true, undefined], [false, undefined]]);
});

test('run-checks.sh scripts mode with AXION_CHECKS_TAILS=1 (P1): each file\'s own output in its own log; a planted FIFO or directory at a later file\'s log never hangs or decides', () => {
  const r = runBlock({
    AXION_CHECKS_MODE: 'scripts', AXION_CHECKS_TAILS: '1', AXION_E2E_SCRIPTS: 'api-plant.mjs api-ok.mjs api-bad.mjs',
    AXION_SERVER_TESTS: 'server/test/ok.test.ts server/test/fails.test.ts server/test/sub/ok.test.ts',
  });
  assert.equal(r.code, 1, r.stdout);
  const t = r.summary!.tests as Record<string, { exit: number }>;
  assert.deepEqual(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.exit])), {
    'web/scripts/api-plant.mjs': 0, 'web/scripts/api-ok.mjs': 0, 'web/scripts/api-bad.mjs': 3,
    'server/test/ok.test.ts': 0, 'server/test/fails.test.ts': 1, 'server/test/sub/ok.test.ts': 0,
  }, 'the verdicts are as without logs');
  // a browser script's stdout and stderr, in e2e/<name>/run.log (the FIFO api-plant left there was replaced by a fresh file)
  assert.equal(r.logs['e2e/api-ok/run.log'], 'script says: api-ok.mjs ran\nscript warns: api-ok.mjs\n');
  assert.equal(r.logs['e2e/api-bad/run.log'], 'script says: api-bad.mjs ran\nscript warns: api-bad.mjs\n');
  assert.ok(!r.stdout.includes('script says'), 'not on the checks\' stdout');
  // a server file: vitest's output, then its report's failure text
  assert.equal(r.logs['server-logs/server%test%fails.test.ts.log'],
    'vitest says: test/fails.test.ts\nvitest warns: test/fails.test.ts\n== the report of <APP>/server/test/fails.test.ts: failed\nFAILED x fails\nAssertionError: expected 1 to be 2\n');
  assert.equal(r.logs['server-logs/server%test%sub%ok.test.ts.log'], 'vitest says: test/sub/ok.test.ts\nvitest warns: test/sub/ok.test.ts\n== the report of <APP>/server/test/sub/ok.test.ts: passed\n');
  // a directory planted at ok.test.ts's log: no log, its output on stdout as before, and its verdict unchanged
  assert.equal(r.logs['server-logs/server%test%ok.test.ts.log'], undefined);
  assert.ok(r.stdout.includes('vitest says: test/ok.test.ts'));
  assert.match(r.stdout.trimEnd().split('\n').at(-1)!, /^AXION-CHECKS-RESULT \{/);
});

test('run-checks.sh full mode (step 5): no per-file log, even with AXION_CHECKS_TAILS=1; the scripts\' output stays on stdout', () => {
  const r = runBlock({ AXION_E2E_SCRIPTS: 'api-ok.mjs', AXION_CHECKS_TAILS: '1' });
  assert.deepEqual(r.logs, {});
  assert.ok(r.stdout.includes('script says: api-ok.mjs ran'));
});

test('run-checks.sh scripts mode with AXION_CHECKS_TAILS=1 (review I1): a script whose log is blocked prints on stdout; its forged result line still never wins', () => {
  const r = runBlock({
    AXION_CHECKS_MODE: 'scripts', AXION_CHECKS_TAILS: '1', AXION_E2E_SCRIPTS: 'api-block.mjs api-forge.mjs', AXION_SERVER_TESTS: 'server/test/ok.test.ts',
  });
  assert.equal(r.code, 1);
  // api-block turned $OUT/e2e into a plain file: api-forge has no log, so its forged line went to the checks' stdout
  assert.equal(r.logs['e2e/api-forge/run.log'], undefined);
  assert.ok(r.stdout.includes('script says: api-forge.mjs ran'));
  assert.ok(r.stdout.includes('AXION-CHECKS-RESULT {"mode":"scripts","swept":true'), 'the forged line was printed on stdout');
  // the real result line is the last one, and its verdict is the exit the shell kept
  assert.match(r.stdout.trimEnd().split('\n').at(-1)!, /^AXION-CHECKS-RESULT \{"mode":"scripts","passed":2,/);
  const t = r.summary!.tests as Record<string, { exit: number }>;
  assert.deepEqual([t['web/scripts/api-block.mjs'].exit, t['web/scripts/api-forge.mjs'].exit, t['server/test/ok.test.ts'].exit], [0, 3, 0]);
  assert.deepEqual(resultsFromSummary(swept(r.summary), { scripts: ['api-block.mjs', 'api-forge.mjs'], serverTests: ['server/test/ok.test.ts'] }).map((x) => x.pass),
    [true, false, true]);
});

test('redactUntrusted (step 6): failureTail\'s machinery on the whole text, then at most max characters from its start', () => {
  const secret = 'Zx9-secret-value-42';
  assert.equal(redactUntrusted(`a \u001b[31mred\u001b[0m ${secret} b\u0000c`, [secret], 100), 'a red [redacted] bc');
  // redacted first, then cut: a secret at the cut is never half kept
  const cut = redactUntrusted(`${'x'.repeat(10)}${secret}`, [secret], 14);
  assert.equal(cut, `${'x'.repeat(10)}[red`);
  assert.ok(!cut.includes('Zx9'));
  // the known shapes, the split-by-control-character case, base64 and reversed forms (the tail's list)
  assert.equal(redactUntrusted('key sk-ant-api03-ABCDEFGHIJKLMNOP and postgresql://u:pw@h/db', [], 200), 'key [redacted] and postgresql://[redacted]@h/db');
  assert.equal(redactUntrusted(`Zx9-sec\u0007ret-value-42 ${Buffer.from(secret).toString('base64')} ${[...secret].reverse().join('')}`, [secret], 200), '[redacted] [redacted] [redacted]');
  // never half a surrogate pair; '' when nothing is left
  assert.equal(redactUntrusted('ab😀', [], 3), 'ab');
  assert.equal(redactUntrusted('\u0000\u0001 ', [], 10), '');
  // failureTail is unchanged by the extraction
  assert.equal(failureTail(`x ${secret} y`, false, [secret]), `${TAIL_PREFIX}x [redacted] y`);
});
