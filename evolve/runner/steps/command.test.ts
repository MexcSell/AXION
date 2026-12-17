// Evolution step 15 (S15-R2, R3, R9): the `step` command against a fake mission CLI (every call recorded). Fixtures are synthetic (9xx ids).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  let closeAnswer: unknown = null;
  let planEvents: unknown[] = [];
  const fx = {
    missions: {
      async config() { calls.push({ cmd: 'config' }); return { settings: null, revertRequests: [], queuedIdeas: 0, ...(steps ? { steps: true } : {}) }; },
      async stepCreate(b: unknown) { calls.push({ cmd: 'stepCreate', arg: b }); return { ok: true as const }; },
      async stepFreeze(b: { rules: unknown }) { calls.push({ cmd: 'stepFreeze', arg: b }); return { ok: true as const, version: 1, sha256: rulesSha256(b.rules as never), previous: null }; },
      async stepGolive(b: unknown) { calls.push({ cmd: 'stepGolive', arg: b }); return { ok: true as const }; },
      async stepState() { calls.push({ cmd: 'stepState' }); return state; },
      async stepClose(b: { outcome: string }) { calls.push({ cmd: 'stepClose', arg: b }); return closeAnswer ?? { ok: true as const, state: b.outcome, from: 'frozen' }; },
      async stepEvents(q: unknown) { calls.push({ cmd: 'stepEvents', arg: q }); return { events: planEvents, firstAt: null }; },
    },
  } as unknown as RunnerEffects;
  const out: string[] = [], err: string[] = [];
  const run = (argv: string[]) => stepCommand(fx, argv, (s) => out.push(s), (s) => err.push(s), { root, stepsDir });
  return { dir, root, stepsDir, calls, out, err, run, fx, setState: (s: unknown) => { state = s; }, setPlanEvents: (e: unknown[]) => { planEvents = e; }, setClose: (a: unknown) => { closeAnswer = a; }, noSteps: () => { steps = undefined; }, done: () => rmSync(dir, { recursive: true, force: true }) };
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

/** a main checkout and a `git worktree add` of it (its .git is a gitfile), both holding evolve/golive.sh, and a repository without golive.sh */
function gitWorld(dir: string) {
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  const main = join(dir, 'main');
  g('init', '-q', '-b', 'main', main);
  mkdirSync(join(main, 'evolve'));
  writeFileSync(join(main, 'evolve', 'golive.sh'), '#!/usr/bin/env bash\n');
  g('-C', main, 'add', '-A');
  g('-C', main, 'commit', '-q', '-m', 'one');
  const wt = join(dir, 'wt915');
  g('-C', main, 'worktree', 'add', '-q', '-b', 'evolve-step915', wt);
  const wt2 = join(dir, 'wt916');
  g('-C', main, 'worktree', 'add', '-q', '-b', 'evolve-step916', wt2);
  const other = join(dir, 'other');
  g('init', '-q', '-b', 'main', other);
  return { main, wt, wt2, other };
}

test('golive refuses (exit 2, no CLI call) a relative path, .. or . segments, a quote, a space, a long path, a missing directory and a plain directory that is not a git dir', async () => {
  const t = setup();
  try {
    const w = gitWorld(t.dir);
    // a directory named .git with HEAD and objects is still no git dir git reads
    const fake = join(t.dir, 'fake', '.git');
    mkdirSync(join(fake, 'objects'), { recursive: true });
    writeFileSync(join(fake, 'HEAD'), 'ref: refs/heads/x\n');
    mkdirSync(join(t.dir, 'fake', 'evolve'));
    writeFileSync(join(t.dir, 'fake', 'evolve', 'golive.sh'), '');
    const plain = join(t.dir, 'plain', '.git');
    mkdirSync(plain, { recursive: true });
    const bad = [
      'relative/path', `${t.dir}/../x`, `${t.dir}/./gitdir`, join(t.dir, 'missing', '.git'), t.dir,
      join(t.dir, "it's"), join(t.dir, 'a b'), join(t.dir, 'a;b'), join(t.dir, '$x'), join(t.dir, 'x`y`'), `${w.wt}/.git/`, '/' + 'a'.repeat(201),
      fake, plain,
    ];
    for (const g of bad) assert.equal(await t.run(['golive', '--number', '901', '--git-dir', g]), 2, g.slice(0, 40));
    assert.equal(await t.run(['golive', '--number', '0', '--git-dir', join(w.wt, '.git')]), 2);
    assert.deepEqual(t.calls, []);
  } finally { t.done(); }
});

