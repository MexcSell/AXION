// The outcome verdict rule and its pure helpers (step 6, outcome.ts): no I/O, no Docker, no Guard. A false `reverted` costs a good
// change, so every threshold is tested on both sides of its boundary and every noise case must keep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_PATHS, JOURNEY_SLOW_MIN_MS, OUTCOME_FLOOR, OUTCOME_LIMITS } from './config.ts';
import { chatAlert, chatScore, chatSeries, isChatChange, measureSkip, missingJourneyMarkers, outcomeBrake, outcomeCounts, parseMeasureEnd,
  personaCapLeft, SIGN_IN, verdict } from './outcome.ts';
import { loadJourneyContract } from './prompts.ts';
// @ts-expect-error the script is plain JavaScript (it runs in the browsers image without a build)
import { SIGN_IN as JOURNEYS_SIGN_IN } from '../outcomes/journeys.mjs';
import type { OutcomeRecord } from './outcome.ts';
import type { ChatAnswer, ChatSide, JourneyContract, JourneyRun, MeasureMetrics, PersonaTranscript, Side } from '../guard/measure-types.ts';

const CAND = 'c'.repeat(40);
const BASE = 'b'.repeat(40);

// ---- builders ----

type RunSpec = { ok?: boolean; ms?: number | null; con?: string[] };
/** one journey: three base and three candidate runs (base/cand are lists of 3 specs or readyMs numbers) */
function journey(name: string, base: (number | RunSpec)[], cand: (number | RunSpec)[]): JourneyRun[] {
  const mk = (side: Side, list: (number | RunSpec)[]): JourneyRun[] => list.map((x, i) => {
    const s: RunSpec = typeof x === 'number' ? { ms: x } : x;
    const ok = s.ok !== false;
    return { round: i + 1, side, journey: name, ok, readyMs: ok ? (s.ms ?? 1000) : (s.ms ?? null), failedRequests: 0, consoleErrors: s.con ?? [] };
  });
  return [...mk('base', base), ...mk('cand', cand)];
}
const ORDER: Side[][] = [['base', 'cand'], ['cand', 'base'], ['base', 'cand']];
function metrics(journeys: JourneyRun[], chat: MeasureMetrics['chat'] = null): MeasureMetrics {
  return { v: 1, kind: 'ab', cand: CAND, base: BASE, order: ORDER, journeys, chat, facts: null, seconds: 300 };
}
const ans = (turn: 1 | 2 | 3, score: number | null, failed = false): ChatAnswer => ({ turn, question: 'q', answer: failed ? '' : 'a', ms: failed ? null : 1000, failed, score, why: 'w' });
/** a persona with three answers; `scores` is 3 numbers (a `f` marks a failed answer) */
function persona(name: string, scores: (number | 'f')[], judgeError: string | null = null): PersonaTranscript {
  return { persona: name, answers: scores.map((s, i) => (s === 'f' ? ans((i + 1) as 1 | 2 | 3, null, true) : ans((i + 1) as 1 | 2 | 3, s))), judgeError };
}
const side = (personas: PersonaTranscript[], asked = 9, caused = 9): ChatSide => ({ personas, answersAsked: asked, answersCaused: caused });
const THREE = (a: (number | 'f')[], b: (number | 'f')[], c: (number | 'f')[]) => [persona('owner', a), persona('member', b), persona('newcomer', c)];
const FLAT = journey('overview', [1000, 1000, 1000], [1000, 1000, 1000]);

// ---- config: limits and floor (S6-R13) ----

test('the limits hold the design values', () => {
  assert.deepEqual({ ...OUTCOME_LIMITS }, {
    personaAbPerDay: 4, answerMs: 90_000, brakeWindow: 8, brakeMax: 4, guardBusyMaxMs: 30 * 60_000, slowRatio: 1.3, slowMinMs: 300,
    brokenCandFails: 2, consoleRuns: 2, consoleExtra: 2, chatDrop: 1.0, chatAlertScore: 3.0, chatAlertFails: 3, seriesDays: 30, countDays: 7,
  });
  assert.deepEqual([...CHAT_PATHS], ['server/src/conversations/**', 'server/src/cloud/**', 'web/src/features/chat/**', 'shared/contracts/src/conversations.ts']);
});

test('limits are never below the floor', () => {
  for (const k of Object.keys(OUTCOME_FLOOR) as (keyof typeof OUTCOME_FLOOR)[]) {
    assert.ok(OUTCOME_LIMITS[k] >= OUTCOME_FLOOR[k], `${k}: ${OUTCOME_LIMITS[k]} < floor ${OUTCOME_FLOOR[k]}`);
  }
  assert.deepEqual({ ...OUTCOME_FLOOR }, { slowRatio: 1.3, slowMinMs: 300, brokenCandFails: 2, consoleRuns: 2, consoleExtra: 2, chatDrop: 1.0 });
});

test('a caller\'s limits below the floor are lifted to it (a lowered limit cannot cause a false revert)', () => {
  const low = { ...OUTCOME_LIMITS, slowRatio: 1.0, slowMinMs: 0, brokenCandFails: 1, consoleRuns: 1, consoleExtra: 0, chatDrop: 0.1 };
  // 1.29x and +299 ms keeps under the floor even when the passed limits would revert it
  assert.equal(verdict(metrics(journey('overview', [1000, 1000, 1000], [1290, 1290, 1290])), low).verdict, 'kept');
  assert.equal(verdict(metrics(journey('overview', [100, 100, 100], [399, 399, 399])), low).verdict, 'kept');
  // one failed candidate run does not break a journey
  assert.equal(verdict(metrics(journey('overview', [1000, 1000, 1000], [1000, { ok: false }, 1000])), low).verdict, 'kept');
});

// ---- rule 1: broken ----

test('rule 1: base 3/3 ok and 2 of 3 candidate runs failed is reverted (broken)', () => {
  const v = verdict(metrics(journey('missions', [1000, 1000, 1000], [{ ok: false }, 1000, { ok: false }])));
  assert.equal(v.verdict, 'reverted');
  assert.equal(v.rule, 'broken');
  assert.equal(v.journey, 'missions');
  assert.equal(v.numbers.candFails, 2);
  assert.equal(v.numbers.baseOk, 3);
});

