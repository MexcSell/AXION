// Step 7 (Task 1): the pure population logic (population.ts). No I/O: every input is built in the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  POPULATION, SEQUENTIAL, admit, budgetCheck, distance, drawParent, evictee, flips, mergeAA, membersOf, neighbours, nearDuplicate, nextMargin,
  novelty, outcomeOf, paired, quotaCourtesy, racedOut, textDistance, wordSet,
  cycleBudget, finalCheck, meanOf, meanScore, oneDecimal, poolAggregates, rejudgeBudget, rejudgeQueue, repeatSubsetOf, sequentialDecision,
  sequentialStep, FULL_PURPOSES, SUBSET_PURPOSES,
} from './population.ts';
import * as population from './population.ts';
import { EVOLVE_BENCH_WEEKLY } from '../../shared/contracts/src/evolve-loop.ts';
import * as calibrate from './calibrate.ts';
import { barText } from './calibrate.ts';
import type { Member, MeanScore, TaskOutcome } from './population.ts';
import type { BenchRunRow } from './bench.ts';
import type { HistoryEntry } from './loop.ts';

const DAY = 24 * 3600 * 1000;
const member = (version: number, words: string, o: Partial<Member> = {}): Member => ({
  version, parent: null, text: wordSet(words), behaviour: null, fitness: null, engineerSeconds: null, inPool: true, joinedAt: null, active: false, ...o,
});
const beh = (...o: TaskOutcome[]) => new Map(o.map((x, i) => [`t${i}`, x] as [string, TaskOutcome]));
const ids = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
const set = (...w: string[]) => new Set(w);
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test('the constants are the design\'s', () => {
  assert.deepEqual(POPULATION, {
    poolMax: 5, k: 3, lambda: 0.5, activeMinWeight: 0.10, nearDuplicate: 0.15, admitBehind: 2, admitNovelFitness: 0.5,
    evictProtectMs: 3 * DAY, marginMin: 2, marginMax: 4, weeklyEngineerMin: 240, oneOffEngineerMin: 180, quotaCourtesyMs: DAY,
    stoppedPerPurposePerDay: 2, neighbours: 2, cycleReserveMin: 110, rejudgeReserveMin: 80, rejudgeCapMin: 320,
  });
});

test('outcomeOf maps the bench failedSteps', () => {
  assert.equal(outcomeOf({ solved: true, failedStep: null }), 'solved');
  assert.equal(outcomeOf({ solved: false, failedStep: 'judge' }), 'judge');
  assert.equal(outcomeOf({ solved: false, failedStep: 'gates' }), 'gates');
  assert.equal(outcomeOf({ solved: false, failedStep: 'build' }), 'other');
  assert.equal(outcomeOf({ solved: false, failedStep: null }), 'other');
  assert.equal(outcomeOf({ solved: false, failedStep: 'no change' }), 'other');
});

test('textDistance: identical 0, disjoint 1, both empty 0', () => {
  assert.equal(textDistance(set('a', 'b'), set('b', 'a')), 0);
  assert.equal(textDistance(set('a', 'b'), set('c')), 1);
  assert.equal(textDistance(new Set(), new Set()), 0);
  assert.equal(textDistance(set('a'), new Set()), 1);
});

test('wordSet: case, spacing and punctuation do not matter', () => {
  assert.deepEqual(wordSet('Make ONE  small change.'), wordSet('make one small change'));
  assert.deepEqual([...wordSet('Make ONE  small change.')].sort(), ['change', 'make', 'one', 'small']);
  assert.equal(wordSet('').size, 0);
  assert.equal(wordSet('  ... !? ').size, 0);
  assert.ok(wordSet('a well-known (fix), ok?').has('well-known'));
  assert.ok(wordSet('Ünïcode 42').has('42'));
});

test('wordSet: a bare hyphen bullet is not a word', () => {
  assert.deepEqual([...wordSet('- fail-before\n-- check -')].sort(), ['check', 'fail-before']);
  assert.equal(wordSet('- -- ---').size, 0);
});

test('the live calibration: made-up texts with a hand-computed word-set distance', () => {
  const a = wordSet('Make one small change to the code, and run the tests.');
  const b = wordSet('Make ONE small change and add a test for it!');
  // a: make one small change to the code and run tests (10); b: make one small change and add a test for it (10); shared 5, union 15
  assert.equal(a.size, 10);
  assert.equal(b.size, 10);
  assert.equal(textDistance(a, b).toFixed(2), '0.67');
});

test('distance: behaviour and text weigh half each', () => {
  const a = member(1, 'a b', { behaviour: beh('solved', 'solved', 'judge', 'gates') });
  const b = member(2, 'a c', { behaviour: beh('solved', 'judge', 'judge', 'other') });
  // a vs b: 2 of 4 outcomes differ (0.5), text {a,b} vs {a,c} is 1 - 1/3
  const c = member(3, 'a b c d', { behaviour: beh('solved', 'judge', 'judge', 'other') });
  const d = member(4, 'a b', { behaviour: beh('solved', 'solved', 'judge', 'gates') });
  near(textDistance(c.text, d.text), 0.5);
  near(distance(d, c, ids(4)), 0.5 * 0.5 + 0.5 * 0.5);
  near(distance(a, b, ids(4)), 0.5 * 0.5 + 0.5 * (1 - 1 / 3));
  near(distance(a, a, ids(4)), 0);
});

