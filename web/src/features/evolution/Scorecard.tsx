import { motion, useReducedMotion } from 'motion/react';
import { ThumbsUp, ThumbsDown, GitCommitHorizontal, ExternalLink, Gauge, Timer, Activity, Bot, ShieldAlert, Hourglass, Undo2, User, Sparkles, Inbox } from 'lucide-react';
import type { ReactNode } from 'react';
import type { EvolveChangeDto, EvolveOrigin, EvolveRunnerStatus, EvolveScorecardDto, EvolveVote } from '../../../../shared/contracts/src/evolve-loop';
import { AttackChip, AttacksLine } from './Attack';
import { OutcomeChip, OutcomeDetail, OutcomesLine, RevertWaitingChip } from './Outcome';

/**
 * Evolution step 3: the pure parts of the Evolution page (scorecard, changes list, thumbs, origin badge). Relative imports only, no store and
 * no router, so the server tests can render them (see server/test/evolve3-web-parts.test.ts). The connected page is EvolvePage.tsx.
 * Protected (evolve/protected.txt): an agent must not weaken the thumbs.
 */

export const THUMBS_HELP = 'Thumbs down asks the runner to undo this change: it makes a revert change that goes through the same checks. Cancel the revert mission to stop it.';
export const NOT_REPORTED = 'The runner has not reported yet.';

/** "2 min 10 s", "45 s", "1 h 5 min"; "—" when unknown. */
export function fmtDuration(s: number | null | undefined): string {
  if (s == null || !Number.isFinite(s) || s < 0) return '—';
  const t = Math.round(s);
  if (t < 60) return `${t} s`;
  if (t < 3600) { const m = Math.floor(t / 60), r = t % 60; return r ? `${m} min ${r} s` : `${m} min`; }
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}
/** A 0..1 rate as "60 %"; "—" when there was nothing to rate. */
export const fmtRate = (r: number | null | undefined): string => (r == null || !Number.isFinite(r) ? '—' : `${Math.round(r * 100)} %`);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (iso: string) => { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso); return m ? `${Number(m[2])} ${MONTHS[Number(m[1]) - 1] ?? ''}`.trim() : iso; };
const when = (iso: string | null) => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
export const shortSha = (c: string) => c.slice(0, 7);

export const OUTCOME: Record<string, { label: string; hue: number }> = {
  live: { label: 'Live', hue: 150 },
  rejected: { label: 'Rejected', hue: 0 },
  rolled_back: { label: 'Rolled back', hue: 25 },
  needs_owner: { label: 'Needs the owner', hue: 320 },
  reverted: { label: 'Reverted', hue: 200 },
};

function Pill({ hue, children, title }: { hue: number; children: ReactNode; title?: string }) {
  return <span className="chip" style={{ ['--h' as string]: hue }} title={title}>{children}</span>;
}

/** Who asked for a change. An owner mission carries no origin, so null reads as the owner. */
export function OriginBadge({ origin, owner, revertOf }: { origin: EvolveOrigin | null | undefined; owner?: string | null; revertOf?: string | null }) {
  if (origin === 'idea') return <Pill hue={265}><Sparkles size={12} aria-hidden />{`Idea by GM${owner ? ` · owner ${owner}` : ''}`}</Pill>;
  if (origin === 'revert') return <Pill hue={25}><Undo2 size={12} aria-hidden />{revertOf ? `Revert of ${revertOf}` : 'Revert'}</Pill>;
  return <Pill hue={210}><User size={12} aria-hidden />Owner request</Pill>;
}

/**
 * The mission header's author line. An idea (or revert) mission was not authored by the administrator the runner files it under, so the
 * origin badge replaces "by <admin>"; owner missions and legacy ones (no origin) keep `fallback`. Keys on the mission's own origin.
 */
export function MissionOriginByline({ origin, owner, revertOf, fallback }: { origin: EvolveOrigin | null | undefined; owner?: string | null; revertOf?: string | null; fallback: ReactNode }) {
  if (origin === 'idea' || origin === 'revert') return <OriginBadge origin={origin} owner={owner} revertOf={revertOf} />;
  return <>{fallback}</>;
}

