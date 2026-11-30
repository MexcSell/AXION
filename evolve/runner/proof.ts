// The proof check (step 4, S4-R14, spec §6.1): after the reviewer accepted a change and before the R34 hold or the Guard, every
// new test file of the change must FAIL on the base tree (the live base with only the change's test and helper files laid on
// top, none of its product files) and every new or changed test file must PASS on the candidate. A test that passes without
// the change proves nothing (a vacuous test); the change goes back to the engineer with the file named.
//
//   Test files: web/scripts/*.mjs other than _*.mjs, and server/test/**/*.test.ts. Helpers (C5): web/scripts/_*.mjs and every
//   other file under server/test/ (fixtures, fakes): laid on the base, never judged. Everything else is product. A deleted file
//   is a product change when it is a product file, and nothing otherwise. Only an added file (status A) is new; a renamed test
//   is an existing test the change edits (it may pass on the base).
//   No test file → skipped (the reviewer already requires a test). A test-only change (no product file) runs on the candidate
//   only. At least one test file must fail on the base when the change has product files.
//
// The runs go through `axion-guard test` (Task 2): the base-plus-tests commit at incoming/evolve-proof-<mission>-a<n>-base
// (P1, deleted right after its run), the candidate by its sha (its objects are in repo.git). Its results are read from the
// Guard's history `test` end event (P3), never from stdout. Busy (exit 4) waits in place like the deploy (C6: never a
// re-claim, never an attempt); an error is never read as "fails on the base".

import type { ClassifyInput } from '../guard/classify.ts';
import { isMisnamedTestPath, isTestPath } from '../guard/test-run.ts';
import type { HistoryEntry, RunnerEffects } from './loop.ts';
import { REF_PREFIX, TIMING } from './config.ts';

/**
 * `fx.guardTest` (the proof check and the bench, bench.ts). error with needsOwner (S4-R25): exit 3, the Guard refused a ref with
 * protected changes run without the owner's approval. build (S4-R27): exit 1 and the end event's structured failedStep 'build'
 * (the commit's own image build failed): the bench scores it unsolved('build'); the proof check takes it as an error.
 */
export type GuardTestAnswer = { kind: 'ok'; results: Map<string, boolean>;
  /**
   * step 5 (P3, S5-R8): the Guard's failure tail of each failing file (`--tails` runs only: the attack). Untrusted text, never a
   * verdict (pass/fail is `results` only). The proof check and the bench ignore it.
   */
  tails?: Map<string, string> } | { kind: 'busy' } | { kind: 'error'; text: string; needsOwner?: true }
  | { kind: 'build'; text: string };
export type ProofTest = { path: string; isNew: boolean };
/** `misnamed` (m8): files in a test location whose name the Guard's rule refuses (sent back to be renamed, never run) */
export type Classified = { product: string[]; tests: ProofTest[]; helpers: string[]; misnamed: string[] };
/** one test file's results on the runner-history `proof` line (base absent for a test-only change or a run that did not happen) */
export type ProofFileResult = { file: string; isNew: boolean; base?: boolean; cand?: boolean };

const SCRIPTS = 'web/scripts/';
const SERVER_TEST = 'server/test/';

/**
 * a browser script (a direct child of web/scripts/, not a _helper) or a server test file, by the Guard's own name rule (m8:
 * guard/test-run.ts isTestPath, so a file taken as a test here is never refused by `axion-guard test`)
 */
export function isTestFile(p: string): boolean {
  return isTestPath(p);
}

/** C5: web/scripts/_*.mjs and every non-test file under server/test/ */
export function isHelper(p: string): boolean {
  if (p.startsWith(SCRIPTS)) {
    const name = p.slice(SCRIPTS.length);
    return !name.includes('/') && name.endsWith('.mjs') && name.startsWith('_');
  }
  return p.startsWith(SERVER_TEST) && !p.endsWith('.test.ts');
}

export function classifyChange(files: { status: string; path: string }[]): Classified {
  const out: Classified = { product: [], tests: [], helpers: [], misnamed: [] };
  for (const f of files) {
    const deleted = f.status.startsWith('D');
    if (isTestFile(f.path)) { if (!deleted) out.tests.push({ path: f.path, isNew: f.status.startsWith('A') }); }
    else if (isMisnamedTestPath(f.path)) { if (!deleted) out.misnamed.push(f.path); }
    else if (isHelper(f.path)) { if (!deleted) out.helpers.push(f.path); }
    else out.product.push(f.path);
  }
  return out;
}

