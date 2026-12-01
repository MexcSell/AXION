import { useState } from 'react';
import { motion } from 'motion/react';
import { Sparkles, SlidersHorizontal, OctagonAlert, Lightbulb, FlaskConical, Compass, RefreshCw, Swords, Gauge } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { EmptyState } from '@/components/ui/EmptyState';
import { LiveStatus } from '@/components/ui/LiveStatus';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { Segmented } from '@/components/ui/Form';
import { useUI } from '@/store/ui';
import { plainError } from '@/lib/plainError';
import { EVOLVE_BENCH_CYCLES } from '@contracts';
import type { EvolveSettingsDto, EvolveSettingsPatch } from '@contracts';
import { useEvolveSettings, useEvolveStrategy, saveSettings, pause, resume, activateStrategy } from './api';
import { LimitsForm, PauseCard, IdeasSwitch } from './EvolutionSettings';
import { StrategyRollback } from './StrategyPanel';
import { AttackerSwitch } from './Attack';
import { OutcomeSwitch, ChatCheckSwitch } from './Outcome';
import '@/theme/pages/evolve.css';

type SaveScope = 'limits' | 'pause' | 'ideas' | 'self' | 'attacker' | 'outcome' | 'chatcheck' | 'other';

/** Step 4: the self-improvement switch (off by default, S4-R9) and the benchmark cycles per UTC day (0..2, S4-R11). */
function SelfImprove({ on, cycles, busy, onToggle, onCycles }: { on: boolean; cycles: number; busy: boolean; onToggle: (v: boolean) => void; onCycles: (n: number) => void }) {
  const keys = Array.from({ length: EVOLVE_BENCH_CYCLES.max - EVOLVE_BENCH_CYCLES.min + 1 }, (_, i) => String(EVOLVE_BENCH_CYCLES.min + i));
  return (
    <div className="evo-self" data-self-improve={on ? '1' : '0'}>
      <div className="row" style={{ gap: 12, justifyContent: 'space-between' }}>
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6, fontWeight: 600, fontSize: 13 }}><FlaskConical size={15} className="info" aria-hidden />AXION may improve its own strategy</div>
          <div className="dim" style={{ fontSize: 12 }}>{on ? 'On: when the loop is idle, a candidate guidance is benchmarked and kept only if it wins.' : 'Off: the active strategy stays as it is.'}</div>
        </div>
        <motion.button type="button" role="switch" aria-checked={on} aria-label="Self-improvement" className="switch" disabled={busy} onClick={() => onToggle(!on)} whileTap={{ scale: .94 }} data-self-switch="" />
      </div>
      <div className="evo-limit">
        <span className="evo-limit-l" id="evo-cycles-l">Benchmark cycles per day</span>
        <div className="row" style={{ gap: 8 }}>
          <Segmented ariaLabel="Benchmark cycles per day" size="sm" value={String(cycles)} onChange={(k) => { if (!busy && Number(k) !== cycles) onCycles(Number(k)); }}
            options={keys.map((k) => ({ key: k, label: k, title: k === '0' ? 'No cycles' : `${k} cycle${k === '1' ? '' : 's'} a day at most` }))} />
          <span className="dim evo-limit-max">max {EVOLVE_BENCH_CYCLES.max}</span>
          <span className="dim evo-limit-u">cycles (UTC day)</span>
        </div>
      </div>
    </div>
  );
}

