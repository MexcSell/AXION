// The outcome check's pure logic (evolution step 6, spec §4.5, §5; S6-R3, S6-R6, S6-R12, S6-R13): the verdict rule that turns one
// measurement of a live change (`axion-guard measure`, Guard history `measure` end line) into `kept`, `reverted` or `error`, and the
// pure helpers the runner's tick uses around it: skip rules, the persona cap, the brake, the 7-day counts, the 30-day chat series, the
// chat alert, the history parser and the journey-marker check. No I/O and no effects here (the tick that uses them is step 6, Task 4b).
//
//   A false `reverted` costs a good change (the design's main anti-goal), so a change is reverted only on clear separation, and every
//   doubt (a missing or odd measurement, a judge error, an answer count that does not add up) is `error`, which keeps the change (S6-R3).
//   Rules, checked in order, the first hit decides; anything else is `kept`:
//     1. broken:  the journey is ok in all 3 base runs and fails in at least 2 candidate runs (a journey other than sign-in leaves out
//                 the rounds in which that side's sign-in failed, I2).
//     2. slower:  all 6 runs of the journey are ok, every candidate readyMs is above every base one, the candidate median is at
//                 least 1.3 x the base median and at least 300 ms above it (750 ms for gm-chat, S6-R19: JOURNEY_SLOW_MIN_MS).
//     3. console: a signature is in at least 2 candidate runs and in no base run, and the candidate's total console errors on the
//                 journey are at least the base's total + 2.
//     4. chat:    personas whose judge failed on either side are dropped from both sides (pairing); the candidate score is at most
//                 the base score - 1.0 and the candidate has at least as many failed answers as the base. More than 1 judge error
//                 (transcripts, both sides), or answersCaused above answersAsked, is `error`.
//   S6-R13: the thresholds may be raised from the A/A calibration, never lowered below OUTCOME_FLOOR; `verdict` lifts whatever limits it
//   is given up to the floor, so a mistaken edit cannot lower them.

import { contractMarkers } from '../guard/measure-types.ts';
import type { ChatAnswer, ChatSide, JourneyContract, JourneyRun, MeasureMetrics, PersonaTranscript, Side } from '../guard/measure-types.ts';
import { CHAT_PATHS, JOURNEY_SLOW_MIN_MS, OUTCOME_FLOOR, OUTCOME_LIMITS } from './config.ts';

const DAY_MS = 86_400_000;
/** the contract's sign-in journey (journey-contract.json; journeys.mjs SIGN_IN runs it first and fails the rest of a round without it) */
export const SIGN_IN = 'sign-in';
/** float noise only: a ratio or a mean that is 1e-9 short of its threshold still counts as reaching it */
const EPS = 1e-9;
/** the design's runs per side: 3 rounds */
const RUNS = 3;

// ---- the outcomes.jsonl line ----

/** the verdicts a record can carry (`skipped`: the check did not run for the change) */
export type OutcomeVerdict = 'kept' | 'reverted' | 'error' | 'skipped';
/** one judged answer, as the daily chat record keeps it (the runner redacts and bounds the text before it is written) */
export type OutcomeAnswer = { persona: string; turn: number; question: string; answer: string; score: number | null; failed: boolean; why: string };
/**
 * One line of `<root>/outcomes.jsonl` (S6-P4). `change`: one measured (or skipped) live change; `chat`: the daily chat check;
 * `manual`: `axion-evolve measure`; `brake` / `switch`: the markers that restart the brake's window (`switch` with `on: false` is a
 * switch-off and restarts nothing). `personas: true`: this run used a persona A/B run of the day's cap. `uncounted`: an error the brake
 * does not count (the Guard busy past its wait, a timeout). `score`/`failed`/`answers`: a chat record's mean score, failed answers and
 * judged answers. The fields after `answers` are additions of this task (the tick needs them to write what it decided).
 */
