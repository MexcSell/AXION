import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { requireAdmin, type Ctx } from '../auth/session.ts';
import { parse } from '../auth/routes.ts';
import { ApiError, badRequest, notFound } from '../errors.ts';
import { tx, type Db, type Tx } from '../db.ts';
import { audit } from '../audit.ts';
import {
  parseStepRules, parseStepRequest, parseStepSummary, parseCodePins, canonicalJson, StepInputError, STEP_TEXT_LIMITS, STEP_GOLIVE_CHECKS, STEP_EVENT_FNS, STEP_ACTORS,
  STEP_OPEN_REQUESTS_MAX, STEP_PENDING_TITLE, STEP_REQUEST_INVALID, STEP_RULES_INVALID, STEP_PHASES, STEP_PLAN_MARKS, STEP_WAITING_ON, STEP_ATTEMPTS, withoutPin,
  type StepDto, type StepEventDto, type StepRequestDto, type StepGoliveDto, type StepRules2, type AnyStepRules, type StepRequestParams, type StepSummary, type StepEventFn, type StepActor,
  type StepPhase, type StepPhaseDto, type StepWaitingOn, type StepPlanMark,
} from '../../../shared/contracts/src/evolve-steps.ts';

/**
 * Evolution step 15 (S15-R1..R3): the store and the admin API of the step tables (migration 0075). Administrators only (a member gets 403
 * on every route); the freeze also needs the owner, the first approved administrator (`requireFirstAdmin`, the same query as the mission
 * CLI's `firstAdmin`, here so the server needs no CLI import).
 *  GET  /evolve/steps                StepDto[], newest first (at most 50)
 *  GET  /evolve/steps/:n             StepDto (404 unknown)
 *  PUT  /evolve/steps/:n             {title, goal, designMd, rules?}: creates or edits a draft (409 once frozen, closed or abandoned); stores the design
 *                                    `pending-scrub` (the runner scrubs and publishes it, S15-R3) and the rules (schema 2, draft form) as `draft_rules`
 *                                    (S16-R2); audited evolve.step.draft
 *  POST /evolve/steps/:n/freeze      {} or {rules}: the owner only (403 otherwise). Files an F1 request (ruling R6 of step 15) with the draft's rules,
 *                                    or with `rules` when given (an amendment): the site cannot compute the code pins, so the runner claims it,
 *                                    resolves the pool and the pins and freezes through the CLI (`freezeRules`, by the requesting owner). 400 without
 *                                    rules; 409 while the design waits for the scrub, on a closed or abandoned step, once a bench run carries the step
 *                                    or the pool is pinned (the rules are final), on rules equal to the current version, or with STEP_OPEN_REQUESTS_MAX
 *                                    open requests; audited evolve.step.freeze
 *  POST /evolve/steps/:n/retry       {phase}: the owner only. A failed phase with fewer than STEP_ATTEMPTS.max attempts gets its request at attempt + 1,
 *                                    built from the frozen rules' plan (F2, plan, F3 select or F6 result); audited evolve.step.retry (S16-R1, R2)
 *  POST /evolve/steps/:n/stop        {}: the owner only. Files `stop` while the build phase runs (S16-R4); audited evolve.step.stop
 *  POST /evolve/steps/:n/close       {outcome: 'closed' | 'abandoned'}: the owner only (`endStep`); audited evolve.step.close (S16-R2)
 *  POST /evolve/steps/:n/requests    a StepRequestParams of F3..F6 (the allow-list, 400 otherwise, nothing stored; F1 only through the
 *                                    freeze; F2, `plan`, `stop`, F3's select form and F6 with a phase are the plan's and the owner's routes above);
 *                                    409 on a closed or abandoned step or with STEP_OPEN_REQUESTS_MAX open requests; audited evolve.step.request
 * Every write answers the step as it is after the write. No route sets `golive` (CLI only, S15-R7) or writes a bench run, and no stored value
 * reaches a shell, a ref name or a path: requests are a function name plus typed parameters with ranges.
 * Error texts are fixed: they never quote the input (anti-gaming).
 * Protected (evolve/protected.txt: server/src/evolve-loop/**).
 */
type Q = Db | Tx;
const iso = (v: unknown): string => new Date(v as string).toISOString();
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** The rules hash (S15-R2): sha256 of the canonical JSON. */
export const rulesSha256 = (r: AnyStepRules): string => sha256(canonicalJson(r));
const isIn = <T extends string>(list: readonly T[], x: unknown): x is T => typeof x === 'string' && (list as readonly string[]).includes(x);
/**
 * Two rules are the same for the freeze when their hashes are equal, or when both are schema 2 and differ in the pool's pin fields only: the
 * runner fills a reserve pool's two fields in at the freeze, and pins a build pool after the build (S16-R2, R3), so a draft never hashes equal.
 */
function sameRules(a: AnyStepRules, b: AnyStepRules): boolean {
  if (a.schema === 2 && b.schema === 2) return canonicalJson(withoutPin(a)) === canonicalJson(withoutPin(b));
  return rulesSha256(a) === rulesSha256(b);
}
/** A stored draft's rules, re-checked on the way out (the draft form, schema 2); anything else reads as none. */
function draftOf(x: unknown): StepRules2 | null {
  if (x === null || x === undefined) return null;
  try { const r = parseStepRules(x, 'draft'); return r.schema === 2 ? r : null; } catch { return null; }
}

// ---- the owner check

