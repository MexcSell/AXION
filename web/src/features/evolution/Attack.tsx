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
 * The mission's evolve record `attack` (S5-R12), overwritten by each attempt's attack (D3).
 * `attempt` is NOT in Task 2's shape: it is the one field "found in attempt n" (P4) needs, because `evolve.attempt` may already be the
 * next attempt when the record still describes the previous one. Without it a defect reads "Defect found", with no number.
 */
export interface AttackRecord { outcome: AttackOutcome; files: number; found: number; invalid: number; attempt?: number }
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

/** The attack outcome chip of a change (Changes tab) or a mission (its header). Nothing for a change made before step 5. */
export function AttackChip({ attack, size }: { attack: AttackRecord | null | undefined; size?: 'sm' }) {
  if (!attack || !attack.outcome) return null;
  const look = LOOK[attack.outcome as AttackOutcome];
  const Icon = look?.icon ?? Swords;
  const tone = look?.tone ?? 'grey';
  return (
    <span className={`chip evo-attack ${tone}${size ? ` ${size}` : ''}`} data-attack={attack.outcome} title={attackTitle(attack)}>
      <Icon size={12} aria-hidden />{attackLabel(attack)}
    </span>
  );
}

/** The scorecard's attack line: the 7-day counts (only when the runner reports them; an older runner does not). */
export function AttacksLine({ attacks, help }: { attacks: AttackCounts | null | undefined; help?: ReactNode }) {
  if (!attacks) return null;
  const parts: { k: string; n: number; label: string; tone: string }[] = [
    { k: 'survived', n: attacks.survived, label: 'survived', tone: 'good' },
    { k: 'defect', n: attacks.defect, label: 'defects found', tone: 'warn' },
    { k: 'invalid', n: attacks.invalid, label: 'invalid', tone: 'grey' },
  ];
  const errors = attacks.error > 0 ? ` and ${attacks.error} attack${attacks.error === 1 ? '' : 's'} that could not run (errors)` : '';
  return (
    <motion.div className="evo-attacks" data-attacks="" title={`${attacksLine(attacks)}${errors}, ${ATTACKS_SOURCE}.`}
      initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .3, delay: .15 }}>
      <span className="evo-attacks-h"><Swords size={14} aria-hidden /><b>Attacks (7 days):</b></span>{' '}
      <span className="evo-attacks-v" data-attacks-line="">
        {parts.map((p, i) => (
          <span key={p.k} className={`evo-attacks-n ${p.tone}`} data-attacks-k={p.k}>{i > 0 && <span className="evo-attacks-sep" aria-hidden> · </span>}<b className="tnum">{p.n}</b> {p.label}</span>
        ))}
      </span>
      {help}
      <span className="dim evo-attacks-src" data-attacks-source="">{ATTACKS_SOURCE}</span>
    </motion.div>
  );
}

/** Settings › Evolution: the Attacker switch (off by default, S5-R7). */
export function AttackerSwitch({ value, onChange, busy }: { value: boolean; onChange: (v: boolean) => void; busy?: boolean }) {
  return (
    <div className="evo-attacker" data-attacker={value ? '1' : '0'}>
      <div className="row" style={{ gap: 12, justifyContent: 'space-between' }}>
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6, fontWeight: 600, fontSize: 13 }}><Swords size={15} className="info" aria-hidden />An attacker tests each change</div>
          <div className="dim" style={{ fontSize: 12 }}>{value
            ? 'On: after the proof, an attacker agent writes up to 3 tests to break the change; a defect sends it back to the engineer.'
            : 'Off: changes go to the Guard without an attack.'}</div>
        </div>
        <motion.button type="button" role="switch" aria-checked={value} aria-label="Attacker" className="switch" disabled={busy} onClick={() => onChange(!value)} whileTap={{ scale: .94 }} data-attacker-switch="" />
      </div>
    </div>
  );
}
