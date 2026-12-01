import { motion } from 'motion/react';
import { CircleCheck, Undo2, SkipForward, TriangleAlert, Gauge, Hourglass, Activity, MessagesSquare } from 'lucide-react';
import type { ReactNode } from 'react';
import type { EvolveChangeDto, EvolveOutcomeRecord, EvolveRunnerStatus } from '../../../../shared/contracts/src/evolve-loop';

/**
 * Evolution step 6 (Task 6): the pure parts of the outcome check's UI (the Settings switches, the 7-day counts on the scorecard, the outcome chip
 * and the "revert waiting for your approval" chip on a change). Relative imports only, no store and no router, like Attack.tsx (the server
 * tests render them). Protected (evolve/protected.txt): an agent must not hide what the outcome check decided.
 */

/** the scorecard's 7-day counts (EvolveRunnerStatus.outcomes; an older runner sends none). They come from the runner's outcome log, not its history. */
export type OutcomeCounts = NonNullable<EvolveRunnerStatus['outcomes']>;
/** the change's outcome record (EvolveChangeDto.outcomeCheck, T5-N1) and its revert */
export type OutcomeRecord = EvolveOutcomeRecord;
export type ChangeRevert = EvolveChangeDto['revert'];

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** "Outcomes (7 days): N kept · M reverted · K errors · L skipped" (the scorecard line). */
export const outcomesLine = (o: OutcomeCounts): string => `Outcomes (7 days): ${o.kept} kept · ${o.reverted} reverted · ${o.error} ${plural(o.error, 'error', 'errors')} · ${o.skipped} skipped`;

/** The exact words of the waiting chip (S6-R14). */
export const REVERT_WAITING = 'Revert waiting for your approval';

type Look = { label: string; tone: 'good' | 'warn' | 'grey'; icon: typeof CircleCheck; note: string };
/** kept green, reverted amber, skipped and error grey (the Evolution page's look). An unknown verdict is grey with its raw name. */
const LOOK: Record<string, Look> = {
  kept: { label: 'Outcome kept', tone: 'good', icon: CircleCheck, note: 'The outcome check measured the live change and found no clear difference, so it stays.' },
  reverted: { label: 'Outcome reverted', tone: 'warn', icon: Undo2, note: 'The outcome check measured the live change, found it clearly worse and filed a revert.' },
  skipped: { label: 'Check skipped', tone: 'grey', icon: SkipForward, note: 'The outcome check did not run for this change.' },
  error: { label: 'Check error', tone: 'grey', icon: TriangleAlert, note: 'The measurement failed, so the change was neither confirmed nor reverted.' },
};

/** "maxRatio" reads "max ratio" */
const keyWords = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
/** at most 2 decimals, no trailing zeros */
const num = (n: number) => String(Math.round(n * 100) / 100);
/** "ratio 2.1, delta ms 620": the deciding numbers of a record (the record never holds a null, T5) */
export function numbersText(numbers: OutcomeRecord['numbers']): string {
  return Object.entries(numbers ?? {}).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)).slice(0, 12).map(([k, v]) => `${keyWords(k)} ${num(v)}`).join(', ');
}

/** The detail line: the reason, then the rule, the journey, the personas note and the deciding numbers. */
export function outcomeDetail(r: OutcomeRecord): string {
  const parts = [r.reason];
  if (r.rule) parts.push(`rule ${r.rule}`);
  if (r.journey) parts.push(`journey ${r.journey}`);
  const nums = numbersText(r.numbers);
  if (nums) parts.push(nums);
  if (r.personas) parts.push('personas ran');
  if (r.personasSkipped === 'cap') parts.push('personas skipped: the day\'s cap was used up');
  if (r.demo) parts.push(`demo: ${r.demo}`);
  return parts.filter(Boolean).join(' · ');
}

/** The hover text: what the verdict means, then the detail. */
export function outcomeTitle(r: OutcomeRecord): string {
  const look: Look | undefined = LOOK[r.verdict];
  return `${look ? look.note : 'An outcome this page does not know.'} ${outcomeDetail(r)}.`;
}

/**
 * The outcome chip of a change (Changes tab). Nothing for a change with no outcome record (made before step 6, or the check was off). The
 * explanation is in the hover title and, for screen readers, as hidden text inside the chip; the `?` help of the Changes tab lists every verdict.
 */
export function OutcomeChip({ outcomeCheck }: { outcomeCheck: OutcomeRecord | null | undefined }) {
  if (!outcomeCheck || !outcomeCheck.verdict) return null;
  const look: Look | undefined = LOOK[outcomeCheck.verdict];
  const Icon = look?.icon ?? Gauge;
  const why = outcomeTitle(outcomeCheck);
  return (
    <span className={`chip evo-outcome ${look?.tone ?? 'grey'}`} data-outcome-check={outcomeCheck.verdict} title={why}>
      <Icon size={12} aria-hidden /><span data-outcome-label="">{look ? look.label : `Outcome: ${String(outcomeCheck.verdict)}`}</span><span className="sr-only">. {why}</span>
    </span>
  );
}

/** Who filed a revert, as words. */
const byText = (by: 'outcome' | 'thumbs' | null | undefined) => (by === 'outcome' ? ' (filed by the outcome check)' : by === 'thumbs' ? ' (filed by a thumbs down)' : '');

/** "Revert waiting for your approval": the change's revert mission is in state needs_owner (S6-R14). Nothing otherwise. */
export function RevertWaitingChip({ revert }: { revert: ChangeRevert | undefined }) {
  if (!revert || revert.state !== 'needs_owner') return null;
  const why = `Revert ${revert.mission}${byText(revert.by)} is waiting for your approval before it goes live.`;
  return (
    <span className="chip evo-outcome evo-revert-wait warn" data-revert-waiting="" title={why}>
      <Hourglass size={12} aria-hidden />{REVERT_WAITING}<span className="sr-only">. {why}</span>
    </span>
  );
}

