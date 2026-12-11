import { motion, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import { Play, Loader2, ScrollText, Hammer, Sigma, ScanSearch, Rocket, Newspaper, CircleX, Check, FileText, type LucideIcon } from 'lucide-react';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { cx } from '@/lib/format';
import { StepMarkdown } from './StepMarkdown';
import { isHex, STEP_FUNCTIONS, STEP_RULE_RANGES, type StepEventDto, type StepFunction, type StepRequestParams, type StepSummary, type StepDto } from '@contracts';

/**
 * Evolution step 15 (Task 11): the function timeline of the Steps tab (S15-R1): F1..F6, each with its newest event as numbers, and Run
 * buttons for F3..F6 (F3 with its base and n, F4 with a model-review switch). A Run files a request the runner serves in an idle tick. F2's
 * build is run from the host CLI only in step 15, F1 is filed by the owner's Freeze. Events carry aggregates only, so a row can show
 * every number without ever naming a task.
 */

export const FN_INFO: Record<StepFunction, { name: string; icon: LucideIcon; hue: number; hint: string }> = {
  F1: { name: 'Design', icon: ScrollText, hue: 205, hint: 'The design and its frozen rules' },
  F2: { name: 'Build', icon: Hammer, hue: 38, hint: 'The trial build and the screening (the build runs from the host CLI)' },
  F3: { name: 'Calibration', icon: Sigma, hue: 265, hint: 'The calibration of the train set' },
  F4: { name: 'Review', icon: ScanSearch, hue: 175, hint: 'The review of the agent changes' },
  F5: { name: 'Go-live', icon: Rocket, hue: 150, hint: 'The go-live preparation' },
  F6: { name: 'Release', icon: Newspaper, hue: 320, hint: 'The release writing' },
};
/** The functions a Run button may file (the contract's allow-list for POST /evolve/steps/:n/requests). */
export const RUNNABLE: readonly StepFunction[] = ['F3', 'F4', 'F5', 'F6'];
export const F3_DEFAULT_N = 16;
/** The functions whose event text is markdown shown under the row (F4 the review, F6 the release or result text; F5's line has its own card). */
const TEXTED: readonly StepFunction[] = ['F4', 'F6'];
/** How many numbers of an event one row shows; the rest are one "+n" chip with the numbers in its tooltip (a row stays one line). */
const SHOWN = 2;

export const ago = (iso: string): string => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129_600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
};
const words = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
const fmtNum = (x: number) => (Number.isInteger(x) ? String(x) : String(Math.round(x * 1000) / 1000));

/** The numbers of an event summary as short "name value" items (at most `max`): numbers as they are, a list as its size and range, a boolean as a tick, a short text as it is. */
export function summaryItems(s: StepSummary, max = 40): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = [];
  for (const [k, v] of Object.entries(s)) {
    if (out.length >= max) break;
    if (typeof v === 'number') out.push({ key: k, text: `${words(k)} ${fmtNum(v)}` });
    else if (typeof v === 'boolean') { if (!k.startsWith('check_') && k !== 'stale') out.push({ key: k, text: `${words(k)} ${v ? 'yes' : 'no'}` }); }
    else if (typeof v === 'string') out.push({ key: k, text: `${words(k)} ${v.length > 14 ? v.slice(0, 12) + '…' : v}` });
    else if (Array.isArray(v) && v.length) out.push({ key: k, text: `${words(k)} ${v.length} (${fmtNum(Math.min(...v))}–${fmtNum(Math.max(...v))})` });
  }
  return out;
}

/** The newest event of a function (the API sends them newest first). */
export const newestEvent = (events: StepEventDto[], fn: StepFunction): StepEventDto | undefined => events.find((e) => e.fn === fn);