test('distance: text only when a behaviour is missing', () => {
  const a = member(1, 'a b c d', { behaviour: beh('solved', 'judge') });
  const b = member(2, 'a b', { behaviour: null });
  near(distance(a, b, ids(2)), 0.5);
  near(distance(b, a, ids(2)), 0.5);
  near(distance(b, member(3, 'a b'), ids(2)), 0);
  // no train ids at all: nothing to compare, text only
  const c = member(4, 'a b c d', { behaviour: new Map() });
  near(distance(a, c, []), 0);
});

test('novelty: k nearest, alone is 1', () => {
  const m = member(1, 'a b c d');
  assert.equal(novelty(m, [m], ids(2)), 1);
  assert.equal(novelty(m, [], ids(2)), 1);
  const archive = [
    m,
    member(2, 'a b c d'),             // 0
    member(3, 'a b c d e f'),         // 1 - 4/6
    member(4, 'a b'),                 // 0.5
    member(5, 'a b c d e f g h'),     // 1 - 4/8 = 0.5
    member(6, 'x y z'),               // 1
  ];
  const d = [0, 1 - 4 / 6, 0.5, 0.5, 1].sort((x, y) => x - y);
  near(novelty(m, archive, ids(2)), (d[0] + d[1] + d[2]) / 3);
  // fewer others than k: the mean of those
  near(novelty(m, [m, member(2, 'a b')], ids(2)), 0.5);
});

test('drawParent: deterministic for a seed', () => {
  const pool = [
    { version: 3, fitness: 0.5, novelty: 0.4, active: false },
    { version: 1, fitness: 0.6, novelty: 0.3, active: true },
    { version: 2, fitness: 0.4, novelty: 0.9, active: false },
  ];
  const a = drawParent(pool, 's20261202');
  const b = drawParent([...pool].reverse(), 's20261202');
  assert.deepEqual(a, b);
  assert.deepEqual(a.weights.map((w) => w.version), [1, 2, 3]);
  assert.ok([1, 2, 3].includes(a.chosen));
  // the seed moves the pick across many seeds, and the frequencies follow the weights
  const counts = new Map<number, number>();
  for (let i = 0; i < 3000; i++) { const c = drawParent(pool, `seed-${i}`).chosen; counts.set(c, (counts.get(c) ?? 0) + 1); }
  for (const w of a.weights) assert.ok(Math.abs((counts.get(w.version) ?? 0) / 3000 - w.weight) < 0.04, `v${w.version}`);
});

test('drawParent: the active gets at least 10%', () => {
  const pool = [
    { version: 1, fitness: 0, novelty: 0, active: true },
    { version: 2, fitness: 1, novelty: 0, active: false },
    { version: 3, fitness: 1, novelty: 0, active: false },
  ];
  const { weights } = drawParent(pool, 'x');
  near(weights[0].weight, 0.10);
  near(weights[1].weight, 0.45);
  near(weights.reduce((s, w) => s + w.weight, 0), 1);
  for (let i = 0; i < 200; i++) assert.ok(drawParent(pool, `k${i}`).weights[0].weight >= 0.10 - 1e-12);
  // a lone active is the only choice
  const lone = drawParent([{ version: 7, fitness: 0, novelty: 0, active: true }], 'y');
  assert.equal(lone.chosen, 7);
  near(lone.weights[0].weight, 1);
});

test('drawParent: all fitness null or 0 is uniform', () => {
  const pool = [
    { version: 1, fitness: null, novelty: 0, active: true },
    { version: 2, fitness: 0, novelty: 0, active: false },
    { version: 3, fitness: null, novelty: 0, active: false },
    { version: 4, fitness: 0, novelty: 0, active: false },
  ];
  const { weights, chosen } = drawParent(pool, 'z');
  for (const w of weights) { assert.ok(Number.isFinite(w.weight)); near(w.weight, 0.25); }
  assert.ok([1, 2, 3, 4].includes(chosen));
});

test('drawParent: weights are proportional to (f + 0.5n)²', () => {
  const pool = [
    { version: 1, fitness: 0.6, novelty: 0.4, active: true },   // 0.8 -> 0.64
    { version: 2, fitness: 0.4, novelty: 0.2, active: false },  // 0.5 -> 0.25
    { version: 3, fitness: null, novelty: 0.4, active: false }, // 0.2 -> 0.04
  ];
  const { weights } = drawParent(pool, 'p');
  const total = 0.64 + 0.25 + 0.04;
  near(weights[0].weight, 0.64 / total);
  near(weights[1].weight, 0.25 / total);
  near(weights[2].weight, 0.04 / total);
  assert.deepEqual(weights[2], { version: 3, fitness: null, novelty: 0.4, weight: weights[2].weight });
});

