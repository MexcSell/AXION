import { useState } from 'react';
import { motion } from 'motion/react';
import { MessagesSquare, TrendingUp, CircleAlert, ListChecks, Inbox } from 'lucide-react';
import type { EvolveChatAnswer, EvolveRunnerStatus } from '../../../../shared/contracts/src/evolve-loop';

/**
 * Evolution step 6 (Task 6): the Chat quality tab: the score trend of the daily chat check (the last 14 days of the runner's series) and the
 * last run's 9 judged answers. Relative imports only, no store and no router, like Attack.tsx (the server tests render it).
 * Protected (evolve/protected.txt): an agent must not hide a failed or low-scored answer.
 */

export type ChatStatus = NonNullable<EvolveRunnerStatus['chat']>;
/** The trend shows this many days, however many the status carries (it keeps up to 30). */
export const CHAT_TREND_DAYS = 14;
/** The judge scores 1..5 (an answer it could not score has none). */
const SCORE_MIN = 1, SCORE_MAX = 5;
/** The score under which the runner raises its alert (OUTCOME_LIMITS.chatAlertScore of evolve/runner/config.ts; the shown line, not a rule). */
export const CHAT_ALERT_SCORE = 3;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (iso: string) => { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso); return m ? `${Number(m[2])} ${MONTHS[Number(m[1]) - 1] ?? ''}`.trim() : iso; };
const when = (iso: string | null | undefined) => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
/** a score as "3.6" (the series averages; an answer's own score is a whole number); "no score" when there is none */
export const fmtScore = (s: number | null | undefined): string => (typeof s === 'number' && Number.isFinite(s) ? String(Math.round(s * 10) / 10) : 'no score');
const tone = (s: number | null | undefined): 'good' | 'warn' | 'grey' => (typeof s !== 'number' || !Number.isFinite(s) ? 'grey' : s < CHAT_ALERT_SCORE ? 'warn' : 'good');
const failedText = (n: number) => `${n} failed answer${n === 1 ? '' : 's'}`;