export function StepTimeline({ step, onRun }: { step: StepDto; onRun: (p: Exclude<StepRequestParams, { fn: 'F1' }>) => Promise<void> }) {
  const reduce = useReducedMotion();
  const [form, setForm] = useState<StepFunction | null>(null);
  const [base, setBase] = useState(() => {
    const r = step.rules?.rules;
    if (!r) return '';
    if (r.schema === 1) return r.pool.benchBase;
    return r.pool.source === 'reserve' ? r.pool.benchBase : r.pool.build.base;
  });
  const [text, setText] = useState<StepFunction | null>(null);
  const [n, setN] = useState(() => String(step.rules?.rules.calibration.trainRuns ?? F3_DEFAULT_N));
  const [model, setModel] = useState(false);
  const [busy, setBusy] = useState<StepFunction | null>(null);
  const [err, setErr] = useState<{ fn: StepFunction; text: string } | null>(null);
  const abandoned = step.state === 'abandoned';
  const [lo, hi] = STEP_RULE_RANGES.trainRuns;
  const nNum = Number(n);
  const f3Ok = isHex(base, 40) && Number.isInteger(nNum) && nNum >= lo && nNum <= hi;

  const run = async (fn: StepFunction, p: Exclude<StepRequestParams, { fn: 'F1' }>) => {
    if (busy) return;
    setBusy(fn); setErr(null);
    try { await onRun(p); setForm(null); }
    catch (e) { setErr({ fn, text: e instanceof Error ? e.message : String(e) }); }
    finally { setBusy(null); }
  };

  return (
    <section className="subpanel evo-card stp-card stp-fns" aria-label="Functions" data-functions-card="">
      <div className="row evo-card-h"><ScanSearch size={15} className="info" aria-hidden /><b>Functions</b><HelpTrigger k="evolve.steps.functions" /><span className="spacer" /><span className="dim stp-sub">newest event of each</span></div>
      <ol className="stp-fn-list" aria-label="Step functions F1 to F6">
        {STEP_FUNCTIONS.map((fn, i) => {
          const info = FN_INFO[fn];
          const ev = newestEvent(step.events, fn);
          const open = step.requests.find((r) => r.fn === fn && (r.state === 'pending' || r.state === 'claimed'));
          const latest = step.requests.find((r) => r.fn === fn); // newest first
          const refused = !open && latest?.state === 'refused' ? latest : undefined;
          const newerRefusal = refused && (!ev || refused.at > ev.at);
          const all = ev ? summaryItems(ev.summary) : [];
          const items = all.slice(0, SHOWN), more = all.slice(SHOWN);
          const runnable = RUNNABLE.includes(fn);
          return (
            <motion.li key={fn} className={cx('stp-fn', ev && 'done', open && 'open')} data-fn={fn} data-fn-state={open ? 'requested' : ev ? 'done' : 'none'}
              style={{ ['--h' as string]: info.hue }} initial={reduce ? false : { opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * .04 }}>
              <span className="stp-fn-ic" aria-hidden><info.icon size={14} /></span>
              <span className="stp-fn-name" title={info.hint}><b>{fn}</b> {info.name}</span>
              <span className="stp-fn-body" title={ev ? all.map((a) => a.text).join(' · ') : undefined}>
                {open ? <span className="stp-chip warn" data-fn-open=""><Loader2 size={11} className="spin" aria-hidden />{open.state === 'claimed' ? 'running' : 'requested'}</span>
                  : newerRefusal ? <span className="stp-chip bad" title={refused?.reason ?? undefined} data-fn-refused=""><CircleX size={11} aria-hidden />refused{refused?.reason ? `: ${refused.reason}` : ''}</span>
                  : ev ? <>{items.map((it) => <span key={it.key} className="stp-chip tnum" data-num={it.key}>{it.text}</span>)}{more.length > 0 && <span className="stp-chip tnum dim" data-more="">+{more.length}</span>}<span className="sr-only">{more.map((m) => m.text).join(', ')}</span></>
                  : <span className="dim stp-none-t">no event yet</span>}
                {ev && !open && !newerRefusal && !items.length && <span className="dim stp-none-t">done</span>}
              </span>
              <span className="stp-fn-when dim">{ev ? <time dateTime={ev.at}>{ago(ev.at)}</time> : ''}</span>
              <span className="stp-fn-act">
                {runnable && (
                  <button type="button" className="btn sm" disabled={abandoned || !!open || busy != null} data-run={fn} aria-expanded={fn === 'F3' ? form === 'F3' : undefined}
                    title={abandoned ? 'This step is abandoned' : open ? 'A request is already open' : `Ask the runner to run ${fn}`}
                    onClick={() => { if (fn === 'F3') { setErr(null); setForm(form === 'F3' ? null : 'F3'); } else void run(fn, fn === 'F4' ? { fn: 'F4', model } : fn === 'F5' ? { fn: 'F5' } : { fn: 'F6', kind: 'result' }); }}>
                    {busy === fn ? <Loader2 size={12} className="spin" aria-hidden /> : <Play size={12} aria-hidden />}Run
                  </button>
                )}
                {TEXTED.includes(fn) && ev?.textMd && (
                  <button type="button" className="btn sm ghost" aria-expanded={text === fn} onClick={() => setText(text === fn ? null : fn)} data-fn-text-btn={fn} title={text === fn ? 'Hide the text' : 'Show the text this function wrote'}>
                    <FileText size={12} aria-hidden />Text
                  </button>
                )}
                {fn === 'F4' && <label className="stp-model" title="Also ask the model to review (at most 3 a UTC day)"><input type="checkbox" checked={model} onChange={(e) => setModel(e.target.checked)} data-f4-model="" />model</label>}
                {fn === 'F2' && <span className="dim stp-none-t" title="The build runs from the host CLI in step 15">CLI</span>}
              </span>
              {fn === 'F3' && form === 'F3' && (
                <motion.form className="stp-f3" aria-label="Run F3" data-f3-form="" initial={reduce ? false : { opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}
                  onSubmit={(e) => { e.preventDefault(); if (f3Ok) void run('F3', { fn: 'F3', base, n: nNum }); }}>
                  <label>Base <input className="input mono" value={base} onChange={(e) => { setErr(null); setBase(e.target.value.trim().toLowerCase()); }} placeholder="40 hex of the bench base" spellCheck={false} maxLength={40} aria-invalid={base !== '' && !isHex(base, 40)} data-f3-base="" /></label>
                  <label>Runs n <input className="input" type="number" inputMode="numeric" min={lo} max={hi} step={1} value={n} onChange={(e) => { setErr(null); setN(e.target.value); }} aria-invalid={!Number.isInteger(nNum) || nNum < lo || nNum > hi} data-f3-n="" /></label>
                  <button type="submit" className="btn sm primary" disabled={!f3Ok || busy != null} data-f3-submit="">{busy === 'F3' ? <Loader2 size={12} className="spin" aria-hidden /> : <Check size={12} aria-hidden />}Request F3</button>
                  <span className="dim stp-f3-hint">n {lo} to {hi}</span>
                </motion.form>
              )}
              {text === fn && ev?.textMd && (
                <motion.div className="stp-fn-text" role="region" aria-label={`${fn} text (scrolls)`} tabIndex={0} data-fn-text={fn} initial={reduce ? false : { opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}>
                  <StepMarkdown text={ev.textMd} />
                </motion.div>
              )}
              {err?.fn === fn && <div className="stp-fn-err" role="alert" data-run-error="">{err.text}</div>}
            </motion.li>
          );
        })}
      </ol>
    </section>
  );
}
