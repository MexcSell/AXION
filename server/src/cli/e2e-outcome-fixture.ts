/**
 * Harness only (web/scripts/api-evolve-outcomes.mjs), e2e databases only (isE2eDatabaseUrl). Usage: e2e-outcome-fixture.ts <missionId> × 4 [<revertMissionId>]
 * Evolution step 6 (C4): seeds what the outcome parts of the Evolution page read, with plain writes in one transaction, for tenant t-1:
 *  - the four given `improve` missions (the script created them through POST /missions) each get a live evolve record with an outcome record, as the
 *    runner's `outcome` command writes it (S6-P3), in this order:
 *     1. kept:     the journeys and the personas found no difference (numbers, personas run);
 *     2. reverted: the missions page was clearly slower (rule slower, journey missions, the deciding numbers); its revert is the fifth mission, when given;
 *     3. skipped:  the check did not run (the change was a revert's base);
 *     4. error:    the measurement failed (the change is kept);
 *  - the optional fifth mission becomes the revert of the second: origin revert, filed by the outcome check (evolve_reverts.requested_by
 *    'evolve-outcome'), its change waiting for the owner (evolve.state needs_owner, S6-R14);
 *  - a scorecard row (evolve_changes) `live` for each of the four, the newest first, with the mission's commit (the Changes list chip);
 *  - the runner status (evolve_runner_status) with the 7-day outcome counts {kept: 6, reverted: 2, error: 1, skipped: 2, sinceDays: 7} and the chat check:
 *    a 14-day series and the last run's 9 judged answers (3 personas x 3 questions, one failed, one unscored).
 * The commit of a mission is fixed (sha1 of its id), and its earlier rows are replaced, so a rerun gives the same picture. evolve_settings is not
 * touched (the script turns the switches on and off itself). Prints one JSON line: { tenant, missions: [{id, commit, verdict, revert}], outcomes, chat }.
 */
import { createHash } from 'node:crypto';
import { makePool } from '../db.ts';
import { isE2eDatabaseUrl } from './e2e-url.ts';