/** whether the proof check runs for a change: it has a test file, or (m8) a misnamed one it must send back */
export function needsProof(files: { status: string; path: string }[]): boolean {
  const c = classifyChange(files);
  return c.tests.length > 0 || c.misnamed.length > 0;
}

export function proofVerdict(o: { product: string[]; tests: ProofTest[]; base: Map<string, boolean>; cand: Map<string, boolean> }):
  { ok: true } | { ok: false; feedback: string } {
  if (o.tests.length === 0) return { ok: true };
  const why: string[] = [];
  if (o.product.length > 0) {
    for (const t of o.tests) {
      if (!t.isNew) continue;
      const b = o.base.get(t.path);
      if (b === true) why.push(`the test ${t.path} passes without your change: it does not prove the change`);
      else if (b !== false) why.push(`the test ${t.path} gave no result without your change, so it does not prove the change`);
    }
    if (!o.tests.some((t) => o.base.get(t.path) === false)) {
      why.push('none of the test files fails without your change, so none proves it: add a test that fails on the live code and passes with your change');
    }
  }
  for (const t of o.tests) {
    const c = o.cand.get(t.path);
    if (c === false) why.push(`the test ${t.path} fails on your change`);
    else if (c !== true) why.push(`the test ${t.path} gave no result on your change`);
  }
  if (why.length === 0) return { ok: true };
  return { ok: false, feedback: [...new Set(why)].map((x) => `- ${x}`).join('\n') };
}

/** the Guard's history `test` end event of one sha, as parseTestEnd reads it */
export type TestEnd = { ok: boolean; detail?: string; failedStep?: string; results: Map<string, boolean> | null;
  /** step 5 (P3): `results[i].tail` of the files that carry one (a string only; anything else is ignored, never a reason to fail) */
  tails?: Map<string, string> };

/** step 5: a tail longer than this is cut from its end while parsing (the Guard's own bound is 2,000 plus its label) */
const TAIL_READ_MAX = 4_000;

/**
 * The newest `test` end event of `sha` in the Guard's history.jsonl text (P3; the one parser for the proof check, the bench and
 * build-tasks): `ok`, its detail, its structured failedStep (S4-R27; only a string field, never a text), and its per-file results
 * keyed by repo path (null when absent or malformed: fail closed; a file listed twice passes only if every entry passed); null
 * when there is none. The caller passes only the lines written since its run started (an offset), never older ones.
 */
export function parseTestEnd(text: string, sha: string): TestEnd | null {
  let found: TestEnd | null = null;
  for (const l of text.split('\n')) {
    if (!l.includes(sha)) continue;
    let e: Record<string, unknown>;
    try { e = JSON.parse(l) as Record<string, unknown>; } catch { continue; }
    if (!e || typeof e !== 'object' || e.sha !== sha || e.step !== 'test' || e.event !== 'end') continue;
    let results: Map<string, boolean> | null = null;
    const tails = new Map<string, string>();
    if (Array.isArray(e.results)) {
      results = new Map();
      for (const r of e.results as unknown[]) {
        const x = r as Record<string, unknown> | null;
        if (!x || typeof x.file !== 'string' || typeof x.pass !== 'boolean') { results = null; break; }
        results.set(x.file, x.pass && results.get(x.file) !== false);
        // step 5 (P3): text only, bounded here too (the runner redacts and bounds it again before any use)
        if (typeof x.tail === 'string' && !tails.has(x.file)) tails.set(x.file, x.tail.slice(-TAIL_READ_MAX));
      }
    }
    found = { ok: e.ok === true, ...(typeof e.detail === 'string' ? { detail: e.detail.slice(0, 600) } : {}),
      ...(typeof e.failedStep === 'string' ? { failedStep: e.failedStep.slice(0, 40) } : {}), results,
      ...(results !== null && tails.size > 0 ? { tails } : {}) };
  }
  return found;
}

