// `axion-guard test <ref> [--scripts a.mjs,b.mjs] [--server-tests server/test/x.test.ts,...] [--approve <sha> --approve-base <sha>]`
// (step 4, Task 2): runs chosen test files on one commit in the Guard's checks image, read-only. The runner uses it for the
// proof check (a new test must fail on the base tree and pass on the candidate) and for judging benchmark tasks.
//
//   under the Guard lock (exit 4 when held): resolve <ref> → sha; history `test` start; classify (S4-R25: the diff from the
//   live commit, evolve/main, to sha against the Guard's installed protected.txt, as a deploy does); build (the deploy's
//   build()); the checks image runs run-checks.sh with AXION_CHECKS_MODE=scripts (only the listed files, each on its own);
//   history `test` end with `results: [{file, kind, pass, seconds}]` keyed by repo path (web/scripts/x.mjs,
//   server/test/y.test.ts); one JSON line on stdout {sha, results, ok} (ok = every file passed). Exit 0 when it ran
//   (whatever passed), 1 on an error, 3 refused (protected paths, no matching approval), 4 busy.
//
// S4-R25: a protected hit is refused before any build (candidate code never runs in the checks image without the owner's
// approval): end event {ok:false, outcome:'needs_owner', hits, base: <live sha>, detail}, exit 3. The exception is an
// approval bound to exactly this commit on exactly this live commit (`--approve <sha> --approve-base <live sha>`, the
// deploy's rule; both flags are required together here, so the base is never filled in silently).
// S4-R32 (amends S4-R25(a)): only a protected path that is added, modified, copied or renamed TO (status A, M, C, the new side
// of R; any other letter fails closed) is refused; a deletion of a protected path, the old side of a rename included, is
// allowed in `test` (it cannot make a build stage run agent-chosen code, and `test` never deploys).
// S4-R27: when the docker build of the commit's app or checks image fails (build() throws an ImageBuildError), the end
// event carries {ok:false, failedStep:'build', reason, detail}. Any other build() failure is the Guard's own preparation
// (.dockerignore, info/attributes, git ls-tree/archive, tar, the lockfile stages, the worker user): failedStep 'prepare'.
// Other errors carry their own failedStep (classify, checks) or none.
//
// It never writes an `event:'outcome'` line (the `outcome` field appears only on the needs_owner refusal's end event; every
// history reader that counts outcomes filters on event 'outcome'), never writes state.json, never touches the slots, the
// front or evolve/main. Every history line it writes has step `test` (the scorecard and the runner's signals read `checks`
// lines: a test run is never one). An error (no summary.json, a container that did not finish, a listed file missing from
// the tree, a file without a result) is exit 1 with `ok:false` on the end event and no `results`: an infrastructure failure
// must never look like a failing test (the proof check reads "fails on the base" as proof). A server file that does not
// compile (vitest cannot load it) is a result: pass false.

import type { HistoryEntry } from './deploy.ts';
import { E2E_SCRIPT_NAME_RE } from './e2e-scripts.ts';
import { classify } from './classify.ts';
import type { Change } from './deploy.ts';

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
  /** the live commit (evolve/main) */
  liveSha(): Promise<string>;
  /** changed paths from `base` to `sha` (the deploy's diff) */
  diff(base: string, sha: string): Promise<Change[]>;
  build(sha: string): Promise<string>;
  /** scripts-mode checks of the built image; removes the checks and the app image it ran (P2) */
  testChecks(image: string, t: TestFiles): Promise<{ results: TestFileResult[] }>;
  record(entry: HistoryEntry): Promise<void>;
};

export type TestOptions = {
  /** protected-path rules, parsed from the Guard's own installed protected.txt (never the candidate's) */
  rules: string[];
  /** the owner's approval: counts only when sha === the resolved commit AND base === the live commit (S4-R25) */
  approve?: { sha: string; base: string };
};

export type TestOutput = { sha: string; results: TestFileResult[]; ok: boolean };
/** S4-R25: refused before any build; the CLI exits 3 */
export type TestRefusal = { sha: string; needsOwner: true; hits: string[]; base: string; reason: string };

export type TestFailedStep = 'classify' | 'prepare' | 'build' | 'checks';

