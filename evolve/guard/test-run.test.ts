// Step 4 (Task 2): `axion-guard test`: argument rules, results from a summary, the lock, the history lines, and
// run-checks.sh's scripts mode on its own (a fake /app and a fake node).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { main, parseArgs, UsageError } from './cli.ts';
import { isServerTestPath, resultsFromSummary, runTest, SERVER_TEST_RE } from './test-run.ts';
import type { TestEffects } from './test-run.ts';
import type { HistoryEntry } from './deploy.ts';
import { fakeHost } from './testing.ts';

const SHA = 'c'.repeat(40);
const SRV = 'server/test/evolve2-web-files-limit.test.ts';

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

/** a fake host for one whole test run: git resolves the ref, build succeeds, the checks container writes `summary` */
function testHost(summary: unknown | null, code = 1) {
  return fakeHost((c) => {
    const a = c.args;
    if (c.cmd === 'id') return { stdout: a[0] === '-u' ? '998\n' : '997\n' };
    if (c.cmd === 'tar') return {};
    if (c.cmd === 'git') {
      const g = a.slice(2).join(' ');
      if (g === 'rev-parse --verify evolve/main^{commit}') return { stdout: `${SHA}\n` };
      if (g === `ls-tree -r -z --name-only ${SHA}`) return { stdout: `${SRV}\0` };
      if (g.startsWith('archive ')) return {};
      return { code: 128, stderr: `fatal: unexpected git ${g}` };
    }
    if (a[0] === 'run' && a.some((x) => x.startsWith('axion-checks:'))) {
      const out = a.find((x) => x.endsWith(':/out'))!.slice(0, -':/out'.length);
      if (summary !== null) writeFileSync(join(out, 'summary.json'), JSON.stringify(summary));
      return { code, stdout: '== summary\n' };
    }
    return undefined;
  });
}

const SUMMARY = {
  mode: 'scripts', passed: 1, failed: 1, ok: false, steps: {}, missing: [], badNames: [],
  tests: { 'web/scripts/api-dimensions-retry.mjs': { exit: 0, seconds: 41 }, [SRV]: { exit: 1, seconds: 7 } },
};

test('parseArgs test: comma lists, an empty value means none; bad names, `..`, duplicates and no file at all are usage errors', () => {
  assert.deepEqual(parseArgs(['test', 'evolve/main', '--scripts', 'a.mjs,b.mjs', '--server-tests', `${SRV},server/test/sub/x.test.ts`]), {
    cmd: 'test', ref: 'evolve/main', scripts: ['a.mjs', 'b.mjs'], serverTests: [SRV, 'server/test/sub/x.test.ts'],
  });
  assert.deepEqual(parseArgs(['test', SHA, '--server-tests', SRV, '--scripts', '']), { cmd: 'test', ref: SHA, scripts: [], serverTests: [SRV] });
  assert.deepEqual(parseArgs(['test', 'incoming/evolve-proof-m1-a1-base', '--scripts', '_helper.mjs']),
    { cmd: 'test', ref: 'incoming/evolve-proof-m1-a1-base', scripts: ['_helper.mjs'], serverTests: [] });
  const bad: string[][] = [
    ['test'], ['test', '--scripts', 'a.mjs'], ['test', 'main'], ['test', 'main', '--scripts', ''], ['test', 'a', 'b', '--scripts', 'a.mjs'],
    ['test', 'main', '--scripts', 'web/scripts/a.mjs'], ['test', 'main', '--scripts', '../a.mjs'], ['test', 'main', '--scripts', 'a b.mjs'],
    ['test', 'main', '--scripts', 'a.js'], ['test', 'main', '--scripts', 'a.mjs,'], ['test', 'main', '--scripts', 'a.mjs,a.mjs'],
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
    assert.ok(!h.some((e) => e.event === 'outcome'));
    const checks = f.calls.find((c) => c.args.some((x) => x.startsWith('axion-checks:')) && c.args[0] === 'run')!;
    const tag = checks.args.find((x) => x.startsWith('axion-checks:'))!.slice('axion-checks:'.length);
    assert.ok(f.lines().includes(`docker image rm axion-app:${tag}`), 'the app image goes on an error too');
  }
});

