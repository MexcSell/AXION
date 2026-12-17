// Evolution step 16 (S16-R9): the rehearsal driver's guards. It refuses the live root, the trial base (as written and through symlinks), a root that is
// not empty and any database that is not an e2e one, and the install never copies it (nor this test). Synthetic values only: no real path of a host, no credential, no id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseTaskSet } from '../bench.ts';
import { buildPoolFile } from './rules.ts';
import { e2eDatabaseOf, poolBytes, REHEARSE_REFUSALS, rehearsalRefusal, rehearsalRoot } from './rehearse.ts';

const E2E = 'postgres://u:p@127.0.0.1:5432/axion_e2e927';

test('the rehearsal refuses an unset, relative, live or trial root, and any database that is not an e2e one', () => {
  for (const root of [undefined, '', '  ', 'tmp/x', '/srv/axion-evolve', '/srv/axion-evolve/', '/srv/axion-evolve/steps', '/srv/axion-evolve/../axion-evolve', '/srv', '/',
    '/var/lib/axion-trial', '/var/lib/axion-trial/916', '/var/lib']) {
    assert.equal(rehearsalRefusal({ AXION_GUARD_ROOT: root, REHEARSE_DATABASE_URL: E2E }), REHEARSE_REFUSALS.root, String(root));
  }
  for (const url of [undefined, '', 'not a url', 'postgres://u:p@127.0.0.1/axion', 'postgres://u:p@127.0.0.1/axion_test', 'postgres://u:p@127.0.0.1/axion_e2e27x',
    'postgres://u:p@127.0.0.1/xaxion_e2e1', 'postgres://u:p@127.0.0.1/axion_e2e1/x']) {
    assert.equal(rehearsalRefusal({ AXION_GUARD_ROOT: '/tmp/rehearse-root-9xx', REHEARSE_DATABASE_URL: url }), REHEARSE_REFUSALS.db, String(url));
  }
  assert.equal(rehearsalRefusal({ AXION_GUARD_ROOT: '/tmp/rehearse-root-9xx', REHEARSE_DATABASE_URL: E2E }), null);
  assert.equal(e2eDatabaseOf(E2E), 'axion_e2e927');
  assert.equal(e2eDatabaseOf('postgres://u:p@127.0.0.1/axion_e2e?sslmode=disable'), 'axion_e2e');
  // the refusals quote nothing
  for (const t of Object.values(REHEARSE_REFUSALS)) assert.ok(!/postgres:|axion_e2e927|rehearse-root/.test(t));
});

