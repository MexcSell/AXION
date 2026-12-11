import { useCallback, useEffect, useState } from 'react';
import type { BenchRunDto, EvolveChangeDto, EvolveScorecardDto, EvolveSettingsDto, EvolveSettingsPatch, EvolveVote, PopulationDto, AnyStepRules, StepDto, StepPhase, StepRequestParams, StepRules2, StrategyActivateDto, StrategyDto } from '@contracts';
import { api, ApiFailure } from '@/api/client';
import { plainError } from '@/lib/plainError';
import { mergeVote } from './Scorecard';

/**
 * Evolution step 3: the admin API of the autonomous loop (/evolve/*) for the Evolution page and Settings › Evolution.
 * Protected (evolve/protected.txt): the client lives in the same directory as the UI so nothing outside it can turn Pause or a vote into a no-op.
 * Every call is administrators-only; the pages do not call it for anyone else.
 */

/**
 * PUT /evolve/settings. `patch` carries only the fields that changed: an empty patch is a 400.
 * Step 5: `attackerEnabled` (the Attacker switch) is one of its fields.
 */
export const saveSettings = (patch: EvolveSettingsPatch) => api<EvolveSettingsDto>('PUT', '/evolve/settings', patch);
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

/**
 * Step 7 (Task 5): GET /evolve/population for the Population card (the pool, the lineage, the last draws, the live counts per version).
 * Loaded with the Strategy section, not when the card opens, so the switch can name the pool size. `forbidden`: the server answered 403
 * (anyone but an administrator): the card and its switch are not shown at all, and no error either.
 */
export function useEvolvePopulation() {
  const [n, setN] = useState(0);
  const [st, setSt] = useState<Loaded<PopulationDto> & { loading: boolean; forbidden: boolean }>({ data: null, error: null, loading: true, forbidden: false });
  useEffect(() => {
    let live = true;
    setSt((x) => ({ ...x, error: null, loading: true }));
    api<PopulationDto>('GET', '/evolve/population')
      .then((d) => { if (live) setSt({ data: d, error: null, loading: false, forbidden: false }); })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiFailure && e.status === 403) setSt({ data: null, error: null, loading: false, forbidden: true });
        else setSt((x) => ({ ...x, error: plainError(e), loading: false }));
      });
    return () => { live = false; };
  }, [n]);
  return { ...st, refresh: useCallback(() => setN((x) => x + 1), []) };
}

/* Evolution step 15 (Task 11): the steps of the evolution process (/evolve/steps, administrators only; the shapes are the contract's). */

/**
 * PUT /evolve/steps/:n: creates or edits a draft (the design waits for the scrub; 409 once the step is past draft). Step 16 (S16-R2): `rules` is the draft's
 * rules (schema 2, no pin field); the server checks them again with the contract.
 */
export const saveStepDraft = (n: number, d: { title: string; goal: string; designMd: string; rules?: StepRules2 }) => api<StepDto>('PUT', `/evolve/steps/${encodeURIComponent(String(n))}`, d);
/**
 * POST /evolve/steps/:n/freeze: files the owner's F1 request (ruling R6); the runner records the rules and the code pins within a tick.
 * Without `rules` it freezes the draft's stored rules (step 16); with them, the typed rules (step 15's form). 403 for anyone but the first
 * administrator, 409 while the design waits for the scrub or the rules are final, 400 invalid rules.
 */
