// Evolution step 15 (S15-R2, R3, R9): the `step` command against a fake mission CLI (every call recorded). Fixtures are synthetic (9xx ids).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stepCommand } from './command.ts';
import { PINNED, rulesSha256 } from './rules.ts';
import type { RunnerEffects } from '../loop.ts';
import { main } from '../cli.ts';

const BASE = 'a'.repeat(40);
const task = (id: string, split: string, mission = 'M-9') => ({ id, split, missions: [mission], request: 'r', revertPatch: 'p', judgeTests: [], judgeFiles: {}, hiddenTests: [] });
const POOL = ['t903', 't904'];
const sha = (ids: string[]) => createHash('sha256').update(ids.join('\n')).digest('hex');
const rulesFile = (o: { count?: number } = {}) => ({
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: sha(POOL), poolCount: o.count ?? POOL.length },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 3 },
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'step-cmd-test-'));
  const root = join(dir, 'tree');
  const bench = join(root, 'evolve', 'bench');
  mkdirSync(bench, { recursive: true });
  writeFileSync(join(bench, 'reserve.json'), JSON.stringify({ benchBase: BASE, version: 4, tasks: ['t901', 't903', 't904'].map((id) => task(id, 'train')) }));
  writeFileSync(join(bench, 'tasks.json'), JSON.stringify({ benchBase: BASE, version: 5, tasks: [task('t901', 'train')] }));
  PINNED.forEach((p, i) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), `// synthetic ${i}\n`); });
  const stepsDir = join(dir, 'steps');
  mkdirSync(stepsDir);
  const calls: { cmd: string; arg?: unknown }[] = [];
  let steps: boolean | undefined = true;
  let state: unknown = { step: null, rules: null, requests: [] };
  const fx = {
    missions: {
      async config() { calls.push({ cmd: 'config' }); return { settings: null, revertRequests: [], queuedIdeas: 0, ...(steps ? { steps: true } : {}) }; },
      async stepCreate(b: unknown) { calls.push({ cmd: 'stepCreate', arg: b }); return { ok: true as const }; },
      async stepFreeze(b: { rules: unknown }) { calls.push({ cmd: 'stepFreeze', arg: b }); return { ok: true as const, version: 1, sha256: rulesSha256(b.rules as never), previous: null }; },
      async stepGolive(b: unknown) { calls.push({ cmd: 'stepGolive', arg: b }); return { ok: true as const }; },
      async stepState() { calls.push({ cmd: 'stepState' }); return state; },
    },
  } as unknown as RunnerEffects;
  const out: string[] = [], err: string[] = [];
  const run = (argv: string[]) => stepCommand(fx, argv, (s) => out.push(s), (s) => err.push(s), { root, stepsDir });
  return { dir, root, stepsDir, calls, out, err, run, fx, setState: (s: unknown) => { state = s; }, noSteps: () => { steps = undefined; }, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('run F9 exits 2 with a usage line; run F3 and F4 with bad arguments exit 2; an unknown subcommand and none exit 2', async () => {
  const t = setup();
  try {
    assert.equal(await t.run(['run', 'F9']), 2);
    assert.ok(t.err.some((l) => l.startsWith('usage: axion-evolve step')));
    t.err.length = 0;
    assert.equal(await t.run(['run']), 2);
    assert.equal(await t.run(['bogus']), 2);
    assert.equal(await t.run([]), 2);
    t.err.length = 0;
    assert.equal(await t.run(['run', 'F3', 'x']), 2, 'F3 with bad arguments is a usage error');
    t.err.length = 0;
    assert.equal(await t.run(['run', 'F4', 'x']), 2, 'F4 with bad arguments is a usage error');
    assert.deepEqual(t.err.slice(0, 1), ['axion-evolve step run F4: unknown or repeated argument']);
    t.err.length = 0;
    assert.deepEqual(t.calls, [], 'no CLI call for a usage error or a stub');
  } finally { t.done(); }
});

test('golive refuses (exit 2, no CLI call) a relative path, .. or . segments, a quote, a space, a long path, a missing directory and a plain directory that is not a git dir', async () => {
  const t = setup();
  try {
    const gd = join(t.dir, 'gitdir');
    mkdirSync(join(gd, 'objects'), { recursive: true });
    writeFileSync(join(gd, 'HEAD'), 'ref: refs/heads/x\n');
    const bad = [
      'relative/path', `${t.dir}/../x`, `${t.dir}/./gitdir`, join(t.dir, 'missing'), t.dir,
      join(t.dir, "it's"), join(t.dir, 'a b'), join(t.dir, 'a;b'), join(t.dir, '$x'), join(t.dir, 'x`y`'), `${gd}/`, '/' + 'a'.repeat(201),
    ];
    for (const g of bad) assert.equal(await t.run(['golive', '--number', '901', '--git-dir', g]), 2, g.slice(0, 40));
    // a directory with HEAD but without objects, and with objects but without HEAD
    const noObjects = join(t.dir, 'noobjects'); mkdirSync(noObjects); writeFileSync(join(noObjects, 'HEAD'), 'x');
    const noHead = join(t.dir, 'nohead'); mkdirSync(join(noHead, 'objects'), { recursive: true });
    for (const g of [noObjects, noHead]) assert.equal(await t.run(['golive', '--number', '901', '--git-dir', g]), 2, g);
    assert.equal(await t.run(['golive', '--number', '0', '--git-dir', gd]), 2);
    assert.deepEqual(t.calls, []);
    assert.equal(await t.run(['golive', '--number', '901', '--git-dir', gd]), 0);
    assert.deepEqual(t.calls.at(-1), { cmd: 'stepGolive', arg: { number: 901, gitDir: gd, incomingRef: 'evolve-step901' } });
  } finally { t.done(); }
});

test('an error thrown below the command prints a fixed word, the error name and code only: no path, no message text', async () => {
  const t = setup();
  try {
    const fx = { missions: { async config() { throw Object.assign(new Error('ENOENT: no such file /srv/axion-evolve/steps/901/t901.json'), { code: 'ENOENT' }); } } } as unknown as RunnerEffects;
    const err: string[] = [];
    const f = join(t.dir, 'rules.json');
    writeFileSync(f, JSON.stringify(rulesFile()));
    assert.equal(await stepCommand(fx, ['freeze', '--number', '901', '--rules', f], () => {}, (s) => err.push(s), { root: t.root, stepsDir: t.stepsDir }), 1);
    assert.deepEqual(err, ['axion-evolve step freeze: failed (Error ENOENT; details withheld)']);
    assert.ok(!/srv|t901|\.json/.test(err.join('')));
  } finally { t.done(); }
});

test('a refusal word is cut to 40 characters', async () => {
  const t = setup();
  try {
    (t.fx.missions as unknown as { stepCreate: unknown }).stepCreate = async () => ({ ok: false, refusal: { error: 'x'.repeat(100) } });
    const d = join(t.dir, 'd.md');
    writeFileSync(d, '# d');
    assert.equal(await t.run(['create', '--number', '902', '--title', 'x', '--goal', 'y', '--design', d]), 1);
    assert.equal(t.err.join(''), `axion-evolve step create: refused (${'x'.repeat(40)})`);
  } finally { t.done(); }
});

test('freeze with a wrong poolCount exits 1 and calls no CLI; the refusal names the count and the hash, no id', async () => {
  const t = setup();
  try {
    const f = join(t.dir, 'rules.json');
    writeFileSync(f, JSON.stringify(rulesFile({ count: 5 })));
    assert.equal(await t.run(['freeze', '--number', '901', '--rules', f]), 1);
    assert.deepEqual(t.calls, []);
    const text = t.err.join('\n');
    assert.match(text, /resolves to 2 tasks/);
    assert.ok(!/t9\d\d/.test(text), 'no id in the text');
  } finally { t.done(); }
});

test('freeze with matching rules sends the rules and the pins of the installed tree; a bad rules file is exit 2; an old image is exit 1', async () => {
  const t = setup();
  try {
    const f = join(t.dir, 'rules.json');
    writeFileSync(f, JSON.stringify(rulesFile()));
    assert.equal(await t.run(['freeze', '--number', '901', '--rules', f]), 0);
    const c = t.calls.find((x) => x.cmd === 'stepFreeze')!.arg as { number: number; codePins: Record<string, string> };
    assert.equal(c.number, 901);
    assert.deepEqual(Object.keys(c.codePins).sort(), [...PINNED].sort());
    assert.match(t.out.join('\n'), /pool 2 tasks; 5 code pins/);
    const bad = join(t.dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ schema: 1 }));
    assert.equal(await t.run(['freeze', '--number', '901', '--rules', bad]), 2);
    t.noSteps();
    t.calls.length = 0;
    assert.equal(await t.run(['freeze', '--number', '901', '--rules', f]), 1);
    assert.deepEqual(t.calls.map((x) => x.cmd), ['config'], 'an image without step commands gets no step call');
  } finally { t.done(); }
});