/** The first approved administrator of the tenant (oldest account): the owner. The same query as the mission CLI's `firstAdmin`. */
export async function firstAdmin(db: Q, tenant: string): Promise<{ id: string; name: string } | null> {
  const u = (await db.query(`select id, name from users where tenant_id=$1 and role='admin' and status='approved' order by created_at, id limit 1`, [tenant])).rows[0];
  return u ? { id: u.id as string, name: u.name as string } : null;
}

/** requireAdmin, and the caller must be the owner (the first approved administrator); 403 otherwise. */
export async function requireFirstAdmin(req: FastifyRequest): Promise<Ctx> {
  const ctx = await requireAdmin(req);
  const owner = await firstAdmin(req.server.db, ctx.tenantId);
  if (!owner || owner.id !== ctx.user.id) throw new ApiError('FORBIDDEN', 403, 'Only the owner (the first administrator) can do this.');
  return ctx;
}

// ---- reads

interface StepRow { number: number; title: string; goal: string; design_md: string | null; design_state: StepDto['designState']; design_by: string | null; state: StepDto['state']; draft_rules: unknown }
const STEP_COLS = 'number, title, goal, design_md, design_state, design_by, state, draft_rules';
const EVENTS_MAX = 200, REQUESTS_MAX = 50, STEPS_MAX = 50, PLAN_EVENTS_MAX = 500;

/** A stored summary, re-checked on the way out (the DB guard already holds it to this shape); anything else reads as empty. */
function summaryOf(x: unknown): StepSummary {
  try { return parseStepSummary(x); } catch { return {}; }
}

/** S15-R7 via the controller's ruling: the newest F5 event is the go-live card (its text the line, its summary `stale` and `check_*`). */
function goliveOf(ev: { summary: unknown; text_md: string | null } | undefined): StepGoliveDto | null {
  if (!ev) return null;
  const s = summaryOf(ev.summary);
  return {
    line: ev.text_md ?? null, stale: s.stale === true,
    checks: STEP_GOLIVE_CHECKS.filter((n) => typeof s[`check_${n}`] === 'boolean').map((n) => ({ name: n, ok: s[`check_${n}`] as boolean })),
  };
}

// ---- the plan's state (S16-R1): the runner computes it and writes it as `plan` events; the server reads those events and never recomputes it

interface PlanMark { phase: StepPhase | null; mark: StepPlanMark; attempt: number; at: string; reason: string | null; waitingOn: StepWaitingOn | null }
/** The step's `plan` events, newest first, read apart from the DTO's event list (that one is capped for display). */
async function planMarks(db: Q, tenant: string, n: number): Promise<PlanMark[]> {
  const rows = (await db.query(`select at, summary from evolve_step_events where tenant_id = $1 and step_number = $2 and fn = 'plan' order by at desc, id desc limit ${PLAN_EVENTS_MAX}`, [tenant, n])).rows;
  const out: PlanMark[] = [];
  for (const r of rows) {
    const s = summaryOf(r.summary);
    if (!isIn(STEP_PLAN_MARKS, s.mark)) continue;
    const a = s.attempt;
    out.push({ phase: isIn(STEP_PHASES, s.phase) ? s.phase : null, mark: s.mark, at: iso(r.at),
      attempt: typeof a === 'number' && Number.isInteger(a) && a >= STEP_ATTEMPTS.min && a <= STEP_ATTEMPTS.max ? a : STEP_ATTEMPTS.min,
      reason: typeof s.reason === 'string' ? s.reason : null, waitingOn: isIn(STEP_WAITING_ON, s.waitingOn) ? s.waitingOn : null });
  }
  return out;
}
/** The phases of the step's plan: the highest rules version's when it is schema 2, else (a draft only) the draft's; empty without a plan. */
function plannedOf(rules: unknown, draft: StepRules2 | null): StepPhase[] {
  const r = rules as AnyStepRules | null | undefined;
  if (r && r.schema === 2) return r.plan.phases;
  return draft ? draft.plan.phases : [];
}
/** Each phase as its latest start, done or failed mark says (`todo` and attempt 0 without one). */
function phaseViews(planned: readonly StepPhase[], marks: readonly PlanMark[]): StepPhaseDto[] {
  return planned.map((phase): StepPhaseDto => {
    const m = marks.find((x) => x.phase === phase && x.mark !== 'ready');
    if (!m) return { phase, state: 'todo', attempt: 0 };
    // `at` and `reason` are absent, not null, when there is none: a draft's or a running phase's mark has no failure reason (the contract's optional fields)
    return { phase, state: m.mark === 'start' ? 'running' : m.mark === 'done' ? 'done' : 'failed', attempt: m.attempt, at: m.at, ...(m.reason !== null ? { reason: m.reason } : {}) };
  });
}
/**
 * The plan's view for the store's own checks (retry, stop, close), read inside the caller's transaction. `buildRunning`: the build's newest mark is `start`
 * and its F2 request of that attempt is still open (pending or claimed). Final review I-1: a start whose request ended (refused or done) with no mark runs
 * nothing, so it never blocks Abandon (the runner then writes the failed mark).
 */
async function planView(db: Q, tenant: string, n: number): Promise<{ phases: StepPhaseDto[]; ready: boolean; buildRunning: boolean }> {
  const top = (await db.query(`select rules from evolve_step_rules where tenant_id = $1 and step_number = $2 order by version desc limit 1`, [tenant, n])).rows[0];
  const marks = await planMarks(db, tenant, n);
  const phases = phaseViews(plannedOf(top?.rules, null), marks);
  const build = phases.find((p) => p.phase === 'build' && p.state === 'running');
  const buildRunning = build !== undefined && ((await db.query(`select 1 from evolve_step_requests where tenant_id = $1 and step_number = $2 and fn = 'F2' and phase = 'build'
     and attempt = $3 and state in ('pending','claimed') limit 1`, [tenant, n, build.attempt])).rowCount ?? 0) > 0;
  return { phases, ready: marks[0]?.mark === 'ready', buildRunning };
}