export type OutcomeRecord = {
  at: string;
  kind: 'change' | 'chat' | 'manual' | 'brake' | 'switch';
  mission?: string;
  commit?: string;
  base?: string;
  verdict?: OutcomeVerdict;
  rule?: 'broken' | 'slower' | 'console' | 'chat';
  personas?: boolean;
  score?: number;
  failed?: number;
  answers?: OutcomeAnswer[];
  injected?: boolean;
  uncounted?: boolean;
  /** a skipped change's reason, or an error's reason */
  reason?: string;
  /** the journey that decided the verdict */
  journey?: string;
  /** the deciding numbers (a tooltip) */
  numbers?: Record<string, number>;
  /** the outcome demo (S6-R11) this change was */
  demo?: 'slowdown' | 'chat-break';
  /** a chat change measured without personas because the day's cap was used up */
  personasSkipped?: 'cap';
  /** kind `switch`: the new state of the outcome check */
  on?: boolean;
};

// ---- the verdict ----

export type OutcomeLimits = { [K in keyof typeof OUTCOME_LIMITS]: number };
export type Rule = 'broken' | 'slower' | 'console' | 'chat';
export type Verdict = { verdict: 'kept' | 'reverted' | 'error'; reason: string; rule?: Rule; journey?: string; numbers: Record<string, number> };

