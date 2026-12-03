// The outcome check's effectful part (evolution step 6, Task 4b; spec §4.1, §4.5, §4.6, §5; S6-R1, R3, R4, R6, R10, R11, R14, R18;
// S6-P2, P4, P11, P14, P18). The pure rule and helpers are in outcome.ts; this file is the tick that uses them, the daily chat check and
// `axion-evolve measure`. Every effect comes in through RunnerEffects (effects.ts).
//
// outcomeTick (loop.ts: after the Settings pause check, before the thumbs revert and `next`, and on the day cap (controller ruling C3:
// measuring is not new work); never on an inject run, never while Settings › Evolution is paused; no Guard measure starts while a run
// halt is active (C5: runHalted, read once and then not again for 10 min, so a halt costs no container per tick)):
//   C6: nothing at all unless `config` reports `outcomeEnabled` as a boolean (an older image never sees a step 6 field or command).
//   The switch as `config` reports it is recorded in outcomes.jsonl when it differs from the last record (a switch-on restarts the brake).
//   1. the pending change: the newest went-live record (R41), when neither outcomes.jsonl nor runner-history has an outcome for it.
//      Only the newest: older live changes are never walked back (their missions keep their summaries).
//   2. skip rules (measureSkip): a revert, an injected demo other than the outcome demos, the switch off, not live any more (state.json's
//      activeSha), the base not kept (the deploy line's base is not state.json's previousSha), stale (> 24 h). A skip is recorded
//      `skipped` in runner-history and outcomes.jsonl, and on the mission unless it is a revert (T5-M3), an injected non-outcome demo or
//      (FW-a, final review) the switch off (that would replace the mission summary of every live change while the switch is off).
//   3. measure: `axion-guard measure <cand> --base <base>`, with `--personas` for a chat change while the day's persona cap allows (else
//      `personasSkipped: 'cap'`). Busy: wait 60 s and ask again, for at most 30 min, then an uncounted `error`. A pause or a stop while
//      waiting records nothing (the next tick measures it).
//   4. the verdict (outcome.ts) → the runner-history `outcome` line, then outcomes.jsonl (the truth first), then the revert, then the
//      mission's record (`outcome <M-id>`: its summary says the change is live and what the check found).
//   5. `reverted` → a revert change through step 3's revert path, filed as the system requester `evolve-outcome` with why = the rule
//      (S6-R4, S6-R14); `next` claims it in the same tick. I1 (final review): a filing that fails leaves the revert pending: every tick
//      first tries the newest needed revert that has no `revert_filed` line (pendingRevert: whatever went live since, as long as the
//      change is still in the live code by the deploy lines), and while one is pending outcomeTick reports it, so the tick claims only
//      reverts (`next --revert-only`, as on the day cap) and no new change goes live on top of a measured-bad one. At most
//      OUTCOME_REVERT_TRIES failed filings per process, and never for a record older than 24 h: then a `revert_given_up` history line
//      (durable: never tried again) and the mission says so; normal claims resume. The records are never rewritten.
//   6. demos (S6-R11): always a revert with why `demo`, whatever the verdict (also a skipped or failed one), so a planted slowdown or chat
//      break never stays live. Their record keeps the rule's verdict and gets `demo` and `injected` (the brake and the counts skip it).
//   7. the brake (S6-R6, §5): more than 4 errors among the newest 8 counted measurements → `settings-set {outcomeEnabled: false}`, a
//      `brake` record and a history line.
// chatCheckTick (S6-P18: an idle or day-cap tick, at most once per UTC day, never on an inject run): the switch on, the Settings pause
//   and the run halt off → `axion-guard measure <live> --chat-only` → a `chat` record (answers redacted and bounded; a failed run is
//   recorded too, so it does not run again every tick) → `chat-alert` when the score is below 3.0 or 3 answers failed. Never a revert.
// manualMeasure (S6-P14, `axion-evolve measure`, under runner.lock): prints the verdict, records `kind: 'manual'` (it counts toward the
//   persona cap, never the brake), never files a revert and never writes a mission.
// `axion-evolve outcome --now` (step 9, final review I1; cli.ts, under runner.lock): this same outcomeTick with `ignorePaused` (PAUSED is
//   not a stop: measuring is not new work; the Settings pause, the quota pause, the run halt and a stop still are). It reports what the
//   tick found (`pending`) and the outcome line it wrote (`wrote`), and claims, files ideas or starts nothing else.
// Metrics come only from the Guard's history end line (effects.ts guardMeasure), never from stdout or a container (invariant 6).

import { redactSecrets } from './gates.ts';
import { OUTCOME_LIMITS, TIMING } from './config.ts';
import { chatAlert, chatScore, isChatChange, measureSkip, outcomeBrake, SKIP_SWITCH_OFF, verdict } from './outcome.ts';
import type { OutcomeAnswer, OutcomeLimits, OutcomeRecord, OutcomeVerdict, Rule } from './outcome.ts';
import { MEASURE_BOUNDS } from '../guard/measure-types.ts';
import type { MeasureMetrics } from '../guard/measure-types.ts';
import { stopReason, storable } from './loop.ts';
import type { CliConfig, HistoryEntry, RunnerEffects } from './loop.ts';

/** the two outcome demos (S6-R11): `once --inject-slowdown` and `once --inject-chat-break` */
export type OutcomeDemo = 'slowdown' | 'chat-break';
export const OUTCOME_DEMOS: readonly OutcomeDemo[] = ['slowdown', 'chat-break'];

/** what `axion-guard measure` answered (effects.ts guardMeasure): the end line's metrics, its failure, busy, or an error of the run */
export type MeasureAnswer =
  | { kind: 'ok'; metrics: MeasureMetrics; detail?: string }
  | { kind: 'failed'; failedStep?: string; reason: string }
  | { kind: 'busy' }
  | { kind: 'error'; text: string };

/**
 * The mission's outcome record (`outcome <M-id>`; a host copy of EvolveOutcomeRecord in shared/contracts/src/evolve-loop.ts, pinned by
 * server/test/evolve2-runner-bodies.test.ts). Built field by field: the CLI's schema is strict.
 */