/** P1: the base-plus-tests ref (fits fullRef's incoming/evolve- rule); deleted after its run */
export const PROOF_REF_PREFIX = `${REF_PREFIX}proof-`;
export const proofRef = (mission: string, attempt: number) => `${PROOF_REF_PREFIX}${mission}-a${attempt}-base`;

// ---- P11: `axion-evolve once --inject-vacuous` (Claude Code's exit demo of the proof check) ----
export const vacuousPath = (mission: string) => `${SCRIPTS}inject-vacuous-${mission}.mjs`;
export const VACUOUS_SCRIPT = [
  '// axion-evolve once --inject-vacuous: a vacuous browser check. It exits 0 without checking anything, so it passes without',
  '// the change too, and the proof check must refuse it. It is never deployed.',
  'process.exit(0);',
  '',
].join('\n');

export type ProofFx = Pick<RunnerEffects, 'guardTest' | 'baseWithTests' | 'setRef' | 'deleteRef' | 'sleep' | 'now' | 'log'>;
export type ProofRun =
  | { kind: 'skipped' }
  | { kind: 'ok'; text: string; results: ProofFileResult[] }
  | { kind: 'refused'; feedback: string; results: ProofFileResult[] }
  /** the Guard failed, a result was missing, or the base commit could not be built: never a verdict */
  | { kind: 'error'; text: string }
  /** the Guard stayed busy past TIMING.busyMaxMs: not the change's fault, never a refusal */
  | { kind: 'busy'; text: string }
  /** a pause, halt or stop while waiting for the busy Guard */
  | { kind: 'stopped'; why: string };

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The proof check of one attempt. `hist` writes a runner-history line (the caller adds mission and the injected mark), `say` a
 * mission line, `stop` the kill switches (loop.ts stopReason). Nothing happens, not even a line, when the change has no test file.
 */