test('neighbours: the two nearest by text, the parent excluded, ties by lower version', () => {
  const parent = member(1, 'a b c d');
  const archive = [
    parent,
    member(5, 'a b c x'),   // 1 - 3/5 = 0.4
    member(4, 'a b c y'),   // 0.4
    member(3, 'a b c d e f g h'), // 0.5
    member(2, 'p q r'),     // 1
  ];
  assert.deepEqual(neighbours(parent, archive), [4, 5]);
  assert.deepEqual(neighbours(parent, archive, 3), [4, 5, 3]);
  assert.deepEqual(neighbours(parent, [parent]), []);
  // an equal distance: fewer engineer seconds first, then the lower version
  const t1 = member(7, 'a b c x', { engineerSeconds: 900 });
  const t2 = member(6, 'a b c y', { engineerSeconds: 100 });
  const t3 = member(2, 'a b c z', { engineerSeconds: 100 });
  assert.deepEqual(neighbours(parent, [parent, t1, t2, t3]), [2, 6]);
});

test('nearDuplicate: below 0.15 refuses, at 0.15 does not', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
  const base = member(4, words(20));
  // 17 shared of 20 = union 20 -> 0.15 apart exactly? child {w0..w16} vs 20: 1 - 17/20 = 0.15
  assert.equal(nearDuplicate(wordSet(words(17)), [base]), null);
  // 18 of 20 -> 0.10
  const dup = nearDuplicate(wordSet(words(18)), [base, member(9, 'q r s')]);
  assert.equal(dup?.version, 4);
  near(dup!.distance, 0.1);
  assert.equal(nearDuplicate(wordSet(words(20)), [base])?.distance, 0);
  assert.equal(nearDuplicate(wordSet(words(20)), []), null);
  // the nearest wins when several are close
  const two = nearDuplicate(wordSet(words(19)), [base, member(2, words(20) + ' extra')]);
  assert.equal(two?.version, 4);
});

test('racedOut: N 12, active 10: 4 solved 1 left -> raced out (bar min(6, 8) = 6); 5 solved 1 left -> not', () => {
  assert.equal(racedOut(4, 1, 12, 10), true);
  assert.equal(racedOut(5, 1, 12, 10), false);
});

test('racedOut: N 12, active 7: bar min(6, 5) = 5, 4 solved 0 left -> out, 4 solved 1 left -> not', () => {
  assert.equal(racedOut(4, 0, 12, 7), true);
  assert.equal(racedOut(4, 1, 12, 7), false);
});

test('racedOut: active 2 -> never', () => {
  assert.equal(racedOut(0, 0, 12, 2), false);
  assert.equal(racedOut(0, 0, 12, 1), false);
  assert.equal(racedOut(0, 0, 12, 0), false);
});

const tasks = (s: string) => new Map(s.split('').map((c, i) => [`t${i}`, c === '1'] as [string, boolean]));

test('paired: wins and losses over the active\'s keys', () => {
  assert.deepEqual(paired(tasks('1100'), tasks('1010')), { wins: 1, losses: 1 });
  assert.deepEqual(paired(tasks('1110'), tasks('1000')), { wins: 2, losses: 0 });
  // a task the child lacks counts as unsolved; a task only the child has is outside the pairing
  const child = new Map([['t0', true], ['extra', true]]);
  assert.deepEqual(paired(child, new Map([['t0', false], ['t1', true]])), { wins: 1, losses: 1 });
});

test('admit: at most 2 behind', () => {
  // 12 tasks: active 9/12; a child at 7/12 is 2 behind, 6/12 is 3 behind
  assert.equal(admit({ childFitness: 7 / 12, childNovelty: 0, activeFitness: 9 / 12, trainTotal: 12, poolNovelties: [0.3, 0.5] }).admit, true);
  const r = admit({ childFitness: 6 / 12, childNovelty: 0, activeFitness: 9 / 12, trainTotal: 12, poolNovelties: [0.3, 0.5] });
  assert.equal(r.admit, false);
  assert.ok(r.reason.length > 0);
});

test('admit: novel above the median and >= 50%', () => {
  // 3 behind, but novelty 0.6 > the median 0.4 and fitness exactly 0.5
  const r = admit({ childFitness: 0.5, childNovelty: 0.6, activeFitness: 0.8, trainTotal: 10, poolNovelties: [0.2, 0.4, 0.9] });
  assert.equal(r.admit, true);
  // not above the median
  assert.equal(admit({ childFitness: 0.5, childNovelty: 0.4, activeFitness: 0.8, trainTotal: 10, poolNovelties: [0.2, 0.4, 0.9] }).admit, false);
  // an even pool: the median is the mean of the middle two (0.3)
  assert.equal(admit({ childFitness: 0.5, childNovelty: 0.31, activeFitness: 0.8, trainTotal: 10, poolNovelties: [0.2, 0.4] }).admit, true);
  assert.equal(admit({ childFitness: 0.5, childNovelty: 0.3, activeFitness: 0.8, trainTotal: 10, poolNovelties: [0.2, 0.4] }).admit, false);
});

test('admit: 40% and novel is refused', () => {
  assert.equal(admit({ childFitness: 0.4, childNovelty: 0.99, activeFitness: 0.8, trainTotal: 10, poolNovelties: [0.1] }).admit, false);
});

