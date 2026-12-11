// Evolution step 15 (S15-R1, R3, R7, ruling R6 of S15, rulings R9 and T10 I2): the step tick, in two parts, only when the image's config reports `steps: true`.
// The early part (no bench time, no model quota) runs from selfimprove.ts selfImproveTick before that function's gates (self-improvement off, the
// courtesy, the cooling-off, a bench stop, the one-off work, screening). It runs only when the daemon's tick reaches selfImproveTick, so whatever
// holds that tick holds the early part too (ruling T10 N1): a Settings pause, PAUSED, the quota pause, a run halt, a waiting approve, a Guard deploy,
// any loop stop. Steps come from the command line or from the site (a site PUT creates a draft). The step it serves is step-state's governing step
// (review I1: the newest frozen step, else the newest draft). Per tick it does at most one of these (in this order):
//   - publish a `pending-scrub` design, the governing step's, else a newer draft's (step-state's pendingDraft: published, but it governs nothing): the
//     design, title and goal pass the step scrubber, then `step-publish` (S15-R3; a scrubber that cannot be built publishes nothing: fail closed, and
//     the requests are still served; a publish the CLI refuses ends the part's tick);
//   - the oldest pending request the early part answers: F2 is refused (CLI only, design I7), F6 is refused (ruling T10 c3: it runs from the command
//     line in this step), a request that fails the allow-list check (parseStepRequest, the host copy) is refused; all three unclaimed. An F1 or F5
//     request is claimed, F1 is frozen with the pool and the code pins of the installed tree by the requesting owner (ruling R6 of S15), F5 runs in process;
//   - every F5_REFRESH_MS while the step has a golive record, F5's timed refresh (S15-R7, ruling T10 c6: it writes an event only on a difference).
//   Before that, a request claimed more than STALE_CLAIM_MS ago (a restart left it behind) is refused (ruling R9), each on its own.
// The late part runs where populationTick ran the whole tick (after screening, before the re-judge, behind every gate): the oldest F3 or F4
// request is claimed and run in process with arguments built from the PARSED parameters only (F4 keeps the S7-R6 courtesy: it is behind it).
// The request is marked done (exit 0) or refused with a fixed reason.
// Anti-gaming and the boundary: no request value reaches a shell, a ref name or a path except through the typed, range-checked parameters; the
// functions' output and error lines are dropped (they write their own scrubbed events); every reason and log line here is a fixed text (a function
// name and an exit code at most), never an error text, an id or a value. Never throws.
// Step 16 (S16-R1..R4, R2, R7; S16-R10 item 8): the plan of a frozen schema 2 step advances in the early part (steps/plan.ts planTick, at most one action;
// it also removes the trial root of an ended step, so it runs when no step governs too). Every request that carries a phase, and the owner's `stop`, is the
// plan's: neither part serves it here, and the stale-claim refusal skips it (a claimed build runs for hours; planTick reads its end and its unit). The F2 and
// F6 refusals apply to the unphased forms only: F2 without a phase stays command-line only, F6 without parameters (step 15's form) too; the site's F6
// `result` (S16-R7) runs in process here. The owner's F1 freeze takes schema 2 rules too (S16-R2): a reserve pool's hash and count are filled in from the
// installed tree, a build pool is frozen without a pool hash (S16-R3). publish() redacts every secret form before the step scrubber (item 8).
// Import cycle: selfimprove.ts → this module → f3..f5 → scrub.ts → selfimprove.ts. No imported binding is used at the top level here.

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { runnerPaths } from '../config.ts';
import { onceADay } from '../oneoff.ts';
import { parseStepRequest, parseStepRules, STEP_TEXT_BOUNDS } from '../stepcli.ts';
import type { StepPendingRequest, StepStateAnswer } from '../stepcli.ts';
import type { AnyStepRules, StepRequestParams } from '../../../shared/contracts/src/evolve-steps.ts';
import { redactSecrets } from '../gates.ts';
import { buildPoolOf, checkPool, codePins, resolvePool, rulesSha256 } from './rules.ts';
import { stepScrubber } from './scrub.ts';
import { planTick } from './plan.ts';
import type { PlanDeps } from './plan.ts';
import * as f6 from './f6-release.ts';
import * as f3 from './f3-calibrate.ts';
import * as f4 from './f4-review.ts';
import * as f5 from './f5-golive.ts';

