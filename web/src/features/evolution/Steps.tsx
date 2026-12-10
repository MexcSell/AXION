import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { Footprints, Plus, PencilLine, Loader2, RefreshCw, Hourglass, ScrollText, Snowflake, Lock, CircleCheck, Archive, Ban, ShieldAlert, Save, type LucideIcon } from 'lucide-react';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { LiveStatus } from '@/components/ui/LiveStatus';
import { Modal } from '@/components/ui/Modal';
import { EmptyState } from '@/components/ui/EmptyState';
import { cx } from '@/lib/format';
import { plainError } from '@/lib/plainError';
import { useAuth, useMe } from '@/store/auth';
import { useUI } from '@/store/ui';
import { STEP_NUMBER, STEP_TEXT_LIMITS, STEP_FUNCTIONS, type StepDto, type StepRequestParams, type StepRules, type StepState } from '@contracts';
import { freezeStep, requestStepFunction, saveStepDraft, useEvolveStep, useEvolveSteps } from './api';
import { StepMarkdown } from './StepMarkdown';
import { StepRulesCard, openFreeze } from './StepRules';
import { StepTimeline, FN_INFO } from './StepTimeline';
import { StepGoliveCard } from './StepGolive';

/**
 * Evolution step 15 (Task 11): the Steps tab of the Evolution page (S15-R3, R7, R8): every step of the evolution process (a list), and for the
 * selected one its design (markdown), its frozen rules with the owner's Freeze, the function timeline F1..F6 with Run buttons and the
 * go-live card. Administrators only; aggregates only (the API carries no task content). Protected (evolve/protected.txt:
 * web/src/features/evolution/**): an agent must not hide a step's rules, events or go-live line.
 */

const STATE: Record<StepState, { label: string; hue: number; icon: LucideIcon }> = {
  draft: { label: 'Draft', hue: 205, icon: PencilLine },
  frozen: { label: 'Frozen', hue: 190, icon: Snowflake },
  closed: { label: 'Closed', hue: 150, icon: CircleCheck },
  abandoned: { label: 'Abandoned', hue: 0, icon: Ban },
};
const dayOf = (iso: string | null | undefined) => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };

/** Whether this account is the owner: the first approved administrator by creation (the server's `firstAdmin`). The server decides; this only shows or dims the button. */
export function useIsOwner(): boolean {
  const me = useMe();
  const accounts = useAuth((s) => s.accounts);
  return useMemo(() => {
    if (!me) return false;
    const admins = accounts.filter((a) => a.role === 'admin' && a.status === 'approved').sort((x, y) => x.createdAt - y.createdAt || (x.id < y.id ? -1 : 1));
    return admins[0]?.id === me.id;
  }, [me, accounts]);
}

function StateChip({ state }: { state: StepState }) {
  const s = STATE[state] ?? { label: state, hue: 225, icon: Archive };
  return <span className="chip sm" style={{ ['--h' as string]: s.hue }} data-step-state={state}><s.icon size={11} aria-hidden />{s.label}</span>;
}

