// api mode: the agent profile's "Mission threads" rows (AgentProfile.tsx, Conversations tab) count a thread's messages in
// the right number, as M-424 did for the chat thread header: one message reads '1 msg ·', two or more read 'N msgs ·'.
// A real mission thread never holds just one message: the first command gets the server's honest system note (E5). So the
// one-message case shows the thread as the page reads it with that note left out (the thread list's count and last
// message, through the page session); the plural cases are the real, unfiltered thread (command + note, then a second command).
// The script creates its own mission (_mission.mjs) and opens the profile of that mission's lead agent.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/agent-profile-thread-count-singular.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

let csrf = '';
let k = 0;
const api = async (method, path, data) => {
  if (!csrf) csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me.csrf;
  const headers = { 'x-csrf': csrf, 'idempotency-key': `profile-thread-count-${Date.now()}-${k++}` };
  const r = method === 'GET' ? await p.request.get(base + '/api/v1' + path) : await p.request.post(base + '/api/v1' + path, { data, headers });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
};

try {
  const mid = await newMission(p, base, 'profile-thread-count');
  check('a mission of our own is created', !!mid, String(mid));
  let nodes = [];
  check('the mission is staffed', await until(async () => { nodes = (await api('GET', `/missions/${mid}/hierarchy`)).body.nodes ?? []; return nodes.length > 0; }, 30000, 300));
  const m = (await api('GET', `/missions/${mid}`)).body.mission;
  const lead = m?.leadId && (m.agentIds ?? []).includes(m.leadId) ? m.leadId : (m?.agentIds ?? [])[0] ?? null;
  const node = nodes.find((n) => n.agentId === lead) ?? null;
  check('the mission has a lead agent with an instance', !!lead && !!node, String(lead));

  const th = await api('POST', `/missions/${mid}/threads`, { instanceId: node?.instanceId });
  const tid = th.body.threadId;
  check('the owner conversation with the lead exists', !!tid, `status ${th.status}`);
  const first = `profile-thread-count first ${Date.now().toString(16)}`;
  const sent = await api('POST', `/threads/${tid}/messages`, { kind: 'command', text: first, to: lead });
  check('one command is posted', sent.status === 201, `status ${sent.status}`);

  const row = p.locator(`section[aria-label="Mission threads"] a.oa-thread[href*="/missions/${mid}?"]`).first();
  const countText = async () => ((await row.locator('.tnum').first().textContent()) ?? '').replace(/\s+/g, ' ').trim();
  const open = async () => {
    await p.goto(base + `/agents/${encodeURIComponent(lead)}?tab=conversations`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    return until(async () => (await row.count()) === 1, 20000);
  };

  // one message: the page's read of the mission's threads leaves the honest system note out
  const LIST = new RegExp(`/api/v1/missions/${mid}/threads(\\?.*)?$`);
  await p.route(LIST, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const r = await p.request.get(route.request().url());
    const json = await r.json().catch(() => null);
    if (!r.ok() || !json) return route.continue();
    const threads = (json.threads ?? []).map((t) => (t.id === tid ? { ...t, count: 1, lastMessage: sent.body.message ?? t.lastMessage } : t));
    return route.fulfill({ status: r.status(), contentType: 'application/json', body: JSON.stringify({ ...json, threads }) });
  });
  check('the profile lists the one-message thread', await open());
  check("a one-message thread row reads '1 msg ·'", await until(async () => (await countText()).startsWith('1 msg ·'), 5000), `"${await countText()}"`);
  await p.waitForTimeout(500);
  check("it still reads '1 msg ·' once the page has settled", (await countText()).startsWith('1 msg ·'), `"${await countText()}"`);

  // two messages: the real thread (the command and the server's note)
  await p.unroute(LIST);
  let real = 0;
  await until(async () => { real = ((await api('GET', `/missions/${mid}/threads`)).body.threads ?? []).find((t) => t.id === tid)?.count ?? 0; return real >= 2; }, 10000, 300);
  check('the real thread holds several messages', real >= 2, `count ${real}`);
  check('the profile lists the real thread', await open());
  check(`a ${real}-message thread row reads '${real} msgs ·'`, await until(async () => (await countText()).startsWith(`${real} msgs ·`), 5000), `"${await countText()}"`);

  // one more: a second command
  const second = `profile-thread-count second ${Date.now().toString(16)}`;
  const sent2 = await api('POST', `/threads/${tid}/messages`, { kind: 'command', text: second, to: lead });
  check('a second command is posted', sent2.status === 201, `status ${sent2.status}`);
  const more = real + 1;
  check('the profile lists the thread again', await open());
  check(`a ${more}-message thread row reads '${more} msgs ·'`, await until(async () => (await countText()).startsWith(`${more} msgs ·`), 10000), `"${await countText()}"`);
  check('no row reads "msgs" for one message, or "msg" for several', !/^1 msgs|^([02-9]|\d{2,}) msg /.test(await countText()), `"${await countText()}"`);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
