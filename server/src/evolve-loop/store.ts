import type { Db, Tx } from '../db.ts';
import { advisoryXactLock } from '../locks.ts';
import type {
  EvolveAttackOutcome, EvolveOutcomeRecord, EvolveVerdict, EvolveOutcomeRule, EvolveOutcomeDemo, EvolveSettings, EvolveSettingsPatch, EvolveRunnerStatus, EvolveChangeDto, EvolveScorecardDto, EvolveOrigin, EvolveVote,
  StrategyDto, StrategyBench, StrategyState, BenchRunDto, BenchResultDto, BenchSplit, BenchPurpose, BenchRunState,
  PopulationMemberDto, SelectionDto, SelectionWeightDto,
} from '../../../shared/contracts/src/evolve-loop.ts';

/**
 * Evolution step 3: every SQL statement on the tables of migration 0066 (evolve_settings, evolve_changes, evolve_runner_status,
 * evolve_thumbs, evolve_reverts); step 4: and of migration 0067 (evolve_strategies, evolve_bench_runs, evolve_bench_results); step 7: and of migration 0070 (evolve_population, evolve_selections, evolve_bench_margins); step 8: and of the columns of 0071. Used by the admin API (routes.ts) and by the host runner's mission CLI. Protected
 * (evolve/protected.txt): the kill switch and the limits the runner trusts are read here.
 * Only types come from the contracts (`import type`); the defaults below are literals, equal to the column defaults of 0066.
 * Nothing here validates or audits: the API and the CLI validate their input and write their own audit rows in the same transaction.
 */
type Q = Db | Tx;

const DEFAULTS: EvolveSettings = {
  changesPerDay: 48, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2,
  ideasEnabled: false, paused: false, pauseReason: null, updatedAt: null, updatedBy: null,
  selfImproveEnabled: false, benchCyclesPerDay: 1, benchWeeklyMinutes: 240, lastRollbackAt: null, attackerEnabled: false,
  outcomeEnabled: false, chatCheckEnabled: false,
};
/** The settings columns a patch may write (a fixed map: no caller text reaches the SQL). */
const COLUMNS = {
  changesPerDay: 'changes_per_day', wallMinutes: 'wall_minutes', engineerMinutes: 'engineer_minutes', rollbacksToPause: 'rollbacks_to_pause', ideasEnabled: 'ideas_enabled',
  selfImproveEnabled: 'self_improve_enabled', benchCyclesPerDay: 'bench_cycles_per_day', benchWeeklyMinutes: 'bench_weekly_minutes', attackerEnabled: 'attacker_enabled',
  outcomeEnabled: 'outcome_enabled', chatCheckEnabled: 'chat_check_enabled',
} as const satisfies Record<keyof EvolveSettingsPatch, string>;
const ORIGINS: readonly EvolveOrigin[] = ['owner', 'idea', 'revert'];
/** step 6: the verdicts, rules and demos as literals (the contracts are type-only here; evolve6-outcome-api.test.ts pins them equal) */
export const OUTCOME_VERDICTS: readonly EvolveVerdict[] = ['kept', 'reverted', 'skipped', 'error'];
export const OUTCOME_RULES: readonly EvolveOutcomeRule[] = ['broken', 'slower', 'console', 'chat'];
export const OUTCOME_DEMOS: readonly EvolveOutcomeDemo[] = ['slowdown', 'chat-break'];
/** step 5: EVOLVE_ATTACK_OUTCOMES as a literal (pinned equal by evolve5-attacker-api.test.ts) */
export const ATTACK_OUTCOMES: readonly EvolveAttackOutcome[] = ['survived', 'defect', 'invalid', 'error', 'skipped', 'missed'];
const iso = (v: unknown): string => new Date(v as string).toISOString();