async function stepDto(db: Q, tenant: string, row: StepRow, viewer: string | undefined): Promise<StepDto> {
  const n = row.number;
  const rules = (await db.query(`select r.version, r.rules, r.rules_sha256, r.frozen_at, coalesce(u.name, r.frozen_by) as frozen_by
      from evolve_step_rules r left join users u on u.id = r.frozen_by and u.tenant_id = r.tenant_id
     where r.tenant_id = $1 and r.step_number = $2 order by r.version desc limit 1`, [tenant, n])).rows[0];
  const events = (await db.query(`select at, fn, actor, summary, text_md from evolve_step_events where tenant_id = $1 and step_number = $2
     order by at desc, id desc limit ${EVENTS_MAX}`, [tenant, n])).rows;
  const requests = (await db.query(`select id, fn, state, reason, created_at, phase, attempt from evolve_step_requests where tenant_id = $1 and step_number = $2
     order by created_at desc, id desc limit ${REQUESTS_MAX}`, [tenant, n])).rows;
  const f5 = (await db.query(`select summary, text_md from evolve_step_events where tenant_id = $1 and step_number = $2 and fn = 'F5'
     order by at desc, id desc limit 1`, [tenant, n])).rows[0];
  // S15-R3: a draft that waits for the scrub is shown to its author only: its title, goal and design are unscrubbed free text
  const hidden = row.design_state === 'pending-scrub' && viewer !== undefined && row.design_by !== viewer;
  // S16-R1, R8: the phases and `waitingOn` are the runner's `plan` events as they are (never recomputed here); an ended step waits for nothing
  const draftRules = draftOf(row.draft_rules);
  const marks = await planMarks(db, tenant, n);
  const phases = phaseViews(plannedOf(rules?.rules, row.state === 'draft' ? draftRules : null), marks);
  const open = row.state === 'draft' || row.state === 'frozen';
  // a draft waits for the scrub (the runner), then for the owner's freeze; a frozen step for whom its newest plan event says; a closed step only for the
  // controller's code go-live when its ready mark said so; an abandoned one for nobody
  const waitingOn: StepWaitingOn | null = row.state === 'draft' ? (row.design_state === 'pending-scrub' ? 'runner' : 'owner-freeze')
    : open ? marks[0]?.waitingOn ?? null : row.state === 'closed' && marks[0]?.waitingOn === 'controller' ? 'controller' : null;
  const attention = open && ((row.state === 'draft' && row.design_state === 'published') || (waitingOn?.startsWith('owner') ?? false));
  return {
    number: n, title: hidden ? STEP_PENDING_TITLE : row.title, goal: hidden ? '' : row.goal, state: row.state, designMd: hidden ? null : row.design_md ?? null,
    designState: row.design_state,
    rules: rules ? { version: rules.version, rules: rules.rules as AnyStepRules, sha256: rules.rules_sha256, frozenAt: iso(rules.frozen_at), frozenBy: rules.frozen_by } : null,
    events: events.map((e): StepEventDto => ({ at: iso(e.at), fn: e.fn, actor: e.actor, summary: summaryOf(e.summary), textMd: e.text_md ?? null })),
    // a request of the plan also names its phase and attempt (absent, not null, on any other: the page tells a filed Retry from an unphased F3 or F6)
    requests: requests.map((r): StepRequestDto => ({ id: r.id, fn: r.fn, state: r.state, reason: r.reason ?? null, at: iso(r.created_at),
      ...(isIn(STEP_PHASES, r.phase) && typeof r.attempt === 'number' ? { phase: r.phase, attempt: r.attempt } : {}) })),
    golive: goliveOf(f5),
    draftRules, phases, waitingOn, attention,
  };
}

/** Every step of the tenant, newest (highest number) first, at most 50. `viewer` (a user id) hides other authors' pending drafts (title, goal, design). */
export async function readSteps(db: Q, tenant: string, viewer?: string): Promise<StepDto[]> {
  const rows = (await db.query(`select ${STEP_COLS} from evolve_steps where tenant_id = $1 order by number desc limit ${STEPS_MAX}`, [tenant])).rows as StepRow[];
  const out: StepDto[] = [];
  for (const r of rows) out.push(await stepDto(db, tenant, r, viewer));
  return out;
}

/** One step, or null. `viewer` (a user id) hides another author's pending draft; without it (the CLI) the draft is returned. */
export async function readStep(db: Q, tenant: string, n: number, viewer?: string): Promise<StepDto | null> {
  const row = (await db.query(`select ${STEP_COLS} from evolve_steps where tenant_id = $1 and number = $2`, [tenant, n])).rows[0] as StepRow | undefined;
  return row ? stepDto(db, tenant, row, viewer) : null;
}

// ---- writes (no validation or audit here: the route and the CLI validate their input and audit in the same transaction)

export interface StepDraft { title: string; goal: string; designMd: string; rules?: StepRules2 }

/**
 * Creates the step as a draft, or edits a draft; the design is stored `pending-scrub` with its author. `rules` (schema 2, checked here in the draft form,
 * so no pin field) is stored as `draft_rules`; an edit without it keeps the stored ones. 'not-draft' when the step is past draft.
 */
