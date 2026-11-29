// G1: which browser scripts the checks of one candidate run (e2e-scripts.ts), and where the regression list comes from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ALWAYS_E2E, E2E_SCRIPT_NAME_RE, changedE2eScripts, parseE2eList, removedE2eScripts, selectE2eScripts } from './e2e-scripts.ts';
import type { Change } from './deploy.ts';
import { loadConfig } from './config.ts';
import { classify, parseRules } from './classify.ts';

const RULES = parseRules(readFileSync(new URL('../protected.txt', import.meta.url), 'utf8'));
const REPO_LIST = readFileSync(new URL('../e2e-scripts.txt', import.meta.url), 'utf8');

test('the name rule is exactly the agreed one', () => {
  assert.equal(E2E_SCRIPT_NAME_RE.source, '^[A-Za-z0-9_-][A-Za-z0-9._-]*\\.mjs$');
  // m2: no leading `.` (`..mjs`, `...mjs`, `.x.mjs`); helpers (`_session.mjs`) and plain names still pass
  for (const bad of ['..mjs', '...mjs', '.x.mjs', '.mjs']) assert.ok(!E2E_SCRIPT_NAME_RE.test(bad), bad);
  for (const ok of ['_session.mjs', 'api-c05.mjs', 'h6-live-loading.mjs', 'a.b.mjs']) assert.ok(E2E_SCRIPT_NAME_RE.test(ok), ok);
  assert.equal(ALWAYS_E2E, 'api-auth-flow.mjs');
});

test('parseE2eList: one name per line, # comments and blank lines ignored, duplicates once; a bad line throws with its number', () => {
  assert.deepEqual(parseE2eList('# head\n\napi-a.mjs\r\n  api-b.mjs  \n# api-c.mjs\napi-a.mjs\n'), ['api-a.mjs', 'api-b.mjs']);
  assert.deepEqual(parseE2eList(''), []);
  for (const [text, line] of [['api-a.mjs\nsub/x.mjs\n', 2], ['a b.mjs', 1], ['x.js', 1], ['api-a.mjs # note', 1], ['../x.mjs', 1], ['.mjs', 1]] as const) {
    assert.throws(() => parseE2eList(text), new RegExp(`line ${line}:`), text);
  }
});

test('changedE2eScripts: added and modified web/scripts/*.mjs count; deleted ones do not; a rename counts with its new name only', () => {
  const changes: Change[] = [
    { path: 'web/scripts/api-new.mjs', status: 'A' },
    { path: 'web/scripts/api-c05.mjs', status: 'M' },
    { path: 'web/scripts/api-gone.mjs', status: 'D' },
    { path: 'web/scripts/api-renamed.mjs', status: 'R', oldPath: 'web/scripts/api-old.mjs' },
    // renamed out of web/scripts/: the old name is gone, the new one is not a browser script
    { path: 'web/docs/old-script.mjs', status: 'R', oldPath: 'web/scripts/api-moved-away.mjs' },
    // copies and other statuses (T…) are passed through by the diff parser and count as modifications
    { path: 'web/scripts/api-copied.mjs', status: 'C' as Change['status'], oldPath: 'web/scripts/api-c05.mjs' },
    { path: 'web/scripts/_helper.mjs', status: 'A' },
    // not browser scripts: other extensions, subdirectories, other trees
    { path: 'web/scripts/api-e2e.sh', status: 'M' },
    { path: 'web/scripts/lib/x.mjs', status: 'A' },
    { path: 'server/scripts/x.mjs', status: 'A' },
    { path: 'web/src/pages/Home.tsx', status: 'M' },
  ];
  assert.deepEqual(changedE2eScripts(changes), {
    scripts: ['_helper.mjs', 'api-c05.mjs', 'api-copied.mjs', 'api-new.mjs', 'api-renamed.mjs'], bad: [],
  });
  assert.deepEqual(changedE2eScripts([]), { scripts: [], bad: [] });
});

