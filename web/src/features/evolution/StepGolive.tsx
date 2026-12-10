import { motion, useReducedMotion } from 'motion/react';
import { useRef, useState } from 'react';
import { Rocket, Copy, Check, TriangleAlert, CircleCheck, CircleX, Terminal } from 'lucide-react';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { cx } from '@/lib/format';
import { STEP_GOLIVE_CHECKS, type StepGoliveDto } from '@contracts';

/**
 * Evolution step 15 (Task 11): the go-live card of the Steps tab (S15-R7). The line F5 prepared, in a monospace box with a copy button, and a
 * red "stale" badge once live or the staged ref moved. The line is only ever shown: the web server never runs it, the owner pastes it as root.
 */

const CHECK_LABEL: Record<string, string> = { runner: 'Runner idle', merged: 'Merged', outcome: 'Outcome line', sessions: 'Old sessions listed' };

/** Copies text to the clipboard (the async API, else a hidden textarea); true when it worked. */
export async function copyText(text: string, fallbackHost?: HTMLElement | null): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* not allowed here: the textarea route */ }
  const host = fallbackHost ?? document.body;
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  host.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  host.removeChild(ta);
  return ok;
}

export function StepGoliveCard({ golive, stepNumber }: { golive: StepGoliveDto | null; stepNumber: number }) {
  const reduce = useReducedMotion();
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const line = golive?.line ?? null;
  const copy = async () => {
    if (!line) return;
    const ok = await copyText(line);
    setCopied(ok ? 'ok' : 'fail');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 2200);
  };
  const checks = golive?.checks ?? [];
  const known = STEP_GOLIVE_CHECKS.map((n) => checks.find((c) => c.name === n)).filter((c): c is { name: string; ok: boolean } => !!c);
  return (
    <section className={cx('subpanel evo-card stp-card stp-golive', golive?.stale && 'stale')} aria-label="Go-live" data-golive-card="" data-stale={golive?.stale ? '1' : '0'}>
      <div className="row evo-card-h">
        <Rocket size={15} className="info" aria-hidden /><b>Go-live</b><HelpTrigger k="evolve.steps.golive" />
        {golive?.stale && (
          <motion.span className="stp-stale" data-stale-badge="" initial={reduce ? false : { scale: .8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
            title="Live or the staged ref moved since F5 prepared this line. Run F5 again.">
            <TriangleAlert size={12} aria-hidden />stale
          </motion.span>
        )}
        <span className="spacer" />
        {line && (
          <button type="button" className="btn sm" onClick={() => { void copy(); }} data-copy-golive="" aria-label="Copy the go-live line">
            {copied === 'ok' ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}{copied === 'ok' ? 'Copied' : copied === 'fail' ? 'Select and copy' : 'Copy'}
          </button>
        )}
      </div>
      {!golive || !line ? (
        <div className="stp-none dim" data-golive-none="">
          <Terminal size={16} aria-hidden />
          <span>{golive ? 'F5 has checked step ' + stepNumber + ' but has no line to show yet.' : 'No go-live line yet. Run F5 (in Functions) to prepare it for the staged commit.'}</span>
        </div>
      ) : (
        <>
          <motion.pre className={cx('stp-line', golive.stale && 'stale')} tabIndex={0} aria-label="The go-live line (read-only)" data-golive-line="" initial={reduce ? false : { opacity: 0 }} animate={{ opacity: golive.stale ? .6 : 1 }}>{line}</motion.pre>
          <div className="stp-checks" aria-label="Go-live checks">
            {known.map((c) => (
              <span key={c.name} className={cx('stp-check', c.ok ? 'ok' : 'no')} data-check={c.name} data-ok={c.ok ? '1' : '0'}>
                {c.ok ? <CircleCheck size={12} aria-hidden /> : <CircleX size={12} aria-hidden />}{CHECK_LABEL[c.name] ?? c.name}
              </span>
            ))}
          </div>
          <div className="dim stp-foot">{golive.stale ? 'This line is out of date; do not run it. Run F5 again.' : 'Shown only: the owner pastes it into a root terminal. The web server never runs it.'}</div>
        </>
      )}
    </section>
  );
}