test('rule 1: 3 of 3 candidate failures is reverted too', () => {
  assert.equal(verdict(metrics(journey('missions', [1000, 1000, 1000], [{ ok: false }, { ok: false }, { ok: false }]))).rule, 'broken');
});

test('rule 1 boundary: a single failed candidate run keeps', () => {
  const v = verdict(metrics(journey('missions', [1000, 1000, 1000], [1000, { ok: false }, 1000])));
  assert.equal(v.verdict, 'kept');
});

test('rule 1 boundary: one flaky base run keeps even when the candidate fails twice (the base was not 3/3 ok)', () => {
  const v = verdict(metrics(journey('missions', [1000, { ok: false }, 1000], [{ ok: false }, { ok: false }, 1000])));
  assert.equal(v.verdict, 'kept');
});

test('rule 1: the journey that broke is named when others are fine', () => {
  const v = verdict(metrics([...FLAT, ...journey('settings', [900, 900, 900], [{ ok: false }, { ok: false }, 900])]));
  assert.equal(v.rule, 'broken');
  assert.equal(v.journey, 'settings');
});

// I2 (final review, M14): journeys.mjs fails every other journey of a round whose sign-in failed, so one sign-in flake must not turn one
// other flake into a "broken" revert
/** every contract journey ok on both sides; `fail` lists [side, journey, round] runs that failed */
function rounds(fail: [Side, string, number][]): JourneyRun[] {
  const names = ['sign-in', 'overview', 'missions', 'agents', 'evolution', 'settings', 'gm-chat'];
  const out: JourneyRun[] = [];
  for (let round = 1; round <= 3; round++) {
    for (const s of ['base', 'cand'] as Side[]) {
      const signInFailed = fail.some(([fs, fj, fr]) => fs === s && fj === 'sign-in' && fr === round);
      for (const j of names) {
        const ok = !(signInFailed || fail.some(([fs, fj, fr]) => fs === s && fj === j && fr === round));
        out.push({ round, side: s, journey: j, ok, readyMs: ok ? 1000 + round : null, failedRequests: 0, consoleErrors: [] });
      }
    }
  }
  return out;
}

test('I2: one candidate sign-in flake plus one other flake keeps (the sign-in round is left out for the other journeys)', () => {
  const v = verdict(metrics(rounds([['cand', 'sign-in', 1], ['cand', 'missions', 3]])));
  assert.equal(v.verdict, 'kept', JSON.stringify(v));
  assert.equal(v.numbers.maxCandFails, 1, 'the closest approach counts the rounds the rule looked at');
  // the same with the base's sign-in flaking: the base is not 3/3 ok on those journeys, so rule 1 never applies to them
  assert.equal(verdict(metrics(rounds([['base', 'sign-in', 2], ['cand', 'missions', 1]]))).verdict, 'kept');
  // rule 2 does not apply to a journey with a failed round (fewer than 6 ok runs): no slower verdict from the flake
  assert.notEqual(verdict(metrics(rounds([['cand', 'sign-in', 1]]))).rule, 'slower');
});

test('I2: the verdict\'s sign-in journey is the one journeys.mjs runs first and the contract names', () => {
  assert.equal(SIGN_IN, JOURNEYS_SIGN_IN);
  assert.ok(loadJourneyContract().journeys.some((j) => j.name === SIGN_IN));
});

test('I2: a real sign-in break (candidate sign-in fails 2 of 3, base 3/3) is still reverted by rule 1 on sign-in', () => {
  const v = verdict(metrics(rounds([['cand', 'sign-in', 1], ['cand', 'sign-in', 3]])));
  assert.deepEqual([v.verdict, v.rule, v.journey], ['reverted', 'broken', 'sign-in']);
  assert.equal(v.numbers.candFails, 2);
  // a journey that fails in 2 rounds whose sign-in worked is still broken next to a sign-in flake in the third
  const w = verdict(metrics(rounds([['cand', 'sign-in', 2], ['cand', 'agents', 1], ['cand', 'agents', 3]])));
  assert.deepEqual([w.verdict, w.rule, w.journey, w.numbers.candFails, w.numbers.candRuns], ['reverted', 'broken', 'agents', 2, 2]);
});

// ---- rule 2: slower ----

test('rule 2: exactly 1.3x and +300 ms reverts', () => {
  const v = verdict(metrics(journey('overview', [1000, 1000, 1000], [1300, 1300, 1300])));
  assert.equal(v.verdict, 'reverted');
  assert.equal(v.rule, 'slower');
  assert.equal(v.journey, 'overview');
  assert.equal(v.numbers.baseMedian, 1000);
  assert.equal(v.numbers.candMedian, 1300);
  assert.equal(v.numbers.deltaMs, 300);
});

test('rule 2 boundary: 1.29x keeps', () => {
  assert.equal(verdict(metrics(journey('overview', [1000, 1000, 1000], [1290, 1290, 1290]))).verdict, 'kept');
});

test('rule 2 boundary: +299 ms keeps even at a far larger ratio', () => {
  // 100 -> 399: ratio 3.99, but only +299 ms
  assert.equal(verdict(metrics(journey('overview', [100, 100, 100], [399, 399, 399]))).verdict, 'kept');
  // 100 -> 400: +300 ms and 4x reverts
  assert.equal(verdict(metrics(journey('overview', [100, 100, 100], [400, 400, 400]))).rule, 'slower');
});

test('rule 2: the ratio compares medians and tolerates float noise (3 x 1.3 style products)', () => {
  // 1.3 x 3000 = 3900 exactly intended; 2300 x 1.3 = 2990.0000000000005 in floats, so 2990 still counts as exactly 1.3x
  assert.equal(verdict(metrics(journey('overview', [2300, 2300, 2300], [2990, 2990, 2990]))).rule, 'slower');
});

test('rule 2 boundary: every candidate run must be above every base run (a tie or an overlap keeps)', () => {
  // min cand 1500 equals max base 1500: not above
  assert.equal(verdict(metrics(journey('overview', [1000, 1000, 1500], [1500, 2000, 2000]))).verdict, 'kept');
  // one above: min cand 1501 > max base 1500, medians 1000 vs 2000
  assert.equal(verdict(metrics(journey('overview', [1000, 1000, 1500], [1501, 2000, 2000]))).rule, 'slower');
});

test('A/A-like noise keeps: overlapping times', () => {
  assert.equal(verdict(metrics(journey('overview', [1000, 1400, 1100], [1300, 1200, 1500]))).verdict, 'kept');
});