test('changedE2eScripts: a web/scripts/*.mjs whose name may not reach a command line is reported, never returned as a script', () => {
  const r = changedE2eScripts([
    { path: 'web/scripts/x y.mjs', status: 'A' },
    { path: 'web/scripts/$(id).mjs', status: 'M' },
    { path: 'web/scripts/a;b.mjs', status: 'R', oldPath: 'web/scripts/ok.mjs' },
    { path: 'web/scripts/deleted bad.mjs', status: 'D' },
    { path: 'web/scripts/fine.mjs', status: 'A' },
  ]);
  assert.deepEqual(r, { scripts: ['fine.mjs'], bad: ['web/scripts/$(id).mjs', 'web/scripts/a;b.mjs', 'web/scripts/x y.mjs'] });
});

test('selectE2eScripts: api-auth-flow.mjs, the regression list in its order, then the changed scripts sorted; deduplicated, first wins', () => {
  const changes: Change[] = [
    { path: 'web/scripts/api-z.mjs', status: 'A' },
    { path: 'web/scripts/api-listed.mjs', status: 'M' },
    { path: 'web/scripts/api-auth-flow.mjs', status: 'M' },
    { path: 'web/scripts/api-b.mjs', status: 'A' },
    { path: 'web/scripts/api-b.mjs', status: 'A' },
  ];
  assert.deepEqual(selectE2eScripts(['api-listed.mjs', 'api-first.mjs', 'api-auth-flow.mjs'], changes).scripts,
    ['api-auth-flow.mjs', 'api-listed.mjs', 'api-first.mjs', 'api-b.mjs', 'api-z.mjs']);
  // no list, no change: the pre-G1 default
  assert.deepEqual(selectE2eScripts([], [{ path: 'web/src/x.ts', status: 'M' }]), { scripts: ['api-auth-flow.mjs'], dropped: [] });
  // without the owner's approval a deleted listed script stays in the set (run-checks.sh then fails it as missing)
  assert.deepEqual(selectE2eScripts(['api-listed.mjs'], [{ path: 'web/scripts/api-listed.mjs', status: 'D' }]), { scripts: ['api-auth-flow.mjs', 'api-listed.mjs'], dropped: [] });
  assert.deepEqual(selectE2eScripts(['api-listed.mjs'], [{ path: 'web/scripts/api-listed.mjs', status: 'D' }], { approved: false }).dropped, []);
  // renaming a listed script away: the old name stays (missing → fails), the new name is run too
  assert.deepEqual(selectE2eScripts(['api-listed.mjs'], [{ path: 'web/scripts/api-other.mjs', status: 'R', oldPath: 'web/scripts/api-listed.mjs' }]).scripts,
    ['api-auth-flow.mjs', 'api-listed.mjs', 'api-other.mjs']);
});

test('selectE2eScripts: a bad changed name or a bad list entry throws (fail closed), naming the path', () => {
  assert.throws(() => selectE2eScripts([], [{ path: 'web/scripts/x y.mjs', status: 'A' }]), /browser script name refused: "web\/scripts\/x y\.mjs"/);
  assert.throws(() => selectE2eScripts(['a b.mjs'], []), /regression list: "a b\.mjs" is not a script name/);
  assert.throws(() => selectE2eScripts(['../x.mjs'], []), /regression list/);
});

test('the list is read from the Guard\'s installed evolve/ (config), never from a candidate tree', () => {
  assert.equal(loadConfig({}, '/srv/axion-evolve/guard/evolve').e2eScriptsFile, '/srv/axion-evolve/guard/evolve/e2e-scripts.txt');
  const cfg = loadConfig({ AXION_GUARD_ROOT: '/tmp/x' }, '/opt/guard/evolve');
  assert.equal(cfg.e2eScriptsFile, join(cfg.evolveDir, 'e2e-scripts.txt'));
  assert.ok(!cfg.e2eScriptsFile.startsWith(cfg.repo), 'not inside the Guard\'s repository of candidates');
});

