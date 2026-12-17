import { describe, it, expect } from 'vitest';
import { contractChecks, type GuardAgent } from '../src/organization/guardrails.ts';
import type { EdgeIn } from '../src/organization/validate.ts';

/** ESCALATION_TOO_DEEP / ESCALATION_WITHIN_LEVELS pick singular or plural from the number (an operator may set the limit to 1). */
const agent = (id: string): GuardAgent => ({ id, status: 'active', dept: 'ops', model: 'claude-sonnet-5-5' });
const AGENTS = ['gm', 'a', 'b', 'c'].map(agent);
const flat: EdgeIn[] = ['a', 'b', 'c'].map((id) => ({ supervisorId: 'gm', subordinateId: id }));

describe('escalation-depth wording', () => {
  it('a limit of 1 with an agent 2 levels below the GM reads "1 level" and "1 manager"', () => {
    const edges: EdgeIn[] = [{ supervisorId: 'gm', subordinateId: 'a' }, { supervisorId: 'a', subordinateId: 'b' }, { supervisorId: 'gm', subordinateId: 'c' }];
    const out = contractChecks(edges, AGENTS, flat, { maxEscalationLevels: 1 });
    const check = out.checks.find((k) => k.code === 'ESCALATION_WITHIN_LEVELS')!;
    expect(check.title).toContain('within 1 level');
    expect(check.title).not.toContain('levels');
    expect(check.ok).toBe(false);
    const err = out.errors.find((e) => e.code === 'ESCALATION_TOO_DEEP')!;
    expect(err.agentId).toBe('b');
    expect(err.message).toContain('2 levels below the GM');
    expect(err.message).toContain('limit of 1');
    expect(err.message).toContain('pass through 1 manager.');
    expect(err.message).not.toContain('managers');
    expect(check.reasons).toEqual([err.message]);
  });

  it('a limit of 2 with an agent 3 levels below the GM reads "3 levels" and "2 managers"', () => {
    const edges: EdgeIn[] = [{ supervisorId: 'gm', subordinateId: 'a' }, { supervisorId: 'a', subordinateId: 'b' }, { supervisorId: 'b', subordinateId: 'c' }];
    const out = contractChecks(edges, AGENTS, flat, { maxEscalationLevels: 2 });
    const check = out.checks.find((k) => k.code === 'ESCALATION_WITHIN_LEVELS')!;
    expect(check.title).toContain('within 2 levels');
    const err = out.errors.find((e) => e.code === 'ESCALATION_TOO_DEEP')!;
    expect(err.agentId).toBe('c');
    expect(err.message).toContain('3 levels');
    expect(err.message).toContain('limit of 2');
    expect(err.message).toContain('pass through 2 managers.');
  });
});
