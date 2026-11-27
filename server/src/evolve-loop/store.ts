import type { Db, Tx } from '../db.ts';
import type {
  EvolveSettings, EvolveSettingsPatch, EvolveRunnerStatus, EvolveChangeDto, EvolveScorecardDto, EvolveOrigin, EvolveVote,
} from '../../../shared/contracts/src/evolve-loop.ts';

/**
 * Evolution step 3: every SQL statement on the tables of migration 0066 (evolve_settings, evolve_changes, evolve_runner_status,
 * evolve_thumbs, evolve_reverts). Used by the admin API (routes.ts) and by the host runner's mission CLI. Protected
 * (evolve/protected.txt): the kill switch and the limits the runner trusts are read here.
 * Only types come from the contracts (`import type`); the defaults below are literals, equal to the column defaults of 0066.
 * Nothing here validates or audits: the API and the CLI validate their input and write their own audit rows in the same transaction.
 */
type Q = Db | Tx;

const DEFAULTS: EvolveSettings = {
  changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2,
  ideasEnabled: false, paused: false, pauseReason: null, updatedAt: null, updatedBy: null,
};
/** The settings columns a patch may write (a fixed map: no caller text reaches the SQL). */
const COLUMNS = {
  changesPerDay: 'changes_per_day', wallMinutes: 'wall_minutes', engineerMinutes: 'engineer_minutes', rollbacksToPause: 'rollbacks_to_pause', ideasEnabled: 'ideas_enabled',
} as const satisfies Record<keyof EvolveSettingsPatch, string>;
const ORIGINS: readonly EvolveOrigin[] = ['owner', 'idea', 'revert'];
const iso = (v: unknown): string => new Date(v as string).toISOString();

/** The settings, or the defaults when no row exists. */
export async function readSettings(db: Q, tenant: string): Promise<EvolveSettings> {
  const r = (await db.query(`select changes_per_day, wall_minutes, engineer_minutes, rollbacks_to_pause, ideas_enabled, paused, pause_reason, updated_by, updated_at
    from evolve_settings where tenant_id = $1`, [tenant])).rows[0];
  if (!r) return { ...DEFAULTS };
  return {
    changesPerDay: r.changes_per_day, wallMinutes: r.wall_minutes, engineerMinutes: r.engineer_minutes, rollbacksToPause: r.rollbacks_to_pause,
    ideasEnabled: r.ideas_enabled, paused: r.paused, pauseReason: r.pause_reason ?? null, updatedAt: iso(r.updated_at), updatedBy: r.updated_by ?? null,
  };
}

export async function hasSettingsRow(db: Q, tenant: string): Promise<boolean> {
  return (await db.query('select 1 from evolve_settings where tenant_id = $1', [tenant])).rowCount === 1;
}

/** Writes only the fields present in the patch (the rest keep their value, or the default on the first write). */
export async function writeSettings(c: Tx, tenant: string, patch: EvolveSettingsPatch, userId: string): Promise<void> {
  const keys = (Object.keys(COLUMNS) as (keyof EvolveSettingsPatch)[]).filter((k) => patch[k] !== undefined);
  const cols = keys.map((k) => COLUMNS[k]);
  await c.query(`insert into evolve_settings (tenant_id, updated_by${cols.map((x) => ', ' + x).join('')}) values ($1, $2${keys.map((_, i) => `, $${i + 3}`).join('')})
    on conflict (tenant_id) do update set ${[...cols.map((x) => `${x} = excluded.${x}`), 'updated_by = excluded.updated_by', 'updated_at = now()'].join(', ')}`,
  [tenant, userId, ...keys.map((k) => patch[k])]);
}

/** The kill switch: paused with a reason, or running (the reason is cleared). */
export async function setPause(c: Tx, tenant: string, paused: boolean, reason: string | null, userId: string): Promise<void> {
  await c.query(`insert into evolve_settings (tenant_id, paused, pause_reason, updated_by) values ($1, $2, $3, $4)
    on conflict (tenant_id) do update set paused = excluded.paused, pause_reason = excluded.pause_reason, updated_by = excluded.updated_by, updated_at = now()`,
  [tenant, paused, paused ? reason : null, userId]);
}

