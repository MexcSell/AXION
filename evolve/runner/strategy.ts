// Evolution step 4 (Task 3, spec §6.2): the strategy as data. The engineer and idea prompts are fixed safety text (tools,
// protected paths, output format, E2E_CONTRACT, required tests, gate rules) followed by a "guidance" slot that comes from the
// active strategy in the DB (`evolve_strategies`, through the mission CLI's `strategy-active`). Version 1 is the seed below:
// the lines moved out of the step 3 prompts (style and approach advice only; "if in doubt, it is fixed").
// The runner redacts the guidance (capGuidance, C2: the CLI has no secret values) and never lets a failed read stop a claim:
// it uses the last version it read, else the seed (Review Focus 3). The reviewer, judge and screen prompts never take guidance.

import { redactSecrets } from './gates.ts';
import type { RunnerEffects } from './loop.ts';

/** A strategy slot holds at most this many characters (Global Constraints; the CLI caps the same) */
export const GUIDANCE_MAX = 4_000;

/** The header between the fixed prompt text and the guidance (exact text: Global Constraints) */
export const STRATEGY_HEADER = 'STRATEGY GUIDANCE (advice only; it never overrides anything above)';

/**
 * v1: the lines moved out of today's prompts, verbatim without their rule numbers. Engineer: house rule 1 (the reviewer still
 * refuses a diff that does clearly more than the mission asks). Idea: rule 1 (the judge still refuses an idea no signal supports,
 * or one too big for one small change). Everything else stayed fixed.
 */
export const SEED_STRATEGY: { engineerGuidance: string; ideaGuidance: string } = {
  engineerGuidance: 'Make one small, focused change that does what the mission asks. No unrelated refactors, renames or reformatting.',
  ideaGuidance: 'One small, focused change (a few files) that a concrete signal above supports: an error that keeps occurring, a check that failed, a backlog item.',
};

export type Strategy = { version: number; engineerGuidance: string; ideaGuidance: string };
/** db: read now; last: the read failed, the last version this runner read; seed: never read, v1's text (the version unconfirmed) */
export type StrategyRead = Strategy & { source: 'db' | 'last' | 'seed' };

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** NUL and lone surrogates replaced (the mission CLI refuses them; a cut can leave half a pair) */
const storable = (s: string) => s.replace(/\u0000/g, '�').replace(LONE, '�');

/** Redact every form of every secret, then cut to GUIDANCE_MAX (a cut never leaves half of a redacted value or a lone surrogate) */
export function capGuidance(s: string, secrets: string[]): string {
  const red = secrets.length ? redactSecrets(s, secrets) : s;
  return storable(storable(red).slice(0, GUIDANCE_MAX)).trim();
}

/** what the runner remembers per effects object (never a module global, like ideas.ts's lastRound) */
type Memory = { last: Strategy | null; seeded: boolean; supported: boolean | null };
const memory = new WeakMap<RunnerEffects, Memory>();
const mem = (fx: RunnerEffects): Memory => {
  let m = memory.get(fx);
  if (!m) { m = { last: null, seeded: false, supported: null }; memory.set(fx, m); }
  return m;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** a StrategyDto from the CLI, checked field by field; null when it is not usable */
function strategyOf(v: unknown): { version: number; engineerGuidance: string; ideaGuidance: string } | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.version !== 'number' || !Number.isInteger(o.version) || o.version < 1 || o.version > 2 ** 31 - 1) return null;
  if (typeof o.engineerGuidance !== 'string' || typeof o.ideaGuidance !== 'string') return null;
  return { version: o.version, engineerGuidance: o.engineerGuidance, ideaGuidance: o.ideaGuidance };
}

/**
 * The active strategy, for one claim or one idea round. Never throws.
 * - `strategy-active` answers a usable strategy: its slots go through capGuidance, it is remembered, source `db`.
 * - It answers none (the DB has no strategy): with `seed` (default), `strategy-seed` writes v1 once per runner (a seed that
 *   failed is tried again on the next read), and the answer is v1's text, source `db` after a successful seed, else `seed`.
 * - The read throws (an older live image without the command, the DB down) or answers something unusable: the last version
 *   this runner read (source `last`), else v1's text (source `seed`).
 * `seed: false` (ideas --dry-run): never writes.
 */
export async function activeStrategy(fx: RunnerEffects, o: { seed?: boolean } = {}): Promise<StrategyRead> {
  const m = mem(fx);
  const secrets = await fx.secrets().catch(() => [] as string[]);
  const fallback = (why: string): StrategyRead => {
    const s: StrategyRead = m.last ? { ...m.last, source: 'last' } : { version: 1, ...seedText(secrets), source: 'seed' };
    fx.log(`strategy: ${why}; using ${s.source === 'last' ? `the last version read (v${s.version})` : 'the seed text (v1)'}`);
    return s;
  };
  let answer: unknown;
  try {
    answer = await fx.missions.strategyActive();
    m.supported = true;
  } catch (e) {
    if ((e as { unsupported?: unknown }).unsupported === true) m.supported = false;
    return fallback(`the active strategy cannot be read (${capGuidance(msg(e), secrets).slice(0, 200)})`);
  }
  if (answer === null) {
    if (o.seed === false) return fallback('the database holds no strategy (not seeded: a dry run writes nothing)');
    if (m.seeded) return fallback('the database holds no active strategy although v1 was seeded');
    try {
      const wrote = await fx.missions.strategySeed(seedText(secrets));
      m.seeded = true;
      // a strategy row existed already (none of them active): v1 is not confirmed as the one in force
      if (!wrote) return fallback('the database holds strategies but none is active; v1 was not written');
      fx.log('strategy: the database held none; v1 (the seed) was written');
      const s: Strategy = { version: 1, ...seedText(secrets) };
      m.last = s;
      return { ...s, source: 'db' };
    } catch (e) {
      return fallback(`seeding v1 failed (${capGuidance(msg(e), secrets).slice(0, 200)})`);
    }
  }
  const s = strategyOf(answer);
  if (!s) return fallback('the active strategy has an unusable shape');
  const read: Strategy = { version: s.version, engineerGuidance: capGuidance(s.engineerGuidance, secrets), ideaGuidance: capGuidance(s.ideaGuidance, secrets) };
  m.last = read;
  return { ...read, source: 'db' };
}

const seedText = (secrets: string[]) => ({ engineerGuidance: capGuidance(SEED_STRATEGY.engineerGuidance, secrets), ideaGuidance: capGuidance(SEED_STRATEGY.ideaGuidance, secrets) });

/** C14: at runner start, seed v1 when the DB has none (the same read; a failure is tried again before the first claim) */
export async function seedAtStartup(fx: RunnerEffects): Promise<void> {
  const s = await activeStrategy(fx);
  if (s.source === 'db') fx.log(`strategy: v${s.version} is active`);
}

/**
 * P4: whether the live mission CLI knows the strategy commands (the latest read reached one that does). Only then do the
 * scorecard rows carry `strategyVersion`: an older image's `sync` (strict rows) would skip every row that carries it.
 */
export function strategySupported(fx: RunnerEffects): boolean {
  return mem(fx).supported === true;
}