/** The tip of the "added by" avatar: an idea was proposed by the GM, not added by the administrator the runner files it under. */
export function addedByLabel(origin: EvolveOrigin | null | undefined, name: string): string {
  if (origin === 'idea') return 'Proposed by GM';
  if (origin === 'revert') return 'Requested as a revert of a live change';
  return `Added by ${name}`;
}

/**
 * The list after a vote. The answer describes one change: the mission's live commit. One mission can have several rows (a retried mission
 * has its rejected attempt beside its live one), so only the row with the same mission, commit and outcome takes the new vote state,
 * and only its thumb, revert and canVote.
 */
export function mergeVote(changes: EvolveChangeDto[], c: EvolveChangeDto): EvolveChangeDto[] {
  return changes.map((o) => (o.mission !== null && o.mission === c.mission && o.commit === c.commit && o.outcome === c.outcome ? { ...o, thumb: c.thumb, revert: c.revert, canVote: c.canVote } : o));
}

/** Thumbs under a live change. Nothing at all unless the viewer can vote; pressing the pressed thumb takes the vote back. */
export function ThumbButtons({ change, onVote, busy }: { change: EvolveChangeDto; onVote: (change: EvolveChangeDto, vote: EvolveVote | null) => void; busy?: boolean }) {
  if (!change.canVote) return null;
  const press = (v: EvolveVote) => onVote(change, change.thumb === v ? null : v);
  return (
    <span className="evo-thumbs" data-thumb={change.thumb ?? ''}>
      <button type="button" className={`icon-btn sm evo-thumb up${change.thumb === 'up' ? ' on' : ''}`} aria-label="Thumbs up" aria-pressed={change.thumb === 'up'} disabled={busy} onClick={() => press('up')}><ThumbsUp size={14} /></button>
      <button type="button" className={`icon-btn sm evo-thumb down${change.thumb === 'down' ? ' on' : ''}`} aria-label="Thumbs down" aria-pressed={change.thumb === 'down'} title={THUMBS_HELP} disabled={busy} onClick={() => press('down')}><ThumbsDown size={14} /></button>
      {change.thumb === 'down' && change.revert && <span className="dim evo-revert-note">Revert requested as {change.revert.mission}</span>}
    </span>
  );
}

/** The newest changes: origin, outcome, short commit, a link to the mission and the thumbs. `onOpen` lets the page navigate without a reload. */
export function ChangesList({ changes, onVote, onOpen, busyId }: {
  changes: EvolveChangeDto[]; onVote: (change: EvolveChangeDto, vote: EvolveVote | null) => void; onOpen?: (mission: string) => void; busyId?: string | null;
}) {
  if (!changes.length) return <div className="empty evo-empty"><div className="empty-icon"><Inbox size={28} /></div><h4>No changes yet</h4><p>Changes AXION makes to itself appear here once the runner has finished one.</p></div>;
  return (
    <ul className="evo-changes">
      {changes.map((c, i) => {
        const o = OUTCOME[c.outcome] ?? { label: c.outcome, hue: 225 };
        return (
          <motion.li key={`${c.commit}-${c.at}-${i}`} className="evo-change" data-outcome={c.outcome} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 10) * .02 }}>
            <div className="evo-change-main">
              <div className="evo-change-title">{c.title ?? 'Change to AXION'}</div>
              <div className="evo-change-meta">
                <OriginBadge origin={c.origin} owner={c.owner} />
                <Pill hue={o.hue} title={c.failedStep ? `failed at ${c.failedStep}` : undefined}><span className="dot sm" />{o.label}</Pill>
                {/* step 5: the attack outcome, read from the mission record (P4) */}
                <AttackChip attack={c.attack} />
                {/* step 6: what the outcome check decided about the live change, and a revert waiting for the owner (S6-R14) */}
                <OutcomeChip outcomeCheck={c.outcomeCheck} />
                <RevertWaitingChip revert={c.revert} />
                <code className="evo-sha" title={c.commit}><GitCommitHorizontal size={12} aria-hidden /> {shortSha(c.commit)}</code>
                <time className="dim" dateTime={c.at}>{when(c.at)}</time>
                {c.rollbackSeconds != null && <span className="dim">rolled back in {fmtDuration(c.rollbackSeconds)}</span>}
                {c.testsPassed != null && <span className="dim">{c.testsPassed} tests</span>}
                {c.mission && (
                  <a className="evo-link" href={`/missions/${c.mission}`} onClick={onOpen ? (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); onOpen(c.mission as string); } : undefined}>
                    {c.mission}<ExternalLink size={11} aria-hidden />
                  </a>
                )}
              </div>
              <OutcomeDetail outcomeCheck={c.outcomeCheck} />
              {!c.canVote && c.revert && <div className="dim evo-revert-note">Revert requested as {c.revert.mission}</div>}
            </div>
            <ThumbButtons change={c} onVote={onVote} busy={busyId === c.mission} />
          </motion.li>
        );
      })}
    </ul>
  );
}