test('A/A-like noise keeps: a single slow candidate run', () => {
  assert.equal(verdict(metrics(journey('overview', [1000, 1000, 1000], [1000, 1000, 6000]))).verdict, 'kept');
});

test('rule 2 uses the median, not the mean (one outlier does not make a slower journey)', () => {
  // all above the base, but the median 1200 is only 1.2x
  assert.equal(verdict(metrics(journey('overview', [1000, 1000, 1000], [1100, 1200, 9000]))).verdict, 'kept');
});

test('a failed run\'s readyMs never enters rule 2: with any run not ok the rule does not apply', () => {
  // the failed candidate run carries a stale readyMs of 9000; the other two are fast. Without the all-ok guard the 6 runs could look slow
  const failedWithMs = journey('overview', [1000, 1000, 1000], [{ ok: true, ms: 5000 }, { ok: true, ms: 5000 }, { ok: false, ms: 5000 }]);
  assert.equal(verdict(metrics(failedWithMs)).verdict, 'kept');
  // a failed base run: not all 6 ok, so no slower verdict even if the candidate is clearly slower
  const failedBase = journey('overview', [1000, { ok: false, ms: 10 }, 1000], [5000, 5000, 5000]);
  assert.equal(verdict(metrics(failedBase)).verdict, 'kept');
});

test('rule 2 ignores runs with a null readyMs (never a number)', () => {
  const j = journey('overview', [1000, 1000, 1000], [5000, 5000, 5000]);
  j[4] = { ...j[4], readyMs: null }; // ok but no time: not usable, so the rule does not apply
  assert.equal(verdict(metrics(j)).verdict, 'kept');
});

test('rule 2 holds on a raised limit: 1.4x keeps when slowRatio is 1.5', () => {
  assert.equal(verdict(metrics(journey('overview', [1000, 1000, 1000], [1400, 1400, 1400])), { ...OUTCOME_LIMITS, slowRatio: 1.5 }).verdict, 'kept');
  assert.equal(verdict(metrics(journey('overview', [1000, 1000, 1000], [1500, 1500, 1500])), { ...OUTCOME_LIMITS, slowRatio: 1.5 }).rule, 'slower');
});

// ---- rule 2: the per-journey raise (S6-R19, A/A calibration 2026-12-01) ----

test('the per-journey slowMinMs raise is only gm-chat at 750 ms, never below the floor', () => {
  assert.deepEqual({ ...JOURNEY_SLOW_MIN_MS }, { 'gm-chat': 750 });
  for (const [j, ms] of Object.entries(JOURNEY_SLOW_MIN_MS)) assert.ok(ms >= OUTCOME_FLOOR.slowMinMs, `${j}: ${ms} < floor`);
});

test('A/A run 1 of the calibration keeps: gm-chat bimodal flip 1324 -> 1749 ms (1.32x, +425 ms, every cand above every base)', () => {
  // the real numbers of the false revert (base max 1737, cand min 1746)
  assert.equal(verdict(metrics(journey('gm-chat', [1290, 1324, 1737], [1746, 1749, 1752]))).verdict, 'kept');
  // the widest flip seen (trial T-4: 1261 vs 1736) keeps too, with jitter on top
  assert.equal(verdict(metrics(journey('gm-chat', [1261, 1261, 1261], [1749, 1749, 1749]))).verdict, 'kept');
  // the same numbers on any other journey still revert (the raise is gm-chat only)
  assert.equal(verdict(metrics(journey('overview', [1290, 1324, 1737], [1746, 1749, 1752]))).rule, 'slower');
});

test('a real gm-chat slowdown at +750 ms and 1.3x still reverts; +749 ms keeps', () => {
  const v = verdict(metrics(journey('gm-chat', [1300, 1300, 1300], [2050, 2050, 2050])));
  assert.equal(v.rule, 'slower');
  assert.equal(v.journey, 'gm-chat');
  assert.equal(verdict(metrics(journey('gm-chat', [1300, 1300, 1300], [2049, 2049, 2049]))).verdict, 'kept');
  // a planted 1.5 s delay on gm-chat reverts
  assert.equal(verdict(metrics(journey('gm-chat', [1300, 1300, 1300], [2800, 2800, 2800]))).rule, 'slower');
});

test('a journey named like an Object.prototype key gets no raise (never NaN, so rule 2 still fires)', () => {
  assert.equal(verdict(metrics(journey('constructor', [1000, 1000, 1000], [1400, 1400, 1400]))).rule, 'slower');
  assert.equal(verdict(metrics(journey('toString', [1000, 1000, 1000], [1400, 1400, 1400]))).rule, 'slower');
});

test('the per-journey raise never lowers: a caller slowMinMs above 750 wins for gm-chat too', () => {
  assert.equal(verdict(metrics(journey('gm-chat', [1300, 1300, 1300], [2100, 2100, 2100])), { ...OUTCOME_LIMITS, slowMinMs: 900 }).verdict, 'kept');
});

// ---- rule 3: console ----

const SIG = 'TypeError: x is undefined';
test('rule 3: a new signature in 2 of 3 candidate runs, none in base, and total +2 reverts', () => {
  const v = verdict(metrics(journey('missions', [1000, 1000, 1000], [{ con: [SIG] }, { con: [SIG] }, 1000])));
  assert.equal(v.verdict, 'reverted');
  assert.equal(v.rule, 'console');
  assert.equal(v.journey, 'missions');
  assert.equal(v.numbers.candRuns, 2);
  assert.equal(v.numbers.candTotal, 2);
  assert.equal(v.numbers.baseTotal, 0);
});

test('rule 3 boundary: a signature in only 1 of 3 candidate runs keeps (even with 2 errors in that run)', () => {
  assert.equal(verdict(metrics(journey('missions', [1000, 1000, 1000], [{ con: [SIG, 'other'] }, 1000, 1000]))).verdict, 'kept');
});

test('rule 3 boundary: a signature that is also in one base run keeps (not new)', () => {
  assert.equal(verdict(metrics(journey('missions', [{ con: [SIG] }, 1000, 1000], [{ con: [SIG] }, { con: [SIG] }, { con: [SIG] }]))).verdict, 'kept');
});

