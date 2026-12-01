import { describe, it, expect } from 'vitest';
import { e2eUploadName } from '../src/cli/e2e-url.ts';

// fast deploy (2026-11-30): the Guard's checks run browser scripts in lanes; each e2e API starts by emptying its upload dir,
// so lane i (E2E_LANE=1..9) gets its own; lane 0, unset or anything else keeps the old e2e-uploads (never a path)
describe('fast deploy: one e2e upload dir per browser lane', () => {
  it('lane 0, unset, empty and anything that is not one digit 1..9 use e2e-uploads', () => {
    for (const v of [undefined, '', '0', '10', '-1', '1/..', '../x', ' 1', '1 ', 'a', 1 as never]) expect(e2eUploadName(v)).toBe('e2e-uploads');
  });
  it('lanes 1..9 use e2e-uploads<i>', () => {
    for (const i of ['1', '5', '9']) expect(e2eUploadName(i)).toBe(`e2e-uploads${i}`);
  });
});
