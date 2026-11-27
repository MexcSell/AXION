import { useState } from 'react';
import { Sparkles, SlidersHorizontal, OctagonAlert, Lightbulb } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { EmptyState } from '@/components/ui/EmptyState';
import { LiveStatus } from '@/components/ui/LiveStatus';
import { useUI } from '@/store/ui';
import { plainError } from '@/lib/plainError';
import type { EvolveSettingsDto, EvolveSettingsPatch } from '@contracts';
import { useEvolveSettings, saveSettings, pause, resume } from './api';
import { LimitsForm, PauseCard, IdeasSwitch } from './EvolutionSettings';
import '@/theme/pages/evolve.css';

/** Settings › Evolution (administrators): the limits, Pause with a reason, ideas on/off. Protected (evolve/protected.txt). */
export function EvolutionSettingsTab() {
  const { data, error, apply } = useEvolveSettings();
  const toast = useUI((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const run = async (what: string, f: () => Promise<EvolveSettingsDto>, ok: string) => {
    setBusy(true);
    try { apply(await f()); toast({ tone: 'success', title: ok }); }
    catch (e) { toast({ tone: 'error', title: `${what} failed`, body: plainError(e) }); }
    finally { setBusy(false); }
  };
  if (!data) return <Panel icon={Sparkles} title="Evolution" help="settings.evolution">{error ? <EmptyState icon={Sparkles} title="Could not load the evolution settings" body={error} /> : <LiveStatus className="dim">Loading…</LiveStatus>}</Panel>;
  const { settings, limits, runner } = data;
  return (
    <div className="grid g-3 evo-set">
      <Panel icon={SlidersHorizontal} title="Limits" help="settings.evolution.limits" sub="You can go lower than the ceiling, never higher" delay={.05}>
        {/* keyed on what is stored: a save (or a reload) resets the form to the stored numbers */}
        <LimitsForm key={`${settings.updatedAt}-${settings.changesPerDay}-${settings.wallMinutes}-${settings.engineerMinutes}-${settings.rollbacksToPause}`}
          value={settings} limits={limits} busy={busy}
          onSave={(patch: EvolveSettingsPatch) => { void run('Saving the limits', () => saveSettings(patch), 'Limits saved'); }} />
      </Panel>
      <Panel icon={OctagonAlert} title="Pause" help="settings.evolution.pause" sub={settings.paused ? 'The loop is paused' : 'The loop is running'} delay={.1}>
        <PauseCard key={settings.paused ? 'p' : 'r'} settings={settings} runner={runner} busy={busy}
          onPause={(reason) => { void run('Pausing', () => pause(reason), 'Paused'); }} onResume={() => { void run('Resuming', () => resume(), 'Resumed'); }} />
      </Panel>
      <Panel icon={Lightbulb} title="Ideas" help="settings.evolution.ideas" sub="Off unless you turn it on" delay={.15}>
        <IdeasSwitch value={settings.ideasEnabled} busy={busy} onChange={(v) => { void run('Saving', () => saveSettings({ ideasEnabled: v }), v ? 'Ideas are on' : 'Ideas are off'); }} />
        <div className="dim" style={{ fontSize: 12, marginTop: 10 }}>{settings.updatedAt ? `Last changed ${new Date(settings.updatedAt).toLocaleString()}.` : 'Nothing saved yet: the defaults apply.'}</div>
      </Panel>
    </div>
  );
}