export type StepTickResult = 'none' | 'served' | 'published';
/** rulings T10 I2, N1: `early` runs before selfImproveTick's gates (a pause or loop stop still holds it), `late` behind them; `all` (tests) is the early part, then the late part when it did nothing */
export type StepTickPart = 'early' | 'late';
type Fn = (fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void) => Promise<number>;
type Served = 'F3' | 'F4' | 'F5' | 'F6';

/** how often F5 refreshes the go-live line while the step has a golive record */
export const F5_REFRESH_MS = 10 * 60_000;
/** ruling R9: a request claimed longer ago than this was left behind by a restart */
export const STALE_CLAIM_MS = 60 * 60_000;
/**
 * a part that found nothing to do is known `none` this long (no CLI call; the tick's early returns wait for the late part), the early part never
 * while F5 is due. A fully idle runner then passes populationTick's early returns once per window, so a request waits at most this long
 */
export const STEP_TICK_QUIET_MS = 5 * 60_000;
/** review M1: with no step at all the late part is known `none` this long (its F3 and F4 requests need a step that already exists) */
export const STEP_NONE_QUIET_MS = 60 * 60_000;
/** ledger N2: with no step at all the early part is known `none` only this long (a draft created on the site is published within it) */
export const STEP_NONE_EARLY_QUIET_MS = 5 * 60_000;

/** the fixed reasons a request is refused with (each at most 300 characters, the column's cap; none quotes a value) */
export const TICK_REASONS = {
  restarted: 'the runner restarted while serving it',
  f2: 'F2 runs from the command line only',
  f6: 'F6 runs from the command line in this step',
  invalid: 'the request is not valid: its function or its parameters are outside the allow-list',
  refused: (fn: string) => `${fn} refused or failed (exit 1); see the step's events`,
  usage: (fn: string) => `${fn} refused the arguments a request can carry (exit 2); run it from the command line`,
  failed: (fn: string) => `${fn} failed`,
  threw: (fn: string) => `${fn} stopped with an error`,
  poolUnreadable: 'the pool cannot be resolved from the installed bench files',
  poolDiffers: 'the pool resolves to another hash or count than the rules name',
  poolBase: 'the reserve\'s base is not the rules\' bench base',
  pinsUnreadable: 'the code pins cannot be computed from the installed tree',
  freezeRefused: (word: string) => `the freeze was refused (${word})`,
} as const;

const TEXTS = {
  unread: 'step tick: the step state cannot be read; nothing served (it is read again later)',
  notPublished: 'step tick: the pending design is not published (the step scrubber cannot be built, or the text is empty); requests are still served',
  failed: 'step tick: stopped with an error (details withheld); it runs again later',
  staleFailed: 'step tick: a request claimed over an hour ago could not be refused (details withheld); it is tried again later',
  hashDiffers: 'step tick: the server\'s rules hash differs from the runner\'s (the host copy of canonicalJson has drifted)',
  publishFailed: 'step tick: the pending design could not be published (details withheld); the plan goes on, the publish is tried again later',
};

/**
 * the part (default `all`), where the tree and the steps' directories are, the steps flag (read from config when left out), the step functions and
 * F5's timed refresh (tests pass fakes)
 */
export type StepTickDeps = {
  steps?: boolean; part?: StepTickPart | 'all'; root?: string; stepsDir?: string; fns?: Partial<Record<Served, Fn>>;
  refreshF5?: (fx: RunnerEffects) => Promise<{ code: number; wrote: boolean }>;
  /** the plan's own dependencies (steps/plan.ts; root and stepsDir default to the tick's) */
  plan?: PlanDeps;
};

type PartMemo = { noneAt?: number; quietMs: number };
type Memo = { early: PartMemo; late: PartMemo; golive: boolean; f5At?: number };
const memos = new WeakMap<RunnerEffects, Memo>();
const memoOf = (fx: RunnerEffects): Memo => {
  const m = memos.get(fx) ?? { early: { quietMs: STEP_TICK_QUIET_MS }, late: { quietMs: STEP_TICK_QUIET_MS }, golive: false };
  memos.set(fx, m);
  return m;
};
const f5Due = (m: Memo, now: number): boolean => m.golive && (m.f5At === undefined || now - m.f5At >= F5_REFRESH_MS);