export async function writeDraft(c: Tx, tenant: string, n: number, d: StepDraft, by: string): Promise<'ok' | 'not-draft'> {
  const rules = d.rules === undefined ? null : parseStepRules(d.rules, 'draft');
  if (rules && rules.schema !== 2) throw new StepInputError(STEP_RULES_INVALID, 'schema');
  const r = await c.query(`insert into evolve_steps (tenant_id, number, title, goal, design_md, design_state, design_by, draft_rules) values ($1, $2, $3, $4, $5, 'pending-scrub', $6, $7::jsonb)
    on conflict (tenant_id, number) do update set title = excluded.title, goal = excluded.goal, design_md = excluded.design_md, design_state = 'pending-scrub',
      design_by = excluded.design_by, draft_rules = coalesce(excluded.draft_rules, evolve_steps.draft_rules), updated_at = now()
    where evolve_steps.state = 'draft'`, [tenant, n, d.title, d.goal, d.designMd, by, rules ? JSON.stringify(rules) : null]);
  return r.rowCount === 1 ? 'ok' : 'not-draft';
}

export type FreezeResult =
  | { kind: 'ok'; version: number; sha256: string; previous: string | null }
  | { kind: 'unknown' | 'closed' | 'pending' | 'unchanged' | 'building' };

/**
 * Final review I-3: once the build has started (a build `start` mark exists), the pool that build reads is fixed: a human version whose `pool` differs from
 * the current version's (the pin fields apart) is refused, or the runner would pin a pool under rules it was not built from. Other amendments stay
 * open until the pin (S16-R2). Read inside the caller's transaction, after the step row's lock.
 */
async function poolFixedByBuild(c: Q, tenant: string, n: number, rules: AnyStepRules, prev: AnyStepRules | undefined): Promise<boolean> {
  if (!prev) return false;
  const started = (await c.query(`select 1 from evolve_step_events where tenant_id = $1 and step_number = $2 and fn = 'plan' and summary->>'phase' = 'build'
     and summary->>'mark' = 'start' limit 1`, [tenant, n])).rowCount;
  if (!started) return false;
  const pool = (r: AnyStepRules): string => (r.schema === 2 ? canonicalJson(withoutPin(r).pool) : `schema 1 ${canonicalJson(r.pool)}`);
  return pool(rules) !== pool(prev);
}

/**
 * Freezes the step's rules (the mission CLI's path, ruling R6 of S15): the next rules version (immutable), its F1 event, and a draft becomes frozen.
 * `rules` must come from parseStepRules; `by` is the user id of who froze them (for a site request, the requesting owner); `codePins` maps each
 * pinned path to its git blob sha (S15-R2). Empty or malformed pins throw a StepInputError (STEP_PINS_INVALID): a version is immutable, so it
 * could never get pins later. Refused (a result): an unknown step, a closed or abandoned one, a design that waits for the scrub (S15-R3), rules
 * equal to the current version. The DB refuses a version once a bench run carries the step (a trigger error, which the caller maps).
 */
export async function freezeRules(c: Tx, tenant: string, n: number, rules: AnyStepRules, by: string, codePins: Record<string, string>, actor: StepActor = 'controller'): Promise<FreezeResult> {
  const pins = parseCodePins(codePins);
  const s = (await c.query(`select state, design_state from evolve_steps where tenant_id = $1 and number = $2 for update`, [tenant, n])).rows[0];
  if (!s) return { kind: 'unknown' };
  if (s.state !== 'draft' && s.state !== 'frozen') return { kind: 'closed' };
  if (s.design_state === 'pending-scrub') return { kind: 'pending' };
  const sha = rulesSha256(rules);
  const top = (await c.query(`select version, rules, rules_sha256 from evolve_step_rules where tenant_id = $1 and step_number = $2 order by version desc limit 1`, [tenant, n])).rows[0];
  if (top && top.rules_sha256 === sha) return { kind: 'unchanged' };
  if (await poolFixedByBuild(c, tenant, n, rules, top?.rules as AnyStepRules | undefined)) return { kind: 'building' };
  const version = (top ? Number(top.version) : 0) + 1;
  await c.query(`insert into evolve_step_rules (tenant_id, step_number, version, rules, rules_sha256, code_pins, frozen_by) values ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7)`,
    [tenant, n, version, JSON.stringify(rules), sha, JSON.stringify(pins), by]);
  if (s.state === 'draft') await c.query(`update evolve_steps set state = 'frozen', updated_at = now() where tenant_id = $1 and number = $2`, [tenant, n]);
  const previous = top ? (top.rules_sha256 as string) : null;
  await appendStepEvent(c, tenant, n, { fn: 'F1', actor, textMd: null,
    summary: { version, rulesSha256: sha, pins: Object.keys(pins).length, ...(previous ? { previousSha256: previous } : {}) } });
  return { kind: 'ok', version, sha256: sha, previous };
}

export type FreezeRequestResult = { kind: 'ok'; id: string; sha256: string } | { kind: 'unknown' | 'no-rules' | 'closed' | 'pending' | 'final' | 'pinned' | 'unchanged' | 'building' | 'busy' };
/**
 * The owner's freeze from the site (ruling R6 of step 15): files an F1 request with the rules for the runner, which adds the pool check and the code
 * pins and calls freezeRules. `rules` come from parseStepRules; without them the step's `draft_rules` are used (S16-R2). Refused up front what the freeze
 * would refuse: an unknown step, no rules at all, a closed or abandoned one, a pending design, a step a bench run already carries or whose pool is
 * pinned (the rules are final), rules equal to the current version (a schema 2 pair differing in the pin fields only counts as equal), a full queue.
 */
