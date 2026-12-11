import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sparkles, CircleCheck, Undo2, CircleX, Timer, OctagonX, Activity, ListChecks, RefreshCw, MessagesSquare, Footprints } from 'lucide-react';
import { TopBoard, FrameBody, type KpiItem } from '@/components/layout/PageFrame';
import { Panel } from '@/components/ui/Panel';
import { EmptyState } from '@/components/ui/EmptyState';
import { LiveStatus } from '@/components/ui/LiveStatus';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { useTab } from '@/hooks/useTab';
import { isAdmin, useMe } from '@/store/auth';
import { useUI } from '@/store/ui';
import { plainError } from '@/lib/plainError';
import type { EvolveChangeDto, EvolveVote } from '@contracts';
import { useEvolveScorecard, useEvolveSettings, useEvolveStrategy, useEvolveSteps, vote } from './api';
import { ScorecardView, ChangesList, fmtDuration } from './Scorecard';
import { StrategyPanel } from './StrategyPanel';
import { ChatQualityView } from './ChatQuality';
import { StepsPanel, useIsOwner } from './Steps';
import { needsOwner } from './StepPhases';
import '@/theme/pages/evolve.css';

const DAYS = 14;

/** The Evolution page (/evolve): what AXION changed in itself, the scorecard and the thumbs; step 4 adds the Strategy section to the Scorecard tab. Administrators only. Protected (evolve/protected.txt). */
export default function EvolvePage() {
  const admin = isAdmin(useMe());
  return admin ? <EvolveBody /> : <Denied />;
}

function Denied() {
  return (
    <div className="page">
      <TopBoard icon={Sparkles} title="Evolution" help="evolve.page" sub="What AXION changed in itself, its scorecard and thumbs." />
      <FrameBody tab="Evolution" panel={false}>
        <Panel title="Evolution">Administrator access is required to see what AXION changed in itself.</Panel>
      </FrameBody>
    </div>
  );
}

