// api mode: Agents > Development > Playbooks and skills, the step count on a skill row. Two skills are proposed through the
// API (POST /skills, the page session): one with exactly one step (the server accepts min 1) and one with two steps.
// The Skills view then shows the one-step row as '1 step · by …' (never '1 steps') and the two-step row as '2 steps · by …'.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-playbook-step-count.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the first name is the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

let csrf = '';
let k = 0;
const api = async (method, path, data) => {
  if (!csrf && method !== 'GET') csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me.csrf;
  const headers = method !== 'GET' ? { 'x-csrf': csrf, 'idempotency-key': `pb-step-count-${Date.now()}-${k++}` } : {};
  const r = await p.request.fetch(base + '/api/v1' + path, { method, data, headers });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
};

try {
  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);

  const tag = String(Date.now()).slice(-6);
  const oneName = `One step skill ${tag}`, twoName = `Two step skill ${tag}`;
  const sources = [{ kind: 'note', id: 'pb-step-count' }];
  const one = await api('POST', '/skills', { name: oneName, description: 'A skill with exactly one step.', steps: [{ kind: 'observe', detail: 'Look at the overview page.' }], sources });
  check('API: the one-step skill is accepted', one.status === 201, `${one.status} ${JSON.stringify(one.body).slice(0, 200)}`);
  const two = await api('POST', '/skills', { name: twoName, description: 'A skill with two steps.', steps: [{ kind: 'observe', detail: 'Look at the overview page.' }, { kind: 'note', detail: 'Write down what you saw.' }], sources });
  check('API: the two-step skill is accepted', two.status === 201, `${two.status} ${JSON.stringify(two.body).slice(0, 200)}`);
  const oneId = one.body?.skill?.id, twoId = two.body?.skill?.id;

  // reload so the skills list reads both new records
  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-dev-playbooks]');
  check('Development: the Playbooks panel is shown', await until(async () => (await panel.count()) === 1, 15000));
  await panel.getByRole('radio', { name: /Skills/ }).click();

  const oneRow = panel.locator(`[data-skill="${oneId}"]`), twoRow = panel.locator(`[data-skill="${twoId}"]`);
  check('Skills: the one-step skill is listed', await until(async () => (await oneRow.count()) === 1, 10000), String(oneId));
  check('Skills: the two-step skill is listed', await until(async () => (await twoRow.count()) === 1, 10000), String(twoId));

  const oneText = (await oneRow.innerText()).replace(/\s+/g, ' ');
  const twoText = (await twoRow.innerText()).replace(/\s+/g, ' ');
  check("one-step row reads '1 step ·'", /\b1 step · by /.test(oneText), oneText.slice(0, 200));
  check("one-step row never reads '1 steps'", !oneText.includes('1 steps'), oneText.slice(0, 200));
  check("two-step row reads '2 steps ·'", /\b2 steps · by /.test(twoText), twoText.slice(0, 200));
  check("no skill row reads '1 steps'", !(await panel.locator('[data-skill]').allInnerTexts()).some((t) => /\b1 steps\b/.test(t)));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