export async function runProof(fx: ProofFx, o: { mission: string; attempt: number; base: string; sha: string; files: ClassifyInput[];
  hist: (e: Omit<HistoryEntry, 'at'>) => Promise<void>; say: (text: string) => Promise<void>; stop: () => Promise<string | null>;
  /**
   * S4-R25: the live commit when the owner approved this change (`axion-evolve approve`): each run passes `--approve <its sha>
   * --approve-base <live>` (the base-plus-tests commit holds only a subset of the approved change's files). Absent before approval.
   */
  approveBase?: string }): Promise<ProofRun> {
  const c = classifyChange(o.files);
  // m8: a test file the Guard would refuse by its name is sent back to be renamed (a refusal, never an error, never skipped)
  if (c.misnamed.length > 0) {
    const feedback = c.misnamed.map((p) => `- the test file ${JSON.stringify(p).slice(0, 200)} has a name the Guard cannot run: rename it`
      + ` (${p.startsWith(SCRIPTS) ? 'web/scripts/<name>.mjs, the name made of letters, digits, ".", "_" and "-", not starting with "." or "_"' : 'server/test/<path>.test.ts, made of letters, digits, ".", "_", "-" and "/"'})`).join('\n');
    const results = c.tests.map((t) => ({ file: t.path, isNew: t.isNew }));
    await o.hist({ event: 'proof', attempt: o.attempt, commit: o.sha, base: o.base, outcome: 'refused', results, reason: `misnamed test files: ${c.misnamed.join(' ')}`.slice(0, 300) });
    return { kind: 'refused', feedback, results };
  }
  if (c.tests.length === 0) return { kind: 'skipped' };
  const scripts = c.tests.filter((t) => t.path.startsWith(SCRIPTS)).map((t) => t.path.slice(SCRIPTS.length));
  const serverTests = c.tests.filter((t) => !t.path.startsWith(SCRIPTS)).map((t) => t.path);
  const withBase = c.product.length > 0;
  const n = `${c.tests.length} test file${c.tests.length === 1 ? '' : 's'}`;
  await o.say(withBase
    ? `The proof check: ${n} run without the change's product files (the live code plus the test files), then with the change. Every new test must fail without it and pass with it.`
    : `The proof check: a test-only change; its ${n} run on the change.`);

  let saidBusy = false;
  type Ran = { kind: 'ok'; results: Map<string, boolean> } | Exclude<ProofRun, { kind: 'skipped' | 'ok' | 'refused' }>;
  const runOn = async (ref: string, sha: string): Promise<Ran> => {
    const t0 = fx.now();
    for (;;) {
      const a = o.approveBase !== undefined ? await fx.guardTest(ref, scripts, serverTests, { sha, base: o.approveBase })
        : await fx.guardTest(ref, scripts, serverTests);
      if (a.kind === 'error') return a;
      // S4-R27: the image of this commit did not build; never busy, never "fails on the base"
      if (a.kind === 'build') return { kind: 'error', text: `the Guard could not build the image of ${ref}: ${a.text}` };
      if (a.kind === 'ok') {
        const missing = c.tests.find((t) => !a.results.has(t.path));
        return missing ? { kind: 'error', text: `the Guard's test run gave no result for ${missing.path}` } : a;
      }
      if (fx.now() - t0 + TIMING.busyWaitMs > TIMING.busyMaxMs) {
        return { kind: 'busy', text: `The proof check could not run: the Guard stayed busy for ${Math.round(TIMING.busyMaxMs / 60_000)} min (another Guard run held its lock).` };
      }
      if (!saidBusy) {
        await o.say(`The Guard is busy (another run holds its lock); the proof check tries again every ${TIMING.busyWaitMs / 1000} s for up to ${TIMING.busyMaxMs / 60_000} min.`);
        saidBusy = true;
      }
      await fx.sleep(TIMING.busyWaitMs);
      const why = await o.stop();
      if (why) return { kind: 'stopped', why };
    }
  };

  const fileResults = (base: Map<string, boolean> | null, cand: Map<string, boolean> | null): ProofFileResult[] => c.tests.map((t) => ({
    file: t.path, isNew: t.isNew,
    ...(base?.has(t.path) ? { base: base.get(t.path) } : {}),
    ...(cand?.has(t.path) ? { cand: cand.get(t.path) } : {}),
  }));
  const line = (outcome: 'passed' | 'refused' | 'error' | 'busy' | 'stopped', results: ProofFileResult[], reason?: string) => o.hist({
    event: 'proof', attempt: o.attempt, commit: o.sha, base: o.base, outcome, results, ...(reason ? { reason: reason.slice(0, 300) } : {}),
  });

  let base: Map<string, boolean> | null = null;
  if (withBase) {
    const ref = proofRef(o.mission, o.attempt);
    let r: Ran;
    try {
      r = await (async (): Promise<Ran> => {
        let pb: string;
        try {
          pb = await fx.baseWithTests(o.base, o.sha, [...c.tests.map((t) => t.path), ...c.helpers]);
          await fx.setRef(ref, pb);
        } catch (e) {
          return { kind: 'error', text: `the base-plus-tests commit could not be built: ${msg(e).slice(0, 400)}` };
        }
        return runOn(ref, pb);
      })();
    } finally {
      await fx.deleteRef(ref).catch((x: unknown) => fx.log(`deleteRef ${ref}: ${msg(x)}`));
    }
    if (r.kind === 'stopped') { await line('stopped', fileResults(null, null), r.why); return r; }
    if (r.kind !== 'ok') { await line(r.kind, fileResults(null, null), r.text); return r; }
    base = r.results;
    // M5: a pause or stop during the base run (minutes) must not start the candidate's build
    const why = await o.stop();
    if (why) { await line('stopped', fileResults(base, null), why); return { kind: 'stopped', why }; }
  }
  const cr = await runOn(o.sha, o.sha);
  if (cr.kind === 'stopped') { await line('stopped', fileResults(base, null), cr.why); return cr; }
  if (cr.kind !== 'ok') { await line(cr.kind, fileResults(base, null), cr.text); return cr; }
  const results = fileResults(base, cr.results);
  const v = proofVerdict({ product: c.product, tests: c.tests, base: base ?? new Map(), cand: cr.results });
  if (!v.ok) { await line('refused', results); return { kind: 'refused', feedback: v.feedback, results }; }
  await line('passed', results);
  return { kind: 'ok', results, text: withBase
    ? `The proof check passed: every new test fails without the change and every test file passes with it (${n}).`
    : `The proof check passed: the test-only change's ${n} pass.` };
}
