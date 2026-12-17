/** "12 min", "2 h 5 min", "31 h", "3 d": whole units, short, for a crowded row. Same words as the server's duration() in why.ts. */
export function span(sec: number): string {
  const m = Math.floor(sec / 60);
  if (m < 1) return '<1 min';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 10) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}