test('the repository\'s e2e-scripts.txt parses, holds the 15 agent scripts and the step 4 Strategy script (m4), all existing, and not api-flows.mjs (R6)', () => {
  const list = parseE2eList(REPO_LIST);
  const agent = [
    'api-livestatus-loading.mjs', 'h6-live-loading.mjs', 'api-brief-error-alert.mjs', 'api-ledger-error-alert.mjs',
    'api-chat-model-error-alert.mjs', 'api-failure-tags-error-alert.mjs', 'api-ledger-older-error.mjs',
    'api-attachment-preview-error-alert.mjs', 'api-ledger-load-retry.mjs', 'api-chat-older-error.mjs', 'api-agent-profile-retry.mjs',
    'api-chat-model-retry.mjs', 'api-ledger-diff-retry.mjs', 'api-brief-retry.mjs', 'api-dimensions-retry.mjs',
  ];
  for (const a of agent) assert.ok(list.includes(a), a);
  assert.ok(list.includes('api-evolve-strategy.mjs'), 'm4: the Settings › Evolution Strategy section stays checked on every deploy');
  assert.ok(!list.includes('api-flows.mjs'));
  for (const s of list) readFileSync(new URL(`../../web/scripts/${s}`, import.meta.url)); // throws if a listed script is missing
});

test('deleting or renaming an existing browser script is a protected change (modify:web/scripts/**); adding one is not', () => {
  assert.deepEqual(classify([{ path: 'web/scripts/api-ledger-load-retry.mjs', status: 'D' }], RULES).hits, ['web/scripts/api-ledger-load-retry.mjs']);
  assert.deepEqual(classify([{ path: 'web/scripts/x.mjs', status: 'R', oldPath: 'web/scripts/api-brief-retry.mjs' }], RULES).hits,
    ['web/scripts/api-brief-retry.mjs', 'web/scripts/x.mjs']);
  assert.deepEqual(classify([{ path: 'web/scripts/api-new.mjs', status: 'A' }], RULES).hits, []);
  // the list itself is the Guard's (evolve/**)
  assert.deepEqual(classify([{ path: 'evolve/e2e-scripts.txt', status: 'M' }], RULES).hits, ['evolve/e2e-scripts.txt']);
});

test('I1: with the owner\'s approval, listed scripts the diff deletes or renames away are dropped and named; others stay', () => {
  const list = ['api-a.mjs', 'api-b.mjs', 'api-c.mjs', 'api-d.mjs'];
  const changes: Change[] = [
    { path: 'web/scripts/api-a.mjs', status: 'D' },
    { path: 'web/scripts/api-b2.mjs', status: 'R', oldPath: 'web/scripts/api-b.mjs' },
    { path: 'web/docs/c.mjs', status: 'R', oldPath: 'web/scripts/api-c.mjs' },
    { path: 'web/scripts/api-new.mjs', status: 'A' },
    { path: 'web/scripts/api-unlisted.mjs', status: 'D' },
  ];
  assert.deepEqual(selectE2eScripts(list, changes, { approved: true }), {
    scripts: ['api-auth-flow.mjs', 'api-d.mjs', 'api-b2.mjs', 'api-new.mjs'], dropped: ['api-a.mjs', 'api-b.mjs', 'api-c.mjs'],
  });
  // not approved: nothing is dropped, the removed names stay (and fail as missing in run-checks.sh)
  assert.deepEqual(selectE2eScripts(list, changes), {
    scripts: ['api-auth-flow.mjs', 'api-a.mjs', 'api-b.mjs', 'api-c.mjs', 'api-d.mjs', 'api-b2.mjs', 'api-new.mjs'], dropped: [],
  });
  // a modification or a rename onto itself drops nothing; api-auth-flow.mjs is never dropped (it is not from the list)
  assert.deepEqual(selectE2eScripts(['api-a.mjs'], [{ path: 'web/scripts/api-a.mjs', status: 'M' }, { path: 'web/scripts/api-auth-flow.mjs', status: 'D' }], { approved: true }),
    { scripts: ['api-auth-flow.mjs', 'api-a.mjs'], dropped: [] });
  assert.deepEqual(removedE2eScripts(['api-a.mjs'], [{ path: 'web/scripts/api-a.mjs', status: 'R', oldPath: 'web/scripts/api-a.mjs' }]), []);
});