/** The settings, or the defaults when no row exists. */
export async function readSettings(db: Q, tenant: string): Promise<EvolveSettings> {
  const r = (await db.query(`select changes_per_day, wall_minutes, engineer_minutes, rollbacks_to_pause, ideas_enabled, paused, pause_reason, updated_by, updated_at,
    self_improve_enabled, bench_cycles_per_day, bench_weekly_minutes, last_rollback_at, attacker_enabled, outcome_enabled, chat_check_enabled
    from evolve_settings where tenant_id = $1`, [tenant])).rows[0];
  if (!r) return { ...DEFAULTS };
  return {
    changesPerDay: r.changes_per_day, wallMinutes: r.wall_minutes, engineerMinutes: r.engineer_minutes, rollbacksToPause: r.rollbacks_to_pause,
    ideasEnabled: r.ideas_enabled, paused: r.paused, pauseReason: r.pause_reason ?? null, updatedAt: iso(r.updated_at), updatedBy: r.updated_by ?? null,
    selfImproveEnabled: r.self_improve_enabled, benchCyclesPerDay: r.bench_cycles_per_day, benchWeeklyMinutes: r.bench_weekly_minutes, lastRollbackAt: r.last_rollback_at ? iso(r.last_rollback_at) : null,
    attackerEnabled: r.attacker_enabled, outcomeEnabled: r.outcome_enabled, chatCheckEnabled: r.chat_check_enabled,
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
  /** step 4 (P4): the strategy version the change was made with (from the runner-history claim line) */
  strategyVersion?: number;
}

/** Inserts or updates rows by (commit, outcome time). A known mission, origin and strategy version are kept when a later row has none. Returns the row count. */
export async function upsertChanges(c: Tx, tenant: string, rows: ChangeRow[]): Promise<number> {
  const byKey = new Map<string, ChangeRow>(); // one statement may not touch a row twice: the last copy of a key wins
  for (const r of rows) byKey.set(`${r.commit}|${new Date(r.at).getTime()}`, r);
  if (!byKey.size) return 0;
  const recs = [...byKey.values()].map((r) => ({ commit: r.commit, at: r.at, outcome: r.outcome, failed_step: r.failedStep ?? null, mission_id: r.mission ?? null,
    origin: r.origin ?? null, tests_passed: r.testsPassed ?? null, rollback_seconds: r.rollbackSeconds ?? null, reason: r.reason ?? null, strategy_version: r.strategyVersion ?? null }));
  const res = await c.query(`insert into evolve_changes (tenant_id, commit, outcome_at, outcome, failed_step, mission_id, origin, tests_passed, rollback_seconds, reason, strategy_version)
    select $1, x.commit, x.at, x.outcome, x.failed_step, x.mission_id, x.origin, x.tests_passed, x.rollback_seconds, x.reason, x.strategy_version
      from jsonb_to_recordset($2::jsonb) as x(commit text, at timestamptz, outcome text, failed_step text, mission_id text, origin text, tests_passed int, rollback_seconds int, reason text, strategy_version int)
    on conflict (tenant_id, commit, outcome_at) do update set outcome = excluded.outcome, failed_step = excluded.failed_step,
      mission_id = coalesce(excluded.mission_id, evolve_changes.mission_id), origin = coalesce(excluded.origin, evolve_changes.origin),
      strategy_version = coalesce(excluded.strategy_version, evolve_changes.strategy_version),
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
  coalesce(${VOTABLE_SQL}, false) as votable, th.vote, rv.mission_id as revert_mission,
  m.presentation->'evolve'->'attack' as m_attack, m.presentation->'evolve'->'attempt' as m_attempt,
  m.presentation->'evolve'->'outcome' as m_outcome, rv.requested_by as revert_by, rm.presentation->'evolve'->>'state' as revert_state`;
const MISSION_JOINS = (missionId: string, commit: string) => `
  left join missions m on m.id = ${missionId} and m.tenant_id = $1 and m.deleted_at is null
  left join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
  left join users u on u.id = m.owner_id and u.tenant_id = m.tenant_id
  left join evolve_thumbs th on th.tenant_id = $1 and th.mission_id = m.id and th.user_id = $2 and th.commit = ${commit}
  left join evolve_reverts rv on rv.tenant_id = $1 and rv.commit = ${commit}
  left join missions rm on rm.id = rv.mission_id and rm.tenant_id = $1 and rm.deleted_at is null`;

/**
 * Step 5 (P4): the mission's attack record, read defensively (a JSON field the runner's CLI wrote; anything malformed reads as none). Only on
 * the row of the mission's current change: the record is the last attempt's, so an older row of a re-claimed mission never shows it.
 */
function attackOf(r: Record<string, any>): EvolveChangeDto['attack'] {
  const a = r.m_attack as Record<string, unknown> | null | undefined;
  if (!a || typeof a !== 'object' || Array.isArray(a) || !r.m_commit || r.commit !== r.m_commit) return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  const outcome = a.outcome as EvolveAttackOutcome;
  const [files, found, invalid] = [n(a.files), n(a.found), n(a.invalid)];
  if (!ATTACK_OUTCOMES.includes(outcome) || files === null || found === null || invalid === null) return null;
  // S5-R13: the record's own attempt, else the mission's; never 0 (null instead)
  const attempt = (v: unknown) => { const k = n(v); return k !== null && k >= 1 ? k : null; };
  return { outcome, files, found, invalid, attempt: attempt(a.attempt) ?? attempt(r.m_attempt) };
}

/**
 * Step 6 (S6-P3): a stored outcome record read defensively (a JSON field the runner's CLI wrote; a malformed one reads as none). The whole
 * record is rebuilt field by field, so nothing unknown is passed on.
 */
export function readOutcome(raw: unknown): EvolveOutcomeRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const verdict = o.verdict as EvolveVerdict;
  if (!OUTCOME_VERDICTS.includes(verdict) || typeof o.reason !== 'string' || typeof o.at !== 'string') return null;
  const rec: EvolveOutcomeRecord = { verdict, reason: o.reason, at: o.at };
  if (o.rule !== undefined) { if (!OUTCOME_RULES.includes(o.rule as EvolveOutcomeRule)) return null; rec.rule = o.rule as EvolveOutcomeRule; }
  if (o.journey !== undefined) { if (typeof o.journey !== 'string') return null; rec.journey = o.journey; }
  if (o.numbers !== undefined) {
    if (!o.numbers || typeof o.numbers !== 'object' || Array.isArray(o.numbers)) return null;
    const nums = o.numbers as Record<string, unknown>;
    if (!Object.values(nums).every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
    rec.numbers = { ...(nums as Record<string, number>) };
  }
  if (o.personas !== undefined) { if (typeof o.personas !== 'boolean') return null; rec.personas = o.personas; }
  if (o.personasSkipped !== undefined) { if (o.personasSkipped !== 'cap') return null; rec.personasSkipped = 'cap'; }
  if (o.demo !== undefined) { if (!OUTCOME_DEMOS.includes(o.demo as EvolveOutcomeDemo)) return null; rec.demo = o.demo as EvolveOutcomeDemo; }
  if (o.revert !== undefined) {
    const v = o.revert as Record<string, unknown> | null;
    if (!v || typeof v !== 'object' || typeof v.mission !== 'string') return null;
    rec.revert = { mission: v.mission };
  }
  return rec;
}

/** Step 6 (S6-P3): the outcome check's record, only on the row of the mission's current live change (an older row of a re-claimed mission never shows it). */
function outcomeOf(r: Record<string, any>): EvolveChangeDto['outcomeCheck'] {
  if (!r.m_commit || r.commit !== r.m_commit || r.outcome !== 'live') return null;
  return readOutcome(r.m_outcome);
}

/** Step 6 (S6-P15): who asked for the revert: the outcome check files it as `evolve-outcome` (S6-R14), a down vote as the voter's user id. */
function revertBy(v: unknown): 'outcome' | 'thumbs' | null {
  return v === 'evolve-outcome' ? 'outcome' : typeof v === 'string' && v !== '' ? 'thumbs' : null;
}

function changeDto(r: Record<string, any>): EvolveChangeDto {
  const origin = (r.m_id ? (r.m_origin ?? 'owner') : r.row_origin) as EvolveOrigin | null;
  return {
    commit: r.commit, at: iso(r.at), outcome: r.outcome, failedStep: r.failed_step ?? null, mission: r.mission_id ?? null, title: r.title ?? null, owner: r.owner ?? null,
    origin: origin && ORIGINS.includes(origin) ? origin : null, testsPassed: r.tests_passed ?? null, rollbackSeconds: r.rollback_seconds ?? null,
    thumb: r.vote ?? null,
    revert: r.revert_mission ? { mission: r.revert_mission, by: revertBy(r.revert_by), state: typeof r.revert_state === 'string' ? r.revert_state : null } : null,
    canVote: r.votable === true && r.outcome === 'live' && r.commit === r.m_commit,
    attack: attackOf(r), outcomeCheck: outcomeOf(r),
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

// ---- step 4: the versioned strategy (evolve_strategies) and the replay benchmark (evolve_bench_runs, evolve_bench_results)

/** One writer at a time per tenant on the strategy rows (seed, candidate, decide, rollback): the version numbers and the one active row. */
const lockStrategies = (c: Tx, tenant: string) => advisoryXactLock(c, 'evolve-strategies:' + tenant);

/** S4-R17: a rollback may pick a version that was active before (the seed, or a retired version), never the active one itself. */
const canActivate = (r: Record<string, any>): boolean => r.state !== 'active' && (r.proposed_by === 'seed' || r.state === 'retired');

function strategyDto(r: Record<string, any>): StrategyDto {
  return {
    version: r.version, parentVersion: r.parent_version ?? null, engineerGuidance: r.engineer_guidance, ideaGuidance: r.idea_guidance, rationale: r.rationale,
    proposedBy: r.proposed_by, state: r.state as StrategyState, createdAt: iso(r.created_at), decidedAt: r.decided_at ? iso(r.decided_at) : null,
    decisionReason: r.decision_reason ?? null, bench: (r.bench ?? null) as StrategyBench | null, canActivate: canActivate(r),
  };
}
const STRATEGY_COLS = 'version, parent_version, engineer_guidance, idea_guidance, rationale, proposed_by, state, created_at, decided_at, decision_reason, bench';

/** The versions, newest first, at most `limit`. */
export async function listStrategies(db: Q, tenant: string, limit = 50): Promise<StrategyDto[]> {
  return (await db.query(`select ${STRATEGY_COLS} from evolve_strategies where tenant_id = $1 order by version desc limit $2`, [tenant, limit])).rows.map(strategyDto);
}

export async function readStrategy(db: Q, tenant: string, version: number): Promise<StrategyDto | null> {
  const r = (await db.query(`select ${STRATEGY_COLS} from evolve_strategies where tenant_id = $1 and version = $2`, [tenant, version])).rows[0];
  return r ? strategyDto(r) : null;
}

export async function activeStrategy(db: Q, tenant: string): Promise<StrategyDto | null> {
  const r = (await db.query(`select ${STRATEGY_COLS} from evolve_strategies where tenant_id = $1 and state = 'active'`, [tenant])).rows[0];
  return r ? strategyDto(r) : null;
}

/** Version 1, active, proposed by 'seed', only while the tenant has no strategy row at all. True when it was written. */
export async function seedStrategy(c: Tx, tenant: string, s: { engineerGuidance: string; ideaGuidance: string }): Promise<boolean> {
  await lockStrategies(c, tenant);
  const r = await c.query(`insert into evolve_strategies (tenant_id, version, parent_version, engineer_guidance, idea_guidance, rationale, proposed_by, state, decided_at, decision_reason)
    select $1, 1, null, $2, $3, 'the guidance lines of the step 3 prompts', 'seed', 'active', now(), 'seed'
     where not exists (select 1 from evolve_strategies where tenant_id = $1)
    on conflict do nothing`, [tenant, s.engineerGuidance, s.ideaGuidance]);
  return r.rowCount === 1;
}

/** A new candidate (the next version number) from an existing parent (any version, S7-R8); null when the parent does not exist. */
export async function insertCandidate(c: Tx, tenant: string, s: { parentVersion: number; engineerGuidance: string; ideaGuidance: string; rationale: string; proposedBy: string }): Promise<number | null> {
  await lockStrategies(c, tenant);
  const r = (await c.query(`insert into evolve_strategies (tenant_id, version, parent_version, engineer_guidance, idea_guidance, rationale, proposed_by, state)
    select $1, (select coalesce(max(version), 0) + 1 from evolve_strategies where tenant_id = $1), p.version, $3, $4, $5, $6, 'candidate'
      from evolve_strategies p where p.tenant_id = $1 and p.version = $2
    returning version`, [tenant, s.parentVersion, s.engineerGuidance, s.ideaGuidance, s.rationale, s.proposedBy])).rows[0];
  return r ? (r.version as number) : null;
}

/** S4-R7: no promotion within this long after a rollback. */
export const COOLING_OFF_MS = 24 * 3_600_000;

type PromotionRefusal = { kind: 'refused'; error: 'cooling_off' | 'active_changed' | 'idea_changed'; reason: string };

/**
 * The promotion rules shared by `decideStrategy` and `rejudgeStrategy` (one copy, so the two cannot drift), in the caller's transaction and under
 * its strategies lock. Refused (nothing written) within 24 h of a rollback (`cooling_off`, S4-R7), when the active strategy now is not
 * `againstVersion` (`active_changed`; `comparedWith` ends its reason, e.g. "the bench compared the candidate with"), or when `ideaGuidance`
 * differs from the active's (`idea_changed`, S4-R12). When allowed, the old active is retired here (first: the partial unique index on the one
 * active row is checked per statement) and its version returned; the caller then makes its strategy active.
 */
async function retireForPromotion(c: Tx, tenant: string, p: { now: number; againstVersion: number | undefined; ideaGuidance: string; comparedWith: string }): Promise<PromotionRefusal | { kind: 'ok'; retired: number }> {
  const s = await readSettings(c, tenant);
  if (s.lastRollbackAt && p.now - Date.parse(s.lastRollbackAt) < COOLING_OFF_MS) {
    const until = new Date(Date.parse(s.lastRollbackAt) + COOLING_OFF_MS).toISOString();
    return { kind: 'refused', error: 'cooling_off', reason: `cooling-off: a rollback at ${s.lastRollbackAt}; no promotion before ${until} (S4-R7)` };
  }
  const active = (await c.query(`select version, idea_guidance from evolve_strategies where tenant_id = $1 and state = 'active'`, [tenant])).rows[0];
  if (!active || p.againstVersion === undefined || active.version !== p.againstVersion) {
    return { kind: 'refused', error: 'active_changed', reason: `the active strategy is ${active ? `v${active.version}` : 'none'}, not v${p.againstVersion ?? '?'}, the version ${p.comparedWith}` };
  }
  if (active.idea_guidance !== p.ideaGuidance) return { kind: 'refused', error: 'idea_changed', reason: 'the idea guidance differs from the active\'s (S4-R12: only the engineer guidance may change)' };
  await c.query(`update evolve_strategies set state = 'retired' where tenant_id = $1 and version = $2`, [tenant, active.version]);
  return { kind: 'ok', retired: active.version as number };
}

export type DecideResult =
  | { kind: 'ok'; state: 'active' | 'refused'; retired: number | null }
  | { kind: 'refused'; error: 'no_such_strategy' | 'not_candidate' | 'cooling_off' | 'active_changed' | 'idea_changed'; reason: string };

/**
 * Records the decision on a candidate, in the caller's transaction. `refused`: the candidate is refused with the reason. `active`: the old
 * active is retired and the candidate becomes active (retired first: the partial unique index is checked per statement). A promotion is
 * refused (nothing written) within 24 h of a rollback (S4-R7), when the active strategy now is not `againstVersion`, the version the bench
 * compared the candidate with (a rollback or another promotion came in between; S7-R8: the candidate's parent may be any version, so the
 * parent no longer decides), or when its idea guidance differs from the active's (S4-R12). `againstVersion` is required to promote.
 */
export async function decideStrategy(c: Tx, tenant: string, d: { version: number; state: 'active' | 'refused'; reason: string; bench: StrategyBench | null; againstVersion?: number; now: number }): Promise<DecideResult> {
  await lockStrategies(c, tenant);
  const cand = (await c.query(`select version, parent_version, idea_guidance, state from evolve_strategies where tenant_id = $1 and version = $2`, [tenant, d.version])).rows[0];
  if (!cand) return { kind: 'refused', error: 'no_such_strategy', reason: `no strategy version ${d.version}` };
  if (cand.state !== 'candidate') return { kind: 'refused', error: 'not_candidate', reason: `version ${d.version} is ${cand.state}, not a candidate` };
  const decide = (state: string) => c.query(`update evolve_strategies set state = $3, decided_at = now(), decision_reason = $4, bench = $5::jsonb where tenant_id = $1 and version = $2`,
    [tenant, d.version, state, d.reason, d.bench === null ? null : JSON.stringify(d.bench)]);
  if (d.state === 'refused') { await decide('refused'); return { kind: 'ok', state: 'refused', retired: null }; }
  const g = await retireForPromotion(c, tenant, { now: d.now, againstVersion: d.againstVersion, ideaGuidance: cand.idea_guidance, comparedWith: 'the bench compared the candidate with' });
  if (g.kind === 'refused') return g;
  await decide('active');
  return { kind: 'ok', state: 'active', retired: g.retired };
}

export type RejudgeWrite =
  | { kind: 'ok'; outcome: 'active' | 'refused'; retired: number | null; previous: { state: StrategyState; decisionReason: string | null } }
  | { kind: 'refused'; error: 'no_such_strategy' | 'not_in_pool' | 'not_rejudgeable' | 'already_rejudged' | 'cooling_off' | 'active_changed' | 'idea_changed'; reason: string };

/**
 * Step 8 (S8-R10, S8-R11): records the one re-judge of a pool member on a bench base, in the caller's transaction, under the strategies lock.
 * The member must have a row on `benchBase` that is in the pool (`not_in_pool`), not re-judged yet (`already_rejudged`: once per member per base),
 * and be `refused` or `retired` (`not_rejudgeable`; a seed that was active is `retired`). `active`: the same refusals as `decideStrategy`
 * (`cooling_off`, `active_changed`, `idea_changed`), then the old active is retired and the member becomes active with the re-judge's
 * `decided_at`, `decision_reason` and `bench`. A judged promotion, not a rollback: `last_rollback_at` is not written (no cooling-off starts).
 * `refused`: no strategy change. Both set the row's `rejudged_at` and `rejudge_reason` (the reason cut to 600 characters). A refusal writes
 * nothing. `previous` is the member's state and decision reason before the write (the caller audits them: a promotion overwrites the row's).
 */
export async function rejudgeStrategy(c: Tx, tenant: string, r: { version: number; benchBase: string; againstVersion: number; outcome: 'active' | 'refused'; reason: string; bench: StrategyBench; now: number }): Promise<RejudgeWrite> {
  await lockStrategies(c, tenant);
  const m = (await c.query(`select version, idea_guidance, state, decision_reason from evolve_strategies where tenant_id = $1 and version = $2`, [tenant, r.version])).rows[0];
  if (!m) return { kind: 'refused', error: 'no_such_strategy', reason: `no strategy version ${r.version}` };
  const row = (await c.query(`select in_pool, rejudged_at from evolve_population where tenant_id = $1 and bench_base = $2 and version = $3 for update`, [tenant, r.benchBase, r.version])).rows[0];
  if (!row || !row.in_pool) return { kind: 'refused', error: 'not_in_pool', reason: `version ${r.version} is not in the pool on bench base ${r.benchBase}` };
  if (row.rejudged_at) return { kind: 'refused', error: 'already_rejudged', reason: `version ${r.version} was re-judged on this bench base at ${iso(row.rejudged_at)} (once per member per base)` };
  if (m.state !== 'refused' && m.state !== 'retired') return { kind: 'refused', error: 'not_rejudgeable', reason: `version ${r.version} is ${m.state}; only a refused or retired member is re-judged` };
  const previous = { state: m.state as StrategyState, decisionReason: (m.decision_reason ?? null) as string | null };
  const reason = [...r.reason].slice(0, 600).join(''); // code points, as Postgres counts length()
  let retired: number | null = null;
  if (r.outcome === 'active') {
    const g = await retireForPromotion(c, tenant, { now: r.now, againstVersion: r.againstVersion, ideaGuidance: m.idea_guidance, comparedWith: 'the re-judge compared the member with' });
    if (g.kind === 'refused') return g;
    await c.query(`update evolve_strategies set state = 'active', decided_at = now(), decision_reason = $3, bench = $4::jsonb where tenant_id = $1 and version = $2`,
      [tenant, r.version, reason, JSON.stringify(r.bench)]);
    retired = g.retired;
  }
  await c.query(`update evolve_population set rejudged_at = now(), rejudge_reason = $4 where tenant_id = $1 and bench_base = $2 and version = $3`, [tenant, r.benchBase, r.version, reason]);
  return { kind: 'ok', outcome: r.outcome, retired, previous };
}

/** A self-improvement bench run (cycle, aa, seed; step 8: repeat, rejudge) started less than this long ago and still `running` blocks a rollback (an older one was left behind by a crash). */
export const BENCH_RUNNING_MAX_MS = 12 * 3_600_000;

export type ActivateResult = { kind: 'ok'; retired: number | null; strategy: StrategyDto } | { kind: 'unknown' | 'never_active' | 'already_active' | 'busy' };

/**
 * The rollback (S4-R17), in the caller's transaction: only to a version that was active before (`canActivate`). The current active is
 * retired and the target becomes active; `last_rollback_at` is set (it starts the 24 h cooling-off of promotions; settings' updated_by and
 * updated_at are left alone). `busy` while a self-improvement bench run (a cycle's, step 7's one-off `aa`/`seed`, step 8's `repeat`/`rejudge`, S8-R15, or step 13's `screen`, S13-R2) is
 * `running` (C9). The caller audits.
 */
export async function activateStrategy(c: Tx, tenant: string, version: number, by: { name: string }): Promise<ActivateResult> {
  await lockStrategies(c, tenant);
  const t = (await c.query(`select version, proposed_by, state from evolve_strategies where tenant_id = $1 and version = $2`, [tenant, version])).rows[0];
  if (!t) return { kind: 'unknown' };
  if (t.state === 'active') return { kind: 'already_active' };
  if (!canActivate(t)) return { kind: 'never_active' };
  const busy = (await c.query(`select 1 from evolve_bench_runs where tenant_id = $1 and purpose in ('cycle', 'aa', 'seed', 'repeat', 'rejudge', 'screen') and state = 'running' and started_at > now() - make_interval(secs => $2) limit 1`,
    [tenant, BENCH_RUNNING_MAX_MS / 1000])).rowCount;
  if (busy) return { kind: 'busy' };
  const old = (await c.query(`update evolve_strategies set state = 'retired' where tenant_id = $1 and state = 'active' returning version`, [tenant])).rows[0];
  await c.query(`update evolve_strategies set state = 'active', decided_at = now(), decision_reason = $3 where tenant_id = $1 and version = $2`,
    [tenant, version, `rolled back to this version by ${by.name}`.slice(0, 600)]);
  await c.query(`insert into evolve_settings (tenant_id, last_rollback_at) values ($1, now()) on conflict (tenant_id) do update set last_rollback_at = excluded.last_rollback_at`, [tenant]);
  return { kind: 'ok', retired: (old?.version as number | undefined) ?? null, strategy: (await readStrategy(c, tenant, version))! };
}

// ---- bench runs

const RUN_COLS = 'id, strategy_version, split, bench_base, state, purpose, solved, total, engineer_seconds, started_at, ended_at';
function resultDto(r: Record<string, any>): BenchResultDto {
  return { taskId: r.task_id, solved: r.solved, failedStep: r.failed_step ?? null, engineerSeconds: r.engineer_seconds, filesChanged: r.files_changed };
}
function runDto(r: Record<string, any>, results: BenchResultDto[] | null): BenchRunDto {
  return {
    id: r.id, strategyVersion: r.strategy_version, split: r.split as BenchSplit, benchBase: String(r.bench_base), state: r.state as BenchRunState, purpose: r.purpose as BenchPurpose,
    solved: r.solved, total: r.total, engineerSeconds: r.engineer_seconds, startedAt: iso(r.started_at), endedAt: r.ended_at ? iso(r.ended_at) : null, results,
  };
}
async function resultsOf(db: Q, tenant: string, runIds: string[]): Promise<Map<string, BenchResultDto[]>> {
  const out = new Map<string, BenchResultDto[]>();
  if (!runIds.length) return out;
  const rows = (await db.query(`select run_id, task_id, solved, failed_step, engineer_seconds, files_changed from evolve_bench_results
    where tenant_id = $1 and run_id = any($2::text[]) order by run_id, task_id`, [tenant, runIds])).rows;
  for (const r of rows) { const l = out.get(r.run_id) ?? []; l.push(resultDto(r)); out.set(r.run_id, l); }
  return out;
}

/** The latest `limit` runs, newest first. Per-task results for train runs only, and not for a screening run; a holdout run shows its aggregates only (§6.5, C9). */
export async function listBenchRuns(db: Q, tenant: string, limit = 30): Promise<BenchRunDto[]> {
  const runs = (await db.query(`select ${RUN_COLS} from evolve_bench_runs where tenant_id = $1 order by started_at desc, id desc limit $2`, [tenant, limit])).rows;
  const withResults = (r: Record<string, any>) => r.split === 'train' && r.purpose !== 'screen';
  const res = await resultsOf(db, tenant, runs.filter(withResults).map((r) => r.id));
  return runs.map((r) => runDto(r, withResults(r) ? res.get(r.id) ?? [] : null));
}

/**
 * Step 15 (S15-R2): `step` stamps the run in the same insert (step number, the step's highest rules hash, batch A or B); the DB trigger of 0075
 * refuses a hash that is not the step's highest rules version, so a wrong stamp throws P0001 and writes nothing. Without `step` the insert is
 * exactly the step 14 one (the three columns stay null).
 */
export async function startBenchRun(c: Tx, tenant: string, b: { id: string; strategyVersion: number; split: BenchSplit; benchBase: string; purpose: BenchPurpose;
  step?: { number: number; rulesSha256: string; batch: 'A' | 'B' } }): Promise<'ok' | 'exists' | 'no_strategy'> {
  if (!(await c.query('select 1 from evolve_strategies where tenant_id = $1 and version = $2', [tenant, b.strategyVersion])).rowCount) return 'no_strategy';
  const r = b.step
    ? await c.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, purpose, step_number, rules_sha256, step_batch)
        values ($1, $2, $3, $4, $5, 'running', $6, $7, $8, $9) on conflict (id) do nothing`,
      [tenant, b.id, b.strategyVersion, b.split, b.benchBase, b.purpose, b.step.number, b.step.rulesSha256, b.step.batch])
    : await c.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, purpose) values ($1, $2, $3, $4, $5, 'running', $6)
        on conflict (id) do nothing`, [tenant, b.id, b.strategyVersion, b.split, b.benchBase, b.purpose]);
  return r.rowCount === 1 ? 'ok' : 'exists';
}

/** The run's state, locked; null when the tenant has no such run. */
async function lockRun(c: Tx, tenant: string, id: string): Promise<string | null> {
  return ((await c.query('select state from evolve_bench_runs where tenant_id = $1 and id = $2 for update', [tenant, id])).rows[0]?.state as string | undefined) ?? null;
}

/** One task's result (a repeated task id replaces the earlier one); only on a running run. */
export async function recordBenchResult(c: Tx, tenant: string, b: { runId: string; taskId: string; solved: boolean; failedStep: string | null; engineerSeconds: number; filesChanged: number }): Promise<'ok' | 'no_run' | 'not_running'> {
  const st = await lockRun(c, tenant, b.runId);
  if (st === null) return 'no_run';
  if (st !== 'running') return 'not_running';
  await c.query(`insert into evolve_bench_results (tenant_id, run_id, task_id, solved, failed_step, engineer_seconds, files_changed) values ($1, $2, $3, $4, $5, $6, $7)
    on conflict (run_id, task_id) do update set solved = excluded.solved, failed_step = excluded.failed_step, engineer_seconds = excluded.engineer_seconds, files_changed = excluded.files_changed`,
  [tenant, b.runId, b.taskId, b.solved, b.failedStep, b.engineerSeconds, b.filesChanged]);
  return 'ok';
}

/** Ends a running run (done, stopped or error) with its aggregates. */
export async function endBenchRun(c: Tx, tenant: string, b: { runId: string; state: Exclude<BenchRunState, 'running'>; solved: number; total: number; engineerSeconds: number }): Promise<'ok' | 'no_run' | 'not_running'> {
  const st = await lockRun(c, tenant, b.runId);
  if (st === null) return 'no_run';
  if (st !== 'running') return 'not_running';
  await c.query(`update evolve_bench_runs set state = $3, solved = $4, total = $5, engineer_seconds = $6, ended_at = now() where tenant_id = $1 and id = $2`,
    [tenant, b.runId, b.state, b.solved, b.total, b.engineerSeconds]);
  return 'ok';
}

/**
 * The newest `done` run of this version, split and bench base that ended within `maxAgeDays`, of a full-set purpose only (S8-R15: a `repeat` or
 * `rejudge` run covers a task subset; the list is FULL_SET_PURPOSES of the contracts, written out here since only types come from there).
 * Per-task results for a train run only; a holdout run gets `results: null` (C9, anti-gaming).
 */
export async function cachedBenchRun(db: Q, tenant: string, q: { strategyVersion: number; split: BenchSplit; benchBase: string; maxAgeDays: number; now: number }): Promise<BenchRunDto | null> {
  const r = (await db.query(`select ${RUN_COLS} from evolve_bench_runs where tenant_id = $1 and strategy_version = $2 and split = $3 and bench_base = $4 and state = 'done'
      and purpose in ('cycle', 'manual', 'aa', 'seed') and ended_at > $5::timestamptz order by ended_at desc, id desc limit 1`,
  [tenant, q.strategyVersion, q.split, q.benchBase, new Date(q.now - q.maxAgeDays * 86_400_000).toISOString()])).rows[0];
  if (!r) return null;
  return runDto(r, r.split === 'train' ? (await resultsOf(db, tenant, [r.id])).get(r.id) ?? [] : null);
}

/** Step 7 (S7-R10): the most `bench-results` answers. */
export const BENCH_RESULTS_MAX = 20;

/**
 * Step 7 (S7-R10): every `done` or `raced-out` train run of this version on this bench base, whatever its age, newest first, at most 20, each with
 * its per-task results (train only). The runner computes descriptors from it; nothing here reaches a model.
 */
export async function benchResultRuns(db: Q, tenant: string, q: { strategyVersion: number; benchBase: string }): Promise<BenchRunDto[]> {
  const runs = (await db.query(`select ${RUN_COLS} from evolve_bench_runs where tenant_id = $1 and strategy_version = $2 and bench_base = $3 and split = 'train' and state in ('done', 'raced-out')
      order by started_at desc, id desc limit $4`, [tenant, q.strategyVersion, q.benchBase, BENCH_RESULTS_MAX])).rows;
  const res = await resultsOf(db, tenant, runs.map((r) => r.id));
  return runs.map((r) => runDto(r, res.get(r.id) ?? []));
}

/**
 * Step 7 (S7-R17): the engineer time the budgets count. `weekSeconds`: runs started in the last 7 days (all bases) that are `cycle`, `manual` or
 * (step 8) `repeat`, `rejudge` in any state, or `aa`/`seed` and not `done` (a stopped or failed one-off run counts toward the week). `oneOffSeconds`:
 * `aa` and `seed` runs that are `done` on this base, all time. Step 8 (S8-R11): `rejudgeSeconds`: `rejudge` runs on this base, any state, all time
 * (the re-judge cap; they count toward the week too). Step 13 (S13-R2): a `screen` run counts toward none of the three (screening has its own
 * idle-tick gate and cap in the runner, never the weekly budget).
 */
export async function benchUsage(db: Q, tenant: string, q: { benchBase: string; now: number }): Promise<{ weekSeconds: number; oneOffSeconds: number; rejudgeSeconds: number }> {
  const r = (await db.query(`select
      coalesce(sum(engineer_seconds) filter (where started_at > $2::timestamptz and (purpose in ('cycle', 'manual', 'repeat', 'rejudge') or (purpose in ('aa', 'seed') and state <> 'done'))), 0)::int as week,
      coalesce(sum(engineer_seconds) filter (where purpose in ('aa', 'seed') and state = 'done' and bench_base = $3), 0)::int as one_off,
      coalesce(sum(engineer_seconds) filter (where purpose = 'rejudge' and bench_base = $3), 0)::int as rejudge
    from evolve_bench_runs where tenant_id = $1`, [tenant, new Date(q.now - 7 * 86_400_000).toISOString(), q.benchBase])).rows[0];
  return { weekSeconds: r.week as number, oneOffSeconds: r.one_off as number, rejudgeSeconds: r.rejudge as number };
}

/**
 * Step 13 (S13-R2): per-task counts over the train runs of this base and purpose that ended `done` or `stopped` (an `error` or `running` run
 * contributes none), ordered by task id: how often each task was solved (`solved`) out of how many runs had a result for it (`of`). `seconds`:
 * the engineer seconds of every run of this base and purpose in any state (what screening has spent). Aggregates only.
 *
 * Step 15 (S15-R4, R10): with `step`, the counts take only the runs of this base and purpose stamped with that step number and batch, plus (batch A
 * only, when `includeUnstamped`) the unstamped `screen` runs on the base (batch A counts step 14's earlier screening; the CLI refuses it for batch B).
 * Step 16 (S16-R6, R10 items 9 and 10): those unstamped runs count only if they started before the step's freeze (the first rules version's `frozen_at`; a
 * step without one counts none), and the step 13 form (no `step`) leaves the stamped runs out, their seconds too: a step's runs belong to its own caps.
 * Each run stamped with the step counts as the greater of its own engineer seconds (written by bench-end) and the sum of its per-task results' (fix
 * round 1, C1: a run a restart cut off keeps 0 on the run row, its task rows carry what it spent). `seconds` sums every run stamped with the step (any
 * base, batch or state: the total cap) and `secondsToday` those started in the UTC day of `now` (the daily cap: a run counts to the day it started,
 * even when it ends after 00:00 UTC). `running` lists the step's stamped runs still `running` (their id, start, seconds as above, solved and result
 * counts; no task id), so the runner can count a run a restart left as its full budget and end it. Without `step` the query and the answer are step 13's.
 */
export async function benchTaskCounts(db: Q, tenant: string, q: { benchBase: string; purpose: BenchPurpose; step?: { number: number; batch: 'A' | 'B'; includeUnstamped: boolean } },
  now: number = Date.now()): Promise<{ tasks: { taskId: string; solved: number; of: number }[]; seconds: number; secondsToday?: number;
    running?: { id: string; startedAt: string; seconds: number; solved: number; total: number }[] }> {
  if (q.step) {
    const st = q.step;
    const tasks = (await db.query(`select r.task_id, count(*) filter (where r.solved)::int as solved, count(*)::int as of
        from evolve_bench_results r join evolve_bench_runs b on b.tenant_id = r.tenant_id and b.id = r.run_id
       where b.tenant_id = $1 and b.bench_base = $2 and b.split = 'train' and b.state in ('done', 'stopped')
         and ((b.purpose = $3 and b.step_number = $4 and b.step_batch = $5)
           or ($5 = 'A' and $6::boolean and b.purpose = 'screen' and b.step_number is null
               and b.started_at < (select f.frozen_at from evolve_step_rules f where f.tenant_id = b.tenant_id and f.step_number = $4 and f.version = 1)))
       group by r.task_id order by r.task_id`, [tenant, q.benchBase, q.purpose, st.number, st.batch, st.includeUnstamped])).rows;
    const day = new Date(now); day.setUTCHours(0, 0, 0, 0);
    const next = new Date(day.getTime() + 86_400_000);
    const runs = (await db.query(`select b.id, b.state, b.started_at,
          greatest(b.engineer_seconds, coalesce((select sum(r.engineer_seconds) from evolve_bench_results r where r.tenant_id = b.tenant_id and r.run_id = b.id), 0))::int as secs,
          (select count(*) filter (where r.solved) from evolve_bench_results r where r.tenant_id = b.tenant_id and r.run_id = b.id)::int as solved,
          (select count(*) from evolve_bench_results r where r.tenant_id = b.tenant_id and r.run_id = b.id)::int as total
        from evolve_bench_runs b where b.tenant_id = $1 and b.step_number = $2 order by b.started_at, b.id`, [tenant, st.number])).rows;
    const t0 = day.getTime(), t1 = next.getTime();
    let seconds = 0, secondsToday = 0;
    const running: { id: string; startedAt: string; seconds: number; solved: number; total: number }[] = [];
    for (const r of runs) {
      const at = new Date(r.started_at as string).getTime();
      seconds += r.secs as number;
      if (at >= t0 && at < t1) secondsToday += r.secs as number;
      if (r.state === 'running') running.push({ id: String(r.id), startedAt: new Date(at).toISOString(), seconds: r.secs as number, solved: r.solved as number, total: r.total as number });
    }
    return { tasks: tasks.map((r) => ({ taskId: String(r.task_id), solved: r.solved as number, of: r.of as number })), seconds, secondsToday, running };
  }
  const tasks = (await db.query(`select r.task_id, count(*) filter (where r.solved)::int as solved, count(*)::int as of
      from evolve_bench_results r join evolve_bench_runs b on b.tenant_id = r.tenant_id and b.id = r.run_id
     where b.tenant_id = $1 and b.bench_base = $2 and b.purpose = $3 and b.split = 'train' and b.state in ('done', 'stopped') and b.step_number is null
     group by r.task_id order by r.task_id`, [tenant, q.benchBase, q.purpose])).rows;
  const seconds = (await db.query(`select coalesce(sum(engineer_seconds), 0)::int as s from evolve_bench_runs where tenant_id = $1 and bench_base = $2 and purpose = $3 and step_number is null`,
    [tenant, q.benchBase, q.purpose])).rows[0].s as number;
  return { tasks: tasks.map((r) => ({ taskId: String(r.task_id), solved: r.solved as number, of: r.of as number })), seconds };
}

/** Runs of this purpose started since UTC midnight of `now` (whatever their state). */
export async function benchRunsToday(db: Q, tenant: string, purpose: BenchPurpose, now: number): Promise<number> {
  const d = new Date(now); d.setUTCHours(0, 0, 0, 0);
  return (await db.query('select count(*)::int as n from evolve_bench_runs where tenant_id = $1 and purpose = $2 and started_at >= $3::timestamptz', [tenant, purpose, d.toISOString()])).rows[0].n as number;
}

// ---- the proposer's evidence (S4-R10)

/** Whose timeline lines are not feedback: the engineer's own and the runner's claim lines (evolve/runner/config.ts AGENTS, the CLI's ACTOR). */
export const EVIDENCE_NOT_FEEDBACK = ['web-dev-01', 'axion-evolve'];
export const EVIDENCE_CAPS = { feedbackLines: 6, feedbackChars: 500, title: 120, reason: 300 } as const;

export interface EvidenceMission {
  id: string; title: string; origin: string; status: string; state: string | null;
  attempts: number; failedStep: string | null; guardReason: string | null;
  /** step 6: the outcome check's verdict on the mission's change (`evolve.outcome.verdict`), or null (none, or a malformed record) */
  outcome: EvolveVerdict | null;
  /** the end states of this mission's earlier changes (a re-claim), oldest first */
  earlier: string[];
  /** the newest timeline lines of the reviewer, the gates, the proof check and the Guard (not the engineer's), oldest first, each clipped */
  feedback: { by: string; text: string }[];
  createdAt: string;
}

/**
 * The outcomes of the improve missions created after `since` and not in `exclude` (S4-R10: no task-set mission, nothing before the bench base),
 * and never an injected demo run (step 4.1 F1: `evolve.injected`, on the current change or an earlier one in `evolve.history`), newest first, at most `limit`. Only missions the runner has claimed (they have an evolve record). No member data. The title can hold the
 * start of an owner's request (an owner mission's title is cut from its text). Nothing here is redacted, the title included: text is only
 * clipped, and the runner redacts the whole output before any prompt sees it (C2).
 */
export async function strategyEvidence(db: Q, tenant: string, q: { since: string; exclude: string[]; limit: number }): Promise<EvidenceMission[]> {
  const C = EVIDENCE_CAPS;
  const rows = (await db.query(`select m.id, left(r.title, ${C.title}) as title, coalesce(m.presentation->>'origin', 'owner') as origin, m.status, m.created_at,
        m.presentation->'evolve'->>'state' as state, m.presentation->'evolve'->>'attempt' as attempt,
        m.presentation->'evolve'->'outcome'->>'verdict' as outcome_verdict,
        left(m.presentation->'evolve'->'guard'->>'failedStep', 80) as failed_step, left(m.presentation->'evolve'->'guard'->>'reason', ${C.reason}) as guard_reason,
        (select coalesce(jsonb_agg(h->>'state' order by o) filter (where jsonb_typeof(h) = 'object' and h->>'state' is not null), '[]'::jsonb) from jsonb_array_elements(case when jsonb_typeof(m.presentation->'evolve'->'history') = 'array'
            then m.presentation->'evolve'->'history' else '[]'::jsonb end) with ordinality as x(h, o)) as earlier,
        (select coalesce(jsonb_agg(jsonb_build_object('by', left(y.e->>'by', 40), 'text', left(y.e->>'text', ${C.feedbackChars})) order by y.o), '[]'::jsonb)
           from (select e, o from jsonb_array_elements(case when jsonb_typeof(m.presentation->'staffing'->'log') = 'array' then m.presentation->'staffing'->'log' else '[]'::jsonb end)
                   with ordinality as x(e, o)
                  where jsonb_typeof(e) = 'object' and coalesce(e->>'by', '') <> all($3::text[]) and e ? 'text'
                  order by o desc limit ${C.feedbackLines}) y) as feedback
      from missions m join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
     where m.tenant_id = $1 and m.deleted_at is null and r.kind = 'improve' and m.presentation ? 'evolve'
       and m.created_at > $2::timestamptz and not (m.id = any($4::text[]))
       and coalesce(m.presentation->'evolve'->'injected', 'false'::jsonb) <> 'true'::jsonb
       and not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(m.presentation->'evolve'->'history') = 'array'
             then m.presentation->'evolve'->'history' else '[]'::jsonb end) as hx(h)
           where jsonb_typeof(h) = 'object' and h->'injected' = 'true'::jsonb)
     order by m.created_at desc, m.id desc limit $5`, [tenant, q.since, EVIDENCE_NOT_FEEDBACK, q.exclude, q.limit])).rows;
  return rows.map((m) => ({
    id: m.id, title: m.title, origin: m.origin, status: m.status, state: m.state ?? null, attempts: Number(m.attempt ?? 0) || 0,
    failedStep: m.failed_step ?? null, guardReason: m.guard_reason ?? null,
    outcome: OUTCOME_VERDICTS.includes(m.outcome_verdict) ? (m.outcome_verdict as EvolveVerdict) : null, earlier: (m.earlier as unknown[]).map((x) => String(x)),
    feedback: m.feedback as { by: string; text: string }[], createdAt: iso(m.created_at),
  }));
}

// ---- step 7: the population of strategies (evolve_population, evolve_selections, evolve_bench_margins; migration 0070)

const MEMBER_COLS = 'version, in_pool, joined_at, left_at, left_reason, fitness, novelty, train_solved, train_total, engineer_seconds, runs, mean_solved, rejudged_at, rejudge_reason';
function memberDto(r: Record<string, any>): PopulationMemberDto {
  return {
    version: r.version, inPool: r.in_pool, joinedAt: iso(r.joined_at), leftAt: r.left_at ? iso(r.left_at) : null, leftReason: r.left_reason ?? null,
    fitness: r.fitness ?? null, novelty: r.novelty ?? null, trainSolved: r.train_solved ?? null, trainTotal: r.train_total ?? null, engineerSeconds: r.engineer_seconds,
    runs: r.runs ?? null, meanSolved: r.mean_solved ?? null, rejudgedAt: r.rejudged_at ? iso(r.rejudged_at) : null, rejudgeReason: r.rejudge_reason ?? null,
  };
}

/** The rows of one bench base, by version. Aggregates only: no per-task data is stored (anti-gaming). */
export async function listPopulation(db: Q, tenant: string, benchBase: string): Promise<PopulationMemberDto[]> {
  return (await db.query(`select ${MEMBER_COLS} from evolve_population where tenant_id = $1 and bench_base = $2 order by version`, [tenant, benchBase])).rows.map(memberDto);
}

export interface PopulationSet {
  benchBase: string; version: number; inPool: boolean; reason: string;
  fitness?: number; novelty?: number; trainSolved?: number; trainTotal?: number; engineerSeconds?: number;
  /** step 8: the train runs behind meanSolved, and the mean solved count over them */
  runs?: number; meanSolved?: number;
}

/**
 * Upsert of one strategy's row on one bench base, in the caller's transaction. Joining sets `in_pool` and clears the leave marks (the joined time
 * is kept while the member stays in the pool, and starts again when it re-joins); leaving sets `left_at` and `left_reason` (`reason`, cut to 300).
 * A number that is not given keeps its stored value. The active strategy can never leave (`active_stays`: checked under the strategies lock, so a
 * promotion cannot slip in between).
 */
export async function setPopulationMember(c: Tx, tenant: string, p: PopulationSet): Promise<'ok' | 'active_stays' | 'no_such_strategy'> {
  await lockStrategies(c, tenant);
  const st = (await c.query('select state from evolve_strategies where tenant_id = $1 and version = $2', [tenant, p.version])).rows[0];
  if (!st) return 'no_such_strategy';
  if (!p.inPool && st.state === 'active') return 'active_stays';
  await c.query(`insert into evolve_population (tenant_id, bench_base, version, in_pool, left_at, left_reason, fitness, novelty, train_solved, train_total, engineer_seconds, runs, mean_solved)
    values ($1, $2, $3, $4, case when $4 then null else now() end, case when $4 then null else $5::text end, $6, $7, $8, $9, coalesce($10, 0), $11, $12)
    on conflict (tenant_id, bench_base, version) do update set
      in_pool = excluded.in_pool,
      joined_at = case when excluded.in_pool and not evolve_population.in_pool then now() else evolve_population.joined_at end,
      left_at = case when excluded.in_pool then null else coalesce(evolve_population.left_at, now()) end,
      left_reason = case when excluded.in_pool then null else excluded.left_reason end,
      fitness = coalesce(excluded.fitness, evolve_population.fitness), novelty = coalesce(excluded.novelty, evolve_population.novelty),
      train_solved = coalesce(excluded.train_solved, evolve_population.train_solved), train_total = coalesce(excluded.train_total, evolve_population.train_total),
      engineer_seconds = coalesce($10, evolve_population.engineer_seconds),
      runs = coalesce(excluded.runs, evolve_population.runs), mean_solved = coalesce(excluded.mean_solved, evolve_population.mean_solved)`,
  [tenant, p.benchBase, p.version, p.inPool, p.reason.slice(0, 300), p.fitness ?? null, p.novelty ?? null, p.trainSolved ?? null, p.trainTotal ?? null, p.engineerSeconds ?? null,
    p.runs ?? null, p.meanSolved ?? null]);
  return 'ok';
}

export interface SelectionIn { id: string; benchBase: string; cycleId: string; seed: string; weights: SelectionWeightDto[]; chosenVersion: number; neighbours: number[] }

/** One parent draw. The same id again changes nothing (a retry); `no_such_strategy` when the chosen version does not exist. */
export async function recordSelection(c: Tx, tenant: string, s: SelectionIn): Promise<'ok' | 'no_such_strategy'> {
  if (!(await c.query('select 1 from evolve_strategies where tenant_id = $1 and version = $2', [tenant, s.chosenVersion])).rowCount) return 'no_such_strategy';
  await c.query(`insert into evolve_selections (tenant_id, id, bench_base, cycle_id, seed, weights, chosen_version, neighbours) values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::int[])
    on conflict (tenant_id, id) do nothing`, [tenant, s.id, s.benchBase, s.cycleId, s.seed, JSON.stringify(s.weights), s.chosenVersion, s.neighbours]);
  return 'ok';
}

/** The newest `limit` draws, newest first. The weights are read field by field (a malformed stored value reads as none). */
export async function listSelections(db: Q, tenant: string, limit: number): Promise<SelectionDto[]> {
  const rows = (await db.query(`select id, at, bench_base, cycle_id, seed, weights, chosen_version, neighbours from evolve_selections where tenant_id = $1 order by at desc, id desc limit $2`, [tenant, limit])).rows;
  return rows.map((r) => ({
    id: r.id, at: iso(r.at), benchBase: String(r.bench_base), cycleId: r.cycle_id, seed: r.seed,
    weights: (Array.isArray(r.weights) ? r.weights : []).map((w: Record<string, any>) => ({ version: Number(w.version), fitness: typeof w.fitness === 'number' ? w.fitness : null, novelty: Number(w.novelty), weight: Number(w.weight) })),
    chosenVersion: r.chosen_version, neighbours: r.neighbours as number[],
  }));
}

/** The promotion margin M of a bench base and the A/A flips behind it; null and 0 while not set. */
export async function readMargin(db: Q, tenant: string, benchBase: string): Promise<{ margin: number | null; flips: number }> {
  const r = (await db.query('select margin, flips from evolve_bench_margins where tenant_id = $1 and bench_base = $2', [tenant, benchBase])).rows[0];
  return r ? { margin: r.margin as number, flips: r.flips as number } : { margin: null, flips: 0 };
}

/**
 * Raise-only (S7-R13): the stored margin and flips become the greater of the stored and the given value (a lower value is ignored); with nothing
 * given it only reads. A row is created by the first raise (margin = raiseTo, else the minimum 2). The caller validates the range (2..4).
 */
export async function raiseMargin(c: Tx, tenant: string, benchBase: string, r: { raiseTo?: number; flips?: number }): Promise<{ margin: number | null; flips: number }> {
  if (r.raiseTo === undefined && r.flips === undefined) return readMargin(c, tenant, benchBase);
  const row = (await c.query(`insert into evolve_bench_margins (tenant_id, bench_base, margin, flips) values ($1, $2, coalesce($3, 2), coalesce($4, 0))
    on conflict (tenant_id, bench_base) do update set margin = greatest(evolve_bench_margins.margin, coalesce($3, evolve_bench_margins.margin)),
      flips = greatest(evolve_bench_margins.flips, coalesce($4, evolve_bench_margins.flips)), updated_at = now()
    returning margin, flips`, [tenant, benchBase, r.raiseTo ?? null, r.flips ?? null])).rows[0];
  return { margin: row.margin as number, flips: row.flips as number };
}

/**
 * The newest bench run's base (GET /evolve/population shows that base), or null when no bench run exists. Step 13 (S13-R2): a `screen` run is
 * left out, so screening the reserve never changes the base the population page shows (null when only `screen` runs exist).
 */
export async function currentBenchBase(db: Q, tenant: string): Promise<string | null> {
  const r = (await db.query(`select bench_base from evolve_bench_runs where tenant_id = $1 and purpose <> 'screen' order by started_at desc, id desc limit 1`, [tenant])).rows[0];
  return r ? String(r.bench_base) : null;
}

/** Every version with its parent and state, oldest first (the lineage tree). */
export async function lineage(db: Q, tenant: string): Promise<{ version: number; parent: number | null; state: StrategyState }[]> {
  return (await db.query('select version, parent_version, state from evolve_strategies where tenant_id = $1 order by version', [tenant])).rows
    .map((r) => ({ version: r.version as number, parent: (r.parent_version ?? null) as number | null, state: r.state as StrategyState }));
}

/**
 * Counts per recorded strategy version (display only): `built` = the improve missions whose change went live under it (`evolve_changes.strategy_version`,
 * the version of the runner's claim line; a rejected or rolled-back change is not counted), and, among them, the step 6 outcome check's verdict `kept`
 * or `reverted`. The verdict belongs to the mission's live change (the row whose commit is the mission's current commit, as `outcomeOf` reads it), so
 * an earlier live change of a re-claimed mission holds none. An injected demo run (step 4.1 F1) and a mission that was deleted are not counted.
 */
export async function liveByVersion(db: Q, tenant: string): Promise<{ version: number; built: number; kept: number; reverted: number }[]> {
  const rows = (await db.query(`select c.strategy_version as version, c.mission_id, c.commit, c.outcome, m.presentation->'evolve'->>'commit' as m_commit, m.presentation->'evolve'->'outcome' as m_outcome
      from evolve_changes c
      join missions m on m.id = c.mission_id and m.tenant_id = c.tenant_id and m.deleted_at is null
      join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision and r.kind = 'improve'
     where c.tenant_id = $1 and c.strategy_version is not null and c.outcome = 'live' and coalesce(m.presentation->'evolve'->'injected', 'false'::jsonb) <> 'true'::jsonb`, [tenant])).rows;
  const by = new Map<number, { missions: Set<string>; kept: Set<string>; reverted: Set<string> }>();
  for (const r of rows) {
    const e = by.get(r.version) ?? { missions: new Set<string>(), kept: new Set<string>(), reverted: new Set<string>() };
    by.set(r.version, e);
    e.missions.add(r.mission_id);
    const verdict = r.m_commit && r.commit === r.m_commit && r.outcome === 'live' ? readOutcome(r.m_outcome)?.verdict : undefined;
    if (verdict === 'kept') e.kept.add(r.mission_id);
    if (verdict === 'reverted') e.reverted.add(r.mission_id);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([version, e]) => ({ version, built: e.missions.size, kept: e.kept.size, reverted: e.reverted.size }));
}
