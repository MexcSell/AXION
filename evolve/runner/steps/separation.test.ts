// Evolution step 15 (S15-R9): the separation that keeps the benchmark fair.
//  (1) A fixture of 9xx task ids and missions (in a committed set, a reserve, a qualified file of the step directory and a build output) is fed
//      through every writer of the step tables: F2's build events, F3's event, F4's scope report and model review, F5's event and line, F6's event
//      and notes, and the tick's published design and request reasons. None of the ids survives; F3's summary holds counts, never a rates array;
//      F5's summary has its fixed keys.
//  (2) The GM signals, the proposer's evidence and the idea context never read a step table: the SQL each runs (read from the source as text) is
//      pinned to its list of tables, and the runner modules that build them call no step command.
//  (3) Step 16 (S16-R9): a 9xx fixture (the build's request texts, its qualified file and pool file, the step directory, the current set) goes through
//      every new writer: the plan marks (planTick), the pool pin (the runner's step-pin body and the F1 event the CLI writes for it, emulated with its
//      fixed keys; the CLI's own copy is pinned in server/test/evolve16-step-cli.test.ts), F2's end event (the real --step build as the unit), the select
//      summary and text (the real selectPhase) and the F6 result (the real runResult). Each input holds ids (a positive control); no output holds one.
// Fixtures are synthetic; nothing real is named. No test reaches /srv/axion-evolve, a live database or a real docker (temp dirs, fakes only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { PINNED, codePins, rulesSha256 } from './rules.ts';
import { runF2 } from './f2-build.ts';
import type { Docker, Spawner } from './f2-build.ts';
import { run as runF3 } from './f3-calibrate.ts';
import { runF4 } from './f4-review.ts';
import { runWith as runF5 } from './f5-golive.ts';
import type { GoliveIo } from './f5-golive.ts';
import { runWith as runF6 } from './f6-release.ts';
import { stepScrubber } from './scrub.ts';
import { stepTick } from './tick.ts';
import { planTick, PLAN_REASONS } from './plan.ts';
import { parseStepRules } from '../stepcli.ts';
import { canonicalJson, parseStepSummary, withoutPin } from '../../../shared/contracts/src/evolve-steps.ts';
import type { StepRules2, StepSummary } from '../../../shared/contracts/src/evolve-steps.ts';
import type { Proc } from '../effects.ts';

const BASE = 'a'.repeat(40), SHA_C = 'c'.repeat(40);
/** every id of the fixture: a committed set's, a reserve's, a qualified file's (steps/915/) and a build output's (written by F2's child) */
const IDS = /t90[1-4]|M-900[1-4]|synthetic check 90[1-4]|synthetic-judge-90[1-4]/;
const task = (id: string, mission: string) => ({ id, split: 'train', missions: [mission], request: 'r', revertPatch: 'p', judgeTests: [`server/test/synthetic-judge-${id.slice(1)}.test.ts`],
  judgeFiles: {}, hiddenTests: [], checkNames: [`synthetic check ${id.slice(1)}`] });
const RULES = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'b'.repeat(64), poolCount: 1 },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 3 },
};

type Stored = { fn: string; summary: Record<string, unknown>; textMd: string | null };