test('rule 3 boundary: the total must be at least base total + 2 (+1 keeps, +2 reverts)', () => {
  // cand total 2 (sig twice) vs base total 1 (another signature once): +1, keeps
  assert.equal(verdict(metrics(journey('missions', [{ con: ['noise'] }, 1000, 1000], [{ con: [SIG] }, { con: [SIG] }, 1000]))).verdict, 'kept');
  // cand total 2 vs base total 0: +2, reverts
  assert.equal(verdict(metrics(journey('missions', [1000, 1000, 1000], [{ con: [SIG] }, { con: [SIG] }, 1000]))).rule, 'console');
  // cand total 3 vs base total 1: +2, reverts
  assert.equal(verdict(metrics(journey('missions', [{ con: ['noise'] }, 1000, 1000], [{ con: [SIG] }, { con: [SIG, 'x'] }, 1000]))).rule, 'console');
});

test('rule 3: the base total counts every run of the base, the signature test too (a signature in a failed base run is not new)', () => {
  assert.equal(verdict(metrics(journey('missions', [{ ok: false, con: [SIG] }, 1000, 1000], [{ con: [SIG] }, { con: [SIG] }, 1000]))).verdict, 'kept');
});

test('rule 3: one run repeating a signature counts as one run of it', () => {
  // the same signature 3 times in one candidate run is still 1 run: keeps
  assert.equal(verdict(metrics(journey('missions', [1000, 1000, 1000], [{ con: [SIG, SIG, SIG] }, 1000, 1000]))).verdict, 'kept');
});

test('rule 3 works on exact strings (cut signatures that differ stay different, T1-F1)', () => {
  const a = 'ReferenceError: foo is not def';
  const b = 'ReferenceError: foo is not defined';
  assert.equal(verdict(metrics(journey('missions', [1000, 1000, 1000], [{ con: [a] }, { con: [b] }, 1000]))).verdict, 'kept');
  assert.equal(verdict(metrics(journey('missions', [1000, 1000, 1000], [{ con: [a] }, { con: [a] }, 1000]))).rule, 'console');
});

test('rule 3 holds on raised limits (consoleRuns 3)', () => {
  const m = metrics(journey('missions', [1000, 1000, 1000], [{ con: [SIG] }, { con: [SIG] }, 1000]));
  assert.equal(verdict(m, { ...OUTCOME_LIMITS, consoleRuns: 3 }).verdict, 'kept');
});

// ---- rule order ----

test('rules are checked in order: broken wins over slower over console', () => {
  const broken = journey('a', [1000, 1000, 1000], [{ ok: false }, { ok: false }, 1000]);
  const slower = journey('b', [1000, 1000, 1000], [2000, 2000, 2000]);
  const cons = journey('c', [1000, 1000, 1000], [{ con: [SIG] }, { con: [SIG] }, 1000]);
  assert.equal(verdict(metrics([...cons, ...slower, ...broken])).rule, 'broken');
  assert.equal(verdict(metrics([...cons, ...slower])).rule, 'slower');
  assert.equal(verdict(metrics([...cons])).rule, 'console');
});

test('a rule hit beats a chat error; a chat hit comes only after rules 1 to 3', () => {
  const chat = { base: side(THREE([5, 5, 5], [5, 5, 5], [5, 5, 5])), cand: side(THREE([1, 1, 1], [1, 1, 1], [1, 1, 1])) };
  assert.equal(verdict(metrics(journey('a', [1000, 1000, 1000], [2000, 2000, 2000]), chat)).rule, 'slower');
});

test('a kept verdict carries the calibration numbers', () => {
  const v = verdict(metrics(journey('overview', [1000, 1000, 1000], [1200, 1200, 1200])));
  assert.equal(v.verdict, 'kept');
  assert.equal(v.rule, undefined);
  assert.equal(v.numbers.maxRatio, 1.2);
  assert.equal(v.numbers.maxDeltaMs, 200);
  for (const x of Object.values(v.numbers)) assert.ok(Number.isFinite(x));
});

// ---- rule 4: chat ----

const GOOD = THREE([5, 5, 5], [5, 5, 5], [5, 5, 5]); // score 5
test('chatScore: the mean of the answers, a failed answer counts as 1', () => {
  assert.equal(chatScore(side(GOOD)), 5);
  assert.equal(chatScore(side([persona('a', [5, 'f', 3])])), 3);
  assert.equal(chatScore(side([persona('a', [5, 5, 5]), persona('b', [1, 1, 1])])), 3);
});

test('chatScore: a persona with a judge error is left out; no scored answer is null', () => {
  assert.equal(chatScore(side([persona('a', [5, 5, 5]), persona('b', [1, 1, 1], 'unparsable')])), 5);
  assert.equal(chatScore(side([persona('b', [1, 1, 1], 'unparsable')])), null);
  assert.equal(chatScore(side([])), null);
});

test('rule 4: a score exactly 1.0 lower with at least as many failed answers reverts', () => {
  const base = THREE([5, 5, 5], [5, 5, 5], [5, 5, 5]);
  const cand = THREE([4, 4, 4], [4, 4, 4], [4, 4, 4]);
  const v = verdict(metrics(FLAT, { base: side(base), cand: side(cand) }));
  assert.equal(v.verdict, 'reverted');
  assert.equal(v.rule, 'chat');
  assert.equal(v.numbers.baseScore, 5);
  assert.equal(v.numbers.candScore, 4);
});

test('rule 4 boundary: exactly 1.0 lower on a repeating mean still reverts (float safe)', () => {
  // base 29/9 = 3.2222..., cand 20/9 = 2.2222...: exactly 1.0 apart
  const base = THREE([4, 3, 3], [3, 3, 3], [4, 3, 3]);
  const cand = THREE([3, 2, 2], [2, 2, 2], [3, 2, 2]);
  assert.equal(verdict(metrics(FLAT, { base: side(base), cand: side(cand) })).rule, 'chat');
});

test('A/A-like noise keeps: a candidate score 0.9 lower', () => {
  // base 45/9 = 5; cand 36.9... use 10 answers? three personas x3 = 9 answers: sums 45 vs 37 -> 0.889 lower
  const cand = THREE([4, 4, 4], [4, 4, 4], [5, 4, 4]);
  const v = verdict(metrics(FLAT, { base: side(GOOD), cand: side(cand) }));
  assert.ok((v.numbers.baseScore ?? 0) - (v.numbers.candScore ?? 0) < 1);
  assert.equal(v.verdict, 'kept');
});

