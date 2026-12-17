// api mode: the command palette footer uses the singular for one result.
//   - a query that matches exactly one command: the footer reads "1 result";
//   - a query that matches several commands: the footer reads "N results";
//   - the empty query: the footer reads "N results" for the full default list (N > 1).
// The footer count is compared with the rows actually listed. Several candidate one-match queries are tried, because the
// lazy help entries and the seeded data could add matches to any single one; at least one must match exactly one command.
// Run: ./scripts/api-e2e.sh palette-result-count.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
const word = (n) => `${n} ${n === 1 ? 'result' : 'results'}`;

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('[data-journey="overview-ready"]', { timeout: 30000 });
  await p.keyboard.press('Control+k');
  const input = p.locator('.palette-input');
  await input.waitFor({ timeout: 20000 });
  await p.waitForLoadState('networkidle').catch(() => {});
  await sleep(500); // the lazy help registry may still be arriving
  const footer = p.locator('[data-palette-count]');

  /** Type the query, wait for the list to settle, return { rows, text }. */
  const read = async (q) => {
    await input.fill(q);
    let prev = -1, rows = -2;
    for (let i = 0; i < 40 && rows !== prev; i++) { prev = rows; await sleep(200); rows = await p.locator('.palette-item').count(); }
    const text = ((await footer.first().textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
    return { rows, text };
  };

  // empty query: the full default list, plural
  const e = await read('');
  check('empty query lists several commands', e.rows > 1, String(e.rows));
  check(`empty query footer reads "${word(e.rows)}"`, e.text === word(e.rows), e.text);

  // several matches
  const s = await read('settings');
  check('"settings" matches several commands', s.rows > 1, String(s.rows));
  check(`"settings" footer reads "${word(s.rows)}"`, s.text === word(s.rows), s.text);
  check('"settings" footer is plural', /^\d+ results$/.test(s.text), s.text);

  // exactly one match
  const candidates = ['customize agent faces', 'show / hide header banner', 'appearance studio', 'toggle light / dark', 'create a plug-in through a mission', 'message the administrators'];
  let one = null;
  for (const q of candidates) {
    const r = await read(q);
    check(`"${q}" footer matches its ${r.rows} row(s)`, r.text === word(r.rows), r.text);
    if (r.rows === 1 && !one) one = { q, ...r };
  }
  check('a query matches exactly one command', !!one, one ? one.q : 'none of the candidates');
  if (one) check(`"${one.q}" footer reads "1 result"`, one.text === '1 result', one.text);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (err) { check('script ran to the end', false, String(err.stack ?? err).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
