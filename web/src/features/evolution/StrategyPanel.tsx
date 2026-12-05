import { motion, useReducedMotion } from 'motion/react';
import { useId, useState, type ReactNode } from 'react';
import { Compass, History, FlaskConical, ChevronDown, ChevronUp, RefreshCw, RotateCcw, ArrowRight, Loader2, ShieldAlert, Sprout, Bot, User, Dna } from 'lucide-react';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { Segmented } from '@/components/ui/Form';
import { LiveStatus } from '@/components/ui/LiveStatus';
import { Modal } from '@/components/ui/Modal';
import { cx } from '@/lib/format';
import { FULL_SET_PURPOSES, type BenchRunDto, type BenchSplit, type StrategyDto, type StrategyState } from '@contracts';
import { fmtDuration } from './Scorecard';
import { useEvolvePopulation } from './api';
import { PopulationCard, saturation } from './Population';

/**
 * Evolution step 4 (Task 7): the Strategy section of the Evolution page (the active guidance, its history, the last bench runs) and the
 * rollback card of Settings › Evolution. Protected (evolve/protected.txt: web/src/features/evolution/**): an agent must not hide a
 * strategy change or widen the rollback beyond the versions that were active before (S4-R17).
 * Holdout runs carry only their aggregates (C9); nothing here reads per-task results.
 */

export const STATE: Record<StrategyState, { label: string; hue: number }> = {
  active: { label: 'Active', hue: 150 },
  candidate: { label: 'Candidate', hue: 205 },
  refused: { label: 'Refused', hue: 0 },
  retired: { label: 'Retired', hue: 230 },
};
const RUN: Record<string, { label: string; hue: number }> = {
  running: { label: 'Running', hue: 200 },
  done: { label: 'Done', hue: 150 },
  stopped: { label: 'Stopped', hue: 38 },
  error: { label: 'Error', hue: 0 },
};
export const RECENT_RUNS = 5;

const when = (iso: string | null | undefined) => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
const day = (iso: string | null | undefined) => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };

function Pill({ hue, children, title, className }: { hue: number; children: ReactNode; title?: string; className?: string }) {
  return <span className={cx('chip', className)} style={{ ['--h' as string]: hue }} title={title}>{children}</span>;
}

/** Who proposed a version: the seed (v1, from the runner's own guidance), the GM's self-improvement cycle, or an administrator. */
export function proposedByLabel(by: string): { label: string; icon: typeof Bot } {
  if (by === 'seed') return { label: 'Seed', icon: Sprout };
  if (by === 'gm') return { label: 'GM', icon: Bot };
  return { label: 'Admin', icon: User };
}

/**
 * S4-R17: a rollback may only go to a version that was active before (the seed or a retired one; the server's `canActivate`), listed with
 * the active one itself (the select's current value). Newest first.
 */
export const rollbackOptions = (list: StrategyDto[]): StrategyDto[] =>
  list.filter((s) => s.state === 'active' || (s.canActivate ?? (s.state === 'retired' || s.proposedBy === 'seed'))).sort((a, b) => b.version - a.version);

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
/**
 * A version's score on a split: the decision's own `bench` record (`trainSolved`/`trainTotal`, `holdoutSolved`/`holdoutTotal`; a nested
 * `{train: {solved, total}}` is read too), else the newest finished full-set run (FULL_SET_PURPOSES: never a screening chunk or a subset
 * repeat) of that version on that split. Aggregates only. Null when none.
 */
export function scoreOf(s: StrategyDto, runs: BenchRunDto[], split: BenchSplit): { solved: number; total: number } | null {
  const b = (s.bench && typeof s.bench === 'object' ? s.bench : {}) as Record<string, unknown>;
  const nested = (b[split] && typeof b[split] === 'object' ? b[split] : {}) as Record<string, unknown>;
  const solved = num(nested.solved) ?? num(b[`${split}Solved`]), total = num(nested.total) ?? num(b[`${split}Total`]);
  if (solved != null && total != null) return { solved, total };
  const run = runs.filter((r) => r.strategyVersion === s.version && r.split === split && r.state === 'done' && (FULL_SET_PURPOSES as readonly string[]).includes(r.purpose)).sort((x, y) => (y.startedAt > x.startedAt ? 1 : y.startedAt < x.startedAt ? -1 : 0))[0];
  return run ? { solved: run.solved, total: run.total } : null;
}
const fmtScore = (x: { solved: number; total: number } | null) => (x ? `${x.solved}/${x.total}` : '—');