const pm = (version: number, fitness: number | null, novelty: number, joinedAt: number, o: { active?: boolean; engineerSeconds?: number | null } = {}) =>
  ({ version, fitness, novelty, active: o.active ?? false, joinedAt, ...(o.engineerSeconds !== undefined ? { engineerSeconds: o.engineerSeconds } : {}) });

test('evictee: a full pool with every member under 3 days gives null', () => {
  const now = 100 * DAY;
  const pool = [1, 2, 3, 4, 5].map((v) => pm(v, 0.1, 0.1, now - 2 * DAY, { active: v === 1 }));
  assert.equal(evictee(pool, now), null);
  assert.equal(evictee([pm(1, 0.1, 0.1, now - 9 * DAY, { active: true })], now), null);
  assert.equal(evictee([], now), null);
});

test('evictee: never the active, never younger than 3 days, lowest f + 0.5n; none -> null', () => {
  const now = 100 * DAY;
  const pool = [
    pm(1, 0.0, 0.0, now - 30 * DAY, { active: true }),   // the lowest score, but the active
    pm(2, 0.2, 0.0, now - 1 * DAY),                      // young
    pm(3, 0.5, 0.2, now - 3 * DAY),                      // 0.6, exactly 3 days: may leave
    pm(4, 0.3, 0.2, now - 10 * DAY),                     // 0.4
    pm(5, null, 0.6, now - 10 * DAY),                    // 0.3 (null fitness counts as 0)
  ];
  assert.equal(evictee(pool, now), 5);
  assert.equal(evictee(pool.filter((p) => p.version !== 5), now), 4);
  assert.equal(evictee(pool.filter((p) => p.version === 3), now), 3);
  assert.equal(evictee(pool.filter((p) => p.version !== 3 && p.version !== 4 && p.version !== 5), now), null);
});

test('evictee: equal f + 0.5n leaves the one that took more engineer seconds, then the higher version', () => {
  const now = 100 * DAY;
  const old = now - 10 * DAY;
  assert.equal(evictee([pm(2, 0.4, 0.2, old, { engineerSeconds: 100 }), pm(3, 0.4, 0.2, old, { engineerSeconds: 900 })], now), 3);
  assert.equal(evictee([pm(2, 0.4, 0.2, old, { engineerSeconds: 500 }), pm(3, 0.4, 0.2, old, { engineerSeconds: 500 })], now), 3);
  assert.equal(evictee([pm(2, 0.4, 0.2, old), pm(3, 0.4, 0.2, old)], now), 3);
});

test('nextMargin: 2..4 and raise-only', () => {
  assert.equal(nextMargin(0, null), 2);
  assert.equal(nextMargin(1, null), 2);
  assert.equal(nextMargin(7, null), 4);
  assert.equal(nextMargin(2, 3), 3);
  assert.equal(nextMargin(5, 3), 4);
  assert.equal(nextMargin(0, 9), 4);
});

test('mergeAA and flips', () => {
  const a = tasks('1100');
  const b = tasks('1010');
  assert.deepEqual([...mergeAA(a, b)], [['t0', true], ['t1', true], ['t2', true], ['t3', false]]);
  assert.equal(flips(a, b), 2);
  assert.equal(flips(a, a), 0);
  // a task in only one run counts as unsolved in the other
  assert.equal(mergeAA(new Map([['x', true]]), new Map([['y', false]])).get('x'), true);
  assert.equal(flips(new Map([['x', true]]), new Map([['y', false]])), 1);
});

const line = (at: number, o: Partial<HistoryEntry> & { error?: string; event?: string } = {}): HistoryEntry =>
  ({ at: new Date(at).toISOString(), event: 'note', ...o }) as HistoryEntry;

test('quotaCourtesy: a usage-limit error 23 h ago blocks, 25 h ago does not', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const msg = "Claude 1's usage limit reached|1764700000";
  assert.equal(quotaCourtesy([line(now - 23 * 3600e3, { event: 'self-improve', outcome: 'error', reason: msg })], now), msg);
  assert.equal(quotaCourtesy([line(now - 25 * 3600e3, { event: 'self-improve', outcome: 'error', reason: msg })], now), null);
  assert.equal(quotaCourtesy([line(now - 1 * 3600e3, { event: 'idea', error: 'HTTP 429 Too Many Requests' })], now), 'HTTP 429 Too Many Requests');
  assert.equal(quotaCourtesy([line(now - 1 * 3600e3, { event: 'quota', reason: 'paused' })], now), 'paused');
  assert.ok(quotaCourtesy([line(now - 1 * 3600e3, { event: 'quota' })], now));
  // an unrelated line, or no line, does not block
  assert.equal(quotaCourtesy([line(now - 1 * 3600e3, { event: 'end', reason: 'tests failed' })], now), null);
  assert.equal(quotaCourtesy([], now), null);
  // the newest matching line is the one reported
  const old = line(now - 20 * 3600e3, { reason: 'usage limit reached (old)' });
  const recent = line(now - 2 * 3600e3, { reason: 'usage limit reached (new)' });
  assert.equal(quotaCourtesy([old, recent], now), 'usage limit reached (new)');
  assert.equal(quotaCourtesy([recent, old], now), 'usage limit reached (new)');
});

