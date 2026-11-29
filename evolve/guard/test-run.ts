// `axion-guard test <ref> [--scripts a.mjs,b.mjs] [--server-tests server/test/x.test.ts,...]` (step 4, Task 2): runs chosen
// test files on one commit in the Guard's checks image, read-only. The runner uses it for the proof check (a new test must
// fail on the base tree and pass on the candidate) and for judging benchmark tasks.
//
//   under the Guard lock (exit 4 when held): resolve <ref> → sha; history `test` start; build (the deploy's build()); the
//   checks image runs run-checks.sh with AXION_CHECKS_MODE=scripts (only the listed files, each on its own); history `test`
//   end with `results: [{file, kind, pass, seconds}]` keyed by repo path (web/scripts/x.mjs, server/test/y.test.ts); one
//   JSON line on stdout {sha, results, ok} (ok = every file passed). Exit 0 when it ran (whatever passed), 1 on an error.
//
// It never records an `outcome`, never writes state.json, never touches the slots, the front or evolve/main. Every history
// line it writes has step `test` (the scorecard and the runner's signals read `checks` lines: a test run is never one).
// An error (no summary.json, a container that did not finish, a listed file missing from the tree, a file without a
// result) is exit 1 with `ok:false` on the end event and no `results`: an infrastructure failure must never look like a
// failing test (the proof check reads "fails on the base" as proof). A server file that does not compile (vitest cannot
// load it) is a result: pass false.

import type { HistoryEntry } from './deploy.ts';
import { E2E_SCRIPT_NAME_RE } from './e2e-scripts.ts';

/** a server test file, as a repo path; also no `..`, no `//`, no `/./` (pinned against run-checks.sh by test-run.test.ts) */
export const SERVER_TEST_RE = /^server\/test\/[A-Za-z0-9_./-]+\.test\.ts$/;
/** at most this many files of each kind in one run */
export const MAX_TEST_FILES = 100;

export const isServerTestPath = (p: string): boolean => SERVER_TEST_RE.test(p) && !p.includes('..') && !p.includes('//') && !p.includes('/./');

export type TestKind = 'script' | 'server';
export type TestFileResult = { file: string; kind: TestKind; pass: boolean; seconds: number };
/** `scripts`: plain names (web/scripts/<name>); `serverTests`: repo paths */
export type TestFiles = { scripts: string[]; serverTests: string[] };

/** Problems with a file list (empty when it may reach a command line). */
export function testFilesProblems(t: TestFiles): string[] {
  const p: string[] = [];
  const badS = t.scripts.filter((s) => !E2E_SCRIPT_NAME_RE.test(s));
  if (badS.length) p.push(`browser script name refused: ${badS.map((s) => JSON.stringify(s)).join(', ')} (a plain name in web/scripts/ matching ${E2E_SCRIPT_NAME_RE.source})`);
  const badT = t.serverTests.filter((s) => !isServerTestPath(s));
  if (badT.length) p.push(`server test path refused: ${badT.map((s) => JSON.stringify(s)).join(', ')} (must match ${SERVER_TEST_RE.source}, no .. // /./)`);
  for (const [k, l] of [['--scripts', t.scripts], ['--server-tests', t.serverTests]] as const) {
    if (new Set(l).size !== l.length) p.push(`${k} names a file twice`);
    if (l.length > MAX_TEST_FILES) p.push(`${k} names ${l.length} files (at most ${MAX_TEST_FILES})`);
  }
  if (t.scripts.length + t.serverTests.length === 0) p.push('names no test file (give --scripts and/or --server-tests)');
  return p;
}

/** the repo path of a browser script name */
export const scriptPath = (name: string): string => `web/scripts/${name}`;

/**
 * The per-file results from run-checks.sh's scripts-mode summary.json (`tests: {<repo path>: {exit, seconds, reported?}}`,
 * `missing`, `badNames`), in request order (scripts, then server tests). Throws (an error, not a failing test) when the
 * summary is not a scripts-mode one, a file is missing from the tree or refused, or a requested file has no result.
 */
export function resultsFromSummary(summary: unknown, t: TestFiles): TestFileResult[] {
  const s = (typeof summary === 'object' && summary !== null ? summary : {}) as Record<string, unknown>;
  if (s.mode !== 'scripts') throw new Error(`the checks did not run in scripts mode (summary.json mode ${JSON.stringify(s.mode)})`);
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const missing = list(s.missing);
  if (missing.length) throw new Error(`not in the commit's tree: ${missing.join(' ')}`);
  const bad = list(s.badNames);
  if (bad.length) throw new Error(`refused by run-checks.sh: ${bad.join(' ')}`);
  const tests = (typeof s.tests === 'object' && s.tests !== null ? s.tests : {}) as Record<string, unknown>;
  const want: [string, TestKind][] = [...t.scripts.map((n) => [scriptPath(n), 'script'] as [string, TestKind]),
    ...t.serverTests.map((p) => [p, 'server'] as [string, TestKind])];
  return want.map(([file, kind]) => {
    const r = tests[file] as { exit?: unknown; seconds?: unknown; reported?: unknown } | undefined;
    if (!r || !Number.isInteger(r.exit) || r.reported === false) throw new Error(`no result for ${file} (the checks did not report it)`);
    const seconds = typeof r.seconds === 'number' && Number.isFinite(r.seconds) && r.seconds >= 0 ? r.seconds : 0;
    return { file, kind, pass: r.exit === 0, seconds };
  });
}

export type TestEffects = {
  resolve(ref: string): Promise<string>;
  build(sha: string): Promise<string>;
  /** scripts-mode checks of the built image; removes the checks and the app image it ran (P2) */
  testChecks(image: string, t: TestFiles): Promise<{ results: TestFileResult[] }>;
  record(entry: HistoryEntry): Promise<void>;
};

export type TestOutput = { sha: string; results: TestFileResult[]; ok: boolean };

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const tail = (s: string, n = 600) => (s.length > n ? `…${s.slice(-n)}` : s);

/** Call under the Guard lock. Throws on an error, after the `test` end event (ok:false) when the run had started. */
export async function runTest(fx: TestEffects, ref: string, t: TestFiles): Promise<TestOutput> {
  const problems = testFilesProblems(t);
  if (problems.length) throw new Error(problems.join('; '));
  const sha = await fx.resolve(ref);
  const files = [...t.scripts.map(scriptPath), ...t.serverTests];
  const at = () => new Date().toISOString();
  await fx.record({ at: at(), sha, step: 'test', event: 'start', detail: `${ref}: ${files.join(' ')}` });
  let results: TestFileResult[];
  try {
    const image = await fx.build(sha);
    ({ results } = await fx.testChecks(image, t));
  } catch (e) {
    try { await fx.record({ at: at(), sha, step: 'test', event: 'end', ok: false, detail: tail(msg(e)) }); } catch { /* the throw carries it */ }
    throw e;
  }
  const passed = results.filter((r) => r.pass).length;
  await fx.record({ at: at(), sha, step: 'test', event: 'end', ok: true, detail: `${passed} of ${results.length} files passed`, results });
  return { sha, results, ok: passed === results.length };
}
