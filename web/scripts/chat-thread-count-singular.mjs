// api mode: a mission conversation's thread head counts its messages in the right number: one message reads '1 msg',
// two or more read 'N msgs' (ChatView.tsx .thread-count).
// A real mission thread never holds just one message: the first command gets the server's honest system note (E5). So the
// one-message case shows the thread with that note left out of the page's reads (the thread list's count and the message
// pages, read through the page session); the plural cases are the real, unfiltered thread (command + note, then a second command).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/chat-thread-count-singular.mjs"  (the base URL comes from _base.mjs)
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
  const headers = { 'x-csrf': csrf, 'idempotency-key': `thread-count-${Date.now()}-${k++}` };
  const r = method === 'GET' ? await p.request.get(base + '/api/v1' + path) : await p.request.post(base + '/api/v1' + path, { data, headers });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
};
const countEl = p.locator('.conv-main .thread-count').first();
const countText = async () => ((await countEl.textContent()) ?? '').replace(/\s+/g, ' ').trim();
const body = p.locator('.conv-main .thread-body').first();

try {
  const mid = await newMission(p, base, 'thread-count');
  check('a mission of our own is created', !!mid, String(mid));
  let gm = null;
  check('the mission is staffed with its general manager', await until(async () => { gm = ((await api('GET', `/missions/${mid}/hierarchy`)).body.nodes ?? []).find((n) => n.agentId === 'gm') ?? null; return !!gm; }, 30000));
  const th = await api('POST', `/missions/${mid}/threads`, { instanceId: gm?.instanceId });
  const tid = th.body.threadId;
  check('the owner conversation with the general manager exists', !!tid, `status ${th.status}`);
  const first = `thread-count first ${Date.now().toString(16)}`;
  const sent = await api('POST', `/threads/${tid}/messages`, { kind: 'command', text: first, to: 'gm' });
  check('one command is posted', sent.status === 201, `status ${sent.status}`);

  // one message: the page's reads of this thread leave the honest system note out
  const LIST = new RegExp(`/api/v1/missions/${mid}/threads(\\?.*)?$`);
  const PAGE = new RegExp(`/api/v1/threads/${tid}/messages(\\?.*)?$`);
  const onlyHuman = async (route, shape) => {
    if (route.request().method() !== 'GET') return route.continue();
    const r = await p.request.get(route.request().url());
    const json = await r.json().catch(() => null);
    if (!r.ok() || !json) return route.continue();
    return route.fulfill({ status: r.status(), contentType: 'application/json', body: JSON.stringify(shape(json)) });
  };
  await p.route(LIST, (route) => onlyHuman(route, (j) => ({ ...j, threads: (j.threads ?? []).map((t) => (t.id === tid ? { ...t, count: 1, lastMessage: t.lastMessage?.kind === 'system' ? null : t.lastMessage } : t)) })));
  await p.route(PAGE, (route) => onlyHuman(route, (j) => ({ ...j, messages: (j.messages ?? []).filter((m) => m.kind !== 'system'), hasMore: false, nextBefore: null })));

  await p.goto(`${base}/missions/${mid}?tab=conversations&agent=gm`, { waitUntil: 'domcontentloaded' });
  await settle(p);
  check('the conversation opens with its one message', await until(async () => (await body.innerText()).includes(first), 20000));
  check('the thread holds exactly one message', await until(async () => (await body.locator('[data-mid]').count()) === 1, 5000), `rows ${await body.locator('[data-mid]').count()}`);
  check("a one-message thread reads '1 msg'", await until(async () => (await countText()) === '1 msg', 5000), `"${await countText()}"`);
  await p.waitForTimeout(500);
  check("it still reads '1 msg' once the page has settled", (await countText()) === '1 msg', `"${await countText()}"`);

  // two messages: the real thread (the command and the server's note)
  await p.unroute(LIST);
  await p.unroute(PAGE);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await settle(p);
  check('the real thread shows the command and the note', await until(async () => (await body.locator('[data-mid]').count()) === 2, 20000), `rows ${await body.locator('[data-mid]').count()}`);
  check("a two-message thread reads '2 msgs'", await until(async () => (await countText()) === '2 msgs', 5000), `"${await countText()}"`);

  // three messages: a second command
  const second = `thread-count second ${Date.now().toString(16)}`;
  const sent2 = await api('POST', `/threads/${tid}/messages`, { kind: 'command', text: second, to: 'gm' });
  check('a second command is posted', sent2.status === 201, `status ${sent2.status}`);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await settle(p);
  check('the second command shows', await until(async () => (await body.innerText()).includes(second), 20000));
  check("a three-message thread reads '3 msgs'", await until(async () => (await countText()) === '3 msgs', 5000), `"${await countText()}"`);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
