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
  STEP_OPEN_REQUESTS_MAX, STEP_PENDING_TITLE, STEP_REQUEST_INVALID, STEP_RULES_INVALID,
  type StepDto, type StepEventDto, type StepRequestDto, type StepGoliveDto, type StepRules, type AnyStepRules, type StepRequestParams, type StepSummary, type StepEventFn, type StepActor,
} from '../../../shared/contracts/src/evolve-steps.ts';

/**
 * Evolution step 15 (S15-R1..R3): the store and the admin API of the step tables (migration 0075). Administrators only (a member gets 403
 * on every route); the freeze also needs the owner, the first approved administrator (`requireFirstAdmin`, the same query as the mission
 * CLI's `firstAdmin`, here so the server needs no CLI import).
 *  GET  /evolve/steps                StepDto[], newest first (at most 50)
 *  GET  /evolve/steps/:n             StepDto (404 unknown)
 *  PUT  /evolve/steps/:n             {title, goal, designMd}: creates or edits a draft (409 once frozen, closed or abandoned); stores the design
 *                                    `pending-scrub` (the runner scrubs and publishes it, S15-R3); audited evolve.step.draft
 *  POST /evolve/steps/:n/freeze      {rules}: the owner only (403 otherwise). Files an F1 request (ruling R6): the site cannot compute the
 *                                    code pins, so the runner claims it, resolves the pool and the pins and freezes through the CLI
 *                                    (`freezeRules`, by the requesting owner). 409 while the design waits for the scrub, on a closed or
 *                                    abandoned step, once a bench run carries the step (the rules are final), on rules equal to the current
 *                                    version, or with STEP_OPEN_REQUESTS_MAX open requests; audited evolve.step.freeze
 *  POST /evolve/steps/:n/requests    a StepRequestParams of F3..F6 (the allow-list, 400 otherwise, nothing stored; F1 only through the
 *                                    freeze); 409 on an abandoned step or with STEP_OPEN_REQUESTS_MAX open requests; audited evolve.step.request
 * Every write answers the step as it is after the write. No route sets `golive` (CLI only, S15-R7) or writes a bench run, and no stored value
 * reaches a shell, a ref name or a path: requests are a function name plus typed parameters with ranges.
 * Error texts are fixed: they never quote the input (anti-gaming).
 * Protected (evolve/protected.txt: server/src/evolve-loop/**).
 */
type Q = Db | Tx;
const iso = (v: unknown): string => new Date(v as string).toISOString();
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** The rules hash (S15-R2): sha256 of the canonical JSON. */
/** Schema 2 rules are not stored yet (the plan's records come with their own code): the freeze takes schema 1 only, as before. */
const schema1 = (r: AnyStepRules): StepRules => { if (r.schema !== 1) throw new StepInputError(STEP_RULES_INVALID, 'schema'); return r; };
export const rulesSha256 = (r: AnyStepRules): string => sha256(canonicalJson(r));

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

interface StepRow { number: number; title: string; goal: string; design_md: string | null; design_state: StepDto['designState']; design_by: string | null; state: StepDto['state'] }
const STEP_COLS = 'number, title, goal, design_md, design_state, design_by, state';
const EVENTS_MAX = 200, REQUESTS_MAX = 50, STEPS_MAX = 50;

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