export type MissionOutcome = {
  verdict: OutcomeVerdict; reason: string; rule?: Rule; journey?: string; numbers?: Record<string, number>;
  personas?: boolean; personasSkipped?: 'cap'; demo?: OutcomeDemo; revert?: { mission: string }; at: string;
};

/** S6-R14: the system requester of the outcome check's reverts (`file --origin revert --by-system evolve-outcome`) */
export const OUTCOME_REQUESTER = 'evolve-outcome';
/** §4.1: a change that went live longer ago than this is not measured (stale: the base copy no longer says much about it) */
export const STALE_MS = 24 * 3_600_000;
/** a filing of a needed revert that fails is tried again at most this often per process (as revert.ts REVERT_FILE_TRIES) */
export const OUTCOME_REVERT_TRIES = 3;
/** I1 (final review): the history outcome that ends a needed revert's retries for good (tries used up, or the record is stale) */
export const REVERT_GIVEN_UP = 'revert_given_up';
/** I1: how many deploy lines the live-code walk follows back from the active commit */
const LIVE_WALK_MAX = 20;
/** fx.diff of a live change reads repo.git only (no change directory, no scratch objects; as approve's diff) */
const OUTCOME_DIFF_DIR = '/nonexistent/axion-evolve-outcome';
const REASON_MAX = 300;
const NUMBERS_MAX = 40;
const NUMBER_KEY_MAX = 40;
const JOURNEY_MAX = 60;
const ANSWERS_MAX = 9;
const PERSONA_MAX = 40;
const VERDICTS: readonly string[] = ['kept', 'reverted', 'error', 'skipped'];
const SHA_RE = /^[0-9a-f]{40}$/;
const MISSION_RE = /^M-\d{1,9}$/;

/**
 * Task 4b review I1: the persona A/B runs of today (UTC) still left. The durable record of a run is runner-history's `outcome` line
 * (written first: a change's verdict line, or a manual run's `manual` line, each with `personas: true`); outcomes.jsonl is written second
 * and outlives the history trim. A run counts when either source has it: per run kind and commit the larger of the two counts is used,
 * so a run in both counts once (a failed append or a crash after the history line never frees a slot; a trimmed history never does either).
 */
export function personaRunsLeft(records: OutcomeRecord[], history: HistoryEntry[], now: number): number {
  const today = dayOf(now);
  const isToday = (at: unknown) => typeof at === 'string' && Number.isFinite(Date.parse(at)) && dayOf(Date.parse(at)) === today;
  // per run kind and commit: the larger count of the two sources (both hold the same runs, either may miss some)
  const per = new Map<string, { r: number; h: number }>();
  const add = (key: string, src: 'r' | 'h') => { const c = per.get(key) ?? { r: 0, h: 0 }; c[src]++; per.set(key, c); };
  for (const r of records) if ((r.kind === 'change' || r.kind === 'manual') && r.personas === true && isToday(r.at)) add(`${r.kind}:${r.commit ?? ''}`, 'r');
  for (const e of history) {
    if (e.event === 'outcome' && e.personas === true && isToday(e.at) && typeof e.outcome === 'string' && (VERDICTS.includes(e.outcome) || e.outcome === 'manual')) add(`${e.outcome === 'manual' ? 'manual' : 'change'}:${e.commit ?? ''}`, 'h');
  }
  let used = 0;
  for (const c of per.values()) used += Math.max(c.r, c.h);
  return Math.max(0, OUTCOME_LIMITS.personaAbPerDay - used);
}

/** I1: the daily chat check ran today (UTC): a `chat` record in outcomes.jsonl or its runner-history line (written first) */
export function chatCheckedToday(records: OutcomeRecord[], history: HistoryEntry[], now: number): boolean {
  const today = dayOf(now);
  return records.some((r) => r.kind === 'chat' && typeof r.at === 'string' && r.at.slice(0, 10) === today)
    || history.some((e) => e.event === 'outcome' && e.outcome === 'chat' && typeof e.at === 'string' && e.at.slice(0, 10) === today);
}

/** controller ruling C5: after a run halt was seen, no Guard measure starts and the halt is not read again for this long (no container per tick) */
export const HALT_RECHECK_MS = 10 * 60_000;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const short = (sha: string) => sha.slice(0, 12);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** redacted with every form of every secret first (a cut never leaves a partial secret), then cut; NUL and lone surrogates replaced */
export function cleanText(s: unknown, secrets: string[], n: number): string {
  if (typeof s !== 'string') return '';
  // control characters (the Guard strips them already; a second pass costs nothing) become spaces
  // eslint-disable-next-line no-control-regex
  return storable(storable(redactSecrets(s, secrets)).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice(0, n));
}

/**
 * C6 (as attackerState): the outcome check exists on the live image only when `config` reports `outcomeEnabled` as a boolean. No settings
 * row cannot tell, so it counts as unsupported (and both switches are off by default anyway, S6-R7).
 */
export function outcomeState(cfg: Pick<CliConfig, 'settings'> | null): { supported: boolean; enabled: boolean; chatEnabled: boolean } {
  const s = cfg?.settings as Record<string, unknown> | null | undefined;
  const v = s && typeof s === 'object' ? s.outcomeEnabled : undefined;
  const supported = typeof v === 'boolean';
  return { supported, enabled: supported && v === true, chatEnabled: supported && s?.chatCheckEnabled === true };
}

/** the switch as last recorded in outcomes.jsonl: the newest `switch` record (its `on`) or `brake` (off); null = never recorded */
export function lastSwitch(records: OutcomeRecord[]): boolean | null {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (r.kind === 'switch') return r.on !== false;
    if (r.kind === 'brake') return false;
  }
  return null;
}

