import { motion, useReducedMotionConfig } from 'motion/react';
import { useMemo, useState } from 'react';
import { Crown, Dna, Dices, GitBranch, RefreshCw, Sparkles, Sprout, TriangleAlert, Users, Check } from 'lucide-react';
import { HelpTrigger } from '@/components/ui/HelpTrigger';
import { LiveStatus } from '@/components/ui/LiveStatus';
import { cx } from '@/lib/format';
import { EVOLVE_SEQUENTIAL, EVOLVE_SEQUENTIAL_PASS3, evolveBarText } from '@contracts';
import type { PopulationDto, PopulationMemberDto, SelectionDto, StrategyState } from '@contracts';
import { STATE } from './StrategyPanel';

/**
 * Evolution step 7 (Task 5): the Population card of the Strategy section (design §5.8): the pool as chips (version, fitness x/N, novelty, a
 * crown on the active, the live counts of step 6 as small text), the lineage tree (parent → child; refused versions out of the pool as faded
 * leaves; the rest of the archive behind "Show all"), the last parent draw (the weights as a thin stacked bar, the pick highlighted, the
 * seed) and the A/A margin M (recorded only since step 8) with the "no child can pass" note (S8-R12, S8-R15: chips show the mean over the runs). Display only; aggregates only (the API carries no per-task data).
 * Protected (evolve/protected.txt: web/src/features/evolution/**): an agent must not hide the pool or a draw.
 */

/** the newest refused versions out of the pool that the pool view keeps as faded leaves (the rest are behind "Show all") */
export const REFUSED_LEAVES = 3;

export interface LineageNode { version: number; parent: number | null; state: StrategyState; inPool: boolean; faded: boolean; active: boolean }

/**
 * S8-R15: a member's score on this bench base: its mean train tasks solved over its `runs` (step 8), else (an older row) its first run's
 * `trainSolved` over 1 run, else null (unscored). Counts and means only (anti-gaming).
 */
export function memberScore(m: PopulationMemberDto): { mean: number; runs: number } | null {
  if (m.meanSolved != null && m.runs != null) return { mean: m.meanSolved, runs: m.runs };
  if (m.trainSolved != null) return { mean: m.trainSolved, runs: 1 };
  return null;
}

/**
 * S8-R12 (was S7-R13): "saturated" = the sequential rule's last bar can no longer be reached: the active's mean is within the third-run bar of N, so no
 * child can pass (its third-run lead must be at least that bar over the active's mean; the bar is read from the contract, never typed) until the task set changes.
 */
export function saturation(d: PopulationDto): { mean: number; total: number; saturated: boolean } | null {
  const active = d.lineage.find((l) => l.state === 'active')?.version;
  const m = d.members.find((x) => x.version === active);
  const sc = m ? memberScore(m) : null;
  if (!m || !sc || m.trainTotal == null) return null;
  return { mean: sc.mean, total: m.trainTotal, saturated: m.trainTotal - sc.mean < EVOLVE_SEQUENTIAL_PASS3 - 1e-9 };
}

/**
 * The versions the tree shows. The pool view: every pool member, the active and any candidate, all their ancestors (so every shown child has
 * its parent and its one edge), and the newest REFUSED_LEAVES refused versions out of the pool whose parent is shown (faded leaves). "Show all":
 * every version. `hidden` = how many "Show all" adds.
 */
export function lineageView(d: PopulationDto, all: boolean): { nodes: LineageNode[]; hidden: number } {
  const by = new Map(d.lineage.map((l) => [l.version, l]));
  const pool = new Set(d.members.filter((m) => m.inPool).map((m) => m.version));
  const shown = new Set<number>();
  if (all) d.lineage.forEach((l) => shown.add(l.version));
  else {
    const add = (v: number) => { for (let x: number | null = v, n = 0; x != null && by.has(x) && !shown.has(x) && n < 1000; n++) { shown.add(x); x = by.get(x)?.parent ?? null; } };
    d.lineage.filter((l) => pool.has(l.version) || l.state === 'active' || l.state === 'candidate').forEach((l) => add(l.version));
    d.lineage.filter((l) => l.state === 'refused' && !pool.has(l.version) && !shown.has(l.version) && l.parent != null && shown.has(l.parent))
      .sort((a, b) => b.version - a.version).slice(0, REFUSED_LEAVES).forEach((l) => shown.add(l.version));
  }
  const nodes = d.lineage.filter((l) => shown.has(l.version)).map((l) => ({
    version: l.version, parent: l.parent != null && shown.has(l.parent) ? l.parent : null, state: l.state,
    inPool: pool.has(l.version), faded: l.state === 'refused' && !pool.has(l.version), active: l.state === 'active',
  }));
  return { nodes, hidden: d.lineage.length - nodes.length };
}