/** tests only: the dependencies a tick of this fx uses when its caller (selfimprove.ts) passes none; production never sets them */
const testDeps = new WeakMap<RunnerEffects, StepTickDeps>();
export function setStepTickTestDeps(fx: RunnerEffects, deps: StepTickDeps): void { testDeps.set(fx, deps); }

/** `none` within the quiet window of a part that found nothing to do (the early part: unless the F5 refresh is due); else null (the tick reads) */
export function stepTickKnown(fx: RunnerEffects, part: StepTickPart | 'all' = 'all'): 'none' | null {
  const m = memos.get(fx);
  if (!m) return null;
  const now = fx.now();
  const quiet = (p: PartMemo): boolean => p.noneAt !== undefined && now - p.noneAt < p.quietMs;
  const early = quiet(m.early) && !f5Due(m, now);
  if (part === 'early') return early ? 'none' : null;
  if (part === 'late') return quiet(m.late) ? 'none' : null;
  return early && quiet(m.late) ? 'none' : null;
}

/** a cut that never leaves half a surrogate pair (the CLI refuses a lone one) */
const cut = (s: string, n: number): string => {
  if (s.length <= n) return s;
  const t = s.slice(0, n);
  return /[\uD800-\uDBFF]$/.test(t) ? t.slice(0, -1) : t;
};
/** a CLI refusal word, or nothing (it goes into a stored reason) */
const word = (x: unknown): string => (typeof x === 'string' && /^[a-z_]{1,40}$/.test(x) ? x : 'refused');

export async function stepTick(fx: RunnerEffects, deps: StepTickDeps = {}): Promise<StepTickResult> {
  try {
    const d: StepTickDeps = { ...testDeps.get(fx), ...deps };
    const steps = d.steps ?? ((await fx.missions.config()).steps === true);
    if (!steps) return 'none';
    const part = d.part ?? 'all';
    if (part !== 'all') return await runPart(fx, d, part);
    const e = await runPart(fx, d, 'early');
    return e !== 'none' ? e : await runPart(fx, d, 'late');
  } catch {
    onceADay(fx, 'step-tick-failed', TEXTS.failed);
    return 'none';
  }
}

async function runPart(fx: RunnerEffects, d: StepTickDeps, part: StepTickPart): Promise<StepTickResult> {
  const m = memoOf(fx);
  const pm = m[part];
  try {
    if (stepTickKnown(fx, part) === 'none') return 'none';
    const r = await (part === 'early' ? early(fx, d, m) : late(fx, d));
    if (r === 'nostep') { pm.noneAt = fx.now(); pm.quietMs = part === 'early' ? STEP_NONE_EARLY_QUIET_MS : STEP_NONE_QUIET_MS; return 'none'; }
    if (r === 'none') { pm.noneAt = fx.now(); pm.quietMs = STEP_TICK_QUIET_MS; } else delete pm.noneAt;
    return r;
  } catch {
    onceADay(fx, 'step-tick-failed', TEXTS.failed);
    pm.noneAt = fx.now();
    pm.quietMs = STEP_TICK_QUIET_MS;
    return 'none';
  }
}

async function readState(fx: RunnerEffects): Promise<StepStateAnswer | null> {
  try { return await fx.missions.stepState(); } catch { onceADay(fx, 'step-tick-unread', TEXTS.unread); return null; }
}

/** a request of the plan (S16-R1, R4): one that carries a phase, or the owner's `stop`; planTick serves it, never serve() */
const isPlan = (q: { fn: string; phase?: unknown }): boolean => (q.phase !== null && q.phase !== undefined) || q.fn === 'stop';

/**
 * which part answers a request, and how: an unphased F2, F6 in step 15's form (no parameters) and a request outside the allow-list are refused unclaimed by the
 * early part; the plan's requests are planTick's (`plan`: neither part takes them)
 */
type Kind = 'f2' | 'f6' | 'invalid' | 'early' | 'late' | 'plan';
function kindOf(q: StepPendingRequest): Kind {
  if (isPlan(q)) return 'plan';
  if (q.fn === 'F2') return 'f2';
  // F6 now carries a `kind` (S16-R7): a step 15 request with no parameters at all is still refused as F6, not as invalid; the site's `result` runs early
  if (parsed(q.fn, q.params) === null) return q.fn === 'F6' && Object.keys(q.params).length === 0 ? 'f6' : 'invalid';
  return q.fn === 'F3' || q.fn === 'F4' ? 'late' : 'early';
}

