import { Loader2, CloudOff, RotateCcw } from 'lucide-react';
import '@/theme/pages/chat.css';
import { EmptyState } from '@/components/ui/EmptyState';
import { isApi } from '@/api/mode';
import { partState, retryPart, useMissionControl, type Part } from '@/api/missionControl';

/**
 * api mode (Stage 6): a part of a mission's server data that is still loading, or whose load failed, is shown as such,
 * never as an empty result. Returns null when the part is ready (or in demo mode), so the caller renders its content.
 */
export function usePartStatus(missionId: string, part: Part, what: string) {
  const entry = useMissionControl(missionId, [part]);
  if (!isApi()) return null;
  const st = partState(entry, part);
  if (st === 'ready') return null;
  if (st === 'loading') return <div className="part-status" data-part={part} data-state="loading" role="status"><EmptyState icon={Loader2} title={`Loading ${what}…`} body="Reading it from the AXION server." /></div>;
  return (
    <div className="part-status" data-part={part} data-state="error" role="alert">
      <EmptyState icon={CloudOff} title={`Could not load ${what}`} body={<>{entry?.errors?.[part]} It is retried automatically; nothing here means "empty".</>}
        action={<button className="btn" onClick={() => retryPart(missionId, part)}><RotateCcw size={14} />Retry</button>} />
    </div>
  );
}

/**
 * api mode: the part was loaded before but its latest reload failed. The kept content stays shown; this note (rendered
 * above it, also above an empty state) says it may be out of date, with the error and Retry. Null otherwise.
 */
export function usePartStale(missionId: string, part: Part, what: string) {
  const entry = useMissionControl(missionId, [part]);
  if (!isApi()) return null;
  const err = entry?.errors?.[part];
  if (!err || partState(entry, part) !== 'ready') return null;
  return (
    <div className="row part-stale" data-part={part} data-state="stale" role="alert"
      style={{ gap: 8, padding: '6px 10px', margin: '0 0 8px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 12.5, flex: 'none' }}>
      <CloudOff size={14} className="warn" aria-hidden />
      <span style={{ flex: 1, minWidth: 0 }}>{what[0].toUpperCase() + what.slice(1)} not refreshed: {err}. What is shown may be out of date.</span>
      <button type="button" className="btn sm" onClick={() => retryPart(missionId, part)}><RotateCcw size={14} />Retry</button>
    </div>
  );
}
