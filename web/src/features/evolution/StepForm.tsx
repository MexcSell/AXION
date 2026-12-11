import { motion, useReducedMotion } from 'motion/react';
import { useMemo, useState, type ReactNode } from 'react';
import { Loader2, ShieldAlert, Save, ScrollText, Database, ScanSearch, Target, Sigma, CircleCheck, Circle, Hammer, ListTree } from 'lucide-react';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { Modal } from '@/components/ui/Modal';
import { cx } from '@/lib/format';
import { parseStepRules, STEP_NUMBER, STEP_PHASES, STEP_RULE_RANGES, STEP_TEXT_LIMITS, StepInputError, type StepDto, type StepPhase, type StepRules2 } from '@contracts';
import { Segmented } from '@/components/ui/Form';
import { PHASE_LABEL } from './StepRules';

/**
 * Evolution step 16 (Task 9, S16-R2): the New step form. A step's number (the next free one), title, goal and design (markdown), and the rules of its
 * plan as a form: the plan's phases as toggles in their fixed order, the pool source with its typed fields, and every numeric rule with the contract's
 * range as min and max. The rules are checked with `parseStepRules(x, 'draft')` before they are sent (the server checks them again). The form holds
 * selectors and numbers only: the contract refuses an id, and a mission list is only a range.
 */

/** The ranges of the fields STEP_RULE_RANGES does not name (the contract's own, which it keeps private). The parse below stays the authority. */
const OTHER = { version: [1, 1000], mission: [1, 999_999], maxCandidates: [1, 400] } as const;
const HEX40 = /^[0-9a-f]{40}$/;
const PHASE_ICON: Record<StepPhase, typeof Hammer> = { build: Hammer, batchA: Database, batchB: Database, select: Target, report: ScrollText };

type Src = 'reserve' | 'build';
interface FormState {
  src: Src; phases: StepPhase[];
  reserveVersion: string; benchBase: string; exVersion: string; train: boolean; holdout: boolean;
  bBase: string; bFrom: string; bTo: string; bMax: string;
  maxResults: string; earlyStopSame: string; countEarlierScreen: boolean; batchBResults: string; capMin: string; dailyCapMin: string;
  pickLow: string; pickHigh: string; trainSize: string; powerBound: string; csVersion: string; csBase: string;
  trainRuns: string; perDay: string;
}

/** The form's start: step 15's workload constants, a measuring plan over a reserve pool, with the bases for the owner to fill in. */
const DEFAULTS: FormState = {
  src: 'reserve', phases: ['batchA', 'batchB', 'select', 'report'],
  reserveVersion: '1', benchBase: '', exVersion: '1', train: true, holdout: true,
  bBase: '', bFrom: '1', bTo: '999', bMax: '100',
  maxResults: '9', earlyStopSame: '6', countEarlierScreen: true, batchBResults: '6', capMin: '600', dailyCapMin: '240',
  pickLow: '0.2', pickHigh: '0.85', trainSize: '16', powerBound: '0.5', csVersion: '1', csBase: '',
  trainRuns: '16', perDay: '3',
};

const s = (n: number) => String(n);
/** The form state of stored draft rules. */
export function formOf(r: StepRules2 | null): FormState {
  if (!r) return { ...DEFAULTS, phases: [...DEFAULTS.phases] };
  const base: FormState = {
    ...DEFAULTS, src: r.pool.source, phases: r.plan.phases.filter((p) => p !== 'build'),
    maxResults: s(r.screening.maxResults), earlyStopSame: s(r.screening.earlyStopSame), countEarlierScreen: r.screening.countEarlierScreen,
    batchBResults: s(r.screening.batchBResults), capMin: s(r.screening.capMin), dailyCapMin: s(r.screening.dailyCapMin),
    pickLow: s(r.select.pickLow), pickHigh: s(r.select.pickHigh), trainSize: s(r.select.trainSize), powerBound: s(r.select.powerBound),
    csVersion: s(r.select.currentSet.version), csBase: r.select.currentSet.base, trainRuns: s(r.calibration.trainRuns), perDay: s(r.reviews.perDay),
  };
  if (r.pool.source === 'build') return { ...base, bBase: r.pool.build.base, bFrom: s(r.pool.build.missionFrom), bTo: s(r.pool.build.missionTo), bMax: s(r.pool.build.maxCandidates) };
  return { ...base, reserveVersion: s(r.pool.reserveVersion), benchBase: r.pool.benchBase, exVersion: s(r.pool.excludeSet.version), train: r.pool.excludeSet.splits.includes('train'), holdout: r.pool.excludeSet.splits.includes('holdout') };
}

