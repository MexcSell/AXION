// Evolution step 3 (S1, C1): the signals the GM's idea call may see. Pure. Every source is bounded (SIGNAL_BOUNDS, Claude
// Code's calls), every string is redacted with every form of every secret (before any cut), emails become `[email]`, and the
// whole is at most `totalBytes` (the byte length of its JSON). No mission text, no chat, no member data: missions are reduced to
// {id, title, origin, state}; slot log lines keep only {time, msg, errType, errMessage, route}.
// Sources (RawSignals, gathered by effects.ts `rawSignals`): the Guard's history.jsonl (outcome lines and the last `checks` end
// lines), the runner's history (`end` lines), the active slot's log (`docker logs --tail 2000`), web/docs/improve/BACKLOG.md
// from the idea call's exported tree, and the mission CLI's `signals` (run halts, the newest improve missions).

import { redactSecrets } from './gates.ts';
import { storable } from './loop.ts';
import type { CliSignals, HistoryEntry } from './loop.ts';

export const SIGNAL_BOUNDS = {
  guardOutcomes: 20, guardReason: 300, runnerEnds: 20, runnerReason: 200, logTail: 2000, logEntries: 30, logField: 160,
  halts: 5, haltReason: 200, missions: 30, checks: 3, checksDetail: 300, backlogBytes: 6000, totalBytes: 24_000,
} as const;

export type RawSignals = { guard: unknown[]; runner: HistoryEntry[]; logs: string; backlog: string; cli: CliSignals };

/** Every list is newest first; the oldest entries are the ones dropped. */
export type Signals = {
  guard: { at: string; sha12: string; outcome: string; failedStep: string | null; reason: string }[];
  checks: { at: string; sha12: string; ok: boolean; detail: string }[];
  runner: { at: string; mission: string; outcome: string; reason: string }[];
  /** slot log lines of level ≥ 50, de-duplicated by (msg, errType, route); `time` = the newest occurrence */
  errors: { count: number; time: string; msg: string; errType: string; errMessage: string; route: string }[];
  halts: { scope: string; target: string; halted: boolean; reason: string; at: string }[];
  missions: { id: string; title: string; origin: string; state: string | null }[];
  backlog: string;
};

const B = SIGNAL_BOUNDS;
/** bounded quantifiers: an unbounded local part is quadratic on a long run of word characters (a 50 KB backlog took 2 s) */
const EMAIL_RE = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g;
const noEmail = (s: string) => (s.includes('@') ? s.replace(EMAIL_RE, '[email]') : s);
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** at most `n` bytes of UTF-8, never splitting a character */
export function cutBytes(s: string, n: number): string {
  if (Buffer.byteLength(s) <= n) return s;
  let lo = 0;
  let hi = Math.min(s.length, n);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(s.slice(0, mid)) <= n) lo = mid; else hi = mid - 1;
  }
  return storable(s.slice(0, lo));
}

const bytesOf = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

