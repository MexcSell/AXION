import { motion } from 'motion/react';
import { Swords, ShieldCheck, Bug, ShieldQuestion, ShieldOff, CircleSlash, ShieldX } from 'lucide-react';
import type { ReactNode } from 'react';
import type { EvolveChangeDto, EvolveRunnerStatus, EvolveSettings } from '../../../../shared/contracts/src/evolve-loop';

/**
 * Evolution step 5 (Task 4): the pure parts of the attacker UI (the Settings switch, the 7-day counts on the scorecard, the outcome
 * chip on a change and on its mission). Relative imports only, no store and no router, like Scorecard.tsx (the server tests render them).
 * Protected (evolve/protected.txt): an agent must not hide what the attacker found.
 */

/*
 * TEMPORARY (step 5 Task 4, until Task 2 is merged): web-side mirrors of Task 2's contract additions, as step 4 Task 7 did.
 * Each is an intersection with an optional field, so it compiles before the merge and stays correct after it; after the merge,
 * replace them with the shared types (EvolveSettings.attackerEnabled, EvolveRunnerStatus.attacks, EvolveChangeDto.attack, EvolveInfo.attack).
 */
export const ATTACK_OUTCOMES = ['survived', 'defect', 'invalid', 'error', 'skipped', 'missed'] as const;
export type AttackOutcome = (typeof ATTACK_OUTCOMES)[number];
/**
 * The attack record (Task 2's EvolveAttack, S5-R12): on the mission (EvolveInfo.attack, overwritten by each attempt's attack, D3) and on a
 * Changes row (EvolveChangeDto.attack, where Task 2 adds `attempt`: the mission's attempt number at that time, P4). A defect reads
 * "Defect found in attempt n" when `attempt` is known, else "Defect found".
 */
export interface AttackRecord { outcome: AttackOutcome; files: number; found: number; invalid: number; attempt?: number | null }
export interface AttackCounts { survived: number; defect: number; invalid: number; error: number; sinceDays: 7 }
export type SettingsWithAttacker = EvolveSettings & { attackerEnabled?: boolean };
export type RunnerWithAttacks = EvolveRunnerStatus & { attacks?: AttackCounts };
export type ChangeWithAttack = EvolveChangeDto & { attack?: AttackRecord | null };

/** The D7 note: the counts are read from the runner's history, which keeps its last 1,000 lines. */
export const ATTACKS_SOURCE = 'from recent runner history';

/** "Attacks (7 days): N survived · M defects found · K invalid" (the scorecard line, verbatim from the plan). */
export const attacksLine = (a: AttackCounts): string => `Attacks (7 days): ${a.survived} survived · ${a.defect} defects found · ${a.invalid} invalid`;

/**
 * How each outcome reads: survived green, defect amber, invalid / error grey (the plan). skipped (not attacked: the Attacker was off, a
 * revert, test-only, held) and missed (the injected demo's planted defect was not found) are grey too. An unknown outcome is grey with its raw name.
 */
const LOOK: Record<AttackOutcome, { label: string; tone: 'good' | 'warn' | 'grey'; icon: typeof Swords; note: string }> = {
  survived: { label: 'Attack survived', tone: 'good', icon: ShieldCheck, note: 'The attacker\'s tests found no defect.' },
  defect: { label: 'Defect found', tone: 'warn', icon: Bug, note: 'An attack test found a defect, so the change went back to the engineer (or ended failed on the last attempt).' },
  invalid: { label: 'Attack invalid', tone: 'grey', icon: ShieldQuestion, note: 'The attack did not count: its files were void, flagged, broke the build or were judged invalid.' },
  error: { label: 'Attack error', tone: 'grey', icon: ShieldX, note: 'The attack could not run (an infrastructure error); the change went on without it.' },
  skipped: { label: 'Not attacked', tone: 'grey', icon: ShieldOff, note: 'No attack ran: the Attacker was off, or the change was a revert, test-only or held for the owner.' },
  missed: { label: 'Defect missed', tone: 'grey', icon: CircleSlash, note: 'The demo planted a defect and the attacker did not find it.' },
};

/** The chip's text: "Defect found in attempt 2" when the record says which attempt (P4). */
export function attackLabel(a: Pick<AttackRecord, 'outcome' | 'attempt'>): string {
  const look = LOOK[a.outcome as AttackOutcome];
  if (!look) return `Attack: ${String(a.outcome)}`;
  if (a.outcome === 'defect' && typeof a.attempt === 'number' && a.attempt > 0) return `${look.label} in attempt ${a.attempt}`;
  return look.label;
}

/** The hover text: what the outcome means, then the file counts. */
export function attackTitle(a: AttackRecord): string {
  const look = LOOK[a.outcome as AttackOutcome];
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const counts = a.outcome === 'skipped' ? '' : ` ${n(a.files ?? 0, 'attack file', 'attack files')}, ${n(a.found ?? 0, 'defect', 'defects')} found, ${a.invalid ?? 0} invalid.`;
  return `${look ? look.note : 'An attack outcome this page does not know.'}${counts}`;
}