const rootOf = (d: StepTickDeps): string => d.root ?? fileURLToPath(new URL('../../..', import.meta.url));

/** planTick's dependencies: the tick's tree and steps' directory unless the test's own say otherwise */
const planDeps = (d: StepTickDeps): PlanDeps => ({ root: rootOf(d), ...(d.stepsDir !== undefined ? { stepsDir: d.stepsDir } : {}), ...d.plan });

async function early(fx: RunnerEffects, d: StepTickDeps, m: Memo): Promise<StepTickResult | 'nostep'> {
  const s = await readState(fx);
  if (!s) return 'none';
  const step = s.step;
  if (!step) {
    m.golive = false;
    // S16-R4: the trial root of an ended step is removed also when no step governs (after a close, usually none does)
    return (await planTick(fx, s, planDeps(d))) === 'served' ? 'served' : 'nostep';
  }
  m.golive = step.golive !== null;
  const now = fx.now();

  // ruling R9: a claim older than an hour was left by a restart (this runner serves a request within one tick); each on its own (review M3). Step 16: a claim of
  // the plan is skipped (a build's claim lasts as long as its unit; planTick reads the unit and the end, and always writes the failed mark of what it refuses)
  for (const c of s.claimed ?? []) {
    if (isPlan(c) || !(now - Date.parse(c.claimedAt) > STALE_CLAIM_MS)) continue;
    try {
      const r = await fx.missions.stepRequest({ id: c.id, state: 'refused', reason: TICK_REASONS.restarted });
      fx.log(`step tick: step ${step.number}: a ${c.fn} request claimed over an hour ago ${r.ok ? 'is refused' : 'could not be refused'} (the runner restarted while serving it)`);
    } catch {
      onceADay(fx, 'step-tick-stale-claim', TEXTS.staleFailed);
    }
  }

  // S15-R3: a pending draft is scrubbed and published, the governing step's first, else a newer draft's (review I1: it is published, but it governs
  // nothing: its requests wait until it governs); a publish the CLI refuses ends this part's tick (review M7). Step 16 (final review M5): a publish that
  // is refused or throws still lets the plan act in that tick (its stop, its phases), so a draft that never publishes cannot starve it
  const draft = step.designState === 'pending-scrub' ? step : s.pendingDraft?.designState === 'pending-scrub' ? s.pendingDraft : null;
  if (draft) {
    let p: 'published' | 'refused' | 'skipped' | 'threw';
    try { p = await publish(fx, rootOf(d), d.stepsDir ?? join(runnerPaths().root, 'steps'), draft); } catch { p = 'threw'; }
    if (p === 'published') return 'published';
    if (p === 'refused' || p === 'threw') {
      if (p === 'threw') onceADay(fx, `step-tick-publish-failed-${draft.number}`, TEXTS.publishFailed);
      return (await planTick(fx, s, planDeps(d))) === 'served' ? 'served' : 'none';
    }
    onceADay(fx, `step-tick-unpublished-${draft.number}`, TEXTS.notPublished);
  }

  // S16-R1..R4: the plan of a frozen schema 2 step, at most one action (and the ended steps' trial roots)
  if ((await planTick(fx, s, planDeps(d))) === 'served') return 'served';

  // the oldest request this part answers
  const q = s.requests.find((r) => kindOf(r) !== 'late' && kindOf(r) !== 'plan');
  if (q) {
    await serve(fx, d, step.number, q, kindOf(q), m);
    return 'served';
  }

  // S15-R7: the go-live line is recomputed every F5_REFRESH_MS while the step has a golive record (a failed run waits for the next window too);
  // ruling T10 c6: the refresh writes an event (and a log line) only when something differs from the last one
  if (f5Due(m, now)) {
    m.f5At = now;
    let r: { code: number | 'threw'; wrote: boolean };
    try { r = await (d.refreshF5 ?? f5.refresh)(fx); } catch { r = { code: 'threw', wrote: false }; }
    if (r.code === 'threw') onceADay(fx, 'step-tick-f5-threw', `step tick: step ${step.number}: F5's refresh stopped with an error (details withheld)`);
    else if (r.code !== 0 && !r.wrote) onceADay(fx, 'step-tick-f5-nonzero', `step tick: step ${step.number}: F5's refresh exited ${r.code} and wrote nothing`);
    if (!r.wrote) return 'none';
    fx.log(`step tick: step ${step.number}: F5 refreshed the go-live line (exit ${r.code})`);
    return 'served';
  }
  return 'none';
}