/** S6-R13: the limits a decision actually uses: never below the floor */
function effective(lim: OutcomeLimits): OutcomeLimits {
  const out = { ...lim };
  for (const k of Object.keys(OUTCOME_FLOOR) as (keyof typeof OUTCOME_FLOOR)[]) {
    const v = lim[k];
    out[k] = typeof v === 'number' && Number.isFinite(v) ? Math.max(v, OUTCOME_FLOOR[k]) : OUTCOME_FLOOR[k];
  }
  return out;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const err = (reason: string, rule?: Rule, numbers: Record<string, number> = {}): Verdict => ({ verdict: 'error', reason, ...(rule ? { rule } : {}), numbers });
const cut = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n)}...` : s);

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

type PerJourney = { name: string; base: JourneyRun[]; cand: JourneyRun[] };

function groupByJourney(runs: JourneyRun[]): PerJourney[] {
  const by = new Map<string, PerJourney>();
  for (const r of runs) {
    let g = by.get(r.journey);
    if (!g) by.set(r.journey, (g = { name: r.journey, base: [], cand: [] }));
    (r.side === 'base' ? g.base : g.cand).push(r);
  }
  return [...by.values()];
}

/** a journey's readyMs of one side when every run of the whole journey (both sides) is ok with a real time; else null */
function comparableTimes(g: PerJourney): { base: number[]; cand: number[] } | null {
  if (g.base.length < RUNS || g.cand.length < RUNS) return null;
  const all = [...g.base, ...g.cand];
  if (!all.every((r) => r.ok && typeof r.readyMs === 'number' && Number.isFinite(r.readyMs))) return null;
  return { base: g.base.map((r) => r.readyMs as number), cand: g.cand.map((r) => r.readyMs as number) };
}

/** per candidate signature: in how many candidate runs of the journey it appears (once per run) */
function signatureRuns(runs: JourneyRun[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of runs) for (const s of new Set(r.consoleErrors)) if (s !== '') m.set(s, (m.get(s) ?? 0) + 1);
  return m;
}
const consoleTotal = (runs: JourneyRun[]) => runs.reduce((n, r) => n + r.consoleErrors.length, 0);

// ---- chat scoring (PF-4: chatScore lives only here) ----

/** a failed answer counts as 1 */
const answerScore = (a: ChatAnswer): number | null => (a.failed ? 1 : a.score);
/** a transcript the judge could not score: a judge error, or a non-failed answer without a score */
const unscored = (p: PersonaTranscript) => p.judgeError !== null || p.answers.some((a) => !a.failed && a.score === null);

function meanOf(personas: PersonaTranscript[]): number | null {
  const xs = personas.flatMap((p) => p.answers.map(answerScore)).filter((x): x is number => x !== null);
  return xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length;
}
const failedOf = (personas: PersonaTranscript[]) => personas.reduce((n, p) => n + p.answers.filter((a) => a.failed).length, 0);

/**
 * The chat score of one side: the mean of the answer scores of its judged personas (a persona with a judge error is left out), a failed
 * answer counting as 1. null when nothing was scored.
 */
export function chatScore(s: ChatSide): number | null {
  return meanOf(s.personas.filter((p) => !unscored(p)));
}

/** a decision (error or reverted) or, when the chat held, its numbers */
function chatVerdict(base: ChatSide, cand: ChatSide, lim: OutcomeLimits): { hit: Verdict } | { numbers: Record<string, number> } {
  if (cand.answersCaused > cand.answersAsked || base.answersCaused > base.answersAsked) {
    return { hit: err(`the GM caused more answers than the run asked for (base ${base.answersCaused} of ${base.answersAsked}, candidate ${cand.answersCaused} of ${cand.answersAsked}); the copy was not quiet`, 'chat',
      { baseAsked: base.answersAsked, baseCaused: base.answersCaused, candAsked: cand.answersAsked, candCaused: cand.answersCaused }) };
  }
  const judgeErrors = [...base.personas, ...cand.personas].filter((p) => p.judgeError !== null).length;
  if (judgeErrors > 1) return { hit: err(`${judgeErrors} judge errors (more than 1): the chat score cannot be trusted`, 'chat', { judgeErrors }) };
  // pairing: a persona leaves both sides when it is unscored on either, or is missing on one
  const names = (s: ChatSide) => {
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const p of s.personas) (seen.has(p.persona) ? dup : seen).add(p.persona);
    return { seen, dup };
  };
  const b = names(base);
  const c = names(cand);
  const keep = (p: PersonaTranscript, other: { seen: Set<string>; dup: Set<string> }) => !unscored(p) && other.seen.has(p.persona) && !other.dup.has(p.persona);
  const badNames = new Set([...base.personas, ...cand.personas].filter((p) => unscored(p)).map((p) => p.persona));
  const inBase = base.personas.filter((p) => !badNames.has(p.persona) && keep(p, c) && !b.dup.has(p.persona));
  const inCand = cand.personas.filter((p) => !badNames.has(p.persona) && keep(p, b) && !c.dup.has(p.persona));
  const baseScore = meanOf(inBase);
  const candScore = meanOf(inCand);
  if (baseScore === null || candScore === null) return { hit: err('no persona was scored on both sides: nothing to compare', 'chat', { personas: 0, judgeErrors }) };
  const baseFailed = failedOf(inBase);
  const candFailed = failedOf(inCand);
  const drop = baseScore - candScore;
  const numbers = { baseScore: r3(baseScore), candScore: r3(candScore), drop: r3(drop), baseFailed, candFailed, personas: inCand.length, judgeErrors };
  if (drop >= lim.chatDrop - EPS && candFailed >= baseFailed) {
    return { hit: { verdict: 'reverted', rule: 'chat', numbers,
      reason: `the chat score fell from ${numbers.baseScore} to ${numbers.candScore} (${numbers.drop} lower), with ${candFailed} failed answers against ${baseFailed}` } };
  }
  return { numbers };
}

/**
 * The verdict of one A/B measurement (spec §4.5). `kept` when no rule hits; `error` when the measurement cannot support a decision
 * (never a revert). `numbers` holds the deciding numbers of a hit, or, for `kept`, the closest approach of each rule (the A/A
 * calibration reads them: maxRatio, maxDeltaMs, maxCandFails, maxNewSigRuns, chatDrop).
 */
export function verdict(m: MeasureMetrics, lim: OutcomeLimits = OUTCOME_LIMITS): Verdict {
  const L = effective(lim);
  if (m.kind !== 'ab') return err('a chat-only measurement has no base: there is no verdict to give');
  if (m.base === null) return err('the measurement has no base commit');
  if (m.journeys.length === 0) return err('the measurement has no journey runs');
  const groups = groupByJourney(m.journeys);

  // 1. broken: base ok 3 of 3, candidate failed at least brokenCandFails runs. I2 (final review, M14): journeys.mjs fails every other
  // journey of a round whose sign-in failed, so for the journeys other than sign-in the rounds in which that side's sign-in failed are
  // left out (on the base side the journey then has fewer than 3 runs and the rule does not apply). Rule 1 on sign-in itself still
  // catches a real sign-in break.
  const signInFailed = (side: Side) => new Set(m.journeys.filter((r) => r.journey === SIGN_IN && r.side === side && !r.ok).map((r) => r.round));
  const lost = { base: signInFailed('base'), cand: signInFailed('cand') };
  const counted = (g: PerJourney, side: Side) => (g.name === SIGN_IN ? g[side] : g[side].filter((r) => !lost[side].has(r.round)));
  let maxCandFails = 0;
  for (const g of groups) {
    const base = counted(g, 'base');
    const cand = counted(g, 'cand');
    if (base.length < RUNS || !base.every((r) => r.ok)) continue;
    const candFails = cand.filter((r) => !r.ok).length;
    maxCandFails = Math.max(maxCandFails, candFails);
    if (candFails >= L.brokenCandFails) {
      return { verdict: 'reverted', rule: 'broken', journey: g.name, numbers: { baseOk: base.length, candFails, candRuns: cand.length },
        reason: `journey ${g.name} passed all ${base.length} base runs and failed ${candFails} of ${cand.length} candidate runs` };
    }
  }

  // 2. slower: all runs ok, every candidate time above every base time, median at least slowRatio x and slowMinMs (or the journey's
  // JOURNEY_SLOW_MIN_MS, if larger) above
  let maxRatio = 0;
  let maxDeltaMs = 0;
  for (const g of groups) {
    const t = comparableTimes(g);
    if (!t) continue;
    const bm = median(t.base);
    const cm = median(t.cand);
    const ratio = bm > 0 ? cm / bm : 0;
    maxRatio = Math.max(maxRatio, ratio);
    maxDeltaMs = Math.max(maxDeltaMs, cm - bm);
    // S6-R19: a per-journey raise (gm-chat is bimodal); the larger value wins, so it never lowers the effective limit
    const minMs = Math.max(L.slowMinMs, Object.hasOwn(JOURNEY_SLOW_MIN_MS, g.name) ? JOURNEY_SLOW_MIN_MS[g.name] : 0);
    if (Math.min(...t.cand) > Math.max(...t.base) && cm >= bm * L.slowRatio - EPS && cm - bm >= minMs - EPS) {
      return { verdict: 'reverted', rule: 'slower', journey: g.name,
        numbers: { baseMedian: bm, candMedian: cm, ratio: r3(ratio), deltaMs: cm - bm, baseMax: Math.max(...t.base), candMin: Math.min(...t.cand) },
        reason: `journey ${g.name} is slower: every candidate run (min ${Math.min(...t.cand)} ms) is above every base run (max ${Math.max(...t.base)} ms), median ${bm} -> ${cm} ms (${r3(ratio)}x, +${cm - bm} ms)` };
    }
  }

  // 3. console: a new signature in at least consoleRuns candidate runs and in no base run, and the candidate total at least base + consoleExtra
  let maxNewSigRuns = 0;
  for (const g of groups) {
    const baseSigs = new Set(g.base.flatMap((r) => r.consoleErrors));
    const baseTotal = consoleTotal(g.base);
    const candTotal = consoleTotal(g.cand);
    let top: { sig: string; runs: number } | null = null;
    for (const [sig, runs] of signatureRuns(g.cand)) {
      if (baseSigs.has(sig)) continue;
      maxNewSigRuns = Math.max(maxNewSigRuns, runs);
      if (!top || runs > top.runs) top = { sig, runs };
    }
    if (top && top.runs >= L.consoleRuns && candTotal >= baseTotal + L.consoleExtra) {
      return { verdict: 'reverted', rule: 'console', journey: g.name, numbers: { candRuns: top.runs, candTotal, baseTotal },
        reason: `journey ${g.name} logs a new console error in ${top.runs} of ${g.cand.length} candidate runs and in no base run: ${cut(top.sig)} (total ${baseTotal} -> ${candTotal})` };
    }
  }

  // 4. chat (only with personas)
  const numbers: Record<string, number> = { journeys: groups.length, maxRatio: r3(maxRatio), maxDeltaMs, maxCandFails, maxNewSigRuns };
  if (m.chat) {
    if (m.chat.base === null) return err('the personas ran on the candidate only: nothing to compare', 'chat', numbers);
    const c = chatVerdict(m.chat.base, m.chat.cand, L);
    if ('hit' in c) return c.hit;
    Object.assign(numbers, c.numbers);
  }
  return { verdict: 'kept', reason: m.chat ? 'no journey got worse and the chat score held' : 'no journey got worse', numbers };
}

// ---- which changes are chat changes ----

type FileLike = string | { path: string; oldPath?: string; status?: string };
/** S6-R3: does a change touch a chat path (either side of a rename)? A `dir/**` entry of CHAT_PATHS is a prefix, the rest an exact file */
export function isChatChange(files: FileLike[]): boolean {
  const hit = (p: string) => CHAT_PATHS.some((g) => (g.endsWith('/**') ? p.startsWith(g.slice(0, -2)) : p === g));
  return files.some((f) => (typeof f === 'string' ? hit(f) : hit(f.path) || (f.oldPath !== undefined && hit(f.oldPath))));
}