test('A/A-like noise keeps: a 1.0 lower score with fewer failed answers', () => {
  // base: one failed answer (counts 1): (40 + 1)/9 = 4.556. cand: no failure, 32/9 = 3.556: exactly 1.0 lower
  const base = THREE([5, 5, 5], [5, 5, 5], [5, 5, 'f']);
  const cand = THREE([4, 4, 4], [4, 4, 4], [3, 3, 2]);
  const sb = chatScore(side(base)) as number;
  const sc = chatScore(side(cand)) as number;
  assert.ok(sb - sc >= 1 - 1e-9, `fixture: ${sb} - ${sc}`);
  const v = verdict(metrics(FLAT, { base: side(base), cand: side(cand) }));
  assert.equal(v.verdict, 'kept');
  assert.equal(v.numbers.candFailed, 0);
  assert.equal(v.numbers.baseFailed, 1);
});

test('rule 4: equal failed answers count as "at least as many" (reverts)', () => {
  const base = THREE([5, 5, 'f'], [5, 5, 5], [5, 5, 5]);
  const cand = THREE([3, 3, 'f'], [3, 3, 3], [3, 3, 3]);
  assert.equal(verdict(metrics(FLAT, { base: side(base), cand: side(cand) })).rule, 'chat');
});

test('rule 4: a higher candidate score keeps', () => {
  assert.equal(verdict(metrics(FLAT, { base: side(THREE([2, 2, 2], [2, 2, 2], [2, 2, 2])), cand: side(GOOD) })).verdict, 'kept');
});

test('rule 4: judge errors drop the persona from both sides (pairing)', () => {
  // the cand judge failed for "member" only. Unpaired, base would score 5 and cand (owner 2, newcomer 2) 2: a revert.
  // Paired, "member" leaves both sides: base owner 2 / newcomer 2 versus cand owner 2 / newcomer 2: kept.
  const base = [persona('owner', [2, 2, 2]), persona('member', [5, 5, 5]), persona('newcomer', [2, 2, 2])];
  const cand = [persona('owner', [2, 2, 2]), persona('member', [1, 1, 1], 'judge reply not parsable'), persona('newcomer', [2, 2, 2])];
  const v = verdict(metrics(FLAT, { base: side(base), cand: side(cand) }));
  assert.equal(v.verdict, 'kept');
  assert.equal(v.numbers.baseScore, 2);
  assert.equal(v.numbers.candScore, 2);
  assert.equal(v.numbers.personas, 2);
  // a base-side judge error drops it from the cand side too
  const base2 = [persona('owner', [5, 5, 5]), persona('member', [5, 5, 5], 'err'), persona('newcomer', [5, 5, 5])];
  const cand2 = [persona('owner', [5, 5, 5]), persona('member', [1, 1, 1]), persona('newcomer', [5, 5, 5])];
  assert.equal(verdict(metrics(FLAT, { base: side(base2), cand: side(cand2) })).verdict, 'kept');
});

test('rule 4: a real drop in the paired personas still reverts when one persona is dropped', () => {
  const base = [persona('owner', [5, 5, 5]), persona('member', [5, 5, 5], 'err'), persona('newcomer', [5, 5, 5])];
  const cand = [persona('owner', [3, 3, 3]), persona('member', [5, 5, 5]), persona('newcomer', [3, 3, 3])];
  assert.equal(verdict(metrics(FLAT, { base: side(base), cand: side(cand) })).rule, 'chat');
});

test('rule 4: 2 judge errors (more than 1) is error, never reverted', () => {
  const base = [persona('owner', [5, 5, 5]), persona('member', [5, 5, 5], 'err'), persona('newcomer', [5, 5, 5])];
  const cand = [persona('owner', [1, 1, 1]), persona('member', [1, 1, 1]), persona('newcomer', [1, 1, 1], 'err')];
  const v = verdict(metrics(FLAT, { base: side(base), cand: side(cand) }));
  assert.equal(v.verdict, 'error');
  assert.match(v.reason, /judge/);
});

test('rule 4: 1 judge error is not an error by itself', () => {
  const cand = [persona('owner', [5, 5, 5]), persona('member', [5, 5, 5], 'err'), persona('newcomer', [5, 5, 5])];
  assert.equal(verdict(metrics(FLAT, { base: side(GOOD), cand: side(cand) })).verdict, 'kept');
});

test('rule 4: answersCaused above answersAsked is error (either side)', () => {
  assert.equal(verdict(metrics(FLAT, { base: side(GOOD), cand: side(GOOD, 9, 10) })).verdict, 'error');
  assert.equal(verdict(metrics(FLAT, { base: side(GOOD, 9, 12), cand: side(GOOD) })).verdict, 'error');
  assert.match(verdict(metrics(FLAT, { base: side(GOOD), cand: side(GOOD, 9, 10) })).reason, /answers/);
  // equal or fewer is fine
  assert.equal(verdict(metrics(FLAT, { base: side(GOOD, 9, 9), cand: side(GOOD, 9, 7) })).verdict, 'kept');
});

test('rule 4: personas missing on one side leave the pairing; nothing comparable is error', () => {
  const cand = [persona('owner', [5, 5, 5])];
  assert.equal(verdict(metrics(FLAT, { base: side(GOOD), cand: side(cand) })).verdict, 'kept');
  assert.equal(verdict(metrics(FLAT, { base: side([persona('x', [5, 5, 5])]), cand: side([persona('y', [1, 1, 1])]) })).verdict, 'error');
});

test('rule 4: a non-failed answer without a score is a judge gap, so that persona is dropped from both sides', () => {
  const holey: PersonaTranscript = { persona: 'member', answers: [ans(1, 5), ans(2, null), ans(3, 5)], judgeError: null };
  const base = [persona('owner', [5, 5, 5]), persona('member', [5, 5, 5]), persona('newcomer', [5, 5, 5])];
  const cand = [persona('owner', [5, 5, 5]), holey, persona('newcomer', [5, 5, 5])];
  const v = verdict(metrics(FLAT, { base: side(base), cand: side(cand) }));
  assert.equal(v.verdict, 'kept');
  assert.equal(v.numbers.personas, 2);
});

test('rule 4 holds on a raised limit (chatDrop 1.5)', () => {
  const cand = THREE([4, 4, 4], [4, 4, 4], [4, 4, 4]);
  assert.equal(verdict(metrics(FLAT, { base: side(GOOD), cand: side(cand) }), { ...OUTCOME_LIMITS, chatDrop: 1.5 }).verdict, 'kept');
});