test('create scrubs the design, title and goal (also against a candidate in the steps directory) before stepCreate', async () => {
  const t = setup();
  try {
    mkdirSync(join(t.stepsDir, '901'));
    writeFileSync(join(t.stepsDir, '901', 'qualified.json'), JSON.stringify([task('t905', 'train', 'M-9005')]));
    const d = join(t.dir, 'design.md');
    writeFileSync(d, '# Design\nmentions t901 and t905 and M-9005\n');
    assert.equal(await t.run(['create', '--number', '902', '--title', 'About t905', '--goal', 'Goal for t901', '--design', d]), 0);
    assert.deepEqual(t.calls.at(-1), { cmd: 'stepCreate', arg: { number: 902, title: 'About [task]', goal: 'Goal for [task]', designMd: '# Design\nmentions [task] and [task] and [task]\n' } });
    assert.ok(!/t9\d\d|M-9005/.test(t.out.join('\n')));
    t.calls.length = 0;
    for (const bad of [['create'], ['create', '--number', '902', '--title', 'x', '--goal', 'y'], ['create', '--number', '902', '--title', '', '--goal', 'y', '--design', d],
      ['create', '--number', '902', '--title', 'x', '--goal', 'y', '--design', join(t.dir, 'nope.md')], ['create', '--number', '10000', '--title', 'x', '--goal', 'y', '--design', d]]) {
      assert.equal(await t.run(bad), 2, bad.join(' '));
    }
    assert.deepEqual(t.calls, []);
  } finally { t.done(); }
});

