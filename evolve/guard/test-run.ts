// `axion-guard test <ref> [--scripts a.mjs,b.mjs] [--server-tests server/test/x.test.ts,...] [--approve <sha> --approve-base <sha>]
//   [--base <sha>]`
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
// S4-R34: `--base <sha>` classifies against <sha> instead of the live commit, but only when <sha> is the live commit or an
// ancestor of it (`git merge-base --is-ancestor`, read under the lock: a commit that was live once, so its content was
// approved); any other base is an error (failedStep 'classify', exit 1), never a refusal and never a run. The bench judges
// its trees against the bench base this way (they descend from it, not from live). Without --base: the live commit.
//
// It never writes an `event:'outcome'` line (the `outcome` field appears only on the needs_owner refusal's end event; every
// history reader that counts outcomes filters on event 'outcome'), never writes state.json, never touches the slots, the
// front or evolve/main. Every history line it writes has step `test` (the scorecard and the runner's signals read `checks`
// lines: a test run is never one). An error (no summary.json, a container that did not finish, a listed file missing from
// the tree, a file without a result) is exit 1 with `ok:false` on the end event and no `results`: an infrastructure failure
// must never look like a failing test (the proof check reads "fails on the base" as proof). A server file that does not
// compile (vitest cannot load it) is a result: pass false.
// Step 5 (S5-R8, rulings P1, P2, C5, D1, D2): with `--tails` (the attack runs only), each of the first TAIL_MAX_FILES failing
// files' results carries `tail`: the end of that file's own log in the checks' /out (run-checks.sh writes one per file only when
// the Guard sets AXION_CHECKS_TAILS=1, i.e. only for --tails), read boundedly from the end without following links, redacted
// (the run's throw-away database password, the live env values, known secret shapes; any case), control and invisible
// characters stripped, at most TAIL_MAX_CHARS, prefixed TAIL_PREFIX. It is merged only
// after resultsFromSummary decided pass/fail from the result line (S4-R33) and never changes it. Without --tails nothing changes.

import type { HistoryEntry } from './deploy.ts';
import { E2E_SCRIPT_NAME_RE } from './e2e-scripts.ts';
import { classify } from './classify.ts';
import type { Change } from './deploy.ts';

/** a server test file, as a repo path; also no `..`, no `//`, no `/./` (pinned against run-checks.sh by test-run.test.ts) */
export const SERVER_TEST_RE = /^server\/test\/[A-Za-z0-9_./-]+\.test\.ts$/;
/** at most this many files of each kind in one run */
export const MAX_TEST_FILES = 100;

export const isServerTestPath = (p: string): boolean => SERVER_TEST_RE.test(p) && !p.includes('..') && !p.includes('//') && !p.includes('/./');

// m8: the one test-name rule. The Guard refuses any other name; the runner's proof check and bench take these functions (never
// a rule of their own), so a file the runner treats as a test is never refused here.
const SCRIPTS_DIR = 'web/scripts/';
/** a browser test script's plain name (E2E_SCRIPT_NAME_RE; a _*.mjs helper is never a test, S4-R14) */
export const isScriptTestName = (name: string): boolean => E2E_SCRIPT_NAME_RE.test(name) && !name.startsWith('_');
/** a browser test script as a repo path: web/scripts/<a plain test name> */
export const isScriptTestPath = (p: string): boolean => p.startsWith(SCRIPTS_DIR) && isScriptTestName(p.slice(SCRIPTS_DIR.length));
/** a test file as a repo path: a browser test script or a server test file */
export const isTestPath = (p: string): boolean => isScriptTestPath(p) || isServerTestPath(p);
/**
 * m8: a path in a test location that the rule refuses (a direct *.mjs child of web/scripts/ that is not a _helper, or a
 * server/test/**\/*.test.ts file, whose name has a character the Guard does not take): it is no helper and no product file;
 * the proof check sends it back to be renamed
 */
export function isMisnamedTestPath(p: string): boolean {
  if (isTestPath(p)) return false;
  if (p.startsWith(SCRIPTS_DIR)) {
    const name = p.slice(SCRIPTS_DIR.length);
    return !name.includes('/') && name.endsWith('.mjs') && !name.startsWith('_');
  }
  return p.startsWith('server/test/') && p.endsWith('.test.ts');
}