test('golive (C1, re-review N1): the step\'s worktree .git gitfile (evolve-step<n> checked out) passes; the main checkout on another branch, another step\'s worktree, a git dir whose last segment is not .git, or with no evolve/golive.sh beside it, is exit 2 with no CLI call', async () => {
  const t = setup();
  try {
    const w = gitWorld(t.dir);
    // the worktree's own git dir under the main repository: git reads it, but its parent is no worktree (the line would cd there)
    const inner = execFileSync('git', ['--git-dir', join(w.wt, '.git'), 'rev-parse', '--git-dir'], { encoding: 'utf8' }).trim();
    assert.ok(inner.endsWith(join('.git', 'worktrees', 'wt915')), inner);
    const bare = join(t.dir, 'repo.git');
    execFileSync('git', ['clone', '-q', '--bare', w.main, bare]);
    mkdirSync(join(t.dir, 'evolve'));
    writeFileSync(join(t.dir, 'evolve', 'golive.sh'), '');
    for (const g of [inner, bare, join(w.other, '.git'), join(w.main, 'evolve', '.git'), join(w.main, '.git'), join(w.wt2, '.git')]) {
      assert.equal(await t.run(['golive', '--number', '915', '--git-dir', g]), 2, g);
    }
    assert.deepEqual(t.calls, [], 'no CLI call for a refused git dir');
    assert.match(t.err.join('\n'), /--git-dir must be <worktree>\/\.git/);
    assert.equal(await t.run(['golive', '--number', '915', '--git-dir', join(w.wt, '.git')]), 0, t.err.join('\n'));
    assert.deepEqual(t.calls.at(-1), { cmd: 'stepGolive', arg: { number: 915, gitDir: join(w.wt, '.git'), incomingRef: 'evolve-step915' } });
    // another step's worktree passes for its own number only
    assert.equal(await t.run(['golive', '--number', '916', '--git-dir', join(w.wt2, '.git')]), 0);
    assert.deepEqual(t.calls.map((c) => c.cmd), ['config', 'stepGolive', 'config', 'stepGolive']);
    // a detached HEAD in the step's worktree is refused too
    execFileSync('git', ['-C', w.wt, 'checkout', '-q', '--detach']);
    assert.equal(await t.run(['golive', '--number', '915', '--git-dir', join(w.wt, '.git')]), 2);
    assert.equal(t.calls.length, 4);
  } finally { t.done(); }
});

test('close (review I1) sends the number and the outcome; a usage error is exit 2 with no CLI call; a refusal is exit 1 with its word; an old image is exit 1', async () => {
  const t = setup();
  try {
    for (const bad of [['close'], ['close', '--number', '915'], ['close', '--number', '915', '--outcome', 'done'], ['close', '--number', '0', '--outcome', 'closed'],
      ['close', '--number', '915', '--outcome', 'closed', '--outcome', 'closed'], ['close', '--number', '915', '--outcome', 'closed', '--x', 'y']]) {
      assert.equal(await t.run(bad), 2, bad.join(' '));
    }
    assert.deepEqual(t.calls, []);
    assert.ok(t.err.some((l) => l.includes('axion-evolve step close --number <n> --outcome closed|abandoned')));
    assert.equal(await t.run(['close', '--number', '915', '--outcome', 'closed']), 0);
    assert.deepEqual(t.calls.at(-1), { cmd: 'stepClose', arg: { number: 915, outcome: 'closed' } });
    assert.equal(t.out.at(-1), 'axion-evolve step close: step 915 moved from frozen to closed (one note event recorded)');
    assert.equal(await t.run(['close', '--outcome', 'abandoned', '--number', '916']), 0);
    assert.deepEqual(t.calls.at(-1), { cmd: 'stepClose', arg: { number: 916, outcome: 'abandoned' } });
    t.setClose({ ok: false, refusal: { error: 'bad_transition' } });
    t.err.length = 0;
    assert.equal(await t.run(['close', '--number', '915', '--outcome', 'closed']), 1);
    assert.deepEqual(t.err, ['axion-evolve step close: refused (bad_transition)']);
    t.noSteps();
    t.calls.length = 0;
    assert.equal(await t.run(['close', '--number', '915', '--outcome', 'closed']), 1);
    assert.deepEqual(t.calls.map((x) => x.cmd), ['config']);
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
    assert.match(t.out.join('\n'), new RegExp(`pool 2 tasks; ${PINNED.length} code pins`));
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

// ---- step 16 (S16-R1, R3): schema 2 in freeze and status ----
const BUILD2 = {
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'build', build: { base: BASE, missionFrom: 901, missionTo: 950, excludeCommitted: true, maxCandidates: 40 } },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: 'b'.repeat(40) } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 3 },
};

