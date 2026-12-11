import { motion, useReducedMotion } from 'motion/react';
import { useMemo, useState } from 'react';
import { Snowflake, Loader2, ShieldAlert, Hash, Clock, UserRound, Lock, ListTree } from 'lucide-react';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { Modal } from '@/components/ui/Modal';
import { cx } from '@/lib/format';
import { parseStepRules, StepInputError, type StepDto, type StepRules } from '@contracts';
import { rulesHash } from './stepHash';

/**
 * Evolution step 15 (Task 11): the rules card of the Steps tab (S15-R2, R3): the frozen rules as a compact table with the hash, the freeze
 * time and who froze it, and the owner's Freeze. Freeze files an F1 request (ruling R6): the runner adds the pool check and the code pins
 * and records it within a tick, so the card shows the pending request until the rules appear. The hash in the confirmation is computed here
 * from the rules typed (the same canonical JSON the server hashes). Aggregates only: a pool is shown as its selector and its count.
 */

const when = (iso: string | null | undefined) => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
export const HASH_SHOWN = 12;
export const FREEZE_PENDING_TEXT = 'Freeze requested — the runner records it within a minute';

/** The groups and rows of a rules object as text, in reading order. */
export function ruleRows(r: StepRules): { group: string; rows: [string, string][] }[] {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  return [
    { group: 'Pool', rows: [
      ['Reserve', `v${r.pool.reserveVersion}`], ['Bench base', r.pool.benchBase.slice(0, 7)],
      ['Minus', `tasks v${r.pool.excludeSet.version} ${r.pool.excludeSet.splits.join('+')}`],
      ['Tasks', String(r.pool.poolCount)], ['Pool hash', r.pool.poolSha256.slice(0, 8)],
    ] },
    { group: 'Screening', rows: [
      ['Results', `up to ${r.screening.maxResults}`], ['Early stop', `at ${r.screening.earlyStopSame} same`],
      ['Earlier', r.screening.countEarlierScreen ? 'counted' : 'not counted'], ['Batch B', `${r.screening.batchBResults} fresh`],
      ['Caps', `${r.screening.capMin} min total · ${r.screening.dailyCapMin} a day`],
    ] },
    { group: 'Selection', rows: [
      ['Pick rate', `${pct(r.select.pickLow)} to ${pct(r.select.pickHigh)}`], ['Train size', String(r.select.trainSize)], ['Power bound', String(r.select.powerBound)],
    ] },
    { group: 'Calibration and reviews', rows: [['Train runs', String(r.calibration.trainRuns)], ['Model reviews', `${r.reviews.perDay} a day`]] },
  ];
}

/** The rules to start the Freeze form from: the current ones, or the step 15 workload's constants with an empty pool (the owner fills in the base and the pool). */
export function rulesDraft(current: StepRules | null): string {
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
export function checkRulesText(text: string): { ok: true; rules: StepRules; hash: string } | { ok: false; field: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, field: 'json' }; }
  try {
    const rules = parseStepRules(raw);
    if (rules.schema !== 1) return { ok: false, field: 'schema' }; // the freeze form of schema 2 comes with the plan's own page
    return { ok: true, rules, hash: rulesHash(rules) };
  }
  catch (e) { return { ok: false, field: e instanceof StepInputError ? e.field : 'rules' }; }
}

/** An F1 request the runner has not finished (pending or claimed). */
export const openFreeze = (s: StepDto) => s.requests.find((r) => r.fn === 'F1' && (r.state === 'pending' || r.state === 'claimed')) ?? null;

function FreezeModal({ step, owner, onClose, onFreeze }: { step: StepDto; owner: boolean; onClose: () => void; onFreeze: (rules: StepRules) => Promise<void> }) {
  const [text, setText] = useState(() => rulesDraft(step.rules?.rules.schema === 1 ? step.rules.rules : null));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const checked = useMemo(() => checkRulesText(text), [text]);
  const same = checked.ok && step.rules?.sha256 === checked.hash;
  const go = async () => {
    if (!checked.ok || busy || same) return;
    setBusy(true); setErr(null);
    try { await onFreeze(checked.rules); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={`Freeze the rules of step ${step.number}?`} icon={Snowflake} help="evolve.steps.freeze" size="lg" tone="warn" onClose={() => { if (!busy) onClose(); }}
      sub="The runner records the rules and the code they bind within a minute. After the first stamped run they are final."
      footer={<>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!owner || !checked.ok || same || busy} onClick={() => { void go(); }} data-freeze-confirm="">
          {busy ? <Loader2 size={14} className="spin" aria-hidden /> : <Snowflake size={14} aria-hidden />}{checked.ok ? `Freeze ${checked.hash.slice(0, HASH_SHOWN)}` : 'Freeze'}
        </button></>}>
      <div className="col" style={{ gap: 10 }}>
        <label htmlFor="stp-rules-json" className="evo-limit-l">Rules (JSON)</label>
        <textarea id="stp-rules-json" className="input stp-json" rows={14} spellCheck={false} value={text} disabled={busy} onChange={(e) => { setErr(null); setText(e.target.value); }} data-autofocus="" data-rules-json="" />
        <div className="stp-hash-line" aria-live="polite" data-freeze-hash="">
          <Hash size={13} aria-hidden />
          {checked.ok
            ? <>Hash <code>{checked.hash.slice(0, HASH_SHOWN)}</code><span className="dim">{checked.hash.slice(HASH_SHOWN)}</span>{same && <span className="dim"> — equal to the current version</span>}</>
            : <span className="bad">Not valid at <code>{checked.field}</code>. Fix the rules to see their hash.</span>}
        </div>
        {!owner && <div className="oa-banner" role="note"><Lock size={15} aria-hidden /><span>Only the owner (the first administrator) can freeze rules.</span></div>}
        {err && <div className="oa-banner" role="alert" data-freeze-error=""><ShieldAlert size={15} aria-hidden /><span>{err}</span></div>}
      </div>
    </Modal>
  );
}

