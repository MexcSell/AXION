import { describe, it, expect } from 'vitest';
import { advance } from '../../web/src/features/mission/staffing-plan.ts';

// The 'working' step's log line and summary use the singular for one agent ("1 agent is working", "leads 1 agent").
const mk = (planLen: number) => ({
  id: 'm', status: 'planning', progress: 0, agentIds: ['gm', 'ex-01'], leadId: 'gm', executorId: 'ex-01',
  staffing: {
    stage: 'recruiting', joined: planLen, log: [],
    plan: Array.from({ length: planLen }, (_, i) => ({ agentId: `a-${i}`, why: 'helps' })),
  },
}) as any;

const step = (planLen: number) => {
  const p = advance(mk(planLen), 1, new Map([['ex-01', 'Exec']]))!;
  const log = p.staffing!.log;
  return { log: log[log.length - 1].text, summary: p.summary! };
};

describe('staffing working step plurals', () => {
  it('plan length 0: 1 agent is working, leads 0 agents', () => {
    const r = step(0);
    expect(r.log).toMatch(/^All 1 agent is working\./);
    expect(r.summary).toMatch(/^Exec leads 0 agents\./);
  });
  it('plan length 1: 2 agents are working, leads 1 agent', () => {
    const r = step(1);
    expect(r.log).toMatch(/^All 2 agents are working\./);
    expect(r.summary).toMatch(/^Exec leads 1 agent\./);
  });
  it('plan length 2: 3 agents are working, leads 2 agents', () => {
    const r = step(2);
    expect(r.log).toMatch(/^All 3 agents are working\./);
    expect(r.summary).toMatch(/^Exec leads 2 agents\./);
  });
});
