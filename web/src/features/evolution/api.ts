import { useCallback, useEffect, useState } from 'react';
import type { BenchRunDto, EvolveChangeDto, EvolveScorecardDto, EvolveSettingsDto, EvolveSettingsPatch, EvolveVote, StrategyActivateDto, StrategyDto } from '@contracts';
import { api } from '@/api/client';
import { plainError } from '@/lib/plainError';
import { mergeVote } from './Scorecard';

/**
 * Evolution step 3: the admin API of the autonomous loop (/evolve/*) for the Evolution page and Settings › Evolution.
 * Protected (evolve/protected.txt): the client lives in the same directory as the UI so nothing outside it can turn Pause or a vote into a no-op.
 * Every call is administrators-only; the pages do not call it for anyone else.
 */

/**
 * PUT /evolve/settings. `patch` carries only the fields that changed: an empty patch is a 400.
 * Step 5: `attackerEnabled` (TEMPORARY intersection until Task 2's EvolveSettingsPatch carries it; see Attack.tsx).
 */
export const saveSettings = (patch: EvolveSettingsPatch & { attackerEnabled?: boolean }) => api<EvolveSettingsDto>('PUT', '/evolve/settings', patch);
/** POST /evolve/pause {paused:true, reason}: the kill switch (reason 1..200 characters). */
export const pause = (reason: string) => api<EvolveSettingsDto>('POST', '/evolve/pause', { paused: true, reason });
/** POST /evolve/pause {paused:false}. */
export const resume = () => api<EvolveSettingsDto>('POST', '/evolve/pause', { paused: false });
/** PUT /evolve/changes/:mission/thumb; `null` takes the vote back. A down vote asks the runner for a revert. */
export const vote = (mission: string, v: EvolveVote | null) => api<{ change: EvolveChangeDto }>('PUT', `/evolve/changes/${encodeURIComponent(mission)}/thumb`, { vote: v });

/* Evolution step 4 (Task 7): strategies, bench runs and the rollback (the types are the shared contracts). */

/** POST /evolve/strategies/:version/activate: the rollback (administrators; 400 never active, 404 unknown, 409 a cycle's bench run is running). */
export const activateStrategy = (version: number) => api<StrategyActivateDto>('POST', `/evolve/strategies/${encodeURIComponent(String(version))}/activate`, {});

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
    Promise.all([api<StrategyDto[]>('GET', '/evolve/strategies'), api<BenchRunDto[]>('GET', '/evolve/bench-runs')])
      .then(([s, r]) => { if (live) setSt({ data: { strategies: s, runs: r }, error: null, loading: false }); })
      .catch((e) => { if (live) setSt((x) => ({ data: x.data, error: plainError(e), loading: false })); });
    return () => { live = false; };
  }, [n]);
  return { ...st, refresh: useCallback(() => setN((x) => x + 1), []) };
}