/**
 * The attack outcome chip of a change (Changes tab) or a mission (its header). Nothing for a change made before step 5, and nothing for
 * `skipped` (no attack ran: the Attacker off, a revert, test-only or held; ruling of fix round 1). The explanation is in the hover title
 * and, for screen readers, as hidden text inside the chip; the `?` help of the Changes tab lists every outcome in visible text.
 */
export function AttackChip({ attack }: { attack: AttackRecord | null | undefined }) {
  if (!attack || !attack.outcome || attack.outcome === 'skipped') return null;
  const look = LOOK[attack.outcome as AttackOutcome];
  const Icon = look?.icon ?? Swords;
  const tone = look?.tone ?? 'grey';
  const why = attackTitle(attack);
  return (
    <span className={`chip evo-attack ${tone}`} data-attack={attack.outcome} title={why}>
      <Icon size={12} aria-hidden /><span data-attack-label="">{attackLabel(attack)}</span><span className="sr-only">. {why}</span>
    </span>
  );
}

/**
 * The scorecard's attack line: the 7-day counts (only when the runner reports them; an older runner does not). `attackerOn` is the
 * Settings switch (null: not known). Off with nothing counted reads "Attacker off" instead of zeros; off with counts keeps them and adds
 * an "Attacker off" tag (the brake may have turned it off). The counts are a list, so a screen reader hears three items, not run-together text.
 */
export function AttacksLine({ attacks, attackerOn, help }: { attacks: AttackCounts | null | undefined; attackerOn?: boolean | null; help?: ReactNode }) {
  if (!attacks) return null;
  const parts: { k: string; n: number; label: string; tone: string }[] = [
    { k: 'survived', n: attacks.survived, label: 'survived', tone: 'good' },
    { k: 'defect', n: attacks.defect, label: 'defects found', tone: 'warn' },
    { k: 'invalid', n: attacks.invalid, label: 'invalid', tone: 'grey' },
  ];
  const off = attackerOn === false;
  const none = attacks.survived + attacks.defect + attacks.invalid + attacks.error === 0;
  const errors = attacks.error > 0 ? ` and ${attacks.error} attack${attacks.error === 1 ? '' : 's'} that could not run (errors)` : '';
  const title = off && none ? 'The Attacker is off: no change was attacked in the last 7 days.' : `${attacksLine(attacks)}${errors}, ${ATTACKS_SOURCE}.${off ? ' The Attacker is off now.' : ''}`;
  return (
    <motion.div className="evo-attacks" data-attacks="" data-attacks-state={off ? 'off' : 'on'} title={title}
      initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .3, delay: .15 }}>
      <span className="evo-attacks-h"><Swords size={14} aria-hidden /><b>Attacks (7 days):</b></span>{' '}
      {off && none
        ? <span className="evo-attacks-off" data-attacks-off="">Attacker off</span>
        : (
          <>
            <ul className="evo-attacks-v" data-attacks-line="">
              {parts.map((p) => (
                <li key={p.k} className={`evo-attacks-n ${p.tone}`} data-attacks-k={p.k}><b className="tnum">{p.n}</b> {p.label}</li>
              ))}
            </ul>
            {off && <span className="evo-attacks-off" data-attacks-off="">Attacker off</span>}
          </>
        )}
      {help}
      {!(off && none) && <span className="dim evo-attacks-src" data-attacks-source="">{ATTACKS_SOURCE}</span>}
    </motion.div>
  );
}

/** Settings › Evolution: the Attacker switch (off by default, S5-R7). */
export function AttackerSwitch({ value, onChange, busy }: { value: boolean; onChange: (v: boolean) => void; busy?: boolean }) {
  return (
    <div className="evo-attacker" data-attacker={value ? '1' : '0'}>
      <div className="row" style={{ gap: 12, justifyContent: 'space-between' }}>
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6, fontWeight: 600, fontSize: 13 }}><Swords size={15} className="info" aria-hidden /><span id="evo-attacker-l">Attacker tests each change</span></div>
          <div className="dim" id="evo-attacker-d" style={{ fontSize: 12 }}>{value
            ? 'On: up to 3 attack tests try to break each change; a defect sends it back.'
            : 'Off: changes go to the Guard without an attack.'}</div>
        </div>
        {/* the accessible name is the visible label (WCAG 2.5.3); the state text describes it */}
        <motion.button type="button" role="switch" aria-checked={value} aria-labelledby="evo-attacker-l" aria-describedby="evo-attacker-d" className="switch" disabled={busy} onClick={() => onChange(!value)} whileTap={{ scale: .94 }} data-attacker-switch="" />
      </div>
    </div>
  );
}