export async function requestFreeze(c: Tx, tenant: string, n: number, rules: AnyStepRules | null, by: string): Promise<FreezeRequestResult> {
  const s = (await c.query(`select state, design_state, draft_rules from evolve_steps where tenant_id = $1 and number = $2 for update`, [tenant, n])).rows[0];
  if (!s) return { kind: 'unknown' };
  const use = rules ?? draftOf(s.draft_rules);
  if (!use) return { kind: 'no-rules' };
  if (s.state !== 'draft' && s.state !== 'frozen') return { kind: 'closed' };
  if (s.design_state === 'pending-scrub') return { kind: 'pending' };
  if ((await c.query(`select 1 from evolve_bench_runs where tenant_id = $1 and step_number = $2 limit 1`, [tenant, n])).rowCount) return { kind: 'final' };
  const top = (await c.query(`select rules from evolve_step_rules where tenant_id = $1 and step_number = $2 order by version desc limit 1`, [tenant, n])).rows[0];
  const prev = top?.rules as AnyStepRules | undefined;
  if (prev && prev.schema === 2 && prev.pool.source === 'build' && prev.pool.poolFileSha256 !== undefined) return { kind: 'pinned' };
  if (prev && sameRules(prev, use)) return { kind: 'unchanged' };
  // final review I-3: the early answer; the binding check is freezeRules' (the CLI's freeze), since a request filed before the build starts is served after
  if (await poolFixedByBuild(c, tenant, n, use, prev)) return { kind: 'building' };
  const r = await fileRequest(c, tenant, n, { fn: 'F1', rules: use }, by);
  if (r.kind !== 'ok') return { kind: r.kind === 'busy' ? 'busy' : r.kind };
  return { kind: 'ok', id: r.id, sha256: rulesSha256(use) };
}

export interface StepEventIn { fn: StepEventFn; actor: StepActor; summary: unknown; textMd: string | null }
/** Appends one event; the summary is checked to the aggregates-only shape (parseStepSummary throws otherwise), the text is capped. */
export async function appendStepEvent(c: Tx, tenant: string, n: number, ev: StepEventIn): Promise<void> {
  if (!(STEP_EVENT_FNS as readonly string[]).includes(ev.fn) || !(STEP_ACTORS as readonly string[]).includes(ev.actor)) throw new StepInputError('The step event is not valid.', 'event');
  if (ev.textMd !== null && (typeof ev.textMd !== 'string' || ev.textMd.length > STEP_TEXT_LIMITS.textMd)) throw new StepInputError('The step event is not valid.', 'textMd');
  const summary = parseStepSummary(ev.summary);
  await c.query(`insert into evolve_step_events (tenant_id, step_number, fn, actor, summary, text_md) values ($1, $2, $3, $4, $5::jsonb, $6)`,
    [tenant, n, ev.fn, ev.actor, JSON.stringify(summary), ev.textMd]);
}

export type FileRequestResult = { kind: 'ok'; id: string } | { kind: 'unknown' | 'closed' | 'busy' };
/**
 * Files a request for the runner: `params` must come from parseStepRequest (its fn is stored apart, the rest as the params; a request that belongs to
 * a plan also has its phase and attempt in their columns, where a unique key makes it exactly-once). Refused on a closed or abandoned step (S16-R10, item 12).
 */
export async function fileRequest(c: Tx, tenant: string, n: number, params: StepRequestParams, by: string): Promise<FileRequestResult> {
  const s = (await c.query(`select state from evolve_steps where tenant_id = $1 and number = $2 for update`, [tenant, n])).rows[0];
  if (!s) return { kind: 'unknown' };
  if (s.state === 'abandoned' || s.state === 'closed') return { kind: 'closed' };
  const open = Number((await c.query(`select count(*) as n from evolve_step_requests where tenant_id = $1 and step_number = $2 and state in ('pending','claimed')`, [tenant, n])).rows[0].n);
  if (open >= STEP_OPEN_REQUESTS_MAX) return { kind: 'busy' };
  const { fn, ...rest } = params;
  const phase = 'phase' in params && params.phase !== undefined ? params.phase : null;
  const attempt = 'attempt' in params && params.attempt !== undefined ? params.attempt : null;
  const id = randomUUID();
  await c.query(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by, phase, attempt) values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
    [id, tenant, n, fn, JSON.stringify(rest), by, phase, attempt]);
  return { kind: 'ok', id };
}

/** The request that retries `phase` at `attempt` (S16-R1): built from the frozen rules' plan alone, never from the caller's text. */
function retryParams(phase: StepPhase, attempt: number): StepRequestParams {
  switch (phase) {
    case 'build': return { fn: 'F2', phase: 'build', attempt };
    case 'batchA': case 'batchB': return { fn: 'plan', phase, attempt };
    case 'select': return { fn: 'F3', mode: 'select', phase: 'select', attempt };
    case 'report': return { fn: 'F6', kind: 'result', phase: 'report', attempt };
  }
}

export type RetryResult = { kind: 'ok'; id: string; attempt: number } | { kind: 'unknown' | 'closed' | 'not-frozen' | 'not-in-plan' | 'not-failed' | 'cap' | 'filed' | 'pinned' | 'busy' };
/**
 * The owner's Retry of a failed phase (S16-R1, R2): the phase's latest mark is `failed`, its attempt is below STEP_ATTEMPTS.max, and no request at the next
 * attempt exists (a second Retry before the runner answers is refused). Files the phase's request at attempt + 1.
 */
