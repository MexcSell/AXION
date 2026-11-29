import { useCallback, useEffect, useState } from 'react';
import type { EvolveChangeDto, EvolveScorecardDto, EvolveSettings, EvolveSettingsDto, EvolveSettingsPatch, EvolveVote } from '@contracts';
import { api } from '@/api/client';
import { plainError } from '@/lib/plainError';
import { mergeVote } from './Scorecard';

/**
 * Evolution step 3: the admin API of the autonomous loop (/evolve/*) for the Evolution page and Settings › Evolution.
 * Protected (evolve/protected.txt): the client lives in the same directory as the UI so nothing outside it can turn Pause or a vote into a no-op.
 * Every call is administrators-only; the pages do not call it for anyone else.
 */

/** PUT /evolve/settings. `patch` carries only the fields that changed: an empty patch is a 400. */
export const saveSettings = (patch: EvolveSettingsPatch4) => api<EvolveSettingsDto>('PUT', '/evolve/settings', patch);
/** POST /evolve/pause {paused:true, reason}: the kill switch (reason 1..200 characters). */
export const pause = (reason: string) => api<EvolveSettingsDto>('POST', '/evolve/pause', { paused: true, reason });
/** POST /evolve/pause {paused:false}. */
export const resume = () => api<EvolveSettingsDto>('POST', '/evolve/pause', { paused: false });
/** PUT /evolve/changes/:mission/thumb; `null` takes the vote back. A down vote asks the runner for a revert. */
export const vote = (mission: string, v: EvolveVote | null) => api<{ change: EvolveChangeDto }>('PUT', `/evolve/changes/${encodeURIComponent(mission)}/thumb`, { vote: v });

/* ------------------------------------------------------------------------------------------------------------------------ */
/* Evolution step 4 (Task 7): strategies, bench runs, the self-improvement switch and rollback.                              */
/* TEMPORARY web-side shapes: Task 1 adds StrategyDto, BenchRunDto, BenchResultDto and the new EvolveSettings fields to       */
/* shared/contracts/src/evolve-loop.ts. At merge these are replaced by the shared contracts (import them from '@contracts'),  */
/* and the normalizers below shrink to the documented envelope. Every guess about a field name lives in this block.           */
/* ------------------------------------------------------------------------------------------------------------------------ */
export type StrategyState = 'candidate' | 'active' | 'refused' | 'retired';
/** A row of evolve_strategies (camelCased). `proposedBy` is 'seed', 'gm' or an administrator's user id. */
export interface StrategyDto {
  version: number;
  parentVersion: number | null;
  engineerGuidance: string;
  ideaGuidance: string;
  rationale: string;
  proposedBy: string;
  state: StrategyState;
  createdAt: string;
  decidedAt: string | null;
  decisionReason: string | null;
  /** the decision's aggregate scores (Task 1's StrategyBench); never per-task holdout results. Read defensively, see scoreOf() */
  bench: StrategyBench | null;
  /** S4-R17, set by the server: a rollback may pick it (the seed or a retired version; never the active one itself) */
  canActivate?: boolean;
}
export interface StrategyBench {
  benchBase: string;
  trainSolved: number; trainTotal: number;
  holdoutSolved: number | null; holdoutTotal: number | null;
  engineerSeconds: number;
  runIds: string[];
}
export type BenchSplit = 'train' | 'holdout';
export type BenchState = 'running' | 'done' | 'stopped' | 'error';
/** One task of a train run (C9: holdout runs carry no per-task results). */
export interface BenchResultDto { taskId: string; solved: boolean; failedStep: string | null; engineerSeconds: number; filesChanged: number }
export interface BenchRunDto {
  id: string;
  strategyVersion: number;
  split: BenchSplit;
  benchBase: string;
  state: BenchState;
  solved: number;
  total: number;
  engineerSeconds: number;
  startedAt: string;
  endedAt: string | null;
  purpose: 'cycle' | 'manual';
  /** per task, train runs only; null for a holdout run (C9) */
  results?: BenchResultDto[] | null;
}
/** EvolveSettings with the step 4 fields. Optional until the merge: undefined reads as the defaults (off, 1 cycle a day). */
export type EvolveSettings4 = EvolveSettings & { selfImproveEnabled?: boolean; benchCyclesPerDay?: number; lastRollbackAt?: string | null };
export type EvolveSettingsPatch4 = EvolveSettingsPatch & { selfImproveEnabled?: boolean; benchCyclesPerDay?: number };
/** The benchmark cycles ceiling (S4-R11: 1 a day by default, ceiling 2). Replace with the shared constant at merge. */
export const BENCH_CYCLES = { min: 0, max: 2, default: 1 } as const;
export const selfImproveOf = (s: EvolveSettings): boolean => (s as EvolveSettings4).selfImproveEnabled === true;
export const benchCyclesOf = (s: EvolveSettings): number => { const n = (s as EvolveSettings4).benchCyclesPerDay; return typeof n === 'number' && Number.isFinite(n) ? n : BENCH_CYCLES.default; };
export const lastRollbackOf = (s: EvolveSettings): string | null => (s as EvolveSettings4).lastRollbackAt ?? null;