test('the root is checked through symlinks: a link (or a link inside a link) to a stand-in for the live root is refused, a link to a fresh directory is not', () => {
  const t = mkdtempSync(join(tmpdir(), 'rehearse-test-'));
  try {
    const live = join(t, 'live'), trial = join(t, 'trial'), fresh = join(t, 'fresh');
    for (const d of [live, trial, fresh]) mkdirSync(d);
    const forbidden = [live, trial];
    symlinkSync(live, join(t, 'to-live'));
    symlinkSync(join(t, 'to-live'), join(t, 'to-to-live'));
    symlinkSync(t, join(t, 'to-top'));
    symlinkSync(fresh, join(t, 'to-fresh'));
    symlinkSync(join(t, 'nowhere'), join(t, 'dangling'));
    const refusal = (root: string) => rehearsalRefusal({ AXION_GUARD_ROOT: root, REHEARSE_DATABASE_URL: E2E }, forbidden);
    for (const root of [live, join(live, 'x'), join(t, 'to-live'), join(t, 'to-to-live'), join(t, 'to-live', 'steps'), join(t, 'to-top', 'live'),
      join(t, 'to-top', 'trial', '9x'), join(t, 'dangling'), join(t, 'dangling', 'x'), t, join(t, 'to-top')]) {
      assert.equal(refusal(root), REHEARSE_REFUSALS.root, root.slice(t.length));
    }
    assert.equal(refusal(join(t, 'to-fresh')), null);
    assert.equal(refusal(join(t, 'to-fresh', 'not-yet')), null);
    assert.equal(refusal(join(t, 'not-yet')), null);
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test('the root must be new or empty: one that holds anything (a state.json, secrets/, guard/, repo.git or any file) is refused, through a link too', () => {
  const t = mkdtempSync(join(tmpdir(), 'rehearse-test-'));
  try {
    const forbidden = [join(t, 'live-stand-in')];
    const refusal = (root: string) => rehearsalRefusal({ AXION_GUARD_ROOT: root, REHEARSE_DATABASE_URL: E2E }, forbidden);
    for (const [name, make] of [['state.json', 'file'], ['secrets', 'dir'], ['guard', 'dir'], ['repo.git', 'dir'], ['anything', 'file']] as const) {
      const root = join(t, `used-${name}`);
      mkdirSync(root);
      if (make === 'dir') mkdirSync(join(root, name)); else writeFileSync(join(root, name), '{}\n');
      assert.equal(refusal(root), REHEARSE_REFUSALS.used, name);
      symlinkSync(root, join(t, `link-${name}`));
      assert.equal(refusal(join(t, `link-${name}`)), REHEARSE_REFUSALS.used, `link ${name}`);
    }
    writeFileSync(join(t, 'a-file'), 'x\n');
    assert.equal(refusal(join(t, 'a-file')), REHEARSE_REFUSALS.used);
    mkdirSync(join(t, 'empty'));
    assert.equal(refusal(join(t, 'empty')), null);
    for (const v of Object.values(REHEARSE_REFUSALS)) assert.ok(!v.includes(t));
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test('the install removes the rehearsal driver and its test from the Guard copy (the archive line stays as pinned)', () => {
  const sh = readFileSync(fileURLToPath(new URL('../../install.sh', import.meta.url)), 'utf8');
  const at = sh.indexOf('archive "$SHA" evolve .dockerignore | tar -x -C "$tmp"');
  assert.ok(at > 0);
  const rm = sh.indexOf('rm -f "$tmp/evolve/runner/steps/rehearse.ts" "$tmp/evolve/runner/steps/rehearse.test.ts"');
  assert.ok(rm > at && rm < sh.indexOf('echo "$SHA" > "$tmp/INSTALLED_COMMIT"'), 'removed after the extraction, before the copy is moved into place');
});

test('the rehearsal\'s pool fixture is a 9xx version 3 train set that both the pin and the task-set check take', () => {
  const b = poolBytes('e'.repeat(40));
  const raw = JSON.parse(b.toString('utf8')) as { tasks: { id: string }[] };
  assert.ok(raw.tasks.length > 0 && raw.tasks.every((t) => /^t9\d\d$/.test(t.id)));
  assert.equal(parseTaskSet(raw).version, 3);
  const p = buildPoolFile({ source: 'build', build: { base: 'e'.repeat(40), missionFrom: 901, missionTo: 960, excludeCommitted: true, maxCandidates: 40 } },
    { raw, sha256: createHash('sha256').update(b).digest('hex') });
  assert.equal(p.count, raw.tasks.length);
});

test('final review (Task 10 minor): the root used after the check is the checked real path (through every symlink), never the path as written; a refused one is none', () => {
  const t = mkdtempSync(join(tmpdir(), 'rehearse-test-'));
  try {
    const live = join(t, 'live'), fresh = join(t, 'fresh');
    for (const d of [live, fresh]) mkdirSync(d);
    symlinkSync(fresh, join(t, 'to-fresh'));
    assert.equal(rehearsalRoot({ AXION_GUARD_ROOT: join(t, 'to-fresh'), REHEARSE_DATABASE_URL: E2E }, [live]), realpathSync(fresh));
    // a root that does not exist yet: its real parent and its own name
    assert.equal(rehearsalRoot({ AXION_GUARD_ROOT: join(t, 'to-fresh', 'new'), REHEARSE_DATABASE_URL: E2E }, [live]), join(realpathSync(fresh), 'new'));
    symlinkSync(live, join(t, 'to-live'));
    assert.equal(rehearsalRoot({ AXION_GUARD_ROOT: join(t, 'to-live'), REHEARSE_DATABASE_URL: E2E }, [live]), null);
    assert.equal(rehearsalRoot({ AXION_GUARD_ROOT: join(t, 'to-fresh'), REHEARSE_DATABASE_URL: 'postgres://u:p@127.0.0.1/axion' }, [live]), null);
  } finally { rmSync(t, { recursive: true, force: true }); }
});