export async function retryPhase(c: Tx, tenant: string, n: number, phase: StepPhase, by: string): Promise<RetryResult> {
  const s = (await c.query(`select state, draft_rules from evolve_steps where tenant_id = $1 and number = $2 for update`, [tenant, n])).rows[0];
  if (!s) return { kind: 'unknown' };
  if (s.state === 'closed' || s.state === 'abandoned') return { kind: 'closed' };
  if (s.state !== 'frozen') return { kind: 'not-frozen' };
  const ph = (await planView(c, tenant, n)).phases.find((p) => p.phase === phase);
  if (!ph) return { kind: 'not-in-plan' };
  if (ph.state !== 'failed') return { kind: 'not-failed' };
  if (ph.attempt >= STEP_ATTEMPTS.max) return { kind: 'cap' };
  if (phase === 'build') { // S16-R2: F2 is refused once the pool is pinned (the rules are final)
    const top = (await c.query(`select rules from evolve_step_rules where tenant_id = $1 and step_number = $2 order by version desc limit 1`, [tenant, n])).rows[0]?.rules as AnyStepRules | undefined;
    if (top && top.schema === 2 && top.pool.source === 'build' && top.pool.poolFileSha256 !== undefined) return { kind: 'pinned' };
  }
  const attempt = ph.attempt + 1;
  if ((await c.query(`select 1 from evolve_step_requests where tenant_id = $1 and step_number = $2 and phase = $3 and attempt >= $4 limit 1`, [tenant, n, phase, attempt])).rowCount) return { kind: 'filed' };
  const params = parseStepRequest(retryParams(phase, attempt)); // the allow-list again: a bug here cannot file a shape the runner would refuse
  const r = await fileRequest(c, tenant, n, params, by);
  return r.kind === 'ok' ? { kind: 'ok', id: r.id, attempt } : { kind: r.kind };
}

export type StopResult = { kind: 'ok'; id: string } | { kind: 'unknown' | 'closed' | 'not-building' | 'filed' | 'busy' };
/** The owner's stop of the build (S16-R4): files `{ fn: 'stop' }` while the build phase runs, once (a second one waits for the first). */
export async function requestStop(c: Tx, tenant: string, n: number, by: string): Promise<StopResult> {
  const s = (await c.query(`select state, draft_rules from evolve_steps where tenant_id = $1 and number = $2 for update`, [tenant, n])).rows[0];
  if (!s) return { kind: 'unknown' };
  if (s.state === 'closed' || s.state === 'abandoned') return { kind: 'closed' };
  if (s.state !== 'frozen' || !(await planView(c, tenant, n)).buildRunning) return { kind: 'not-building' };
  if ((await c.query(`select 1 from evolve_step_requests where tenant_id = $1 and step_number = $2 and fn = 'stop' and state in ('pending','claimed') limit 1`, [tenant, n])).rowCount) return { kind: 'filed' };
  const r = await fileRequest(c, tenant, n, { fn: 'stop' }, by);
  return r.kind === 'ok' ? { kind: 'ok', id: r.id } : { kind: r.kind };
}

/** Final review I-3: the 409 of a freeze whose pool differs from the version the build started from. */
export const STEP_POOL_FIXED_TEXT = 'The build has started, so the pool rules are fixed; other rules can still change until the pin.';

/** What a pending or claimed request is refused with when its step ends (the CLI's step-close uses the same words). */
export const STEP_ENDED_REASON = 'the step ended';
export type EndOutcome = 'closed' | 'abandoned';
export type EndStepResult = { kind: 'ok'; from: 'draft' | 'frozen'; refused: number } | { kind: 'unknown' | 'ended' | 'not-frozen' | 'not-ready' | 'building' };
/**
 * Closes or abandons a step (S16-R2): both are refused while a build phase runs (stop it first), and a close needs a frozen step whose newest plan mark is
 * `ready`; an abandon is allowed from draft or frozen at any phase. Every pending or claimed request is marked `refused` with STEP_ENDED_REASON, a `note`
 * event (the owner's) records the move, and the state moves forward (the DB's state guard).
 */
export async function endStep(c: Tx, tenant: string, n: number, outcome: EndOutcome, by: string): Promise<EndStepResult> {
  void by;
  const s = (await c.query(`select state, draft_rules from evolve_steps where tenant_id = $1 and number = $2 for update`, [tenant, n])).rows[0];
  if (!s) return { kind: 'unknown' };
  if (s.state !== 'draft' && s.state !== 'frozen') return { kind: 'ended' };
  const v = await planView(c, tenant, n);
  if (v.buildRunning) return { kind: 'building' };
  if (outcome === 'closed') {
    if (s.state !== 'frozen') return { kind: 'not-frozen' };
    if (!v.ready) return { kind: 'not-ready' };
  }
  const refused = (await c.query(`update evolve_step_requests set state = 'refused', reason = $3, updated_at = now() where tenant_id = $1 and step_number = $2 and state in ('pending','claimed')`,
    [tenant, n, STEP_ENDED_REASON])).rowCount ?? 0;
  await c.query(`update evolve_steps set state = $3, updated_at = now() where tenant_id = $1 and number = $2`, [tenant, n, outcome]);
  await appendStepEvent(c, tenant, n, { fn: 'note', actor: 'owner', summary: { state: outcome, from: s.state as string }, textMd: null });
  return { kind: 'ok', from: s.state as 'draft' | 'frozen', refused };
}

// ---- routes