const num = (x: string) => (x.trim() === '' ? NaN : Number(x));
/** The draft rules object of the form state (not yet checked). */
export function rulesOf(f: FormState): unknown {
  const phases = STEP_PHASES.filter((p) => (p === 'build' ? f.src === 'build' : f.phases.includes(p)));
  const pool = f.src === 'build'
    ? { source: 'build', build: { base: f.bBase.trim().toLowerCase(), missionFrom: num(f.bFrom), missionTo: num(f.bTo), excludeCommitted: true, maxCandidates: num(f.bMax) } }
    : { source: 'reserve', reserveFile: 'reserve.json', reserveVersion: num(f.reserveVersion), benchBase: f.benchBase.trim().toLowerCase(),
      excludeSet: { file: 'tasks.json', version: num(f.exVersion), splits: [...(f.train ? ['train'] : []), ...(f.holdout ? ['holdout'] : [])] } };
  return {
    schema: 2, plan: { kind: 'measure', phases }, pool,
    screening: { maxResults: num(f.maxResults), earlyStopSame: num(f.earlyStopSame), countEarlierScreen: f.src === 'build' ? false : f.countEarlierScreen, batchBResults: num(f.batchBResults), capMin: num(f.capMin), dailyCapMin: num(f.dailyCapMin) },
    select: { pickLow: num(f.pickLow), pickHigh: num(f.pickHigh), trainSize: num(f.trainSize), powerBound: num(f.powerBound), currentSet: { version: num(f.csVersion), base: f.csBase.trim().toLowerCase() } },
    calibration: { trainRuns: num(f.trainRuns) }, reviews: { perDay: num(f.perDay) },
  };
}

/** The checked draft rules, or the field the contract names (never the input's text). */
export function checkForm(f: FormState): { ok: true; rules: StepRules2 } | { ok: false; field: string } {
  try { return { ok: true, rules: parseStepRules(rulesOf(f), 'draft') as StepRules2 }; }
  catch (e) { return { ok: false, field: e instanceof StepInputError ? e.field : 'rules' }; }
}

/** The first problem as one plain sentence naming where it is. */
const WHERE: Record<string, string> = {
  'plan.phases': 'the phases (they keep their order; Screening B and Selection need Screening A)',
  'pool.excludeSet.splits': 'the excluded splits (at least one)', 'pool.benchBase': 'the bench base (40 hex characters)',
  'pool.build.base': 'the build base (40 hex characters)', 'pool.build.missionTo': 'the last mission (not below the first)',
  'select.currentSet.base': 'the current set base (40 hex characters)', 'select.pickHigh': 'the highest pick rate (not below the lowest)',
  'screening.earlyStopSame': 'the early stop (not above the results)', 'select.powerBound': 'the power bound (above 0, up to 1)',
};
const whereOf = (field: string) => WHERE[field] ?? field;