export function boundSignals(raw: RawSignals, secrets: string[]): Signals {
  /** redact (before any cut: a cut through a secret leaves an unredactable part), emails out, cut, storable */
  const clean = (v: unknown, n: number) => storable(noEmail(storable(redactSecrets(str(v), secrets))).slice(0, n));
  const sha12 = (v: unknown) => clean(v, 12);
  const runnerLines = Array.isArray(raw.runner) ? raw.runner.filter(isRec) : [];
  // `once --inject-failure` (Claude Code's demo) is no evidence: its runner lines and the Guard's lines of its commits are left
  // out (as churn.ts leaves them out of anti-churn)
  const injected = new Set(runnerLines.filter((e) => e.injected === true && typeof e.commit === 'string').map((e) => e.commit as string));
  const guardLines = (Array.isArray(raw.guard) ? raw.guard.filter(isRec) : []).filter((l) => !(typeof l.sha === 'string' && injected.has(l.sha)));

  const guard = guardLines
    .filter((l) => l.event === 'outcome' && typeof l.outcome === 'string' && typeof l.sha === 'string')
    .slice(-B.guardOutcomes).reverse()
    .map((l) => ({ at: clean(l.at, 40), sha12: sha12(l.sha), outcome: clean(l.outcome, 40), failedStep: typeof l.failedStep === 'string' ? clean(l.failedStep, 40) : null,
      reason: clean(l.reason, B.guardReason) }));

  const checks = guardLines
    .filter((l) => l.event === 'end' && l.step === 'checks' && typeof l.sha === 'string')
    .slice(-B.checks).reverse()
    .map((l) => ({ at: clean(l.at, 40), sha12: sha12(l.sha), ok: l.ok === true, detail: clean(l.detail, B.checksDetail) }));

  const runner = runnerLines
    .filter((e) => e.event === 'end' && e.outcome !== 'settled' && e.injected !== true)
    .slice(-B.runnerEnds).reverse()
    .map((e) => ({ at: clean(e.at, 40), mission: clean(e.mission, 40), outcome: clean(e.outcome, 40), reason: clean(e.reason, B.runnerReason) }));

  // slot log: the last logTail lines, JSON with a numeric level ≥ 50 only
  const errMap = new Map<string, Signals['errors'][number] & { seq: number }>();
  let seq = 0;
  for (const line of str(raw.logs).split('\n').slice(-B.logTail)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let v: unknown;
    try { v = JSON.parse(t); } catch { continue; }
    if (!isRec(v) || typeof v.level !== 'number' || !(v.level >= 50)) continue;
    const err = isRec(v.err) ? v.err : {};
    const req = isRec(v.req) ? v.req : {};
    const path = str(req.url).split(/[?#]/)[0];
    const route = clean(typeof req.method === 'string' || path ? `${str(req.method)} ${path}`.trim() : '', B.logField);
    const time = typeof v.time === 'number' && Math.abs(v.time) < 8.64e15 ? new Date(v.time).toISOString() : clean(v.time, 40);
    const e = { time, msg: clean(v.msg, B.logField), errType: clean(err.type, B.logField), errMessage: clean(err.message, B.logField), route };
    const key = JSON.stringify([e.msg, e.errType, e.route]);
    const prev = errMap.get(key);
    errMap.set(key, { count: (prev?.count ?? 0) + 1, ...e, seq: seq++ });
  }
  const errors = [...errMap.values()].sort((a, b) => b.seq - a.seq).slice(0, B.logEntries)
    .map(({ count, time, msg, errType, errMessage, route }) => ({ count, time, msg, errType, errMessage, route }));

  const cli = isRec(raw.cli) ? raw.cli : { halts: [], missions: [] };
  const halts = (Array.isArray(cli.halts) ? cli.halts : []).filter(isRec).slice(0, B.halts)
    .map((h) => ({ scope: clean(h.scope, 40), target: clean(h.target, 80), halted: h.halted === true, reason: clean(h.reason, B.haltReason), at: clean(h.at, 40) }));
  // C1: field by field (never a spread): no text, criteria, owner or chat of a mission can pass
  const missions = (Array.isArray(cli.missions) ? cli.missions : []).filter(isRec).slice(0, B.missions)
    .map((m) => ({ id: clean(m.id, 40), title: clean(m.title, 120), origin: clean(m.origin, 20), state: typeof m.state === 'string' ? clean(m.state, 20) : null }));

  const backlog = cutBytes(noEmail(storable(redactSecrets(str(raw.backlog), secrets))), B.backlogBytes);

  const s: Signals = { guard, checks, runner, errors, halts, missions, backlog };
  // over the total: the largest source loses its oldest entry (the backlog its tail) until it fits
  for (let total = bytesOf(s); total > B.totalBytes; total = bytesOf(s)) {
    const keys = ['guard', 'checks', 'runner', 'errors', 'halts', 'missions', 'backlog'] as const;
    const largest = keys.reduce((a, k) => (bytesOf(s[k]) > bytesOf(s[a]) ? k : a), keys[0]);
    if (largest === 'backlog') {
      const n = Buffer.byteLength(s.backlog);
      s.backlog = cutBytes(s.backlog, Math.max(0, n - (total - B.totalBytes) - 8));
    } else if (s[largest].length > 0) {
      s[largest].pop();
    } else {
      break; // every source is empty: cannot happen while over the total; never loop
    }
  }
  return s;
}