/** finite numbers only, at most 40 keys of at most 40 characters (the CLI's bounds; a non-finite ratio is dropped here, never sent) */
function finiteNumbers(n: Record<string, number> | undefined): Record<string, number> | undefined {
  if (!n) return undefined;
  const out = Object.fromEntries(Object.entries(n).filter(([k, v]) => k.length > 0 && k.length <= NUMBER_KEY_MAX && typeof v === 'number' && Number.isFinite(v)).slice(0, NUMBERS_MAX));
  return Object.keys(out).length ? out : undefined;
}

/** the judged answers of a chat side, redacted and bounded as the record keeps them (at most 9) */
export function boundedAnswers(personas: { persona: string; answers: { turn: number; question: string; answer: string; score: number | null; failed: boolean; why: string }[] }[], secrets: string[]): OutcomeAnswer[] {
  const out: OutcomeAnswer[] = [];
  for (const p of personas) {
    for (const a of p.answers) {
      if (out.length >= ANSWERS_MAX) return out;
      if (!Number.isInteger(a.turn) || a.turn < 1 || a.turn > 3) continue;
      out.push({ persona: cleanText(p.persona, secrets, PERSONA_MAX) || '?', turn: a.turn, question: cleanText(a.question, secrets, MEASURE_BOUNDS.question),
        answer: cleanText(a.answer, secrets, MEASURE_BOUNDS.answer), score: typeof a.score === 'number' && Number.isFinite(a.score) && a.score >= 1 && a.score <= 5 ? a.score : null,
        failed: a.failed === true, why: cleanText(a.why, secrets, MEASURE_BOUNDS.why) });
    }
  }
  return out;
}

type Ctx = { fx: RunnerEffects; secrets: string[]; red: (s: string, n?: number) => string };

/**
 * the busy wait of §4.5: ask again every 60 s for at most 30 min; a pause or a stop between asks ends the wait (nothing recorded).
 * `ignorePaused` (outcome --now): PAUSED does not end it
 */
async function measureWaiting(fx: RunnerEffects, o: { cand: string; base: string; personas?: boolean }, ignorePaused = false):
  Promise<MeasureAnswer | { kind: 'stopped'; why: string } | { kind: 'busyTimeout' }> {
  const t0 = fx.now();
  for (;;) {
    const a = await fx.guardMeasure(o);
    if (a.kind !== 'busy') return a;
    if (fx.now() - t0 + TIMING.busyWaitMs > OUTCOME_LIMITS.guardBusyMaxMs) return { kind: 'busyTimeout' };
    await fx.sleep(TIMING.busyWaitMs);
    const why = await stopReason(fx, { ignorePaused });
    if (why) return { kind: 'stopped', why };
  }
}

/** the mission's text: the change is live, plus what the check found (`outcome <id>` replaces the summary, Task 5 carry-over) */
function missionReason(c: { commit: string; verdict: OutcomeVerdict; reason: string; revert: string | null; needsRevert: boolean; gaveUp?: string }): string {
  const what = c.verdict === 'skipped' && !c.gaveUp ? '; not measured'
    : c.revert ? `; a revert is filed (${c.revert})` : !c.needsRevert ? ''
      : c.gaveUp ? `; its revert could not be filed (given up after ${c.gaveUp}); revert it by hand` : '; its revert could not be filed yet (tried again at the next tick)';
  return `Live as ${short(c.commit)}${what}: ${c.reason}`;
}

/** `outcome <M-id>`: never throws (a refusal or a failure is logged; runner-history and outcomes.jsonl already hold the truth) */
async function writeMission(x: Ctx, mission: string, commit: string, rec: OutcomeRecord, revert: string | null, needsRevert: boolean, gaveUp?: string): Promise<void> {
  const verdict = rec.verdict ?? 'error';
  const outcome: MissionOutcome = {
    verdict,
    reason: x.red(missionReason({ commit, verdict, reason: rec.reason ?? '', revert, needsRevert, gaveUp })),
    ...(rec.rule ? { rule: rec.rule } : {}),
    ...(rec.journey ? { journey: rec.journey.slice(0, JOURNEY_MAX) } : {}),
    ...(finiteNumbers(rec.numbers) ? { numbers: finiteNumbers(rec.numbers) } : {}),
    ...(rec.personas === true ? { personas: true } : {}),
    ...(rec.personasSkipped === 'cap' ? { personasSkipped: 'cap' as const } : {}),
    ...(rec.demo ? { demo: rec.demo } : {}),
    ...(revert ? { revert: { mission: revert } } : {}),
    at: rec.at,
  };
  try {
    const w = await x.fx.missions.recordOutcome(mission, { commit, outcome });
    if (!w.ok) x.fx.log(`outcome check: ${mission} refused its outcome record (${w.refusal.error}); runner-history and outcomes.jsonl keep it`);
  } catch (e) {
    x.fx.log(`outcome check: the outcome record of ${mission} was not written: ${x.red(msg(e), 200)}`);
  }
}

/** per process: until when a run halt seen keeps the Guard measures off (C5) */
const haltSeen = new WeakMap<RunnerEffects, number>();

/**
 * Controller ruling C5: no Guard measure (outcome check, daily chat check) starts while a run halt (run_halts) is active. Read with the
 * mission CLI's `halted` only right before a measure would start; a halt seen (or a failed check: fail closed) keeps the measures off for
 * HALT_RECHECK_MS without reading it again, so a halt costs no container per tick. The caller skips quietly and retries at a later tick.
 */
export async function runHalted(fx: RunnerEffects): Promise<boolean> {
  const until = haltSeen.get(fx);
  if (until !== undefined && fx.now() < until) return true;
  const h = await fx.missions.halted();
  if (!h.halted) { haltSeen.delete(fx); return false; }
  haltSeen.set(fx, fx.now() + HALT_RECHECK_MS);
  fx.log(`outcome check and chat check: a run halt is active (${(h.reason ?? 'halted').slice(0, 120)}); no Guard measure starts, read again in ${HALT_RECHECK_MS / 60_000} min`);
  return true;
}

/** per process: the failed filings of a needed revert, by commit */
const revertTries = new WeakMap<RunnerEffects, Map<string, number>>();

const triesOf = (fx: RunnerEffects, commit: string) => revertTries.get(fx)?.get(commit) ?? 0;

