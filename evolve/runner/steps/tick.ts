// Evolution step 15 (S15-R1, R3, R7, rulings R6, R9 and T10 I2): the step tick, in two parts, only when the image's config reports `steps: true`.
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
//     request is claimed, F1 is frozen with the pool and the code pins of the installed tree by the requesting owner (ruling R6), F5 runs in process;
//   - every F5_REFRESH_MS while the step has a golive record, F5's timed refresh (S15-R7, ruling T10 c6: it writes an event only on a difference).
//   Before that, a request claimed more than STALE_CLAIM_MS ago (a restart left it behind) is refused (ruling R9), each on its own.
// The late part runs where populationTick ran the whole tick (after screening, before the re-judge, behind every gate): the oldest F3 or F4
// request is claimed and run in process with arguments built from the PARSED parameters only (F4 keeps the S7-R6 courtesy: it is behind it).
// The request is marked done (exit 0) or refused with a fixed reason.
// Anti-gaming and the boundary: no request value reaches a shell, a ref name or a path except through the typed, range-checked parameters; the
// functions' output and error lines are dropped (they write their own scrubbed events); every reason and log line here is a fixed text (a function
// name and an exit code at most), never an error text, an id or a value. Never throws.
// Import cycle: selfimprove.ts → this module → f3..f5 → scrub.ts → selfimprove.ts. No imported binding is used at the top level here.

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { runnerPaths } from '../config.ts';
import { onceADay } from '../oneoff.ts';
import { parseStepRequest, STEP_TEXT_BOUNDS } from '../stepcli.ts';
import type { StepPendingRequest, StepStateAnswer } from '../stepcli.ts';
import type { StepRequestParams, StepRules } from '../../../shared/contracts/src/evolve-steps.ts';
import { checkPool, codePins, resolvePool, rulesSha256 } from './rules.ts';
import { stepScrubber } from './scrub.ts';
import * as f3 from './f3-calibrate.ts';
import * as f4 from './f4-review.ts';
import * as f5 from './f5-golive.ts';

export type StepTickResult = 'none' | 'served' | 'published';
/** rulings T10 I2, N1: `early` runs before selfImproveTick's gates (a pause or loop stop still holds it), `late` behind them; `all` (tests) is the early part, then the late part when it did nothing */
export type StepTickPart = 'early' | 'late';
type Fn = (fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void) => Promise<number>;
type Served = 'F3' | 'F4' | 'F5';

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
};

/**
 * the part (default `all`), where the tree and the steps' directories are, the steps flag (read from config when left out), the step functions and
 * F5's timed refresh (tests pass fakes)
 */