test('budgetCheck: the one-off cap of 180 minutes only (final review M6: no hard-coded weekly 240 branch)', () => {
  // the one-off work sits outside the weekly minutes (S7-R17) and has its own cap
  assert.equal(budgetCheck({ oneOffSeconds: 179 * 60 }), null);
  assert.equal(budgetCheck({ oneOffSeconds: 180 * 60 }), null);
  assert.match(budgetCheck({ oneOffSeconds: 180 * 60 + 1 })!, /180/);
  // a week far over 240 minutes is not this check's business (the weekly budget is the setting, limits.ts)
  const usage = { weekSeconds: 9999 * 60, oneOffSeconds: 0 };
  assert.equal(budgetCheck(usage), null);
  assert.doesNotMatch(budgetCheck.toString(), /weeklyEngineerMin|weekSeconds/);
});

test('scores of another base are ignored', () => {
  const run = (id: string, benchBase: string): BenchRunRow => ({
    id, strategyVersion: 1, split: 'train', benchBase, state: 'done', purpose: 'cycle', solved: 1, total: 2, engineerSeconds: 1,
    startedAt: '2026-12-02T00:00:00Z', endedAt: null, results: null,
  });
  const runs = [run('a', 'base1'), run('b', 'base2'), run('c', 'base1')];
  assert.deepEqual(membersOf(runs, 'base1').map((r) => r.id), ['a', 'c']);
  assert.deepEqual(membersOf(runs, 'nope'), []);
});

// ---- step 8: the mean score, the sequential decision, the re-judge queue, the reserves ----

const BASE = 'b'.repeat(40);
const T = ['t1', 't2', 't3', 't4', 't5'];
let seq = 0;
/** a done train run of `version` on BASE over `tasks` (default the train ids), solving `solvedIds`; the start time rises with every call */
function run(version: number, purpose: string, solvedIds: string[], o: { tasks?: string[]; state?: string; base?: string; seconds?: number; startedAt?: string } = {}): BenchRunRow {
  seq++;
  return {
    id: `r${seq}`, strategyVersion: version, split: 'train', benchBase: o.base ?? BASE, state: o.state ?? 'done', purpose: purpose as BenchRunRow['purpose'],
    solved: solvedIds.length, total: (o.tasks ?? T).length, engineerSeconds: o.seconds ?? 600,
    startedAt: o.startedAt ?? new Date(Date.UTC(2026, 11, 1, 0, seq)).toISOString(), endedAt: null,
    results: (o.tasks ?? T).map((taskId) => ({ taskId, solved: solvedIds.includes(taskId), failedStep: null, engineerSeconds: 1, filesChanged: 0 })),
  };
}
const score = (runs: BenchRunRow[], version = 1) => meanScore(runs, { version, benchBase: BASE, trainIds: T.slice(0, 4) });
const T4 = T.slice(0, 4);

test('the sequential rule is calibrate.ts\'s (one source)', () => {
  assert.equal(population.SEQUENTIAL, calibrate.SEQUENTIAL);
  assert.equal(population.sequentialStep, calibrate.sequentialStep);
  assert.equal(SEQUENTIAL, calibrate.SEQUENTIAL);
  assert.equal(sequentialStep, calibrate.sequentialStep);
  assert.deepEqual([...FULL_PURPOSES], ['cycle', 'manual', 'aa', 'seed']);
  assert.deepEqual([...SUBSET_PURPOSES], ['repeat', 'rejudge']);
});

test('meanOf: a task counts its share over the runs that include it', () => {
  const a = new Map([['t1', true], ['t2', true], ['t3', true], ['t4', false]]);
  const b = new Map([['t2', true], ['t3', false]]);
  near(meanOf(T4, [a, b]), 2.5);
  near(meanOf(['t1', 't9'], [a, b]), 1);
  assert.equal(meanOf(T4, []), 0);
});

test('meanScore: the active\'s two A/A runs are averaged', () => {
  const oldest = run(1, 'aa', ['t4'], { tasks: T4 });
  const aa1 = run(1, 'aa', ['t1', 't2'], { tasks: T4 });
  const aa2 = run(1, 'aa', ['t1', 't3'], { tasks: T4 });
  const ms = score([aa2, oldest, aa1])!;
  near(ms.mean, 2);
  assert.equal(ms.runs, 2);
  assert.equal(ms.fullRuns, 3);
  assert.equal(ms.firstSolved, 2);
  assert.equal(ms.repeatRuns, 0);
  assert.deepEqual([...ms.first.entries()], [['t1', true], ['t2', true], ['t3', false], ['t4', false]]);
});