/** I1: the durable end of a needed revert's retries (the line is written once: pendingRevert never returns a commit that has it) */
async function giveUpRevert(x: Ctx, o: { mission: string; commit: string; why: Rule | 'demo' }, after: string): Promise<void> {
  const text = `outcome check: the revert of ${short(o.commit)} (${o.mission}, ${o.why}) is given up after ${after}; revert it by hand`;
  x.fx.log(text);
  await x.fx.appendHistory({ event: 'outcome', outcome: REVERT_GIVEN_UP, mission: o.mission, commit: o.commit, reason: text.slice(0, REASON_MAX) });
}

/**
 * S6-R4/R14: the revert of a live change as `evolve-outcome` (step 3's revert path: `next` claims it first). Never throws: the filed (or
 * already existing) revert mission, or null when the filing failed (tried again at a later tick); `gaveUp` when that was the
 * OUTCOME_REVERT_TRIES-th failed filing of this process (the give-up is recorded, I1).
 */
async function fileOutcomeRevert(x: Ctx, o: { mission: string; commit: string; why: Rule | 'demo' }): Promise<{ id: string | null; gaveUp?: string }> {
  const { fx } = x;
  let tries = revertTries.get(fx);
  if (!tries) { tries = new Map(); revertTries.set(fx, tries); }
  try {
    const res = await fx.missions.fileRevert({ mission: o.mission, commit: o.commit, bySystem: OUTCOME_REQUESTER, why: o.why });
    const id = 'id' in res ? res.id : res.exists;
    await fx.appendHistory({ event: 'outcome', outcome: 'revert_filed', mission: o.mission, commit: o.commit, revertMission: id,
      reason: `${'id' in res ? 'filed' : 'already filed'}: ${id} reverts ${short(o.commit)} of ${o.mission} (${o.why})` });
    fx.log(`outcome check: ${id} reverts ${short(o.commit)} of ${o.mission} (${o.why})`);
    return { id };
  } catch (e) {
    const n = (tries.get(o.commit) ?? 0) + 1;
    tries.set(o.commit, n);
    const text = `outcome check: the revert of ${short(o.commit)} (${o.mission}, ${o.why}) could not be filed (try ${n} of ${OUTCOME_REVERT_TRIES}): ${x.red(msg(e), 200)}`;
    fx.log(text);
    await fx.appendHistory({ event: 'note', mission: o.mission, commit: o.commit, reason: text.slice(0, REASON_MAX) }).catch(() => {});
    if (n < OUTCOME_REVERT_TRIES) return { id: null };
    const after = `${n} failed filings`;
    await giveUpRevert(x, o, after).catch((e2: unknown) => fx.log(`outcome check: the give-up line was not written (written at the next tick): ${x.red(msg(e2), 200)}`));
    return { id: null, gaveUp: after };
  }
}

/** §5 (S6-R6): after a counted measurement, the brake. A failure is logged (the next counted measurement tries again) */
async function applyOutcomeBrake(x: Ctx, records: OutcomeRecord[]): Promise<void> {
  const b = outcomeBrake(records);
  if (!b.off) return;
  const { fx } = x;
  let off = false;
  try {
    await fx.missions.settingsSet({ outcomeEnabled: false });
    off = true;
    const why = `the error-rate brake turned the outcome check off: ${b.why}. Switch it on again in Settings › Evolution or with: axion-evolve outcomes --on`;
    await fx.appendOutcome({ at: new Date(fx.now()).toISOString(), kind: 'brake', reason: why.slice(0, REASON_MAX) });
    await fx.appendHistory({ event: 'outcome', outcome: 'brake', reason: why.slice(0, REASON_MAX) });
    fx.log(why);
  } catch (e) {
    fx.log(off ? `the outcome brake turned the outcome check off, but its record was not written: ${x.red(msg(e), 200)}`
      : `the outcome brake could not turn the outcome check off (tried again after the next measurement): ${x.red(msg(e), 200)}`);
  }
}

/** S5-R14's pattern: the switch as `config` reports it, recorded when it differs from the last record (a switch-on restarts the brake) */
async function seeSwitch(fx: RunnerEffects, records: OutcomeRecord[], enabled: boolean): Promise<OutcomeRecord[]> {
  const last = lastSwitch(records);
  if ((enabled && last === true) || (!enabled && last !== true)) return records;
  const r: OutcomeRecord = { at: new Date(fx.now()).toISOString(), kind: 'switch', on: enabled };
  try {
    await fx.appendOutcome(r);
    return [...records, r];
  } catch (e) {
    fx.log(`the outcome switch record was not written: ${msg(e).slice(0, 200)}`);
    return records;
  }
}

/** the line every outcome of a change writes to runner-history (before outcomes.jsonl: the truth first) */
function outcomeLine(rec: OutcomeRecord): Omit<HistoryEntry, 'at'> {
  return { event: 'outcome', mission: rec.mission, commit: rec.commit, ...(rec.base ? { base: rec.base } : {}), outcome: rec.verdict, reason: rec.reason,
    ...(rec.rule ? { rule: rec.rule } : {}), ...(rec.uncounted ? { uncounted: true as const } : {}),
    // I1: the persona slot is counted from this line (written before outcomes.jsonl)
    ...(rec.personas === true ? { personas: true } : {}),
    ...(rec.demo ? { injected: true, injectKind: 'outcome' as const, demo: rec.demo } : {}) };
}

/** I1: the needed revert the tick waits for (only reverts are claimed while it is set) */
export type PendingRevert = { mission: string; commit: string };

/**
 * What one outcomeTick did (step 9, `outcome --now` reads `pending` and `wrote`; the loop reads `measured` and `revertPending`).
 * `pending`: the newest live change still without an outcome when the tick looked ({mission, commit}), null when there is none,
 * absent when the tick could not tell (unsupported image, the Settings pause, no secrets, a stop, an error before it looked).
 * `wrote`: the change's outcome line this tick wrote (set right after the runner-history line, the truth first), with the revert it
 * filed for that change (null: none filed).
 */
