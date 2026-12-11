import { motion, useReducedMotion } from 'motion/react';
import { useMemo, useState } from 'react';
import { Snowflake, Loader2, ShieldAlert, Hash, Clock, UserRound, Lock, ListTree } from 'lucide-react';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { Modal } from '@/components/ui/Modal';
import { cx } from '@/lib/format';
import { parseStepRules, StepInputError, type AnyStepRules, type StepDto, type StepPhase, type StepPoolReserve, type StepRules } from '@contracts';
import { rulesHash } from './stepHash';

/**
 * Evolution step 15 (Task 11): the rules card of the Steps tab (S15-R2, R3): the frozen rules as a compact table with the hash, the freeze
 * time and who froze it, and the owner's Freeze. Freeze files an F1 request (ruling R6): the runner adds the pool check and the code pins
 * and records it within a tick, so the card shows the pending request until the rules appear. The hash in the confirmation is computed here
 * from the rules typed (the same canonical JSON the server hashes). Aggregates only: a pool is shown as its selector and its count.
 */

const when = (iso: string | null | undefined) => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
export const HASH_SHOWN = 12;
/** Item 14 (S16-R10): the freeze help text, verbatim. */
export const FREEZE_HELP = 'Freezing fixes these rules before any data. They cannot change after the first screening run, or after the pool is pinned.';
export const FREEZE_PENDING_TEXT = 'Freeze requested — the runner records it within a minute';

/** The phase names as people read them (the plan's nodes, the form's toggles and the rules table). */
export const PHASE_LABEL: Record<StepPhase, string> = { build: 'Build', batchA: 'Screening A', batchB: 'Screening B', select: 'Selection', report: 'Report' };
const short = (h: string) => (h ? h.slice(0, 7) : '—');

/** The groups and rows of a rules object (schema 1, or a schema 2 draft or version) as text, in reading order. */
export function ruleRows(r: AnyStepRules): { group: string; rows: [string, string][] }[] {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const bp = 'source' in r.pool && r.pool.source === 'build' ? r.pool : null;
  const rp = bp ? null : (r.pool as StepRules['pool'] | StepPoolReserve);
  const poolRows: [string, string][] = bp
    ? [['Source', 'built from missions'], ['Base', short(bp.build.base)], ['Missions', `${bp.build.missionFrom} to ${bp.build.missionTo}`], ['Candidates', `up to ${bp.build.maxCandidates}`],
      ['Tasks', bp.poolCount != null ? String(bp.poolCount) : 'at the pin'], ['Pool hash', bp.poolSha256 ? bp.poolSha256.slice(0, 8) : 'at the pin']]
    : rp ? [['Source', 'reserve'], ['Reserve', `v${rp.reserveVersion}`], ['Bench base', short(rp.benchBase)],
      ['Minus', `tasks v${rp.excludeSet.version} ${rp.excludeSet.splits.join('+')}`],
      ['Tasks', rp.poolCount != null ? String(rp.poolCount) : 'at the freeze'], ['Pool hash', rp.poolSha256 ? rp.poolSha256.slice(0, 8) : 'at the freeze']] : [];
  const out: { group: string; rows: [string, string][] }[] = [];
  if (r.schema === 2) out.push({ group: 'Plan', rows: [['Phases', r.plan.phases.map((p) => PHASE_LABEL[p]).join(' · ')]] });
  out.push(
    { group: 'Pool', rows: poolRows },
    { group: 'Screening', rows: [
      ['Results', `up to ${r.screening.maxResults}`], ['Early stop', `at ${r.screening.earlyStopSame} same`],
      ['Earlier', r.screening.countEarlierScreen ? 'counted' : 'not counted'], ['Batch B', `${r.screening.batchBResults} fresh`],
      ['Caps', `${r.screening.capMin} min total · ${r.screening.dailyCapMin} a day`],
    ] },
    { group: 'Selection', rows: [
      ['Pick rate', `${pct(r.select.pickLow)} to ${pct(r.select.pickHigh)}`], ['Train size', String(r.select.trainSize)], ['Power bound', String(r.select.powerBound)],
      ...(r.schema === 2 ? [['Current set', `v${r.select.currentSet.version} at ${short(r.select.currentSet.base)}`] as [string, string]] : []),
    ] },
    { group: 'Calibration and reviews', rows: [['Train runs', String(r.calibration.trainRuns)], ['Model reviews', `${r.reviews.perDay} a day`]] },
  );
  return out;
}

