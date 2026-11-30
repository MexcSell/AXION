/**
 * Harness only (web/scripts/api-evolve-attacker.mjs), e2e databases only (isE2eDatabaseUrl). Usage: e2e-attacker-fixture.ts <missionId> [<missionId> …]
 * Evolution step 5 (C4): seeds what the Attacker parts of the Evolution page read, with plain writes in one transaction, for tenant t-1:
 *  - each given mission (1..4 `improve` missions the script created through POST /missions) gets an evolve record with an attack, as the
 *    runner's `progress` writes it (S5-R12). The outcomes go in this order: survived (live, attempt 2), defect (rejected, attempt 1),
 *    invalid (live, attempt 1), error (needs_owner, attempt 1);
 *  - one scorecard row (evolve_changes) per mission, the newest first, with the mission's commit (so the Changes list shows its chip);
 *  - the runner status (evolve_runner_status) with the 7-day attack counts {survived: 4, defect: 2, invalid: 1, error: 0, sinceDays: 7}.
 * The commit of a mission is fixed (sha1 of its id), and its earlier rows are replaced, so a rerun gives the same picture. evolve_settings is not
 * touched (the script turns the Attacker switch on and off itself). Prints one JSON line: { tenant, missions: [{id, commit, outcome, attack}], attacks }.
 */
import { createHash } from 'node:crypto';
import { makePool } from '../db.ts';
import { isE2eDatabaseUrl } from './e2e-url.ts';

const url = process.env.E2E_DATABASE_URL;
if (!isE2eDatabaseUrl(url)) throw new Error('E2E_DATABASE_URL must point at axion_e2e or axion_e2e<N>');
const ids = process.argv.slice(2);
if (ids.length < 1 || ids.length > 4 || !ids.every((x) => /^M-\d{1,9}$/.test(x))) throw new Error('usage: e2e-attacker-fixture.ts <missionId> [<missionId> …] (1..4 mission ids)');
const TENANT = 't-1';
const PLAN = [
  { outcome: 'live', state: 'live', attempt: 2, attack: { outcome: 'survived', files: 2, found: 0, invalid: 0 } },
  { outcome: 'rejected', state: 'rejected', attempt: 1, attack: { outcome: 'defect', files: 1, found: 1, invalid: 0 } },
  { outcome: 'live', state: 'live', attempt: 1, attack: { outcome: 'invalid', files: 3, found: 0, invalid: 3 } },
  { outcome: 'needs_owner', state: 'needs_owner', attempt: 1, attack: { outcome: 'error', files: 1, found: 0, invalid: 0 } },
] as const;
const ATTACKS = { survived: 4, defect: 2, invalid: 1, error: 0, sinceDays: 7 } as const;
const pool = makePool(url, undefined, 1);
const c = await pool.connect();
try {
  await c.query('begin');
  const now = Date.now();
  const out: { id: string; commit: string; outcome: string; attack: (typeof PLAN)[number]['attack'] }[] = [];
  for (const [i, id] of ids.entries()) {
    const p = PLAN[i];
    const m = (await c.query(`select r.kind from missions m join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
        where m.id = $1 and m.tenant_id = $2 and m.deleted_at is null for update of m`, [id, TENANT])).rows[0] as { kind: string } | undefined;
    if (!m || m.kind !== 'improve') throw new Error(`${id} is not an improve mission of ${TENANT}`);
    const commit = createHash('sha1').update(id).digest('hex');
    const at = new Date(now - i * 60_000).toISOString();
    const evolve = { state: p.state, attempt: p.attempt, updatedAt: at, commit, base: 'b'.repeat(40), filesChanged: ['web/src/features/evolution/Scorecard.tsx'], attack: p.attack };
    await c.query(`update missions set presentation = presentation || jsonb_build_object('evolve', $2::jsonb), row_version = row_version + 1, updated_at = now() where id = $1`,
      [id, JSON.stringify(evolve)]);
    await c.query('delete from evolve_changes where tenant_id = $1 and (mission_id = $2 or commit = $3)', [TENANT, id, commit]);
    await c.query(`insert into evolve_changes (tenant_id, commit, outcome_at, outcome, mission_id, origin, tests_passed) values ($1, $2, $3, $4, $5, 'owner', 4900)`,
      [TENANT, commit, at, p.outcome, id]);
    out.push({ id, commit, outcome: p.outcome, attack: p.attack });
  }
  const status = {
    at: new Date(now).toISOString(), paused: null, quotaUntil: null, streak: 0, changesToday: ids.length,
    limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false },
    blockedAreas: [], lastIdeaAt: null, attacks: ATTACKS,
  };
  await c.query(`insert into evolve_runner_status (tenant_id, status) values ($1, $2::jsonb)
    on conflict (tenant_id) do update set status = excluded.status, updated_at = now()`, [TENANT, JSON.stringify(status)]);
  await c.query('commit');
  console.log(JSON.stringify({ tenant: TENANT, missions: out, attacks: ATTACKS }));
} catch (e) {
  await c.query('rollback').catch(() => undefined);
  throw e;
} finally {
  c.release();
  await pool.end();
}