export type OutcomeTickResult = {
  measured: boolean; revertPending: PendingRevert | null;
  pending?: { mission: string; commit: string } | null;
  wrote?: { mission: string; commit: string; outcome: OutcomeVerdict; revert: string | null };
};
type TickRes = Omit<OutcomeTickResult, 'revertPending'>;

/**
 * The outcome check of the newest live change (see the header). Never throws. `measured`: a measurement ran (minutes passed), so the
 * caller reads the pauses again before it files or claims anything. `revertPending` (I1, final review): a needed revert is not filed yet
 * and is still tried (pendingRevert, read again after the tick from the files: every path, a thrown append included); the caller then
 * claims only reverts. Files that cannot be read report none (fail open: the tick still claims, as before).
 */
export async function outcomeTick(fx: RunnerEffects, o: { cfg: CliConfig; limits?: OutcomeLimits; ignorePaused?: boolean }): Promise<OutcomeTickResult> {
  const st = outcomeState(o.cfg);
  if (!st.supported) return { measured: false, revertPending: null };
  // C3: the tick also calls it on the day cap, before its own Settings pause check: measuring stops while Settings › Evolution is paused
  if (o.cfg.settings?.paused === true) return { measured: false, revertPending: null };
  const res: TickRes = { measured: false };
  let secrets: string[] = [];
  try {
    secrets = await fx.secrets().catch(() => [] as string[]);
    if (secrets.length === 0) fx.log('outcome check skipped: the secrets cannot be read, so nothing could be redacted');
    else await tick(fx, st.enabled, o.limits ?? OUTCOME_LIMITS, secrets, res, o.ignorePaused === true);
  } catch (e) {
    fx.log(`outcome check failed (tried again at the next tick): ${secrets.length ? cleanText(msg(e), secrets, 300) : '(details withheld)'}`);
  }
  return { ...res, revertPending: await stillPending(fx) };
}

/** I1: the pending revert as the files say after the tick (never throws: a file that cannot be read is none) */
async function stillPending(fx: RunnerEffects): Promise<PendingRevert | null> {
  try {
    const p = pendingRevert(await fx.readOutcomes(), await fx.readHistory(), await fx.guardState(), fx.now(), (c) => triesOf(fx, c));
    return p && p.state === 'pending' ? { mission: p.rec.mission!, commit: p.rec.commit! } : null;
  } catch {
    return null;
  }
}

/** I1: is `commit` in the live code: the active commit, or reached from it through the deploy lines' bases (a change went live on top) */
export function inLiveCode(commit: string, h: HistoryEntry[], gs: { activeSha: string | null } | null): boolean {
  let cur = gs?.activeSha ?? null;
  for (let hop = 0; cur && hop <= LIVE_WALK_MAX; hop++) {
    if (cur === commit) return true;
    const at = cur;
    const dep = [...h].reverse().find((e) => e.event === 'deploy' && e.commit === at && typeof e.base === 'string' && SHA_RE.test(e.base));
    cur = dep?.base ?? null;
  }
  return false;
}

/**
 * I1 (final review): the newest needed revert (a `reverted` record, or an outcome demo) of the last 48 h that has neither a `revert_filed`
 * nor a `revert_given_up` line and whose commit is still in the live code, whatever went live since. Records come from outcomes.jsonl and,
 * when its append failed, from the runner-history line. `state`: `pending` (file it), `stale` (older than 24 h) or `tries` (this process
 * used up its OUTCOME_REVERT_TRIES): the last two are given up. null: nothing to revert.
 */
export function pendingRevert(records: OutcomeRecord[], h: HistoryEntry[], gs: { activeSha: string | null } | null, now: number, tries: (commit: string) => number):
  { rec: OutcomeRecord; why: Rule | 'demo'; state: 'pending' | 'stale' | 'tries' } | null {
  const closed = new Set(h.filter((e) => e.event === 'outcome' && (e.outcome === 'revert_filed' || e.outcome === REVERT_GIVEN_UP) && typeof e.commit === 'string').map((e) => e.commit));
  const recs = records.filter((r) => r.kind === 'change');
  const known = new Set(recs.map((r) => r.commit));
  for (const e of h) {
    if (e.event !== 'outcome' || typeof e.commit !== 'string' || known.has(e.commit) || typeof e.outcome !== 'string' || !VERDICTS.includes(e.outcome)) continue;
    const r = recordFromHistory(h, e.commit);
    if (r) { recs.push(r); known.add(e.commit); }
  }
  const timed = recs.map((r) => ({ r, t: Date.parse(r.at) })).filter((x) => Number.isFinite(x.t) && now - x.t <= 2 * STALE_MS).sort((a, b) => b.t - a.t);
  for (const { r, t } of timed) {
    if (!(r.verdict === 'reverted' || r.demo) || typeof r.commit !== 'string' || !SHA_RE.test(r.commit) || !MISSION_RE.test(r.mission ?? '')) continue;
    const why = r.demo ? 'demo' : r.rule;
    if (!why || closed.has(r.commit) || !inLiveCode(r.commit, h, gs)) continue;
    return { rec: r, why, state: now - t > STALE_MS ? 'stale' : tries(r.commit) >= OUTCOME_REVERT_TRIES ? 'tries' : 'pending' };
  }
  return null;
}