/** The rules to start the Freeze form from: the current ones, or the step 15 workload's constants with an empty pool (the owner fills in the base and the pool). */
export function rulesDraft(current: AnyStepRules | null): string {
  const r = current ?? {
    schema: 1,
    pool: { reserveFile: 'reserve.json', reserveVersion: 1, benchBase: '', excludeSet: { file: 'tasks.json', version: 1, splits: ['train', 'holdout'] }, poolSha256: '', poolCount: 1 },
    screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
    select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
    calibration: { trainRuns: 16 }, reviews: { perDay: 3 },
  };
  return JSON.stringify(r, null, 2);
}

/** Parses the Freeze form's text: the rules and their hash, or the field the contract names (never the text). */
export function checkRulesText(text: string): { ok: true; rules: AnyStepRules; hash: string } | { ok: false; field: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, field: 'json' }; }
  try {
    const rules = parseStepRules(raw);
    return { ok: true, rules, hash: rulesHash(rules) };
  }
  catch (e) { return { ok: false, field: e instanceof StepInputError ? e.field : 'rules' }; }
}

/** An F1 request the runner has not finished (pending or claimed). */
export const openFreeze = (s: StepDto) => s.requests.find((r) => r.fn === 'F1' && (r.state === 'pending' || r.state === 'claimed')) ?? null;

/** Why Freeze is off for this step, or null when the owner may press it. */
export function freezeBlocked(step: StepDto, owner: boolean): string | null {
  const closed = step.state === 'closed' || step.state === 'abandoned';
  return !owner ? 'Only the owner can freeze rules.' : step.designState === 'pending-scrub' ? 'The design is waiting for the scrub.' : closed ? 'This step is closed.'
    : openFreeze(step) ? FREEZE_PENDING_TEXT : step.state === 'frozen' && step.rules?.rules.schema === 2 ? 'These rules are frozen. A later version only adds the pool pin.' : null;
}

/** The freeze confirmation: a draft with stored rules shows them and freezes them; any other step keeps step 15's form (the rules as JSON). */
export function FreezeModal({ step, owner, onClose, onFreeze }: { step: StepDto; owner: boolean; onClose: () => void; onFreeze: (rules?: AnyStepRules) => Promise<void> }) {
  const stored = step.state === 'draft' ? step.draftRules : null;
  const [text, setText] = useState(() => rulesDraft(step.rules?.rules ?? null));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const checked = useMemo(() => (stored ? null : checkRulesText(text)), [text, stored]);
  const same = checked?.ok === true && step.rules?.sha256 === checked.hash;
  const can = owner && !busy && (stored != null || (checked?.ok === true && !same));
  const go = async () => {
    if (!can) return;
    setBusy(true); setErr(null);
    try { await onFreeze(stored ? undefined : checked?.ok ? checked.rules : undefined); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={`Freeze the rules of step ${step.number}?`} icon={Snowflake} help="evolve.steps.freeze" size="lg" tone="warn" onClose={() => { if (!busy) onClose(); }}
      sub="The runner records the rules and the code they bind within a minute. After the first stamped run they are final."
      footer={<>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!can} onClick={() => { void go(); }} data-freeze-confirm="">
          {busy ? <Loader2 size={14} className="spin" aria-hidden /> : <Snowflake size={14} aria-hidden />}{checked?.ok ? `Freeze ${checked.hash.slice(0, HASH_SHOWN)}` : 'Freeze'}
        </button></>}>
      <div className="col" style={{ gap: 10 }}>
        {stored ? (
          <div className="stp-rules-grid stp-freeze-rules" data-freeze-draft="">
            {ruleRows(stored).map((g) => (
              <div key={g.group} className="stp-rg"><div className="stp-rg-h">{g.group}</div>
                <table className="stp-rt" aria-label={g.group}><tbody>{g.rows.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td className="tnum">{v}</td></tr>)}</tbody></table></div>
            ))}
          </div>
        ) : (
          <>
            <label htmlFor="stp-rules-json" className="evo-limit-l">Rules (JSON)</label>
            <textarea id="stp-rules-json" className="input stp-json" rows={14} spellCheck={false} value={text} disabled={busy} onChange={(e) => { setErr(null); setText(e.target.value); }} data-autofocus="" data-rules-json="" />
            <div className="stp-hash-line" aria-live="polite" data-freeze-hash="">
              <Hash size={13} aria-hidden />
              {checked?.ok
                ? <>Hash <code>{checked.hash.slice(0, HASH_SHOWN)}</code><span className="dim">{checked.hash.slice(HASH_SHOWN)}</span>{same && <span className="dim"> — equal to the current version</span>}</>
                : <span className="bad">Not valid at <code>{checked && !checked.ok ? checked.field : 'rules'}</code>. Fix the rules to see their hash.</span>}
            </div>
          </>
        )}
        <div className="stp-hash-line dim"><Snowflake size={13} aria-hidden />{FREEZE_HELP}</div>
        {!owner && <div className="oa-banner" role="note"><Lock size={15} aria-hidden /><span>Only the owner (the first administrator) can freeze rules.</span></div>}
        {err && <div className="oa-banner" role="alert" data-freeze-error=""><ShieldAlert size={15} aria-hidden /><span>{err}</span></div>}
      </div>
    </Modal>
  );
}

