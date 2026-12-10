// Evolution step 15, F4 (S15-R6): the scope report, the diff split, the review's cap and scrub, against a temp bare repo with synthetic commits.
// Fixtures are synthetic (9xx ids).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRules } from '../../guard/classify.ts';
import { addedLines, benchish, GROUPS, RISKY, runF4, scopeReport, splitDiff, WITHHELD } from './f4-review.ts';
import type { RunnerEffects } from '../loop.ts';
import type { WorkshopRun } from '../workshop.ts';

const GLOBS = parseRules(readFileSync(fileURLToPath(new URL('../../protected.txt', import.meta.url)), 'utf8'));
const GIT_ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false'];

test('scopeReport: groups, web only, protected hits from the real protected.txt, each risky pattern counted once a line', () => {
  const files = [
    { path: 'web/src/a.tsx', status: 'M' }, { path: 'web/src/b.tsx', status: 'A' }, { path: 'server/src/x.ts', status: 'M' }, { path: 'evolve/runner/y.ts', status: 'M' },
    { path: 'server/migrations/0099_x.up.sql', status: 'A' }, { path: 'shared/contracts/src/z.ts', status: 'M' }, { path: 'README.md', status: 'M' },
  ];
  const added = [
    "const c = spawn('ls')", 'eval(x)', 'const f = new Function("a")', 'el.innerHTML = s', '<div dangerouslySetInnerHTML={h} />',
    'const apiKey = "abcdef123456"', 'const t = process.env.HOME', 'fetch("https://example.invalid/x")', 'a line with eval( and process.env and https://x.invalid/y',
    'nothing risky here',
  ];
  const r = scopeReport(files, added, GLOBS);
  assert.deepEqual(r.groups, { web: 2, server: 1, evolve: 1, migrations: 1, contracts: 1, other: 1 });
  assert.deepEqual(Object.keys(r.groups), [...GROUPS]);
  assert.equal(r.webOnly, false);
  // server/migrations/** (an added file still hits), evolve/**, shared/contracts is not in protected.txt (only evolve-loop.ts and evolve-steps.ts)
  assert.equal(r.protectedHits, 2);
  assert.deepEqual(r.risky, { spawn: 1, eval: 3, html: 2, secret: 1, env: 2, url: 2 });
  assert.deepEqual(Object.keys(r.risky), Object.keys(RISKY));
  // a line counts once per pattern even when it matches a pattern twice
  assert.equal(scopeReport([], ['eval(a); eval(b)'], GLOBS).risky.eval, 1);
  const web = scopeReport([{ path: 'web/src/a.tsx', status: 'M' }, { path: 'web/docs/x.md', status: 'A' }], [], GLOBS);
  assert.deepEqual([web.webOnly, web.protectedHits], [true, 0]);
  assert.equal(scopeReport([], [], GLOBS).webOnly, false);
  // protected: a modify rule skips a new file; a rename is checked on its old path
  assert.equal(scopeReport([{ path: 'web/scripts/new.mjs', status: 'A' }], [], GLOBS).protectedHits, 0);
  assert.equal(scopeReport([{ path: 'web/other.ts', status: 'R100', oldPath: 'server/src/auth/a.ts' }], [], GLOBS).protectedHits, 1);
});

test('addedLines skips the file headers, not a line that starts with ++', () => {
  const diff = 'diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,3 @@\n keep\n+++ real line\n+plain\n-gone\n';
  assert.deepEqual(addedLines(diff), ['++ real line', 'plain']);
});

test('splitDiff keeps each file whole and splits at the limit; a file over the limit is a part of its own', () => {
  const f = (name: string, size: number) => `diff --git a/${name} b/${name}\n@@ -0,0 +1 @@\n+${'x'.repeat(size)}\n`;
  const a = f('a', 100), b = f('b', 100), c = f('c', 100);
  assert.deepEqual(splitDiff('', 300), []);
  assert.deepEqual(splitDiff(a + b + c, 1000), [a + b + c]);
  assert.deepEqual(splitDiff(a + b + c, a.length * 2), [a + b, c]);
  const big = f('big', 5000);
  assert.deepEqual(splitDiff(a + big + b, 1000), [a, big, b]);
  for (const p of splitDiff(a + b + c + big, a.length * 2)) assert.ok(p.startsWith('diff --git '));
  assert.equal(splitDiff(a + b + c + big, a.length * 2).join(''), a + b + c + big);
  const s = splitDiff(f('p', 200_000) + f('q', 90_000) + f('r', 90_000), 300_000);
  assert.deepEqual(s.map((p) => p.length <= 300_000), [true, true]);
});