async function tick(fx: RunnerEffects, enabled: boolean, limits: OutcomeLimits, secrets: string[], res: TickRes, ignorePaused: boolean): Promise<void> {
  if (fx.stopping()) return;
  const x: Ctx = { fx, secrets, red: (s, n = REASON_MAX) => cleanText(s, secrets, n) };
  let records = await fx.readOutcomes();
  records = await seeSwitch(fx, records, enabled);
  const h = await fx.readHistory();
  const gs = await fx.guardState();
  // I1: a needed revert whose filing failed comes first, whatever went live since
  await retryRevert(x, records, h, gs);
  const wl = await fx.lastWentLive();
  if (!wl || !SHA_RE.test(wl.commit) || !MISSION_RE.test(wl.mission)) { res.pending = null; return; }
  const live = gs !== null && gs.activeSha === wl.commit;
  const done = records.some((r) => r.kind === 'change' && r.commit === wl.commit)
    || h.some((e) => e.event === 'outcome' && e.commit === wl.commit && typeof e.outcome === 'string' && VERDICTS.includes(e.outcome));
  if (done) { res.pending = null; return; }
  res.pending = { mission: wl.mission, commit: wl.commit };

  const now = fx.now();
  const at = () => new Date(fx.now()).toISOString();
  const dep = [...h].reverse().find((e) => e.event === 'deploy' && e.mission === wl.mission && e.commit === wl.commit);
  const mark = dep ?? [...h].reverse().find((e) => e.event === 'end' && e.mission === wl.mission && e.commit === wl.commit);
  const claim = [...h].reverse().find((e) => e.event === 'claim' && e.mission === wl.mission);
  const origin = dep?.origin ?? claim?.origin ?? 'owner';
  const injected = mark?.injected === true || claim?.injected === true;
  const injectKind = mark?.injectKind ?? claim?.injectKind;
  const demo: OutcomeDemo | undefined = injectKind === 'outcome' && OUTCOME_DEMOS.includes(mark?.demo as OutcomeDemo) ? mark?.demo : undefined;
  const base = typeof dep?.base === 'string' && SHA_RE.test(dep.base) ? dep.base : null;
  const t = Date.parse(wl.at);
  const stale = !Number.isFinite(t) || now - t > STALE_MS;
  const skipRec = (reason: string): OutcomeRecord => ({ at: at(), kind: 'change', mission: wl.mission, commit: wl.commit, ...(base ? { base } : {}),
    verdict: 'skipped', reason: x.red(reason), ...(demo ? { injected: true, demo } : injected ? { injected: true } : {}) });

  // the deploy line (its base, origin and marks) left runner-history: nothing can be measured or said about the mission safely
  const skip = !dep ? 'its deploy line is no longer in the runner history, so its base is unknown'
    : measureSkip({ enabled, supported: true, origin, injected, injectKind, live, baseKept: base !== null && gs !== null && gs.previousSha === base, stale });
  if (skip !== null) {
    const rec = skipRec(skip);
    await fx.appendHistory(outcomeLine(rec));
    const wrote = { mission: wl.mission, commit: wl.commit, outcome: 'skipped' as const, revert: null as string | null };
    res.wrote = wrote;
    await fx.appendOutcome(rec);
    fx.log(`outcome check: ${wl.mission} (${short(wl.commit)}) not measured: ${skip}`);
    // S6-R11: a demo is cleaned up whatever happened to its measurement (only while it is live)
    const fr = demo && live ? await fileOutcomeRevert(x, { mission: wl.mission, commit: wl.commit, why: 'demo' }) : null;
    wrote.revert = fr?.id ?? null;
    // T5-M3: never on a revert mission; an injected non-outcome demo's mission is not a live change; an unknown deploy line: unknown origin.
    // FW-a: the switch off is recorded in runner-history and outcomes.jsonl only (a demo still says what happened to its revert)
    const switchOff = skip === SKIP_SWITCH_OFF && demo === undefined;
    if (dep && origin !== 'revert' && !(injected && injectKind !== 'outcome') && !switchOff) {
      await writeMission(x, wl.mission, wl.commit, rec, fr?.id ?? null, demo !== undefined && live, fr?.gaveUp);
    }
    return;
  }

  // ---- measure (base is known here: the skip rules passed) ----
  let files: { path: string; oldPath?: string; status?: string }[] = [];
  try { files = (await fx.diff(OUTCOME_DIFF_DIR, base!, wl.commit)).files; } catch (e) {
    fx.log(`outcome check: the files of ${short(wl.commit)} cannot be listed (${x.red(msg(e), 200)}); it is measured as a change outside the chat paths`);
  }
  const chat = isChatChange(files);
  const personas = chat && personaRunsLeft(records, h, fx.now()) > 0;
  // C5: never a Guard measure under a run halt (quietly: nothing recorded, the next ticks try again)
  if (await runHalted(fx)) return;
  res.measured = true;
  fx.log(`outcome check: measuring ${wl.mission} (${short(wl.commit)} against ${short(base!)}${personas ? ', with the personas' : chat ? ', journeys only: the persona cap of today is used up' : ''})`);
  const a = await measureWaiting(fx, { cand: wl.commit, base: base!, ...(personas ? { personas: true } : {}) }, ignorePaused);
  if (a.kind === 'stopped') { fx.log(`outcome check of ${wl.mission} stopped: ${a.why}; it is measured at a later tick`); return; }
  let v: { verdict: 'kept' | 'reverted' | 'error'; reason: string; rule?: Rule; journey?: string; numbers?: Record<string, number> };
  let uncounted = false;
  if (a.kind === 'busyTimeout') {
    v = { verdict: 'error', reason: `the Guard stayed busy for ${Math.round(OUTCOME_LIMITS.guardBusyMaxMs / 60_000)} min (another Guard run held its lock); the change is kept` };
    uncounted = true;
  } else if (a.kind === 'ok') {
    if (personas && a.metrics.chat === null) {
      v = { verdict: 'error', reason: 'the personas were asked for, but the measurement has no chat result; the change is kept' };
      uncounted = true;
    } else v = verdict(a.metrics, limits);
  } else if (a.kind === 'failed') {
    v = { verdict: 'error', reason: `the measurement did not complete (${a.failedStep ? `${a.failedStep}: ` : ''}${a.reason}); the change is kept` };
  } else {
    v = { verdict: 'error', reason: `the measurement could not run (${a.kind === 'error' ? a.text : 'the Guard answered busy'}); the change is kept` };
  }
  const rec: OutcomeRecord = {
    at: at(), kind: 'change', mission: wl.mission, commit: wl.commit, base: base!, verdict: v.verdict, reason: x.red(v.reason),
    ...(v.rule ? { rule: v.rule } : {}), ...(v.journey ? { journey: x.red(v.journey, JOURNEY_MAX) } : {}),
    ...(finiteNumbers(v.numbers) ? { numbers: finiteNumbers(v.numbers) } : {}),
    // Task 4a carry-over: every run that used a persona A/B slot says so (the cap counts it, an error included); a Guard busy past the
    // wait ran nothing, so it uses no slot
    ...(personas && a.kind !== 'busyTimeout' ? { personas: true } : chat && !personas ? { personasSkipped: 'cap' as const } : {}),
    ...(demo ? { injected: true, demo } : {}), ...(uncounted ? { uncounted: true } : {}),
  };
  await fx.appendHistory(outcomeLine(rec));
  const wrote = { mission: wl.mission, commit: wl.commit, outcome: v.verdict, revert: null as string | null };
  res.wrote = wrote;
  await fx.appendOutcome(rec);
  fx.log(`outcome check: ${wl.mission} (${short(wl.commit)}) ${rec.verdict}${rec.rule ? ` (${rec.rule})` : ''}: ${rec.reason}`);
  const needsRevert = v.verdict === 'reverted' || demo !== undefined;
  const fr = needsRevert ? await fileOutcomeRevert(x, { mission: wl.mission, commit: wl.commit, why: demo ? 'demo' : v.rule ?? 'broken' }) : null;
  wrote.revert = fr?.id ?? null;
  await writeMission(x, wl.mission, wl.commit, rec, fr?.id ?? null, needsRevert, fr?.gaveUp);
  if (!demo && !uncounted) await applyOutcomeBrake(x, [...records, rec]);
}

