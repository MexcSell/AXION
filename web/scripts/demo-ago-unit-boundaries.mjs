// Relative times never read '60s ago', '60 min ago', '24 h ago' or '30 d ago' (web/src/lib/format.ts ago()):
// each unit's limit is checked on the rounded value, so a time just under a limit moves up to the next unit.
// Imports /src/lib/format.ts in the signed-in page and checks ago() directly, boundary values and unchanged ones.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-ago-unit-boundaries.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  const cases = [
    // boundaries: move up to the next unit
    [0.995, '1 min ago'],
    [59.6, '1 h ago'],
    [23.6 * 60, '1 d ago'],
    [29.6 * 1440, '1 mo ago'],
    // unchanged
    [0.2, 'just now'],
    [0.75, '45s ago'],
    [5, '5 min ago'],
    [90, '2 h ago'],
  ];
  const got = await p.evaluate(async (mins) => {
    const { ago } = await import('/src/lib/format.ts');
    if (typeof ago !== 'function') return null;
    return mins.map((m) => ago(m));
  }, cases.map(([m]) => m)).catch((e) => String(e));
  check('ago is exported from lib/format.ts', Array.isArray(got), JSON.stringify(got));
  if (Array.isArray(got)) cases.forEach(([m, want], i) => check(`ago(${m}) = '${want}'`, got[i] === want, `got '${got[i]}'`));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
