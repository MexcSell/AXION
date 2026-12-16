import { describe, it, expect } from 'vitest';
import { verdictV2, hashDataset, type CaseRuns, type VerdictV2Input } from '../src/evolution/verdict-v2.js';

const SHA = hashDataset([{ caseId: 'c1', input: { q: 1 }, expected: 'a' }]);
const runs = (scores: Array<number | null>, ungraded: number[] = []): CaseRuns[] =>
  scores.map((s, i) => ({ caseId: `c${i + 1}`, attempts: [{ score: s, costUnits: 1, ungraded: ungraded.includes(i) ? 'no_grade' : null }] }));
function mk(baseline: CaseRuns[], candidate: CaseRuns[]): VerdictV2Input {
  return {
    baseline, candidate,
    holdout: { datasetId: 'DS-H', split: 'holdout', frozenSha256: SHA, observedSha256: SHA },
    tunedOnDatasetIds: ['DS-D'],
    authorId: 'author', evaluatorId: 'evaluator',
    candidateModelFamily: 'claude', judgeModelFamily: 'gpt',
  };
}

describe('verdict v2 wording: wins and losses', () => {
  it('says "1 win and 1 loss" when the sign test is not significant', () => {
    const b = Array(10).fill(50);
    const c = [60, 40, 50, 50, 50, 50, 50, 50, 50, 50];
    const r = verdictV2(mk(runs(b), runs(c)));
    expect(r.outcome).toBe('inconclusive');
    expect(r.signTest.wins).toBe(1);
    expect(r.signTest.losses).toBe(1);
    const text = r.reasons.join(' ');
    expect(text).toMatch(/not significant/);
    expect(text).toContain('1 win and 1 loss');
    expect(text).not.toContain('1 wins');
    expect(text).not.toContain('1 losses');
    expect(text).toContain('8 ties excluded');
  });
  it('keeps plurals for several wins and losses', () => {
    const b = Array(12).fill(50);
    const c = [70, 70, 70, 70, 70, 70, 70, 47, 47, 47, 47, 47];
    const r = verdictV2(mk(runs(b), runs(c)));
    expect(r.reasons.join(' ')).toContain('7 wins and 5 losses');
  });
});

describe('verdict v2 wording: ungraded cases left out', () => {
  it('one excluded case "was left out"', () => {
    const b = Array(11).fill(50);
    const c: Array<number | null> = [...Array.from({ length: 10 }, (_, i) => 60 + (i % 3)), null];
    const r = verdictV2(mk(runs(b), runs(c, [10])));
    expect(r.grading.excludedCases).toBe(1);
    expect(r.grading.robust).toBe(false);
    expect(r.outcome).toBe('inconclusive');
    const text = r.reasons.join(' ');
    expect(text).toContain('1 case had an ungraded attempt and was left out');
    expect(text).toContain('had lost it');
    expect(text).not.toMatch(/were/);
    expect(text).not.toContain('every one of them');
  });
  it('several excluded cases still "were left out"', () => {
    const b = Array(12).fill(50);
    const c: Array<number | null> = [...Array.from({ length: 10 }, (_, i) => 60 + (i % 3)), null, null];
    const r = verdictV2(mk(runs(b), runs(c, [10, 11])));
    expect(r.grading.excludedCases).toBe(2);
    expect(r.outcome).toBe('inconclusive');
    const text = r.reasons.join(' ');
    expect(text).toContain('2 cases had an ungraded attempt and were left out');
    expect(text).toContain('every one of them');
  });
});