test('runTest: an unresolvable ref throws before any history line; a failed build records the end ok:false', async () => {
  const hist: HistoryEntry[] = [];
  const fx = (o: Partial<TestEffects>): TestEffects => ({
    resolve: async () => SHA, build: async () => 'tag', testChecks: async () => ({ results: [] }), record: async (e) => { hist.push(e); }, ...o,
  });
  await assert.rejects(runTest(fx({ resolve: async () => { throw new Error('git rev-parse: unknown revision'); } }), 'nope', { scripts: ['a.mjs'], serverTests: [] }), /unknown revision/);
  assert.equal(hist.length, 0);
  await assert.rejects(runTest(fx({ build: async () => { throw new Error('docker build: no space'); } }), 'evolve/main', { scripts: ['a.mjs'], serverTests: [] }), /no space/);
  assert.deepEqual(hist.map((e) => [e.step, e.event, e.ok]), [['test', 'start', undefined], ['test', 'end', false]]);
  assert.match(hist[1].detail ?? '', /no space/);
  await assert.rejects(runTest(fx({}), 'evolve/main', { scripts: [], serverTests: [] }), /names no test file/);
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
 * The fake node: `-e` runs the real node (the summary). tsc exits 0. vitest (run <filter>) answers by file name: *broken*
 * = a file that does not load (status failed, no assertion), *fails* = a failing test, *crash* = no report at all, anything
 * else passes; the report has the file's own entry, named <APP>/server/<filter>. Every call is logged.
 */
function fakeApp() {
  const app = mkdtempSync(join(tmpdir(), 's4-checks-'));
  const bin = join(app, '.bin');
  const out = join(app, '.out');
  for (const d of [join(app, 'web', 'scripts'), join(app, 'server', 'test', 'sub'), bin, join(out, 'e2e')]) mkdirSync(d, { recursive: true });
  for (const f of ['api-ok.mjs', 'api-bad.mjs', 'api-auth-flow.mjs']) writeFileSync(join(app, 'web', 'scripts', f), '');
  writeFileSync(join(app, 'web', 'scripts', 'api-e2e.sh'), `echo "E2E $1" >> ${JSON.stringify(join(app, 'calls.log'))}\ncase "$1" in *bad*) exit 3 ;; esac\nexit 0\n`);
  for (const f of ['ok.test.ts', 'broken.test.ts', 'fails.test.ts', 'crash.test.ts', 'sub/ok.test.ts']) writeFileSync(join(app, 'server', 'test', f), '');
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
  *fails*) st=failed; asr='[{"status":"failed","fullName":"x fails"}]'; rc=1 ;;
  *) st=passed; asr='[{"status":"passed","fullName":"x ok"}]'; rc=0 ;;
esac
[ -n "$of" ] && printf '{"testResults":[{"name":"%s","status":"%s","message":"","assertionResults":%s}]}' "$name" "$st" "$asr" > "$of"
exit $rc
`);
  chmodSync(join(bin, 'node'), 0o755);
  return { app, out, bin };
}

function runBlock(env: Record<string, string>) {
  const { app, out, bin } = fakeApp();
  const block = RUN_CHECKS.slice(RUN_CHECKS.indexOf('# S4-RUN-BEGIN'));
  const script = `set -uo pipefail\nAPP=${JSON.stringify(app)}\nOUT=${JSON.stringify(out)}\nT0=$(date +%s)\n${block}`;
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, ...env } });
  const summary = existsSync(join(out, 'summary.json')) ? JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as Record<string, any> : null;
  const calls = existsSync(join(app, 'calls.log')) ? readFileSync(join(app, 'calls.log'), 'utf8').trim().split('\n') : [];
  const shown = (s: string) => s.replaceAll(app, '<APP>');
  rmSync(app, { recursive: true, force: true });
  return { code: r.status, summary, calls: calls.map(shown), stdout: shown(r.stdout), stderr: r.stderr };
}

test('run-checks.sh scripts mode: no typecheck or full suite; each browser script and each server file on its own; a file that does not load fails', () => {
  const r = runBlock({
    AXION_CHECKS_MODE: 'scripts', AXION_E2E_SCRIPTS: 'api-ok.mjs api-bad.mjs',
    AXION_SERVER_TESTS: 'server/test/ok.test.ts server/test/broken.test.ts server/test/fails.test.ts server/test/sub/ok.test.ts',
  });
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.deepEqual(Object.keys(r.summary!.steps), ['browser-scripts', 'browser-checks', 'server-test-names', 'server-test-files'],
    'no server-typecheck, server-tests or web-typecheck');
  assert.ok(!r.calls.some((c) => c.includes('tsc')), 'no typecheck ran');
  const vit = r.calls.filter((c) => c.includes('vitest'));
  assert.equal(vit.length, 4, 'one vitest run per file');
  assert.ok(vit.every((c) => c.startsWith('NODE <APP>/server node_modules/vitest/vitest.mjs run --reporter=json --outputFile=')), vit.join('\n'));
  assert.deepEqual(vit.map((c) => c.split(' ').at(-1)), ['test/ok.test.ts', 'test/broken.test.ts', 'test/fails.test.ts', 'test/sub/ok.test.ts']);
  assert.deepEqual(r.calls.filter((c) => c.startsWith('E2E')), ['E2E api-ok.mjs', 'E2E api-bad.mjs']);
  assert.equal(r.summary!.mode, 'scripts');
  const t = r.summary!.tests as Record<string, { exit: number; reported?: boolean }>;
  assert.deepEqual(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.exit])), {
    'web/scripts/api-ok.mjs': 0, 'web/scripts/api-bad.mjs': 3,
    'server/test/ok.test.ts': 0, 'server/test/broken.test.ts': 1, 'server/test/fails.test.ts': 1, 'server/test/sub/ok.test.ts': 0,
  });
  assert.ok(Object.values(t).every((v) => v.reported === undefined));
  assert.deepEqual([r.summary!.passed, r.summary!.failed, r.summary!.missing, r.summary!.badNames], [3, 3, [], []]);
  // the Guard's reading of it: the compile failure is a failing result, not an error
  const res = resultsFromSummary(r.summary, { scripts: ['api-ok.mjs', 'api-bad.mjs'], serverTests: ['server/test/broken.test.ts'] });
  assert.deepEqual(res.map((x) => [x.file, x.pass]), [['web/scripts/api-ok.mjs', true], ['web/scripts/api-bad.mjs', false], ['server/test/broken.test.ts', false]]);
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
  assert.throws(() => resultsFromSummary(odd.summary, { scripts: [], serverTests: ['server/test/crash.test.ts'] }), /not in the commit's tree/);
  assert.throws(() => resultsFromSummary({ ...odd.summary, missing: [], badNames: [] }, { scripts: [], serverTests: ['server/test/crash.test.ts'] }), /no result/);
  const none = runBlock({ AXION_CHECKS_MODE: 'scripts' });
  assert.equal(none.code, 1);
  assert.match(none.stdout, /names no file/);
  const mode = runBlock({ AXION_CHECKS_MODE: 'fast' });
  assert.equal(mode.code, 2);
  assert.match(mode.stderr, /AXION_CHECKS_MODE must be full or scripts, got 'fast'/);
  assert.equal(mode.summary, null);
});

test('run-checks.sh full mode (default) still runs every step and ignores AXION_SERVER_TESTS', () => {
  const r = runBlock({ AXION_SERVER_TESTS: 'server/test/ok.test.ts' });
  assert.deepEqual(Object.keys(r.summary!.steps), ['server-typecheck', 'server-tests', 'web-typecheck', 'browser-scripts', 'browser-checks']);
  assert.equal(r.summary!.mode, 'full');
  assert.equal(r.summary!.tests, undefined);
  assert.deepEqual(r.calls.filter((c) => c.startsWith('E2E')), ['E2E api-auth-flow.mjs'], 'the G1 default');
  assert.equal(r.calls.filter((c) => c.includes('vitest')).length, 1, 'one full-suite run');
});