// ---- skip rules (spec §4.1) ----

/** the skip reason of the switch off (FW-a: that skip is recorded in runner-history and outcomes.jsonl only, never on the mission) */
export const SKIP_SWITCH_OFF = 'the outcome check is off (Settings › Evolution)';

/** why a live change is not measured, or null (checked in this order) */
export function measureSkip(o: { enabled: boolean; supported: boolean; origin: string; injected: boolean; injectKind?: string | undefined; live: boolean; baseKept: boolean; stale: boolean }): string | null {
  if (o.origin === 'revert') return 'a revert is not measured';
  // S6-R11: the outcome demos (--inject-slowdown, --inject-chat-break) are the only injected runs that are measured
  if (o.injected && o.injectKind !== 'outcome') return 'an injected demo run is not measured (only the outcome demos are)';
  if (!o.supported) return 'the outcome check is not supported by this server image';
  if (!o.enabled) return SKIP_SWITCH_OFF;
  if (!o.live) return 'the change is not live any more';
  if (!o.baseKept) return 'the base image of the change is no longer kept';
  if (o.stale) return 'the change went live too long ago (stale): its measurement would not be fair';
  return null;
}

// ---- the records: cap, brake, counts, series ----

const timeOf = (r: { at: string }) => (typeof r.at === 'string' ? Date.parse(r.at) : Number.NaN);
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** S6-R6: persona A/B runs left today (UTC): every `change` or `manual` record of today with `personas: true` used one (demos and errors too) */
export function personaCapLeft(records: OutcomeRecord[], now: number): number {
  const today = dayOf(now);
  const used = records.filter((r) => (r.kind === 'change' || r.kind === 'manual') && r.personas === true && Number.isFinite(timeOf(r)) && dayOf(timeOf(r)) === today).length;
  return Math.max(0, OUTCOME_LIMITS.personaAbPerDay - used);
}