export type TestKind = 'script' | 'server';
/**
 * `tail` (step 5, S5-R8; only with `--tails`, only on a failing file): the end of that file's own log in the checks' /out, made
 * by failureTail (redacted, control characters stripped, at most TAIL_MAX_CHARS, prefixed TAIL_PREFIX). Untrusted text: the
 * code under test wrote it. It never decides anything: `pass` comes only from the result line (S4-R33).
 */
export type TestFileResult = { file: string; kind: TestKind; pass: boolean; seconds: number; tail?: string };
/** `scripts`: plain names (web/scripts/<name>); `serverTests`: repo paths */
export type TestFiles = { scripts: string[]; serverTests: string[] };

/** Problems with a file list (empty when it may reach a command line). */
export function testFilesProblems(t: TestFiles): string[] {
  const p: string[] = [];
  const badS = t.scripts.filter((s) => !isScriptTestName(s));
  if (badS.length) p.push(`browser script name refused: ${badS.map((s) => JSON.stringify(s)).join(', ')} (a plain name in web/scripts/ matching ${E2E_SCRIPT_NAME_RE.source}; a _*.mjs helper is never a test, S4-R14)`);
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

/** I1 (S4-R33): run-checks.sh's scripts-mode result line, the last line of the checks container's stdout */
export const RESULT_MARK = 'AXION-CHECKS-RESULT ';

/**
 * I1: the summary from the checks container's stdout. Only its LAST non-empty line counts, and it must be the result line
 * (run-checks.sh prints it after killing every other process of the container; a line the code under test printed earlier
 * is never read). Throws when the last line is anything else or is not JSON. Never reads a file in /out.
 */
export function summaryFromStdout(stdout: string): unknown {
  const last = stdout.trimEnd().split('\n').at(-1) ?? '';
  if (!last.startsWith(RESULT_MARK)) throw new Error(`the checks printed no result line last (last line: ${JSON.stringify(last.slice(0, 200))})`);
  try { return JSON.parse(last.slice(RESULT_MARK.length)); } catch { throw new Error('the checks\' result line is not JSON'); }
}

/**
 * The per-file results from run-checks.sh's scripts-mode summary (`tests: {<repo path>: {exit, seconds, reported?,
 * conflict?}}`, `missing`, `badNames`, `swept`), in request order (scripts, then server tests). Throws (an error, not a
 * failing test) when the summary is not a scripts-mode one, the container was not swept (I1), a file is missing from the
 * tree or refused, a requested file has no result, or a file's report said passed for a non-zero exit (conflict).
 */
export function resultsFromSummary(summary: unknown, t: TestFiles): TestFileResult[] {
  const s = (typeof summary === 'object' && summary !== null ? summary : {}) as Record<string, unknown>;
  if (s.mode !== 'scripts') throw new Error(`the checks did not run in scripts mode (summary mode ${JSON.stringify(s.mode)})`);
  if (s.swept !== true) throw new Error('the checks did not sweep the container (run-checks.sh was not PID 1): their results cannot be trusted');
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const missing = list(s.missing);
  if (missing.length) throw new Error(`not in the commit's tree: ${missing.join(' ')}`);
  const bad = list(s.badNames);
  if (bad.length) throw new Error(`refused by run-checks.sh: ${bad.join(' ')}`);
  const tests = (typeof s.tests === 'object' && s.tests !== null ? s.tests : {}) as Record<string, unknown>;
  const want: [string, TestKind][] = [...t.scripts.map((n) => [scriptPath(n), 'script'] as [string, TestKind]),
    ...t.serverTests.map((p) => [p, 'server'] as [string, TestKind])];
  return want.map(([file, kind]) => {
    const r = tests[file] as { exit?: unknown; seconds?: unknown; reported?: unknown; conflict?: unknown } | undefined;
    if (!r || !Number.isInteger(r.exit) || r.reported === false) throw new Error(`no result for ${file} (the checks did not report it)`);
    if (r.conflict !== undefined) throw new Error(`${file}: its vitest report says passed but vitest exited non-zero (an error, never a result)`);
    const seconds = typeof r.seconds === 'number' && Number.isFinite(r.seconds) && r.seconds >= 0 ? r.seconds : 0;
    return { file, kind, pass: r.exit === 0, seconds };
  });
}

// ---- step 5 (S5-R8, rulings P1, P2, C5, D1, D2): failure tails, only with `--tails` (the attack runs) ----

/** at most this many characters in a tail, TAIL_PREFIX included */
export const TAIL_MAX_CHARS = 2000;
/** D2: tails for at most this many failing files of one run (the first ones, in request order) */
export const TAIL_MAX_FILES = 3;
/**
 * how many bytes are read from a log's end: far more than a tail, so that what the window cut at its start (a secret's
 * remainder) lies far from the end that is kept, even after control characters are stripped
 */
export const TAIL_READ_BYTES = 65536;
export const TAIL_PREFIX = '[untrusted output] ';
/** a secret value shorter than this is not redacted by value (the runner's MIN_SECRET is 12: the Guard redacts more) */
export const TAIL_MIN_SECRET = 8;

/**
 * P1: the log of one file in the checks' /out, as run-checks.sh (scripts mode) writes it, as path parts under /out: a browser
 * script's own output `e2e/<name without .mjs>/run.log`; a server file's vitest output (plus its report's failure messages)
 * `server-logs/<repo path with every / as %>.log` (one flat name per file: `%` is in no test path, so no two files share one)
 */
export function tailLogParts(r: Pick<TestFileResult, 'file' | 'kind'>): string[] {
  if (r.kind === 'script') return ['e2e', r.file.slice(SCRIPTS_DIR.length).replace(/\.mjs$/, ''), 'run.log'];
  return ['server-logs', `${r.file.replaceAll('/', '%')}.log`];
}

/**
 * control characters (but \n and \t), every Unicode format character (bidi overrides and isolates, zero-width characters,
 * the soft hyphen, the BOM, interlinear annotations, the tag block U+E0000-E007F used to smuggle hidden text), line and
 * paragraph separators, variation selectors, the combining grapheme joiner, the Hangul fillers and the object replacement
 * character: nothing a reader of the tail cannot see. ANSI CSI sequences (colours, cursor moves) go whole, first, so that
 * a secret split by one is joined again
 */
const TAIL_STRIP_RE = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u{E0000}-\u{E007F}\uFE00-\uFE0F\u{E0100}-\u{E01EF}\u00AD\u034F\u115F\u1160\u3164\uFFA0\u180E\uFFFC]/gu;
const ANSI_CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]/g;
/**
 * secrets in a recognisable shape, value unknown: a URL's user:password@, an Anthropic key. Every part is bounded: the text is
 * the code under test's, and an unbounded scheme backtracks quadratically on input like 'a.a.a.…' (seconds per 64 KB)
 */
