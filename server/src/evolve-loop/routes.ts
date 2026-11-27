import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth/session.ts';
import { parse } from '../auth/routes.ts';
import { ApiError, notFound } from '../errors.ts';
import { tx } from '../db.ts';
import { audit } from '../audit.ts';
import { EVOLVE_LIMITS, EVOLVE_PAUSE_REASON_MAX, type EvolveSettingsDto, type EvolveScorecardDto, type EvolveChangeDto } from '../../../shared/contracts/src/evolve-loop.ts';
import { readSettings, writeSettings, setPause, readRunnerStatus, scorecard, setThumb, missionChange, VOTABLE_SQL } from './store.ts';

/**
 * Evolution step 3: the admin API of the autonomous loop. Administrators only (a member gets 403 on every route).
 *  GET  /evolve/settings                 Settings › Evolution: the settings (defaults when none are stored), the limits, the runner's last status
 *  PUT  /evolve/settings                 any of changesPerDay, wallMinutes, engineerMinutes, rollbacksToPause (within EVOLVE_LIMITS), ideasEnabled
 *  POST /evolve/pause                    the kill switch: {paused: true, reason} | {paused: false}
 *  GET  /evolve/scorecard?days=1..30     the Evolution page (default 14 days)
 *  PUT  /evolve/changes/:id/thumb        {vote: 'up'|'down'|null} on a live improve mission (:id) that is not a revert; a down vote asks the runner for a revert
 * Protected (evolve/protected.txt): the runner trusts the pause and the limits written here. No route accepts or changes a mission's origin.
 */
const limit = (k: keyof typeof EVOLVE_LIMITS) => z.number().int().min(EVOLVE_LIMITS[k].min).max(EVOLVE_LIMITS[k].max).optional();
const SettingsIn = z.object({
  changesPerDay: limit('changesPerDay'), wallMinutes: limit('wallMinutes'), engineerMinutes: limit('engineerMinutes'), rollbacksToPause: limit('rollbacksToPause'),
  ideasEnabled: z.boolean().optional(),
}).strict().refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'Change at least one setting.' });
const PauseIn = z.discriminatedUnion('paused', [
  z.object({ paused: z.literal(true), reason: z.string().trim().min(1, 'Say why the loop is paused.').max(EVOLVE_PAUSE_REASON_MAX) }).strict(),
  z.object({ paused: z.literal(false) }).strict(),
]);
const ThumbIn = z.object({ vote: z.enum(['up', 'down']).nullable() }).strict();

export default async function evolveLoopRoutes(app: FastifyInstance) {
  const settingsDto = async (tenant: string): Promise<EvolveSettingsDto> => ({ settings: await readSettings(app.db, tenant), limits: EVOLVE_LIMITS, runner: await readRunnerStatus(app.db, tenant) });

  app.get('/evolve/settings', async (req): Promise<EvolveSettingsDto> => {
    const ctx = await requireAdmin(req);
    return settingsDto(ctx.tenantId);
  });

  app.put('/evolve/settings', async (req): Promise<EvolveSettingsDto> => {
    const ctx = await requireAdmin(req);
    const patch = parse(SettingsIn, req.body);
    await tx(app.db, async (c) => {
      await writeSettings(c, ctx.tenantId, patch, ctx.user.id);
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.settings', subject: 'evolve', result: 'ok', correlationId: ctx.correlationId, detail: patch });
    });
    return settingsDto(ctx.tenantId);
  });

  app.post('/evolve/pause', async (req): Promise<EvolveSettingsDto> => {
    const ctx = await requireAdmin(req);
    const b = parse(PauseIn, req.body);
    const reason = b.paused ? b.reason : null;
    await tx(app.db, async (c) => {
      await setPause(c, ctx.tenantId, b.paused, reason, ctx.user.id);
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: b.paused ? 'evolve.pause' : 'evolve.resume', subject: 'evolve', result: 'ok', correlationId: ctx.correlationId, detail: b.paused ? { reason } : {} });
    });
    return settingsDto(ctx.tenantId);
  });

  app.get('/evolve/scorecard', async (req): Promise<EvolveScorecardDto> => {
    const ctx = await requireAdmin(req);
    const raw = (req.query as { days?: string }).days;
    const days = raw === undefined ? 14 : /^\d{1,2}$/.test(raw) ? Number(raw) : NaN;
    if (!(days >= 1 && days <= 30)) throw new ApiError('VALIDATION', 400, 'days must be a whole number from 1 to 30.', { fieldErrors: { days: '1..30' } });
    return scorecard(app.db, ctx.tenantId, days, ctx.user.id);
  });

  app.put('/evolve/changes/:id/thumb', async (req): Promise<{ change: EvolveChangeDto }> => {
    const ctx = await requireAdmin(req);
    const { id } = req.params as { id: string };
    const { vote } = parse(ThumbIn, req.body);
    await tx(app.db, async (c) => {
      const m = (await c.query(`select r.kind, ${VOTABLE_SQL} as votable, m.presentation->'evolve'->>'commit' as commit
          from missions m join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision
         where m.id = $1 and m.tenant_id = $2 and m.deleted_at is null for update of m`, [id, ctx.tenantId])).rows[0];
      if (!m || m.kind !== 'improve') throw notFound('No such change.');
      if (m.votable !== true) throw new ApiError('NOT_LIVE', 409, 'Only a change that is live (and is not itself a revert) can get a thumb.');
      await setThumb(c, ctx.tenantId, id, ctx.user.id, vote, m.commit);
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.thumb', subject: id, result: 'ok', correlationId: ctx.correlationId, detail: { vote, commit: m.commit } });
    });
    const change = await missionChange(app.db, ctx.tenantId, id, ctx.user.id);
    if (!change) throw notFound('No such change.'); // the mission was deleted in between
    return { change };
  });
}
