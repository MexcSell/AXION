import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth/session.ts';
import { parse } from '../auth/routes.ts';
import { ApiError, notFound } from '../errors.ts';
import { tx } from '../db.ts';
import { audit } from '../audit.ts';
import { EVOLVE_LIMITS, type EvolveSettingsDto, type EvolveScorecardDto, type EvolveChangeDto, type StrategyDto, type BenchRunDto, type StrategyActivateDto, type PopulationDto } from '../../../shared/contracts/src/evolve-loop.ts';
import { SettingsIn, PauseIn } from './schemas.ts';
import { readSettings, writeSettings, setPause, readRunnerStatus, scorecard, setThumb, missionChange, VOTABLE_SQL, listStrategies, listBenchRuns, activateStrategy,
  currentBenchBase, readMargin, listPopulation, lineage, listSelections, liveByVersion } from './store.ts';

/**
 * Evolution step 3: the admin API of the autonomous loop. Administrators only (a member gets 403 on every route).
 *  GET  /evolve/settings                 Settings › Evolution: the settings (defaults when none are stored), the limits, the runner's last status
 *  PUT  /evolve/settings                 any of changesPerDay, wallMinutes, engineerMinutes, rollbacksToPause (0 = no limit, or within EVOLVE_LIMITS), ideasEnabled,
 *                                        selfImproveEnabled, benchCyclesPerDay (within EVOLVE_BENCH_CYCLES, 0 = no limit), benchWeeklyMinutes
 *                                        (0 = no limit, or within EVOLVE_BENCH_WEEKLY; step 9), attackerEnabled (step 5)
 *  POST /evolve/pause                    the kill switch: {paused: true, reason} | {paused: false}
 *  GET  /evolve/scorecard?days=1..30     the Evolution page (default 14 days)
 *  PUT  /evolve/changes/:id/thumb        {vote: 'up'|'down'|null} on a live improve mission (:id) that is not a revert; a down vote asks the runner for a revert
 *  GET  /evolve/strategies               step 4: StrategyDto[], newest first, at most 50
 *  GET  /evolve/bench-runs               step 4: the latest 30 BenchRunDto; per-task results for train runs only (holdout: aggregates only, §6.5)
 *  POST /evolve/strategies/:version/activate   step 4, the rollback (S4-R17): 404 unknown, 400 never active before (or already active),
 *                                        409 while a self-improvement cycle's bench run is running; sets last_rollback_at (24 h cooling-off
 *                                        of promotions, S4-R7); audited evolve.strategy.activate
 *  GET  /evolve/population               step 7: PopulationDto: the bench base of the newest bench run, its promotion margin and A/A flips, the pool
 *                                        members of that base, the lineage (every version with its parent and state), the last 10 parent draws and
 *                                        the live changes built, kept and reverted per strategy version; read only, aggregates only (no per-task data)
 * Protected (evolve/protected.txt): the runner trusts the pause and the limits written here. No route accepts or changes a mission's origin.
 */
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

  // ---- step 4: the strategy and the replay benchmark

  app.get('/evolve/strategies', async (req): Promise<StrategyDto[]> => {
    const ctx = await requireAdmin(req);
    return listStrategies(app.db, ctx.tenantId, 50);
  });

  app.get('/evolve/bench-runs', async (req): Promise<BenchRunDto[]> => {
    const ctx = await requireAdmin(req);
    return listBenchRuns(app.db, ctx.tenantId, 30);
  });

  app.get('/evolve/population', async (req): Promise<PopulationDto> => {
    const ctx = await requireAdmin(req);
    const benchBase = await currentBenchBase(app.db, ctx.tenantId);
    const { margin, flips } = benchBase === null ? { margin: null, flips: 0 } : await readMargin(app.db, ctx.tenantId, benchBase);
    return {
      benchBase, margin, flips,
      members: benchBase === null ? [] : await listPopulation(app.db, ctx.tenantId, benchBase),
      lineage: await lineage(app.db, ctx.tenantId), selections: await listSelections(app.db, ctx.tenantId, 10), live: await liveByVersion(app.db, ctx.tenantId),
    };
  });

  app.post('/evolve/strategies/:version/activate', async (req): Promise<StrategyActivateDto> => {
    const ctx = await requireAdmin(req);
    const raw = (req.params as { version: string }).version;
    if (!/^[1-9]\d{0,8}$/.test(raw)) throw notFound('No such strategy version.');
    const version = Number(raw);
    return tx(app.db, async (c) => {
      const r = await activateStrategy(c, ctx.tenantId, version, { name: ctx.user.name });
      if (r.kind !== 'ok') {
        if (r.kind === 'unknown') throw notFound('No such strategy version.');
        if (r.kind === 'already_active') throw new ApiError('ALREADY_ACTIVE', 400, `Version ${version} is already the active strategy.`);
        if (r.kind === 'never_active') throw new ApiError('NEVER_ACTIVE', 400, `Version ${version} was never active; a rollback can only pick a version that was active before.`);
        throw new ApiError('BENCH_RUNNING', 409, 'A self-improvement cycle is benchmarking right now; try the rollback again when it has finished.');
      }
      await audit(c, { tenantId: ctx.tenantId, actor: ctx.user.id, action: 'evolve.strategy.activate', subject: `strategy-v${version}`, result: 'ok', correlationId: ctx.correlationId,
        detail: { version, retired: r.retired } });
      return { strategy: r.strategy };
    });
  });
}
