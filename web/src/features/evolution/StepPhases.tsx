import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import { Route, Circle, CircleCheck, CircleX, Loader2, Snowflake, RotateCcw, OctagonX, Flag, Ban, Hourglass, ArrowRight, Radio, UserRound, type LucideIcon } from 'lucide-react';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { Modal } from '@/components/ui/Modal';
import { cx } from '@/lib/format';
import type { HelpEntry } from '@/help/registry';
import { STEP_ATTEMPTS, STEP_PHASES, type StepDto, type StepPhase, type StepPhaseDto, type StepWaitingOn } from '@contracts';
import { PHASE_LABEL, FREEZE_HELP, freezeBlocked } from './StepRules';
import { ago, summaryItems } from './StepTimeline';

/**
 * Evolution step 16 (Task 9, S16-R2, R8): the phase map of the Steps tab. One node per phase of the plan (state icon, time, attempt, one line of
 * counts), the Now / Next / Waiting on strip, and the owner's buttons: Freeze, Retry phase, Stop build, Close and Abandon. A button is shown to the
 * owner only; each is enabled in its valid state only, says why not in its `?`, and asks before it acts. Counts come from the plan events' numbers:
 * the page never shows a task, an id or a per-task result.
 */

/** What a step waits on, in words (S16-R8). */
export const WAITING_TEXT: Record<StepWaitingOn, string> = {
  runner: 'runner', 'owner-freeze': 'owner (freeze)', 'owner-retry': 'owner (retry or abandon)', 'owner-close': 'owner (close)', controller: 'controller (code go-live)',
};
/** What the page says while a filed Retry waits for the runner (final review M6): a fixed text. */
export const RETRY_WAITING_TEXT = 'Retry filed. It waits for the runner (a build: the next UTC day or a free build unit).';
/**
 * The failed phase whose next attempt is already filed (a Retry, or the plan's request, pending or claimed): the owner has nothing to do for it until the
 * runner moves it. null when no phase has failed or nothing is filed for it.
 */
export function retryWaiting(s: StepDto): StepPhaseDto | null {
  const failed = phasesOf(s).find((p) => p.state === 'failed');
  if (!failed) return null;
  const filed = s.requests.some((r) => r.phase === failed.phase && typeof r.attempt === 'number' && r.attempt > failed.attempt && (r.state === 'pending' || r.state === 'claimed'));
  return filed ? failed : null;
}
/**
 * Whether a step waits on the owner (a draft to freeze, a failed phase, ready to close): the attention badge's rule (S16-R8). A failed phase whose Retry is
 * filed waits on the runner, not on the owner (final review M6), so the list dot, the toolbar count and the plan card's chip agree.
 */
export const needsOwner = (s: StepDto): boolean =>
  !(s.waitingOn === 'owner-retry' && retryWaiting(s) !== null) && (s.attention || s.waitingOn === 'owner-freeze' || s.waitingOn === 'owner-retry' || s.waitingOn === 'owner-close');

const STATE_ICON: Record<StepPhaseDto['state'], LucideIcon> = { todo: Circle, running: Loader2, done: CircleCheck, failed: CircleX };
const STATE_WORD: Record<StepPhaseDto['state'], string> = { todo: 'to do', running: 'running', done: 'done', failed: 'failed' };
const PLAN_KEYS = new Set(['phase', 'attempt', 'mark', 'waitingOn', 'kind', 'reason']);

/** The phases to draw: the runner's, else the plan of the draft's or the frozen rules as `todo` nodes, else none. */
export function phasesOf(step: StepDto): StepPhaseDto[] {
  if (step.phases?.length) return step.phases;
  const r = step.rules?.rules ?? step.draftRules;
  return r && r.schema === 2 ? r.plan.phases.map((phase) => ({ phase, state: 'todo' as const, attempt: 1 })) : [];
}