/**
 * The record of a commit as runner-history's `outcome` line holds it (written first): used when outcomes.jsonl lacks it (its append
 * failed after the history line), so a needed revert is never lost
 */
function recordFromHistory(h: HistoryEntry[], commit: string): OutcomeRecord | undefined {
  const e = [...h].reverse().find((x) => x.event === 'outcome' && x.commit === commit && typeof x.outcome === 'string' && VERDICTS.includes(x.outcome));
  if (!e) return undefined;
  const rule = (['broken', 'slower', 'console', 'chat'] as const).find((r) => r === e.rule);
  const demo = e.injectKind === 'outcome' ? OUTCOME_DEMOS.find((d) => d === e.demo) : undefined;
  return { at: e.at, kind: 'change', ...(e.mission ? { mission: e.mission } : {}), commit, ...(e.base ? { base: e.base } : {}), verdict: e.outcome as OutcomeVerdict,
    reason: e.reason ?? '', ...(rule ? { rule } : {}), ...(demo ? { injected: true, demo } : e.injected ? { injected: true } : {}),
    ...(e.personas === true ? { personas: true } : {}) };
}

/**
 * I1: the pending needed revert (pendingRevert: reverted, or a demo, not filed, still in the live code) is filed again; a stale record or a
 * process that used up its tries gives it up (recorded once, durably). The mission is told either way.
 */
async function retryRevert(x: Ctx, records: OutcomeRecord[], h: HistoryEntry[], gs: { activeSha: string | null } | null): Promise<void> {
  const p = pendingRevert(records, h, gs, x.fx.now(), (c) => triesOf(x.fx, c));
  if (!p) return;
  const { rec, why } = p;
  const o = { mission: rec.mission!, commit: rec.commit!, why };
  const tell = !(rec.injected && !rec.demo);
  if (p.state !== 'pending') {
    const after = p.state === 'stale' ? 'its record became older than 24 h' : `${triesOf(x.fx, o.commit)} failed filings`;
    await giveUpRevert(x, o, after);
    if (tell) await writeMission(x, o.mission, o.commit, rec, null, true, after);
    return;
  }
  const fr = await fileOutcomeRevert(x, o);
  if (tell && (fr.id || fr.gaveUp)) await writeMission(x, o.mission, o.commit, rec, fr.id, true, fr.gaveUp);
}

// ---- the daily chat check (§4.6, S6-P18) ----

/**
 * The daily chat check of the live commit (see the header). `force` (`axion-evolve chat-check --now`): ignores the switch, the day rule,
 * the Settings pause and the run halt (the controller's command). Returns the chat record written, or null (nothing ran). Never throws.
 */