test('S16-R3: freeze of a build pool sends its rules without a pool hash (nothing to resolve: its build pins it), with the pins of the installed tree', async () => {
  const t = setup();
  try {
    const f = join(t.dir, 'rules2.json');
    writeFileSync(f, JSON.stringify(BUILD2));
    assert.equal(await t.run(['freeze', '--number', '931', '--rules', f]), 0);
    const c = t.calls.find((x) => x.cmd === 'stepFreeze')!.arg as { rules: unknown; codePins: Record<string, string> };
    assert.deepEqual(c.rules, BUILD2);
    assert.deepEqual(Object.keys(c.codePins).sort(), [...PINNED].sort());
    assert.match(t.out.join('\n'), /a build pool \(pinned after its build\)/);
  } finally { t.done(); }
});

test('S16-R1, R3: status of a schema 2 step shows the plan phases (the runner\'s marks) and the pool pin state; never schema 1\'s reserve check on a build pool', async () => {
  const t = setup();
  try {
    const step = { number: 931, state: 'frozen', title: 'T', goal: 'G', designMd: 'D', designState: 'published', golive: null };
    const pins = Object.fromEntries(PINNED.map((p) => [p, '1'.repeat(40)]));
    const mark = (phase: string, attempt: number, m: string, extra: Record<string, unknown> = {}) => ({ id: '1', kind: 'plan', at: '2026-12-10T08:00:00.000Z', actor: 'runner', summary: { phase, attempt, mark: m, waitingOn: 'runner', ...extra } });
    t.setState({ step, rules: { version: 1, rules: BUILD2, sha256: 'f'.repeat(64), codePins: pins, frozenAt: null }, requests: [], claimed: [], ended: [],
      planRequests: [{ id: 'q1', fn: 'F2', phase: 'build', attempt: 1, state: 'claimed', reason: null, at: '2026-12-10T08:00:00.000Z' }] });
    t.setPlanEvents([mark('build', 1, 'start')]);
    assert.equal(await t.run(['status']), 0);
    let text = t.out.join('\n');
    assert.match(text, /pool: build, not pinned yet/);
    assert.match(text, /plan: build running \(attempt 1\), batchA todo, batchB todo, select todo, report todo/);
    assert.ok(!/pool: (ok|pool-changed)/.test(text), 'no schema 1 pool check');
    // pinned: the pool file is read under the runner root's step directory (missing here: it differs from its pin); a failed phase shows its fixed reason
    t.out.length = 0;
    const pinned = { ...BUILD2, pool: { ...BUILD2.pool, poolSha256: 'c'.repeat(64), poolCount: 4, poolFileSha256: 'd'.repeat(64) } };
    t.setState({ step, rules: { version: 2, rules: pinned, sha256: 'f'.repeat(64), codePins: pins, frozenAt: null }, requests: [], claimed: [], ended: [], planRequests: [] });
    t.setPlanEvents([mark('batchA', 1, 'failed', { reason: 'the pool file differs from its pin', waitingOn: 'owner-retry' }), mark('batchA', 1, 'start'), mark('build', 1, 'done'), mark('build', 1, 'start')]);
    assert.equal(await t.run(['status']), 0);
    text = t.out.join('\n');
    assert.match(text, /pool: build, pinned \(4 tasks\), the file differs from its pin/);
    assert.match(text, /plan: build done \(attempt 1\), batchA failed \(attempt 1\), batchB todo/);
    assert.match(text, /  batchA: the pool file differs from its pin/);
    assert.deepEqual(t.calls.filter((c) => c.cmd === 'stepEvents').map((c) => c.arg), [{ number: 931, kind: 'plan' }, { number: 931, kind: 'plan' }]);
  } finally { t.done(); }
});