/** The detail line under a change's chips: what the outcome check decided and why. Nothing without an outcome record. */
export function OutcomeDetail({ outcomeCheck }: { outcomeCheck: OutcomeRecord | null | undefined }) {
  if (!outcomeCheck || !outcomeCheck.verdict) return null;
  const text = outcomeDetail(outcomeCheck);
  return <div className="dim evo-outcome-detail" data-outcome-detail="" title={text}>{text}</div>;
}

/**
 * The scorecard's outcome line: the 7-day counts (only when the runner reports them; an older runner does not). `outcomeOn` is the Settings
 * switch (null: not known). Off with nothing counted reads "Outcome check off" instead of zeros; off with counts keeps them and adds an
 * "Outcome check off" tag (the runner's brake may have turned it off). The counts are a list, so a screen reader hears four items. They come
 * from the runner's outcome log, so there is no "from recent runner history" note (that is only for counts read from the history).
 */
export function OutcomesLine({ outcomes, outcomeOn, help }: { outcomes: OutcomeCounts | null | undefined; outcomeOn?: boolean | null; help?: ReactNode }) {
  if (!outcomes) return null;
  const parts: { k: string; n: number; label: string; tone: string }[] = [
    { k: 'kept', n: outcomes.kept, label: 'kept', tone: 'good' },
    { k: 'reverted', n: outcomes.reverted, label: 'reverted', tone: 'warn' },
    { k: 'error', n: outcomes.error, label: plural(outcomes.error, 'error', 'errors'), tone: 'grey' },
    { k: 'skipped', n: outcomes.skipped, label: 'skipped', tone: 'grey' },
  ];
  const off = outcomeOn === false;
  const none = outcomes.kept + outcomes.reverted + outcomes.error + outcomes.skipped === 0;
  const title = off && none ? 'The outcome check is off: no change was measured in the last 7 days.' : `${outcomesLine(outcomes)}, from the runner's outcome log.${off ? ' The outcome check is off now.' : ''}`;
  return (
    <motion.div className="evo-outcomes" data-outcomes="" data-outcomes-state={off ? 'off' : 'on'} title={title}
      initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .3, delay: .2 }}>
      <span className="evo-outcomes-h"><Activity size={14} aria-hidden /><b>Outcomes (7 days):</b></span>{' '}
      {off && none
        ? <span className="evo-outcomes-off" data-outcomes-off="">Outcome check off</span>
        : (
          <>
            <ul className="evo-outcomes-v" data-outcomes-line="">
              {parts.map((p) => (
                <li key={p.k} className={`evo-outcomes-n ${p.tone}`} data-outcomes-k={p.k}><b className="tnum">{p.n}</b> {p.label}</li>
              ))}
            </ul>
            {off && <span className="evo-outcomes-off" data-outcomes-off="">Outcome check off</span>}
          </>
        )}
      {help}
    </motion.div>
  );
}

/** One Settings switch of step 6 (off by default, S6-R7): the same look as the Attacker switch. */
function StepSwitch({ id, icon: Icon, label, onText, offText, value, onChange, busy, marker, help }: {
  help?: ReactNode; id: string; icon: typeof Gauge; label: string; onText: string; offText: string; value: boolean; onChange: (v: boolean) => void; busy?: boolean; marker: string;
}) {
  const marks = { [`data-${marker}`]: value ? '1' : '0' };
  const sw = { [`data-${marker}-switch`]: '' };
  return (
    <div className="evo-attacker" {...marks}>
      <div className="row" style={{ gap: 12, justifyContent: 'space-between' }}>
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6, fontWeight: 600, fontSize: 13 }}><Icon size={15} className="info" aria-hidden /><span id={`${id}-l`}>{label}</span>{help}</div>
          <div className="dim" id={`${id}-d`} style={{ fontSize: 12 }}>{value ? onText : offText}</div>
        </div>
        {/* the accessible name is the visible label (WCAG 2.5.3); the state text describes it */}
        <motion.button type="button" role="switch" aria-checked={value} aria-labelledby={`${id}-l`} aria-describedby={`${id}-d`} className="switch" disabled={busy} onClick={() => onChange(!value)} whileTap={{ scale: .94 }} {...sw} />
      </div>
    </div>
  );
}

/** Settings › Evolution: the Outcome check switch (off by default, S6-R7). */
export function OutcomeSwitch({ value, onChange, busy, help }: { value: boolean; onChange: (v: boolean) => void; busy?: boolean; help?: ReactNode }) {
  return <StepSwitch help={help} id="evo-outcome" icon={Gauge} label="Outcome check of live changes" marker="outcome" value={value} onChange={onChange} busy={busy}
    onText="On: after a change goes live, the runner measures the journeys and the chat; a clearly worse change is reverted."
    offText="Off: live changes are not measured afterwards." />;
}

/** Settings › Evolution: the Daily chat check switch (off by default, S6-R7). */
export function ChatCheckSwitch({ value, onChange, busy, help }: { value: boolean; onChange: (v: boolean) => void; busy?: boolean; help?: ReactNode }) {
  return <StepSwitch help={help} id="evo-chatcheck" icon={MessagesSquare} label="Daily chat check of AI Chat" marker="chatcheck" value={value} onChange={onChange} busy={busy}
    onText="On: once a day, 3 personas ask 3 questions and a judge scores the answers from 1 to 5."
    offText="Off: AI Chat is not checked every day." />;
}
