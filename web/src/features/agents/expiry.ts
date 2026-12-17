/**
 * Label for a pending proposal's deadline. A proposal whose deadline passed while the page
 * was open still reads as pending until the server's next read flips it, so at 0 or less
 * this says 'expired' rather than 'expires in 0 h'. Under 48 h it rounds hours up; from
 * 48 h it shows whole days, rounded down (60 h reads '2 d').
 */
export function expiryLabel(expiresAtMs: number, nowMs: number): string {
  const leftMs = expiresAtMs - nowMs;
  if (!(leftMs > 0)) return 'expired';
  const leftH = leftMs / 3_600_000;
  if (leftH < 48) return `expires in ${Math.max(1, Math.ceil(leftH))} h`;
  return `expires in ${Math.floor(leftH / 24)} d`;
}