/** a measured change the brake counts: a real, completed-or-failed measurement of a change (no demo, no skip, no uncounted error, no manual run) */
const isCounted = (r: OutcomeRecord) => r.kind === 'change' && r.injected !== true && r.uncounted !== true
  && (r.verdict === 'kept' || r.verdict === 'reverted' || r.verdict === 'error');

/**
 * §5: among the counted measurements after the last brake record or switch-on, the newest 8: more than 4 of them `error` turns the
 * outcome check off. With fewer than 8 it needs more than 4 errors, so never before 5.
 */
export function outcomeBrake(records: OutcomeRecord[]): { off: boolean; why?: string } {
  let start = 0;
  records.forEach((r, i) => {
    if (r.kind === 'brake' || (r.kind === 'switch' && r.on !== false)) start = i + 1;
  });
  const last = records.slice(start).filter(isCounted).slice(-OUTCOME_LIMITS.brakeWindow);
  const bad = last.filter((r) => r.verdict === 'error').length;
  if (bad <= OUTCOME_LIMITS.brakeMax) return { off: false };
  return { off: true, why: `${bad} of the last ${last.length} measurements ended in error (more than ${OUTCOME_LIMITS.brakeMax} of ${OUTCOME_LIMITS.brakeWindow} turns the outcome check off, S6-R6)` };
}