export type StepTickDeps = {
  steps?: boolean; part?: StepTickPart | 'all'; root?: string; stepsDir?: string; fns?: Partial<Record<Served, Fn>>;
  refreshF5?: (fx: RunnerEffects) => Promise<{ code: number; wrote: boolean }>;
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

/** which part answers a request, and how: F2, F6 and a request outside the allow-list are refused unclaimed by the early part */
type Kind = 'f2' | 'f6' | 'invalid' | 'early' | 'late';
function kindOf(q: StepPendingRequest): Kind {
  if (q.fn === 'F2') return 'f2';
  // F6 now carries a `kind` (S16-R7): a step 15 request with no parameters at all is still refused as F6, not as invalid
  if (parsed(q.fn, q.params) === null) return q.fn === 'F6' && Object.keys(q.params).length === 0 ? 'f6' : 'invalid';
  if (q.fn === 'F6') return 'f6';
  return q.fn === 'F3' || q.fn === 'F4' ? 'late' : 'early';
}

const rootOf = (d: StepTickDeps): string => d.root ?? fileURLToPath(new URL('../../..', import.meta.url));

async function early(fx: RunnerEffects, d: StepTickDeps, m: Memo): Promise<StepTickResult | 'nostep'> {
  const s = await readState(fx);
  if (!s) return 'none';
  const step = s.step;
  if (!step) { m.golive = false; return 'nostep'; }
  m.golive = step.golive !== null;
  const now = fx.now();

  // ruling R9: a claim older than an hour was left by a restart (this runner serves a request within one tick); each on its own (review M3)
  for (const c of s.claimed ?? []) {
    if (!(now - Date.parse(c.claimedAt) > STALE_CLAIM_MS)) continue;
    try {
      const r = await fx.missions.stepRequest({ id: c.id, state: 'refused', reason: TICK_REASONS.restarted });
      fx.log(`step tick: step ${step.number}: a ${c.fn} request claimed over an hour ago ${r.ok ? 'is refused' : 'could not be refused'} (the runner restarted while serving it)`);
    } catch {
      onceADay(fx, 'step-tick-stale-claim', TEXTS.staleFailed);
    }
  }

  // S15-R3: a pending draft is scrubbed and published, the governing step's first, else a newer draft's (review I1: it is published, but it governs
  // nothing: its requests wait until it governs); a publish the CLI refuses ends this part's tick (review M7)
  const draft = step.designState === 'pending-scrub' ? step : s.pendingDraft?.designState === 'pending-scrub' ? s.pendingDraft : null;
  if (draft) {
    const p = await publish(fx, rootOf(d), d.stepsDir ?? join(runnerPaths().root, 'steps'), draft);
    if (p === 'published') return 'published';
    if (p === 'refused') return 'none';
    onceADay(fx, `step-tick-unpublished-${draft.number}`, TEXTS.notPublished);
  }

  // the oldest request this part answers
  const q = s.requests.find((r) => kindOf(r) !== 'late');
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
  let scrub: (s: string) => string;
  try { scrub = stepScrubber(root, stepsDir); } catch { return 'skipped'; }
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
    // schema 2 rules and the plan's requests (F2's build, F3 select, `plan`, `stop`) are not served here yet: as in step 15 they are outside the allow-list
    if (p.fn === 'F1') return p.rules.schema === 1 ? { fn: 'F1', rules: p.rules } : null;
    if (p.fn === 'F2' || p.fn === 'plan' || p.fn === 'stop' || (p.fn === 'F3' && 'mode' in p)) return null;
    return p;
  } catch { return null; }
}
/** the requests step 15's tick serves: schema 1 rules for F1, F3's calibration form */
type Req15 = { fn: 'F1'; rules: StepRules } | { fn: 'F3'; base: string; n: number } | Extract<StepRequestParams, { fn: 'F4' | 'F5' | 'F6' }>;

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
  if (p.fn === 'F6') return finish(q.id, TICK_REASONS.f6, 'F6');
  let reason: string | null;
  if (p.fn === 'F1') {
    try { reason = await freeze(fx, rootOf(d), number, p.rules, c.requestedBy); } catch { reason = TICK_REASONS.threw('F1'); }
  } else {
    const args = p.fn === 'F3' ? ['--base', p.base, '--n', String(p.n)]
      : p.fn === 'F4' ? [...(p.from !== undefined && p.to !== undefined ? ['--from', p.from, '--to', p.to] : []), ...(p.model ? ['--model'] : [])]
      : [];
    if (p.fn === 'F5' && m) m.f5At = fx.now();
    let code: number | 'threw';
    try { code = await runFn(fx, d, p.fn, args); } catch { code = 'threw'; }
    reason = code === 0 ? null : code === 1 ? TICK_REASONS.refused(p.fn) : code === 2 ? TICK_REASONS.usage(p.fn) : code === 'threw' ? TICK_REASONS.threw(p.fn) : TICK_REASONS.failed(p.fn);
  }
  return finish(q.id, reason, p.fn);
}

/** F3..F5 in process; the output and error lines are dropped (the functions store their own scrubbed events) */
async function runFn(fx: RunnerEffects, deps: StepTickDeps, fn: Served, args: string[]): Promise<number> {
  const real: Record<Served, Fn> = { F3: f3.run, F4: f4.run, F5: f5.run };
  const f = deps.fns?.[fn] ?? real[fn];
  return f(fx, args, () => {}, () => {});
}

/** ruling R6: the owner's site freeze. The pool and the pins come from the installed tree, as `axion-evolve step freeze` computes them; null = frozen */
async function freeze(fx: RunnerEffects, root: string, number: number, rules: StepRules, by: string): Promise<string | null> {
  let pool;
  try { pool = resolvePool(rules, root); } catch { return TICK_REASONS.poolUnreadable; }
  if (pool.sha256 !== rules.pool.poolSha256 || pool.count !== rules.pool.poolCount) return TICK_REASONS.poolDiffers;
  if (checkPool(rules, root) !== 'ok') return TICK_REASONS.poolBase;
  let pins: Record<string, string>;
  try { pins = codePins(root); } catch { return TICK_REASONS.pinsUnreadable; }
  const r = await fx.missions.stepFreeze({ number, rules, codePins: pins, by });
  if (!r.ok) return TICK_REASONS.freezeRefused(word(r.refusal.error));
  if (r.sha256 !== rulesSha256(rules)) fx.log(TEXTS.hashDiffers);
  fx.log(`step tick: step ${number}: rules version ${r.version} frozen for the owner (pool ${pool.count} tasks, ${Object.keys(pins).length} code pins)`);
  return null;
}
