import { describe, it, expect } from 'vitest';
import { span } from '../../web/src/features/attention/span.ts';

describe('Needs you time chip span()', () => {
  it('uses "min" after hours, like the row sentence', () => {
    expect(span(7500)).toBe('2 h 5 min');
  });
  it('keeps whole hours, minutes-only, under-a-minute and days forms', () => {
    expect(span(3600)).toBe('1 h');
    expect(span(720)).toBe('12 min');
    expect(span(30)).toBe('<1 min');
    expect(span(3 * 86400)).toBe('3 d');
  });
});