// ---- bad input ----

test('a measurement without a base, or a chat-only measurement, or an A/B whose chat base is missing, is error (never kept silently, never reverted)', () => {
  assert.equal(verdict({ ...metrics(FLAT), base: null }).verdict, 'error');
  assert.equal(verdict({ ...metrics(FLAT), kind: 'chat' }).verdict, 'error');
  assert.equal(verdict(metrics(FLAT, { base: null, cand: side(GOOD) })).verdict, 'error');
});

test('a measurement with no journey runs at all is error', () => {
  assert.equal(verdict(metrics([])).verdict, 'error');
});

// ---- isChatChange ----

test('isChatChange: the chat paths, by prefix and the one exact file', () => {
  assert.equal(isChatChange(['server/src/conversations/responder.ts']), true);
  assert.equal(isChatChange(['server/src/cloud/model.ts']), true);
  assert.equal(isChatChange(['web/src/features/chat/ChatPanel.tsx']), true);
  assert.equal(isChatChange(['shared/contracts/src/conversations.ts']), true);
  assert.equal(isChatChange([{ path: 'web/src/features/chat/deep/a/b.tsx', status: 'A' }]), true);
  assert.equal(isChatChange(['README.md', 'server/src/missions/x.ts']), false);
  assert.equal(isChatChange(['server/src/conversationsX/a.ts', 'server/src/cloud.ts', 'web/src/features/chatter/a.ts']), false);
  assert.equal(isChatChange(['shared/contracts/src/conversations.test.ts', 'shared/contracts/src/conversations.ts.bak']), false);
  assert.equal(isChatChange([]), false);
});

test('isChatChange: a rename out of a chat path counts through oldPath', () => {
  assert.equal(isChatChange([{ path: 'server/src/other/a.ts', status: 'R', oldPath: 'server/src/conversations/a.ts' }]), true);
});

// ---- measureSkip ----

const OK = { enabled: true, supported: true, origin: 'owner', injected: false, injectKind: undefined as string | undefined, live: true, baseKept: true, stale: false };
test('measureSkip: null for a normal live change', () => {
  assert.equal(measureSkip(OK), null);
});

test('measureSkip: every skip reason', () => {
  assert.match(measureSkip({ ...OK, origin: 'revert' }) ?? '', /revert/);
  assert.match(measureSkip({ ...OK, injected: true, injectKind: 'defect' }) ?? '', /injected/);
  assert.match(measureSkip({ ...OK, injected: true }) ?? '', /injected/);
  assert.match(measureSkip({ ...OK, supported: false }) ?? '', /not supported/);
  assert.match(measureSkip({ ...OK, enabled: false }) ?? '', /off/);
  assert.match(measureSkip({ ...OK, live: false }) ?? '', /live/);
  assert.match(measureSkip({ ...OK, baseKept: false }) ?? '', /base/);
  assert.match(measureSkip({ ...OK, stale: true }) ?? '', /stale|old/);
});

test('measureSkip: an outcome demo (S6-R11) is measured, other injected demos are not', () => {
  assert.equal(measureSkip({ ...OK, injected: true, injectKind: 'outcome' }), null);
});

test('measureSkip: the order (revert, injected, unsupported, off, not live, base, stale)', () => {
  const all = { enabled: false, supported: false, origin: 'revert', injected: true, injectKind: 'defect', live: false, baseKept: false, stale: true };
  const seen: (string | null)[] = [];
  seen.push(measureSkip(all));
  seen.push(measureSkip({ ...all, origin: 'owner' }));
  seen.push(measureSkip({ ...all, origin: 'owner', injected: false }));
  seen.push(measureSkip({ ...all, origin: 'owner', injected: false, supported: true }));
  seen.push(measureSkip({ ...all, origin: 'owner', injected: false, supported: true, enabled: true }));
  seen.push(measureSkip({ ...all, origin: 'owner', injected: false, supported: true, enabled: true, live: true }));
  seen.push(measureSkip({ ...all, origin: 'owner', injected: false, supported: true, enabled: true, live: true, baseKept: true }));
  assert.equal(new Set(seen).size, 7);
  assert.ok(seen.every((s) => typeof s === 'string' && s.length > 0));
});

// ---- the persona cap ----

const T = (iso: string) => Date.parse(iso);
const rec = (o: Partial<OutcomeRecord> & { at: string }): OutcomeRecord => ({ kind: 'change', ...o });
test('the cap: the 5th persona run of the day is refused', () => {
  const now = T('2026-12-01T15:00:00Z');
  const runs = (n: number) => Array.from({ length: n }, (_, i): OutcomeRecord => rec({ at: `2026-12-01T0${i}:30:00Z`, personas: true, verdict: 'kept' }));
  assert.equal(personaCapLeft([], now), 4);
  assert.equal(personaCapLeft(runs(3), now), 1);
  assert.equal(personaCapLeft(runs(4), now), 0);
  assert.equal(personaCapLeft(runs(5), now), 0);
});

test('the cap: the count resets at UTC midnight', () => {
  const four = Array.from({ length: 4 }, (_, i): OutcomeRecord => rec({ at: `2026-12-01T2${i}:00:00Z`, personas: true, verdict: 'kept' }));
  assert.equal(personaCapLeft(four, T('2026-12-01T23:59:59Z')), 0);
  assert.equal(personaCapLeft(four, T('2026-12-02T00:00:00Z')), 4);
  assert.equal(personaCapLeft(four, T('2026-12-02T00:00:01Z')), 4);
});

test('the cap: counts persona A/B runs of change and manual records (also injected and error ones), not journeys-only, skipped or daily chat runs', () => {
  const now = T('2026-12-01T15:00:00Z');
  const rs: OutcomeRecord[] = [
    rec({ at: '2026-12-01T01:00:00Z', personas: true, verdict: 'kept' }),
    rec({ at: '2026-12-01T02:00:00Z', kind: 'manual', personas: true, verdict: 'kept' }),
    rec({ at: '2026-12-01T03:00:00Z', personas: true, verdict: 'error', injected: true }),
    rec({ at: '2026-12-01T04:00:00Z', personas: true, verdict: 'error', uncounted: true }),
    rec({ at: '2026-12-01T05:00:00Z', personas: false, verdict: 'kept' }),
    rec({ at: '2026-12-01T06:00:00Z', verdict: 'skipped' }),
    { at: '2026-12-01T07:00:00Z', kind: 'chat', score: 4, failed: 0 },
    { at: '2026-12-01T08:00:00Z', kind: 'brake' },
  ];
  assert.equal(personaCapLeft(rs, now), 0);
  assert.equal(personaCapLeft(rs.slice(0, 3), now), 1);
  assert.equal(personaCapLeft(rs.slice(4), now), 4);
});