function Num({ label, v, set, range, field, bad, step = 1, help }: { label: string; v: string; set: (x: string) => void; range?: readonly [number, number]; field: string; bad: string | null; step?: number; help?: string }) {
  const invalid = bad === field;
  return (
    <label className="stp-fld stp-num" title={help}><span className="evo-limit-l">{label}{range && <span className="dim stp-range tnum"> {range[0]}–{range[1]}</span>}</span>
      <input className="input" type="number" inputMode="decimal" step={step} min={range?.[0]} max={range?.[1]} value={v} onChange={(e) => set(e.target.value)} aria-invalid={invalid || undefined} data-rule={field} /></label>
  );
}
function Hex({ label, v, set, field, bad }: { label: string; v: string; set: (x: string) => void; field: string; bad: string | null }) {
  const invalid = bad === field || (v !== '' && !HEX40.test(v.trim().toLowerCase()));
  return (
    <label className="stp-fld"><span className="evo-limit-l">{label}</span>
      <input className="input mono" value={v} maxLength={40} spellCheck={false} placeholder="40 hex characters" onChange={(e) => set(e.target.value)} aria-invalid={invalid || undefined} data-rule={field} /></label>
  );
}
function Group({ icon: Icon, title, help, children }: { icon: typeof Database; title: string; help: string; children: ReactNode }) {
  return (
    <fieldset className="stp-grp"><legend><Icon size={13} aria-hidden />{title}<HelpTrigger k={help} /></legend>{children}</fieldset>
  );
}

/** The next free number: one above the newest step. */
export const nextStepNumber = (steps: StepDto[]) => Math.min(STEP_NUMBER.max, steps.reduce((m, x) => Math.max(m, x.number), 0) + 1);

