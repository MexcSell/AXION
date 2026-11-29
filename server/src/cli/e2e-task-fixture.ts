/**
 * Harness only (browser scripts that open the task drawer, through web/scripts/_mission.mjs missionWithTask:
 * api-livestatus-loading.mjs, api-brief-error-alert.mjs, api-brief-retry.mjs), e2e databases only (isE2eDatabaseUrl).
 * Usage: e2e-task-fixture.ts <missionId>
 * A real mission gets no tasks (nothing executes yet), and the seeded DEMO missions that have tasks are hidden by the web
 * client since d637bc6c, so these scripts add one task to a mission they created, with a plain insert (the row the task
 * routes read), owned by the mission's first live agent instance. Prints one JSON line: { taskId, owner, instanceId }.
 */
import { randomBytes } from 'node:crypto';
import { makePool } from '../db.ts';
import { isE2eDatabaseUrl } from './e2e-url.ts';

const url = process.env.E2E_DATABASE_URL;
if (!isE2eDatabaseUrl(url)) throw new Error('E2E_DATABASE_URL must point at axion_e2e or axion_e2e<N>');
const mission = process.argv[2];
if (!mission) throw new Error('usage: e2e-task-fixture.ts <missionId>');
const pool = makePool(url, undefined, 1);
try {
  const inst = (await pool.query(`select i.id, i.agent_id, i.tenant_id from agent_instances i join missions m on m.id=i.mission_id
      where i.mission_id=$1 and i.ended_at is null and m.deleted_at is null order by i.seq limit 1`, [mission])).rows[0] as { id: string; agent_id: string; tenant_id: string } | undefined;
  if (!inst) throw new Error(`mission ${mission} has no live agent instance yet (wait for its staffing)`);
  const taskId = `T-e2e-${randomBytes(4).toString('hex')}`;
  await pool.query(`insert into tasks(id, tenant_id, mission_id, title, status, owner_agent, owner_instance_id) values ($1,$2,$3,$4,'running',$5,$6)`,
    [taskId, inst.tenant_id, mission, 'e2e fixture task', inst.agent_id, inst.id]);
  console.log(JSON.stringify({ taskId, owner: inst.agent_id, instanceId: inst.id }));
} finally {
  await pool.end();
}
