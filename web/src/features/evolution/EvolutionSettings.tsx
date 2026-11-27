import { motion } from 'motion/react';
import { useState, type ReactNode } from 'react';
import { Save, Pause, Play, OctagonAlert, Lightbulb } from 'lucide-react';
import { EVOLVE_PAUSE_REASON_MAX } from '../../../../shared/contracts/src/evolve-loop';
import type { EVOLVE_LIMITS, EvolveLimitKey, EvolveRunnerStatus, EvolveSettings, EvolveSettingsPatch } from '../../../../shared/contracts/src/evolve-loop';

/**
 * Evolution step 3: the pure parts of Settings › Evolution (limits, Pause with a reason, ideas on/off). Relative imports only (the server
 * tests render them); the connected tab is EvolutionSettingsTab.tsx. Protected (evolve/protected.txt): an agent must not hide Pause.
 * The server only ever tightens (every number is min()'d with the host ceiling), so the ceilings shown here are the API's `limits`.
 */

export const PAUSE_NOTE = 'Pause stops the runner before its next step. A change already handed to the Guard finishes its deploy (it is never cut off mid-switch); nothing new starts.';

export const LIMIT_KEYS: EvolveLimitKey[] = ['changesPerDay', 'wallMinutes', 'engineerMinutes', 'rollbacksToPause'];
const LABELS: Record<EvolveLimitKey, { label: string; unit: string }> = {
  changesPerDay: { label: 'Changes per day', unit: 'changes (UTC day)' },
  wallMinutes: { label: 'Time per change', unit: 'minutes, until the Guard has it' },
  engineerMinutes: { label: 'Engineer time per attempt', unit: 'minutes' },
  rollbacksToPause: { label: 'Rollbacks in a row before pause', unit: 'rollbacks' },
};
export type LimitsDraft = Record<EvolveLimitKey, string>;
type Limits = typeof EVOLVE_LIMITS;

const draftOf = (v: EvolveSettings): LimitsDraft => ({ changesPerDay: String(v.changesPerDay), wallMinutes: String(v.wallMinutes), engineerMinutes: String(v.engineerMinutes), rollbacksToPause: String(v.rollbacksToPause) });

/** One message per key that is not a whole number within its range (the same rule the API applies). */
export function limitErrors(draft: LimitsDraft, limits: Limits): Partial<Record<EvolveLimitKey, string>> {
  const out: Partial<Record<EvolveLimitKey, string>> = {};
  for (const k of LIMIT_KEYS) {
    const t = draft[k].trim();
    const n = Number(t);
    if (!/^\d+$/.test(t) || !Number.isInteger(n) || n < limits[k].min || n > limits[k].max) out[k] = `${LABELS[k].label} must be a whole number from ${limits[k].min} to ${limits[k].max}.`;
  }
  return out;
}

/** Only the numbers that differ from what is stored: PUT /evolve/settings refuses an empty patch. */
export function limitsPatch(value: EvolveSettings, draft: LimitsDraft): EvolveSettingsPatch {
  const p: EvolveSettingsPatch = {};
  for (const k of LIMIT_KEYS) { const n = Number(draft[k].trim()); if (draft[k].trim() !== '' && Number.isFinite(n) && n !== value[k]) p[k] = n; }
  return p;
}

export function LimitsForm({ value, limits, onSave, busy, help }: { value: EvolveSettings; limits: Limits; onSave: (patch: EvolveSettingsPatch) => void; busy?: boolean; help?: ReactNode }) {
  const [draft, setDraft] = useState<LimitsDraft>(() => draftOf(value));
  const errors = limitErrors(draft, limits);
  const patch = limitsPatch(value, draft);
  const changed = Object.keys(patch).length > 0;
  const bad = Object.keys(errors).length > 0;
  const stored = draftOf(value);
  return (
    <form className="evo-limits" onSubmit={(e) => { e.preventDefault(); if (changed && !bad && !busy) onSave(patch); }} aria-label="Evolution limits">
      {LIMIT_KEYS.map((k) => (
        <div key={k} className="evo-limit">
          <label htmlFor={`evo-limit-${k}`} className="evo-limit-l">{LABELS[k].label}</label>
          <div className="row" style={{ gap: 8 }}>
            <input id={`evo-limit-${k}`} className="input evo-limit-in tnum" type="number" inputMode="numeric" min={limits[k].min} max={limits[k].max} step={1}
              value={draft[k]} aria-invalid={errors[k] ? true : undefined} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} />
            <span className="dim evo-limit-max">max {limits[k].max}</span>
            <span className="dim evo-limit-u">{LABELS[k].unit}</span>
          </div>
          {errors[k] && <span className="field-error" role="alert">{errors[k]}</span>}
        </div>
      ))}
      <div className="row" style={{ gap: 8 }}>
        <button type="submit" className="btn primary" disabled={!changed || bad || !!busy}><Save size={15} aria-hidden />Save</button>
        <button type="button" className="btn ghost" disabled={!changed && !bad ? true : !!busy} onClick={() => setDraft(stored)}>Revert</button>
        {help}
      </div>
    </form>
  );
}