function EvolveBody() {
  const [tab, setTab, tabs] = useTab('evolve');
  const { data, error, patchChange, refresh } = useEvolveScorecard(DAYS);
  const strategy = useEvolveStrategy();
  // step 16 (S16-R8): the steps are read here so the Steps tab can show the attention badge (a step that waits on the owner); display only, no notification
  const steps = useEvolveSteps();
  const owner = useIsOwner();
  const { refresh: refreshSteps } = steps;
  useEffect(() => { const t = window.setInterval(refreshSteps, 30_000); return () => window.clearInterval(t); }, [refreshSteps]);
  const attention = owner ? (steps.data ?? []).filter(needsOwner).length : 0;
  // step 5: whether the Attacker is on, for the scorecard's attack line ("Attacker off" instead of zeros); unknown while it loads or fails
  const evolveSettings = useEvolveSettings();
  const attackerOn = evolveSettings.data ? evolveSettings.data.settings.attackerEnabled === true : null;
  // step 6: the same for the Outcome check (the scorecard's "Outcome check off") and the Daily chat check (the Chat quality tab's tag)
  const outcomeOn = evolveSettings.data ? evolveSettings.data.settings.outcomeEnabled === true : null;
  const chatCheckOn = evolveSettings.data ? evolveSettings.data.settings.chatCheckEnabled === true : null;
  const toast = useUI((s) => s.toast);
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);

  const kpis = useMemo<KpiItem[]>(() => {
    const sum = (k: 'live' | 'rolledBack' | 'rejected') => (data ? data.perDay.slice(-7).reduce((n, d) => n + d[k], 0) : 0);
    const wait = data ? undefined : (error ? 'unavailable' : 'Loading…');
    return [
      { key: 'live', icon: CircleCheck, value: sum('live'), label: 'Live, 7 days', color: 'var(--good)', text: wait },
      { key: 'rb', icon: Undo2, value: sum('rolledBack'), label: 'Rolled back, 7 days', color: 'var(--warn)', text: wait },
      { key: 'rej', icon: CircleX, value: sum('rejected'), label: 'Rejected, 7 days', color: 'var(--bad)', text: wait },
      { key: 'med', icon: Timer, value: 0, label: 'Median time to rollback', color: 'var(--info)', text: data ? fmtDuration(data.rollback.medianS) : wait },
    ];
  }, [data, error]);

  const onVote = async (c: EvolveChangeDto, v: EvolveVote | null) => {
    if (!c.mission) return;
    setBusyId(c.mission);
    try { const r = await vote(c.mission, v); patchChange(r.change); }
    catch (e) { toast({ tone: 'error', title: 'Vote not saved', body: plainError(e) }); }
    finally { setBusyId(null); }
  };

  const scoreError = (
    <LiveStatus kind="error" data-scorecard-error="">
      <EmptyState icon={Sparkles} title="Could not load the scorecard" body={error ?? ''} action={<button type="button" className="btn sm" onClick={refresh} data-scorecard-retry=""><RefreshCw size={13} aria-hidden />Retry</button>} />
    </LiveStatus>
  );

  return (
    <div className="page">
      <TopBoard icon={Sparkles} title="Evolution" help="evolve.page" sub="What AXION changed in itself: the last 14 days, the runner and every change with its thumbs." kpis={kpis}
        tabs={{ tabs, value: tab, onChange: setTab, icons: [Activity, ListChecks, MessagesSquare, Footprints], ariaLabel: 'Evolution sections', counts: attention > 0 ? { Steps: attention } : undefined }}
        toolbar={<span className="evo-help-tab">{attention > 0 && <button type="button" className="chip sm stp-attn" style={{ ['--h' as string]: 38 }} onClick={() => setTab('Steps')} title="A step waits for you: open the Steps tab" aria-label={`${attention} ${attention === 1 ? 'step waits' : 'steps wait'} for you`} data-evolve-attention=""><OctagonX size={11} aria-hidden />{attention}</button>}{tab === 'Changes' ? <HelpTrigger k="evolve.changes" /> : tab === 'Chat quality' ? <HelpTrigger k="evolve.chatquality" /> : tab === 'Steps' ? <HelpTrigger k="evolve.steps" /> : <HelpTrigger k="evolve.scorecard" />}{tab === 'Changes' && <HelpTrigger k="evolve.thumbs" />}</span>} />
      {/* step 5 final: the Changes tab is no scroller itself; the list scrolls in its own bounded region (focusable, labelled), so a
          long list never makes the page scroll */}
      <FrameBody tab={tab} panel={false} scroll={tab !== 'Changes'}>
        {tab === 'Steps'
          ? <StepsPanel list={steps} />
          : tab === 'Chat quality'
          ? (!data
            ? (error ? scoreError : <LiveStatus className="dim">Loading…</LiveStatus>)
            : <ChatQualityView chat={data.runner?.chat} checkOn={chatCheckOn} />)
          : tab === 'Changes'
          ? (!data
            ? (error ? scoreError : <LiveStatus className="dim">Loading…</LiveStatus>)
            : (
              <div className="fit-scroll evo-changes-scroll" role="region" aria-label="Changes, newest first" tabIndex={0} data-changes-region="">
                <ChangesList changes={data.changes} onVote={(c, v) => { void onVote(c, v); }} onOpen={(m) => navigate(`/missions/${m}`)} busyId={busyId} />
              </div>
            ))
          : (
            <div className="evo-stack" data-journey={data ? 'evolve-ready' : undefined}>
              {!data
                ? (error ? scoreError : <LiveStatus className="dim">Loading…</LiveStatus>)
                : <ScorecardView data={data} attackerOn={attackerOn} attacksHelp={<HelpTrigger k="evolve.attacks" />} outcomeOn={outcomeOn} outcomesHelp={<HelpTrigger k="evolve.outcomes" />} />}
              {/* step 4: the strategy in use, its history and the last bench runs; loads (and fails) on its own, under the scorecard */}
              <StrategyPanel data={strategy.data} error={strategy.error} loading={strategy.loading} onRetry={strategy.refresh} />
            </div>
          )}
      </FrameBody>
    </div>
  );
}
