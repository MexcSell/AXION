import { motion } from 'motion/react';
import { useState, type ReactNode } from 'react';
import { Save, Pause, Play, OctagonAlert, Lightbulb } from 'lucide-react';
import { EVOLVE_PAUSE_REASON_MAX, EVOLVE_LIMIT_MINS, EVOLVE_BENCH_CYCLES, EVOLVE_BENCH_WEEKLY } from '../../../../shared/contracts/src/evolve-loop';
import type { EVOLVE_LIMITS, EvolveLimitKey, EvolveRunnerStatus, EvolveSettings, EvolveSettingsPatch } from '../../../../shared/contracts/src/evolve-loop';

/**
 * Evolution step 3: the pure parts of Settings › Evolution (limits, Pause with a reason, ideas on/off). Relative imports only (the server
 * tests render them); the connected tab is EvolutionSettingsTab.tsx. Protected (evolve/protected.txt): an agent must not hide Pause.
 * Step 9: a stored 0 means no limit (the host ceiling does not apply to it); any other number stays within its range and is min()'d with the host ceiling,
 * so the ceilings shown here are the API's `limits`.
 */

export const PAUSE_NOTE = 'Pause stops the runner before its next step. A change already handed to the Guard finishes its deploy (it is never cut off mid-switch); nothing new starts.';

export const LIMIT_KEYS: EvolveLimitKey[] = ['changesPerDay', 'wallMinutes', 'engineerMinutes', 'rollbacksToPause'];
const LABELS: Record<EvolveLimitKey, { label: string; unit: string }> = {
  changesPerDay: { label: 'Changes per day', unit: 'changes (UTC day)' },
  wallMinutes: { label: 'Time per change', unit: 'minutes, until the Guard has it' },
  engineerMinutes: { label: 'Engineer time per attempt', unit: 'minutes' },
  rollbacksToPause: { label: 'Rollbacks in a row before pause', unit: 'rollbacks' },
};
/** Beside each field's label, in plain words, what 0 switches off (step 9, S9-R2; the Limits help says the rest). The runner's 4-hour safety stop is the one thing 0 does not lift. */
const HINTS: Record<EvolveLimitKey, string> = {
  changesPerDay: '0 = no limit',
  wallMinutes: '0 = no limit (4 h at most)',
  engineerMinutes: '0 = no limit (4 h at most)',
  rollbacksToPause: '0 = never pauses itself',
};
export type LimitsDraft = Record<EvolveLimitKey, string>;
type Limits = typeof EVOLVE_LIMITS;

const draftOf = (v: EvolveSettings): LimitsDraft => ({ changesPerDay: String(v.changesPerDay), wallMinutes: String(v.wallMinutes), engineerMinutes: String(v.engineerMinutes), rollbacksToPause: String(v.rollbacksToPause) });