async function stepDto(db: Q, tenant: string, row: StepRow, viewer: string | undefined): Promise<StepDto> {
  const n = row.number;
  const rules = (await db.query(`select r.version, r.rules, r.rules_sha256, r.frozen_at, coalesce(u.name, r.frozen_by) as frozen_by
      from evolve_step_rules r left join users u on u.id = r.frozen_by and u.tenant_id = r.tenant_id
     where r.tenant_id = $1 and r.step_number = $2 order by r.version desc limit 1`, [tenant, n])).rows[0];
  const events = (await db.query(`select at, fn, actor, summary, text_md from evolve_step_events where tenant_id = $1 and step_number = $2
     order by at desc, id desc limit ${EVENTS_MAX}`, [tenant, n])).rows;
  const requests = (await db.query(`select id, fn, state, reason, created_at from evolve_step_requests where tenant_id = $1 and step_number = $2
     order by created_at desc, id desc limit ${REQUESTS_MAX}`, [tenant, n])).rows;
  const f5 = (await db.query(`select summary, text_md from evolve_step_events where tenant_id = $1 and step_number = $2 and fn = 'F5'
     order by at desc, id desc limit 1`, [tenant, n])).rows[0];
  // S15-R3: a draft that waits for the scrub is shown to its author only: its title, goal and design are unscrubbed free text
  const hidden = row.design_state === 'pending-scrub' && viewer !== undefined && row.design_by !== viewer;
  return {
    number: n, title: hidden ? STEP_PENDING_TITLE : row.title, goal: hidden ? '' : row.goal, state: row.state, designMd: hidden ? null : row.design_md ?? null,
    designState: row.design_state,
    rules: rules ? { version: rules.version, rules: rules.rules as AnyStepRules, sha256: rules.rules_sha256, frozenAt: iso(rules.frozen_at), frozenBy: rules.frozen_by } : null,
    events: events.map((e): StepEventDto => ({ at: iso(e.at), fn: e.fn, actor: e.actor, summary: summaryOf(e.summary), textMd: e.text_md ?? null })),
    requests: requests.map((r): StepRequestDto => ({ id: r.id, fn: r.fn, state: r.state, reason: r.reason ?? null, at: iso(r.created_at) })),
    golive: goliveOf(f5),
    draftRules: null, phases: [], waitingOn: null, attention: false,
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

export interface StepDraft { title: string; goal: string; designMd: string }

/** Creates the step as a draft, or edits a draft; the design is stored `pending-scrub` with its author. 'not-draft' when it is past draft. */
export async function writeDraft(c: Tx, tenant: string, n: number, d: StepDraft, by: string): Promise<'ok' | 'not-draft'> {
  const r = await c.query(`insert into evolve_steps (tenant_id, number, title, goal, design_md, design_state, design_by) values ($1, $2, $3, $4, $5, 'pending-scrub', $6)
    on conflict (tenant_id, number) do update set title = excluded.title, goal = excluded.goal, design_md = excluded.design_md, design_state = 'pending-scrub',
      design_by = excluded.design_by, updated_at = now()
    where evolve_steps.state = 'draft'`, [tenant, n, d.title, d.goal, d.designMd, by]);
  return r.rowCount === 1 ? 'ok' : 'not-draft';
}

export type FreezeResult =
  | { kind: 'ok'; version: number; sha256: string; previous: string | null }
  | { kind: 'unknown' | 'closed' | 'pending' | 'unchanged' };

/**
 * Freezes the step's rules (the mission CLI's path, ruling R6): the next rules version (immutable), its F1 event, and a draft becomes frozen.
 * `rules` must come from parseStepRules; `by` is the user id of who froze them (for a site request, the requesting owner); `codePins` maps each
 * pinned path to its git blob sha (S15-R2). Empty or malformed pins throw a StepInputError (STEP_PINS_INVALID): a version is immutable, so it
 * could never get pins later. Refused (a result): an unknown step, a closed or abandoned one, a design that waits for the scrub (S15-R3), rules
 * equal to the current version. The DB refuses a version once a bench run carries the step (a trigger error, which the caller maps).
 */
export async function freezeRules(c: Tx, tenant: string, n: number, rules: StepRules, by: string, codePins: Record<string, string>, actor: StepActor = 'controller'): Promise<FreezeResult> {
  const pins = parseCodePins(codePins);
  const s = (await c.query(`select state, design_state from evolve_steps where tenant_id = $1 and number = $2 for update`, [tenant, n])).rows[0];
  if (!s) return { kind: 'unknown' };
  if (s.state !== 'draft' && s.state !== 'frozen') return { kind: 'closed' };
  if (s.design_state === 'pending-scrub') return { kind: 'pending' };
  const sha = rulesSha256(rules);
  const top = (await c.query(`select version, rules_sha256 from evolve_step_rules where tenant_id = $1 and step_number = $2 order by version desc limit 1`, [tenant, n])).rows[0];
  if (top && top.rules_sha256 === sha) return { kind: 'unchanged' };
  const version = (top ? Number(top.version) : 0) + 1;
  await c.query(`insert into evolve_step_rules (tenant_id, step_number, version, rules, rules_sha256, code_pins, frozen_by) values ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7)`,
    [tenant, n, version, JSON.stringify(rules), sha, JSON.stringify(pins), by]);
  if (s.state === 'draft') await c.query(`update evolve_steps set state = 'frozen', updated_at = now() where tenant_id = $1 and number = $2`, [tenant, n]);
  const previous = top ? (top.rules_sha256 as string) : null;
  await appendStepEvent(c, tenant, n, { fn: 'F1', actor, textMd: null,
    summary: { version, rulesSha256: sha, pins: Object.keys(pins).length, ...(previous ? { previousSha256: previous } : {}) } });
  return { kind: 'ok', version, sha256: sha, previous };
}

export type FreezeRequestResult = { kind: 'ok'; id: string; sha256: string } | { kind: 'unknown' | 'closed' | 'pending' | 'final' | 'unchanged' | 'busy' };
/**
 * The owner's freeze from the site (ruling R6): files an F1 request with the rules (from parseStepRules) for the runner, which adds the pool
 * check and the code pins and calls freezeRules. Refused up front what the freeze would refuse: an unknown step, a closed or abandoned one, a
 * pending design, a step a bench run already carries (the rules are final), rules equal to the current version, a full request queue.
 */
export async function requestFreeze(c: Tx, tenant: string, n: number, rules: StepRules, by: string): Promise<FreezeRequestResult> {
  const s = (await c.query(`select state, design_state from evolve_steps where tenant_id = $1 and number = $2 for update`, [tenant, n])).rows[0];
  if (!s) return { kind: 'unknown' };
  if (s.state !== 'draft' && s.state !== 'frozen') return { kind: 'closed' };
  if (s.design_state === 'pending-scrub') return { kind: 'pending' };
  if ((await c.query(`select 1 from evolve_bench_runs where tenant_id = $1 and step_number = $2 limit 1`, [tenant, n])).rowCount) return { kind: 'final' };
  const sha = rulesSha256(rules);
  const top = (await c.query(`select rules_sha256 from evolve_step_rules where tenant_id = $1 and step_number = $2 order by version desc limit 1`, [tenant, n])).rows[0];
  if (top && top.rules_sha256 === sha) return { kind: 'unchanged' };
  const r = await fileRequest(c, tenant, n, { fn: 'F1', rules }, by);
  if (r.kind !== 'ok') return { kind: r.kind === 'busy' ? 'busy' : r.kind };
  return { kind: 'ok', id: r.id, sha256: sha };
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
/** Files a request for the runner: `params` must come from parseStepRequest (its fn is stored apart, the rest as the params). */
export async function fileRequest(c: Tx, tenant: string, n: number, params: StepRequestParams, by: string): Promise<FileRequestResult> {
  const s = (await c.query(`select state from evolve_steps where tenant_id = $1 and number = $2 for update`, [tenant, n])).rows[0];
  if (!s) return { kind: 'unknown' };
  if (s.state === 'abandoned') return { kind: 'closed' };
  const open = Number((await c.query(`select count(*) as n from evolve_step_requests where tenant_id = $1 and step_number = $2 and state in ('pending','claimed')`, [tenant, n])).rows[0].n);
  if (open >= STEP_OPEN_REQUESTS_MAX) return { kind: 'busy' };
  const { fn, ...rest } = params;
  const id = randomUUID();
  await c.query(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by) values ($1, $2, $3, $4, $5::jsonb, $6)`,
    [id, tenant, n, fn, JSON.stringify(rest), by]);
  return { kind: 'ok', id };
}

// ---- routes

const DraftIn = z.object({
  title: z.string().trim().min(1, 'Give the step a title.').max(STEP_TEXT_LIMITS.title),
  goal: z.string().trim().min(1, 'Say what the step is for.').max(STEP_TEXT_LIMITS.goal),
  designMd: z.string().min(1, 'Write the design.').max(STEP_TEXT_LIMITS.designMd),
}).strict();
const FreezeIn = z.object({ rules: z.unknown() }).strict();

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
    throw new ApiError('CONFLICT', 409, /rules are final/.test(err.message ?? '')
      ? 'A bench run already carries this step, so its rules are final.' : 'The step changed meanwhile; reload it and try again.');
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
    await tx(app.db, async (c) => {
      const r = await writeDraft(c, ctx.tenantId, n, d, ctx.user.id);
      if (r === 'not-draft') throw new ApiError('CONFLICT', 409, 'Only a draft step can be edited; this one is frozen, closed or abandoned.');
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.step.draft', subject: `step-${n}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { number: n, designChars: d.designMd.length } });
    }).catch(dbRefusal);
    return fresh(ctx, n);
  });

  app.post('/evolve/steps/:n/freeze', async (req): Promise<StepDto> => {
    const ctx = await requireFirstAdmin(req);
    const n = stepNumber(req);
    const b = parse(FreezeIn, req.body);
    const rules = asBadRequest(() => schema1(parseStepRules(b.rules)));
    await tx(app.db, async (c) => {
      const r = await requestFreeze(c, ctx.tenantId, n, rules, ctx.user.id);
      if (r.kind !== 'ok') {
        if (r.kind === 'unknown') throw notFound('No such step.');
        if (r.kind === 'closed') throw new ApiError('CONFLICT', 409, 'This step is closed or abandoned; its rules cannot change.');
        if (r.kind === 'pending') throw new ApiError('CONFLICT', 409, 'The design is waiting for the scrub; freeze it once it is published.');
        if (r.kind === 'final') throw new ApiError('CONFLICT', 409, 'A bench run already carries this step, so its rules are final.');
        if (r.kind === 'unchanged') throw new ApiError('CONFLICT', 409, 'These rules equal the current version.');
        throw new ApiError('CONFLICT', 409, `This step already has ${STEP_OPEN_REQUESTS_MAX} open requests; wait for the runner to serve them.`);
      }
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.step.freeze', subject: `step-${n}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { number: n, request: r.id, rulesSha256: r.sha256 } });
    }).catch(dbRefusal);
    return fresh(ctx, n);
  });

  app.post('/evolve/steps/:n/requests', async (req): Promise<StepDto> => {
    const ctx = await requireAdmin(req);
    const n = stepNumber(req);
    const params = asBadRequest(() => parseStepRequest(req.body));
    // F1 only through the owner's freeze; F2, `plan` and F3's select form are the plan's own (the runner files them), F6 `result` only without a phase (S16-R7)
    if (params.fn === 'F1' || params.fn === 'F2' || params.fn === 'plan' || params.fn === 'stop' || (params.fn === 'F3' && 'mode' in params) || (params.fn === 'F6' && 'phase' in params))
      throw badRequest(STEP_REQUEST_INVALID, { fn: 'not valid' });
    await tx(app.db, async (c) => {
      const r = await fileRequest(c, ctx.tenantId, n, params, ctx.user.id);
      if (r.kind !== 'ok') {
        if (r.kind === 'unknown') throw notFound('No such step.');
        if (r.kind === 'closed') throw new ApiError('CONFLICT', 409, 'This step is abandoned; it takes no requests.');
        throw new ApiError('CONFLICT', 409, `This step already has ${STEP_OPEN_REQUESTS_MAX} open requests; wait for the runner to serve them.`);
      }
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.step.request', subject: `step-${n}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { number: n, id: r.id, ...params } });
    }).catch(dbRefusal);
    return fresh(ctx, n);
  });
}