const DraftIn = z.object({
  title: z.string().trim().min(1, 'Give the step a title.').max(STEP_TEXT_LIMITS.title),
  goal: z.string().trim().min(1, 'Say what the step is for.').max(STEP_TEXT_LIMITS.goal),
  designMd: z.string().min(1, 'Write the design.').max(STEP_TEXT_LIMITS.designMd),
  rules: z.unknown().optional(),
}).strict();
const FreezeIn = z.object({ rules: z.unknown().optional() }).strict();
const BODY_INVALID = 'The request is not valid.';
/** A body with exactly these keys (an absent body is `{}`), else a 400 with a fixed text; the refusal never names a key or a value. */
function exactBody(raw: unknown, keys: readonly string[]): Record<string, unknown> {
  const o = raw ?? {};
  if (typeof o !== 'object' || Array.isArray(o)) throw badRequest(BODY_INVALID, { body: 'not valid' });
  const have = Object.keys(o);
  if (have.length !== keys.length || have.some((k) => !keys.includes(k))) throw badRequest(BODY_INVALID, { body: 'not valid' });
  return o as Record<string, unknown>;
}
const conflict = (text: string): never => { throw new ApiError('CONFLICT', 409, text); };
const OPEN_FULL = `This step already has ${STEP_OPEN_REQUESTS_MAX} open requests; wait for the runner to serve them.`;

/** The :n of a route: a step number 1..9999, else 404 (as an unknown step). */
function stepNumber(req: FastifyRequest): number {
  const raw = (req.params as { n: string }).n;
  if (!/^[1-9]\d{0,3}$/.test(raw)) throw notFound('No such step.');
  return Number(raw);
}
/** A contract refusal as a 400 with its fixed text and field (never the input). */
function asBadRequest<T>(f: () => T): T {
  try { return f(); } catch (e) {
    if (e instanceof StepInputError) throw badRequest(e.message, { [e.field]: 'not valid' });
    throw e;
  }
}
/** A refusal of the step triggers (0075) or a version raced by another freeze: 409 with a fixed text. Anything else is rethrown. */
function dbRefusal(e: unknown): never {
  const err = e as { code?: string; message?: string };
  if (err.code === 'P0001' && /^evolve_(steps|step_rules|step_events|bench_runs):/.test(err.message ?? '')) {
    const m = err.message ?? '';
    throw new ApiError('CONFLICT', 409, /pool is pinned|pool pin/.test(m) ? 'The pool is pinned, so the rules are final.'
      : /rules are final/.test(m) ? 'A bench run already carries this step, so its rules are final.' : 'The step changed meanwhile; reload it and try again.');
  }
  if (err.code === '23505') throw new ApiError('CONFLICT', 409, 'The step changed meanwhile; reload it and try again.');
  throw e;
}