/** GET /evolve/strategies: StrategyDto[] newest first (at most 50). A `{strategies}` envelope is accepted too. */
const strategiesOf = (r: unknown): StrategyDto[] => (Array.isArray(r) ? r : ((r as { strategies?: StrategyDto[] } | null)?.strategies ?? [])) as StrategyDto[];
/** GET /evolve/bench-runs: the latest 30 BenchRunDto. A `{runs}` envelope is accepted too. */
const runsOf = (r: unknown): BenchRunDto[] => (Array.isArray(r) ? r : ((r as { runs?: BenchRunDto[] } | null)?.runs ?? [])) as BenchRunDto[];
/** POST /evolve/strategies/:version/activate: the rollback (administrators; 400 never active, 404 unknown, 409 a cycle's bench run is running). */
export const activateStrategy = (version: number) => api<unknown>('POST', `/evolve/strategies/${encodeURIComponent(String(version))}/activate`, {});

interface Loaded<T> { data: T | null; error: string | null }

export function useEvolveSettings() {
  const [n, setN] = useState(0);
  const [st, setSt] = useState<Loaded<EvolveSettingsDto>>({ data: null, error: null });
  useEffect(() => {
    let live = true;
    api<EvolveSettingsDto>('GET', '/evolve/settings').then((d) => { if (live) setSt({ data: d, error: null }); })
      .catch((e) => { if (live) setSt((x) => ({ data: x.data, error: plainError(e) })); });
    return () => { live = false; };
  }, [n]);
  /** a write returns the new settings: show them without another request */
  const apply = useCallback((d: EvolveSettingsDto) => setSt({ data: d, error: null }), []);
  return { ...st, apply, refresh: useCallback(() => setN((x) => x + 1), []) };
}

export function useEvolveScorecard(days: number) {
  const [n, setN] = useState(0);
  const [st, setSt] = useState<Loaded<EvolveScorecardDto>>({ data: null, error: null });
  useEffect(() => {
    let live = true;
    api<EvolveScorecardDto>('GET', `/evolve/scorecard?days=${days}`).then((d) => { if (live) setSt({ data: d, error: null }); })
      .catch((e) => { if (live) setSt((x) => ({ data: x.data, error: plainError(e) })); });
    return () => { live = false; };
  }, [days, n]);
  /** a vote returns the changed row: only the row of that mission, commit and outcome takes it (one mission can have several rows) */
  const patchChange = useCallback((c: EvolveChangeDto) => setSt((x) => (x.data ? { ...x, data: { ...x.data, changes: mergeVote(x.data.changes, c) } } : x)), []);
  return { ...st, patchChange, refresh: useCallback(() => setN((x) => x + 1), []) };
}

/** Strategies and bench runs for the Strategy section and the rollback select. `loading` is true while a (re)load is in flight. */
export function useEvolveStrategy() {
  const [n, setN] = useState(0);
  const [st, setSt] = useState<Loaded<{ strategies: StrategyDto[]; runs: BenchRunDto[] }> & { loading: boolean }>({ data: null, error: null, loading: true });
  useEffect(() => {
    let live = true;
    setSt((x) => ({ ...x, error: null, loading: true }));
    Promise.all([api<unknown>('GET', '/evolve/strategies'), api<unknown>('GET', '/evolve/bench-runs')])
      .then(([s, r]) => { if (live) setSt({ data: { strategies: strategiesOf(s), runs: runsOf(r) }, error: null, loading: false }); })
      .catch((e) => { if (live) setSt((x) => ({ data: x.data, error: plainError(e), loading: false })); });
    return () => { live = false; };
  }, [n]);
  return { ...st, refresh: useCallback(() => setN((x) => x + 1), []) };
}