/** the tree (committed set, reserve, pinned modules, F2's tools), the step directory with a qualified file, and the stored events */
function world() {
  const dir = mkdtempSync(join(tmpdir(), 'step-separation-'));
  const root = join(dir, 'tree');
  const bench = join(root, 'evolve', 'bench');
  mkdirSync(bench, { recursive: true });
  writeFileSync(join(bench, 'tasks.json'), JSON.stringify({ benchBase: BASE, version: 5, tasks: [task('t901', 'M-9001')], skipped: [] }));
  writeFileSync(join(bench, 'reserve.json'), JSON.stringify({ benchBase: BASE, version: 4, tasks: [task('t902', 'M-9002')] }));
  PINNED.forEach((p, i) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), `// synthetic ${i}\n`); });
  for (const f of ['evolve/bench/build-tasks.ts', 'evolve/guard/cli.ts']) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), '// fake\n'); }
  const stepsDir = join(dir, 'steps');
  mkdirSync(join(stepsDir, '915'), { recursive: true });
  writeFileSync(join(stepsDir, '915', 'qualified.json'), JSON.stringify({ qualified: [task('t903', 'M-9003')] }));
  const stored: Stored[] = [];
  const shown: string[] = [];
  const stepEvent = async (b: Stored) => { stored.push({ fn: b.fn, summary: b.summary, textMd: b.textMd }); return { ok: true as const }; };
  const step = (o: Record<string, unknown> = {}) => ({ number: 915, state: 'frozen', title: 'A step about t901', goal: 'Keep M-9002 apart', designMd: '# Design\nIt names t903.', designState: 'published', golive: null, ...o });
  return { dir, root, stepsDir, stored, shown, stepEvent, step, out: (s: string) => { shown.push(s); }, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const noIds = (what: string, x: unknown) => {
  const s = JSON.stringify(x);
  const m = IDS.exec(s);
  assert.equal(m, null, `${what}: an id survived near …${m ? s.slice(Math.max(0, m.index - 60), m.index + 20) : ''}`);
};

test('separation (1): a 9xx fixture through every step event writer, F2 to F6 and the tick, leaves no id in a stored summary, text, reason or shown line', async () => {
  const w = world();
  try {
    // ---- F2: the build (a fake child and docker; the candidates' request texts and the child's outputs name the ids) ----
    {
      const trial = join(w.dir, 'trial');
      mkdirSync(join(trial, 'repo.git'), { recursive: true });
      const outDir = join(w.stepsDir, '915');
      const fx = {
        secrets: async () => ['Zq7Lm2Xp9Rk4Vt8Wn3Hd6Bc1'],
        wentLive: async (m: string) => (/^M-900[1-4]$/.test(m) ? 'c'.repeat(40) : null),
        readHistory: async () => [],
        missions: {
          stepState: async () => ({ step: w.step(), rules: null, requests: [], claimed: [] }),
          stepEvent: w.stepEvent,
          stepRequestsText: async (q: { missions: string[] }) => Object.fromEntries(q.missions.map((m) => [m, `Make t901 and ${m} faster (synthetic check 902).`])),
        },
      } as unknown as RunnerEffects;
      const spawn: Spawner = async (_cmd, _args, so) => {
        writeFileSync(join(outDir, 'tasks.json'), JSON.stringify({ tasks: [task('t904', 'M-9004')], skipped: [{ mission: 'M-9003', why: 'the revert of t903 does not apply' }] }));
        writeFileSync(so.log, '{"out":"t904","tasks":1,"hard":0}\n');
        return 0;
      };
      const docker: Docker = async (args) => ({ code: 0, stdout: args[0] === 'ps' || args[0] === 'images' ? '' : '' });
      const code = await runF2(fx, ['build', '--base', BASE, '--missions', 'M-9001..M-9004'], w.out, w.out, { uid: () => 0, spawn, docker, trialRoot: trial, outDir, installedRoot: w.root });
      assert.equal(code, 0, w.shown.join('\n'));
      assert.ok(w.stored.some((e) => e.fn === 'F2'), 'F2 wrote its events');
    }

    // ---- F3: the calibration (12 tasks, 8 runs whose ids look like task ids) ----
    {
      const runs = Array.from({ length: 8 }, (_, r) => ({ id: `t90${(r % 4) + 1}`, purpose: 'cycle', strategyVersion: 1 + (r % 2), engineerSeconds: 600,
        solved: Array.from({ length: 12 }, (_, t) => ((t * 7 + r * 3) % 5 < 2 ? 1 : 0) as 0 | 1) }));
      const fx = {
        missions: {
          stepState: async () => ({ step: w.step(), rules: { version: 1, rules: RULES, sha256: 'd'.repeat(64), codePins: codePins(w.root) }, requests: [], claimed: [] }),
          stepEvent: w.stepEvent,
          stepTrainRuns: async () => runs,
        },
      } as unknown as RunnerEffects;
      assert.equal(await runF3(fx, ['--base', BASE, '--n', '8'], w.out, w.out, { root: w.root, stepsDir: w.stepsDir }), 0, w.shown.join('\n'));
      const f3 = w.stored.filter((e) => e.fn === 'F3').at(-1)!;
      // counts and the table's pass shares, never a per-task list: no rates key, no number list as long as the task count
      assert.ok(!Object.keys(f3.summary).some((k) => /rates?$/i.test(k)), Object.keys(f3.summary).join(','));
      for (const [k, v] of Object.entries(f3.summary)) if (Array.isArray(v)) assert.ok(v.length <= 5, `${k} is a list of ${v.length}`);
      assert.ok(['always', 'never', 'mid', 'other', 'constant'].every((k) => typeof f3.summary[k] === 'number'));
    }

    // ---- F4: the scope report and the model review (a path, an added line, the design and the reviewer's answer name the ids) ----
    {
      const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false'];
      const git = (cwd: string, ...a: string[]) => execFileSync('git', [...id, '-C', cwd, ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();
      const work = join(w.dir, 'work');
      mkdirSync(work);
      git(work, 'init', '-q', '-b', 'main');
      writeFileSync(join(work, 'base.txt'), 'base\n');
      git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'base');
      git(work, 'branch', 'evolve-step915');
      git(work, 'checkout', '-q', '-b', 'evolve/main');
      mkdirSync(join(work, 'web', 'src'), { recursive: true });
      writeFileSync(join(work, 'web', 'src', 't901-view.tsx'), "export const a = 'M-9002';\n");
      writeFileSync(join(work, 'web', 'src', 'clean.tsx'), "export const b = 'synthetic check 903';\n");
      writeFileSync(join(work, 'web', 'src', 'plain.tsx'), 'export const c = 3;\n');
      git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'agent change');
      const repo = join(w.dir, 'repo.git');
      git(w.dir, 'clone', '-q', '--bare', work, repo);
      const fx = {
        missions: {
          config: async () => ({ steps: true }),
          stepState: async () => ({ step: w.step(), rules: { version: 1, rules: RULES, sha256: 'd'.repeat(64), codePins: {} }, requests: [], claimed: [] }),
          stepEvent: w.stepEvent,
          stepEvents: async () => ({ events: [], firstAt: null }),
        },
        stepReview: async () => ({ ok: true, text: '## Critical\nt901 and M-9004 look wrong; see synthetic-judge-902.\n## Important\nNone.\n', timedOut: false }),
      } as unknown as RunnerEffects;
      const deps = { repo, stepsDir: w.stepsDir, root: w.root, now: () => new Date('2026-12-10T12:00:00Z') };
      assert.equal(await runF4(deps, fx, ['--model'], w.out, w.out), 0, w.shown.join('\n'));
      const f4 = w.stored.filter((e) => e.fn === 'F4');
      assert.ok(f4.length >= 2, 'the scope event and the review event');
      assert.ok(f4.every((e) => (e.textMd ?? '').includes('[task]')), 'the ids reached the report and the review, and were scrubbed');
    }

    // ---- F5: the go-live line (a git dir that names an id is never shown; a clean one is) ----
    {
      let gitDir = '/w/t901-tree/.git';
      const fx = {
        missions: {
          config: async () => ({ steps: true }),
          stepState: async () => ({ step: w.step({ golive: { gitDir, incomingRef: 'evolve-step915' } }), rules: null, requests: [], claimed: [] }),
          stepEvent: w.stepEvent,
        },
        liveSha: async () => BASE,
        holdsLock: () => false,
      } as unknown as RunnerEffects;
      const io: GoliveIo = {
        runnerFree: async () => true, liveCommit: async () => BASE, staged: async () => SHA_C, isAncestor: async () => true, commitIn: async () => true, branch: async () => 'evolve-step915',
        history: async () => [{ event: 'end', mission: 'M-9001', outcome: 'live' }, { event: 'outcome', mission: 'M-9001', outcome: 'kept' }],
        sessions: async () => ['golive915a', 't902-session'], readState: async () => null, writeState: async () => {}, scrub: () => stepScrubber(w.root, w.stepsDir),
      };
      assert.equal(await runF5(fx, [], w.out, w.out, io), 0, w.shown.join('\n'));
      assert.equal(w.stored.at(-1)!.textMd, null, 'a line the scrubber would change is not stored');
      gitDir = '/w/s915/.git';
      assert.equal(await runF5(fx, [], w.out, w.out, io), 0);
      const f5 = w.stored.at(-1)!;
      assert.ok(f5.textMd?.startsWith('tmux kill-session -t golive915a'));
      assert.deepEqual(Object.keys(f5.summary).sort(), ['changed', 'check_merged', 'check_outcome', 'check_runner', 'check_sessions', 'sha12', 'stale']);
    }

    // ---- F6: the release texts (the title, an item and a failed check name the ids) ----
    {
      const fx = {
        now: () => Date.parse('2026-12-20T10:00:00Z'),
        readOutcomes: async () => [{ at: '2026-12-11T00:00:00Z', kind: 'change', mission: 'M-9001', commit: 'c'.repeat(40), verdict: 'kept' }],
        secrets: async () => ['Zq7Lm2Xp9Rk4Vt8Wn3Hd6Bc1'],
        missions: {
          config: async () => ({ steps: true }),
          stepState: async () => ({ step: w.step(), rules: null, requests: [], claimed: [] }),
          stepEvent: w.stepEvent,
          stepEvents: async () => ({ events: [], firstAt: '2026-12-10T00:00:00.000Z' }),
        },
      } as unknown as RunnerEffects;
      const args = ['--version', '1.12.0', '--next', '1.13.0', '--checks', '7/8', '--failed', 'The check on t904 failed', '--item', 'About M-9003 and synthetic check 901'];
      assert.equal(await runF6(fx, args, w.out, w.out, { root: w.root, stepsDir: w.stepsDir }), 0, w.shown.join('\n'));
      const f6 = w.stored.filter((e) => e.fn === 'F6').at(-1)!;
      assert.ok(f6.textMd?.includes('[task]'));
      for (const f of ['versionSection.md', 'notes.md', 'commands.txt']) noIds(`F6 ${f}`, readFileSync(join(w.stepsDir, '915', 'release', f), 'utf8'));
    }

    // ---- the tick: a pending design is published scrubbed; a hostile request is refused with a fixed reason ----
    {
      const published: unknown[] = [], marks: unknown[] = [], logs: string[] = [];
      let state: 'draft' | 'request' = 'draft';
      const fx = {
        now: () => Date.parse('2026-12-10T12:00:00Z'),
        log: (s: string) => { logs.push(s); },
        // S16-R10 item 8: publish() redacts the secrets first (and publishes nothing without them)
        secrets: async () => ['Zq7Lm2Xp9Rk4Vt8Wn3Hd6Bc1'],
        missions: {
          stepState: async () => ({ step: w.step({ designState: state === 'draft' ? 'pending-scrub' : 'published', designMd: '# Draft\nt901, t902, t903 and t904; M-9001.' }), rules: null,
            requests: state === 'request' ? [{ id: 'q1', fn: 'F3', params: { base: 't901', n: 16 }, requestedBy: 'u-owner', at: '2026-12-10T11:00:00.000Z' }] : [], claimed: [] }),
          stepPublish: async (b: unknown) => { published.push(b); state = 'request'; return { ok: true as const }; },
          stepRequest: async (b: unknown) => { marks.push(b); return { ok: true as const, id: 'q1', state: 'refused', fn: 'F3', params: {}, requestedBy: 'u-owner' }; },
          stepEvent: w.stepEvent,
        },
      } as unknown as RunnerEffects;
      assert.equal(await stepTick(fx, { steps: true, root: w.root, stepsDir: w.stepsDir }), 'published');
      assert.equal(await stepTick(fx, { steps: true, root: w.root, stepsDir: w.stepsDir }), 'served');
      assert.equal(published.length, 1);
      assert.ok(JSON.stringify(published).includes('[task]'), 'the ids reached the design, and were scrubbed');
      assert.equal(marks.length, 1);
      noIds('the tick', [published, marks, logs]);
    }

    assert.ok(w.stored.length >= 8, `${w.stored.length} events stored`);
    assert.throws(() => noIds('a control', { textMd: 'it names t904' }), 'the check itself finds an id');
    noIds('the stored events', w.stored);
    noIds('the shown lines', w.shown);
  } finally { w.done(); }
});

// ---- (2) the readers of the GM, the proposer and the idea context never read a step table ----

const SRC = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)), 'utf8');
/** the source of one top-level function (from its `function <name>(` to the first line that is a lone `}`); fails when it is not found */
function body(src: string, name: string): string {
  const m = new RegExp(`^(?:export )?async function ${name}\\(`, 'm').exec(src);
  assert.ok(m, `function ${name} not found`);
  const end = src.indexOf('\n}\n', m.index);
  assert.ok(end > m.index, `function ${name} has no end`);
  return src.slice(m.index, end + 2);
}
/** the tables the SQL of a function body reads: every `from` or `join` target of its SQL strings (a function call like jsonb_array_elements( is none) */
function tables(code: string): string[] {
  const sql = (code.match(/`[^`]*`|'[^'\n]*'/g) ?? []).filter((s) => /\bselect\b/i.test(s));
  assert.ok(sql.length > 0, 'no SQL found');
  const out = new Set<string>();
  for (const s of sql) for (const m of s.matchAll(/\b(?:from|join)\s+([a-z_][a-z0-9_]*)\b(?!\s*\()/gi)) out.add(m[1].toLowerCase());
  return [...out].sort();
}

test('separation (2): the SQL of signals, strategy-evidence and the idea context names no step table (pinned table lists)', () => {
  const cli = SRC('server/src/cli/evolve-missions.ts');
  const store = SRC('server/src/evolve-loop/store.ts');
  const read: Record<string, string> = {
    // the GM's signals (the idea round's only database input, rawSignals → `signals`)
    signals: body(cli, 'signals'),
    // the proposer's evidence: the command hands over to the store's query
    'strategy-evidence': body(cli, 'evidence') + body(store, 'strategyEvidence'),
    // the idea context the runner reads before an idea round: config's queued ideas, its settings and its revert requests
    'idea context': body(cli, 'config') + body(store, 'readSettings') + body(store, 'revertRequests'),
  };
  assert.ok(read['strategy-evidence'].includes('strategyEvidence('), 'the command still calls the store query pinned here');
  assert.ok(/readSettings\(/.test(read['idea context']) && /revertRequests\(/.test(read['idea context']), 'config still calls the store reads pinned here');
  const pinned: Record<string, string[]> = {
    signals: ['mission_revisions', 'missions', 'run_halts'],
    'strategy-evidence': ['mission_revisions', 'missions'],
    'idea context': ['evolve_reverts', 'evolve_settings', 'evolve_thumbs', 'mission_revisions', 'missions'],
  };
  for (const [what, code] of Object.entries(read)) {
    assert.deepEqual(tables(code), pinned[what], what);
    assert.ok(!/evolve_step/.test(code), `${what} names a step table`);
  }
});

test('separation (2): the runner modules behind the GM signals, the proposer\'s evidence and the idea round call no step command', () => {
  for (const f of ['evolve/runner/ideas.ts', 'evolve/runner/signals.ts', 'evolve/runner/strategy.ts', 'evolve/runner/prompts.ts']) {
    const src = SRC(f);
    assert.ok(src.length > 0, f);
    assert.ok(!/\bstep(State|Events?|Request|Publish|Freeze|Create|Golive|TrainRuns|RequestsText|Notify|File|Pin|Pool|Close)\b|step-(state|events?|request|file|pin|close)|evolve_step|steps\/(tick|plan)/.test(src), `${f} reads a step`);
  }
});

// ---- (3) step 16: the plan's writers ----

/** every fixture id of step 16's world: the pool's tasks and missions, the current set's, a check name */
const IDS16 = /\bt9\d\d\b|\bM-9\d\d\b|synthetic check 9\d\d/;
const LIVE16 = 'e'.repeat(40), CUR16 = 'c'.repeat(40), N16 = 916;
const task16 = (id: string, split: 'train' | 'holdout' = 'train') => {
  const judge = `server/test/synthetic-${id.slice(1)}.test.ts`;
  return { id, split, missions: [`M-${id.slice(1)}`], request: `Make ${id} faster (synthetic check ${id.slice(1)}).`, revertPatch: 'p', judgeTests: [judge],
    judgeFiles: { [judge]: `// the judge of ${id}\n` }, hiddenTests: [], checkNames: [`synthetic check ${id.slice(1)}`] };
};
const POOL16 = Array.from({ length: 40 }, (_, i) => `t${901 + i}`);
const TRAIN16 = Array.from({ length: 16 }, (_, i) => `t${951 + i}`);
const RULES16 = parseStepRules({
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'build', build: { base: LIVE16, missionFrom: 901, missionTo: 960, excludeCommitted: true, maxCandidates: 40 } },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 720, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: CUR16 } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 0 },
}, 'frozen') as StepRules2;