export default async function evolveStepRoutes(app: FastifyInstance) {
  const fresh = async (ctx: Ctx, n: number): Promise<StepDto> => {
    const s = await readStep(app.db, ctx.tenantId, n, ctx.user.id);
    if (!s) throw notFound('No such step.');
    return s;
  };

  app.get('/evolve/steps', async (req): Promise<StepDto[]> => {
    const ctx = await requireAdmin(req);
    return readSteps(app.db, ctx.tenantId, ctx.user.id);
  });

  app.get('/evolve/steps/:n', async (req): Promise<StepDto> => {
    const ctx = await requireAdmin(req);
    return fresh(ctx, stepNumber(req));
  });

  app.put('/evolve/steps/:n', async (req): Promise<StepDto> => {
    const ctx = await requireAdmin(req);
    const n = stepNumber(req);
    const d = parse(DraftIn, req.body);
    const rules = d.rules === undefined ? undefined : asBadRequest(() => parseStepRules(d.rules, 'draft') as StepRules2); // schema 2, no pin field
    await tx(app.db, async (c) => {
      const r = await writeDraft(c, ctx.tenantId, n, { title: d.title, goal: d.goal, designMd: d.designMd, ...(rules ? { rules } : {}) }, ctx.user.id);
      if (r === 'not-draft') throw new ApiError('CONFLICT', 409, 'Only a draft step can be edited; this one is frozen, closed or abandoned.');
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.step.draft', subject: `step-${n}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { number: n, designChars: d.designMd.length, rules: rules !== undefined } });
    }).catch(dbRefusal);
    return fresh(ctx, n);
  });

  app.post('/evolve/steps/:n/freeze', async (req): Promise<StepDto> => {
    const ctx = await requireFirstAdmin(req);
    const n = stepNumber(req);
    const b = parse(FreezeIn, req.body);
    // `rules` is an amendment (step 15's path: schema 1, or schema 2 in the draft form); without it the draft's rules are frozen (S16-R2)
    const rules = b.rules === undefined ? null : asBadRequest(() => parseStepRules(b.rules, typeof b.rules === 'object' && b.rules !== null && (b.rules as { schema?: unknown }).schema === 2 ? 'draft' : 'frozen'));
    await tx(app.db, async (c) => {
      const r = await requestFreeze(c, ctx.tenantId, n, rules, ctx.user.id);
      if (r.kind !== 'ok') {
        if (r.kind === 'unknown') throw notFound('No such step.');
        if (r.kind === 'no-rules') throw badRequest(STEP_RULES_INVALID, { rules: 'not valid' });
        if (r.kind === 'pinned') throw new ApiError('CONFLICT', 409, 'The pool is pinned, so the rules are final.');        if (r.kind === 'closed') throw new ApiError('CONFLICT', 409, 'This step is closed or abandoned; its rules cannot change.');
        if (r.kind === 'pending') throw new ApiError('CONFLICT', 409, 'The design is waiting for the scrub; freeze it once it is published.');
        if (r.kind === 'final') throw new ApiError('CONFLICT', 409, 'A bench run already carries this step, so its rules are final.');
        if (r.kind === 'unchanged') throw new ApiError('CONFLICT', 409, 'These rules equal the current version.');
        if (r.kind === 'building') throw new ApiError('CONFLICT', 409, STEP_POOL_FIXED_TEXT);
        throw new ApiError('CONFLICT', 409, OPEN_FULL);
      }
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.step.freeze', subject: `step-${n}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { number: n, request: r.id, rulesSha256: r.sha256 } });
    }).catch(dbRefusal);
    return fresh(ctx, n);
  });

  app.post('/evolve/steps/:n/retry', async (req): Promise<StepDto> => {
    const ctx = await requireFirstAdmin(req);
    const n = stepNumber(req);
    const phase = exactBody(req.body, ['phase']).phase;
    if (!isIn(STEP_PHASES, phase)) throw badRequest(BODY_INVALID, { phase: 'not valid' });
    await tx(app.db, async (c) => {
      const r = await retryPhase(c, ctx.tenantId, n, phase, ctx.user.id);
      if (r.kind !== 'ok') {
        if (r.kind === 'unknown') throw notFound('No such step.');
        if (r.kind === 'closed') conflict('This step is closed or abandoned; nothing can be retried.');
        if (r.kind === 'not-frozen') conflict('This step is not frozen, so it has no plan to retry.');
        if (r.kind === 'not-in-plan') conflict('This phase is not part of the step\'s plan.');
        if (r.kind === 'not-failed') conflict('This phase has not failed, so there is nothing to retry.');
        if (r.kind === 'cap') conflict(`This phase has used its ${STEP_ATTEMPTS.max} attempts; only closing or abandoning the step remains.`);
        if (r.kind === 'filed') conflict('A retry of this phase is already filed; wait for the runner.');
        if (r.kind === 'pinned') conflict('The pool is pinned, so the build cannot run again.');
        conflict(OPEN_FULL);
      }
      if (r.kind === 'ok') await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.step.retry', subject: `step-${n}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { number: n, phase, attempt: r.attempt, request: r.id } });
    }).catch(dbRefusal);
    return fresh(ctx, n);
  });

  app.post('/evolve/steps/:n/stop', async (req): Promise<StepDto> => {
    const ctx = await requireFirstAdmin(req);
    const n = stepNumber(req);
    exactBody(req.body, []);
    await tx(app.db, async (c) => {
      const r = await requestStop(c, ctx.tenantId, n, ctx.user.id);
      if (r.kind !== 'ok') {
        if (r.kind === 'unknown') throw notFound('No such step.');
        if (r.kind === 'closed') conflict('This step is closed or abandoned; there is nothing to stop.');
        if (r.kind === 'not-building') conflict('The build is not running, so there is nothing to stop.');
        if (r.kind === 'filed') conflict('A stop is already filed; wait for the runner.');
        conflict(OPEN_FULL);
      }
      if (r.kind === 'ok') await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.step.stop', subject: `step-${n}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { number: n, request: r.id } });
    }).catch(dbRefusal);
    return fresh(ctx, n);
  });

  app.post('/evolve/steps/:n/close', async (req): Promise<StepDto> => {
    const ctx = await requireFirstAdmin(req);
    const n = stepNumber(req);
    const outcome = exactBody(req.body, ['outcome']).outcome;
    if (outcome !== 'closed' && outcome !== 'abandoned') throw badRequest(BODY_INVALID, { outcome: 'not valid' });
    await tx(app.db, async (c) => {
      const r = await endStep(c, ctx.tenantId, n, outcome, ctx.user.id);
      if (r.kind !== 'ok') {
        if (r.kind === 'unknown') throw notFound('No such step.');
        if (r.kind === 'ended') conflict('This step is already closed or abandoned.');
        if (r.kind === 'not-frozen') conflict('This step is a draft; it can only be abandoned.');
        if (r.kind === 'not-ready') conflict('The plan has not reached ready; close the step once it has.');
        conflict('The build is running; stop it first, then try again.');
      }
      if (r.kind === 'ok') await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.step.close', subject: `step-${n}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { number: n, from: r.from, to: outcome, refused: r.refused } });
    }).catch(dbRefusal);
    return fresh(ctx, n);
  });

  app.post('/evolve/steps/:n/requests', async (req): Promise<StepDto> => {
    const ctx = await requireAdmin(req);
    const n = stepNumber(req);
    const params = asBadRequest(() => parseStepRequest(req.body));
    // F1 only through the owner's freeze; F2, `plan`, `stop` and F3's select form are the plan's and the owner's own routes (Retry, Stop), never filed here
    // with parameters; F6 `result` only without a phase (S16-R7)
    if (params.fn === 'F1' || params.fn === 'F2' || params.fn === 'plan' || params.fn === 'stop' || (params.fn === 'F3' && 'mode' in params) || (params.fn === 'F6' && 'phase' in params))
      throw badRequest(STEP_REQUEST_INVALID, { fn: 'not valid' });
    await tx(app.db, async (c) => {
      const r = await fileRequest(c, ctx.tenantId, n, params, ctx.user.id);
      if (r.kind !== 'ok') {
        if (r.kind === 'unknown') throw notFound('No such step.');
        if (r.kind === 'closed') throw new ApiError('CONFLICT', 409, 'This step is closed or abandoned; it takes no requests.');
        throw new ApiError('CONFLICT', 409, OPEN_FULL);
      }
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.step.request', subject: `step-${n}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { number: n, id: r.id, ...params } });
    }).catch(dbRefusal);
    return fresh(ctx, n);
  });
}