/** The rules card: hash, freeze time and freezer, the rules table, the pending F1 request and the owner's Freeze. */
export function StepRulesCard({ step, owner, onFreeze }: { step: StepDto; owner: boolean; onFreeze: (rules: StepRules) => Promise<void> }) {
  const reduce = useReducedMotion();
  const [open, setOpen] = useState(false);
  const rules = step.rules;
  const pending = openFreeze(step);
  const newestF1 = step.requests.find((r) => r.fn === 'F1'); // newest first: an old refusal must not outlive a later request
  const refused = !pending && newestF1?.state === 'refused' ? newestF1 : undefined;
  const closed = step.state === 'closed' || step.state === 'abandoned';
  const blocked = step.designState === 'pending-scrub' ? 'The design is waiting for the scrub.' : closed ? 'This step is closed.' : !owner ? 'Only the owner can freeze rules.' : pending ? FREEZE_PENDING_TEXT : null;
  return (
    <section className="subpanel evo-card stp-card stp-rules" aria-label="Rules" data-rules-card="" data-frozen={rules ? '1' : '0'}>
      <div className="row evo-card-h">
        <Snowflake size={15} className="info" aria-hidden /><b>Rules</b><HelpTrigger k="evolve.steps.rules" />
        {rules && <span className="chip sm" style={{ ['--h' as string]: 205 }} data-rules-version={rules.version}>v{rules.version}</span>}
        <span className="spacer" />
        <button type="button" className="btn sm primary" disabled={blocked != null} title={blocked ?? (rules ? 'Freeze a new rules version' : 'Freeze the rules')} onClick={() => setOpen(true)} data-freeze="">
          {pending ? <Loader2 size={13} className="spin" aria-hidden /> : <Snowflake size={13} aria-hidden />}Freeze
        </button>
        <HelpTrigger k="evolve.steps.freeze" />
      </div>
      {pending && (
        <motion.div className="stp-note good" role="status" data-freeze-pending="" initial={reduce ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}>
          <Loader2 size={13} className="spin" aria-hidden />{FREEZE_PENDING_TEXT}
        </motion.div>
      )}
      {!pending && refused && <div className="stp-note bad" role="status" data-freeze-refused=""><ShieldAlert size={13} aria-hidden />The last freeze request was refused{refused.reason ? `: ${refused.reason}` : '.'}</div>}
      {!rules ? (
        <div className="stp-none dim" data-rules-none="">
          <ListTree size={16} aria-hidden />
          <span>{step.state === 'draft' ? 'Not frozen yet. The rules are fixed before any data arrives; the owner freezes them here.' : 'This step has no frozen rules.'}</span>
        </div>
      ) : (
        <>
          <dl className="stp-meta" data-rules-meta="">
            <div><dt><Hash size={12} aria-hidden />Hash</dt><dd><code className="stp-hash" title={rules.sha256} data-rules-hash={rules.sha256.slice(0, HASH_SHOWN)}><b>{rules.sha256.slice(0, HASH_SHOWN)}</b>{rules.sha256.slice(HASH_SHOWN)}</code></dd></div>
            <div><dt><Clock size={12} aria-hidden />Frozen</dt><dd><span data-frozen-at=""><time dateTime={rules.frozenAt}>{when(rules.frozenAt)}</time></span><span className="dim"> by </span><span className="stp-by" data-frozen-by=""><UserRound size={11} aria-hidden />{rules.frozenBy}</span></dd></div>
          </dl>
          <div className="stp-rules-grid" role="region" aria-label="Frozen rules (scrolls)" tabIndex={0}>
            {(rules.rules.schema === 1 ? ruleRows(rules.rules) : []).map((g, gi) => (
              <motion.div key={g.group} className="stp-rg" initial={reduce ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: gi * .05 }}>
                <div className="stp-rg-h">{g.group}</div>
                <table className="stp-rt" aria-label={g.group}><tbody>{g.rows.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td className={cx('tnum')}>{v}</td></tr>)}</tbody></table>
              </motion.div>
            ))}
          </div>
        </>
      )}
      {open && <FreezeModal step={step} owner={owner} onClose={() => setOpen(false)} onFreeze={onFreeze} />}
    </section>
  );
}
