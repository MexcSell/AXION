/** The one guard for every e2e-only tool: the URL must name a database exactly `axion_e2e` or `axion_e2e<digits>`. */
export function isE2eDatabaseUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url) return false;
  let path: string;
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return false; } // query and hash are ignored; a malformed URL or escape fails closed
  return /^\/axion_e2e\d*$/.test(path);
}

/**
 * fast deploy (2026-11-30): the e2e upload dir's name for a browser lane. The Guard's checks run several browser scripts at
 * once (evolve/slot/run-checks.sh), each e2e API emptying its upload dir on start, so lane i (E2E_LANE = one digit 1..9) has
 * its own; lane 0, unset or anything else keeps e2e-uploads. Only a name, never a path from the environment.
 */
export function e2eUploadName(lane: unknown): string {
  return typeof lane === 'string' && /^[1-9]$/.test(lane) ? `e2e-uploads${lane}` : 'e2e-uploads';
}
