// api mode: Needs you shows the agent's catalog name, not the raw id. A new agent gets a pending version proposal (POST), whose
// expiry is moved to 6 h from now (SQL, e2e database only) so it is close to expiry. The server sentence says "for agent <id>";
// the row, its title and the detail must say "for <Name>", and the Evidence "Agent" fact must read "Name (id)". A second row (mocked,
// a copy of the real one with an id that is not in the catalog) keeps "agent <id>" and the bare id. A third agent whose name holds
// "$$ $& $'" gets a candidate lesson: its name must appear verbatim (no replacement patterns).
// Run: ./scripts/api-e2e.sh api-needs-you-agent-name.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { signIn, settle, requireE2eDatabase } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the first name is the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
let db = null;

try {
  const pg = createRequire(new URL('../../server/package.json', import.meta.url))('pg');
  db = new pg.Client({ connectionString: requireE2eDatabase() });
  await db.connect();
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const csrf = me.me.csrf;
  let k = 0;
  const post = async (path, data) => { const r = await p.request.post(base + '/api/v1' + path, { data, headers: { 'x-csrf': csrf, 'idempotency-key': `nyname-${Date.now()}-${k++}` } }); return { status: r.status(), body: await r.json().catch(() => ({})) }; };

  const tag = Date.now().toString(36);
  const id = `nyname-${tag}`;
  const name = `Nyra Vale ${tag}`;
  const na = await post('/agents', { id, name, role: `nyname role ${tag}`, dept: 'Operations', duty: `Needs you name duty ${tag}`, model: 'claude-sonnet-5-5' });
  check('the named agent was created', na.status === 201 && na.body.agent?.name === name && !!na.body.agent?.versionId, `${na.status} ${JSON.stringify(na.body).slice(0, 160)}`);
  const vp = await post(`/agents/${id}/version-proposals`, { title: `Name check ${tag}`, hypothesis: 'Adding tests helps.', candidate: { model: 'claude-sonnet-5-5', skills: ['tests'], tools: [] }, baseVersionId: na.body.agent?.versionId });
  const pid = vp.body.proposal?.id;
  check('a pending version proposal was created', vp.status === 201 && !!pid && vp.body.proposal?.status === 'pending', `${vp.status} ${JSON.stringify(vp.body).slice(0, 160)}`);
  const moved = await db.query(`update agent_version_proposals set expires_at = now() + interval '6 hours' where id=$1 and status='pending'`, [pid]);
  check('its expiry was moved close (6 h)', moved.rowCount === 1);

  // a name with "$" characters, and a real candidate lesson for it
  const did = `nyname-d-${tag}`;
  const dname = `Dee $$ $& $' D${tag}`;
  const nd = await post('/agents', { id: did, name: dname, role: `nyname droll ${tag}`, dept: 'Operations', duty: `Needs you dollar duty ${tag}`, model: 'claude-sonnet-5-5' });
  check('the agent with "$" in its name was created', nd.status === 201 && nd.body.agent?.name === dname, String(nd.status));
  const ls = await post(`/agents/${did}/lessons`, { text: 'Keep the name verbatim.', sources: [{ kind: 'review', id: 'REV-NYNAME', note: 'seen once' }] });
  check('a candidate lesson was proposed for it', ls.status === 201 && !!ls.body.lesson?.id, String(ls.status));

  const real = await (await p.request.get(base + '/api/v1/attention')).json();
  const srv = (real.rows ?? []).find((r) => r.reason === 'version_proposal_expiring' && r.members.some((m) => m.id === `version:${pid}`));
  check('the server row says "for agent <id>"', !!srv && srv.why.includes(`for agent ${id} `), srv?.why ?? 'no row');

  // an extra row, a copy of the real one, whose agent id is not in the catalog
  const ghostId = `ghost-agent-${tag}`;
  const ghostPid = `VP-GHOST${tag.toUpperCase()}`;
  await p.route(/\/api\/v1\/attention(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const r = await p.request.get(base + '/api/v1/attention');
    const body = await r.json();
    const src = (body.rows ?? []).find((x) => x.members.some((m) => m.id === `version:${pid}`));
    if (src) {
      body.rows.push(JSON.parse(JSON.stringify(src).split(pid).join(ghostPid).split(id).join(ghostId)));
      body.totals = { ...body.totals, items: body.totals.items + 1, rows: body.totals.rows + 1 };
    }
    return route.fulfill({ status: r.status(), contentType: 'application/json', body: JSON.stringify(body) });
  });

  await p.goto(base + '/overview?tab=needs-you', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const fact = (label) => p.evaluate((l) => { const dt = [...document.querySelectorAll('.ny-evidence .ny-facts dt')].find((x) => x.textContent === l); return dt?.nextElementSibling?.textContent ?? null; }, label);
  const detail = p.locator('.ny-detail-why');

  // the named agent
  const row = p.locator('.ny-row').filter({ hasText: pid }).first();
  check('the version proposal row is listed', await until(async () => (await row.count()) === 1, 20000));
  const want = `Version proposal ${pid} for ${name} is undecided`;
  check('row: the sentence uses the name', await until(async () => (await row.locator('.ny-why').innerText()).includes(want), 5000), await row.locator('.ny-why').innerText().catch(() => ''));
  check('row: no "for agent <id>"', !(await row.locator('.ny-why').innerText()).includes(`agent ${id}`));
  check('row: the title uses the name', ((await row.locator('.ny-why').getAttribute('title')) ?? '').includes(want));
  await row.click();
  check('detail: the sentence uses the name', await until(async () => (await detail.innerText()).includes(want), 5000), await detail.innerText().catch(() => ''));
  check('detail: no "for agent <id>"', !(await detail.innerText()).includes(`agent ${id}`));
  await p.getByRole('radio', { name: /Evidence/ }).click();
  check('evidence: the Agent fact is "Name (id)"', await until(async () => (await fact('Agent')) === `${name} (${id})`, 5000), String(await fact('Agent')));

  // an id that is not in the catalog keeps the id
  const ghost = p.locator('.ny-row').filter({ hasText: ghostPid }).first();
  check('the unknown-agent row is listed', await until(async () => (await ghost.count()) === 1, 10000));
  check('unknown agent: the row keeps "for agent <id>"', (await ghost.locator('.ny-why').innerText()).includes(`Version proposal ${ghostPid} for agent ${ghostId} is undecided`), await ghost.locator('.ny-why').innerText());
  await ghost.click();
  check('unknown agent: the detail keeps "for agent <id>"', await until(async () => (await detail.innerText()).includes(`for agent ${ghostId} `), 5000), await detail.innerText().catch(() => ''));
  await p.getByRole('radio', { name: /Evidence/ }).click();
  check('unknown agent: the Agent fact is the bare id', await until(async () => (await fact('Agent')) === ghostId, 5000), String(await fact('Agent')));

  // a name with "$" characters appears verbatim
  const lrow = p.locator('.ny-row').filter({ hasText: `D${tag}` }).first();
  check('the lesson row is listed', await until(async () => (await lrow.count()) === 1, 10000));
  const lwant = `for ${dname} has waited`;
  check('"$" name: the row carries it verbatim', (await lrow.locator('.ny-why').innerText()).includes(lwant), await lrow.locator('.ny-why').innerText());
  await lrow.click();
  check('"$" name: the detail carries it verbatim', await until(async () => (await detail.innerText()).includes(lwant), 5000), await detail.innerText().catch(() => ''));
  await p.getByRole('radio', { name: /Evidence/ }).click();
  check('"$" name: the Agent fact is "Name (id)" verbatim', await until(async () => (await fact('Agent')) === `${dname} (${did})`, 5000), String(await fact('Agent')));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
if (db) await db.end().catch(() => {});
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