/** solved / total with a thin bar under it; the bar grows in once. */
function Ratio({ solved, total, hue = 150 }: { solved: number; total: number; hue?: number }) {
  const reduce = useReducedMotion();
  const pct = total > 0 ? Math.max(0, Math.min(1, solved / total)) * 100 : 0;
  return (
    <span className="evo-ratio" style={{ ['--h' as string]: hue }}>
      <span className="tnum">{solved}/{total}</span>
      <span className="evo-ratio-bar" aria-hidden><motion.i initial={reduce ? false : { width: 0 }} animate={{ width: `${pct}%` }} transition={reduce ? { duration: 0 } : { duration: .6, delay: .15 }} /></span>
    </span>
  );
}

/** The load state of the section: loading text (role=status), or the failed load (role=alert) with Retry. */
function LoadState({ error, loading, onRetry, what }: { error: string | null; loading: boolean; onRetry: () => void; what: string }) {
  if (error && !loading) {
    return (
      <LiveStatus kind="error" className="dim evo-strat-error" data-strategy-error="">
        Could not load {what}: {error} <button type="button" className="btn sm ghost" onClick={onRetry} data-strategy-retry=""><RefreshCw size={12} aria-hidden /><span>Retry</span></button>
      </LiveStatus>
    );
  }
  return <LiveStatus className="dim evo-strat-loading">Loading…</LiveStatus>;
}

/** The active version: number, who proposed it, since when, its rationale, and its guidance text behind a toggle (collapsed by default). */
function ActiveCard({ s }: { s: StrategyDto | null }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!s) return <div className="evo-strat-active empty dim" data-active-version="">No active strategy yet: the runner seeds v1 from its built-in guidance when it starts.</div>;
  const by = proposedByLabel(s.proposedBy);
  return (
    <div className="evo-strat-active" data-active-version={s.version} data-open={open ? '1' : '0'}>
      <div className="evo-strat-v">
        <span className="evo-strat-num tnum">v{s.version}</span>
        <div className="evo-strat-meta">
          <Pill hue={STATE.active.hue}><span className="dot sm" />Active</Pill>
          <Pill hue={265} title={s.proposedBy === 'seed' || s.proposedBy === 'gm' ? undefined : `user ${s.proposedBy}`}><by.icon size={12} aria-hidden />{by.label}</Pill>
          <span className="dim">since {day(s.decidedAt ?? s.createdAt)}</span>
        </div>
      </div>
      <p className="evo-strat-why">{s.rationale || (s.proposedBy === 'seed' ? 'The guidance the runner started with.' : 'No rationale recorded.')}</p>
      <button type="button" className="btn sm ghost evo-strat-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen((x) => !x)} data-guidance-toggle="">
        {open ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}{open ? 'Hide guidance' : 'Show guidance'}
      </button>
      <motion.div id={id} className="evo-strat-guidance" hidden={!open} data-guidance="" tabIndex={0} role="region" aria-label={`Guidance of v${s.version}`} initial={false} animate={open ? { opacity: 1 } : { opacity: 0 }}>
        <div className="evo-strat-gl">Engineer guidance</div>
        <pre>{s.engineerGuidance || '—'}</pre>
        <div className="evo-strat-gl">Idea guidance</div>
        <pre>{s.ideaGuidance || '—'}</pre>
      </motion.div>
    </div>
  );
}

/**
 * A decision reason: one clipped line in the table; pressing it (mouse, keyboard or touch) shows the whole text wrapped. The full text is in
 * the DOM either way, so a screen reader always reads all of it.
 */