const url = process.env.E2E_DATABASE_URL;
if (!isE2eDatabaseUrl(url)) throw new Error('E2E_DATABASE_URL must point at axion_e2e or axion_e2e<N>');
const ids = process.argv.slice(2);
if ((ids.length !== 4 && ids.length !== 5) || !ids.every((x) => /^M-\d{1,9}$/.test(x))) throw new Error('usage: e2e-outcome-fixture.ts <missionId> × 4 [<revertMissionId>] (4 or 5 mission ids)');
const TENANT = 't-1';
const sha1 = (id: string) => createHash('sha1').update(id).digest('hex');
const OUTCOMES = { kept: 6, reverted: 2, error: 1, skipped: 2, sinceDays: 7 } as const;
const PERSONAS = ['owner', 'member', 'newcomer'] as const;
const ANSWERS = PERSONAS.flatMap((persona, p) => [1, 2, 3].map((turn) => ({
  persona, turn, question: `Question ${turn} of the ${persona} persona: what is open right now?`,
  answer: turn === 3 && p === 2 ? 'I could not find that out.' : `There are ${turn + p} open missions; one of them waits for an approval.`,
  score: turn === 3 && p === 2 ? null : 4 - (turn === 2 ? 1 : 0), failed: turn === 3 && p === 2, why: turn === 3 && p === 2 ? 'the answer says nothing' : 'grounded in the facts sheet',
})));
const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const CHAT = {
  series: Array.from({ length: 14 }, (_, i) => ({ day: day(13 - i), score: i === 9 ? null : Number((4.4 - (i % 4) * 0.2).toFixed(1)), failed: i === 13 ? 1 : 0 })),
  last: { at: new Date().toISOString(), score: 3.6, failed: 1, answers: ANSWERS },
};
const pool = makePool(url, undefined, 1);
const c = await pool.connect();
try {
  await c.query('begin');
  const now = Date.now();
  const [kept, slow, skipped, error] = ids.slice(0, 4);
  const revertId = ids[4] as string | undefined;
  const PLAN = [
    { id: kept, verdict: 'kept', outcome: { verdict: 'kept', reason: 'no journey or chat difference found', numbers: { journeys: 9, maxRatio: 1.04, chatDrop: 0.1 }, personas: true } },
    { id: slow, verdict: 'reverted', outcome: { verdict: 'reverted', reason: 'the missions page became 2.1 times slower', rule: 'slower', journey: 'missions', numbers: { ratio: 2.1, deltaMs: 620 },
      ...(revertId ? { revert: { mission: revertId } } : {}) } },
    { id: skipped, verdict: 'skipped', outcome: { verdict: 'skipped', reason: 'the code before it was not a kept change' } },
    { id: error, verdict: 'error', outcome: { verdict: 'error', reason: 'the Guard was busy for 30 minutes' } },
  ] as const;
  const out: { id: string; commit: string; verdict: string; revert: string | null }[] = [];
  for (const [i, p] of PLAN.entries()) {
    const m = (await c.query(`select r.kind from missions m join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
        where m.id = $1 and m.tenant_id = $2 and m.deleted_at is null for update of m`, [p.id, TENANT])).rows[0] as { kind: string } | undefined;
    if (!m || m.kind !== 'improve') throw new Error(`${p.id} is not an improve mission of ${TENANT}`);
    const commit = sha1(p.id);
    const at = new Date(now - i * 60_000).toISOString();
    const evolve = { state: 'live', attempt: 1, updatedAt: at, commit, base: 'b'.repeat(40), filesChanged: ['web/src/features/evolution/Scorecard.tsx'], outcome: { ...p.outcome, at } };
    await c.query(`update missions set presentation = presentation || jsonb_build_object('evolve', $2::jsonb), row_version = row_version + 1, updated_at = now() where id = $1`, [p.id, JSON.stringify(evolve)]);
    await c.query('delete from evolve_changes where tenant_id = $1 and (mission_id = $2 or commit = $3)', [TENANT, p.id, commit]);
    await c.query(`insert into evolve_changes (tenant_id, commit, outcome_at, outcome, mission_id, origin, tests_passed) values ($1, $2, $3, 'live', $4, 'owner', 4900)`, [TENANT, commit, at, p.id]);
    out.push({ id: p.id, commit, verdict: p.verdict, revert: p.verdict === 'reverted' ? revertId ?? null : null });
  }
  if (revertId) {
    const r = (await c.query(`select r.kind from missions m join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
        where m.id = $1 and m.tenant_id = $2 and m.deleted_at is null for update of m`, [revertId, TENANT])).rows[0] as { kind: string } | undefined;
    if (!r || r.kind !== 'improve') throw new Error(`${revertId} is not an improve mission of ${TENANT}`);
    const slowCommit = sha1(slow);
    const pres = { origin: 'revert', revertOf: { mission: slow, commit: slowCommit }, filedBy: 'evolve-outcome',
      evolve: { state: 'needs_owner', attempt: 1, updatedAt: new Date(now).toISOString() } };
    await c.query(`update missions set presentation = presentation || $2::jsonb, row_version = row_version + 1, updated_at = now() where id = $1`, [revertId, JSON.stringify(pres)]);
    await c.query('delete from evolve_reverts where tenant_id = $1 and (commit = $2 or mission_id = $3)', [TENANT, slowCommit, revertId]);
    await c.query(`insert into evolve_reverts (tenant_id, commit, of_mission, mission_id, requested_by) values ($1, $2, $3, $4, 'evolve-outcome')`, [TENANT, slowCommit, slow, revertId]);
  }
  const status = {
    at: new Date(now).toISOString(), paused: null, quotaUntil: null, streak: 0, changesToday: 4,
    limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false },
    blockedAreas: [], lastIdeaAt: null, outcomes: OUTCOMES, chat: CHAT,
  };
  await c.query(`insert into evolve_runner_status (tenant_id, status) values ($1, $2::jsonb)
    on conflict (tenant_id) do update set status = excluded.status, updated_at = now()`, [TENANT, JSON.stringify(status)]);
  await c.query('commit');
  console.log(JSON.stringify({ tenant: TENANT, missions: out, outcomes: OUTCOMES, chat: { points: CHAT.series.length, answers: ANSWERS.length } }));
} catch (e) {
  await c.query('rollback').catch(() => undefined);
  throw e;
} finally {
  c.release();
  await pool.end();
}