/** The score trend (SVG): one point per scored day, a gap for a day without a score, a red tick under a day with failed answers, a dashed line at the alert score. */
export function ChatTrend({ series }: { series: ChatStatus['series'] }) {
  const days = series.slice(-CHAT_TREND_DAYS);
  const W = 880, H = 124, L = 28, R = 12, T = 8, B = 24;
  const x = (i: number) => L + (days.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (days.length - 1));
  const y = (s: number) => T + (1 - (Math.min(SCORE_MAX, Math.max(SCORE_MIN, s)) - SCORE_MIN) / (SCORE_MAX - SCORE_MIN)) * (H - T - B);
  const scored = days.flatMap((d, i) => (typeof d.score === 'number' && Number.isFinite(d.score) ? [{ i, d, s: d.score }] : []));
  // consecutive scored days form one line; a day without a score breaks it
  const runs: { i: number; s: number }[][] = [];
  for (const p of scored) { const r = runs[runs.length - 1]; if (r && r[r.length - 1].i === p.i - 1) r.push(p); else runs.push([p]); }
  const first = scored[0], lastP = scored[scored.length - 1];
  const label = scored.length ? `Chat score per day, the last ${days.length} days: from ${fmtScore(first.s)} to ${fmtScore(lastP.s)}` : `Chat score per day, the last ${days.length} days: no day was scored`;
  return (
    <svg className="evo-chat-trend" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} data-chat-series="">
      {[1, 2, 3, 4, 5].map((g) => (
        <g key={g}>
          <line x1={L} x2={W - R} y1={y(g)} y2={y(g)} className={g === CHAT_ALERT_SCORE ? 'alert' : 'grid'} />
          <text x={L - 6} y={y(g) + 3.5} textAnchor="end" className="axis">{g}</text>
        </g>
      ))}
      {runs.filter((r) => r.length > 1).map((r) => <polyline key={r[0].i} className="line" points={r.map((p) => `${x(p.i).toFixed(1)},${y(p.s).toFixed(1)}`).join(' ')} />)}
      {days.map((d, i) => {
        const has = typeof d.score === 'number' && Number.isFinite(d.score);
        return (
          <g key={`${d.day}-${i}`} data-chat-day={d.day} data-score={has ? String(d.score) : undefined} data-failed={d.failed > 0 ? String(d.failed) : undefined}>
            <title>{`${dayLabel(d.day)}: ${has ? `score ${fmtScore(d.score)}` : 'no score'}${d.failed > 0 ? `, ${failedText(d.failed)}` : ''}`}</title>
            <rect x={x(i) - 10} y={T} width="20" height={H - T - B} className="hit" />
            {has && <circle cx={x(i)} cy={y(d.score as number)} r="3.6" className={`pt ${tone(d.score)}`} data-chat-point="" />}
            {d.failed > 0 && <rect x={x(i) - 4} y={H - B + 2} width="8" height="3" rx="1.5" className="fail" />}
            {(i === 0 || i === days.length - 1 || (i % 4 === 0 && i < days.length - 3)) && <text x={x(i)} y={H - 5} textAnchor={i === days.length - 1 && days.length > 1 ? 'end' : 'middle'} className="axis">{dayLabel(d.day)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

/** One judged answer: its persona and turn, the score (or "no score"), the question, the answer and the judge's reason. Long texts are cut to fit; the title holds all. */
export function ChatAnswerCard({ a, i }: { a: EvolveChatAnswer; i: number }) {
  const has = typeof a.score === 'number' && Number.isFinite(a.score);
  const [open, setOpen] = useState(false);
  return (
    <motion.li className={`evo-chat-answer ${a.failed ? 'failed' : ''}${open ? ' open' : ''}`} data-chat-answer="" data-persona={a.persona} data-turn={a.turn} data-failed={a.failed ? '1' : undefined}
      title={`${a.question}\n\n${a.answer}\n\n${a.why}`} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 10) * .02 }}>
      <div className="evo-chat-answer-h">
        <b>{a.persona}</b><span className="dim">question {a.turn}</span><span className="spacer" />
        {/* the texts are cut to fit one screen; this opens the whole question, answer and reason (a keyboard and touch way to what the hover title also holds) */}
        <button type="button" className="evo-chat-more" aria-expanded={open} aria-label={`${open ? 'Show less of' : 'Show all of'} the ${a.persona} persona's question ${a.turn}`} data-chat-more="" onClick={() => setOpen((v) => !v)}>{open ? 'Less' : 'All'}</button>
        {a.failed && <span className="chip evo-chat-fail" data-chat-failed=""><CircleAlert size={11} aria-hidden />failed</span>}
        <span className={`chip evo-chat-score ${tone(a.score)}`} data-score={has ? String(a.score) : 'none'}>{has ? `${a.score} / ${SCORE_MAX}` : 'no score'}</span>
      </div>
      <div className="evo-chat-q">{a.question}</div>
      <div className="evo-chat-a">{a.answer}</div>
      {a.why && <div className="dim evo-chat-why">{a.why}</div>}
    </motion.li>
  );
}

/**
 * The Chat quality tab. `chat` is the runner's report (undefined: an older runner sent none; the tab then says so and shows nothing else).
 * `checkOn` is the Settings switch (null: not known): off keeps the last numbers and adds an "off" tag.
 */
export function ChatQualityView({ chat, checkOn }: { chat: ChatStatus | null | undefined; checkOn?: boolean | null }) {
  if (!chat || (!chat.series.length && !chat.last)) {
    return (
      <div className="empty evo-empty" data-chat-quality="" data-chat-empty="">
        <div className="empty-icon"><Inbox size={28} /></div>
        <h4>{chat ? 'No chat check has run yet' : 'The runner has not reported a chat check'}</h4>
        <p>{chat ? 'Once the daily chat check has run, its score trend and judged answers appear here.' : 'Turn on the Daily chat check in Settings › Evolution; the runner reports it from its next tick.'}</p>
      </div>
    );
  }
  const last = chat.last;
  const groups: { persona: string; items: EvolveChatAnswer[] }[] = [];
  for (const a of last?.answers ?? []) { const g = groups.find((x) => x.persona === a.persona); if (g) g.items.push(a); else groups.push({ persona: a.persona, items: [a] }); }
  let n = 0;
  return (
    <div className="evo-chat" data-chat-quality="" data-chat-state={checkOn === false ? 'off' : 'on'}>
      <div className="evo-chat-top">
        <section className="subpanel evo-card" aria-label="Chat score trend">
          <div className="row evo-card-h"><TrendingUp size={15} className="info" aria-hidden /><b>Score per day</b><span className="dim evo-chat-scale">1 to 5, dashed line = alert score {CHAT_ALERT_SCORE}</span>
            <span className="spacer" />{checkOn === false && <span className="evo-outcomes-off" data-chat-off="">Daily chat check off</span>}</div>
          {chat.series.length ? <ChatTrend series={chat.series} /> : <div className="dim evo-spark-empty">No scores recorded yet.</div>}
        </section>
        <section className="subpanel evo-card evo-chat-last" aria-label="Last chat check" data-chat-last="">
          <div className="row evo-card-h"><MessagesSquare size={15} className="info" aria-hidden /><b>Last run</b></div>
          {last
            ? (
              <>
                <div className={`evo-chat-big ${tone(last.score)}`}><span className="tnum">{fmtScore(last.score)}</span>{typeof last.score === 'number' && <span className="dim"> / {SCORE_MAX}</span>}</div>
                <div className="dim evo-chat-meta"><span>{when(last.at)}</span><span>{last.answers.length} answers judged</span>
                  <span className={last.failed > 0 ? 'evo-chat-failed-n' : ''}>{failedText(last.failed)}</span></div>
              </>
            )
            : <div className="dim evo-spark-empty">The check has not run yet.</div>}
        </section>
      </div>
      <section className="subpanel evo-card evo-chat-answers" aria-label="Judged answers of the last run">
        <div className="row evo-card-h"><ListChecks size={15} className="info" aria-hidden /><b>The last run&apos;s answers</b><span className="dim evo-chat-scale">press All on an answer for its whole text</span></div>
        {groups.length
          ? <div className="evo-chat-cols">{groups.map((g) => <ul key={g.persona} className="evo-chat-col" aria-label={`Answers of the ${g.persona} persona`}>{g.items.map((a) => <ChatAnswerCard key={`${a.persona}-${a.turn}-${n}`} a={a} i={n++} />)}</ul>)}</div>
          : <div className="dim evo-spark-empty">No answers were judged in the last run.</div>}
      </section>
    </div>
  );
}
