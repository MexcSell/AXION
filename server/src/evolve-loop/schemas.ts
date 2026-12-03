import { z } from 'zod';
import { EVOLVE_LIMITS, EVOLVE_LIMIT_MINS, EVOLVE_NO_LIMIT, EVOLVE_PAUSE_REASON_MAX, EVOLVE_BENCH_CYCLES, EVOLVE_BENCH_WEEKLY } from '../../../shared/contracts/src/evolve-loop.ts';

/**
 * Evolution step 3: the input checks of Settings › Evolution, shared by the admin API (routes.ts) and the host runner's mission CLI
 * (`settings-set`, `settings-pause`), so the two can never accept different values. Protected (evolve/protected.txt).
 */
/** Step 9 (S9-R1): 0 (no limit) or `lo..hi`; a value between 0 and `lo` is refused. */
const zeroOr = (lo: number, hi: number) => z.number().int().refine((n) => n === EVOLVE_NO_LIMIT || (n >= lo && n <= hi), { message: `Use ${EVOLVE_NO_LIMIT} (no limit) or ${lo} to ${hi}.` }).optional();
const limit = (k: keyof typeof EVOLVE_LIMITS) => zeroOr(EVOLVE_LIMIT_MINS[k], EVOLVE_LIMITS[k].max);
/** PUT /evolve/settings and `settings-set`: any subset, at least one field; pause is not a setting here, nor is the last rollback time. */
export const SettingsIn = z.object({
  changesPerDay: limit('changesPerDay'), wallMinutes: limit('wallMinutes'), engineerMinutes: limit('engineerMinutes'), rollbacksToPause: limit('rollbacksToPause'),
  ideasEnabled: z.boolean().optional(),
  // step 4: the self-improvement switch and its cycles per UTC day (S4-R9, S4-R11)
  selfImproveEnabled: z.boolean().optional(),
  benchCyclesPerDay: z.number().int().min(EVOLVE_BENCH_CYCLES.min).max(EVOLVE_BENCH_CYCLES.max).optional(),
  // step 9: the weekly bench budget in engineer minutes (S9-R6); 0 = no limit
  benchWeeklyMinutes: zeroOr(EVOLVE_BENCH_WEEKLY.min, EVOLVE_BENCH_WEEKLY.max),
  // step 5: the Attacker switch (S5-R7; the runner's brake sets it false through `settings-set`, S5-R5)
  attackerEnabled: z.boolean().optional(),
  // step 6: the Outcome check and the daily Chat check switches (S6-R7; the runner's brake sets outcomeEnabled false through `settings-set`, S6-R6)
  outcomeEnabled: z.boolean().optional(),
  chatCheckEnabled: z.boolean().optional(),
}).strict().refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'Change at least one setting.' });
/** The pause reason: 1..EVOLVE_PAUSE_REASON_MAX characters after trimming. */
export const PauseReason = z.string().trim().min(1, 'Say why the loop is paused.').max(EVOLVE_PAUSE_REASON_MAX);
/** POST /evolve/pause */
export const PauseIn = z.discriminatedUnion('paused', [
  z.object({ paused: z.literal(true), reason: PauseReason }).strict(),
  z.object({ paused: z.literal(false) }).strict(),
]);