test('meanScore: a child\'s run 1 and its repeat runs', () => {
  const r1 = run(2, 'cycle', ['t1', 't2', 't3'], { tasks: T4, seconds: 700 });
  const rep1 = run(2, 'repeat', ['t2'], { tasks: ['t2', 't3'] });
  let ms = score([r1, rep1], 2)!;
  near(ms.mean, 2.5);
  assert.equal(ms.runs, 2);
  assert.equal(ms.repeatRuns, 1);
  assert.equal(ms.rejudgeRuns, 0);
  assert.equal(ms.firstSolved, 3);
  assert.equal(ms.engineerSeconds, 700);
  const rep2 = run(2, 'repeat', ['t3'], { tasks: ['t2', 't3'] });
  ms = score([rep2, rep1, r1], 2)!;
  near(ms.mean, 1 + 2 / 3 + 2 / 3);
  assert.equal(ms.runs, 3);
  assert.equal(ms.repeatRuns, 2);
  const rep3 = run(2, 'repeat', ['t2', 't3'], { tasks: ['t2', 't3'] });
  assert.equal(score([r1, rep1, rep2, rep3], 2)!.runs, 3, 'only the oldest 2 subset runs count');
});

test('meanScore: a seed member with rejudge runs counts rejudgeRuns; a later manual run never orphans the repeats', () => {
  const seed = run(3, 'seed', ['t1', 't2'], { tasks: T4 });
  const rj = run(3, 'rejudge', ['t1'], { tasks: ['t1', 't2'] });
  const manual = run(3, 'manual', ['t1', 't2', 't3', 't4'], { tasks: T4 });
  const ms = score([manual, rj, seed], 3)!;
  assert.equal(ms.rejudgeRuns, 1);
  assert.equal(ms.repeatRuns, 0);
  assert.equal(ms.fullRuns, 2);
  assert.equal(ms.firstSolved, 2);
  assert.equal(ms.runs, 2);
  near(ms.mean, 1.5);
});

test('meanScore: ignores another base, a stopped repeat, a raced-out run, a repeat with a foreign task and a repeat older than the full run', () => {
  const older = run(2, 'repeat', ['t2'], { tasks: ['t2', 't3'] });
  const r1 = run(2, 'cycle', ['t1', 't2', 't3'], { tasks: T4 });
  const otherBase = run(2, 'repeat', ['t2'], { tasks: ['t2', 't3'], base: 'c'.repeat(40) });
  const stopped = run(2, 'repeat', ['t2'], { tasks: ['t2', 't3'], state: 'stopped' });
  const raced = run(2, 'repeat', ['t2'], { tasks: ['t2', 't3'], state: 'raced-out' });
  const foreign = run(2, 'repeat', ['t2'], { tasks: ['t2', 't9'] });
  const otherVersion = run(5, 'repeat', ['t2'], { tasks: ['t2', 't3'] });
  const racedFull = run(2, 'cycle', ['t1'], { tasks: T4, state: 'raced-out' });
  const partialFull = run(2, 'cycle', ['t1'], { tasks: ['t1', 't2'] });
  const ms = score([older, r1, otherBase, stopped, raced, foreign, otherVersion, racedFull, partialFull], 2)!;
  assert.equal(ms.runs, 1);
  assert.equal(ms.fullRuns, 1);
  assert.equal(ms.repeatRuns, 0);
  near(ms.mean, 3);
});

test('meanScore: one A/A run is the score; none is null', () => {
  const aa = run(1, 'aa', ['t1', 't4'], { tasks: T4 });
  const ms = score([aa])!;
  near(ms.mean, 2);
  assert.equal(ms.runs, 1);
  assert.equal(score([]), null);
  assert.equal(score([run(2, 'cycle', ['t1'], { tasks: T4 })], 1), null);
  assert.equal(score([run(1, 'repeat', ['t1'], { tasks: ['t1'] })]), null);
});

test('repeatSubsetOf: T1\'s subset over the others\' shares, sorted', () => {
  const m = (...solved: string[]) => new Map(T.map((id) => [id, solved.includes(id)] as [string, boolean]));
  assert.deepEqual(repeatSubsetOf({ trainIds: T, others: [m('t1', 't2', 't5'), m('t1', 't5')], first: m('t1', 't3') }), ['t2', 't3', 't5']);
  assert.deepEqual(repeatSubsetOf({ trainIds: T, others: [], first: m('t1') }), T);
});

