export function ago(min: number): string {
  if (min < 0.5) return 'just now';
  // Each limit is checked on the rounded value, so a time just under a limit moves up a unit ('1 min ago', never '60s ago').
  const s = Math.round(min * 60);
  if (s < 60) return `${s}s ago`;
  const m = Math.round(min);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(min / 1440);
  if (d < 30) return `${d} d ago`;
  return `${Math.round(min / 1440 / 30)} mo ago`;
}

/** Clock label for a timestamp N minutes before page load. */
const LOAD = Date.now();
// improvement cycle 22: one formatter each, made once. toLocale*String builds a new Intl formatter on every call, which
// was the top app cost while a long thread re-rendered; the output is identical (same locale, same options).
const CLOCK = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', hour12: false });
const DAY = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' });
export function clock(minAgo: number, ts?: number): string {
  return CLOCK.format(new Date(ts ?? LOAD - minAgo * 60_000));
}
export function dateLabel(minAgo: number, ts?: number): string {
  return DAY.format(new Date(ts ?? LOAD - minAgo * 60_000));
}
export function agoFromTs(ts: number): string { return ago((Date.now() - ts) / 60_000); }

export const pct = (n: number, digits = 0) => `${n.toFixed(digits)}%`;
/** File size for people: at least '1 KB' (never '0 KB'), whole KB below 1 MiB, 'x.x MB' from 1 MiB. */
export const fmtSize = (n: number) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const compact =(n: number) => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);

export function cx(...parts: (string | false | null | undefined)[]) { return parts.filter(Boolean).join(' '); }