function Reason({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className={cx('evo-strat-reason-btn', open && 'open')} aria-expanded={open} onClick={() => setOpen((x) => !x)} title={open ? 'Show one line' : 'Show the whole reason'} data-reason="">
      {text}
    </button>
  );
}

/** Every version, newest first: version, state, who proposed it, train · holdout, the decision's reason, date. */
function HistoryTable({ list, runs }: { list: StrategyDto[]; runs: BenchRunDto[] }) {
  if (!list.length) return <div className="dim evo-strat-none">No versions yet.</div>;
  return (
    <div className="evo-strat-scroll" tabIndex={0} role="region" aria-label="Strategy history (scrolls)">
      <table className="table evo-strat-table" aria-label="Strategy history">
        <thead><tr><th scope="col">Version</th><th scope="col">State</th><th scope="col">By</th><th scope="col" title="Tasks solved on the train split · on the holdout split">Train · holdout</th><th scope="col">Reason</th><th scope="col">Date</th></tr></thead>
        <tbody>
          {list.map((s, i) => {
            const st = STATE[s.state] ?? { label: s.state, hue: 225 };
            const by = proposedByLabel(s.proposedBy);
            return (
              <motion.tr key={s.version} data-version={s.version} data-state={s.state} initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 10) * .03 }}>
                <td className="tnum evo-strat-vc">v{s.version}{s.parentVersion != null && <span className="dim" title={`proposed from v${s.parentVersion}`}> ←{s.parentVersion}</span>}</td>
                <td><Pill hue={st.hue}><span className="dot sm" />{st.label}</Pill></td>
                <td><span className="evo-strat-by"><by.icon size={12} aria-hidden />{by.label}</span></td>
                <td className="tnum">{fmtScore(scoreOf(s, runs, 'train'))} · {fmtScore(scoreOf(s, runs, 'holdout'))}</td>
                <td className="evo-strat-reason">{s.decisionReason ? <Reason text={s.decisionReason} /> : <span className="dim">{s.state === 'candidate' ? 'being judged' : '—'}</span>}</td>
                <td className="dim evo-strat-date"><time dateTime={s.decidedAt ?? s.createdAt}>{day(s.decidedAt ?? s.createdAt)}</time></td>
              </motion.tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The newest bench runs: version and split, state, solved / total, engineer minutes. Aggregates only (holdout per-task results never come). */
function RunsList({ runs }: { runs: BenchRunDto[] }) {
  const last = [...runs].sort((x, y) => (y.startedAt > x.startedAt ? 1 : y.startedAt < x.startedAt ? -1 : 0)).slice(0, RECENT_RUNS);
  if (!last.length) return <div className="dim evo-strat-none">No bench runs yet. A run replays past changes with one strategy and counts the tasks it solves.</div>;
  return (
    <ul className="evo-runs" aria-label="Last bench runs">
      {last.map((r, i) => {
        const st = RUN[r.state] ?? { label: r.state, hue: 225 };
        return (
          <motion.li key={r.id} className="evo-run" data-run={r.id} data-split={r.split} data-run-state={r.state} title={`${r.purpose === 'manual' ? 'Manual run' : r.purpose === 'screen' ? 'Screening run' : 'Self-improvement cycle'} · started ${when(r.startedAt)}${r.endedAt ? ` · ended ${when(r.endedAt)}` : ''}`}
            initial={{ opacity: 0, x: 4 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i, 5) * .04 }}>
            <span className="evo-run-id"><b className="tnum">v{r.strategyVersion}</b><span className={cx('evo-split', r.split)}>{r.split}</span></span>
            <Pill hue={st.hue}>{r.state === 'running' ? <Loader2 size={11} className="spin" aria-hidden /> : <span className="dot sm" />}{st.label}</Pill>
            <Ratio solved={r.solved} total={r.total} hue={r.split === 'holdout' ? 265 : 150} />
            <span className="dim tnum evo-run-min" title="Engineer time">{fmtDuration(r.engineerSeconds)}</span>
          </motion.li>
        );
      })}
    </ul>
  );
}

/**
 * The Strategy section of the Evolution page (Scorecard tab). Fits under the scorecard at 1440×900; the history scrolls inside its card.
 * Step 7 (Task 5): a "Versions | Population" switch in the header shows the Population card in the place of the history and the bench runs,
 * at the same fixed height (the page has no room for another row at 1440×900). Versions is the default. The population loads with the
 * section; a 403 (anyone but an administrator) hides the switch.
 */
export function StrategyPanel({ data, error, loading, onRetry }: { data: { strategies: StrategyDto[]; runs: BenchRunDto[] } | null; error: string | null; loading: boolean; onRetry: () => void }) {
  const active = data?.strategies.find((s) => s.state === 'active') ?? null;
  const pop = useEvolvePopulation();
  const [view, setView] = useState<'versions' | 'population'>('versions');
  const showPop = view === 'population' && !pop.forbidden;
  const poolSize = pop.data ? pop.data.members.filter((m) => m.inPool).length : null;
  const saturated = pop.data ? saturation(pop.data)?.saturated === true : false;
  return (
    <section className="subpanel evo-card evo-strategy" aria-label="Strategy" data-strategy="" data-view={showPop ? 'population' : 'versions'}>
      <div className="row evo-card-h">
        <Compass size={15} className="info" aria-hidden /><b>Strategy</b><HelpTrigger k="evolve.strategy" />
        {data && <span className="dim evo-strat-sub">{active ? `v${active.version} is in use · ${data.strategies.length} version${data.strategies.length === 1 ? '' : 's'}` : 'no active version'}</span>}
        <span className="spacer" />
        {data && error && <LoadState error={error} loading={loading} onRetry={onRetry} what="the latest strategies" />}
        {!pop.forbidden && (
          <span className="evo-pop-switch" data-population-switch="">
            <Segmented size="sm" ariaLabel="Strategy view" value={showPop ? 'population' : 'versions'} onChange={setView} options={[
              { key: 'versions', label: <><History size={12} aria-hidden />Versions</>, title: 'The version in use, its history and the last bench runs' },
              { key: 'population', title: 'The pool of strategies, their lineage and the last parent draw', label: <><Dna size={12} aria-hidden />Population{poolSize != null && <span className="evo-pop-count tnum">{poolSize}</span>}
                {saturated && <span className="evo-pop-satdot" data-population-saturated-dot="" title="Saturated: no promotion is possible"><span className="sr-only">saturated</span></span>}</> },
            ]} />
          </span>
        )}
      </div>
      {!data ? <LoadState error={error} loading={loading} onRetry={onRetry} what="the strategies" /> : (
        <div className="evo-strat-grid">
          <ActiveCard s={active} />
          {showPop ? <PopulationCard data={pop.data} error={pop.error} loading={pop.loading} onRetry={pop.refresh} /> : (
            <>
              <div className="evo-strat-col" aria-label="History">
                <div className="row evo-strat-h"><History size={13} className="info" aria-hidden /><span>History</span><HelpTrigger k="evolve.strategy.history" /></div>
                <HistoryTable list={data.strategies} runs={data.runs} />
              </div>
              <div className="evo-strat-col" aria-label="Bench runs">
                <div className="row evo-strat-h"><FlaskConical size={13} className="info" aria-hidden /><span>Last {RECENT_RUNS} bench runs</span><HelpTrigger k="evolve.strategy.bench" /></div>
                <RunsList runs={data.runs} />
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Settings › Evolution: the "Active strategy" select (only versions that were active before, S4-R17) and Activate, which asks first.
 * The confirm dialog shows the server's answer when it refuses (400 never active, 409 a cycle's bench run is running).
 */
export function StrategyRollback({ data, error, loading, onRetry, onActivate, lastRollbackAt }: {
  data: { strategies: StrategyDto[] } | null; error: string | null; loading: boolean; onRetry: () => void;
  /** resolves when the server accepted; rejects with a plain message otherwise */
  onActivate: (version: number) => Promise<void>;
  lastRollbackAt: string | null;
}) {
  const options = data ? rollbackOptions(data.strategies) : [];
  const active = data?.strategies.find((s) => s.state === 'active') ?? null;
  const [pick, setPick] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!data) return <LoadState error={error} loading={loading} onRetry={onRetry} what="the strategies" />;
  const chosen = pick ?? active?.version ?? options[0]?.version ?? null;
  const target = options.find((s) => s.version === chosen) ?? null;
  const same = !!target && target.version === active?.version;
  const cooling = lastRollbackAt ? Date.parse(lastRollbackAt) + 24 * 3600_000 : NaN;
  const go = async () => {
    if (!target || busy) return;
    setBusy(true); setErr(null);
    try { await onActivate(target.version); setConfirm(false); setPick(null); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const label = (s: StrategyDto) => `v${s.version} · ${s.state === 'active' ? 'active now' : s.proposedBy === 'seed' ? 'seed' : 'retired'} · ${day(s.decidedAt ?? s.createdAt)}`;
  return (
    <div className="evo-rollback" data-rollback="">
      {error && <LoadState error={error} loading={loading} onRetry={onRetry} what="the latest strategies" />}
      <label htmlFor="evo-strategy-select" className="evo-limit-l">Active strategy</label>
      {options.length ? (
        <div className="row" style={{ gap: 8 }}>
          <select id="evo-strategy-select" className="select evo-rollback-sel" value={chosen ?? ''} disabled={busy} onChange={(e) => { setErr(null); setPick(Number(e.target.value)); }}>
            {options.map((s) => <option key={s.version} value={s.version}>{label(s)}</option>)}
          </select>
          <button type="button" className="btn primary" disabled={!target || same || busy} title={same ? 'This version is already active' : undefined} onClick={() => { setErr(null); setConfirm(true); }} data-activate="">
            <RotateCcw size={14} aria-hidden />Activate
          </button>
        </div>
      ) : <div className="dim" style={{ fontSize: 12.5 }}>No version to choose yet: the runner seeds v1 when it starts.</div>}
      <p className="dim evo-rollback-note">Only versions that were active before are listed. A refused candidate never is.</p>
      {Number.isFinite(cooling) && cooling > Date.now() && <p className="evo-rollback-cool"><ShieldAlert size={13} className="warn" aria-hidden /> Rolled back {when(lastRollbackAt)}: no candidate is promoted before {when(new Date(cooling).toISOString())}.</p>}
      {confirm && target && (
        <Modal title={`Activate strategy v${target.version}?`} icon={RotateCcw} help="settings.evolution.strategy" size="sm" tone="warn" onClose={() => { if (!busy) setConfirm(false); }}
          sub="A rollback is audited and starts a 24 h cooling-off."
          footer={<><button type="button" className="btn" disabled={busy} onClick={() => setConfirm(false)} data-autofocus="">Cancel</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => { void go(); }} data-activate-confirm="">{busy ? <Loader2 size={14} className="spin" aria-hidden /> : <RotateCcw size={14} aria-hidden />}Activate v{target.version}</button></>}>
          <div className="col" style={{ gap: 12 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <span className="dim" style={{ fontSize: 12.5 }}>In use</span><Pill hue={STATE.active.hue}>{active ? `v${active.version}` : 'none'}</Pill>
              <ArrowRight size={13} className="dim" aria-hidden />
              <span className="dim" style={{ fontSize: 12.5 }}>becomes</span><Pill hue={205}>v{target.version}</Pill>
            </div>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>The runner uses v{target.version} from its next claim; v{active?.version ?? '?'} is kept as retired, so you can come back to it. For 24 h no candidate is promoted.</p>
            {err && <div className="oa-banner" role="alert" data-activate-error=""><ShieldAlert size={15} aria-hidden /><span>{err}</span></div>}
          </div>
        </Modal>
      )}
    </div>
  );
}