/** Test-count sparkline (SVG): the passed-test count of each change that reported one, oldest first. */
function Sparkline({ points }: { points: { at: string; passed: number }[] }) {
  const w = 240, h = 56, pad = 4;
  if (!points.length) return <div className="dim evo-spark-empty">No test counts recorded yet.</div>;
  const vals = points.map((p) => p.passed);
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const xy = points.map((p, i) => [pad + (points.length === 1 ? (w - 2 * pad) / 2 : (i * (w - 2 * pad)) / (points.length - 1)), h - pad - ((p.passed - lo) / span) * (h - 2 * pad)] as const);
  const last = xy[xy.length - 1];
  return (
    <svg className="evo-spark" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Tests passed per change: from ${vals[0]} to ${vals[vals.length - 1]}`} preserveAspectRatio="none">
      {xy.length > 1 && <polyline fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')} />}
      <circle cx={last[0]} cy={last[1]} r="3.2" fill="currentColor" />
    </svg>
  );
}

function DayBars({ perDay }: { perDay: EvolveScorecardDto['perDay'] }) {
  const reduce = useReducedMotion();
  const max = Math.max(1, ...perDay.map((d) => d.live + d.rolledBack + d.rejected));
  const seg = (n: number, cls: string, i: number) => n > 0 && (
    <motion.i className={cls} initial={reduce ? false : { width: 0 }} animate={{ width: `${(n / max) * 100}%` }} transition={reduce ? { duration: 0 } : { duration: .7, delay: .1 + i * .02 }} />
  );
  return (
    <ol className="evo-days" aria-label="Changes per day, oldest first">
      {perDay.map((d, i) => (
        <li key={d.day} className="evo-day" data-day={d.day} title={`${d.live} live, ${d.rolledBack} rolled back, ${d.rejected} rejected${d.needsOwner ? `, ${d.needsOwner} waiting for the owner` : ''}`}>
          <span className="evo-day-l tnum">{dayLabel(d.day)}</span>
          <span className="evo-day-bar">{seg(d.live, 'live', i)}{seg(d.rolledBack, 'rb', i)}{seg(d.rejected, 'rej', i)}</span>
          <span className="evo-day-n tnum">{d.live + d.rolledBack + d.rejected}</span>
        </li>
      ))}
    </ol>
  );
}

function Stat({ icon: Icon, label, value, hue }: { icon: typeof Gauge; label: string; value: ReactNode; hue: number }) {
  return <div className="evo-stat" style={{ ['--h' as string]: hue }}><Icon size={16} aria-hidden /><span className="evo-stat-v tnum">{value}</span><span className="dim evo-stat-l">{label}</span></div>;
}

/** "3 of 12", or "3 (no limit)" when the limit is 0 (step 9): "of no limit" never appears. */
export const ofLimit = (n: number, limit: number): string => (limit === 0 ? `${n} (no limit)` : `${n} of ${limit}`);

/** What the host runner last reported: running or paused (and why), quota, rollbacks in a row, changes today, blocked areas, the last idea. */
export function RunnerCard({ runner }: { runner: EvolveRunnerStatus | null }) {
  if (!runner) return <div className="evo-runner dim"><Bot size={16} aria-hidden /> {NOT_REPORTED}</div>;
  const l = runner.limits;
  return (
    <dl className="evo-runner" data-paused={runner.paused ? '1' : '0'}>
      <div><dt><Bot size={13} aria-hidden /> Runner</dt><dd>{runner.paused ? <Pill hue={38}><Hourglass size={12} aria-hidden />Paused: {runner.paused}</Pill> : <Pill hue={150}><span className="dot sm" />Running</Pill>}<span className="dim"> · reported {when(runner.at)}</span></dd></div>
      {runner.quotaUntil && <div><dt><Hourglass size={13} aria-hidden /> Quota</dt><dd>until {when(runner.quotaUntil)}</dd></div>}
      <div><dt><Undo2 size={13} aria-hidden /> Rollbacks in a row</dt><dd className="tnum">{ofLimit(runner.streak, l.rollbacksToPause)}</dd></div>
      <div><dt><GitCommitHorizontal size={13} aria-hidden /> Changes today</dt><dd className="tnum">{ofLimit(runner.changesToday, l.changesPerDay)}</dd></div>
      <div><dt><ShieldAlert size={13} aria-hidden /> Ideas stay out of</dt><dd>{runner.blockedAreas.length ? runner.blockedAreas.join(', ') : 'nothing right now'}</dd></div>
      <div><dt><Sparkles size={13} aria-hidden /> Last idea</dt><dd>{l.ideasEnabled ? when(runner.lastIdeaAt) : 'ideas are off'}</dd></div>
    </dl>
  );
}

/** The Scorecard tab: the day bars, the headline numbers (step 5: and the 7-day attack line; step 6: and the 7-day outcome line), the test sparkline and the runner card. */
export function ScorecardView({ data, attacksHelp, attackerOn, outcomesHelp, outcomeOn }: { data: EvolveScorecardDto; attacksHelp?: ReactNode; attackerOn?: boolean | null; outcomesHelp?: ReactNode; outcomeOn?: boolean | null }) {
  return (
    <div className="evo-score">
      <section className="subpanel evo-card" aria-label="Changes per day">
        <div className="row evo-card-h"><Activity size={15} className="info" aria-hidden /><b>Last {data.perDay.length} days</b>
          <span className="spacer" />
          <span className="evo-legend"><i className="live" />live<i className="rb" />rolled back<i className="rej" />rejected</span></div>
        <DayBars perDay={data.perDay} />
        {/* step 6: the 7-day outcome counts (from the runner's outcome log), under the day bars: their card has the room (the fit of 1440×900) */}
        <OutcomesLine outcomes={data.runner?.outcomes} outcomeOn={outcomeOn} help={outcomesHelp} />
      </section>
      <div className="evo-side">
        <section className="subpanel evo-card" aria-label="Headline numbers">
          <div className="evo-stats">
            <Stat icon={Gauge} label="live rate, 7 days" value={fmtRate(data.liveRate7d)} hue={150} />
            <Stat icon={Timer} label="median time to rollback" value={fmtDuration(data.rollback.medianS)} hue={25} />
            <Stat icon={ThumbsUp} label="thumbs up" value={data.thumbs.up} hue={150} />
            <Stat icon={ThumbsDown} label="thumbs down" value={data.thumbs.down} hue={0} />
          </div>
          <AttacksLine attacks={data.runner?.attacks} attackerOn={attackerOn} help={attacksHelp} />
        </section>
        <section className="subpanel evo-card" aria-label="Tests passed">
          <div className="row evo-card-h"><Activity size={15} className="info" aria-hidden /><b>Tests passed per change</b></div>
          <Sparkline points={data.tests} />
        </section>
        <section className="subpanel evo-card" aria-label="Runner status">
          <div className="row evo-card-h"><Bot size={15} className="info" aria-hidden /><b>Runner</b></div>
          <RunnerCard runner={data.runner} />
        </section>
      </div>
    </div>
  );
}