export const freezeStep = (n: number, rules?: AnyStepRules) => api<StepDto>('POST', `/evolve/steps/${encodeURIComponent(String(n))}/freeze`, rules ? { rules } : {});
/** POST /evolve/steps/:n/retry: the owner's retry of a failed phase (attempt below 3); the runner files the next attempt. 409 in any other state. */
export const retryStepPhase = (n: number, phase: StepPhase) => api<StepDto>('POST', `/evolve/steps/${encodeURIComponent(String(n))}/retry`, { phase });
/** POST /evolve/steps/:n/stop: the owner's stop of a running build (409 when `build` is not running). */
export const stopStepBuild = (n: number) => api<StepDto>('POST', `/evolve/steps/${encodeURIComponent(String(n))}/stop`, {});
/** POST /evolve/steps/:n/close: the owner's close (the step is ready) or abandon (a draft or a frozen step; 409 while a build runs). */
export const closeStep = (n: number, outcome: 'closed' | 'abandoned') => api<StepDto>('POST', `/evolve/steps/${encodeURIComponent(String(n))}/close`, { outcome });
/** POST /evolve/steps/:n/requests: a function request for the runner (F3..F6 only; F1 goes through freezeStep). Answers the step. */
export const requestStepFunction = (n: number, p: Exclude<StepRequestParams, { fn: 'F1' }>) => api<StepDto>('POST', `/evolve/steps/${encodeURIComponent(String(n))}/requests`, p);

/** GET /evolve/steps (newest first). `forbidden`: the server answered 403 (not an administrator). `apply` puts a step a write answered into the list. */
export function useEvolveSteps() {
  const [n, setN] = useState(0);
  const [st, setSt] = useState<Loaded<StepDto[]> & { loading: boolean; forbidden: boolean }>({ data: null, error: null, loading: true, forbidden: false });
  useEffect(() => {
    let live = true;
    setSt((x) => ({ ...x, error: null, loading: true }));
    api<StepDto[]>('GET', '/evolve/steps')
      .then((d) => { if (live) setSt({ data: Array.isArray(d) ? d : [], error: null, loading: false, forbidden: false }); })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiFailure && e.status === 403) setSt({ data: null, error: null, loading: false, forbidden: true });
        else setSt((x) => ({ ...x, error: plainError(e), loading: false }));
      });
    return () => { live = false; };
  }, [n]);
  const apply = useCallback((s: StepDto) => setSt((x) => {
    const rest = (x.data ?? []).filter((y) => y.number !== s.number);
    return { ...x, data: [s, ...rest].sort((a, b) => b.number - a.number), error: null, forbidden: false };
  }), []);
  return { ...st, apply, refresh: useCallback(() => setN((x) => x + 1), []) };
}

/**
 * GET /evolve/steps/:n: one step, read again while `poll` is true (the runner serves a request within a tick, so an open request is
 * followed every 10 s). `apply` takes the step a write answered, so the page needs no second read.
 */
export function useEvolveStep(n: number | null, poll = false) {
  const [k, setK] = useState(0);
  const [st, setSt] = useState<Loaded<StepDto> & { loading: boolean }>({ data: null, error: null, loading: n != null });
  useEffect(() => {
    if (n == null) { setSt({ data: null, error: null, loading: false }); return; }
    let live = true;
    setSt((x) => ({ data: x.data && x.data.number === n ? x.data : null, error: null, loading: true }));
    api<StepDto>('GET', `/evolve/steps/${encodeURIComponent(String(n))}`)
      .then((d) => { if (live) setSt({ data: d, error: null, loading: false }); })
      .catch((e) => { if (live) setSt((x) => ({ data: x.data, error: plainError(e), loading: false })); });
    return () => { live = false; };
  }, [n, k]);
  useEffect(() => {
    if (n == null || !poll) return;
    let live = true;
    const t = window.setInterval(() => {
      api<StepDto>('GET', `/evolve/steps/${encodeURIComponent(String(n))}`).then((d) => { if (live) setSt({ data: d, error: null, loading: false }); }).catch(() => { /* the next tick tries again */ });
    }, 10_000);
    return () => { live = false; window.clearInterval(t); };
  }, [n, poll]);
  const apply = useCallback((s: StepDto) => setSt({ data: s, error: null, loading: false }), []);
  return { ...st, apply, refresh: useCallback(() => setK((x) => x + 1), []) };
}
