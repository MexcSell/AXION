import { describe, it, expect } from 'vitest';
import type { OrgCoverage } from '../../shared/contracts/src/index.ts';
import { coverageChanges } from '../src/organization/coverage.ts';

/** DEPTH_CHANGED picks singular or plural from the new depth (a proposal can flatten the chart to one level). */
const cov = (depth: number): OrgCoverage => ({
  roles: [], missingRoles: [], duplicateRoles: [], deptsWithoutHead: [], managersWithoutReports: [], agentsWithoutDuty: [],
  span: { max: 0, agentId: null, managers: 0 }, depth,
});
const depthMessage = (before: number, after: number) => coverageChanges(cov(before), cov(after)).find((c) => c.code === 'DEPTH_CHANGED')?.message;

describe('coverage depth wording', () => {
  it('2 to 1 reads "1 level"', () => {
    expect(depthMessage(2, 1)).toBe('The chart depth goes from 2 to 1 level.');
  });
  it('1 to 3 reads "3 levels"', () => {
    expect(depthMessage(1, 3)).toBe('The chart depth goes from 1 to 3 levels.');
  });
  it('no change in depth gives no message', () => {
    expect(depthMessage(2, 2)).toBeUndefined();
  });
});
