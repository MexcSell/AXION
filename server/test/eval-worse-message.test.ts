import { describe, it, expect } from 'vitest';
import { evalWorseMessage } from '../src/agents/versions.ts';

describe('evalWorseMessage (409 EVAL_WORSE wording)', () => {
  const head = 'The evaluation measured this candidate as worse than the active version ';
  const tail = '. It cannot be promoted; reject it or propose another change.';

  it('uses the singular for one lost case', () => {
    expect(evalWorseMessage(1, 0)).toBe(`${head}(1 case lost, 0 won)${tail}`);
  });

  it('uses the plural for many lost cases', () => {
    expect(evalWorseMessage(3, 1)).toBe(`${head}(3 cases lost, 1 won)${tail}`);
  });

  it('uses the plural for zero lost cases', () => {
    expect(evalWorseMessage(0, 2)).toContain('(0 cases lost, 2 won)');
  });
});
