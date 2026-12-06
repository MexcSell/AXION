import { useEffect, useState } from 'react';
import { FileBox, GitBranch, Package, RefreshCw } from 'lucide-react';
import type { ArtifactDetailDto, ArtifactsDto, ReleasesDto } from '@contracts';
import { api } from '@/api/client';
import { TopBoard, FrameBody } from '@/components/layout/PageFrame';
import { Panel } from '@/components/ui/Panel';
import { useTab } from '@/hooks/useTab';
import { plainError } from '@/lib/plainError';
import { isAdmin, useMe } from '@/store/auth';

function useRecords<T>(path: string, token = 0) {
  // the records are kept with the path they came from, so a refresh of the same path keeps showing them
  const [loaded, setLoaded] = useState<{ path: string; value: T }>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    setError('');
    api<T>('GET', path, undefined, { signal: stop.signal })
      .then(result => { if (!stop.signal.aborted) setLoaded({ path, value: result }); })
      .catch(e => { if (!stop.signal.aborted) setError(plainError(e)); });
    return () => stop.abort();
  }, [path, revision, token]);
  const data = loaded?.path === path ? loaded.value : undefined;
  return { data, error, refresh: () => setRevision(n => n + 1) };
}

/** shown above records kept from an earlier load when a refresh of them failed */
function StaleAlert({ name, error, onRetry }: { name: string; error: string; onRetry: () => void }) {
  return <div role="alert" data-stale={name}>Refresh failed, the records shown may be out of date: {error}{' '}
    <button className="btn sm" data-stale-retry onClick={onRetry}>Retry</button></div>;
}

/** refreshToken: bumped by the Artifacts Refresh, so the open version list is read again together with the list */
function Versions({ id, refreshToken }: { id: string; refreshToken: number }) {
  const { data, error, refresh } = useRecords<ArtifactDetailDto>('/artifacts/' + encodeURIComponent(id), refreshToken);
  if (error && !data) return <div role="alert">{error} <button className="btn sm" onClick={refresh}>Retry</button></div>;
  if (!data) return <span role="status">Loading versions…</span>;
  return <>
    {error && <StaleAlert name="versions" error={error} onRetry={refresh} />}
    {data.versions.length === 0 ? (error ? null : <p>No versions have been recorded.</p>) :
      <ul data-versions>{data.versions.map(v => <li key={v.version}>v{v.version} · {v.mediaType} · {v.sizeBytes.toLocaleString()} bytes · {v.producer}
        <div className="mono dim" style={{ overflowWrap: 'anywhere' }}>SHA-256 {v.sha256}</div></li>)}</ul>}
  </>;
}

function ArtifactLibrary() {
  const { data, error, refresh } = useRecords<ArtifactsDto>('/artifacts');
  const [selected, setSelected] = useState('');
  const [refreshToken, setRefreshToken] = useState(0);
  const refreshAll = () => { refresh(); setRefreshToken(n => n + 1); };
  return <Panel title="Artifacts" icon={FileBox} actions={<button className="btn sm" onClick={refreshAll}><RefreshCw size={14} />Refresh</button>}>
    {error && data && <StaleAlert name="artifacts" error={error} onRetry={refresh} />}
    {error && !data ? <span role="alert" data-artifacts-error>{error} <button className="btn sm" data-artifacts-retry onClick={refresh}>Retry</button></span> : !data ? <span role="status">Loading artifacts…</span> : data.artifacts.length === 0 ? (error ? null : <p>No artifacts have been recorded.</p>) :
      data.artifacts.map(a => <div className="subpanel" key={a.id}>
        <button className="btn ghost" aria-expanded={selected === a.id} onClick={() => setSelected(selected === a.id ? '' : a.id)}>{a.name} · {a.versionCount} {a.versionCount === 1 ? 'version' : 'versions'}</button>
        {selected === a.id && <Versions id={a.id} refreshToken={refreshToken} />}
      </div>)}
  </Panel>;
}

function Releases() {
  const { data, error, refresh } = useRecords<ReleasesDto>('/releases');
  return <Panel title="Releases" icon={GitBranch} actions={<button className="btn sm" onClick={refresh}><RefreshCw size={14} />Refresh</button>}>
    {error && data && <StaleAlert name="releases" error={error} onRetry={refresh} />}
    {error && !data ? <span role="alert" data-releases-error>{error} <button className="btn sm" data-releases-retry onClick={refresh}>Retry</button></span> : !data ? <span role="status">Loading releases…</span> : data.releases.length === 0 ? (error ? null : <p>No releases have been recorded.</p>) :
      data.releases.map(r => <div className="subpanel" key={r.id}><b>{r.version}{data.lastGood?.releaseId === r.id && ' · last good'}</b><p>{r.what}</p>
        <small>{r.releasedByName} · {new Date(r.createdAt).toLocaleString()}</small></div>)}
  </Panel>;
}

export default function ResultsPage() {
  const [tab, setTab, tabs] = useTab('results');
  const admin = isAdmin(useMe());
  return <div className="page">
    <TopBoard title="Results & Versions" icon={Package} help="results.tabs" sub="Recorded artifacts, versions and releases."
      tabs={{ tabs, value: tab, onChange: setTab, icons: [FileBox, GitBranch], ariaLabel: 'Results views' }} />
    <FrameBody tab={tab} panel={false}>{admin ? tab === 'Library' ? <ArtifactLibrary /> : <Releases /> : <Panel title="Results">Administrator access is required to view these records.</Panel>}</FrameBody>
  </div>;
}