/** The rules card: the draft's rules or the frozen version as a table with the hash, freeze time and freezer, and the state of the freeze request. The owner's buttons are in the phase card. */
export function StepRulesCard({ step }: { step: StepDto }) {
  const reduce = useReducedMotion();
  const rules = step.rules;
  const pending = openFreeze(step);
  const newestF1 = step.requests.find((r) => r.fn === 'F1'); // newest first: an old refusal must not outlive a later request
  const refused = !pending && newestF1?.state === 'refused' ? newestF1 : undefined;
  const shown = rules?.rules ?? step.draftRules;
  return (
    <section className="subpanel evo-card stp-card stp-rules" aria-label="Rules" data-rules-card="" data-frozen={rules ? '1' : '0'}>
      <div className="row evo-card-h">
        <Snowflake size={15} className="info" aria-hidden /><b>Rules</b><HelpTrigger k="evolve.steps.rules" />
        {rules && <span className="chip sm" style={{ ['--h' as string]: 205 }} data-rules-version={rules.version}>v{rules.version}</span>}
        {!rules && step.draftRules && <span className="chip sm" style={{ ['--h' as string]: 205 }} data-rules-draft="">draft</span>}
      </div>
      {pending && (
        <motion.div className="stp-note good" role="status" data-freeze-pending="" initial={reduce ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}>
          <Loader2 size={13} className="spin" aria-hidden />{FREEZE_PENDING_TEXT}
        </motion.div>
      )}
      {!pending && refused && <div className="stp-note bad" role="status" data-freeze-refused=""><ShieldAlert size={13} aria-hidden />The last freeze request was refused{refused.reason ? `: ${refused.reason}` : '.'}</div>}
      {!shown ? (
        <div className="stp-none dim" data-rules-none="">
          <ListTree size={16} aria-hidden />
          <span>{step.state === 'draft' ? 'Not frozen yet. The rules are fixed before any data arrives; the owner freezes them here.' : 'This step has no frozen rules.'}</span>
        </div>
      ) : (
        <>
          {rules && (
            <dl className="stp-meta" data-rules-meta="">
              <div><dt><Hash size={12} aria-hidden />Hash</dt><dd><code className="stp-hash" title={rules.sha256} data-rules-hash={rules.sha256.slice(0, HASH_SHOWN)}><b>{rules.sha256.slice(0, HASH_SHOWN)}</b>{rules.sha256.slice(HASH_SHOWN)}</code></dd></div>
              <div><dt><Clock size={12} aria-hidden />Frozen</dt><dd><span data-frozen-at=""><time dateTime={rules.frozenAt}>{when(rules.frozenAt)}</time></span><span className="dim"> by </span><span className="stp-by" data-frozen-by=""><UserRound size={11} aria-hidden />{rules.frozenBy}</span></dd></div>
            </dl>
          )}
          <div className="stp-rules-grid" role="region" aria-label={rules ? 'Frozen rules (scrolls)' : 'Draft rules (scrolls)'} tabIndex={0} data-rules-table="">
            {ruleRows(shown).map((g, gi) => (
              <motion.div key={g.group} className="stp-rg" initial={reduce ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: gi * .05 }}>
                <div className="stp-rg-h">{g.group}</div>
                <table className="stp-rt" aria-label={g.group}><tbody>{g.rows.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td className={cx('tnum')}>{v}</td></tr>)}</tbody></table>
              </motion.div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