async function late(fx: RunnerEffects, d: StepTickDeps): Promise<StepTickResult | 'nostep'> {
  const s = await readState(fx);
  if (!s) return 'none';
  if (!s.step) return 'nostep';
  const q = s.requests.find((r) => kindOf(r) === 'late');
  if (!q) return 'none';
  await serve(fx, d, s.step.number, q, 'late', null);
  return 'served';
}

async function publish(fx: RunnerEffects, root: string, stepsDir: string, step: { number: number; title: string; goal: string; designMd: string | null }): Promise<'published' | 'refused' | 'skipped'> {
  let clean: (s: string) => string;
  try {
    const scrubber = stepScrubber(root, stepsDir);
    // S16-R10 item 8: every form of a secret value is redacted first (as F6 does), then the step scrubber; secrets that cannot be read publish nothing (fail closed)
    const secrets = await Promise.resolve().then(() => fx.secrets());
    if (!Array.isArray(secrets) || secrets.length === 0) return 'skipped';
    clean = (t: string) => scrubber(redactSecrets(t, secrets));
  } catch { return 'skipped'; }
  const scrub = clean;
  const B = STEP_TEXT_BOUNDS;
  const designMd = cut(scrub(step.designMd ?? ''), B.designMd);
  if (designMd.trim() === '') return 'skipped';
  const title = cut(scrub(step.title), B.title), goal = cut(scrub(step.goal), B.goal);
  const r = await fx.missions.stepPublish({ number: step.number, designMd, ...(title.trim() !== '' ? { title } : {}), ...(goal.trim() !== '' ? { goal } : {}) });
  if (!r.ok) { fx.log(`step tick: step ${step.number}: the design was not published (${word(r.refusal.error)})`); return 'refused'; }
  const changed = [designMd !== step.designMd, title !== step.title, goal !== step.goal].filter(Boolean).length;
  fx.log(`step tick: step ${step.number}: the design is published (${changed} of 3 texts changed by the scrubber)`);
  return 'published';
}

/** the request as the allow-list reads it: the row's function with its stored parameters (a parameter named fn is no parameter); null when it fails */
function parsed(fn: string, params: Record<string, unknown>): Req15 | null {
  if (Object.hasOwn(params, 'fn')) return null;
  try {
    const p = parseStepRequest({ ...params, fn });
    if (p.fn !== fn) return null;
    // the plan's requests (F2's build, F3 select, F6 with a phase, `plan`, `stop`) are planTick's (they carry a phase, or are `stop`): never served here
    if (p.fn === 'F2' || p.fn === 'plan' || p.fn === 'stop' || (p.fn === 'F3' && 'mode' in p) || (p.fn === 'F6' && p.phase !== undefined)) return null;
    return p;
  } catch { return null; }
}
/** the requests this tick serves: F1 (schema 1, or schema 2 in the draft form), F3's calibration form, F4, F5 and the owner's F6 `result` (no phase) */
type Req15 = { fn: 'F1'; rules: AnyStepRules } | { fn: 'F3'; base: string; n: number } | Extract<StepRequestParams, { fn: 'F4' | 'F5' | 'F6' }>;