// ---- the command, against a temp bare repo ----

const git = (dir: string, ...a: string[]) => execFileSync('git', [...GIT_ID, '-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();

/** an F4 event as step-events answers it (the fake's store): kind, time and summary */
type StoredEvent = { kind: string; at: string; summary: Record<string, unknown> };
function setup(opts: { files?: Record<string, string>; used?: number; baseFiles?: Record<string, string>; modify?: Record<string, string>; judgeTests?: string[]; lockWaitMs?: number;
  /** events already stored before the run (step-events answers them with the run's own) */
  stored?: StoredEvent[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'f4-test-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, 'base.txt'), 'base\n');
  for (const [p, c] of Object.entries(opts.baseFiles ?? {})) { mkdirSync(dirname(join(work, p)), { recursive: true }); writeFileSync(join(work, p), c); }
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'base');
  const base = git(work, 'rev-parse', 'HEAD');
  git(work, 'branch', 'evolve-step901');
  git(work, 'checkout', '-q', '-b', 'evolve/main');
  const files = { ...(opts.modify ?? {}), ...(opts.files ?? {
    'web/src/a.tsx': 'export const a = 1;\n', 'evolve/runner/b.ts': "const e = process.env.X;\n// call eval(x) and spawn('ls') at https://example.invalid/p\n" }) };
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(work, p)), { recursive: true }); writeFileSync(join(work, p), c); }
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'agent change');
  const head = git(work, 'rev-parse', 'HEAD');
  const repo = join(dir, 'repo.git');
  git(dir, 'clone', '-q', '--bare', work, repo);
  const stepsDir = join(dir, 'steps');
  mkdirSync(stepsDir);
  if (opts.used) writeFileSync(join(stepsDir, 'f4-model-calls.jsonl'), Array.from({ length: opts.used }, () => JSON.stringify({ day: '2026-12-10', part: 1 })).join('\n') + '\n');
  const root = join(dir, 'tree');
  mkdirSync(join(root, 'evolve', 'bench'), { recursive: true });
  writeFileSync(join(root, 'evolve', 'bench', 'tasks.json'), JSON.stringify({ tasks: [{ id: 't951', missions: ['M-9951'], judgeTests: opts.judgeTests ?? [], hiddenTests: [] }] }));
  const events: { fn: string; summary: Record<string, unknown>; textMd: string | null }[] = [];
  const stored: StoredEvent[] = [...(opts.stored ?? [])];
  const eventQueries: { number: number; kind?: string; since?: string }[] = [];
  let eventsFail = false;
  const prompts: string[] = [];
  let reply: WorkshopRun = { ok: true, text: '## Critical\nNone. See t951.\n## Important\nNone.\n## Minor\nNone.\n', timedOut: false };
  const fx = {
    missions: {
      async config() { return { steps: true }; },
      async stepState() {
        return { step: { number: 901, state: 'frozen', title: 'T', goal: 'G', designMd: 'The design mentions t951.', designState: 'published', golive: null }, rules: { version: 1, rules: { reviews: { perDay: 3 } }, sha256: 'a'.repeat(64), codePins: {} }, requests: [] };
      },
      async stepEvent(b: { fn: string; summary: Record<string, unknown>; textMd: string | null }) {
        events.push({ fn: b.fn, summary: b.summary, textMd: b.textMd }); stored.push({ kind: b.fn, at: '2026-12-10T12:00:00.000Z', summary: b.summary }); return { ok: true };
      },
      // as the CLI: newest first, by kind and since (at or after); summaries only
      async stepEvents(q: { number: number; kind?: string; since?: string }) {
        eventQueries.push(q);
        if (eventsFail) throw new Error('evolve-missions step-events: failed or refused (exit 1 ["error"])');
        const rows = stored.map((e, i) => ({ id: String(i + 1), kind: e.kind, at: e.at, actor: 'runner', summary: e.summary }))
          .filter((e) => (q.kind === undefined || e.kind === q.kind) && (q.since === undefined || Date.parse(e.at) >= Date.parse(q.since))).reverse().slice(0, 500);
        return { events: rows, firstAt: stored.length ? [...stored].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0].at : null };
      },
    },
    async stepReview(p: string) { prompts.push(p); return reply; },
  } as unknown as RunnerEffects;
  const out: string[] = [], err: string[] = [];
  const deps = { repo, stepsDir, root, now: () => new Date('2026-12-10T12:00:00Z'), ...(opts.lockWaitMs !== undefined ? { lockWaitMs: opts.lockWaitMs } : {}) };
  return {
    dir, base, head, events, prompts, out, err, fx, repo, stepsDir, setReply(r: WorkshopRun) { reply = r; }, eventQueries, failEvents() { eventsFail = true; },
    clearLedger: () => rmSync(join(stepsDir, 'f4-model-calls.jsonl'), { force: true }),
    run: (args: string[]) => runF4(deps, fx, args, (s) => out.push(s), (s) => err.push(s)),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('the default range gives the scope report and one F4 event with aggregates only; no model call without --model', async () => {
  const t = setup();
  try {
    const before = git(t.repo, 'for-each-ref');
    assert.equal(await t.run([]), 0);
    assert.equal(t.events.length, 1);
    const s = t.events[0].summary;
    assert.equal(t.events[0].fn, 'F4');
    assert.deepEqual([s.model, s.files, s.commits, s.web, s.evolve, s.protectedHits, s.webOnly], [false, 2, 1, 1, 1, 1, false]);
    assert.deepEqual([s.risky_spawn, s.risky_eval, s.risky_env, s.risky_url, s.risky_html, s.risky_secret], [1, 1, 1, 1, 0, 0]);
    assert.equal(s.from12, t.base.slice(0, 12));
    assert.match(t.events[0].textMd ?? '', /protected-path hits: 1 \(evolve\/runner\/b\.ts\)/);
    assert.ok(!/eval\(x\)|example\.invalid/.test(t.out.join('\n') + (t.events[0].textMd ?? '')), 'no added line is quoted');
    // the paths touched, grouped, are listed (the controller compares them with its own read)
    assert.match(t.out.join('\n'), /### web \(1\)\n- A web\/src\/a\.tsx\n/);
    assert.match(t.events[0].textMd ?? '', /### evolve \(1\)\n- A evolve\/runner\/b\.ts\n/);
    assert.deepEqual(t.prompts, []);
    assert.equal(git(t.repo, 'for-each-ref'), before, 'no ref changed');
  } finally { t.done(); }
});

test('an explicit range works; a web-only change is web only; an empty range is zeros', async () => {
  const t = setup({ files: { 'web/src/a.tsx': 'x\n' } });
  try {
    assert.equal(await t.run(['--from', t.base, '--to', t.head]), 0);
    assert.deepEqual([t.events[0].summary.webOnly, t.events[0].summary.protectedHits], [true, 0]);
    assert.equal(await t.run(['--from', t.head, '--to', t.head]), 0);
    assert.deepEqual([t.events[1].summary.files, t.events[1].summary.webOnly], [0, false]);
    assert.equal(await t.run(['--from', t.head, '--to', t.head, '--model']), 0);
    assert.deepEqual(t.prompts, [], 'nothing to review: no call');
  } finally { t.done(); }
});

test('non-hex, short or lone --from / --to and unknown arguments exit 2 before anything is read or written', async () => {
  const t = setup();
  try {
    for (const a of [['--from', 'xyz', '--to', t.head], ['--from', t.base.slice(0, 12), '--to', t.head], ['--from', t.base], ['--to', t.head], ['--from', t.base.toUpperCase(), '--to', t.head],
      ['--from'], ['--other'], ['--model', '--model'], ['--from', t.base, '--from', t.base, '--to', t.head]]) {
      assert.equal(await t.run(a), 2, a.join(' '));
    }
    assert.deepEqual(t.events, []);
    // a sha that is not in the repo is a refusal (1)
    assert.equal(await t.run(['--from', 'a'.repeat(40), '--to', t.head]), 1);
  } finally { t.done(); }
});

test('--model: one call with the template, the design and the diff; the review is scrubbed (a 9xx id is gone) before the event and the output', async () => {
  const t = setup();
  try {
    assert.equal(await t.run(['--model']), 0);
    assert.equal(t.prompts.length, 1);
    assert.match(t.prompts[0], /correctness/i);
    assert.match(t.prompts[0], /part 1 of 1/);
    assert.match(t.prompts[0], /diff --git a\/web\/src\/a\.tsx/);
    assert.ok(!/t951/.test(t.prompts[0]), 'the design reaches the model scrubbed');
    assert.match(t.prompts[0], /The design mentions \[task\]\./);
    assert.equal(t.events.length, 2);
    assert.equal(t.events[1].summary.model, true);
    assert.ok(!/t951/.test(t.events[1].textMd ?? '') && /\[task\]/.test(t.events[1].textMd ?? ''));
    assert.ok(!/t951/.test(t.out.join('\n')));
    const lines = readFileSync(join(t.stepsDir, 'f4-model-calls.jsonl'), 'utf8').trim().split('\n');
    assert.deepEqual(lines.map((l) => JSON.parse(l)).map((l) => [l.kind, l.part, l.parts]), [['call', 1, 1], ['ok', 1, 1]]);
  } finally { t.done(); }
});

test('a fourth model review in a UTC day is refused with an event and no call; an earlier day does not count', async () => {
  const t = setup({ used: 3 });
  try {
    assert.equal(await t.run(['--model']), 1);
    assert.deepEqual(t.prompts, []);
    const last = t.events.at(-1)!;
    assert.deepEqual([last.fn, last.summary.model, last.summary.refused, last.summary.used, last.summary.limit], ['F4', false, 'perDay', 3, 3]);
    assert.match(t.err.join('\n'), /at most 3 a UTC day/);
  } finally { t.done(); }
  const u = setup();
  try {
    writeFileSync(join(u.stepsDir, 'f4-model-calls.jsonl'), `${JSON.stringify({ day: '2026-12-09', part: 1 })}\n`.repeat(5));
    assert.equal(await u.run(['--model']), 0);
    assert.equal(u.prompts.length, 1);
  } finally { u.done(); }
});

test('the day\'s model-review cap also counts the F4 model events of the UTC day (step-events): the ledger is only a second floor', async () => {
  const today = (h: string, summary: Record<string, unknown>) => ({ kind: 'F4', at: `2026-12-10T${h}:00:00.000Z`, summary });
  // three model calls recorded as events today (one failed), the ledger empty (lost): the fourth is refused, no call; a scope event, an F4 event of
  // yesterday and an event of another kind do not count
  const t = setup({ stored: [today('01', { model: true, ok: true, part: 1 }), today('02', { model: true, ok: false, timedOut: true }), today('03', { model: true, ok: true, part: 1 }),
    today('04', { model: false, commits: 1 }), { kind: 'F4', at: '2026-12-09T23:00:00.000Z', summary: { model: true, ok: true } }, { kind: 'F5', at: '2026-12-10T05:00:00.000Z', summary: { model: true } }] });
  try {
    assert.equal(await t.run(['--model']), 1);
    assert.deepEqual(t.prompts, []);
    const last = t.events.at(-1)!;
    assert.deepEqual([last.summary.model, last.summary.refused, last.summary.used, last.summary.limit], [false, 'perDay', 3, 3]);
    assert.deepEqual(t.eventQueries.at(-1), { number: 901, kind: 'F4', since: '2026-12-10T00:00:00.000Z' }, 'today\'s F4 events, from 00:00 UTC');
  } finally { t.done(); }
  // two model events today, an empty ledger: one call is left; it is made, and once the ledger is lost its event still counts
  const u = setup({ stored: [today('01', { model: true, ok: true, part: 1 }), today('02', { model: true, ok: true, part: 1 })] });
  try {
    assert.equal(await u.run(['--model']), 0);
    assert.equal(u.prompts.length, 1);
    u.clearLedger();
    assert.equal(await u.run(['--model']), 1, 'three model events today: refused although the ledger is empty');
    assert.equal(u.prompts.length, 1);
    assert.deepEqual([u.events.at(-1)!.summary.refused, u.events.at(-1)!.summary.used], ['perDay', 3]);
  } finally { u.done(); }
  // the ledger above the events (a call whose event was never stored) still counts: max of both
  const v = setup({ used: 3, stored: [today('01', { model: true, ok: true, part: 1 })] });
  try {
    assert.equal(await v.run(['--model']), 1);
    assert.equal(v.events.at(-1)!.summary.used, 3);
  } finally { v.done(); }
});

test('the cap fails closed: when step-events fails, a model review is refused (exit 1, no call); a run without --model never reads it', async () => {
  const t = setup();
  try {
    t.failEvents();
    assert.equal(await t.run([]), 0, 'the scope report alone needs no count');
    assert.equal(t.eventQueries.length, 0);
    assert.equal(await t.run(['--model']), 1);
    assert.deepEqual(t.prompts, []);
    assert.match(t.err.join('\n'), /model reviews of today cannot be counted/);
    assert.ok(!existsSync(join(t.stepsDir, 'f4-model-calls.jsonl')), 'nothing charged');
  } finally { t.done(); }
});

test('review M2: a full step-events answer (500 rows: older rows of the day may be missing) counts as unreadable: a model review is refused', async () => {
  const many = Array.from({ length: 500 }, () => ({ kind: 'F4', at: '2026-12-10T01:00:00.000Z', summary: { model: false, parts: 1 } as Record<string, unknown> }));
  const t = setup({ stored: many });
  try {
    assert.equal(await t.run(['--model']), 1);
    assert.deepEqual(t.prompts, []);
    assert.match(t.err.join('\n'), /model reviews of today cannot be counted/);
  } finally { t.done(); }
  // a day with fewer rows than the cap (its own scope event included) is a whole answer
  const u = setup({ stored: many.slice(10) });
  try {
    assert.equal(await u.run(['--model']), 0, u.err.join('\n'));
    assert.equal(u.prompts.length, 1);
  } finally { u.done(); }
});

test('a failed review call is counted, leaves an event and exits 1 without quoting the error', async () => {
  const t = setup();
  try {
    t.setReply({ ok: false, text: '', timedOut: true, error: 'secret detail t951' });
    assert.equal(await t.run(['--model']), 1);
    assert.deepEqual([t.events.at(-1)!.summary.model, t.events.at(-1)!.summary.ok, t.events.at(-1)!.summary.timedOut], [true, false, true]);
    assert.ok(!/t951|secret detail/.test(t.err.join('\n')));
    assert.equal(readFileSync(join(t.stepsDir, 'f4-model-calls.jsonl'), 'utf8').trim().split('\n').length, 1);
  } finally { t.done(); }
});

test('with one review left and two parts, a usage line names the part count (no call, no event); --part then works', async () => {
  const big = (c: string) => `${c.repeat(140_000)}\n`;
  const t = setup({ files: { 'web/src/p.txt': big('p'), 'web/src/q.txt': big('q'), 'web/src/r.txt': big('r') }, used: 2 });
  try {
    const n = t.events.length;
    assert.equal(await t.run(['--model']), 2);
    assert.match(t.err.join('\n'), /the diff has 2 parts and 1 model review left today: review one part with --part <1\.\.2>/);
    assert.deepEqual([t.prompts.length, t.events.length], [0, n + 1], 'only the scope event');
    assert.equal(await t.run(['--model', '--part', '2']), 0);
    assert.equal(t.prompts.length, 1);
  } finally { t.done(); }
});

test('a diff over the limit goes in several parts, one call each, and the cap counts the parts', async () => {
  const big = (c: string) => `${c.repeat(140_000)}\n`;
  const t = setup({ files: { 'web/src/p.txt': big('p'), 'web/src/q.txt': big('q'), 'web/src/r.txt': big('r') } });
  try {
    assert.equal(await t.run(['--model']), 0);
    assert.equal(t.prompts.length, 2, 'three 140k files make two parts');
    assert.match(t.prompts[1], /part 2 of 2/);
    assert.equal(await t.run(['--model']), 0, 'both parts were reviewed: nothing is left to charge');
    assert.equal(t.prompts.length, 2);
  } finally { t.done(); }
});

test('without the step reviewer or without steps the command stops with a fixed text', async () => {
  const t = setup();
  try {
    delete (t.fx as { stepReview?: unknown }).stepReview;
    assert.equal(await t.run(['--model']), 1);
    assert.match(t.err.join('\n'), /no step reviewer/);
  } finally { t.done(); }
});

test('the template is installed next to the module', () => {
  assert.ok(existsSync(new URL('./review-prompt.md', import.meta.url)));
});

test('a benchmark file\'s diff is withheld from the model but still counted in the scope report', async () => {
  const t = setup({ files: { 'evolve/bench/tasks-v9.json': '{"tasks":[{"id":"t951","request":"secret task text"}]}\n', 'web/src/a.tsx': 'export const a = 1;\n' } });
  try {
    assert.equal(await t.run(['--model']), 0);
    assert.equal(t.events[0].summary.files, 2);
    assert.equal(t.events[0].summary.protectedHits, 1);
    assert.ok(!/secret task text|t951"/.test(t.prompts[0]));
    assert.ok(t.prompts[0].includes(`diff --git a/evolve/bench/tasks-v9.json b/evolve/bench/tasks-v9.json\n${WITHHELD}\n`));
    assert.match(t.prompts[0], /diff --git a\/web\/src\/a\.tsx/);
  } finally { t.done(); }
});

const sectionOf = (prompt: string, path: string): string => prompt.split(/^(?=diff --git )/m).filter((c) => c.startsWith(`diff --git a/${path} `)).join('');

test('C1: bench paths (quoted, copied, moved), a file holding a fixture id, and a forbidden path are withheld; a clean file is sent; the others are counted', async () => {
  const bench = '{"tasks":[{"id":"t951","request":"some task text that is long enough to pair as a copy"}]}\n'.repeat(5);
  const t = setup({ files: {
    'evolve/bench/tasks-v9.json': bench, 'evolve/bench/we"ird.json': 'quoted path content\n'.repeat(5),
    'web/src/leak.ts': 'export const id = "t951";\n', 'web/src/clean.ts': 'export const ok = 1;\n',
  } });
  try {
    assert.equal(await t.run(['--model']), 0);
    const p = t.prompts[0];
    assert.ok(!/t951|some task text|quoted path content/.test(p), 'no task data reaches the model');
    assert.ok(p.includes('+export const ok = 1;'), 'a clean file is sent');
    assert.ok(p.includes(`diff --git a/web/src/leak.ts b/web/src/leak.ts\n${WITHHELD}\n`));
    assert.ok(p.includes(`diff --git a/evolve/bench/tasks-v9.json b/evolve/bench/tasks-v9.json\n${WITHHELD}\n`));
    assert.equal(t.events[1].summary.withheld, 3);
    assert.equal(t.events[0].summary.files, 4, 'the scope report counts them all');
  } finally { t.done(); }
});

test('C1: a bench file moved to one path and copied to another is withheld in both its new places', async () => {
  const body = Array.from({ length: 40 }, (_, i) => `{"line": ${i}, "text": "benchmark content line number ${i}"}`).join('\n') + '\n';
  const dir = mkdtempSync(join(tmpdir(), 'f4-mv-'));
  try {
    const work = join(dir, 'w');
    mkdirSync(join(work, 'evolve', 'bench'), { recursive: true });
    writeFileSync(join(work, 'evolve', 'bench', 'reserve.json'), body);
    git(work, 'init', '-q', '-b', 'main'); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'b');
    git(work, 'branch', 'evolve-step901'); git(work, 'checkout', '-q', '-b', 'evolve/main');
    mkdirSync(join(work, 'web', 'src'), { recursive: true });
    git(work, 'mv', 'evolve/bench/reserve.json', 'web/src/moved.json');
    writeFileSync(join(work, 'web', 'src', 'copied.json'), body);
    git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'm');
    const repo = join(dir, 'r.git');
    git(dir, 'clone', '-q', '--bare', work, repo);
    const u = setup();
    try {
      const o: string[] = [], e: string[] = [], prompts: string[] = [];
      const fx = { ...u.fx, stepReview: async (p: string) => { prompts.push(p); return { ok: true, text: 'x', timedOut: false }; } } as unknown as RunnerEffects;
      const code = await runF4({ repo, stepsDir: u.stepsDir, root: join(u.dir, 'tree'), now: () => new Date('2026-12-10T12:00:00Z') }, fx, ['--model'], (x) => o.push(x), (x) => e.push(x));
      assert.equal(code, 0, e.join('\n'));
      assert.ok(!/benchmark content line/.test(prompts[0]));
      assert.ok(prompts[0].includes(WITHHELD));
    } finally { u.done(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('I1: webOnly is false for a file moved into web/ from another group (and for a copy)', () => {
  const r = scopeReport([{ path: 'web/x.ts', status: 'R100', oldPath: 'server/src/x.ts' }], [], GLOBS);
  assert.deepEqual([r.webOnly, r.groups.web], [false, 1]);
  assert.equal(scopeReport([{ path: 'web/y.ts', status: 'C90', oldPath: 'evolve/y.ts' }], [], GLOBS).webOnly, false);
  assert.equal(scopeReport([{ path: 'web/y.ts', status: 'R100', oldPath: 'web/z.ts' }], [], GLOBS).webOnly, true);
});

test('I2: a repository .gitattributes with `* -diff` cannot hide content from the scan or the model', async () => {
  const t = setup({ files: { '.gitattributes': '* -diff\n', 'web/src/a.tsx': "const e = process.env.X; eval(y);\n" } });
  try {
    assert.equal(await t.run(['--model']), 0);
    assert.deepEqual([t.events[0].summary.risky_env, t.events[0].summary.risky_eval], [1, 1]);
    assert.ok(t.prompts[0].includes('+const e = process.env.X; eval(y);'));
  } finally { t.done(); }
});

test('I3: --part reviews one part; a part already reviewed for the range today is skipped and not charged; a part number too high is usage', async () => {
  const big = (c: string) => `${c.repeat(140_000)}\n`;
  const t = setup({ files: { 'web/src/p.txt': big('p'), 'web/src/q.txt': big('q'), 'web/src/r.txt': big('r') } });
  try {
    assert.equal(await t.run(['--model', '--part', '2']), 0);
    assert.equal(t.prompts.length, 1);
    assert.match(t.prompts[0], /part 2 of 2/);
    assert.equal(await t.run(['--model', '--part', '2']), 0, 'again: skipped');
    assert.equal(t.prompts.length, 1);
    assert.match(t.out.join('\n'), /part 2 of 2 was already reviewed today for this range; skipped, not counted/);
    assert.equal(await t.run(['--model']), 0, 'the rest of the range: part 1 only');
    assert.equal(t.prompts.length, 2);
    assert.match(t.prompts[1], /part 1 of 2/);
    const lines = readFileSync(join(t.stepsDir, 'f4-model-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.filter((l) => l.kind === 'call').length, 2, 'two charged calls for three attempts');
    assert.equal(await t.run(['--model', '--part', '3']), 2);
    assert.equal(await t.run(['--model', '--part', '0']), 2);
    assert.equal(await t.run(['--part', '1']), 2, '--part needs --model');
  } finally { t.done(); }
});

test('M1 M3: perDay above 3 is clamped; a garbled ledger line counts as used; a stale lock is cleared and a fresh one refuses', async () => {
  const t = setup({ used: 2 });
  try {
    const st = (t.fx.missions as unknown as { stepState: () => Promise<{ rules: { rules: { reviews: { perDay: number } } } }> });
    const orig = st.stepState;
    st.stepState = async () => { const s = await orig() as { rules: { rules: { reviews: { perDay: number } } } }; s.rules.rules.reviews.perDay = 10; return s; };
    appendFileSync(join(t.stepsDir, 'f4-model-calls.jsonl'), 'not json\n');
    assert.equal(await t.run(['--model']), 1, '2 calls + 1 garbled = 3 used; the cap is 3 even with perDay 10');
    assert.deepEqual(t.prompts, []);
    assert.equal(t.events.at(-1)!.summary.limit, 3);
  } finally { t.done(); }
  const u = setup();
  try {
    writeFileSync(join(u.stepsDir, 'f4-model-calls.jsonl.lock'), '');
    const old = new Date(Date.now() - 120_000);
    utimesSync(join(u.stepsDir, 'f4-model-calls.jsonl.lock'), old, old);
    assert.equal(await u.run(['--model']), 0, 'a stale lock is removed');
    assert.ok(!existsSync(join(u.stepsDir, 'f4-model-calls.jsonl.lock')), 'the lock is released');
  } finally { u.done(); }
});

test('M2 M4 M5: a throw from the reviewer leaves a failed event; a cut part is flagged; the review is normalized before the scrub', async () => {
  const t = setup();
  try {
    (t.fx as { stepReview: unknown }).stepReview = async () => { throw new Error('docker said t951'); };
    assert.equal(await t.run(['--model']), 1);
    const e = t.events.at(-1)!;
    assert.deepEqual([e.summary.model, e.summary.ok, e.summary.threw], [true, false, true]);
    assert.ok(!/t951|docker said/.test(t.err.join('\n')));
    assert.equal(readFileSync(join(t.stepsDir, 'f4-model-calls.jsonl'), 'utf8').trim().split('\n').length, 1, 'the call was charged');
  } finally { t.done(); }
  const u = setup({ files: { 'web/src/huge.txt': `${'h'.repeat(310_000)}\n` } });
  try {
    u.setReply({ ok: true, text: 't9\u200b51 and \uff54951 appear', timedOut: false });
    assert.equal(await u.run(['--model']), 0);
    assert.equal(u.events[1].summary.cut, true);
    assert.ok(!/t9\u200b51|t951|\uff54951/.test(u.events[1].textMd ?? ''), 'a split or fullwidth id is gone');
  } finally { u.done(); }
});

test('N1: a copy of a file modified in the range is an added file (as the Guard sees it): its risky lines are counted', async () => {
  const spawns = Array.from({ length: 30 }, (_, i) => `run${i}(); spawn('x${i}');`).join('\n') + '\n';
  const t = setup({ baseFiles: { 'server/src/s.ts': spawns }, modify: { 'server/src/s.ts': spawns + '// one more line\n' }, files: { 'web/src/c.ts': spawns } });
  try {
    assert.equal(await t.run(['--model']), 0);
    assert.equal(t.events[0].summary.risky_spawn, 30);
    assert.match(t.events[0].textMd ?? '', /- A web\/src\/c\.ts/);
    assert.ok(t.prompts[0].includes("+run3(); spawn('x3');"), 'the copy shows its full content to the reviewer');
  } finally { t.done(); }
});

test('N3: a forbidden test path written with a zero-width or a fullwidth character is not readable in the prompt', async () => {
  const t = setup({ judgeTests: ['web/scripts/api-c951.mjs'], files: { 'web/scripts/api-c9\u200b51.mjs': 'x\n', 'web/scripts/\uff41\uff50\uff49-c951.mjs': 'y\n', 'web/src/ok.ts': 'z\n' } });
  try {
    assert.equal(await t.run(['--model']), 0);
    const n = t.prompts[0].normalize('NFKC').replace(/[\u200b]/g, '');
    assert.ok(!/api-c951|c9\u200b51|c951/.test(t.prompts[0] + n), 'no readable test path');
    assert.equal(t.events[1].summary.withheld, 2);
  } finally { t.done(); }
});

test('residual a: an id-less benchmark file copied unchanged outside evolve/bench is withheld by its blob', async () => {
  const body = Array.from({ length: 30 }, (_, i) => `calibration value ${i} is 0.${i}`).join('\n') + '\n';
  const t = setup({ baseFiles: { 'evolve/bench/calibration.json': body }, files: { 'web/src/copy.txt': body, 'web/src/ok.txt': 'fine\n' } });
  try {
    assert.equal(await t.run(['--model']), 0);
    assert.ok(!/calibration value/.test(t.prompts[0]));
    assert.equal(t.events[1].summary.withheld, 1);
    assert.ok(t.prompts[0].includes('+fine'));
  } finally { t.done(); }
});

test('N5: a path that is or holds the benchmark directory counts as a benchmark path (also written with a zero-width character)', () => {
  for (const q of ['evolve/bench', 'evolve', 'evolve/bench/a.json', 'evolve/be\u200bnch/a.json']) assert.ok(benchish(q), q);
  for (const q of ['evolve/benchmark', 'evolve/runner/a.ts', 'web/evolve/bench', 'evolve2']) assert.ok(!benchish(q), q);
});

test('N2 N4: a fresh lock refuses with refused:lock and is left alone; a stale lock under a fresh take-over guard is not removed', async () => {
  const t = setup({ lockWaitMs: 150 });
  try {
    const lock = join(t.stepsDir, 'f4-model-calls.jsonl.lock');
    writeFileSync(lock, '');
    assert.equal(await t.run(['--model']), 1);
    assert.deepEqual(t.prompts, []);
    assert.equal(t.events.at(-1)!.summary.refused, 'lock');
    assert.ok(existsSync(lock), 'another run\'s fresh lock stays');
    const old = new Date(Date.now() - 120_000);
    utimesSync(lock, old, old);
    writeFileSync(`${lock}.take`, '');
    assert.equal(await t.run(['--model']), 1, 'another taker holds the guard: this run waits and refuses');
    assert.ok(existsSync(lock), 'the stale lock is not removed without the guard');
    rmSync(`${lock}.take`);
    assert.equal(await t.run(['--model']), 0, 'now the take-over works');
    assert.ok(!existsSync(lock) && !existsSync(`${lock}.take`));
  } finally { t.done(); }
});

test('N6: a part reviewed today is skipped only for the same content (a changed part is charged again)', async () => {
  const t = setup();
  try {
    assert.equal(await t.run(['--model']), 0);
    const f = join(t.stepsDir, 'f4-model-calls.jsonl');
    writeFileSync(f, readFileSync(f, 'utf8').replace(/"h":"[0-9a-f]+"}\n(?=$)/, '"h":"0000000000000000"}\n'));
    assert.equal(await t.run(['--model']), 0);
    assert.equal(t.prompts.length, 2, 'the ok line was for other content: reviewed again');
  } finally { t.done(); }
});

test('--part above the part count exits 2 before any event is written', async () => {
  const t = setup();
  try {
    assert.equal(await t.run(['--model', '--part', '5']), 2);
    assert.deepEqual(t.events, []);
    assert.deepEqual(t.prompts, []);
  } finally { t.done(); }
});