/** The kill switch. Paused: the reason and Resume. Not paused: the note, a reason (1..200 characters) and Pause. */
export function PauseCard({ settings, runner, onPause, onResume, busy }: { settings: EvolveSettings; runner: EvolveRunnerStatus | null; onPause: (reason: string) => void; onResume: () => void; busy?: boolean }) {
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  const other = runner?.paused && !settings.paused ? runner.paused : null;
  if (settings.paused) {
    return (
      <div className="evo-pause on" data-paused="1">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><OctagonAlert size={16} className="warn" aria-hidden /><b>Paused</b><span className="dim">nothing new starts</span></div>
        <p className="evo-pause-reason"><span className="dim">Reason: </span>{settings.pauseReason ?? 'no reason recorded'}</p>
        {runner?.paused && <p className="dim" style={{ fontSize: 12.5, margin: 0 }}>The runner reports: {runner.paused}</p>}
        <div className="row" style={{ gap: 8 }}><button type="button" className="btn primary" disabled={!!busy} onClick={onResume}><Play size={15} aria-hidden />Resume</button></div>
      </div>
    );
  }
  return (
    <form className="evo-pause" data-paused="0" onSubmit={(e) => { e.preventDefault(); if (trimmed && !busy) onPause(trimmed); }} aria-label="Pause the loop">
      <p className="dim evo-pause-note">{PAUSE_NOTE}</p>
      {other && <p className="evo-pause-other"><OctagonAlert size={14} className="warn" aria-hidden /> The runner is paused by something else: {other}</p>}
      <label htmlFor="evo-pause-reason" className="evo-limit-l">Reason</label>
      <input id="evo-pause-reason" className="input" value={reason} maxLength={EVOLVE_PAUSE_REASON_MAX} onChange={(e) => setReason(e.target.value)} aria-describedby="evo-pause-count" />
      <div className="row" style={{ gap: 8 }}>
        <button type="submit" className="btn danger" disabled={!trimmed || !!busy}><Pause size={15} aria-hidden />Pause</button>
        <span id="evo-pause-count" className="dim tnum" style={{ fontSize: 12 }}>{reason.length} / {EVOLVE_PAUSE_REASON_MAX}{trimmed ? '' : ' · say why before pausing'}</span>
      </div>
    </form>
  );
}

/** Ideas on/off: the GM proposes at most one improvement per tick while on. Off is the default. */
export function IdeasSwitch({ value, onChange, busy }: { value: boolean; onChange: (v: boolean) => void; busy?: boolean }) {
  return (
    <div className="evo-ideas row" style={{ gap: 12, justifyContent: 'space-between' }}>
      <div style={{ minWidth: 0 }}>
        <div className="row" style={{ gap: 6, fontWeight: 600, fontSize: 13 }}><Lightbulb size={15} className="info" aria-hidden />The GM may propose changes</div>
        <div className="dim" style={{ fontSize: 12 }}>{value ? 'On: ideas go through the same checks as any change, marked "Idea by GM".' : 'Off: only missions you add are worked on.'}</div>
      </div>
      <motion.button type="button" role="switch" aria-checked={value} aria-label="The GM may propose changes" className="switch" disabled={busy} onClick={() => onChange(!value)} whileTap={{ scale: .94 }} />
    </div>
  );
}
