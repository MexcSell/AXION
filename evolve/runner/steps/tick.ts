// Evolution step 15 (S15-R1, R3, R7, rulings R6 and R9): the step tick. selfimprove.ts populationTick calls it in an idle tick, after the screening
// and before the re-judge, only when the image's config reports `steps: true`. Per tick it does at most one of these (in this order):
//   - publish a `pending-scrub` design: the design, title and goal pass the step scrubber, then `step-publish` (S15-R3; a scrubber that cannot be
//     built publishes nothing: fail closed, and the requests are still served);
//   - serve the oldest pending request: F2 is refused (CLI only, design I7); the stored `{fn, ...params}` is checked again against the allow-list
//     (parseStepRequest, the host copy); a request that fails is refused unclaimed; otherwise it is claimed, F1 is frozen with the pool and the code
//     pins of the installed tree by the requesting owner (ruling R6), F3..F6 run in process with arguments built from the PARSED parameters only,
//     and the request is marked done (exit 0) or refused with a fixed reason;
//   - every F5_REFRESH_MS while the step has a golive record, run F5 to refresh the go-live line and its stale flag (S15-R7).
// Before that, a request claimed more than STALE_CLAIM_MS ago (a restart left it behind) is refused (ruling R9).
// Anti-gaming and the boundary: no request value reaches a shell, a ref name or a path except through the typed, range-checked parameters; the
// functions' output and error lines are dropped (they write their own scrubbed events); every reason and log line here is a fixed text (a function
// name and an exit code at most), never an error text, an id or a value. Never throws.
// Import cycle: selfimprove.ts → this module → f3..f6 → scrub.ts → selfimprove.ts. No imported binding is used at the top level here.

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
import * as f6 from './f6-release.ts';

export type StepTickResult = 'none' | 'served' | 'published';
type Fn = (fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void) => Promise<number>;
type Served = 'F3' | 'F4' | 'F5' | 'F6';

/** how often F5 refreshes the go-live line while the step has a golive record */
export const F5_REFRESH_MS = 10 * 60_000;
/** ruling R9: a request claimed longer ago than this was left behind by a restart */
export const STALE_CLAIM_MS = 60 * 60_000;
/**
 * a tick that found nothing to do is known `none` this long (no CLI call; the tick's early returns wait for it), never while F5 is due. A fully idle
 * runner then passes populationTick's early returns once per window (its bench-stop, one-off and step reads), so a request waits at most this long
 */
export const STEP_TICK_QUIET_MS = 5 * 60_000;

/** the fixed reasons a request is refused with (each at most 300 characters, the column's cap; none quotes a value) */
export const TICK_REASONS = {
  restarted: 'the runner restarted while serving it',
  f2: 'F2 runs from the command line only',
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
  hashDiffers: 'step tick: the server\'s rules hash differs from the runner\'s (the host copy of canonicalJson has drifted)',
};

/** where the tree and the steps' directories are, the steps flag (read from config when left out), and the step functions (tests pass fakes) */
export type StepTickDeps = { steps?: boolean; root?: string; stepsDir?: string; fns?: Partial<Record<Served, Fn>> };

type Memo = { noneAt?: number; golive: boolean; f5At?: number };
const memos = new WeakMap<RunnerEffects, Memo>();
const memoOf = (fx: RunnerEffects): Memo => {
  const m = memos.get(fx) ?? { golive: false };
  memos.set(fx, m);
  return m;
};
const f5Due = (m: Memo, now: number): boolean => m.golive && (m.f5At === undefined || now - m.f5At >= F5_REFRESH_MS);

/** `none` within STEP_TICK_QUIET_MS of a tick that found nothing to do, unless the F5 refresh is due; else null (unknown: the tick reads) */
export function stepTickKnown(fx: RunnerEffects): 'none' | null {
  const m = memos.get(fx);
  if (!m || m.noneAt === undefined) return null;
  const now = fx.now();
  return now - m.noneAt < STEP_TICK_QUIET_MS && !f5Due(m, now) ? 'none' : null;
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
    const steps = deps.steps ?? ((await fx.missions.config()).steps === true);
    if (!steps) return 'none';
    if (stepTickKnown(fx) === 'none') return 'none';
    const m = memoOf(fx);
    const r = await tick(fx, deps, m);
    if (r === 'none') m.noneAt = fx.now(); else delete m.noneAt;
    return r;
  } catch {
    onceADay(fx, 'step-tick-failed', TEXTS.failed);
    memoOf(fx).noneAt = fx.now();
    return 'none';
  }
}