const URL_USERINFO_RE = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/@:]{0,256}:[^\s/@]{0,512}@/gi;
const ANTHROPIC_KEY_RE = /sk-ant-[A-Za-z0-9_-]{8,}/g;
const REDACTED = '[redacted]';
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * one form of a secret value. A base64 or base64url core (`b64`) is matched with what the core leaves out: the character before
 * it that mixes the value's first bits with the byte before (`lead`, alignments 1 and 2), up to 3 characters after it (the end
 * group, whose bits the value shares with the next byte or which is complete at the end of the stream) and any `=` padding. So
 * no partial group of the value is left at either end, at any of the three alignments (the trial's `[redacted]4OQ==`)
 */
export type TailSecretForm = { form: string; ci: boolean; b64?: 'std' | 'url' | 'both'; lead?: boolean };
/** `both`: a core that reads the same in base64 and base64url (no character that differs), whose neighbours may be either's */
const B64_CLASS = { std: '[A-Za-z0-9+/]', url: '[A-Za-z0-9_-]', both: '[A-Za-z0-9+/_-]' } as const;
/** the most characters a form's match can be longer than the form itself (lead 1, end group 3, padding 2) */
const B64_EXTRA = 6;

/** r1-1: the shortest base64 core kept (a value of TAIL_MIN_SECRET characters gives cores of 7 or 8 characters) */
const B64_MIN_CORE = 6;

/** the base64 (or base64url) cores of `v` at the three byte offsets: the characters that do not depend on what is around it */
function b64Cores(v: string, url: boolean): TailSecretForm[] {
  const out: TailSecretForm[] = [];
  for (let k = 0; k < 3; k++) {
    const enc = Buffer.from('\0'.repeat(k) + v).toString(url ? 'base64url' : 'base64').replace(/=+$/, '');
    const core = enc.slice(Math.ceil((k * 8) / 6), enc.length - 3);
    // r1-1: a core of 6 or more (an 8-character value at alignment 1 has a 7-character core; the value itself has passed TAIL_MIN_SECRET)
    if (core.length >= B64_MIN_CORE) out.push({ form: core, ci: true, b64: url ? 'url' : 'std', lead: k > 0 });
  }
  return out;
}

/** the pattern of one form: the form itself, or a base64 core with its lead character, end group and padding */
function formPattern(f: TailSecretForm): string {
  if (!f.b64) return escapeRe(f.form);
  const c = B64_CLASS[f.b64];
  return `${f.lead ? `${c}?` : ''}${escapeRe(f.form)}${c}{0,3}={0,2}`;
}

/**
 * C5: the forms a secret value is redacted in (the Guard's own list; it never imports the runner's): as is, reversed, hex,
 * base64 and base64url cores (with their partial groups and padding, formPattern), URL-encoded, and JSON-escaped; failureTail
 * matches every form in any case (an upper-cased value is redacted too; a base64 core may then take a few extra characters with
 * it). Values shorter than TAIL_MIN_SECRET have none.
 */
export function tailSecretForms(v: string): TailSecretForm[] {
  const s = v.trim();
  if (s.length < TAIL_MIN_SECRET) return [];
  const forms = new Map<string, TailSecretForm>();
  for (const f of [s, [...s].reverse().join(''), encodeURIComponent(s), JSON.stringify(s).slice(1, -1), Buffer.from(s).toString('hex')]) {
    if (!forms.has(f)) forms.set(f, { form: f, ci: true });
  }
  // a base64 core equal to a plain form (only by chance) keeps the wider base64 match; one that reads the same in base64 and
  // base64url (the same text at the same alignment) is matched with the neighbours of both
  for (const f of [...b64Cores(s, false), ...b64Cores(s, true)]) {
    const had = forms.get(f.form);
    forms.set(f.form, had?.b64 && had.b64 !== f.b64 ? { ...f, b64: 'both', lead: had.lead || f.lead } : f);
  }
  return [...forms.values()];
}

/** every form of every secret, longest first (shared by failureTail and redactUntrusted) */
function secretForms(secrets: string[]): TailSecretForm[] {
  return [...new Set(secrets)].flatMap(tailSecretForms).sort((a, b) => b.form.length - a.form.length);
}

/**
 * control characters stripped (ANSI CSI sequences whole, first, so a secret split by one is joined again), then every form of
 * every secret and the known secret shapes (a URL's user:password@, an Anthropic key) replaced by [redacted]
 */
function stripAndRedact(raw: string, forms: TailSecretForm[]): string {
  let t = raw.replace(ANSI_CSI_RE, '').replace(TAIL_STRIP_RE, '');
  for (const f of forms) t = t.replace(new RegExp(formPattern(f), f.ci ? 'gi' : 'g'), REDACTED);
  return t.replace(URL_USERINFO_RE, `$1${REDACTED}@`).replace(ANTHROPIC_KEY_RE, REDACTED);
}

/**
 * Step 6 (S6 invariant 5): untrusted text (a console signature, a GM answer, a judge's reason, an error from a sandbox) made
 * safe to store: failureTail's machinery (control characters stripped, every form of every secret and the known secret shapes
 * redacted) on the WHOLE text first, then at most `max` UTF-16 units from its start (never half a surrogate pair), trimmed.
 * Returns '' when nothing is left. Whatever it says, it stays text.
 */
export function redactUntrusted(raw: string, secrets: string[], max: number): string {
  const t = stripAndRedact(String(raw), secretForms(secrets));
  let keep = t.slice(0, Math.max(0, max));
  const last = keep.charCodeAt(keep.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) keep = keep.slice(0, -1);
  return keep.trim();
}

/**
 * S5-R8: a failing file's tail from the end of its log (`raw`, read from the end; `cut`: the read did not start at the file's
 * first byte). In this order: control characters stripped (a secret split by one is joined again first); every form of every
 * secret (C5: the run's throw-away database password and the live env values) and the known secret shapes redacted; when cut,
 * the start of the window dropped (a secret the window cut in two is redacted nowhere); then the last characters kept, at most
 * TAIL_MAX_CHARS with the TAIL_PREFIX label. undefined when nothing is left. Untrusted text, whatever it says.
 */
export function failureTail(raw: string, cut: boolean, secrets: string[]): string | undefined {
  const forms = secretForms(secrets);
  let t = stripAndRedact(raw, forms);
  // positions before a replacement never move: a remainder the window cut lies wholly in the first (longest form) characters
  if (cut) t = t.slice(Math.max(256, ...forms.map((f) => f.form.length + (f.b64 ? B64_EXTRA : 0))));
  // at most TAIL_MAX_CHARS UTF-16 units in all (what .length and the stored JSON measure), never half a surrogate pair
  let keep = t.slice(-(TAIL_MAX_CHARS - TAIL_PREFIX.length));
  const first = keep.charCodeAt(0);
  if (first >= 0xdc00 && first <= 0xdfff) keep = keep.slice(1);
  keep = keep.trim();
  return keep === '' ? undefined : `${TAIL_PREFIX}${keep}`;
}

/** D2: the failing files whose logs are read (the first TAIL_MAX_FILES, in result order) */
export const tailCandidates = (results: TestFileResult[]): TestFileResult[] => results.filter((r) => !r.pass).slice(0, TAIL_MAX_FILES);

/**
 * P2: `tails` (repo path → tail) merged into results already decided by resultsFromSummary (S4-R33). Only a failing file can
 * get one, at most TAIL_MAX_FILES; a tail that is no prefixed string of at most TAIL_MAX_CHARS is dropped. `pass` is never
 * touched: whatever a log says, it is text.
 */
export function withTails(results: TestFileResult[], tails: ReadonlyMap<string, string>): TestFileResult[] {
  const allowed = new Set(tailCandidates(results).map((r) => r.file));
  return results.map((r) => {
    const { tail: _old, ...plain } = r;
    const t = tails.get(r.file);
    const ok = !r.pass && allowed.has(r.file) && typeof t === 'string' && t.startsWith(TAIL_PREFIX) && t.length <= TAIL_MAX_CHARS;
    return ok ? { ...plain, tail: t } : plain;
  });
}

export type TestEffects = {
  resolve(ref: string): Promise<string>;
  /** the live commit (evolve/main) */
  liveSha(): Promise<string>;
  /** changed paths from `base` to `sha` (the deploy's diff) */
  diff(base: string, sha: string): Promise<Change[]>;
  /** S4-R34: whether `a` is an ancestor of `b` (git merge-base --is-ancestor; throws on a git error) */
  isAncestor(a: string, b: string): Promise<boolean>;
  build(sha: string): Promise<string>;
  /**
   * scripts-mode checks of the built image; removes the checks and the app image it ran (P2). With `{tails: true}` (step 5) a
   * failing file's result may carry a `tail`; without it no log is read
   */
  testChecks(image: string, t: TestFiles, o?: { tails: true }): Promise<{ results: TestFileResult[] }>;
  record(entry: HistoryEntry): Promise<void>;
};

export type TestOptions = {
  /** protected-path rules, parsed from the Guard's own installed protected.txt (never the candidate's) */
  rules: string[];
  /** the owner's approval: counts only when sha === the resolved commit AND base === the live commit (S4-R25) */
  approve?: { sha: string; base: string };
  /** S4-R34: classify against this commit (the live commit or an ancestor of it), not the live commit */
  base?: string;
  /** step 5 (S5-R8, D2; `--tails`, the attack runs only): failing files get the redacted end of their own log as `tail` */
  tails?: boolean;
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
 * m9: "failed" means candidateBuildFailed() of the build's output: a RUN step of the Dockerfile exited non-zero and nothing
 * points at the host. A timeout, a daemon or disk fault, a killed step or a failure outside a RUN step is not the commit's
 * (failedStep 'prepare': the runner's error, never an unsolved bench task).
 */
export class ImageBuildError extends Error {
  readonly image: 'app' | 'checks';
  constructor(image: 'app' | 'checks', message: string) { super(message); this.image = image; }
}

/** m9: the legacy builder's (DOCKER_BUILDKIT=0, as build() runs it) and BuildKit's words for a RUN step that exited non-zero */
const STEP_FAILED_RE = /returned a non-zero code: (\d+)|did not complete successfully: exit code: (\d+)/g;
/** m9: words that point at the host, not at the commit: a full disk, an I/O error, the daemon unreachable or gone */
const HOST_FAULT_RE = /no space left on device|\bENOSPC\b|input\/output error|\bEIO\b|cannot connect to the docker daemon|error during connect|is the docker daemon running/i;

/**
 * m9: whether a failed `docker build`'s output (stderr and stdout) shows the commit's own fault: the last RUN step failure it
 * reports exited with a code below 128 (128+ is a signal: 137 is the OOM killer), and no host fault is named anywhere. Fail
 * safe: anything else is the Guard's (an error, never a score). Code under test can print a host-fault word on purpose; that
 * only turns its own run into an error.
 */
export function candidateBuildFailed(output: string): boolean {
  const steps = [...output.matchAll(STEP_FAILED_RE)];
  const last = steps.at(-1);
  if (!last) return false;
  const code = Number(last[1] ?? last[2]);
  return Number.isInteger(code) && code > 0 && code < 128 && !HOST_FAULT_RE.test(output);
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
  if (o.base !== undefined && !SHA_RE.test(o.base)) throw new Error('--base needs a full 40-char lowercase sha');
  // S4-R34: an approval is bound to the live commit; a test against an older base never carries one
  if (o.base !== undefined && o.approve) throw new Error('--base and --approve do not go together');
  const sha = await fx.resolve(ref);
  const files = [...t.scripts.map(scriptPath), ...t.serverTests];
  const at = () => new Date().toISOString();
  await fx.record({ at: at(), sha, step: 'test', event: 'start', detail: `${ref}: ${files.join(' ')}` });
  let phase: TestFailedStep = 'classify';
  let audit: Pick<HistoryEntry, 'approved' | 'approvedHits'> = {};
  let results: TestFileResult[];
  try {
    // S4-R25: the same rule as the deploy's classify step: the live commit to this one, against the installed rules
    const live = await fx.liveSha();
    if (!SHA_RE.test(live)) throw new Error(`liveSha() returned ${JSON.stringify(live)}, not a full commit sha`);
    // S4-R34: or from --base, when that is the live commit or an ancestor of it (read now, under the lock)
    const from = o.base ?? live;
    if (from !== live && !(await fx.isAncestor(from, live))) {
      throw new Error(`--base ${from} is neither the live commit ${live} nor an ancestor of it: axion-guard test classifies only against a commit that was live`);
    }
    const { hits } = classify(testChanges(await fx.diff(from, sha)), o.rules);
    const approved = o.approve !== undefined && o.approve.sha === sha && o.approve.base === live;
    // m4: an approved run says so on its end event, with the hits the approval covered
    if (approved && hits.length > 0) audit = { approved: { sha, base: live }, approvedHits: hits };
    if (hits.length > 0 && !approved) {
      const reason = `protected: ${hits.join(', ')}; axion-guard test runs a commit with protected changes only with the owner's approval of commit ${sha} on base ${live}`
        + (o.approve ? ` (the approval given is of ${o.approve.sha} on base ${o.approve.base})` : '')
        + (from !== live ? ` (classified against --base ${from})` : '');
      // the head, not the tail: the `protected:` lead and the first hits are what a reader keeps (parseTestEnd keeps 600 chars)
      await fx.record({ at: at(), sha, step: 'test', event: 'end', ok: false, outcome: 'needs_owner', hits, base: live, detail: head(reason) });
      return { sha, needsOwner: true, hits, base: live, reason };
    }
    phase = 'build';
    const image = await fx.build(sha);
    phase = 'checks';
    ({ results } = await (o.tails === true ? fx.testChecks(image, t, { tails: true }) : fx.testChecks(image, t)));
    // S5-R8: a tail only when asked, only on a failing file, bounded (the adapter does this too; this core does not trust it)
    results = o.tails === true ? withTails(results, new Map(results.flatMap((r) => (r.tail !== undefined ? [[r.file, r.tail] as [string, string]] : []))))
      : results.map(({ tail: _t, ...r }) => r);
  } catch (e) {
    if (phase === 'build' && !(e instanceof ImageBuildError)) phase = 'prepare';
    const reason = tail(msg(e));
    try {
      await fx.record({ at: at(), sha, step: 'test', event: 'end', ok: false, failedStep: phase, reason, detail: reason, ...audit });
    } catch { /* the throw carries it */ }
    throw new TestFailed(phase, msg(e));
  }
  const passed = results.filter((r) => r.pass).length;
  await fx.record({ at: at(), sha, step: 'test', event: 'end', ok: true, detail: `${passed} of ${results.length} files passed`, results, ...audit });
  return { sha, results, ok: passed === results.length };
}
