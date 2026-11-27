import { z } from 'zod';
import { EVOLVE_LIMITS, EVOLVE_PAUSE_REASON_MAX } from '../../../shared/contracts/src/evolve-loop.ts';

/**
 * Evolution step 3: the input checks of Settings › Evolution, shared by the admin API (routes.ts) and the host runner's mission CLI
 * (`settings-set`, `settings-pause`), so the two can never accept different values. Protected (evolve/protected.txt).
 */
const limit = (k: keyof typeof EVOLVE_LIMITS) => z.number().int().min(EVOLVE_LIMITS[k].min).max(EVOLVE_LIMITS[k].max).optional();
/** PUT /evolve/settings and `settings-set`: any subset, at least one field; pause is not a setting here. */
export const SettingsIn = z.object({
  changesPerDay: limit('changesPerDay'), wallMinutes: limit('wallMinutes'), engineerMinutes: limit('engineerMinutes'), rollbacksToPause: limit('rollbacksToPause'),
  ideasEnabled: z.boolean().optional(),
}).strict().refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'Change at least one setting.' });
/** The pause reason: 1..EVOLVE_PAUSE_REASON_MAX characters after trimming. */
export const PauseReason = z.string().trim().min(1, 'Say why the loop is paused.').max(EVOLVE_PAUSE_REASON_MAX);
/** POST /evolve/pause */
export const PauseIn = z.discriminatedUnion('paused', [
  z.object({ paused: z.literal(true), reason: PauseReason }).strict(),
  z.object({ paused: z.literal(false) }).strict(),
]);