async function serve(fx: RunnerEffects, d: StepTickDeps, number: number, q: StepPendingRequest, kind: Kind, m: Memo | null): Promise<void> {
  const finish = async (id: string, reason: string | null, what: string): Promise<void> => {
    const r = await fx.missions.stepRequest(reason === null ? { id, state: 'done' } : { id, state: 'refused', reason });
    fx.log(`step tick: step ${number}: a ${what} request ${reason === null ? 'is done' : 'is refused'}${r.ok ? '' : ' (the mark was refused)'}`);
  };
  if (kind === 'f2') return finish(q.id, TICK_REASONS.f2, 'F2');
  if (kind === 'invalid') return finish(q.id, TICK_REASONS.invalid, q.fn);
  if (kind === 'f6') return finish(q.id, TICK_REASONS.f6, 'F6');
  const c = await fx.missions.stepRequest({ id: q.id, state: 'claimed' });
  if (!c.ok) { fx.log(`step tick: step ${number}: a ${q.fn} request could not be claimed (${word(c.refusal.error)}); nothing ran`); return; }
  // what runs is what the claim answered (the row under its lock), checked again (and in the part that claimed it)
  const p = c.fn === q.fn ? parsed(c.fn, c.params) : null;
  if (p === null) return finish(q.id, TICK_REASONS.invalid, q.fn);
  let reason: string | null;
  if (p.fn === 'F1') {
    try { reason = await freeze(fx, rootOf(d), number, p.rules, c.requestedBy); } catch { reason = TICK_REASONS.threw('F1'); }
  } else {
    const args = p.fn === 'F3' ? ['--base', p.base, '--n', String(p.n)]
      : p.fn === 'F4' ? [...(p.from !== undefined && p.to !== undefined ? ['--from', p.from, '--to', p.to] : []), ...(p.model ? ['--model'] : [])]
      : p.fn === 'F6' ? ['--result', '--step', String(number)]
      : [];
    if (p.fn === 'F5' && m) m.f5At = fx.now();
    let code: number | 'threw';
    try { code = await runFn(fx, d, p.fn, args); } catch { code = 'threw'; }
    reason = code === 0 ? null : code === 1 ? TICK_REASONS.refused(p.fn) : code === 2 ? TICK_REASONS.usage(p.fn) : code === 'threw' ? TICK_REASONS.threw(p.fn) : TICK_REASONS.failed(p.fn);
  }
  return finish(q.id, reason, p.fn);
}

/** F3..F6 in process; the output and error lines are dropped (the functions store their own scrubbed events). F6 is the owner's `result` (S16-R7) */
async function runFn(fx: RunnerEffects, deps: StepTickDeps, fn: Served, args: string[]): Promise<number> {
  const real: Record<Served, Fn> = { F3: f3.run, F4: f4.run, F5: f5.run, F6: f6.run };
  const f = deps.fns?.[fn] ?? real[fn];
  return f(fx, args, () => {}, () => {});
}

/**
 * ruling R6 of S15: the owner's site freeze. The pool and the pins come from the installed tree, as `axion-evolve step freeze` computes them; null = frozen.
 * Step 16 (S16-R2, R3): schema 2 rules come in the draft form. A reserve pool's poolSha256 and poolCount are filled in from the pool resolved here (the
 * site never sends a hash it cannot compute), and the hash is of the filled-in rules; a build pool is frozen as it is (version 1 holds no pool hash).
 */
async function freeze(fx: RunnerEffects, root: string, number: number, draft: AnyStepRules, by: string): Promise<string | null> {
  let rules: AnyStepRules = draft;
  let pool: { sha256: string; count: number } | null = null;
  if (buildPoolOf(draft) === null) {
    try { pool = resolvePool(draft, root); } catch { return TICK_REASONS.poolUnreadable; }
    if (draft.schema === 2 && draft.pool.source === 'reserve') {
      try { rules = parseStepRules({ ...draft, pool: { ...draft.pool, poolSha256: pool.sha256, poolCount: pool.count } }, 'frozen'); } catch { return TICK_REASONS.poolDiffers; }
    } else if (draft.schema === 1 && (pool.sha256 !== draft.pool.poolSha256 || pool.count !== draft.pool.poolCount)) return TICK_REASONS.poolDiffers;
    if (checkPool(rules, root) !== 'ok') return TICK_REASONS.poolBase;
  }
  let pins: Record<string, string>;
  try { pins = codePins(root); } catch { return TICK_REASONS.pinsUnreadable; }
  const r = await fx.missions.stepFreeze({ number, rules, codePins: pins, by });
  if (!r.ok) return TICK_REASONS.freezeRefused(word(r.refusal.error));
  if (r.sha256 !== rulesSha256(rules)) fx.log(TEXTS.hashDiffers);
  fx.log(`step tick: step ${number}: rules version ${r.version} frozen for the owner (${pool === null ? 'a build pool, pinned after its build' : `pool ${pool.count} tasks`}, ${Object.keys(pins).length} code pins)`);
  return null;
}