/** One scorecard row as the runner's sync sends it (one Guard outcome of one commit). */
export interface ChangeRow {
  commit: string; at: string; outcome: string;
  failedStep?: string; mission?: string; origin?: string; testsPassed?: number; rollbackSeconds?: number; reason?: string;
}

/** Inserts or updates rows by (commit, outcome time). A known mission and origin are kept when a later row has none. Returns the row count. */
export async function upsertChanges(c: Tx, tenant: string, rows: ChangeRow[]): Promise<number> {
  const byKey = new Map<string, ChangeRow>(); // one statement may not touch a row twice: the last copy of a key wins
  for (const r of rows) byKey.set(`${r.commit}|${new Date(r.at).getTime()}`, r);
  if (!byKey.size) return 0;
  const recs = [...byKey.values()].map((r) => ({ commit: r.commit, at: r.at, outcome: r.outcome, failed_step: r.failedStep ?? null, mission_id: r.mission ?? null,
    origin: r.origin ?? null, tests_passed: r.testsPassed ?? null, rollback_seconds: r.rollbackSeconds ?? null, reason: r.reason ?? null }));
  const res = await c.query(`insert into evolve_changes (tenant_id, commit, outcome_at, outcome, failed_step, mission_id, origin, tests_passed, rollback_seconds, reason)
    select $1, x.commit, x.at, x.outcome, x.failed_step, x.mission_id, x.origin, x.tests_passed, x.rollback_seconds, x.reason
      from jsonb_to_recordset($2::jsonb) as x(commit text, at timestamptz, outcome text, failed_step text, mission_id text, origin text, tests_passed int, rollback_seconds int, reason text)
    on conflict (tenant_id, commit, outcome_at) do update set outcome = excluded.outcome, failed_step = excluded.failed_step,
      mission_id = coalesce(excluded.mission_id, evolve_changes.mission_id), origin = coalesce(excluded.origin, evolve_changes.origin),
      tests_passed = excluded.tests_passed, rollback_seconds = excluded.rollback_seconds, reason = excluded.reason`, [tenant, JSON.stringify(recs)]);
  return res.rowCount ?? 0;
}

export async function writeRunnerStatus(c: Tx, tenant: string, status: EvolveRunnerStatus): Promise<void> {
  await c.query(`insert into evolve_runner_status (tenant_id, status) values ($1, $2::jsonb)
    on conflict (tenant_id) do update set status = excluded.status, updated_at = now()`, [tenant, JSON.stringify(status)]);
}

export async function readRunnerStatus(db: Q, tenant: string): Promise<EvolveRunnerStatus | null> {
  return ((await db.query('select status from evolve_runner_status where tenant_id = $1', [tenant])).rows[0]?.status as EvolveRunnerStatus | undefined) ?? null;
}

/** One vote per user and mission; null removes it. `commit` is the change the vote is about (the mission's live commit). */
export async function setThumb(c: Tx, tenant: string, missionId: string, userId: string, vote: EvolveVote | null, commit: string | null): Promise<void> {
  if (vote === null) { await c.query('delete from evolve_thumbs where tenant_id = $1 and mission_id = $2 and user_id = $3', [tenant, missionId, userId]); return; }
  await c.query(`insert into evolve_thumbs (tenant_id, mission_id, user_id, vote, commit) values ($1, $2, $3, $4, $5)
    on conflict (tenant_id, mission_id, user_id) do update set vote = excluded.vote, commit = excluded.commit, at = now()`, [tenant, missionId, userId, vote, commit]);
}

/**
 * A mission a thumb may be given on (alias m, with its current revision r): a live `improve` change that is not itself a revert.
 * An owner mission has no origin, so the NULL is read as 'owner' (a bare `<>` would refuse it). The commit must be a full 40-hex sha (the
 * form evolve_changes stores), whatever the CLI accepted. Shared by the thumb route's 409, `canVote` and `revertRequests`.
 */
export const VOTABLE_SQL = `(r.kind = 'improve' and m.presentation->'evolve'->>'state' = 'live' and m.presentation->'evolve'->>'commit' ~ '^[0-9a-f]{40}$'
  and coalesce(m.presentation->>'origin', 'owner') <> 'revert')`;

