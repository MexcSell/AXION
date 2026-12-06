import { Link } from 'react-router-dom';
import { Boxes } from 'lucide-react';
import { useAgentInstances } from '@/api/agents';
import { EmptyState } from '@/components/ui/EmptyState';
import { InstanceStateChip } from '@/components/ui/Chips';
import { useData, useVisibleMissions, loadSnapshot } from '@/store/data';
import { isApi } from '@/api/mode';
import { AGENT_BY_ID } from '@/data/agents';
import type { InstanceState } from '@/data/types';

export function AgentInstances({ agentId }: { agentId?: string }) {
  const records = useAgentInstances(agentId);
  const missions = useVisibleMissions();
  // api mode: rows are kept only when their mission is in the snapshot; until it has loaded, no rows does not mean "no instances"
  const loaded = useData((s) => s.loaded);
  const loadError = useData((s) => s.loadError);
  const missionsState: 'ready' | 'loading' | 'error' = !isApi() || loaded ? 'ready' : loadError ? 'error' : 'loading';
  const retryMissions = () => void loadSnapshot().catch(() => undefined);
  // a first load that fails has nothing to show; a failed refresh keeps the earlier rows (useRead keeps them) under an alert
  if (records.error && !records.data) return <div role="alert">{records.error} <button className="btn sm" onClick={records.retry}>Retry</button></div>;
  if (!records.data) return <span role="status">Loading instances…</span>;
  if (missionsState === 'loading') return <span role="status" data-instances-missions-loading>Loading missions…</span>;
  if (missionsState === 'error') return <div role="alert" data-instances-missions-error>Missions not loaded: {loadError} <button type="button" className="btn sm" onClick={retryMissions}>Retry</button></div>;
  const stale = records.error
    ? <div role="alert" data-stale="instances">Refresh failed, the instances shown may be out of date. <button className="btn sm" onClick={records.retry}>Retry</button></div>
    : null;
  const visible = new Map(missions.filter(m => !m.demo).map(m => [m.id, m]));
  const rows = records.data.filter(i => !i.simulated && visible.has(i.missionId) && (agentId || !i.endedAt));
  // after a failed refresh, the plain empty state would state as fact what the alert says may be out of date
  if (!rows.length && stale) return <>{stale}<p className="muted" data-stale-empty="instances">None in the last successful load.</p></>;
  if (!rows.length) return <>{stale}<EmptyState icon={Boxes} title={agentId ? 'No recorded instances' : 'No live instances'} /></>;
  return <>{stale}<div className="table-wrap"><table className="table" data-live-instances>
    <thead><tr><th>Instance</th><th>Agent</th><th>Mission</th><th>Task</th><th>State</th><th>Pinned version</th><th>Progress</th></tr></thead>
    <tbody>{rows.map(i => <tr key={i.id} data-instance={i.id} data-agent={i.agentId}>
      <td className="mono">{i.id}</td><td><Link to={`/agents/${i.agentId}`}>{AGENT_BY_ID[i.agentId]?.name ?? i.agentId}</Link></td>
      <td><Link to={`/missions/${i.missionId}?tab=hierarchy&agent=${i.agentId}`}>{visible.get(i.missionId)?.title}</Link></td>
      <td>{i.task}</td><td><InstanceStateChip state={i.state as InstanceState} size="sm" /></td><td data-pinned>{i.versionLabel}</td><td>{i.progress}%</td>
    </tr>)}</tbody>
  </table></div></>;
}
