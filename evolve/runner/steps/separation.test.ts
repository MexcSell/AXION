// Evolution step 15 (S15-R9): the separation that keeps the benchmark fair.
//  (1) A fixture of 9xx task ids and missions (in a committed set, a reserve, a qualified file of the step directory and a build output) is fed
//      through every writer of the step tables: F2's build events, F3's event, F4's scope report and model review, F5's event and line, F6's event
//      and notes, and the tick's published design and request reasons. None of the ids survives; F3's summary holds counts, never a rates array;
//      F5's summary has its fixed keys.
//  (2) The GM signals, the proposer's evidence and the idea context never read a step table: the SQL each runs (read from the source as text) is
//      pinned to its list of tables, and the runner modules that build them call no step command.
// Fixtures are synthetic; nothing real is named. No test reaches /srv/axion-evolve, a live database or a real docker (temp dirs, fakes only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { PINNED, codePins } from './rules.ts';
import { runF2 } from './f2-build.ts';
import type { Docker, Spawner } from './f2-build.ts';
import { run as runF3 } from './f3-calibrate.ts';
import { runF4 } from './f4-review.ts';
import { runWith as runF5 } from './f5-golive.ts';
import type { GoliveIo } from './f5-golive.ts';
import { runWith as runF6 } from './f6-release.ts';
import { stepScrubber } from './scrub.ts';
import { stepTick } from './tick.ts';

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
    assert.ok(!/\bstep(State|Events?|Request|Publish|Freeze|Create|Golive|TrainRuns|RequestsText|Notify)\b|step-(state|events?|request)|evolve_step|steps\/tick/.test(src), `${f} reads a step`);
  }
});