test('separation (3): a 9xx fixture through step 16\'s writers (plan marks, a failed mark and its reason, the pin, F2\'s end events, the select summary and text, the F6 result) leaves no id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'step-separation-16-'));
  try {
    const tree = join(dir, 'tree'), stepsDir = join(dir, 'steps'), stepDir = join(stepsDir, String(N16)), trialBase = join(dir, 'trial'), live = join(dir, 'live.git');
    PINNED.forEach((p, i) => { mkdirSync(dirname(join(tree, p)), { recursive: true }); writeFileSync(join(tree, p), `// synthetic ${i}\n`); });
    mkdirSync(join(tree, 'evolve', 'guard'), { recursive: true });
    writeFileSync(join(tree, 'evolve', 'guard', 'cli.ts'), '// fake\n');
    writeFileSync(join(tree, 'evolve', 'bench', 'tasks.json'), JSON.stringify({ version: 5, benchBase: CUR16, tasks: [...TRAIN16.map((id) => task16(id)), task16('t971', 'holdout')], skipped: [] }));
    mkdirSync(stepDir, { recursive: true });
    mkdirSync(join(live, 'info'), { recursive: true });
    writeFileSync(join(live, 'info', 'attributes'), '* -export-ignore -export-subst\n');
    mkdirSync(trialBase);
    const wentLive = join(dir, 'went-live.jsonl');
    writeFileSync(wentLive, POOL16.map((id, i) => JSON.stringify({ at: 'x', mission: `M-${id.slice(1)}`, commit: createHash('sha1').update(String(i)).digest('hex') })).join('\n') + '\n');

    // ---- the store (what the mission CLI keeps), as plan.test.ts's fake: marks and requests exactly once ----
    type Row = { id: string; fn: string; params: Record<string, unknown>; phase: string | null; attempt: number | null; state: string; reason: string | null; at: string; claimedAt: string | null };
    const events: { id: number; kind: string; at: string; actor: string; summary: StepSummary; textMd: string | null }[] = [];
    const rows: Row[] = [];
    const versions: { version: number; rules: StepRules2; sha256: string; frozenAt: string; frozenBy: string }[] = [{ version: 1, rules: RULES16, sha256: rulesSha256(RULES16), frozenAt: new Date(Date.now() - 60_000).toISOString(), frozenBy: 'u-owner' }];
    const pins: unknown[] = [], reasons: (string | null)[] = [], logs: string[] = [], shown: string[] = [], texts: string[] = [];
    let seq = 0;
    const top = () => versions[versions.length - 1]!;
    const add = (kind: string, summary: StepSummary, textMd: string | null, actor = 'runner') => { events.push({ id: ++seq, kind, at: new Date().toISOString(), actor, summary: parseStepSummary(summary), textMd }); };
    const units = new Map<string, 'active' | 'inactive'>();
    const started: { next: { n: number; k: number } | null } = { next: null };
    const pool = () => { try { const b = readFileSync(join(stepDir, 'pool.json')); return { raw: JSON.parse(b.toString('utf8')) as unknown, sha256: createHash('sha256').update(b).digest('hex') }; } catch { return null; } };
    const fx = {
      now: () => Date.now(),
      log: (s: string) => { logs.push(s); },
      secrets: async () => ['Zq7Lm2Xp9Rk4Vt8Wn3Hd6Bc1'],
      readHistory: async () => [],
      readOutcomes: async () => [],
      stepPool: async () => pool(),
      missions: {
        config: async () => ({ steps: true }),
        async stepState() {
          const v = top();
          return { step: { number: N16, state: 'frozen', title: 'A step', goal: 'A goal', designMd: '# Design', designState: 'published', golive: null },
            rules: { version: v.version, rules: structuredClone(v.rules), sha256: v.sha256, codePins: codePins(tree), frozenAt: versions[0]!.frozenAt },
            requests: rows.filter((r) => r.state === 'pending').map((r) => ({ id: r.id, fn: r.fn, params: { ...r.params }, requestedBy: 'runner', at: r.at, phase: r.phase, attempt: r.attempt })),
            claimed: rows.filter((r) => r.state === 'claimed').map((r) => ({ id: r.id, fn: r.fn, claimedAt: r.claimedAt!, phase: r.phase, attempt: r.attempt })),
            ended: [], planRequests: rows.filter((r) => r.phase !== null).map((r) => ({ id: r.id, fn: r.fn, phase: r.phase, attempt: r.attempt!, state: r.state, reason: r.reason, at: r.at })) };
        },
        async stepEvents(q: { kind?: string }) {
          return { events: events.filter((e) => q.kind === undefined || e.kind === q.kind).slice().reverse().map((e) => ({ id: String(e.id), kind: e.kind, at: e.at, actor: e.actor, summary: structuredClone(e.summary) })), firstAt: events[0]?.at ?? null };
        },
        async stepEvent(b: { fn: string; actor: string; summary: StepSummary; textMd: string | null }) {
          const s = parseStepSummary(b.summary);
          if (b.fn === 'plan' && events.some((e) => e.kind === 'plan' && e.summary.phase === s.phase && e.summary.attempt === s.attempt && e.summary.mark === s.mark)) return { ok: true as const, existed: true as const };
          add(b.fn, s, b.textMd, b.actor);
          return { ok: true as const };
        },
        async stepFile(q: { fn: string; params: Record<string, unknown> }) {
          const { phase, attempt } = q.params as { phase: string; attempt: number };
          if (rows.some((r) => r.phase === phase && r.attempt === attempt)) return { ok: true as const, id: null, existed: true };
          const id = `r-${++seq}`;
          rows.push({ id, fn: q.fn, params: { ...q.params }, phase, attempt, state: 'pending', reason: null, at: new Date().toISOString(), claimedAt: null });
          return { ok: true as const, id, existed: false };
        },
        async stepRequest(b: { id: string; state: string; reason?: string }) {
          const r = rows.find((x) => x.id === b.id)!;
          r.state = b.state; r.reason = b.reason ?? null; reasons.push(r.reason);
          if (b.state === 'claimed') r.claimedAt = new Date().toISOString();
          return { ok: true as const, id: r.id, state: r.state, fn: r.fn, params: { ...r.params }, requestedBy: 'runner' };
        },
        async stepPin(q: { rules: StepRules2 }) {
          pins.push(q);
          const rules = parseStepRules(q.rules, 'pinned') as StepRules2;
          assert.equal(canonicalJson(withoutPin(rules)), canonicalJson(top().rules), 'the pin changes the three pin fields only');
          const prev = top();
          versions.push({ version: prev.version + 1, rules, sha256: rulesSha256(rules), frozenAt: new Date().toISOString(), frozenBy: 'runner' });
          // the CLI's F1 event for the pin: its fixed keys (server/src/cli/evolve-missions.ts stepPin)
          add('F1', { version: prev.version + 1, rulesSha256: rulesSha256(rules), pins: PINNED.length, previousSha256: prev.sha256, pinned: true, poolCount: rules.pool.source === 'build' ? rules.pool.poolCount! : 0 }, null);
          return { ok: true as const, version: prev.version + 1, sha256: rulesSha256(rules), previous: prev.sha256 };
        },
        async stepRequestsText(q: { missions: string[] }) { const t = Object.fromEntries(q.missions.map((m) => [m, `Make t${m.slice(2)} and ${m} faster (synthetic check ${m.slice(2)}).`])); texts.push(JSON.stringify(t)); return t; },
        async stepTrainRuns(q: { base: string; n: number }) {
          return q.base !== CUR16 ? [] : Array.from({ length: q.n }, (_, r) => ({ id: `t9${String(r).padStart(2, '0')}`, purpose: 'cycle', strategyVersion: 1, engineerSeconds: 600, solved: TRAIN16.map((_, t) => ((t * 7 + r * 3) % 5 < 2 ? 1 : 0)) }));
        },
        async benchTaskCounts(q: { step?: { batch: 'A' | 'B' } }) {
          const ids = ((pool()?.raw as { tasks?: { id: string }[] } | undefined)?.tasks ?? []).map((t) => t.id);
          const tasks = ids.flatMap((taskId, i) => (q.step?.batch === 'B' ? (i % 4 >= 2 ? [{ taskId, solved: 3, of: 6 }] : [])
            : [i % 4 === 0 ? { taskId, solved: 6, of: 6 } : i % 4 === 1 ? { taskId, solved: 0, of: 6 } : { taskId, solved: 4, of: 9 }]));
          return { tasks, seconds: 0, secondsToday: 0, running: [] };
        },
      },
    } as unknown as RunnerEffects;

    // ---- the host: systemd starts the unit (run below as the real --step build), git clones the trial root, docker lists nothing ----
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', truncated: false });
    const host: Proc = async (cmd, args) => {
      const a = args.join(' ');
      if (cmd === 'systemctl' && args[0] === 'list-units') return ok([...units].filter(([, v]) => v === 'active').map(([u]) => `${u}.service loaded active running x\n`).join(''));
      if (cmd === 'systemctl' && args[0] === 'is-active') return ok(`${units.get(args[1]!) ?? 'inactive'}\n`);
      if (cmd === 'systemd-run') { const m = /--step (\d+) --attempt (\d)$/.exec(a)!; units.set(args[1]!, 'active'); started.next = { n: Number(m[1]), k: Number(m[2]) }; return ok(); }
      if (cmd === 'docker' && (args[0] === 'ps' || args[0] === 'images')) return ok('');
      if (cmd === 'git' && args[0] === 'clone') { mkdirSync(args[4]!, { recursive: true }); return ok(); }
      throw new Error(`an unexpected program: ${cmd}`);
    };
    // the unit: the real build's --step form, its children faked (build-tasks writes the qualified file, reserve.ts the pool), git over the live repo faked
    const gitLive: Proc = async (_cmd, args) => {
      const g = args.slice(2);
      if (g[0] === 'merge-base') return ok();
      if (g[0] === 'ls-tree') return ok('evolve/bench/tasks-v1.json\nevolve/bench/tasks-v2.json\n');
      if (g[0] === 'show') return ok(JSON.stringify({ version: 2, tasks: [task16('t999')] }));
      return { code: 1, stdout: '', stderr: '', truncated: false };
    };
    // the failing pass: attempt 1's pool child fails after the qualified file (with its ids) is written, so the build ends not ok and the plan marks it
    // failed; the owner's Retry (emulated below, as the store files it) runs attempt 2, which writes the pool
    const pass = { poolFails: true };
    const spawn16: Spawner = async (_cmd, args, so) => {
      writeFileSync(so.log, '{"out":"t901 qualified","version":3,"hard":0}\n');
      if (args[0]!.endsWith('build-tasks.ts')) {
        writeFileSync(args[args.indexOf('--qualified-out') + 1]!, JSON.stringify({ version: 3, benchBase: LIVE16, dropTests: [], qualifying: POOL16.map((id) => { const { split: _s, ...t } = task16(id); return t; }) }));
        return 0;
      }
      if (pass.poolFails) { pass.poolFails = false; writeFileSync(so.log, '{"error":"t902 could not be reserved"}\n'); return 1; }
      const qf = JSON.parse(readFileSync(args[args.indexOf('--qualified') + 1]!, 'utf8')) as { qualifying: object[] };
      writeFileSync(args[args.indexOf('--out') + 1]!, JSON.stringify({ version: 3, benchBase: LIVE16, built: 'x', skipped: [], dropTests: [], tasks: qf.qualifying.map((t) => ({ ...t, split: 'train' })) }));
      return 0;
    };
    const noSignals = { on() {}, off() {} };
    const deps = { proc: host, root: tree, stepsDir, trialBase, liveRepo: live, cli: '/opt/axion/evolve/runner/cli.ts' };
    const failedMark = () => events.find((e) => e.kind === 'plan' && e.summary.phase === 'build' && e.summary.attempt === 1 && e.summary.mark === 'failed');
    for (let i = 0; i < 60 && !events.some((e) => e.kind === 'plan' && e.summary.mark === 'ready'); i++) {
      // the owner's Retry once the failed mark is there: the store files the build's request at attempt 2 (server retryPhase)
      if (failedMark() && !rows.some((r) => r.phase === 'build' && r.attempt === 2)) {
        rows.push({ id: `r-${++seq}`, fn: 'F2', params: { phase: 'build', attempt: 2 }, phase: 'build', attempt: 2, state: 'pending', reason: null, at: new Date().toISOString(), claimedAt: null });
      }
      await planTick(fx, await fx.missions.stepState() as never, deps);
      const u = started.next;
      if (u !== null) {
        started.next = null;
        const code = await runF2(fx, ['build', '--step', String(u.n), '--attempt', String(u.k)], (x) => shown.push(x), (x) => shown.push(x),
          { uid: () => 0, spawn: spawn16, docker: async () => ({ code: 0, stdout: '' }), trialRoot: join(trialBase, String(u.n)), outDir: stepDir, installedRoot: tree, proc: gitLive, liveRepo: live, wentLiveFile: wentLive, signals: noSignals, heartbeatMs: 60_000 });
        assert.equal(code, u.k === 1 ? 1 : 0, shown.join('\n'));
        units.set(`axion-step${u.n}-f2-${u.k}`, 'inactive');
      }
    }
    const marks = events.filter((e) => e.kind === 'plan').map((e) => `${e.summary.phase} ${e.summary.mark}`);
    assert.ok(marks.includes('report ready'), `the plan reached ready: ${marks.join(', ')} | ${logs.join(' | ')}`);
    for (const fn of ['F1', 'F2', 'F3', 'F6']) assert.ok(events.some((e) => e.kind === fn), `${fn} wrote its event`);
    assert.ok(events.some((e) => e.kind === 'F2' && e.summary.stage === 'end' && e.summary.ok === true), 'F2\'s end event (ok)');
    // the failing pass happened: a not-ok end at attempt 1 after the qualified file, the failed mark with a fixed reason, then attempt 2 done
    assert.ok(events.some((e) => e.kind === 'F2' && e.summary.stage === 'end' && e.summary.ok === false && e.summary.attempt === 1), 'F2\'s end event (not ok) of attempt 1');
    const fm = failedMark();
    assert.ok(fm && typeof fm.summary.reason === 'string' && (Object.values(PLAN_REASONS) as string[]).includes(fm.summary.reason), `the failed mark has a fixed reason: ${marks.join(', ')}`);
    assert.ok(marks.includes('build done') && events.some((e) => e.kind === 'plan' && e.summary.phase === 'build' && e.summary.attempt === 2 && e.summary.mark === 'done'), 'the retried build is done at attempt 2');
    assert.ok(events.some((e) => e.kind === 'F3' && e.summary.kind === 'select' && e.textMd !== null), 'the select summary and its text');
    assert.ok(events.some((e) => e.kind === 'F6' && e.summary.kind === 'result' && e.textMd !== null), 'the F6 result and its text');
    assert.equal(pins.length, 1);
    assert.ok(reasons.every((r) => r === null || (Object.values(PLAN_REASONS) as string[]).includes(r)), 'every request reason is a fixed text');

    // positive controls: each writer's input held the ids (the step directory's files, the request texts, the current set, the child's log)
    for (const f of ['pool.json', 'qualified.json', 'requests.json', 'build.log', 'candidates.json']) assert.ok(existsSync(join(stepDir, f)) && IDS16.test(readFileSync(join(stepDir, f), 'utf8')), `the input ${f} names ids`);
    assert.ok(IDS16.test(texts.join('')) && IDS16.test(readFileSync(join(tree, 'evolve', 'bench', 'tasks.json'), 'utf8')), 'the request texts and the current set name ids');
    assert.throws(() => assert.doesNotMatch(JSON.stringify({ t: 'it names t933' }), IDS16), 'the check itself finds an id');
    // no output holds one: every stored summary and text (plan marks, the pin's F1 event, F2's events, F3 select, F6 result), the pin body, the reasons, the log and shown lines
    for (const [what, x] of [['the stored events', events], ['the pin body', pins], ['the request reasons', reasons], ['the log lines', logs], ['the shown lines', shown]] as const) {
      const s = JSON.stringify(x);
      const m = IDS16.exec(s);
      assert.equal(m, null, `${what}: an id survived near …${m ? s.slice(Math.max(0, m.index - 60), m.index + 20) : ''}`);
    }
    // the result and the select text files of the step directory are aggregates too (result.md); the candidate file keeps its ids root-only
    assert.doesNotMatch(readFileSync(join(stepDir, 'result.md'), 'utf8'), IDS16);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('separation (3): the rules can carry no mission list or id: a build pool with a missions list, or any extra key, is refused in every form', () => {
  const build = (extra: Record<string, unknown>) => ({ ...structuredClone(RULES16), pool: { ...structuredClone(RULES16.pool), build: { ...structuredClone((RULES16.pool as { build: object }).build), ...extra } } });
  for (const form of ['draft', 'frozen'] as const) {
    assert.throws(() => parseStepRules(build({ missions: ['M-901', 'M-902'] }), form), form);
    assert.throws(() => parseStepRules(build({ ids: ['t901'] }), form), form);
    assert.throws(() => parseStepRules({ ...structuredClone(RULES16), note: 't901' }, form), form);
  }
  const pinned = { ...structuredClone(RULES16), pool: { ...structuredClone(RULES16.pool), poolSha256: 'a'.repeat(64), poolCount: 40, poolFileSha256: 'b'.repeat(64) } };
  assert.doesNotThrow(() => parseStepRules(pinned, 'pinned'));
  assert.throws(() => parseStepRules({ ...pinned, pool: { ...pinned.pool, tasks: ['t901'] } }, 'pinned'));
});