// run-checks.sh's selection block on its own (between its G1-SELECT markers), against a fake /app with two scripts
const RUN_CHECKS = readFileSync(new URL('../slot/run-checks.sh', import.meta.url), 'utf8');
function selectInBash(env: string | undefined) {
  const block = RUN_CHECKS.slice(RUN_CHECKS.indexOf('# G1-SELECT-BEGIN'), RUN_CHECKS.indexOf('# G1-SELECT-END'));
  const app = mkdtempSync(join(tmpdir(), 'g1-select-'));
  mkdirSync(join(app, 'web', 'scripts'), { recursive: true });
  for (const f of ['api-auth-flow.mjs', 'api-a.mjs', '_helper.mjs']) writeFileSync(join(app, 'web', 'scripts', f), '');
  const script = `set -uo pipefail\nAPP=${JSON.stringify(app)}\n${block}\nprintf 'run=%s\\n' "\${E2E_RUN[*]}"; printf 'missing=%s\\n' "\${E2E_MISSING[*]}"; printf 'bad=%s\\n' "\${E2E_BAD[*]}"\nbrowser_scripts; echo "rc=$?"\n`;
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...(env === undefined ? {} : { AXION_E2E_SCRIPTS: env }) } });
  rmSync(app, { recursive: true, force: true });
  const get = (k: string) => (r.stdout.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] ?? '');
  return { run: get('run'), missing: get('missing'), bad: get('bad'), rc: get('rc'), out: r.stdout };
}

test('run-checks.sh: the same name rule as e2e-scripts.ts', () => {
  const m = RUN_CHECKS.match(/=~ (\^\S+\$) \]\]/);
  assert.ok(m, 'the =~ test is in run-checks.sh');
  assert.equal(m![1], E2E_SCRIPT_NAME_RE.source);
  assert.ok(RUN_CHECKS.includes(`(must match ${E2E_SCRIPT_NAME_RE.source.replace(/\$$/, '\\$')})`), 'the refusal message names the same rule');
});

test('run-checks.sh selection: default, dedupe, missing and refused names; m1: set but empty, blank or multi-line fails', () => {
  assert.deepEqual(selectInBash(undefined), { run: 'api-auth-flow.mjs', missing: '', bad: '', rc: '0', out: selectInBash(undefined).out });
  const mixed = selectInBash('api-auth-flow.mjs api-a.mjs api-a.mjs _helper.mjs gone.mjs ..mjs .x.mjs a;b.mjs');
  assert.equal(mixed.run, 'api-auth-flow.mjs api-a.mjs _helper.mjs');
  assert.equal(mixed.missing, 'gone.mjs');
  assert.equal(mixed.bad, '..mjs .x.mjs a;b.mjs');
  assert.equal(mixed.rc, '1');
  assert.match(mixed.out, /web\/scripts\/gone\.mjs is missing from the candidate/);
  for (const [env, why] of [['', 'names no script'], ['   ', 'names no script'], ['api-auth-flow.mjs\napi-a.mjs', 'contains a line break']] as const) {
    const r = selectInBash(env);
    assert.equal(r.rc, '1', JSON.stringify(env));
    assert.match(r.out, new RegExp(`AXION_E2E_SCRIPTS is set but ${why}`), JSON.stringify(env));
  }
  // the multi-line value still runs its first line's scripts (every step runs), but the step has failed
  assert.equal(selectInBash('api-auth-flow.mjs\napi-a.mjs').run, 'api-auth-flow.mjs');
});