/** The form, new (a number to choose) or an edit of a draft. Saving stores the design as waiting for the scrub (S15-R3) and the rules with the draft (S16-R2). */
export function StepForm({ step, nextNumber, onClose, onSave }: {
  step: StepDto | null; nextNumber: number; onClose: () => void;
  onSave: (n: number, d: { title: string; goal: string; designMd: string; rules: StepRules2 }) => Promise<void>;
}) {
  const reduce = useReducedMotion();
  const [num_, setNum] = useState(String(step?.number ?? nextNumber));
  const [title, setTitle] = useState(step?.designMd == null && step ? '' : step?.title ?? '');
  const [goal, setGoal] = useState(step?.goal ?? '');
  const [md, setMd] = useState(step?.designMd ?? '');
  const [f, setF] = useState<FormState>(() => formOf(step?.draftRules ?? null));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const n = Number(num_);
  const L = STEP_TEXT_LIMITS;
  const R = STEP_RULE_RANGES;
  const checked = useMemo(() => checkForm(f), [f]);
  const bad = checked.ok ? null : checked.field;
  const set = <K extends keyof FormState>(k: K) => (v: FormState[K]) => { setErr(null); setF((x) => ({ ...x, [k]: v })); };
  const textOk = Number.isInteger(n) && n >= STEP_NUMBER.min && n <= STEP_NUMBER.max && title.trim() !== '' && goal.trim() !== '' && md.trim() !== '';
  const valid = textOk && checked.ok;
  const build = f.src === 'build';
  const toggle = (p: StepPhase) => { if (p === 'build') return; set('phases')(f.phases.includes(p) ? f.phases.filter((q) => q !== p) : STEP_PHASES.filter((q) => q === p || f.phases.includes(q))); };
  const go = async () => {
    if (!valid || busy || !checked.ok) return;
    setBusy(true); setErr(null);
    try { await onSave(n, { title: title.trim(), goal: goal.trim(), designMd: md, rules: checked.rules }); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const planned = STEP_PHASES.filter((p) => (p === 'build' ? build : f.phases.includes(p)));
  return (
    <Modal title={step ? `Edit the draft of step ${step.number}` : 'New step'} icon={ScrollText} help="evolve.steps.new" size="xl" onClose={() => { if (!busy) onClose(); }}
      sub="The design is scrubbed by the runner before others can read it; you see your own text meanwhile. The rules are checked here and again by the server."
      footer={<>
        {!checked.ok && <span className="bad stp-form-bad" role="status" data-form-invalid="">Not valid at {whereOf(checked.field)}</span>}
        <span className="spacer" />
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!valid || busy} onClick={() => { void go(); }} data-draft-save="">{busy ? <Loader2 size={14} className="spin" aria-hidden /> : <Save size={14} aria-hidden />}Save draft</button></>}>
      <div className="stp-form" data-step-form="">
        <div className="col stp-form-l">
          <div className="row" style={{ gap: 10, alignItems: 'end' }}>
            <label className="stp-fld" style={{ width: 90 }}><span className="evo-limit-l">Number</span>
              <input className="input" type="number" min={STEP_NUMBER.min} max={STEP_NUMBER.max} value={num_} disabled={!!step || busy} onChange={(e) => setNum(e.target.value)} data-draft-number="" /></label>
            <label className="stp-fld" style={{ flex: 1 }}><span className="evo-limit-l">Title</span>
              <input className="input" value={title} maxLength={L.title} disabled={busy} onChange={(e) => setTitle(e.target.value)} data-autofocus="" data-draft-title="" /></label>
          </div>
          <label className="stp-fld"><span className="evo-limit-l">Goal</span>
            <textarea className="input" rows={2} value={goal} maxLength={L.goal} disabled={busy} onChange={(e) => setGoal(e.target.value)} data-draft-goal="" /></label>
          <label className="stp-fld" style={{ flex: 1 }}><span className="evo-limit-l">Design (markdown)</span>
            <textarea className="input stp-json" rows={12} value={md} maxLength={L.designMd} spellCheck={false} disabled={busy} onChange={(e) => setMd(e.target.value)} data-draft-design="" /></label>
        </div>
        <div className="col stp-form-r">
          <Group icon={ListTree} title="Plan" help="evolve.steps.form.plan">
            <div className="stp-phase-toggles" role="group" aria-label="Phases of the plan, in their fixed order" data-plan-toggles="">
              {STEP_PHASES.map((p, i) => {
                const on = p === 'build' ? build : f.phases.includes(p);
                const Ic = PHASE_ICON[p];
                return (
                  <motion.button key={p} type="button" className={cx('stp-toggle', on && 'on')} aria-pressed={on} disabled={busy || p === 'build'} onClick={() => toggle(p)} data-phase-toggle={p}
                    title={p === 'build' ? 'The build runs exactly when the pool is built' : on ? `Leave ${PHASE_LABEL[p]} out` : `Add ${PHASE_LABEL[p]}`}
                    initial={reduce ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * .03 }}>
                    {on ? <CircleCheck size={12} aria-hidden /> : <Circle size={12} aria-hidden />}<Ic size={12} aria-hidden />{PHASE_LABEL[p]}
                  </motion.button>
                );
              })}
            </div>
            <div className="dim stp-sub" data-plan-line="">{planned.map((p) => PHASE_LABEL[p]).join(' → ') || 'no phase'}</div>
          </Group>
          <Group icon={Database} title="Pool" help="evolve.steps.form.pool">
            <div data-pool-source="">
              <Segmented size="sm" ariaLabel="Pool source" value={f.src} onChange={(k: Src) => { setErr(null); setF((x) => ({ ...x, src: k, countEarlierScreen: k === 'build' ? false : x.countEarlierScreen })); }}
                options={[{ key: 'reserve', label: 'Reserve', title: 'Step 15\'s reserve of tasks' }, { key: 'build', label: 'Built from missions', title: 'A pool the build makes from went-live missions' }]} />
            </div>
            {build ? (
              <div className="stp-fgrid">
                <Hex label="Base" v={f.bBase} set={set('bBase')} field="pool.build.base" bad={bad} />
                <Num label="First mission" v={f.bFrom} set={set('bFrom')} range={OTHER.mission} field="pool.build.missionFrom" bad={bad} />
                <Num label="Last mission" v={f.bTo} set={set('bTo')} range={OTHER.mission} field="pool.build.missionTo" bad={bad} />
                <Num label="Candidates (most)" v={f.bMax} set={set('bMax')} range={OTHER.maxCandidates} field="pool.build.maxCandidates" bad={bad} />
                <div className="dim stp-sub stp-span">Missions that are already committed are left out. A range, never a list.</div>
              </div>
            ) : (
              <div className="stp-fgrid">
                <Hex label="Bench base" v={f.benchBase} set={set('benchBase')} field="pool.benchBase" bad={bad} />
                <Num label="Reserve version" v={f.reserveVersion} set={set('reserveVersion')} range={OTHER.version} field="pool.reserveVersion" bad={bad} />
                <Num label="Tasks version" v={f.exVersion} set={set('exVersion')} range={OTHER.version} field="pool.excludeSet.version" bad={bad} />
                <div className="stp-fld"><span className="evo-limit-l">Minus the splits</span>
                  <span className="stp-checks-row">
                    <label className="stp-model"><input type="checkbox" checked={f.train} onChange={(e) => set('train')(e.target.checked)} data-split="train" />train</label>
                    <label className="stp-model"><input type="checkbox" checked={f.holdout} onChange={(e) => set('holdout')(e.target.checked)} data-split="holdout" />holdout</label>
                  </span></div>
              </div>
            )}
          </Group>
          <Group icon={ScanSearch} title="Screening" help="evolve.steps.form.screening">
            <div className="stp-fgrid">
              <Num label="Results (most)" v={f.maxResults} set={set('maxResults')} range={R.maxResults} field="screening.maxResults" bad={bad} />
              <Num label="Early stop at" v={f.earlyStopSame} set={set('earlyStopSame')} range={R.earlyStopSame} field="screening.earlyStopSame" bad={bad} />
              <Num label="Batch B results" v={f.batchBResults} set={set('batchBResults')} range={R.batchBResults} field="screening.batchBResults" bad={bad} />
              <Num label="Total cap, min" v={f.capMin} set={set('capMin')} range={R.capMin} field="screening.capMin" bad={bad} />
              <Num label="Daily cap, min" v={f.dailyCapMin} set={set('dailyCapMin')} range={R.dailyCapMin} field="screening.dailyCapMin" bad={bad} />
              <label className="stp-model stp-count" title={build ? 'A built pool has no earlier runs' : undefined}><input type="checkbox" checked={build ? false : f.countEarlierScreen} disabled={build || busy} onChange={(e) => set('countEarlierScreen')(e.target.checked)} data-count-earlier="" />count earlier runs</label>
            </div>
          </Group>
          <Group icon={Target} title="Selection" help="evolve.steps.form.select">
            <div className="stp-fgrid">
              <Num label="Pick rate, from" v={f.pickLow} set={set('pickLow')} range={[0, 1]} step={0.01} field="select.pickLow" bad={bad} />
              <Num label="Pick rate, to" v={f.pickHigh} set={set('pickHigh')} range={[0, 1]} step={0.01} field="select.pickHigh" bad={bad} />
              <Num label="Train size" v={f.trainSize} set={set('trainSize')} range={R.trainSize} field="select.trainSize" bad={bad} />
              <Num label="Power bound" v={f.powerBound} set={set('powerBound')} range={[0.01, 1]} step={0.01} field="select.powerBound" bad={bad} />
              <Num label="Current set version" v={f.csVersion} set={set('csVersion')} range={OTHER.version} field="select.currentSet.version" bad={bad} />
              <Hex label="Current set base" v={f.csBase} set={set('csBase')} field="select.currentSet.base" bad={bad} />
            </div>
          </Group>
          <Group icon={Sigma} title="Calibration and reviews" help="evolve.steps.form.calibration">
            <div className="stp-fgrid">
              <Num label="Train runs" v={f.trainRuns} set={set('trainRuns')} range={R.trainRuns} field="calibration.trainRuns" bad={bad} />
              <Num label="Model reviews a day" v={f.perDay} set={set('perDay')} range={R.perDay} field="reviews.perDay" bad={bad} />
            </div>
          </Group>
        </div>
        {err && <div className="oa-banner stp-span" role="alert" data-draft-error=""><ShieldAlert size={15} aria-hidden /><span>{err}</span></div>}
      </div>
    </Modal>
  );
}