/** the status counts of the last 7 days: measured and skipped changes (demos and manual runs left out) */
export function outcomeCounts(records: OutcomeRecord[], now: number): { kept: number; reverted: number; error: number; skipped: number; sinceDays: 7 } {
  const since = now - OUTCOME_LIMITS.countDays * DAY_MS;
  const c = { kept: 0, reverted: 0, error: 0, skipped: 0, sinceDays: 7 as const };
  for (const r of records) {
    if (r.kind !== 'change' || r.injected === true) continue;
    if (r.verdict !== 'kept' && r.verdict !== 'reverted' && r.verdict !== 'error' && r.verdict !== 'skipped') continue;
    const t = timeOf(r);
    if (!Number.isFinite(t) || t < since || t > now + 60_000) continue;
    c[r.verdict]++;
  }
  return c;
}

export type ChatPoint = { day: string; at: string; score: number; failed: number };

/**
 * The daily chat check's series for the status: the newest score of each UTC day, the last 30 days (counted back from the newest
 * record's day), oldest to newest.
 */
export function chatSeries(records: OutcomeRecord[]): ChatPoint[] {
  const newestOfDay = new Map<string, { t: number; r: OutcomeRecord }>();
  for (const r of records) {
    if (r.kind !== 'chat' || typeof r.score !== 'number' || !Number.isFinite(r.score)) continue;
    const t = timeOf(r);
    if (!Number.isFinite(t)) continue;
    const d = dayOf(t);
    const cur = newestOfDay.get(d);
    if (!cur || t >= cur.t) newestOfDay.set(d, { t, r });
  }
  const days = [...newestOfDay.keys()].sort();
  if (days.length === 0) return [];
  const newestDay = Date.parse(`${days[days.length - 1]}T00:00:00Z`);
  const oldest = dayOf(newestDay - (OUTCOME_LIMITS.seriesDays - 1) * DAY_MS);
  return days.filter((d) => d >= oldest).map((d) => {
    const { r } = newestOfDay.get(d)!;
    return { day: d, at: r.at, score: r.score as number, failed: r.failed ?? 0 };
  });
}

/** S6-P10: the owner notification of the daily chat check: a reason when the score is below 3.0 or 3 answers failed, else null */
export function chatAlert(score: number | null, failed: number): string | null {
  const why: string[] = [];
  if (score !== null && score < OUTCOME_LIMITS.chatAlertScore) why.push(`the chat score is ${score.toFixed(2)}, below ${OUTCOME_LIMITS.chatAlertScore.toFixed(1)}`);
  if (failed >= OUTCOME_LIMITS.chatAlertFails) why.push(`${failed} failed answers (${OUTCOME_LIMITS.chatAlertFails} or more)`);
  return why.length === 0 ? null : why.join('; ');
}

// ---- the Guard's history ----