async function tick(fx: RunnerEffects, deps: StepTickDeps, m: Memo): Promise<StepTickResult> {
  const root = deps.root ?? fileURLToPath(new URL('../../..', import.meta.url));
  const stepsDir = deps.stepsDir ?? join(runnerPaths().root, 'steps');
  let s: StepStateAnswer;
  try { s = await fx.missions.stepState(); } catch { onceADay(fx, 'step-tick-unread', TEXTS.unread); return 'none'; }
  const step = s.step;
  if (!step) { m.golive = false; return 'none'; }
  m.golive = step.golive !== null;
  const now = fx.now();

  // ruling R9: a claim older than an hour was left by a restart (this runner serves a request within one tick)
  for (const c of s.claimed) {
    if (now - Date.parse(c.claimedAt) > STALE_CLAIM_MS) {
      const r = await fx.missions.stepRequest({ id: c.id, state: 'refused', reason: TICK_REASONS.restarted });
      fx.log(`step tick: step ${step.number}: a ${c.fn} request claimed over an hour ago ${r.ok ? 'is refused' : 'could not be refused'} (the runner restarted while serving it)`);
    }
  }

  // S15-R3: a pending draft is scrubbed and published
  if (step.designState === 'pending-scrub') {
    const p = await publish(fx, root, stepsDir, step);
    if (p) return 'published';
    onceADay(fx, `step-tick-unpublished-${step.number}`, TEXTS.notPublished);
  }

  // the oldest pending request
  const q = s.requests[0];
  if (q) {
    await serve(fx, deps, root, step.number, q, m);
    return 'served';
  }

  // S15-R7: the go-live line is recomputed every F5_REFRESH_MS while the step has a golive record (a failed run waits for the next window too)
  if (f5Due(m, now)) {
    m.f5At = now;
    const code = await runFn(fx, deps, 'F5', []);
    fx.log(`step tick: step ${step.number}: F5 refreshed the go-live line (exit ${code})`);
    return 'served';
  }
  return 'none';
}

async function publish(fx: RunnerEffects, root: string, stepsDir: string, step: NonNullable<StepStateAnswer['step']>): Promise<boolean> {
  let scrub: (s: string) => string;
  try { scrub = stepScrubber(root, stepsDir); } catch { return false; }
  const B = STEP_TEXT_BOUNDS;
  const designMd = cut(scrub(step.designMd ?? ''), B.designMd);
  if (designMd.trim() === '') return false;
  const title = cut(scrub(step.title), B.title), goal = cut(scrub(step.goal), B.goal);
  const r = await fx.missions.stepPublish({ number: step.number, designMd, ...(title.trim() !== '' ? { title } : {}), ...(goal.trim() !== '' ? { goal } : {}) });
  if (!r.ok) { fx.log(`step tick: step ${step.number}: the design was not published (${word(r.refusal.error)})`); return false; }
  const changed = [designMd !== step.designMd, title !== step.title, goal !== step.goal].filter(Boolean).length;
  fx.log(`step tick: step ${step.number}: the design is published (${changed} of 3 texts changed by the scrubber)`);
  return true;
}

/** the request as the allow-list reads it: the row's function with its stored parameters (a parameter named fn is no parameter); null when it fails */
function parsed(fn: string, params: Record<string, unknown>): StepRequestParams | null {
  if (Object.hasOwn(params, 'fn')) return null;
  try {
    const p = parseStepRequest({ ...params, fn });
    return p.fn === fn ? p : null;
  } catch { return null; }
}

async function serve(fx: RunnerEffects, deps: StepTickDeps, root: string, number: number, q: StepPendingRequest, m: Memo): Promise<void> {
  const finish = async (id: string, reason: string | null, what: string): Promise<void> => {
    const r = await fx.missions.stepRequest(reason === null ? { id, state: 'done' } : { id, state: 'refused', reason });
    fx.log(`step tick: step ${number}: a ${what} request ${reason === null ? 'is done' : 'is refused'}${r.ok ? '' : ' (the mark was refused)'}`);
  };
  if (q.fn === 'F2') return finish(q.id, TICK_REASONS.f2, 'F2');
  if (parsed(q.fn, q.params) === null) return finish(q.id, TICK_REASONS.invalid, q.fn);
  const c = await fx.missions.stepRequest({ id: q.id, state: 'claimed' });
  if (!c.ok) { fx.log(`step tick: step ${number}: a ${q.fn} request could not be claimed (${word(c.refusal.error)}); nothing ran`); return; }
  // what runs is what the claim answered (the row under its lock), checked again
  const p = c.fn === q.fn ? parsed(c.fn, c.params) : null;
  if (p === null) return finish(q.id, TICK_REASONS.invalid, q.fn);
  let reason: string | null;
  if (p.fn === 'F1') {
    try { reason = await freeze(fx, root, number, p.rules, c.requestedBy); } catch { reason = TICK_REASONS.threw('F1'); }
  } else {
    const args = p.fn === 'F3' ? ['--base', p.base, '--n', String(p.n)]
      : p.fn === 'F4' ? [...(p.from !== undefined && p.to !== undefined ? ['--from', p.from, '--to', p.to] : []), ...(p.model ? ['--model'] : [])]
      : [];
    if (p.fn === 'F5') m.f5At = fx.now();
    let code: number | 'threw';
    try { code = await runFn(fx, deps, p.fn, args); } catch { code = 'threw'; }
    reason = code === 0 ? null : code === 1 ? TICK_REASONS.refused(p.fn) : code === 2 ? TICK_REASONS.usage(p.fn) : code === 'threw' ? TICK_REASONS.threw(p.fn) : TICK_REASONS.failed(p.fn);
  }
  return finish(q.id, reason, p.fn);
}

/** F3..F6 in process; the output and error lines are dropped (the functions store their own scrubbed events) */
async function runFn(fx: RunnerEffects, deps: StepTickDeps, fn: Served, args: string[]): Promise<number> {
  const real: Record<Served, Fn> = { F3: f3.run, F4: f4.run, F5: f5.run, F6: f6.run };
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
