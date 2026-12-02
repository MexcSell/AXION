import { useCallback, useEffect, useState } from 'react';
import type { AgentSkillsDto, SkillCompareDto } from '@contracts';
import { api, ApiFailure } from './client';
import { isApi } from './mode';

/** c72: the skill vector of one agent (api mode), and a comparison of two (distinguishable or indistinguishable per class). Read only. */
interface St<T> { data: T | null; error: string | null; loading: boolean }
/** The state plus the path its data/error belong to, so an answer for another agent is never shown under the current one. */
interface Held<T> extends St<T> { path: string | null }
/** Pure: data and error only when they belong to `path`; otherwise nothing yet, loading while a read for `path` is due. */
export function forPath<T>(s: Held<T>, path: string | null, apiMode: boolean): St<T> {
  if (s.path === path) return { data: s.data, error: s.error, loading: s.loading };
  return { data: null, error: null, loading: !!path && apiMode };
}
function useGet<T>(path: string | null, pick: (b: any) => T): St<T> & { reload: () => void } {
  const [s, set] = useState<Held<T>>({ path, data: null, error: null, loading: !!path && isApi() });
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    if (!path || !isApi()) { set({ path, data: null, error: null, loading: false }); return; }
    let live = true;
    // keep the previous answer only when it is for this same path (a reload); never carry another path's data or error over
    set((x) => (x.path === path ? { ...x, loading: true } : { path, data: null, error: null, loading: true }));
    api<unknown>('GET', path)
      .then((b) => { if (live) set({ path, data: pick(b), error: null, loading: false }); })
      .catch((e) => { if (live) set({ path, data: null, error: e instanceof ApiFailure ? e.message : 'Could not load the skill ratings.', loading: false }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, n]);
  return { ...forPath(s, path, isApi()), reload };
}
export const useAgentSkills = (agentId: string) => useGet<AgentSkillsDto>(`/agents/${encodeURIComponent(agentId)}/skills`, (b) => b.skills);
export const useSkillCompare = (agentId: string, withId: string | null) =>
  useGet<SkillCompareDto>(withId ? `/agents/${encodeURIComponent(agentId)}/skills/compare?with=${encodeURIComponent(withId)}` : null, (b) => b.compare);