/** One message per key that is not a whole number: 0 (no limit) or within its range (the same rule the API applies). */
export function limitErrors(draft: LimitsDraft, limits: Limits): Partial<Record<EvolveLimitKey, string>> {
  const out: Partial<Record<EvolveLimitKey, string>> = {};
  for (const k of LIMIT_KEYS) {
    const t = draft[k].trim();
    const n = Number(t);
    if (!/^\d+$/.test(t) || !Number.isInteger(n) || (n !== 0 && (n < EVOLVE_LIMIT_MINS[k] || n > limits[k].max))) out[k] = `${LABELS[k].label} must be a whole number: 0 (no limit) or ${EVOLVE_LIMIT_MINS[k]} to ${limits[k].max}.`;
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
          <div className="row evo-limit-lh"><label htmlFor={`evo-limit-${k}`} className="evo-limit-l">{LABELS[k].label}</label><span className="dim evo-limit-hint">{HINTS[k]}</span></div>
          <div className="row" style={{ gap: 8 }}>
            <input id={`evo-limit-${k}`} className="input evo-limit-in tnum" type="number" inputMode="numeric" min={0} max={limits[k].max} step={1}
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

/** Step 9: the two bench numbers of Self-improvement: cycles per UTC day (0..20) and engineer minutes per week (0 or 60..10080); 0 = no limit for both. */
export type BenchKey = 'benchCyclesPerDay' | 'benchWeeklyMinutes';
export const BENCH_KEYS: BenchKey[] = ['benchCyclesPerDay', 'benchWeeklyMinutes'];
export type BenchDraft = Record<BenchKey, string>;
const BENCH_TEXT: Record<BenchKey, { label: string; unit: string; hint: string; max: number }> = {
  benchCyclesPerDay: { label: 'Benchmark cycles per day', unit: 'cycles (UTC day)', hint: '0 = no limit: back to back', max: EVOLVE_BENCH_CYCLES.max },
  benchWeeklyMinutes: { label: 'Bench minutes per week', unit: 'engineer minutes', hint: '0 = no limit', max: EVOLVE_BENCH_WEEKLY.max },
};
const benchDraftOf = (v: Pick<EvolveSettings, BenchKey>): BenchDraft => ({ benchCyclesPerDay: String(v.benchCyclesPerDay), benchWeeklyMinutes: String(v.benchWeeklyMinutes) });

/** One message per bench number that is not a whole number: cycles 0..20, minutes 0 (no limit) or 60..10080. */
export function benchErrors(draft: BenchDraft): Partial<Record<BenchKey, string>> {
  const out: Partial<Record<BenchKey, string>> = {};
  const c = draft.benchCyclesPerDay.trim(); const cn = Number(c);
  if (!/^\d+$/.test(c) || cn > EVOLVE_BENCH_CYCLES.max) out.benchCyclesPerDay = `${BENCH_TEXT.benchCyclesPerDay.label} must be a whole number from 0 (no limit) to ${EVOLVE_BENCH_CYCLES.max}.`;
  const w = draft.benchWeeklyMinutes.trim(); const wn = Number(w);
  if (!/^\d+$/.test(w) || (wn !== 0 && (wn < EVOLVE_BENCH_WEEKLY.min || wn > EVOLVE_BENCH_WEEKLY.max))) out.benchWeeklyMinutes = `${BENCH_TEXT.benchWeeklyMinutes.label} must be a whole number: 0 (no limit) or ${EVOLVE_BENCH_WEEKLY.min} to ${EVOLVE_BENCH_WEEKLY.max}.`;
  return out;
}

/** Only the bench numbers that differ from what is stored. */
export function benchPatch(value: Pick<EvolveSettings, BenchKey>, draft: BenchDraft): EvolveSettingsPatch {
  const p: EvolveSettingsPatch = {};
  for (const k of BENCH_KEYS) { const n = Number(draft[k].trim()); if (draft[k].trim() !== '' && Number.isFinite(n) && n !== value[k]) p[k] = n; }
  return p;
}

/** The toast after a bench save: 0 reads "no limit", never "0 a day". */
export function benchSavedText(patch: EvolveSettingsPatch): string {
  const parts: string[] = [];
  if (patch.benchCyclesPerDay !== undefined) parts.push(`Benchmark cycles: ${patch.benchCyclesPerDay === 0 ? 'no limit' : `${patch.benchCyclesPerDay} a day`}`);
  if (patch.benchWeeklyMinutes !== undefined) parts.push(`Bench minutes per week: ${patch.benchWeeklyMinutes === 0 ? 'no limit' : patch.benchWeeklyMinutes}`);
  return parts.join(' · ');
}

export function BenchForm({ value, onSave, busy }: { value: Pick<EvolveSettings, BenchKey>; onSave: (patch: EvolveSettingsPatch) => void; busy?: boolean }) {
  const [draft, setDraft] = useState<BenchDraft>(() => benchDraftOf(value));
  const errors = benchErrors(draft);
  const patch = benchPatch(value, draft);
  const changed = Object.keys(patch).length > 0;
  const bad = Object.keys(errors).length > 0;
  return (
    <form className="evo-limits" onSubmit={(e) => { e.preventDefault(); if (changed && !bad && !busy) onSave(patch); }} aria-label="Benchmark limits">
      {BENCH_KEYS.map((k) => (
        <div key={k} className="evo-limit">
          <div className="row evo-limit-lh"><label htmlFor={`evo-bench-${k}`} className="evo-limit-l">{BENCH_TEXT[k].label}</label><span className="dim evo-limit-hint">{BENCH_TEXT[k].hint}</span></div>
          <div className="row" style={{ gap: 8 }}>
            <input id={`evo-bench-${k}`} className="input evo-limit-in tnum" type="number" inputMode="numeric" min={0} max={BENCH_TEXT[k].max} step={1}
              value={draft[k]} aria-invalid={errors[k] ? true : undefined} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} />
            <span className="dim evo-limit-max">max {BENCH_TEXT[k].max}</span>
            <span className="dim evo-limit-u">{BENCH_TEXT[k].unit}</span>
          </div>
          {errors[k] && <span className="field-error" role="alert">{errors[k]}</span>}
        </div>
      ))}
      <div className="row" style={{ gap: 8 }}>
        <button type="submit" className="btn primary" disabled={!changed || bad || !!busy}><Save size={15} aria-hidden />Save</button>
        <button type="button" className="btn ghost" disabled={!changed || !!busy} onClick={() => setDraft(benchDraftOf(value))}>Revert</button>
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