test('sequentialDecision reasons hold counts and means only', () => {
  const d = sequentialDecision;
  // the bars as text, built from SEQUENTIAL (S12-R7: never typed)
  const [go, c2, p2, p3] = [barText(SEQUENTIAL.go), barText(SEQUENTIAL.continue2), barText(SEQUENTIAL.pass2), barText(SEQUENTIAL.pass3)];
  assert.deepEqual(d({ k: 2, childMean: 6, activeMean: 5.5, activeRuns: 2 }), {
    step: 'refuse', d: 0.5, reason: `refused: mean 6.0 over 2 runs vs the active's 5.5 over 2 (${p2} needed to pass, ${c2} to continue)`,
  });
  const three = d({ k: 3, childMean: 23 / 3, activeMean: 5.5, activeRuns: 2 });
  assert.equal(three.step, 'pass');
  assert.equal(three.reason, `train passed: mean 7.7 over 3 runs vs 5.5 (${p3} needed)`);
  // each step at its bar exactly (run 1: 6.5 - 5.5 = 1; run 2: 7 - 5.5 = 1.5 continues, 8 - 5.5 = 5/2 passes; run 3: 43/6 - 5.5 = 5/3
  // passes) and under it (run 3: 7 - 5.5 = 3/2, a sixth under its bar)
  const all = [
    d({ k: 1, childMean: 5, activeMean: 5.5, activeRuns: 2 }),
    d({ k: 1, childMean: 6.5, activeMean: 5.5, activeRuns: 2 }),
    d({ k: 2, childMean: 6, activeMean: 5.5, activeRuns: 1 }),
    d({ k: 2, childMean: 7, activeMean: 5.5, activeRuns: 2 }),
    d({ k: 2, childMean: 8, activeMean: 5.5, activeRuns: 2 }),
    d({ k: 3, childMean: 7, activeMean: 5.5, activeRuns: 2 }),
    d({ k: 3, childMean: 43 / 6, activeMean: 5.5, activeRuns: 2 }),
  ];
  // the cases sit where the comment says, in sixths (sequentialStep's unit)
  const sixths = (x: number) => Math.round(6 * x);
  assert.deepEqual([1, 3, 4, 5, 6].map((i) => sixths(all[i]!.d)),
    [SEQUENTIAL.go, SEQUENTIAL.continue2, SEQUENTIAL.pass2, SEQUENTIAL.pass3 - 1 / 6, SEQUENTIAL.pass3].map(sixths));
  assert.deepEqual(all.map((x) => x.step), ['refuse', 'continue', 'refuse', 'continue', 'pass', 'refuse', 'pass']);
  assert.deepEqual(all.map((x) => x.reason), [
    `refused: mean 5.0 over 1 run vs the active's 5.5 over 2 (${go} needed to continue)`,
    `continue: mean 6.5 over 1 run vs the active's 5.5 over 2 (${go} reached; a repeat run follows)`,
    `refused: mean 6.0 over 2 runs vs the active's 5.5 over 1 (${p2} needed to pass, ${c2} to continue)`,
    `continue: mean 7.0 over 2 runs vs the active's 5.5 over 2 (${c2} reached, ${p2} needed to pass; a third run follows)`,
    `train passed: mean 8.0 over 2 runs vs 5.5 (${p2} needed)`,
    `refused: mean 7.0 over 3 runs vs the active's 5.5 over 2 (${p3} needed to pass)`,
    `train passed: mean 7.2 over 3 runs vs 5.5 (${p3} needed)`,
  ]);
  for (const x of all) assert.doesNotMatch(x.reason, /\bt\d/);
});

test('finalCheck: the holdout and engineer-minute half of the promotion', () => {
  const side = (holdout: number, minutes: number, holdoutTotal = 6) => ({ holdout, holdoutTotal, minutes });
  assert.deepEqual(finalCheck({ child: side(3, 20), active: side(2, 25) }), { promote: true, reason: 'holdout 3 vs 2, engineer 20 vs 25 min' });
  assert.equal(finalCheck({ child: side(2, 25), active: side(2, 25) }).promote, true);
  assert.deepEqual(finalCheck({ child: side(1, 20), active: side(2, 25) }), { promote: false, reason: 'refused: holdout 1 vs the active\'s 2 (not worse needed)' });
  assert.deepEqual(finalCheck({ child: side(3, 40), active: side(2, 25) }), { promote: false, reason: 'refused: engineer 40 min vs the active\'s 25 min (at most 1.5×)' });
  assert.equal(finalCheck({ child: side(3, 37.5), active: side(2, 25) }).promote, true);
  assert.deepEqual(finalCheck({ child: side(3, 20, 6), active: side(2, 25, 5) }), {
    promote: false, reason: 'refused: the holdout totals differ (6 vs 5): not the same task set',
  });
});

test('poolAggregates and oneDecimal', () => {
  const ms: MeanScore = { runs: 2, fullRuns: 1, repeatRuns: 1, rejudgeRuns: 0, mean: 5.5, firstSolved: 5, engineerSeconds: 612.4, first: new Map(), firstRun: 'r1' };
  assert.deepEqual(poolAggregates(ms, 14), { fitness: 5.5 / 14, trainSolved: 5, trainTotal: 14, engineerSeconds: 612, runs: 2, meanSolved: 5.5 });
  assert.equal(poolAggregates({ ...ms, mean: 20 }, 14).fitness, 1);
  assert.equal(poolAggregates(ms, 0).fitness, 0);
  assert.equal(oneDecimal(7.666), 7.7);
  assert.equal(oneDecimal(5.5), 5.5);
});

