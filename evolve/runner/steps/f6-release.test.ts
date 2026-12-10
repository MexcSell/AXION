// Evolution step 15 (S15-R8): F6, the release writing. The fixture is step 14's facts (aggregates only); other fixtures are synthetic (9xx ids).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReleaseFacts, releaseTexts, runWith, run } from './f6-release.ts';
import type { ReleaseFacts } from './f6-release.ts';
import type { RunnerEffects } from '../loop.ts';
import { stepScrubber } from './scrub.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/step14-events.json', import.meta.url));
const facts = (): ReleaseFacts => parseReleaseFacts(JSON.parse(readFileSync(FIXTURE, 'utf8')))!;
const task = (id: string, mission: string) => ({ id, split: 'train', missions: [mission], request: 'r', revertPatch: 'p', judgeTests: [], judgeFiles: {}, hiddenTests: [] });

function setup(outcomes: unknown[] = [], firstAt: string | null | 'throws' = null, secrets: () => Promise<string[]> = async () => ['sk-live-9xx-secret-value']) {
  const dir = mkdtempSync(join(tmpdir(), 'f6-test-'));
  const root = join(dir, 'tree');
  mkdirSync(join(root, 'evolve', 'bench'), { recursive: true });
  writeFileSync(join(root, 'evolve', 'bench', 'tasks.json'), JSON.stringify({ benchBase: 'a'.repeat(40), version: 5, tasks: [task('t901', 'M-9001')] }));
  const stepsDir = join(dir, 'steps');
  mkdirSync(stepsDir);
  const events: unknown[] = [];
  const eventQueries: unknown[] = [];
  let refuse = false;
  const fx = {
    now: () => Date.parse('2026-12-20T10:00:00Z'),
    readOutcomes: async () => outcomes,
    secrets,
    missions: {
      config: async () => ({ settings: null, revertRequests: [], queuedIdeas: 0, steps: true }),
      stepState: async () => ({ step: { number: 901, state: 'frozen', title: 'synthetic step', goal: 'g', designMd: null, designState: 'published', golive: null }, rules: null, requests: [] }),
      stepEvent: async (b: unknown) => { events.push(b); return refuse ? { ok: false as const, refusal: { error: 'no_such_step' } } : { ok: true as const }; },
      stepEvents: async (q: unknown) => { eventQueries.push(q); if (firstAt === 'throws') throw new Error('evolve-missions step-events: failed'); return { events: [], firstAt }; },
    },
  } as unknown as RunnerEffects;
  const out: string[] = [], err: string[] = [];
  const go = (args: string[]) => runWith(fx, args, (s) => out.push(s), (s) => err.push(s), { root, stepsDir });
  return { dir, root, stepsDir, events, eventQueries, out, err, go, refuse: () => { refuse = true; }, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the fixture parses and its notes state step 14\'s facts', () => {
  const t = releaseTexts(facts());
  for (const s of ['1.11.0', '2026-12-10', 'Seven of the eight exit checks pass', '45 changes, all measured as kept', 'power with headroom']) assert.ok(t.notes.includes(s), s);
  for (const item of facts().items) assert.ok(t.notes.includes(item), 'every item is in the notes');
  for (const s of ['38', '114 of 114', '16 train tasks and 8 holdout', '120 minutes', '110 minutes', '0074']) assert.ok(t.notes.includes(s), s);
  assert.ok(t.notes.includes('The power check fails'));
});

test('the README line, the VERSION section and the next Unreleased section', () => {
  const t = releaseTexts(facts());
  assert.equal(t.readmeLine, '**Version:** 1.11.0 (2026-12-10); 1.12.0 in progress.');
  assert.ok(t.versionSection.startsWith('## 1.11.0 (2026-12-10)\n'));
  assert.ok(t.versionSection.includes('**Evolution step 14: power with headroom.** Seven of the eight exit checks pass. The power check fails'));
  assert.ok(t.unreleased.startsWith('## Unreleased (1.12.0)\n'));
});

test('the commands, in order, with <sha> left as a placeholder', () => {
  assert.deepEqual(releaseTexts(facts()).commands, [
    'git push origin main',
    'git tag -a release_1.11.0 -m "AXION 1.11.0: evolution step 14 (power with headroom)" <sha>',
    'git push origin release_1.11.0',
    'gh release create release_1.11.0 --repo MexcSell/AXION --title "AXION 1.11.0 — Evolution step 14: power with headroom" --notes-file <notes>',
  ]);
});

test('a title with shell characters cannot reach a command', () => {
  const t = releaseTexts({ ...facts(), title: 'a "b" $(c) `d` e\\f!' });
  for (const c of [t.commands[1], t.commands[3]]) assert.ok(!/\$|`|\\|!/.test(c), c);
  assert.ok(!t.commands[1].includes('$(') && !t.commands[1].includes('`'));
  assert.ok(t.commands[1].includes('(a b (c) d e f)'));
});

test('the facts are checked: a bad version, date, count or shape is refused', () => {
  const ok = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  assert.ok(parseReleaseFacts(ok));
  for (const bad of [{ ...ok, version: '1.11' }, { ...ok, date: '10-12-2026' }, { ...ok, checksPassed: 9 }, { ...ok, changes: { total: 1, kept: 2 } }, { ...ok, items: [1] }, { ...ok, title: '' }, null, [], 'x'])
    assert.equal(parseReleaseFacts(bad), null);
});

test('all checks passing, one change and no change read right', () => {
  const t = releaseTexts({ ...facts(), checksPassed: 8, failed: [], changes: { total: 1, kept: 1 } });
  assert.ok(t.notes.includes('All eight exit checks pass.') && t.notes.includes('1 change, measured as kept after it went live'));
  const u = releaseTexts({ ...facts(), changes: { total: 4, kept: 3 } });
  assert.ok(u.notes.includes('4 changes, 3 measured as kept'));
  assert.ok(releaseTexts({ ...facts(), changes: { total: 0, kept: 0 } }).notes.includes('No agent changes went live'));
});

test('--fixture writes the five files (dir 700, files 600) and records no event', async () => {
  const t = setup();
  try {
    assert.equal(await t.go(['--fixture', FIXTURE]), 0, t.err.join('\n'));
    const dir = join(t.stepsDir, '14', 'release');
    assert.deepEqual(readdirSync(dir).sort(), ['commands.txt', 'notes.md', 'readme-line.txt', 'unreleased.md', 'versionSection.md']);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(join(t.stepsDir, '14')).mode & 0o777, 0o700);
    for (const n of readdirSync(dir)) assert.equal(statSync(join(dir, n)).mode & 0o777, 0o600, n);
    assert.equal(readFileSync(join(dir, 'readme-line.txt'), 'utf8'), '**Version:** 1.11.0 (2026-12-10); 1.12.0 in progress.\n');
    assert.ok(readFileSync(join(dir, 'notes.md'), 'utf8').includes('Seven of the eight exit checks pass'));
    const cmds = readFileSync(join(dir, 'commands.txt'), 'utf8').trim().split('\n');
    assert.equal(cmds.length, 4);
    assert.ok(cmds[1].endsWith(' <sha>') && cmds[3].endsWith(`--notes-file ${join(dir, 'notes.md')}`));
    assert.equal(t.events.length, 0);
  } finally { t.done(); }
});

test('a 9xx id in an item is scrubbed from every file', async () => {
  const t = setup();
  try {
    const f = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    f.items = [...f.items, 'A new task t901 (mission M-9001) was added'];
    const file = join(t.dir, 'facts.json');
    writeFileSync(file, JSON.stringify(f));
    assert.equal(await t.go(['--fixture', file]), 0, t.err.join('\n'));
    const dir = join(t.stepsDir, '14', 'release');
    for (const n of readdirSync(dir)) assert.ok(!/t901|M-9001/.test(readFileSync(join(dir, n), 'utf8')), n);
    assert.ok(readFileSync(join(dir, 'notes.md'), 'utf8').includes('A new task [task] (mission [task]) was added'));
  } finally { t.done(); }
});

test('a bad fixture exits 1 with a fixed text (no content), a missing one 2', async () => {
  const t = setup();
  try {
    const file = join(t.dir, 'bad.json');
    writeFileSync(file, JSON.stringify({ version: 'secret-9xx' }));
    assert.equal(await t.go(['--fixture', file]), 1);
    assert.ok(t.err.every((l) => !l.includes('secret-9xx')));
    assert.equal(await t.go(['--fixture', join(t.dir, 'missing.json')]), 2);
    assert.equal(await t.go([]), 2);
    assert.equal(await t.go(['--bogus', 'x']), 2);
    assert.equal(await t.go(['--fixture', FIXTURE, '--version', '1.0.0']), 2);
  } finally { t.done(); }
});

test('live: the changes come from outcomes since --since, one F6 event with aggregates, the notes scrubbed', async () => {
  const rec = (at: string, verdict: string, extra: Record<string, unknown> = {}) => ({ at, kind: 'change', mission: 'M-1', commit: 'c'.repeat(40), verdict, ...extra });
  const t = setup([
    rec('2026-12-01T00:00:00Z', 'kept'), // before the step
    rec('2026-12-11T00:00:00Z', 'kept'), rec('2026-12-12T00:00:00Z', 'kept'), rec('2026-12-13T00:00:00Z', 'reverted'),
    rec('2026-12-14T00:00:00Z', 'kept', { demo: 'slowdown' }), { at: '2026-12-15T00:00:00Z', kind: 'chat', verdict: 'kept' },
  ]);
  try {
    const code = await t.go(['--version', '1.12.0', '--next', '1.13.0', '--checks', '8/8', '--since', '2026-12-10T12:00:00Z', '--item', '**Thing:** about t901 and more']);
    assert.equal(code, 0, t.err.join('\n'));
    assert.equal(t.events.length, 1);
    const e = t.events[0] as { number: number; fn: string; actor: string; summary: Record<string, unknown>; textMd: string };
    assert.equal(e.number, 901);
    assert.equal(e.fn, 'F6');
    assert.deepEqual(e.summary, { version: '1.12.0', checksPassed: 8, checksTotal: 8, changesTotal: 3, changesKept: 2 });
    assert.ok(e.textMd.includes('All eight exit checks pass') && e.textMd.includes('3 changes, 2 measured as kept') && e.textMd.includes('[task]') && !e.textMd.includes('t901'));
    const v = readFileSync(join(t.stepsDir, '901', 'release', 'versionSection.md'), 'utf8');
    assert.ok(v.startsWith('## 1.12.0 (2026-12-20)\n'));
  } finally { t.done(); }
});

test('live: without --since the changes count from the step\'s first event (step-events firstAt); --since overrides it and reads no events', async () => {
  const rec = (at: string, verdict: string) => ({ at, kind: 'change', mission: 'M-1', commit: 'c'.repeat(40), verdict });
  const outcomes = [rec('2026-12-01T00:00:00Z', 'kept'), rec('2026-12-11T00:00:00Z', 'kept'), rec('2026-12-12T00:00:00Z', 'reverted')];
  const t = setup(outcomes, '2026-12-10T12:00:00.000Z');
  try {
    assert.equal(await t.go(['--version', '1.12.0', '--next', '1.13.0', '--checks', '8/8']), 0, t.err.join('\n'));
    assert.deepEqual(t.eventQueries, [{ number: 901 }]);
    assert.deepEqual((t.events[0] as { summary: Record<string, unknown> }).summary, { version: '1.12.0', checksPassed: 8, checksTotal: 8, changesTotal: 2, changesKept: 1 });
    assert.equal(await t.go(['--version', '1.12.0', '--next', '1.13.0', '--checks', '8/8', '--since', '2026-11-01T00:00:00Z']), 0);
    assert.equal(t.eventQueries.length, 1, '--since given: no events read');
    assert.equal((t.events[1] as { summary: Record<string, unknown> }).summary.changesTotal, 3);
  } finally { t.done(); }
  // no event yet, or the events cannot be read: refused (exit 1), nothing written or sent
  for (const first of [null, 'throws'] as const) {
    const u = setup(outcomes, first);
    try {
      assert.equal(await u.go(['--version', '1.12.0', '--next', '1.13.0', '--checks', '8/8']), 1);
      assert.match(u.err.join('\n'), first === null ? /the step has no event yet: pass --since/ : /the step's first event cannot be read: pass --since/);
      assert.deepEqual(u.events, []);
      assert.equal(readdirSync(u.stepsDir).length, 0);
    } finally { u.done(); }
  }
});

test('live: a refused event exits 1 and the files stay; no step or missing flags refuse', async () => {
  const t = setup();
  try {
    t.refuse();
    assert.equal(await t.go(['--version', '1.12.0', '--next', '1.13.0', '--checks', '8/8', '--since', '2026-12-10T12:00:00Z']), 1);
    assert.ok(readdirSync(join(t.stepsDir, '901', 'release')).includes('notes.md'));
    assert.equal(await t.go(['--version', '1.12.0']), 2);
    assert.equal(await t.go(['--version', '1.12.0', '--next', '1.13.0', '--checks', '9/8', '--since', '2026-12-10T12:00:00Z']), 2);
  } finally { t.done(); }
});

test('the exported run keeps the function signature', () => { assert.equal(typeof run, 'function'); assert.equal(run.length, 4); });

test('a title with <notes> or <sha> cannot hijack the placeholders', async () => {
  const t = releaseTexts({ ...facts(), title: 'a <notes> b <sha>' });
  assert.ok(t.commands[1].endsWith('(a notes b sha)" <sha>'), t.commands[1]);
  assert.ok(t.commands[3].endsWith('--notes-file <notes>'));
  const d = setup();
  try {
    const f = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    f.title = 'a <notes> b <sha>';
    const file = join(d.dir, 'f.json');
    writeFileSync(file, JSON.stringify(f));
    assert.equal(await d.go(['--fixture', file]), 0, d.err.join('\n'));
    const dir = join(d.stepsDir, '14', 'release');
    const cmds = readFileSync(join(dir, 'commands.txt'), 'utf8').trim().split('\n');
    assert.ok(cmds[3].endsWith(`--notes-file ${join(dir, 'notes.md')}`) && !cmds[3].includes('<notes>'));
    assert.equal(cmds.join('\n').match(/<sha>/g)?.length, 1);
  } finally { d.done(); }
});

test('dates, versions and the checks/failed pair are checked (live: exit 2, nothing written or sent)', async () => {
  const t = setup();
  try {
    const base = ['--since', '2026-12-10T12:00:00Z'];
    const live = (v: string, n: string, c: string, more: string[] = []) => t.go(['--version', v, '--next', n, '--checks', c, ...base, ...more]);
    assert.equal(await live('1.12.0', '1.13.0', '8/8', ['--date', '2026-99-99']), 2);
    assert.equal(await live('1.12.0', '1.13.0', '8/8', ['--date', '2026-02-30']), 2);
    assert.equal(await live('1.12.0', '1.12.0', '8/8'), 2);
    assert.equal(await live('1.12.0', '1.11.9', '8/8'), 2);
    assert.equal(await live('1.9.0', '1.10.0', '8/8'), 0, 'compared numerically, not as text');
    assert.equal(await live('1.12.0', '1.13.0', '8/8', ['--failed', 'something failed']), 2);
    assert.equal(await live('1.12.0', '1.13.0', '9/8'), 2);
    assert.equal(await live('1.12.0', '1.13.0', '7/8', ['--failed', 'one failed', '--date', '2024-02-29']), 0, t.err.join('\n'));
    assert.equal(t.events.length, 2);
    // the same rules hold for a fixture
    const f = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    for (const bad of [{ ...f, date: '2026-13-01' }, { ...f, next: '1.11.0' }, { ...f, checksPassed: 8 }]) {
      const file = join(t.dir, 'bad.json');
      writeFileSync(file, JSON.stringify(bad));
      assert.equal(await t.go(['--fixture', file]), 1);
    }
  } finally { t.done(); }
});

test('the committed fixture\'s five texts are unchanged by the scrubber built on the real tree', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  const d = mkdtempSync(join(tmpdir(), 'f6-real-'));
  try {
    const scrub = stepScrubber(root, d);
    const t = releaseTexts(facts());
    for (const [name, text] of Object.entries({ ...t, commands: t.commands.join('\n') })) assert.equal(scrub(text), text, name);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a secret value in an item or the title is redacted before it is written or stored', async () => {
  const t = setup();
  try {
    const code = await t.go(['--version', '1.12.0', '--next', '1.13.0', '--checks', '8/8', '--since', '2026-12-10T12:00:00Z', '--item', '**Key:** sk-live-9xx-secret-value was pasted']);
    assert.equal(code, 0, t.err.join('\n'));
    const e = t.events[0] as { textMd: string };
    assert.ok(!e.textMd.includes('sk-live-9xx-secret-value') && e.textMd.includes('[redacted] was pasted'));
    const dir = join(t.stepsDir, '901', 'release');
    for (const n of readdirSync(dir)) assert.ok(!readFileSync(join(dir, n), 'utf8').includes('sk-live-9xx-secret-value'), n);
  } finally { t.done(); }
});

test('the secrets cannot be read (the read throws, or finds none): F6 refuses with one fixed line, exit 1, and writes no file and no event (fail closed)', async () => {
  for (const secrets of [async () => { throw new Error('EACCES /srv/secrets/x.env'); }, async () => [] as string[]]) {
    for (const args of [['--version', '1.12.0', '--next', '1.13.0', '--checks', '8/8', '--since', '2026-12-10T12:00:00Z', '--item', 'an item'], ['--fixture', FIXTURE]]) {
      const t = setup([], null, secrets);
      try {
        assert.equal(await t.go(args), 1, args[0]);
        assert.deepEqual(t.err, ['axion-evolve step run F6: refused: the secrets (secrets/*.env) cannot be read, so the texts cannot be redacted; nothing written']);
        assert.deepEqual(t.out, []);
        assert.deepEqual(t.events, []);
        assert.deepEqual(readdirSync(t.stepsDir), [], 'no step directory, no file');
      } finally { t.done(); }
    }
  }
});