test('the cap: a bad timestamp is ignored', () => {
  assert.equal(personaCapLeft([rec({ at: 'nope', personas: true })], T('2026-12-01T15:00:00Z')), 4);
});

// ---- the brake ----

const mk = (verdict: 'kept' | 'reverted' | 'error', extra: Partial<OutcomeRecord> = {}, at = '2026-12-01T10:00:00Z'): OutcomeRecord => ({ at, kind: 'change', verdict, ...extra });
const errs = (n: number, extra: Partial<OutcomeRecord> = {}) => Array.from({ length: n }, () => mk('error', extra));
const oks = (n: number) => Array.from({ length: n }, () => mk('kept'));

test('the brake fires at 5 errors of the last 8, and not at 4', () => {
  assert.equal(outcomeBrake([...oks(3), ...errs(5)]).off, true);
  assert.equal(outcomeBrake([...oks(4), ...errs(4)]).off, false);
  assert.equal(outcomeBrake([...errs(4)]).off, false);
  assert.equal(outcomeBrake([...errs(5)]).off, true); // fewer than 8 records: more than 4 errors fires
  assert.match(outcomeBrake([...oks(3), ...errs(5)]).why ?? '', /5 of the last 8/);
});

test('the brake looks only at the newest 8 counted records', () => {
  // 5 old errors then 8 kept: window is all kept
  assert.equal(outcomeBrake([...errs(5), ...oks(8)]).off, false);
  // 8 kept then 5 errors: window has 5 errors
  assert.equal(outcomeBrake([...oks(8), ...errs(5)]).off, true);
});

test('the brake restarts after a brake record or a switch-on', () => {
  const sw: OutcomeRecord = { at: '2026-12-01T11:00:00Z', kind: 'switch', on: true };
  assert.equal(outcomeBrake([...errs(6), sw]).off, false);
  assert.equal(outcomeBrake([...errs(6), sw, ...errs(4)]).off, false);
  assert.equal(outcomeBrake([...errs(6), sw, ...errs(5)]).off, true);
  const br: OutcomeRecord = { at: '2026-12-01T11:00:00Z', kind: 'brake' };
  assert.equal(outcomeBrake([...errs(6), br]).off, false);
  assert.equal(outcomeBrake([...errs(6), br, ...errs(5)]).off, true);
  // a switch-off does not restart the window
  assert.equal(outcomeBrake([...errs(5), { at: '2026-12-01T11:00:00Z', kind: 'switch', on: false }]).off, true);
});

test('the brake ignores injected, skipped, uncounted, manual and chat records', () => {
  assert.equal(outcomeBrake([...errs(4), ...errs(3, { injected: true })]).off, false);
  assert.equal(outcomeBrake([...errs(4), ...errs(3, { uncounted: true })]).off, false);
  assert.equal(outcomeBrake([...errs(4), ...errs(3, { kind: 'manual' })]).off, false);
  assert.equal(outcomeBrake([...errs(4), ...Array.from({ length: 3 }, () => mk('error', { verdict: 'skipped' }))]).off, false);
  assert.equal(outcomeBrake([...errs(4), ...Array.from({ length: 3 }, (): OutcomeRecord => ({ at: '2026-12-01T10:00:00Z', kind: 'chat', score: 1, failed: 9 }))]).off, false);
  // and skipped/injected records do not push real errors out of the window
  assert.equal(outcomeBrake([...errs(5), ...oks(0), ...Array.from({ length: 6 }, () => mk('kept', { injected: true }))]).off, true);
});

// ---- counts ----

test('outcomeCounts: 7 days of change records, injected left out', () => {
  const now = T('2026-12-08T12:00:00Z');
  const rs: OutcomeRecord[] = [
    mk('kept', {}, '2026-12-01T11:59:59Z'), // 7 days + 1 s ago: out
    mk('kept', {}, '2026-12-01T12:00:00Z'),
    mk('kept', {}, '2026-12-05T12:00:00Z'),
    mk('reverted', {}, '2026-12-06T12:00:00Z'),
    mk('error', {}, '2026-12-07T12:00:00Z'),
    mk('error', { uncounted: true }, '2026-12-07T13:00:00Z'),
    mk('kept', { injected: true }, '2026-12-07T14:00:00Z'),
    mk('kept', { kind: 'manual' }, '2026-12-07T15:00:00Z'),
    mk('kept', {}, 'garbage'),
    { at: '2026-12-07T16:00:00Z', kind: 'change', verdict: 'skipped' },
  ];
  assert.deepEqual(outcomeCounts(rs, now), { kept: 2, reverted: 1, error: 2, skipped: 1, sinceDays: 7 });
});

// ---- chat series and alert ----

const chat = (at: string, score: number | null, failed = 0): OutcomeRecord => ({ at, kind: 'chat', score: score as number, failed });
test('chatSeries: one score per UTC day (the newest of the day), oldest to newest', () => {
  const s = chatSeries([chat('2026-12-01T01:00:00Z', 3), chat('2026-12-01T20:00:00Z', 4), chat('2026-12-02T00:00:00Z', 2.5, 1)]);
  assert.deepEqual(s.map((x) => [x.day, x.score, x.failed]), [['2026-12-01', 4, 0], ['2026-12-02', 2.5, 1]]);
});

test('the series keeps 30 days and one score per day', () => {
  const days = Array.from({ length: 35 }, (_, i) => chat(new Date(Date.UTC(2026, 10, 1 + i, 9)).toISOString(), 3 + (i % 3) * 0.5));
  const s = chatSeries(days);
  assert.equal(s.length, 30);
  assert.equal(s[s.length - 1].day, '2026-12-05');
  assert.equal(s[0].day, '2026-11-06');
  assert.equal(new Set(s.map((x) => x.day)).size, 30);
  // two records on the newest day still make one point
  assert.equal(chatSeries([...days, chat('2026-12-05T20:00:00Z', 1)]).length, 30);
});