test('status reports no step, or the step, its rules, the pool and the pins', async () => {
  const t = setup();
  try {
    assert.equal(await t.run(['status']), 0);
    assert.deepEqual(t.out, ['no step is a draft or frozen']);
    assert.equal(await t.run(['status', 'x']), 2);
    t.out.length = 0;
    const pins = Object.fromEntries(PINNED.map((p) => [p, '1'.repeat(40)]));
    t.setState({ step: { number: 901, state: 'frozen', title: 'T', goal: 'G', designMd: 'D', designState: 'published', golive: null },
      rules: { version: 1, rules: rulesFile(), sha256: 'f'.repeat(64), codePins: pins }, requests: [{ id: 'r1', fn: 'F3', params: {}, requestedBy: 'u', at: 'x' }] });
    assert.equal(await t.run(['status']), 0);
    const text = t.out.join('\n');
    assert.match(text, /step 901: frozen, design published, golive not recorded/);
    assert.match(text, /pool: ok/);
    assert.match(text, /code pins: differ \(/, 'the synthetic pins are not the blobs of the temp tree');
    assert.match(text, /pending requests: 1 \(F3\)/);
  } finally { t.done(); }
});

test('axion-evolve step goes through main: a usage error is exit 2 without effects calls', async () => {
  const out: string[] = [], err: string[] = [];
  const code = await main(['step', 'run', 'F9'], { out: (s) => out.push(s), err: (s) => err.push(s), noSignals: true,
    effects: () => ({ missions: { async config() { throw new Error('must not be called'); } } }) as never });
  assert.equal(code, 2);
  assert.ok(err.some((l) => l.startsWith('usage: axion-evolve step')));
});
