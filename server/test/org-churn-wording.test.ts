import { describe, it, expect } from 'vitest';
import { cooldownMessage, budgetMessage } from '../src/organization/churn.ts';
import type { OrgChurn } from '../../shared/contracts/src/index.ts';

// The operator settings ORG_COOLDOWN_HOURS and ORG_CHURN_WINDOW_HOURS may be 1: the refusals say "1 hour", never "1 hours".
const base: OrgChurn = { linesChanged: 3, budget: 2, windowHours: 168, usedInWindow: 0, overBudget: true, cooldownHours: 24, cooldownEndsInMinutes: 30 };

describe('org churn refusal wording', () => {
  it('cooldown of 1 hour is singular', () => {
    const m = cooldownMessage({ ...base, cooldownHours: 1 });
    expect(m).toContain('less than 1 hour ago');
    expect(m).not.toContain('1 hours');
  });
  it('budget window of 1 hour is singular', () => {
    const m = budgetMessage({ ...base, windowHours: 1 });
    expect(m).toContain('per 1 hour,');
    expect(m).not.toContain('1 hours');
  });
  it('other values stay plural', () => {
    expect(cooldownMessage({ ...base, cooldownHours: 24 })).toContain('less than 24 hours ago');
    expect(budgetMessage({ ...base, windowHours: 48 })).toContain('per 48 hours,');
  });
});
