import { useCallback, useEffect, useState } from 'react';
import type { EvolveChangeDto, EvolveScorecardDto, EvolveSettingsDto, EvolveSettingsPatch, EvolveVote } from '@contracts';
import { api } from '@/api/client';
import { plainError } from '@/lib/plainError';
import { mergeVote } from './Scorecard';

/**
 * Evolution step 3: the admin API of the autonomous loop (/evolve/*) for the Evolution page and Settings › Evolution.
 * Protected (evolve/protected.txt): the client lives in the same directory as the UI so nothing outside it can turn Pause or a vote into a no-op.
 * Every call is administrators-only; the pages do not call it for anyone else.
 */

/** PUT /evolve/settings. `patch` carries only the fields that changed: an empty patch is a 400. */
export const saveSettings = (patch: EvolveSettingsPatch) => api<EvolveSettingsDto>('PUT', '/evolve/settings', patch);
/** POST /evolve/pause {paused:true, reason}: the kill switch (reason 1..200 characters). */
export const pause = (reason: string) => api<EvolveSettingsDto>('POST', '/evolve/pause', { paused: true, reason });
/** POST /evolve/pause {paused:false}. */
export const resume = () => api<EvolveSettingsDto>('POST', '/evolve/pause', { paused: false });
/** PUT /evolve/changes/:mission/thumb; `null` takes the vote back. A down vote asks the runner for a revert. */
export const vote = (mission: string, v: EvolveVote | null) => api<{ change: EvolveChangeDto }>('PUT', `/evolve/changes/${encodeURIComponent(mission)}/thumb`, { vote: v });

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
