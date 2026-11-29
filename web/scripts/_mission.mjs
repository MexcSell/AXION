// Shared by the api-mode browser scripts (run through scripts/api-e2e.sh) that need a mission or a task of their own (G1).
// The seeded DEMO missions are hidden by the web client (d637bc6c), and a real mission gets no tasks (nothing executes
// yet), so a script creates its mission here and, for the task drawer, adds one task with the e2e-only harness
// server/src/cli/e2e-task-fixture.ts (it refuses any database that is not axion_e2e*).
import { execFileSync } from 'node:child_process';

const poll = async (f, ms, step = 300) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };

/** A new private mission created through the signed-in page session; its id, or null. */
export async function newMission(page, base, label) {
  const me = await (await page.request.get(base + '/api/v1/me')).json();
  const r = await page.request.post(base + '/api/v1/missions', { data: { text: `${label} check mission.`, files: [], shared: false }, headers: { 'x-csrf': me.me.csrf, 'idempotency-key': `${label}-${Date.now()}` } });
  return (await r.json().catch(() => ({}))).mission?.id ?? null;
}

/** A new mission with one task, once its staffing has started: { mission, task, owner }, or null. */
export async function missionWithTask(page, base, label) {
  const mission = await newMission(page, base, label);
  if (!mission) return null;
  const staffed = await poll(async () => ((await (await page.request.get(base + `/api/v1/missions/${mission}/hierarchy`)).json()).nodes ?? []).length > 0, 30000);
  if (!staffed) return null;
  const out = execFileSync('node', ['--env-file=.env', '--import', 'tsx', 'src/cli/e2e-task-fixture.ts', mission], {
    cwd: new URL('../../server/', import.meta.url).pathname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 60000,
  });
  const fx = JSON.parse(out.trim().split('\n').pop());
  return { mission, task: fx.taskId, owner: fx.owner };
}