/** Settings › Evolution (administrators): the limits, Pause with a reason, ideas on/off; step 4: self-improvement and the strategy rollback; step 5: the Attacker; step 6: the Outcome check and the Daily chat check. Protected (evolve/protected.txt). */
export function EvolutionSettingsTab() {
  const { data, error, apply, refresh } = useEvolveSettings();
  const strategy = useEvolveStrategy();
  const toast = useUI((s) => s.toast);
  const [busy, setBusy] = useState(false);
  /** step 5: the last failed save, shown inline in its own panel (role=alert) with Retry, as well as in the toast */
  const [failed, setFailed] = useState<{ scope: SaveScope; what: string; msg: string; again: () => void } | null>(null);
  const run = async (what: string, f: () => Promise<EvolveSettingsDto>, ok: string, scope: SaveScope = 'other') => {
    setBusy(true);
    try { apply(await f()); setFailed(null); toast({ tone: 'success', title: ok }); }
    catch (e) {
      const msg = plainError(e);
      setFailed({ scope, what, msg, again: () => { void run(what, f, ok, scope); } });
      toast({ tone: 'error', title: `${what} failed`, body: msg });
    }
    finally { setBusy(false); }
  };
  const saveError = (scope: SaveScope) => (failed?.scope === scope ? (
    <LiveStatus kind="error" className="evo-save-error" data-save-error={scope}>
      <span>{failed.what} failed: {failed.msg}</span>
      <button type="button" className="btn sm" disabled={busy} onClick={failed.again}><RefreshCw size={13} aria-hidden />Retry</button>
    </LiveStatus>
  ) : null);
  if (!data) return <Panel icon={Sparkles} title="Evolution" help="settings.evolution">{error ? <LiveStatus kind="error"><EmptyState icon={Sparkles} title="Could not load the evolution settings" body={error} action={<button type="button" className="btn sm" onClick={refresh}><RefreshCw size={13} aria-hidden />Retry</button>} /></LiveStatus> : <LiveStatus className="dim">Loading…</LiveStatus>}</Panel>;
  const { settings, limits, runner } = data;
  return (
    <div className="grid g-3 evo-set">
      <div className="evo-col">
        <Panel icon={SlidersHorizontal} title="Limits" help="settings.evolution.limits" sub="You can go lower than the ceiling, never higher" delay={.05}>
          {/* keyed on what is stored: a save (or a reload) resets the form to the stored numbers */}
          <LimitsForm key={`${settings.updatedAt}-${settings.changesPerDay}-${settings.wallMinutes}-${settings.engineerMinutes}-${settings.rollbacksToPause}`}
            value={settings} limits={limits} busy={busy}
            onSave={(patch: EvolveSettingsPatch) => { void run('Saving the limits', () => saveSettings(patch), 'Limits saved', 'limits'); }} />
          {saveError('limits')}
        </Panel>
        {/* step 6: the Outcome check and the Daily chat check (both off by default, S6-R7): one panel, two switches, each with its own ?; under Limits,
            the shortest column, so the page keeps one screen at 1440×900 */}
        <Panel icon={Gauge} title="Outcome checks" sub="Both off by default" delay={.35}>
          <div className="evo-checks">
            <OutcomeSwitch value={settings.outcomeEnabled === true} busy={busy} help={<HelpTrigger k="settings.evolution.outcome" />}
              onChange={(v) => { void run(v ? 'Turning the Outcome check on' : 'Turning the Outcome check off', () => saveSettings({ outcomeEnabled: v }), v ? 'The Outcome check is on' : 'The Outcome check is off', 'outcome'); }} />
            {saveError('outcome')}
            <ChatCheckSwitch value={settings.chatCheckEnabled === true} busy={busy} help={<HelpTrigger k="settings.evolution.chatcheck" />}
              onChange={(v) => { void run(v ? 'Turning the Daily chat check on' : 'Turning the Daily chat check off', () => saveSettings({ chatCheckEnabled: v }), v ? 'The Daily chat check is on' : 'The Daily chat check is off', 'chatcheck'); }} />
            {saveError('chatcheck')}
          </div>
        </Panel>
      </div>
      <div className="evo-col">
        <Panel icon={OctagonAlert} title="Pause" help="settings.evolution.pause" sub={settings.paused ? 'The loop is paused' : 'The loop is running'} delay={.1}>
          <PauseCard key={settings.paused ? 'p' : 'r'} settings={settings} runner={runner} busy={busy}
            onPause={(reason) => { void run('Pausing', () => pause(reason), 'Paused', 'pause'); }} onResume={() => { void run('Resuming', () => resume(), 'Resumed', 'pause'); }} />
          {saveError('pause')}
        </Panel>
        <Panel icon={Compass} title="Strategy" help="settings.evolution.strategy" sub="Roll back to an earlier version" delay={.2}>
          <StrategyRollback data={strategy.data} error={strategy.error} loading={strategy.loading} onRetry={strategy.refresh} lastRollbackAt={settings.lastRollbackAt}
            onActivate={async (v) => {
              try { await activateStrategy(v); }
              catch (e) { const msg = plainError(e); toast({ tone: 'error', title: `Activating v${v} failed`, body: msg }); throw new Error(msg); }
              toast({ tone: 'success', title: `Strategy v${v} is active`, body: 'The runner uses it from its next claim.' });
              strategy.refresh(); refresh();
            }} />
        </Panel>
      </div>
      <div className="evo-col">
        <Panel icon={Lightbulb} title="Ideas" help="settings.evolution.ideas" sub="Off unless you turn it on" delay={.15}>
          <IdeasSwitch value={settings.ideasEnabled} busy={busy} onChange={(v) => { void run('Saving', () => saveSettings({ ideasEnabled: v }), v ? 'Ideas are on' : 'Ideas are off', 'ideas'); }} />
          {saveError('ideas')}
          <div className="dim" style={{ fontSize: 12, marginTop: 10 }}>{settings.updatedAt ? `Last changed ${new Date(settings.updatedAt).toLocaleString()}.` : 'Nothing saved yet: the defaults apply.'}</div>
        </Panel>
        <Panel icon={FlaskConical} title="Self-improvement" help="settings.evolution.selfimprove" sub="Off by default" delay={.25}>
          <SelfImprove on={settings.selfImproveEnabled} cycles={settings.benchCyclesPerDay} busy={busy}
            onToggle={(v) => { void run('Saving', () => saveSettings({ selfImproveEnabled: v }), v ? 'Self-improvement is on' : 'Self-improvement is off', 'self'); }}
            onCycles={(n) => { void run('Saving', () => saveSettings({ benchCyclesPerDay: n }), `Benchmark cycles: ${n} a day`, 'self'); }} />
          {saveError('self')}
        </Panel>
        {/* step 5: the Attacker switch (off by default, S5-R7), in the shortest column so the page keeps one screen at 1440×900 */}
        <Panel icon={Swords} title="Attacker" help="settings.evolution.attacker" sub="Off by default" delay={.3}>
          <AttackerSwitch value={settings.attackerEnabled === true} busy={busy}
            onChange={(v) => { void run(v ? 'Turning the Attacker on' : 'Turning the Attacker off', () => saveSettings({ attackerEnabled: v }), v ? 'The Attacker is on' : 'The Attacker is off', 'attacker'); }} />
          {saveError('attacker')}
        </Panel>
      </div>
    </div>
  );
}