/** the Guard's history `measure` end event of one sha, as parseMeasureEnd reads it */
export type MeasureEnd = { ok: true; metrics: MeasureMetrics; detail?: string } | { ok: false; failedStep?: string; reason: string };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function checkAnswer(a: unknown): boolean {
  if (!isObj(a)) return false;
  return (a.turn === 1 || a.turn === 2 || a.turn === 3) && typeof a.question === 'string' && typeof a.answer === 'string'
    && (a.ms === null || isNum(a.ms)) && typeof a.failed === 'boolean' && (a.score === null || (isNum(a.score) && a.score >= 1 && a.score <= 5)) && typeof a.why === 'string';
}
function checkSide(s: unknown): boolean {
  if (!isObj(s) || !Array.isArray(s.personas) || !isNum(s.answersAsked) || !isNum(s.answersCaused)) return false;
  return s.personas.every((p) => isObj(p) && typeof p.persona === 'string' && (p.judgeError === null || typeof p.judgeError === 'string')
    && Array.isArray(p.answers) && p.answers.every(checkAnswer));
}
function checkRun(r: unknown): boolean {
  if (!isObj(r)) return false;
  return isNum(r.round) && (r.side === 'base' || r.side === 'cand') && typeof r.journey === 'string' && typeof r.ok === 'boolean'
    && (r.readyMs === null || isNum(r.readyMs)) && isNum(r.failedRequests) && Array.isArray(r.consoleErrors) && r.consoleErrors.every((s) => typeof s === 'string');
}

/** null when `m` is a well-formed MeasureMetrics of `cand`, else what is wrong (fail closed: a bad shape never feeds a verdict) */
function metricsProblem(m: unknown, cand: string): string | null {
  if (!isObj(m)) return 'missing';
  if (m.v !== 1) return 'version';
  if (m.kind !== 'ab' && m.kind !== 'chat') return 'kind';
  if (m.cand !== cand) return 'candidate';
  if (m.base !== null && typeof m.base !== 'string') return 'base';
  if (!Array.isArray(m.order) || !isNum(m.seconds)) return 'order or seconds';
  if (!Array.isArray(m.journeys) || !m.journeys.every(checkRun)) return 'journeys';
  if (m.facts !== null && !isObj(m.facts)) return 'facts';
  if (m.chat !== null) {
    if (!isObj(m.chat) || !checkSide(m.chat.cand) || (m.chat.base !== null && !checkSide(m.chat.base))) return 'chat';
  }
  return null;
}

/**
 * The newest `measure` end event of `cand` in the Guard's history.jsonl text (as parseTestEnd for `test`): the metrics of an ok line,
 * or the failure (`failedStep`, `reason`) of an ok:false line; null when there is none. Start lines, other shas and other steps are
 * ignored. An ok line whose metrics are malformed is a failure, never a verdict input. The caller passes only the lines written since
 * its run started.
 */
export function parseMeasureEnd(text: string, cand: string): MeasureEnd | null {
  let found: MeasureEnd | null = null;
  for (const l of text.split('\n')) {
    if (!l.includes(cand)) continue;
    let e: Record<string, unknown>;
    try { e = JSON.parse(l) as Record<string, unknown>; } catch { continue; }
    if (!isObj(e) || e.sha !== cand || e.step !== 'measure' || e.event !== 'end') continue;
    if (e.ok === true) {
      const bad = metricsProblem(e.metrics, cand);
      found = bad !== null ? { ok: false, reason: `malformed measure metrics (${bad})` }
        : { ok: true, metrics: e.metrics as MeasureMetrics, ...(typeof e.detail === 'string' ? { detail: e.detail.slice(0, 600) } : {}) };
    } else {
      found = { ok: false, ...(typeof e.failedStep === 'string' ? { failedStep: e.failedStep.slice(0, 40) } : {}),
        reason: typeof e.reason === 'string' ? e.reason.slice(0, 600) : typeof e.detail === 'string' ? e.detail.slice(0, 600) : 'the measurement failed' };
    }
  }
  return found;
}

// ---- the journey contract (S6-R12) ----

/** the contract's markers that the web app does not carry (sorted); `found` is every `data-journey` value in web/src */
export function missingJourneyMarkers(contract: JourneyContract, found: Set<string>): string[] {
  return contractMarkers(contract).filter((m) => !found.has(m));
}