/** an error after the start event: `failedStep` is the phase that threw (S4-R27: 'build' only for an ImageBuildError) */
export class TestFailed extends Error {
  readonly failedStep: TestFailedStep;
  constructor(failedStep: TestFailedStep, message: string) { super(message); this.failedStep = failedStep; }
}

/**
 * S4-R27: build() throws this (and only this) when the docker build of the commit's app image or checks image failed: the
 * commit's own fault. Every other build() failure is the Guard's preparation (failedStep 'prepare').
 */
export class ImageBuildError extends Error {
  readonly image: 'app' | 'checks';
  constructor(image: 'app' | 'checks', message: string) { super(message); this.image = image; }
}

/**
 * S4-R32: the changes `test` classifies: deletions are dropped, a rename keeps only its new side (status R, so a `modify:`
 * rule still matches it: fail closed); A, M, C and any other letter are kept as they are.
 */
export function testChanges(changes: Change[]): Change[] {
  return changes.filter((c) => c.status !== 'D').map((c) => (c.status === 'R' ? { path: c.path, status: 'R' as const } : c));
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const tail = (s: string, n = 600) => (s.length > n ? `…${s.slice(-n)}` : s);
const head = (s: string, n = 600) => (s.length > n ? `${s.slice(0, n)}…` : s);
const SHA_RE = /^[0-9a-f]{40}$/;

/**
 * Call under the Guard lock. Returns the results, or a refusal (protected paths without a matching approval; nothing was
 * built). Throws on an error: a TestFailed (with its failedStep) after the `test` end event (ok:false) when the run had started.
 */
export async function runTest(fx: TestEffects, ref: string, t: TestFiles, o: TestOptions): Promise<TestOutput | TestRefusal> {
  const problems = testFilesProblems(t);
  if (problems.length) throw new Error(problems.join('; '));
  if (!Array.isArray(o.rules) || !o.rules.every((r) => typeof r === 'string')) throw new Error('rules must be a list of strings');
  if (o.approve && (!SHA_RE.test(o.approve.sha) || !SHA_RE.test(o.approve.base))) throw new Error('the approval needs two full 40-char lowercase shas');
  const sha = await fx.resolve(ref);
  const files = [...t.scripts.map(scriptPath), ...t.serverTests];
  const at = () => new Date().toISOString();
  await fx.record({ at: at(), sha, step: 'test', event: 'start', detail: `${ref}: ${files.join(' ')}` });
  let phase: TestFailedStep = 'classify';
  let results: TestFileResult[];
  try {
    // S4-R25: the same rule as the deploy's classify step: the live commit to this one, against the installed rules
    const live = await fx.liveSha();
    if (!SHA_RE.test(live)) throw new Error(`liveSha() returned ${JSON.stringify(live)}, not a full commit sha`);
    const { hits } = classify(testChanges(await fx.diff(live, sha)), o.rules);
    const approved = o.approve !== undefined && o.approve.sha === sha && o.approve.base === live;
    if (hits.length > 0 && !approved) {
      const reason = `protected: ${hits.join(', ')}; axion-guard test runs a commit with protected changes only with the owner's approval of commit ${sha} on base ${live}`
        + (o.approve ? ` (the approval given is of ${o.approve.sha} on base ${o.approve.base})` : '');
      // the head, not the tail: the `protected:` lead and the first hits are what a reader keeps (parseTestEnd keeps 600 chars)
      await fx.record({ at: at(), sha, step: 'test', event: 'end', ok: false, outcome: 'needs_owner', hits, base: live, detail: head(reason) });
      return { sha, needsOwner: true, hits, base: live, reason };
    }
    phase = 'build';
    const image = await fx.build(sha);
    phase = 'checks';
    ({ results } = await fx.testChecks(image, t));
  } catch (e) {
    if (phase === 'build' && !(e instanceof ImageBuildError)) phase = 'prepare';
    const reason = tail(msg(e));
    try {
      await fx.record({ at: at(), sha, step: 'test', event: 'end', ok: false, failedStep: phase, reason, detail: reason });
    } catch { /* the throw carries it */ }
    throw new TestFailed(phase, msg(e));
  }
  const passed = results.filter((r) => r.pass).length;
  await fx.record({ at: at(), sha, step: 'test', event: 'end', ok: true, detail: `${passed} of ${results.length} files passed`, results });
  return { sha, results, ok: passed === results.length };
}
