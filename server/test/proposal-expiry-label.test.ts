import { describe, it, expect } from 'vitest';
import { expiryLabel } from '../../web/src/features/agents/expiry.ts';

const H = 3_600_000;
const now = Date.UTC(2026, 11, 17, 12, 0, 0);

describe('expiryLabel (org and version proposal cards)', () => {
  it('says expired once the deadline is reached or passed', () => {
    expect(expiryLabel(now, now)).toBe('expired');
    expect(expiryLabel(now - 1, now)).toBe('expired');
    expect(expiryLabel(now - 5 * H, now)).toBe('expired');
  });

  it('rounds hours up under 48 h', () => {
    expect(expiryLabel(now + 0.5 * H, now)).toBe('expires in 1 h');
    expect(expiryLabel(now + 1, now)).toBe('expires in 1 h');
    expect(expiryLabel(now + 47.5 * H, now)).toBe('expires in 48 h');
  });

  it('shows whole days, rounded down, from 48 h', () => {
    expect(expiryLabel(now + 48 * H, now)).toBe('expires in 2 d');
    expect(expiryLabel(now + 60 * H, now)).toBe('expires in 2 d');
    expect(expiryLabel(now + 7 * 24 * H, now)).toBe('expires in 7 d');
  });

  it('never shows 0 h or a negative value', () => {
    for (let ms = -3 * H; ms <= 10 * 24 * H; ms += 7 * 60_000) {
      const label = expiryLabel(now + ms, now);
      expect(label).not.toMatch(/in 0 [hd]/);
      expect(label).not.toMatch(/-/);
    }
  });
});