/** Down votes on a live change whose commit has no revert yet: one per commit (its oldest down vote), oldest vote first, at most `max`. */
export async function revertRequests(db: Q, tenant: string, max = 5): Promise<{ mission: string; commit: string; by: string }[]> {
  const rows = (await db.query(`select mission, commit, voter from (
      select distinct on (t.commit) t.mission_id as mission, t.commit, t.user_id as voter, t.at
        from evolve_thumbs t
        join missions m on m.id = t.mission_id and m.tenant_id = t.tenant_id and m.deleted_at is null
        join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
       where t.tenant_id = $1 and t.vote = 'down' and t.commit is not null and ${VOTABLE_SQL}
         and m.presentation->'evolve'->>'commit' = t.commit
         and not exists (select 1 from evolve_reverts v where v.tenant_id = t.tenant_id and v.commit = t.commit)
       order by t.commit, t.at, t.user_id) x
    order by at, mission limit $2`, [tenant, max])).rows;
  return rows.map((r) => ({ mission: r.mission, commit: r.commit, by: r.voter }));
}

/** Records the revert filed for a commit, in the caller's transaction: 'exists' when one was recorded before (nothing is written). */
export async function recordRevert(c: Tx, tenant: string, p: { commit: string; ofMission: string; missionId: string; by: string }): Promise<'ok' | 'exists'> {
  const r = await c.query(`insert into evolve_reverts (tenant_id, commit, of_mission, mission_id, requested_by) values ($1, $2, $3, $4, $5)
    on conflict (tenant_id, commit) do nothing`, [tenant, p.commit, p.ofMission, p.missionId, p.by]);
  return r.rowCount === 1 ? 'ok' : 'exists';
}

/** The revert mission filed for a commit, or null. */
export async function revertMission(db: Q, tenant: string, commit: string): Promise<string | null> {
  return ((await db.query('select mission_id from evolve_reverts where tenant_id = $1 and commit = $2', [tenant, commit])).rows[0]?.mission_id as string | undefined) ?? null;
}

// ---- the scorecard

const MISSION_COLS = `m.id as m_id, m.presentation->>'origin' as m_origin, m.presentation->'evolve'->>'commit' as m_commit, r.title, u.name as owner,
  coalesce(${VOTABLE_SQL}, false) as votable, th.vote, rv.mission_id as revert_mission`;
const MISSION_JOINS = (missionId: string, commit: string) => `
  left join missions m on m.id = ${missionId} and m.tenant_id = $1 and m.deleted_at is null
  left join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
  left join users u on u.id = m.owner_id and u.tenant_id = m.tenant_id
  left join evolve_thumbs th on th.tenant_id = $1 and th.mission_id = m.id and th.user_id = $2 and th.commit = ${commit}
  left join evolve_reverts rv on rv.tenant_id = $1 and rv.commit = ${commit}`;

function changeDto(r: Record<string, any>): EvolveChangeDto {
  const origin = (r.m_id ? (r.m_origin ?? 'owner') : r.row_origin) as EvolveOrigin | null;
  return {
    commit: r.commit, at: iso(r.at), outcome: r.outcome, failedStep: r.failed_step ?? null, mission: r.mission_id ?? null, title: r.title ?? null, owner: r.owner ?? null,
    origin: origin && ORIGINS.includes(origin) ? origin : null, testsPassed: r.tests_passed ?? null, rollbackSeconds: r.rollback_seconds ?? null,
    thumb: r.vote ?? null, revert: r.revert_mission ? { mission: r.revert_mission } : null,
    canVote: r.votable === true && r.outcome === 'live' && r.commit === r.m_commit,
  };
}

const CHANGE_SELECT = `select c.commit, c.outcome_at as at, c.outcome, c.failed_step, c.mission_id, c.origin as row_origin, c.tests_passed, c.rollback_seconds, ${MISSION_COLS}
  from evolve_changes c ${MISSION_JOINS('c.mission_id', 'c.commit')}`;

/**
 * The change a thumb was given on, for the thumb route's answer: the newest scorecard row of the mission's live commit, or, before the
 * runner's sync has copied that row in, the change as the mission reports it. Null when the mission does not exist.
 */