/** The strip's Now and Next, from the phases (the failed or running one is now, the first one to do after it is next). */
export function standing(step: StepDto, phases: StepPhaseDto[]): { now: string; next: string } {
  if (!phases.length) {
    return { now: step.state === 'draft' ? 'Draft' : step.state === 'frozen' ? 'Frozen' : step.state === 'closed' ? 'Closed' : 'Abandoned', next: step.waitingOn === 'owner-freeze' ? 'Freeze' : '—' };
  }
  const at = phases.findIndex((p) => p.state === 'running' || p.state === 'failed');
  const first = phases.findIndex((p) => p.state === 'todo');
  const cur = at >= 0 ? at : first;
  const nextTodo = phases.findIndex((p, i) => i > cur && p.state === 'todo');
  const name = (p: StepPhaseDto) => PHASE_LABEL[p.phase];
  if (at >= 0) return { now: `${name(phases[at])} ${STATE_WORD[phases[at].state]}`, next: nextTodo >= 0 ? name(phases[nextTodo]) : step.state === 'closed' || step.state === 'abandoned' ? '—' : 'Ready to close' };
  if (first < 0) return { now: step.state === 'closed' ? 'Closed' : step.state === 'abandoned' ? 'Abandoned' : 'Ready', next: step.state === 'frozen' ? 'Close' : '—' };
  if (step.state === 'draft') return { now: 'Draft', next: 'Freeze' };
  return { now: `Starting ${name(phases[first])}`, next: nextTodo >= 0 ? name(phases[nextTodo]) : '—' };
}

/** One line of counts of a phase: the numbers of its newest `plan` event (the keys that name the phase, the mark and the reason are left out). */
export function phaseCount(step: StepDto, phase: StepPhase): string {
  const ev = step.events.find((e) => e.fn === 'plan' && e.summary.phase === phase);
  if (!ev) return '';
  return summaryItems(Object.fromEntries(Object.entries(ev.summary).filter(([k]) => !PLAN_KEYS.has(k)))).slice(0, 3).map((i) => i.text).join(' · ');
}

type Act = 'freeze' | 'retry' | 'stop' | 'close' | 'abandon';
interface Btn { act: Act; label: string; icon: LucideIcon; reason: string | null; what: string; tone?: 'danger' | 'primary' }

/** The five owner buttons with their disabled reason (null: enabled). */
export function ownerButtons(step: StepDto, owner: boolean, stopping: boolean): Btn[] {
  const phases = phasesOf(step);
  const closed = step.state === 'closed' || step.state === 'abandoned';
  const failed = phases.find((p) => p.state === 'failed');
  const filed = retryWaiting(step) !== null;
  const build = phases.find((p) => p.phase === 'build');
  const buildRuns = build?.state === 'running';
  const ready = step.waitingOn === 'owner-close' || step.waitingOn === 'controller';
  const done = closed ? 'This step is closed.' : null;
  return [
    { act: 'freeze', label: 'Freeze', icon: Snowflake, tone: 'primary', reason: freezeBlocked(step, owner), what: FREEZE_HELP },
    { act: 'retry', label: failed ? `Retry ${PHASE_LABEL[failed.phase]}` : 'Retry phase', icon: RotateCcw,
      reason: done ?? (!failed ? 'No phase has failed.' : filed ? RETRY_WAITING_TEXT : failed.attempt >= STEP_ATTEMPTS.max ? `${PHASE_LABEL[failed.phase]} has failed ${STEP_ATTEMPTS.max} times. Only Close or Abandon remain.` : null),
      what: 'Files the next attempt of the phase that failed. It runs again with the frozen rules and nothing else; at most 3 attempts a phase.' },
    { act: 'stop', label: 'Stop build', icon: OctagonX, reason: done ?? (!buildRuns ? 'The build is not running.' : stopping ? 'The stop is filed. The build ends in a moment.' : null),
      what: 'Asks the runner to end the build that is running. The phase then shows failed (stopped); Retry runs it again.' },
    { act: 'close', label: 'Close', icon: Flag, reason: done ?? (buildRuns ? 'A build is running. Stop it first.' : !ready ? 'The step is not ready. Close needs every phase done.' : null),
      what: 'Closes the step as finished: its rules and events stay as they are, and no request is accepted after that.', tone: 'primary' },
    { act: 'abandon', label: stopping ? 'Stopping…' : 'Abandon', icon: Ban, tone: 'danger', reason: done ?? (stopping ? 'The build is stopping. Press Abandon again when its phase shows failed.' : null),
      what: buildRuns ? 'A build is running, so the first press files a stop. When the phase shows failed, press Abandon again to end the step.' : 'Ends the step without a result. Nothing already recorded is removed.' },
  ];
}

function helpOf(b: Btn): HelpEntry {
  return { title: b.label.replace('…', ''), what: b.what, why: b.reason ? `Off now: ${b.reason}` : 'Available now.', permission: 'Owner only (the first administrator).' };
}

