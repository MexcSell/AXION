// Step 7 (Task 1): the pure population logic (population.ts). No I/O: every input is built in the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  POPULATION, admit, budgetCheck, distance, drawParent, evictee, flips, mergeAA, membersOf, neighbours, nearDuplicate, nextMargin,
  novelty, outcomeOf, paired, promoteCheck, quotaCourtesy, racedOut, textDistance, wordSet,
} from './population.ts';
import type { Member, TaskOutcome } from './population.ts';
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
    evictProtectMs: 3 * DAY, marginMin: 2, marginMax: 4, weeklyEngineerMin: 240, oneOffEngineerMin: 150, quotaCourtesyMs: DAY,
    stoppedPerPurposePerDay: 2, neighbours: 2,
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

const side = (s: string, o: { holdout?: number; minutes?: number; trainTotal?: number } = {}) => ({
  perTask: tasks(s), holdout: o.holdout, minutes: o.minutes ?? 10, trainTotal: o.trainTotal ?? s.length,
});
const act = (s: string, o: { holdout?: number; minutes?: number; trainTotal?: number } = {}) => ({
  perTask: tasks(s), holdout: o.holdout ?? 3, minutes: o.minutes ?? 10, trainTotal: o.trainTotal ?? s.length,
});

test('promoteCheck: wins - losses >= margin', () => {
  // child wins t0,t1,t2 (3), loses t3 (1): net 2
  const ok = promoteCheck({ child: side('11101', { holdout: 3 }), active: act('00011'), margin: 2 });
  assert.equal(ok.trainOk, true);
  assert.equal(ok.promote, true);
  assert.match(ok.reason, /3 wins/);
  // wins 2 losses 1 against margin 2
  const no = promoteCheck({ child: side('1101', { holdout: 3 }), active: act('0011'), margin: 2 });
  assert.equal(no.trainOk, false);
  assert.equal(no.promote, false);
  assert.match(no.reason, /^refused/);
  assert.equal(promoteCheck({ child: side('1101', { holdout: 3 }), active: act('0011'), margin: 1 }).promote, true);
});

test('promoteCheck: the holdout and the 1.5x minutes as in decide', () => {
  const base = { child: side('1110', { holdout: 3, minutes: 15 }), active: act('0000', { holdout: 3, minutes: 10 }), margin: 2 };
  assert.equal(promoteCheck(base).promote, true);
  const noHold = promoteCheck({ ...base, child: { ...base.child, holdout: undefined } });
  assert.deepEqual([noHold.promote, noHold.trainOk], [false, true]);
  assert.match(noHold.reason, /no holdout/);
  const worse = promoteCheck({ ...base, child: { ...base.child, holdout: 2 } });
  assert.deepEqual([worse.promote, worse.trainOk], [false, true]);
  assert.match(worse.reason, /holdout 2 vs the active's 3/);
  const slow = promoteCheck({ ...base, child: { ...base.child, minutes: 15.1 } });
  assert.deepEqual([slow.promote, slow.trainOk], [false, true]);
  assert.match(slow.reason, /1\.5/);
  // a holdout or minutes that is not a usable number never promotes
  assert.equal(promoteCheck({ ...base, child: { ...base.child, minutes: Number.NaN } }).promote, false);
  assert.equal(promoteCheck({ ...base, child: { ...base.child, holdout: 2.5 } }).promote, false);
});

test('promoteCheck: different train totals refuse', () => {
  const r = promoteCheck({ child: side('1110', { holdout: 3, trainTotal: 12 }), active: act('0000', { trainTotal: 14 }), margin: 2 });
  assert.deepEqual([r.promote, r.trainOk], [false, false]);
  assert.match(r.reason, /not the same task set/);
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

test('budgetCheck: 240 and 150 minutes', () => {
  assert.equal(budgetCheck({ weekSeconds: 240 * 60, oneOffSeconds: 0, oneOff: false }), null);
  assert.match(budgetCheck({ weekSeconds: 240 * 60 + 1, oneOffSeconds: 0, oneOff: false })!, /240/);
  // the one-off work sits outside the weekly minutes (S7-R17) and has its own cap
  assert.equal(budgetCheck({ weekSeconds: 9999 * 60, oneOffSeconds: 149 * 60, oneOff: true }), null);
  assert.equal(budgetCheck({ weekSeconds: 0, oneOffSeconds: 150 * 60, oneOff: true }), null);
  assert.match(budgetCheck({ weekSeconds: 0, oneOffSeconds: 150 * 60 + 1, oneOff: true })!, /150/);
  // a one-off total does not block a normal cycle
  assert.equal(budgetCheck({ weekSeconds: 0, oneOffSeconds: 999 * 60, oneOff: false }), null);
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