test('rejudgeQueue (S8-R11)', () => {
  const sc = (firstSolved: number, o: Partial<MeanScore> = {}): MeanScore => ({
    runs: 1, fullRuns: 1, repeatRuns: 0, rejudgeRuns: 0, mean: firstSolved, firstSolved, engineerSeconds: 0, first: new Map(), firstRun: 'x', ...o,
  });
  const mem = (version: number, score: MeanScore | null, o: { inPool?: boolean; active?: boolean; rejudgedAt?: string | null } = {}) =>
    ({ version, inPool: true, active: false, rejudgedAt: null, score, ...o });
  const out = rejudgeQueue([
    mem(1, sc(7)),
    mem(3, sc(6.5)),
    mem(13, sc(6)),
    mem(4, sc(7, { runs: 2, repeatRuns: 1 })),
    mem(5, sc(8), { rejudgedAt: '2026-12-03T00:00:00Z' }),
    mem(6, sc(8), { inPool: false }),
    mem(7, sc(8)),
    mem(8, sc(9), { active: true }),
    mem(9, null),
    mem(10, sc(7, { fullRuns: 2 })),
    mem(11, sc(7, { runs: 2, rejudgeRuns: 1 })),
    mem(12, sc(7)),
  ], 5.5);
  // S10-R3, S12-R7: the qualification reads SEQUENTIAL.go (1), so v3 (mean 6.5 against 5.5, d1 exactly the bar) qualifies, last in the
  // queue; v13 (a lead of 1/2, the old bar) no longer does
  assert.deepEqual(out, [{ version: 7, d1: 2.5 }, { version: 1, d1: 1.5 }, { version: 11, d1: 1.5 }, { version: 12, d1: 1.5 }, { version: 3, d1: 1 }]);
});

test('cycleBudget: the cycle reserve (110 minutes, S14-R7) within the weekly budget in force (240 by default)', () => {
  assert.equal(POPULATION.cycleReserveMin, 110);
  const R = POPULATION.cycleReserveMin;
  // the edge of the default week: nothing over (240 - reserve) minutes; one second over gives the reason
  assert.equal(cycleBudget((240 - R) * 60, 240), null);
  assert.equal(cycleBudget((240 - R) * 60 + 1, 240), `this week's engineer time is ${240 - R} minutes; a cycle reserves ${R} more (cap 240)`);
  assert.equal(cycleBudget(0, 240), null);
  // the smallest budget the contract allows holds one cycle on an empty week (S14-R7: the weekly minimum is at least the reserve)
  assert.equal(cycleBudget(0, EVOLVE_BENCH_WEEKLY.min), null);
  assert.ok(EVOLVE_BENCH_WEEKLY.min >= R);
  // step 9 (S9-R6): the budget from Settings › Evolution
  assert.equal(cycleBudget((600 - R) * 60, 600), null);
  assert.equal(cycleBudget((600 - R) * 60 + 1, 600), `this week's engineer time is ${600 - R} minutes; a cycle reserves ${R} more (cap 600)`);
});

test('step 9 (S9-R2, S9-R5): no weekly budget (null) → no week check and no cycle reserve', () => {
  assert.equal(cycleBudget(0, null), null);
  assert.equal(cycleBudget(240 * 60 + 1, null), null);
  assert.equal(cycleBudget(100_000 * 60, null), null);
});

test('rejudgeBudget: the week and the re-judge caps (S13-R6: reserve 80, cap 320)', () => {
  assert.equal(rejudgeBudget({ weekSeconds: 160 * 60, rejudgeSeconds: 240 * 60, started: false, weeklyMin: 240 }), null);
  assert.deepEqual(rejudgeBudget({ weekSeconds: 160 * 60 + 1, rejudgeSeconds: 0, started: false, weeklyMin: 240 }), {
    stop: 'week', reason: 'this week\'s engineer time is 160 minutes; a re-judge member reserves 80 more (cap 240)',
  });
  assert.deepEqual(rejudgeBudget({ weekSeconds: 0, rejudgeSeconds: 240 * 60 + 1, started: false, weeklyMin: 240 }), {
    stop: 'cap', reason: 'the re-judge has used 240 of its 320 engineer-minutes on this base; a member reserves 80',
  });
  // a started member is never cut: the week and the re-judge cap both over
  assert.equal(rejudgeBudget({ weekSeconds: 300 * 60, rejudgeSeconds: 241 * 60, started: true, weeklyMin: 240 }), null);
  assert.equal(rejudgeBudget({ weekSeconds: 0, rejudgeSeconds: 241 * 60, started: false, weeklyMin: 240 })?.stop, 'cap');
  // step 9: the budget from the settings
  assert.equal(rejudgeBudget({ weekSeconds: 520 * 60, rejudgeSeconds: 0, started: false, weeklyMin: 600 }), null);
  assert.equal(rejudgeBudget({ weekSeconds: 520 * 60 + 1, rejudgeSeconds: 0, started: false, weeklyMin: 600 })?.stop, 'week');
});

test('step 9 (S9-R5): no weekly budget → the re-judge\'s week check goes; its own cap (320 minutes) and reserve (80) per base stay', () => {
  assert.equal(rejudgeBudget({ weekSeconds: 100_000 * 60, rejudgeSeconds: 0, started: false, weeklyMin: null }), null);
  assert.equal(rejudgeBudget({ weekSeconds: 100_000 * 60, rejudgeSeconds: 240 * 60, started: false, weeklyMin: null }), null);
  assert.deepEqual(rejudgeBudget({ weekSeconds: 100_000 * 60, rejudgeSeconds: 240 * 60 + 1, started: false, weeklyMin: null }), {
    stop: 'cap', reason: 'the re-judge has used 240 of its 320 engineer-minutes on this base; a member reserves 80',
  });
});