const CONFIRM: Record<Act, { title: string; body: string; go: string }> = {
  freeze: { title: 'Freeze the rules?', body: FREEZE_HELP, go: 'Freeze' },
  retry: { title: 'Retry this phase?', body: 'The runner files the next attempt of the failed phase, with the frozen rules.', go: 'Retry' },
  stop: { title: 'Stop the build?', body: 'The runner ends the build that is running. The phase then shows failed.', go: 'Stop build' },
  close: { title: 'Close this step?', body: 'The step ends as finished. Nothing can be requested for it afterwards.', go: 'Close' },
  abandon: { title: 'Abandon this step?', body: 'The step ends without a result. Nothing can be requested for it afterwards.', go: 'Abandon' },
};

export interface PhaseActions {
  freeze: () => void; // opens the freeze confirmation (its own modal)
  retry: (phase: StepPhase) => Promise<void>; stop: () => Promise<void>; close: (outcome: 'closed' | 'abandoned') => Promise<void>;
}

export function StepPhasesCard({ step, owner, actions }: { step: StepDto; owner: boolean; actions: PhaseActions }) {
  const reduce = useReducedMotion();
  const phases = phasesOf(step);
  const [asking, setAsking] = useState<Act | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const buildRuns = phases.find((p) => p.phase === 'build')?.state === 'running';
  const stopOpen = step.requests.some((r) => r.fn === 'stop' && (r.state === 'pending' || r.state === 'claimed'));
  const stopping = buildRuns && (stopped || stopOpen);
  useEffect(() => { if (!buildRuns) setStopped(false); }, [buildRuns]);
  const { now, next } = standing(step, phases);
  const filedRetry = retryWaiting(step);
  const waiting = filedRetry && step.waitingOn === 'owner-retry' ? WAITING_TEXT.runner : step.waitingOn ? WAITING_TEXT[step.waitingOn] : step.state === 'closed' || step.state === 'abandoned' ? 'nobody' : '—';
  const attention = needsOwner(step);
  const btns = owner ? ownerButtons(step, owner, stopping) : [];
  const failed = phases.find((p) => p.state === 'failed');
  const ask = asking ? CONFIRM[asking] : null;

  const confirm = async () => {
    if (!asking || busy) return;
    if (asking === 'freeze') { setAsking(null); actions.freeze(); return; }
    setBusy(true); setErr(null);
    try {
      if (asking === 'retry' && failed) await actions.retry(failed.phase);
      else if (asking === 'stop') { await actions.stop(); setStopped(true); }
      else if (asking === 'close') await actions.close('closed');
      else if (asking === 'abandon') {
        if (buildRuns) { await actions.stop(); setStopped(true); } // a build is running: the first Abandon files the stop (S16-R2)
        else await actions.close('abandoned');
      }
      setAsking(null);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <section className={cx('subpanel evo-card stp-card stp-phases', attention && 'attn')} aria-label="Plan" data-phases-card="" data-waiting={step.waitingOn ?? ''} data-attention={attention ? '1' : '0'}>
      <div className="row evo-card-h">
        <Route size={15} className="info" aria-hidden /><b>Plan</b><HelpTrigger k="evolve.steps.phases" />
        <div className="stp-strip" role="status" aria-label="Now, next and waiting on" data-strip="">
          <span className="stp-strip-i" data-strip-now=""><Radio size={12} aria-hidden /><em>Now</em><AnimatePresence mode="wait" initial={false}><motion.b key={now} initial={reduce ? false : { opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: .15 }}>{now}</motion.b></AnimatePresence></span>
          <ArrowRight size={12} className="dim" aria-hidden />
          <span className="stp-strip-i" data-strip-next=""><em>Next</em><b>{next}</b></span>
          <span className={cx('stp-strip-i wait', attention && 'attn')} data-strip-waiting={step.waitingOn ?? ''}>{attention ? <UserRound size={12} aria-hidden /> : <Hourglass size={12} aria-hidden />}<em>Waiting on</em><b>{waiting}</b></span>
        </div>
        <span className="spacer" />
        {attention && <motion.span className="chip sm stp-attn" style={{ ['--h' as string]: 38 }} initial={reduce ? false : { scale: .8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} data-attention-chip=""><OctagonX size={11} aria-hidden />Needs you</motion.span>}
      </div>
      {phases.length === 0 ? (
        <div className="stp-none dim" data-phases-none=""><Route size={16} aria-hidden /><span>This step has no plan. Its functions are run one by one below.</span></div>
      ) : (
        <ol className="stp-nodes" aria-label="Phases of the plan" data-phase-map="">
          {STEP_PHASES.filter((p) => phases.some((x) => x.phase === p)).map((p, i) => {
            const ph = phases.find((x) => x.phase === p)!;
            const Ic = STATE_ICON[ph.state];
            const count = phaseCount(step, p);
            return (
              <motion.li key={p} className={cx('stp-node', ph.state)} data-phase={p} data-phase-state={ph.state} data-attempt={ph.attempt}
                initial={reduce ? false : { opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * .04 }}>
                <span className="stp-node-ic" aria-hidden>
                  <AnimatePresence mode="popLayout" initial={false}><motion.span key={ph.state} initial={reduce ? false : { scale: .5, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .18 }}><Ic size={15} className={ph.state === 'running' ? 'spin' : undefined} /></motion.span></AnimatePresence>
                </span>
                <span className="stp-node-b">
                  <span className="stp-node-n"><b>{PHASE_LABEL[p]}</b><span className="sr-only"> {STATE_WORD[ph.state]}</span></span>
                  <span className="stp-node-m dim tnum">
                    {ph.state === 'todo' ? 'to do' : <>{ph.at ? <time dateTime={ph.at}>{ago(ph.at)}</time> : STATE_WORD[ph.state]}{ph.attempt > 1 || ph.state === 'failed' ? ` · attempt ${ph.attempt}` : ''}</>}
                  </span>
                  <span className="stp-node-c tnum" title={ph.reason ?? count} data-phase-count="">{ph.state === 'failed' && ph.reason ? ph.reason : count || ' '}</span>
                </span>
              </motion.li>
            );
          })}
        </ol>
      )}
      {filedRetry && (
        <div className="stp-none dim" role="status" data-retry-waiting={filedRetry.phase}><Hourglass size={14} aria-hidden /><span>{RETRY_WAITING_TEXT}</span></div>
      )}
      {btns.length > 0 && (
        <div className="stp-actions" role="group" aria-label="Owner actions" data-owner-actions="">
          {btns.map((b) => (
            <span key={b.act} className="stp-act">
              <button type="button" className={cx('btn sm', b.tone === 'primary' && 'primary', b.tone === 'danger' && 'danger')} disabled={b.reason != null || busy} title={b.reason ?? b.what} data-act={b.act} data-freeze={b.act === 'freeze' ? '' : undefined}
                onClick={() => { setErr(null); if (b.act === 'freeze') actions.freeze(); else setAsking(b.act); }}>
                {b.act === 'stop' && stopping ? <Loader2 size={13} className="spin" aria-hidden /> : <b.icon size={13} aria-hidden />}{b.label}
              </button>
              <HelpTrigger k={b.act === 'freeze' ? 'evolve.steps.freeze' : undefined} entry={helpOf(b)} />
            </span>
          ))}
        </div>
      )}
      {ask && (
        <Modal title={asking === 'retry' && failed ? `Retry ${PHASE_LABEL[failed.phase]}?` : ask.title} icon={asking ? ownerButtons(step, true, false).find((b) => b.act === asking)?.icon : undefined} size="sm" tone={asking === 'abandon' || asking === 'stop' ? 'danger' : 'warn'} onClose={() => { if (!busy) setAsking(null); }}
          footer={<>
            <button type="button" className="btn" disabled={busy} onClick={() => setAsking(null)}>Cancel</button>
            <button type="button" className={cx('btn', asking === 'abandon' || asking === 'stop' ? 'danger' : 'primary')} disabled={busy} onClick={() => { void confirm(); }} data-act-confirm={asking}>
              {busy && <Loader2 size={14} className="spin" aria-hidden />}{asking === 'abandon' && buildRuns ? 'Stop the build' : ask.go}
            </button></>}>
          <div className="col" style={{ gap: 8 }}>
            <p style={{ margin: 0 }}>{asking === 'abandon' && buildRuns ? 'A build is running. This files a stop first; press Abandon again once its phase shows failed.' : asking === 'retry' && failed ? `${ask.body} It will be attempt ${failed.attempt + 1} of ${STEP_ATTEMPTS.max}.` : ask.body}</p>
            {err && <div className="oa-banner" role="alert" data-act-error=""><OctagonX size={15} aria-hidden /><span>{err}</span></div>}
          </div>
        </Modal>
      )}
    </section>
  );
}