export async function missionChange(db: Q, tenant: string, missionId: string, viewerId: string): Promise<EvolveChangeDto | null> {
  const row = (await db.query(`${CHANGE_SELECT} where c.tenant_id = $1 and c.mission_id = $3 and c.outcome = 'live'
      and c.commit = (select presentation->'evolve'->>'commit' from missions where id = $3 and tenant_id = $1)
    order by c.outcome_at desc limit 1`, [tenant, viewerId, missionId])).rows[0];
  if (row) return changeDto(row);
  const m = (await db.query(`select m.presentation->'evolve'->>'commit' as commit, coalesce(m.presentation->'evolve'->>'updatedAt', to_json(m.updated_at)#>>'{}') as at,
      m.presentation->'evolve'->>'state' as outcome, null as failed_step, m.id as mission_id, null as row_origin, null as tests_passed, null as rollback_seconds, ${MISSION_COLS}
    from (select $3::text as id) k ${MISSION_JOINS('k.id', "m.presentation->'evolve'->>'commit'")} where m.id is not null`, [tenant, viewerId, missionId])).rows[0];
  return m && m.commit ? changeDto(m) : null;
}

/** GET /evolve/scorecard: the last `days` UTC days (today included), the 7-day live rate, and the newest 20 changes. */
export async function scorecard(db: Q, tenant: string, days: number, viewerId: string): Promise<EvolveScorecardDto> {
  // the window starts at UTC midnight `days - 1` days ago, so it holds exactly the days of perDay
  const start = `(((now() at time zone 'UTC')::date - ($2::int - 1))::timestamp at time zone 'UTC')`;
  const perDay = (await db.query(`with d as (select (now() at time zone 'UTC')::date - g as day from generate_series(0, $2::int - 1) g)
    select to_char(d.day, 'YYYY-MM-DD') as day, count(c.commit) filter (where c.outcome = 'live')::int as live, count(c.commit) filter (where c.outcome = 'rolled_back')::int as rolled_back,
      count(c.commit) filter (where c.outcome = 'rejected')::int as rejected, count(c.commit) filter (where c.outcome = 'needs_owner')::int as needs_owner
    from d left join evolve_changes c on c.tenant_id = $1 and (c.outcome_at at time zone 'UTC')::date = d.day
    group by d.day order by d.day`, [tenant, days])).rows;
  const rb = (await db.query(`select count(*)::int as count, percentile_cont(0.5) within group (order by rollback_seconds) as median, max(rollback_seconds) as max
    from evolve_changes where tenant_id = $1 and outcome = 'rolled_back' and outcome_at >= ${start}`, [tenant, days])).rows[0];
  // the newest 500 points, oldest first
  const tests = (await db.query(`select outcome_at, tests_passed from evolve_changes where tenant_id = $1 and tests_passed is not null and outcome_at >= ${start}
    order by outcome_at desc, commit desc limit 500`, [tenant, days])).rows.reverse();
  const rate = (await db.query(`select count(*) filter (where outcome = 'live')::int as live, count(*) filter (where outcome in ('live', 'rolled_back', 'rejected'))::int as total
    from evolve_changes where tenant_id = $1 and outcome_at >= ${start}`, [tenant, 7])).rows[0];
  const thumbs = (await db.query(`select count(*) filter (where vote = 'up')::int as up, count(*) filter (where vote = 'down')::int as down
    from evolve_thumbs where tenant_id = $1 and at >= ${start}`, [tenant, days])).rows[0];
  const changes = (await db.query(`${CHANGE_SELECT} where c.tenant_id = $1 order by c.outcome_at desc, c.commit limit 20`, [tenant, viewerId])).rows;
  return {
    days,
    perDay: perDay.map((r) => ({ day: r.day, live: r.live, rolledBack: r.rolled_back, rejected: r.rejected, needsOwner: r.needs_owner })),
    rollback: { count: rb.count, medianS: rb.median ?? null, maxS: rb.max ?? null },
    tests: tests.map((r) => ({ at: iso(r.outcome_at), passed: r.tests_passed })),
    liveRate7d: rate.total ? rate.live / rate.total : null,
    thumbs: { up: thumbs.up, down: thumbs.down },
    changes: changes.map(changeDto),
    runner: await readRunnerStatus(db, tenant),
  };
}