export async function chatCheckTick(fx: RunnerEffects, o: { cfg: CliConfig; now: number; force?: boolean }): Promise<OutcomeRecord | null> {
  const st = outcomeState(o.cfg);
  if (!st.supported) return null;
  if (!o.force && (!st.chatEnabled || o.cfg.settings?.paused === true)) return null;
  if (fx.stopping()) return null;
  let secrets: string[] = [];
  try {
    // I1: done today by outcomes.jsonl or by the runner-history line (written first: a failed append never reruns the check)
    if (!o.force && chatCheckedToday(await fx.readOutcomes(), await fx.readHistory(), o.now)) return null;
    secrets = await fx.secrets().catch(() => [] as string[]);
    if (secrets.length === 0) { fx.log('chat check skipped: the secrets cannot be read, so nothing could be redacted'); return null; }
    const red = (s: string, n = REASON_MAX) => cleanText(s, secrets, n);
    const gs = await fx.guardState();
    if (!gs?.activeSha || !SHA_RE.test(gs.activeSha)) { fx.log('chat check skipped: state.json names no live commit'); return null; }
    if (await fx.guardBusy()) { fx.log('chat check: the Guard is busy; tried again at a later idle tick'); return null; }
    // C5 (review M30: after the cheap file checks): never a Guard measure under a run halt (the day-cap tick comes before `next`'s own
    // halt check); a halt seen is not read again for HALT_RECHECK_MS (no container per tick)
    if (!o.force && await runHalted(fx)) return null;
    const cand = gs.activeSha;
    const a = await fx.guardMeasure({ cand, chatOnly: true });
    if (a.kind === 'busy') { fx.log('chat check: the Guard is busy; tried again at a later idle tick'); return null; }
    const at = new Date(fx.now()).toISOString();
    let rec: OutcomeRecord;
    let score: number | null = null;
    if (a.kind === 'ok' && a.metrics.kind === 'chat' && a.metrics.chat !== null) {
      const side = a.metrics.chat.cand;
      const s = chatScore(side);
      score = s === null ? null : r3(s);
      const failed = Math.min(999, side.personas.reduce((n, p) => n + p.answers.filter((x) => x.failed).length, 0));
      rec = { at, kind: 'chat', commit: cand, ...(score !== null ? { score } : { reason: 'the judge scored no answer' }), failed, answers: boundedAnswers(side.personas, secrets) };
    } else {
      const why = a.kind === 'failed' ? `${a.failedStep ? `${a.failedStep}: ` : ''}${a.reason}` : a.kind === 'error' ? a.text : 'the answer is not a chat-only measurement';
      rec = { at, kind: 'chat', commit: cand, verdict: 'error', failed: 0, reason: red(`the chat check did not complete (${why})`) };
    }
    await fx.appendHistory({ event: 'outcome', outcome: 'chat', commit: cand,
      reason: rec.verdict === 'error' ? rec.reason : `chat check: score ${score ?? 'none'}, ${rec.failed} failed answer${rec.failed === 1 ? '' : 's'}` });
    await fx.appendOutcome(rec);
    fx.log(`chat check of ${short(cand)}: ${rec.verdict === 'error' ? rec.reason : `score ${score ?? 'none'}, ${rec.failed} failed`}`);
    const alert = rec.verdict === 'error' ? null : chatAlert(score, rec.failed ?? 0);
    if (alert) {
      try {
        await fx.missions.chatAlert({ at, score, failed: rec.failed ?? 0 });
        fx.log(`chat check: the owner was alerted (${alert})`);
      } catch (e) {
        fx.log(`chat check: the chat alert could not be filed: ${red(msg(e), 200)}`);
      }
    }
    return rec;
  } catch (e) {
    fx.log(`chat check failed (tried again at a later idle tick): ${secrets.length ? cleanText(msg(e), secrets, 300) : '(details withheld)'}`);
    return null;
  }
}

// ---- axion-evolve measure (S6-P14) ----

/**
 * `axion-evolve measure <cand> [--base <sha>] [--personas]` (the caller holds runner.lock): one measurement, its verdict printed and
 * recorded `kind: 'manual'`. Never a revert, never a mission write, never the brake; `--personas` uses a slot of the day's cap (refused
 * when none is left). The base defaults to state.json's previousSha when `cand` is the live commit (S6-R13's A/A: `--base <live>`).
 * Exit codes: 0 measured (any verdict but error), 1 error or refused, 4 the Guard is busy.
 */
export async function manualMeasure(fx: RunnerEffects, o: { cand: string; base?: string; personas: boolean }): Promise<{ code: number; line: Record<string, unknown> }> {
  const secrets = await fx.secrets().catch(() => [] as string[]);
  if (secrets.length === 0) return { code: 1, line: { error: 'the secrets (secrets/*.env) cannot be read; nothing could be redacted' } };
  const red = (s: string, n = REASON_MAX) => cleanText(s, secrets, n);
  if (!SHA_RE.test(o.cand) || (o.base !== undefined && !SHA_RE.test(o.base))) return { code: 1, line: { error: 'the commits must be 40 lower-case hex' } };
  let base = o.base ?? null;
  if (base === null) {
    const gs = await fx.guardState();
    if (gs?.activeSha === o.cand && gs.previousSha && SHA_RE.test(gs.previousSha)) base = gs.previousSha;
    else return { code: 1, line: { error: `no base: ${short(o.cand)} is not the live commit with a kept previous one; give --base <sha>` } };
  }
  const records = await fx.readOutcomes();
  if (o.personas && personaRunsLeft(records, await fx.readHistory(), fx.now()) <= 0) {
    return { code: 1, line: { error: `the ${OUTCOME_LIMITS.personaAbPerDay} persona A/B runs of today (UTC) are used up (S6-R6); measure without --personas or tomorrow` } };
  }
  const a = await fx.guardMeasure({ cand: o.cand, base, ...(o.personas ? { personas: true } : {}) });
  if (a.kind === 'busy') return { code: 4, line: { error: 'the Guard is busy (its lock is held); try again later' } };
  let v: { verdict: 'kept' | 'reverted' | 'error'; reason: string; rule?: Rule; journey?: string; numbers?: Record<string, number> };
  if (a.kind === 'ok') {
    v = o.personas && a.metrics.chat === null ? { verdict: 'error', reason: 'the personas were asked for, but the measurement has no chat result' } : verdict(a.metrics);
  } else v = { verdict: 'error', reason: a.kind === 'failed' ? `the measurement did not complete (${a.failedStep ? `${a.failedStep}: ` : ''}${a.reason})` : `the measurement could not run (${a.text})` };
  const rec: OutcomeRecord = { at: new Date(fx.now()).toISOString(), kind: 'manual', commit: o.cand, base, verdict: v.verdict, reason: red(v.reason),
    ...(v.rule ? { rule: v.rule } : {}), ...(v.journey ? { journey: red(v.journey, JOURNEY_MAX) } : {}),
    ...(finiteNumbers(v.numbers) ? { numbers: finiteNumbers(v.numbers) } : {}), ...(o.personas ? { personas: true } : {}) };
  // I1: the durable line first (it carries the persona slot; outcome `manual` is never a change's verdict, so the tick still measures cand)
  await fx.appendHistory({ event: 'outcome', outcome: 'manual', commit: o.cand, base, reason: rec.reason, by: 'manual', ...(o.personas ? { personas: true } : {}) });
  await fx.appendOutcome(rec);
  return { code: v.verdict === 'error' ? 1 : 0, line: { cand: o.cand, base, verdict: rec.verdict, reason: rec.reason, ...(rec.rule ? { rule: rec.rule } : {}),
    ...(rec.journey ? { journey: rec.journey } : {}), numbers: rec.numbers ?? {}, personas: o.personas, ...(a.kind === 'ok' ? { seconds: a.metrics.seconds } : {}) } };
}