const NODE_W = 42, NODE_H = 18, COL = 62, ROW = 25, PAD = 6, TOP = 12;
/** A left-to-right tree: depth → x, leaves one row each (in version order), a parent in the middle of its children. */
export function layoutTree(nodes: LineageNode[]): { pos: Map<number, { x: number; y: number }>; w: number; h: number } {
  const kids = new Map<number | null, LineageNode[]>();
  for (const n of [...nodes].sort((a, b) => a.version - b.version)) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n]);
  const pos = new Map<number, { x: number; y: number }>();
  let row = 0, depthMax = 0;
  const place = (n: LineageNode, depth: number, seen: Set<number>): number => {
    depthMax = Math.max(depthMax, depth);
    const cs = seen.has(n.version) ? [] : (kids.get(n.version) ?? []);
    seen.add(n.version);
    let y: number;
    if (!cs.length) y = row++ * ROW;
    else { const ys = cs.map((c) => place(c, depth + 1, seen)); y = (ys[0] + ys[ys.length - 1]) / 2; }
    pos.set(n.version, { x: PAD + depth * COL, y: TOP + y });
    return y;
  };
  const seen = new Set<number>();
  for (const r of kids.get(null) ?? []) place(r, 0, seen);
  return { pos, w: PAD * 2 + depthMax * COL + NODE_W, h: TOP + Math.max(0, row - 1) * ROW + NODE_H + PAD };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const ago = (iso: string) => {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const DRAW_HUES = [205, 265, 38, 320, 175, 95];
type Live = { built: number; kept: number; reverted: number };
const liveText = (l: Live) => `${l.built} built · ${l.kept} kept · ${l.reverted} reverted`;

const runsText = (k: number) => `${k} run${k === 1 ? '' : 's'}`;
/** a re-judge's stored reason with its label once: the runner writes it with "re-judged: " already; another reason gets the label */
const rejudgedText = (reason: string | null | undefined) => (reason && /^re-judged\b/.test(reason) ? reason : `re-judged: ${reason ?? 'no reason recorded'}`);

/**
 * One pool member: crown (the active), version, its mean score x.x/N with a thin bar at mean/N and the number of runs behind it,
 * novelty, and the live counts as small text. A re-judged member (S8-R11) is marked and its reason (counts only) is in the tooltip.
 */
function PoolChip({ m, active, live, i, reduce }: { m: PopulationMemberDto; active: boolean; live: Live; i: number; reduce: boolean }) {
  const sc = memberScore(m), total = m.trainTotal;
  const fit = sc && total ? Math.max(0, Math.min(1, sc.mean / total)) : 0;
  const score = sc && total != null ? `${sc.mean.toFixed(1)}/${total}` : '—';
  return (
    <motion.li className={cx('evo-pop-chip', active && 'active')} style={{ ['--h' as string]: active ? STATE.active.hue : 205 }} data-pool-chip={m.version} data-active={active ? '1' : undefined} data-rejudged={m.rejudgedAt ? '' : undefined}
      title={`v${m.version}${active ? ' (active)' : ''} · mean ${score}${sc ? ` over ${runsText(sc.runs)}` : ''} · novelty ${m.novelty != null ? m.novelty.toFixed(2) : '—'} · live changes: ${liveText(live)}${m.rejudgedAt ? ` · ${rejudgedText(m.rejudgeReason)}` : ''}`}
      initial={reduce ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={reduce ? { duration: 0 } : { delay: .05 + i * .05, duration: .3 }}>
      <span className="evo-pop-chip-l1">
        {active && <Crown size={12} className="evo-pop-crown" aria-label="active" data-crown="" />}
        <b className="tnum">v{m.version}</b>
        <span className="evo-pop-fit tnum" data-mean={sc ? sc.mean.toFixed(1) : undefined} title="Mean score: train tasks solved on this bench base, averaged over its benchmark runs">{score}
          {sc && <span className="evo-pop-runs dim" data-runs={sc.runs} title="Benchmark runs behind the mean">· {runsText(sc.runs)}</span>}
          <span className="evo-ratio-bar" aria-hidden><motion.i initial={reduce ? false : { width: 0 }} animate={{ width: `${fit * 100}%` }} transition={reduce ? { duration: 0 } : { duration: .6, delay: .15 + i * .05 }} /></span>
        </span>
        <span className="evo-pop-nov tnum" title="Novelty (0–1): how different it is from its nearest neighbours"><Sparkles size={11} aria-hidden />{m.novelty != null ? m.novelty.toFixed(2) : '—'}</span>
      </span>
      <span className="evo-pop-live dim tnum" data-live="" title="Live changes made with this version (step 6): built, kept and reverted by the outcome check">{liveText(live)}</span>
    </motion.li>
  );
}

/** The lineage tree as a small SVG: parent → child arrows, the crown on the active, refused versions out of the pool faded. */
function LineageTree({ nodes, d, live, reduce }: { nodes: LineageNode[]; d: PopulationDto; live: Map<number, Live>; reduce: boolean }) {
  const { pos, w, h } = useMemo(() => layoutTree(nodes), [nodes]);
  const member = new Map(d.members.map((m) => [m.version, m]));
  const mid = useId2();
  return (
    <div className="evo-pop-tree-box">
      <svg className="evo-pop-tree" viewBox={`0 0 ${w} ${h}`} width={w} height={h} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`Lineage: ${nodes.map((n) => (n.parent != null ? `v${n.parent} to v${n.version}` : `v${n.version}`)).join(', ')}`}>
        <defs>
          <marker id={mid} viewBox="0 0 6 6" refX="5.5" refY="3" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L6,3 L0,6 z" className="evo-pop-arrow" /></marker>
        </defs>
        {nodes.filter((n) => n.parent != null && pos.has(n.parent)).map((n, i) => {
          const a = pos.get(n.parent as number)!, b = pos.get(n.version)!;
          const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2, x2 = b.x - 1, y2 = b.y + NODE_H / 2, cx1 = x1 + (x2 - x1) / 2;
          return (
            <motion.path key={`${n.parent}-${n.version}`} data-edge={`${n.parent}-${n.version}`} className={cx('evo-pop-edge', n.faded && 'faded')} d={`M${x1},${y1} C${cx1},${y1} ${cx1},${y2} ${x2},${y2}`} markerEnd={`url(#${mid})`}
              initial={reduce ? false : { pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 1 }} transition={reduce ? { duration: 0 } : { duration: .5, delay: .1 + i * .06 }} />
          );
        })}
        {nodes.map((n, i) => {
          const p = pos.get(n.version); if (!p) return null;
          const hue = n.active ? STATE.active.hue : (STATE[n.state]?.hue ?? 225);
          const m = member.get(n.version), l = live.get(n.version), sc = m ? memberScore(m) : null;
          // final review F3: a version with a decision (any state but candidate) and no pool row is "not in the pool": it may have bench
          // results on this base (a refused child, a version the one-off did not seed); "not scored" only when nothing is known of it
          const tip = [`v${n.version}`, STATE[n.state]?.label ?? n.state, n.inPool ? 'in the pool' : m ? 'in the archive (left the pool' + (m.leftReason ? `: ${m.leftReason}` : '') + ')' : n.state !== 'candidate' || l ? 'not in the pool' : 'not scored on this bench base',
            n.parent != null ? `from v${n.parent}` : 'a root', sc ? `mean ${sc.mean.toFixed(1)}/${m?.trainTotal} over ${runsText(sc.runs)}` : '', l ? `live: ${liveText(l)}` : ''].filter(Boolean).join(' · ');
          return (
            <motion.g key={n.version} data-node={n.version} data-parent={n.parent ?? undefined} data-state={n.state} data-faded={n.faded ? '' : undefined} data-in-pool={n.inPool ? '' : undefined}
              className={cx('evo-pop-node', n.faded && 'faded', n.inPool && 'pool', n.active && 'active')} style={{ ['--h' as string]: hue }}
              initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={reduce ? { duration: 0 } : { duration: .3, delay: i * .04 }}>
              <title>{tip}</title>
              <rect x={p.x} y={p.y} width={NODE_W} height={NODE_H} rx={6} />
              <text x={p.x + NODE_W / 2} y={p.y + NODE_H / 2} dy="0.35em" textAnchor="middle">v{n.version}</text>
              {n.active && <g data-crown=""><Crown x={p.x + NODE_W / 2 - 5} y={p.y - 11} width={10} height={10} className="evo-pop-crown" aria-hidden /></g>}
            </motion.g>
          );
        })}
      </svg>
    </div>
  );
}
let markerSeq = 0;
/** a stable, unique marker id per tree (React's useId has colons, which url(#…) in an SVG attribute does not like everywhere) */
function useId2() { const [id] = useState(() => `evo-pop-arrow-${++markerSeq}`); return id; }

/** The last parent draw: the weights as a thin stacked bar (the pick highlighted), the shares, the pick and its neighbours, the seed in mono. */
function LastDraw({ s, reduce }: { s: SelectionDto | undefined; reduce: boolean }) {
  if (!s) return <div className="dim evo-pop-none" data-last-draw="">No draw yet: each self-improvement cycle draws one parent from the pool.</div>;
  const total = s.weights.reduce((n, w) => n + Math.max(0, w.weight), 0) || 1;
  const ws = s.weights.map((w, i) => ({ ...w, share: Math.max(0, w.weight) / total, hue: DRAW_HUES[i % DRAW_HUES.length] }));
  return (
    <div className="evo-pop-draw" data-last-draw="" data-chosen={s.chosenVersion}>
      <div className="evo-pop-bar" role="img" aria-label={`Draw weights: ${ws.map((w) => `v${w.version} ${pct(w.share)}`).join(', ')}; picked v${s.chosenVersion}`}>
        {ws.map((w, i) => (
          <motion.i key={w.version} data-draw-seg={w.version} data-chosen={w.version === s.chosenVersion ? '' : undefined} className={cx(w.version === s.chosenVersion && 'on')} style={{ ['--h' as string]: w.hue, width: `${w.share * 100}%` }}
            title={`v${w.version}: weight ${pct(w.share)} · fitness ${w.fitness != null ? w.fitness.toFixed(2) : '—'} · novelty ${w.novelty.toFixed(2)}`}
            initial={reduce ? false : { scaleX: 0 }} animate={{ scaleX: 1 }} transition={reduce ? { duration: 0 } : { duration: .45, delay: .1 + i * .05 }} />
        ))}
      </div>
      <ul className="evo-pop-shares">
        {ws.map((w) => (
          <li key={w.version} className={cx(w.version === s.chosenVersion && 'on')} style={{ ['--h' as string]: w.hue }}>
            <i aria-hidden />{w.version === s.chosenVersion && <Check size={11} aria-hidden />}<span className="tnum">v{w.version} {pct(w.share)}</span>
          </li>
        ))}
      </ul>
      <div className="evo-pop-pick">Picked <b className="tnum">v{s.chosenVersion}</b>{s.neighbours.length ? <span className="dim"> · neighbours {s.neighbours.map((v) => `v${v}`).join(', ')}</span> : null}</div>
      <div className="evo-pop-seed"><span className="dim">seed</span><code data-seed="" title={s.seed}>{s.seed}</code></div>
    </div>
  );
}

/** The Population card. `state` comes from useEvolvePopulation (loaded with the Strategy section; a 403 never mounts this card). */
export function PopulationCard({ data, error, loading, onRetry }: { data: PopulationDto | null; error: string | null; loading: boolean; onRetry: () => void }) {
  const reduce = useReducedMotionConfig() === true;
  const [all, setAll] = useState(false);
  const view = useMemo(() => (data ? lineageView(data, all) : null), [data, all]);
  const live = useMemo(() => new Map((data?.live ?? []).map((l) => [l.version, l])), [data]);
  const sat = data ? saturation(data) : null;
  const active = data?.lineage.find((l) => l.state === 'active')?.version ?? null;
  const pool = data ? data.members.filter((m) => m.inPool).sort((a, b) => (a.version === active ? -1 : b.version === active ? 1 : a.version - b.version)) : [];
  // the draws on this bench base only (the API lists the last 10 of any base; the pool is per base, so an older base's draw is not this pool's)
  const draws = data ? data.selections.filter((s) => s.benchBase === data.benchBase) : [];
  const empty = !!data && data.members.length === 0 && draws.length === 0;
  const last = draws[0];
  return (
    <motion.div className="evo-strat-col evo-pop" aria-label="Population" data-population="" data-population-ready={data ? '' : undefined}
      initial={reduce ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={reduce ? { duration: 0 } : { duration: .3 }}>
      <div className="row evo-strat-h">
        <Dna size={13} className="info" aria-hidden /><span>Population</span><HelpTrigger k="evolve.population" />
        {data && !empty && (
          <span className="dim evo-pop-sub" data-margin="" title="The margin M from the A/A runs' flips is still recorded, but M no longer decides: the sequential rule does (see the ? help).">
            {data.flips} A/A flip{data.flips === 1 ? '' : 's'} · {data.margin != null ? <>M {data.margin} recorded</> : <>M not set yet</>}
          </span>
        )}
        {data?.benchBase && !empty && <span className="dim evo-pop-base" title={`Bench base ${data.benchBase}`}>· base <code>{data.benchBase.slice(0, 7)}</code></span>}
        <span className="spacer" />
        {sat?.saturated && (
          <span className="chip evo-pop-sat" data-population-saturated="" title={`A child needs a lead of at least ${evolveBarText(EVOLVE_SEQUENTIAL.pass3)} tasks over the active's mean after its third run, and the active's mean leaves less than that: no promotion is possible on this bench base until the task set changes.`}>
            <TriangleAlert size={12} aria-hidden />No child can pass: the active's mean is within {evolveBarText(EVOLVE_SEQUENTIAL.pass3)} of {sat.total}
          </span>
        )}
      </div>
      {!data ? (
        error && !loading
          ? <LiveStatus kind="error" className="dim evo-strat-error" data-population-error="">Could not load the population: {error} <button type="button" className="btn sm ghost" onClick={onRetry} data-population-retry=""><RefreshCw size={12} aria-hidden /><span>Retry</span></button></LiveStatus>
          : <LiveStatus className="dim evo-strat-loading">Loading…</LiveStatus>
      ) : empty ? (
        <div className="evo-pop-empty" data-population-empty="">
          <Sprout size={18} className="good" aria-hidden />
          <div><b>No population yet: it starts after the A/A runs</b><div className="dim">The active strategy is benchmarked twice on the new task set first; then it and the earlier versions form the pool.</div></div>
        </div>
      ) : (
        <div className="evo-pop-body">
          <div className="evo-pop-zone" data-pop-zone="pool" aria-label="The pool">
            <div className="evo-pop-zh"><Users size={12} aria-hidden />In the pool <span className="tnum">{pool.length}</span></div>
            {pool.length ? <ul className="evo-pop-chips">{pool.map((m, i) => <PoolChip key={m.version} m={m} active={m.version === active} live={live.get(m.version) ?? { built: 0, kept: 0, reverted: 0 }} i={i} reduce={reduce} />)}</ul>
              : <div className="dim evo-pop-none">Nobody in the pool on this bench base.</div>}
          </div>
          <div className="evo-pop-zone" data-pop-zone="lineage" data-lineage="" data-lineage-mode={all ? 'all' : 'pool'} aria-label="Lineage">
            <div className="evo-pop-zh"><GitBranch size={12} aria-hidden />Lineage<HelpTrigger k="evolve.population.lineage" />
              <span className="spacer" />
              {view && (view.hidden > 0 || all) && (
                <button type="button" className="evo-chat-more" aria-pressed={all} onClick={() => setAll((x) => !x)} data-lineage-all="">{all ? 'Pool only' : `Show all (+${view.hidden})`}</button>
              )}
            </div>
            {view && view.nodes.length ? <LineageTree nodes={view.nodes} d={data} live={live} reduce={reduce} /> : <div className="dim evo-pop-none">No versions yet.</div>}
          </div>
          <div className="evo-pop-zone" data-pop-zone="draw" aria-label="Last draw">
            <div className="evo-pop-zh"><Dices size={12} aria-hidden />Last draw<HelpTrigger k="evolve.population.draw" />{last && <span className="dim evo-pop-when"><time dateTime={last.at}>{ago(last.at)}</time></span>}</div>
            <LastDraw s={last} reduce={reduce} />
          </div>
        </div>
      )}
    </motion.div>
  );
}