/** The step list: number, title, state, the functions that have an event as six small dots. */
function StepList({ steps, selected, onSelect, onNew }: { steps: StepDto[]; selected: number | null; onSelect: (n: number) => void; onNew: () => void }) {
  const reduce = useReducedMotion();
  return (
    <section className="subpanel evo-card stp-card stp-list" aria-label="Steps" data-steps-list="">
      <div className="row evo-card-h"><Footprints size={15} className="info" aria-hidden /><b>Steps</b><HelpTrigger k="evolve.steps.list" /><span className="spacer" />
        <button type="button" className="btn sm" onClick={onNew} data-new-step="" title="Start a draft for a new step"><Plus size={13} aria-hidden />New</button></div>
      {steps.length === 0 ? <div className="dim stp-none">No step yet. Start a draft, or let the controller create one.</div> : (
        <ul className="stp-items" role="listbox" aria-label="Steps, newest first">
          {steps.map((s, i) => (
            <motion.li key={s.number} role="option" aria-selected={s.number === selected} initial={reduce ? false : { opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i, 8) * .03 }}>
              <button type="button" className={cx('stp-item', s.number === selected && 'on')} onClick={() => onSelect(s.number)} data-step={s.number} data-step-title={s.title}>
                <span className="stp-item-n tnum">{s.number}</span>
                <span className="stp-item-main">
                  <span className="stp-item-t">{s.title || 'Untitled'}</span>
                  <span className="stp-item-m">
                    <StateChip state={s.state} />
                    {s.designState === 'pending-scrub' && <span className="dim stp-wait" title="The design waits for the scrub"><Hourglass size={11} aria-hidden /></span>}
                    <span className="stp-dots" aria-label={`Functions with an event: ${STEP_FUNCTIONS.filter((f) => s.events.some((e) => e.fn === f)).join(', ') || 'none'}`}>
                      {STEP_FUNCTIONS.map((f) => <i key={f} className={s.events.some((e) => e.fn === f) ? 'on' : undefined} style={{ ['--h' as string]: FN_INFO[f].hue }} />)}
                    </span>
                  </span>
                </span>
              </button>
            </motion.li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The draft form: new (a number to choose) or an edit of a draft. Saving stores the design as waiting for the scrub (S15-R3). */
function DraftModal({ step, nextNumber, onClose, onSave }: { step: StepDto | null; nextNumber: number; onClose: () => void; onSave: (n: number, d: { title: string; goal: string; designMd: string }) => Promise<void> }) {
  const [num, setNum] = useState(String(step?.number ?? nextNumber));
  const [title, setTitle] = useState(step?.designMd == null && step ? '' : step?.title ?? '');
  const [goal, setGoal] = useState(step?.goal ?? '');
  const [md, setMd] = useState(step?.designMd ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const n = Number(num);
  const valid = Number.isInteger(n) && n >= STEP_NUMBER.min && n <= STEP_NUMBER.max && title.trim() !== '' && goal.trim() !== '' && md.trim() !== '';
  const L = STEP_TEXT_LIMITS;
  const go = async () => {
    if (!valid || busy) return;
    setBusy(true); setErr(null);
    try { await onSave(n, { title: title.trim(), goal: goal.trim(), designMd: md }); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={step ? `Edit the draft of step ${step.number}` : 'New step draft'} icon={ScrollText} help="evolve.steps.design" size="lg" onClose={() => { if (!busy) onClose(); }}
      sub="The design is scrubbed by the runner before others can read it; you see your own text meanwhile."
      footer={<><button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!valid || busy} onClick={() => { void go(); }} data-draft-save="">{busy ? <Loader2 size={14} className="spin" aria-hidden /> : <Save size={14} aria-hidden />}Save draft</button></>}>
      <div className="col" style={{ gap: 10 }}>
        <div className="row" style={{ gap: 10, alignItems: 'end' }}>
          <label className="stp-fld" style={{ width: 90 }}><span className="evo-limit-l">Number</span>
            <input className="input" type="number" min={STEP_NUMBER.min} max={STEP_NUMBER.max} value={num} disabled={!!step || busy} onChange={(e) => setNum(e.target.value)} data-draft-number="" /></label>
          <label className="stp-fld" style={{ flex: 1 }}><span className="evo-limit-l">Title</span>
            <input className="input" value={title} maxLength={L.title} disabled={busy} onChange={(e) => setTitle(e.target.value)} data-autofocus="" data-draft-title="" /></label>
        </div>
        <label className="stp-fld"><span className="evo-limit-l">Goal</span>
          <textarea className="input" rows={2} value={goal} maxLength={L.goal} disabled={busy} onChange={(e) => setGoal(e.target.value)} data-draft-goal="" /></label>
        <label className="stp-fld"><span className="evo-limit-l">Design (markdown)</span>
          <textarea className="input stp-json" rows={12} value={md} maxLength={L.designMd} spellCheck={false} disabled={busy} onChange={(e) => setMd(e.target.value)} data-draft-design="" /></label>
        {err && <div className="oa-banner" role="alert" data-draft-error=""><ShieldAlert size={15} aria-hidden /><span>{err}</span></div>}
      </div>
    </Modal>
  );
}

function DesignCard({ step, canEdit, onEdit }: { step: StepDto; canEdit: boolean; onEdit: () => void }) {
  const waiting = step.designState === 'pending-scrub';
  return (
    <section className="subpanel evo-card stp-card stp-design" aria-label="Design" data-design-card="">
      <div className="row evo-card-h"><ScrollText size={15} className="info" aria-hidden /><b>Design</b><HelpTrigger k="evolve.steps.design" />
        {waiting && <span className="chip sm" style={{ ['--h' as string]: 38 }} data-design-waiting=""><Hourglass size={11} aria-hidden />waiting for the scrub</span>}
        <span className="spacer" />
        {canEdit && <button type="button" className="btn sm" onClick={onEdit} data-edit-draft=""><PencilLine size={13} aria-hidden />Edit draft</button>}
      </div>
      {step.designMd == null ? (
        <div className="stp-none dim" data-design-hidden=""><Hourglass size={16} aria-hidden /><span>{waiting ? 'This design is waiting for the scrub. It is shown once the runner has published it.' : 'This step has no design text.'}</span></div>
      ) : (
        <div className="stp-design-body" role="region" aria-label="Design text (scrolls)" tabIndex={0} data-design-text=""><StepMarkdown text={step.designMd} /></div>
      )}
    </section>
  );
}

/** The Steps tab body. */
export function StepsPanel() {
  const reduce = useReducedMotion();
  const toast = useUI((s) => s.toast);
  const owner = useIsOwner();
  const list = useEvolveSteps();
  const [picked, setPicked] = useState<number | null>(null);
  const [editing, setEditing] = useState<'new' | 'edit' | null>(null);
  const steps = list.data ?? [];
  const selected = picked != null && steps.some((s) => s.number === picked) ? picked : steps[0]?.number ?? null;
  const fromList = steps.find((s) => s.number === selected) ?? null;
  const open = fromList != null && (fromList.requests.some((r) => r.state === 'pending' || r.state === 'claimed'));
  const detail = useEvolveStep(selected, open);
  const step = detail.data && detail.data.number === selected ? detail.data : fromList;
  // keep the list as fresh as the detail (its dots and chips)
  const { apply: applyToList } = list;
  useEffect(() => { if (detail.data) applyToList(detail.data); }, [detail.data, applyToList]);

  const took = (s: StepDto) => { list.apply(s); detail.apply(s); };
  const onFreeze = async (rules: StepRules) => {
    if (!step) return;
    try { took(await freezeStep(step.number, rules)); }
    catch (e) { throw new Error(plainError(e)); }
    toast({ tone: 'success', title: 'Freeze requested', body: 'The runner records it within a minute.' });
  };
  const onRun = async (p: Exclude<StepRequestParams, { fn: 'F1' }>) => {
    if (!step) return;
    try { took(await requestStepFunction(step.number, p)); }
    catch (e) { throw new Error(plainError(e)); }
    toast({ tone: 'success', title: `${p.fn} requested`, body: 'The runner serves it in an idle tick.' });
  };
  const onSave = async (n: number, d: { title: string; goal: string; designMd: string }) => {
    try { const s = await saveStepDraft(n, d); took(s); setPicked(n); }
    catch (e) { throw new Error(plainError(e)); }
    toast({ tone: 'success', title: 'Draft saved', body: 'The design waits for the scrub.' });
  };

  if (list.forbidden) {
    return <EmptyState icon={Lock} title="Administrator access is required" body="The steps of the evolution process are for administrators." />;
  }
  if (!list.data) {
    return list.error && !list.loading
      ? (
        <LiveStatus kind="error" data-steps-error="">
          <EmptyState icon={Footprints} title="Could not load the steps" body={list.error} action={<button type="button" className="btn sm" onClick={list.refresh} data-steps-retry=""><RefreshCw size={13} aria-hidden />Retry</button>} />
        </LiveStatus>
      )
      : <LiveStatus className="dim" data-steps-loading="">Loading…</LiveStatus>;
  }
  const nextNumber = Math.min(STEP_NUMBER.max, (steps[0]?.number ?? 0) + 1);
  const pendingFreeze = step ? openFreeze(step) : null;
  const hidden = step?.designState === 'pending-scrub' && step.designMd == null;
  return (
    <div className="stp-root" data-steps-ready="" data-journey="steps-ready">
      {list.error && <LiveStatus kind="error" className="dim stp-err" data-steps-refresh-error="">Could not refresh: {list.error} <button type="button" className="btn sm ghost" onClick={list.refresh}><RefreshCw size={12} aria-hidden /><span>Retry</span></button></LiveStatus>}
      <div className="stp-grid">
        <StepList steps={steps} selected={selected} onSelect={setPicked} onNew={() => setEditing('new')} />
        {step ? (
          <>
            <motion.header className="stp-head" key={step.number} initial={reduce ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} data-step-head={step.number}>
              <span className="stp-head-n tnum">Step {step.number}</span>
              <h2 className="stp-head-t">{hidden ? 'Waiting for the scrub' : step.title}</h2>
              <StateChip state={step.state} />
              {step.rules && <span className="chip sm" style={{ ['--h' as string]: 205 }} title={step.rules.sha256}><Snowflake size={11} aria-hidden />rules v{step.rules.version}</span>}
              {pendingFreeze && <span className="chip sm" style={{ ['--h' as string]: 38 }}><Loader2 size={11} className="spin" aria-hidden />freeze requested</span>}
              {detail.loading && <Loader2 size={13} className="spin dim" aria-label="Loading" />}
              <span className="stp-head-g dim" title={step.goal}>{hidden ? '' : step.goal}{step.rules ? ` · frozen ${dayOf(step.rules.frozenAt)}` : ''}</span>
            </motion.header>
            <DesignCard step={step} canEdit={step.state === 'draft'} onEdit={() => setEditing('edit')} />
            <StepRulesCard step={step} owner={owner} onFreeze={onFreeze} />
            <StepTimeline key={step.number} step={step} onRun={onRun} />
            <StepGoliveCard golive={step.golive} stepNumber={step.number} />
          </>
        ) : (
          <div className="stp-empty"><EmptyState icon={Footprints} title="No step selected" body="Start a draft with New, or wait for the controller to create step records." /></div>
        )}
      </div>
      {editing && <DraftModal key={editing} step={editing === 'edit' ? step : null} nextNumber={nextNumber} onClose={() => setEditing(null)} onSave={onSave} />}
    </div>
  );
}