test('chatSeries: only chat records with a finite score; the window ends at the newest record', () => {
  const s = chatSeries([chat('2026-12-01T01:00:00Z', null), mk('kept'), { at: '2026-12-01T02:00:00Z', kind: 'manual', score: 4 }, chat('bad', 4)]);
  assert.deepEqual(s, []);
  assert.deepEqual(chatSeries([]), []);
  // a record 30 days older than the newest day is out, 29 days older is in
  const t = chatSeries([chat('2026-11-01T10:00:00Z', 3), chat('2026-11-02T10:00:00Z', 3), chat('2026-12-01T10:00:00Z', 3)]);
  assert.deepEqual(t.map((x) => x.day), ['2026-11-02', '2026-12-01']);
});

test('chatAlert: below 3.0 or 3 or more failed answers, not at exactly 3.0 with 2 failed', () => {
  assert.equal(chatAlert(3.0, 2), null);
  assert.equal(chatAlert(4.5, 0), null);
  assert.match(chatAlert(2.99, 0) ?? '', /2\.99/);
  assert.match(chatAlert(4.5, 3) ?? '', /3 failed/);
  assert.notEqual(chatAlert(2, 5), null);
  assert.equal(chatAlert(null, 2), null);
  assert.notEqual(chatAlert(null, 3), null);
});

// ---- parseMeasureEnd ----

const M = metrics(FLAT);
const endLine = (o: Record<string, unknown>) => JSON.stringify({ at: '2026-12-01T10:00:00Z', step: 'measure', event: 'end', ...o });
test('parseMeasureEnd: the metrics of the matching end line', () => {
  const text = [endLine({ sha: CAND, ok: true, detail: 'done', metrics: M })].join('\n');
  const r = parseMeasureEnd(text, CAND);
  assert.ok(r && r.ok);
  assert.deepEqual(r.metrics, M);
  assert.equal(r.detail, 'done');
});

test('parseMeasureEnd ignores another sha and a start line', () => {
  const other = 'd'.repeat(40);
  const text = [
    JSON.stringify({ at: 'x', sha: CAND, step: 'measure', event: 'start' }),
    endLine({ sha: other, ok: true, metrics: { ...M, cand: other } }),
    JSON.stringify({ at: 'x', sha: CAND, step: 'test', event: 'end', ok: true }),
    JSON.stringify({ at: 'x', sha: CAND, step: 'deploy', event: 'end', ok: true }),
  ].join('\n');
  assert.equal(parseMeasureEnd(text, CAND), null);
  assert.equal(parseMeasureEnd('', CAND), null);
  assert.equal(parseMeasureEnd('not json\n{broken', CAND), null);
});

test('parseMeasureEnd: the newest matching end line wins; an ok:false line is the failure with its step and reason', () => {
  const text = [
    endLine({ sha: CAND, ok: true, metrics: M }),
    'garbage line mentioning ' + CAND,
    endLine({ sha: CAND, ok: false, failedStep: 'boot', reason: 'candidate did not boot' }),
  ].join('\n');
  const r = parseMeasureEnd(text, CAND);
  assert.ok(r && !r.ok);
  assert.equal(r.failedStep, 'boot');
  assert.equal(r.reason, 'candidate did not boot');
  const later = text + '\n' + endLine({ sha: CAND, ok: true, metrics: M });
  assert.equal(parseMeasureEnd(later, CAND)?.ok, true);
});

test('parseMeasureEnd: malformed metrics on an ok line fail closed as a failure (never a verdict input)', () => {
  const bad = (m: unknown) => parseMeasureEnd(endLine({ sha: CAND, ok: true, metrics: m }), CAND);
  for (const m of [undefined, null, 'x', [], { ...M, v: 2 }, { ...M, journeys: 'no' }, { ...M, cand: 'e'.repeat(40) },
    { ...M, journeys: [{ round: 1, side: 'base', journey: 'a', ok: 'yes', readyMs: 1, failedRequests: 0, consoleErrors: [] }] },
    { ...M, journeys: [{ round: 1, side: 'mid', journey: 'a', ok: true, readyMs: 1, failedRequests: 0, consoleErrors: [] }] },
    { ...M, journeys: [{ round: 1, side: 'base', journey: 'a', ok: true, readyMs: 1, failedRequests: 0, consoleErrors: [3] }] },
    { ...M, chat: { base: null, cand: { personas: 'x', answersAsked: 1, answersCaused: 1 } } },
    { ...M, chat: { base: null, cand: { personas: [{ persona: 'a', answers: [{ turn: 1 }], judgeError: null }], answersAsked: 1, answersCaused: 1 } } },
  ]) {
    const r = bad(m);
    assert.ok(r && !r.ok, JSON.stringify(m));
    assert.match(r.reason, /malformed/);
  }
  // a chat measurement parses
  const withChat = metrics(FLAT, { base: side(GOOD), cand: side(GOOD) });
  assert.equal(bad(withChat)?.ok, true);
});

test('parseMeasureEnd: a failure line without a string reason still reads as a failure', () => {
  const r = parseMeasureEnd(endLine({ sha: CAND, ok: false }), CAND);
  assert.ok(r && !r.ok);
  assert.equal(typeof r.reason, 'string');
});

// ---- missingJourneyMarkers ----

test('missingJourneyMarkers: the contract markers not found, sorted', () => {
  const c: JourneyContract = { version: 1, journeys: [
    { name: 'sign-in', route: '/overview', ready: 'overview-ready', inputs: ['signin-name', 'signin-submit'] },
    { name: 'gm-chat', route: '/overview', ready: 'chat-launch', open: 'chat-launch', then: 'chat-ready', post: true, sent: 'chat-sent' },
  ] };
  assert.deepEqual(missingJourneyMarkers(c, new Set(['overview-ready', 'chat-launch', 'chat-ready', 'chat-sent', 'signin-name', 'signin-submit'])), []);
  assert.deepEqual(missingJourneyMarkers(c, new Set(['overview-ready', 'chat-launch'])), ['chat-ready', 'chat-sent', 'signin-name', 'signin-submit']);
  assert.deepEqual(missingJourneyMarkers(c, new Set()), ['chat-launch', 'chat-ready', 'chat-sent', 'overview-ready', 'signin-name', 'signin-submit']);
});
