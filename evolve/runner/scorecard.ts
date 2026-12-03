// Evolution step 3: the scorecard sync. Pure. The runner sends the mission CLI's `sync` (Task 2) one row per Guard outcome
// (history.jsonl, newest 500) and its own status; the Evolution page shows them. Every row is checked here the way the CLI
// checks it (F9): a row the CLI would skip is dropped, optional fields are omitted (never null), times are exact
// toISOString() values in the years 1970..9999, and every reason is redacted with every secret form and cut to 300.
// The runner syncs only when the payload (without `runner.at`) changed since the last successful sync (F10).

import { createHash } from 'node:crypto';
import { redactSecrets } from './gates.ts';
import { claimsToday, rollbackStreak, storable } from './loop.ts';
import type { ChangeRow, EvolveRunnerStatus, HistoryEntry } from './loop.ts';
import { limitNum } from './limits.ts';
import type { Limits } from './limits.ts';
import { blockedAreas } from './churn.ts';
import type { ChurnEntry } from './churn.ts';
import { attackCounts } from './attack.ts';
import { chatSeries, outcomeCounts } from './outcome.ts';
import type { OutcomeRecord } from './outcome.ts';

/** the outcomes and origins the CLI accepts (EVOLVE_OUTCOMES / EVOLVE_ORIGINS in shared/contracts/src/evolve-loop.ts) */
const OUTCOMES = ['live', 'rejected', 'rolled_back', 'needs_owner', 'reverted'];
const ORIGINS = ['owner', 'idea', 'revert'];
const ROWS_MAX = 500;
const REASON_MAX = 300;
const PAUSE_MAX = 200;
const INT4_MAX = 2 ** 31 - 1;
const SHA_RE = /^[0-9a-f]{40}$/;
const MISSION_RE = /^M-\d{1,38}$/;
const ISO_RE = /^(?:19[7-9]\d|[2-9]\d{3})-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const CHECKS_RE = /^passed (\d+) \(baseline \d+\)/;

/** an exact toISOString() time in the years 1970..9999, or null */
function iso(v: unknown): string | null {
  const t = typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? v : Number.NaN;
  if (!Number.isFinite(t) || t < 0) return null;
  let s: string;
  try { s = new Date(t).toISOString(); } catch { return null; }
  return ISO_RE.test(s) ? s : null;
}

const int4 = (n: number) => Number.isInteger(n) && n >= 0 && n <= INT4_MAX;
/** redacted first (a cut must never leave a partial, unredactable value), then cut; lone surrogates replaced after the cut */
const clean = (s: string, secrets: string[], n: number) => storable(storable(redactSecrets(s, secrets)).slice(0, n));

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * One row per Guard `outcome` line (the newest 500) of a commit that is not an injected one (m1): `testsPassed` from the newest `checks` end detail "passed N (baseline M)" of
 * that sha before it; `rollbackSeconds` (rolled_back only) = the outcome's time − the sha's last ok `switch` end before it;
 * `mission`/`origin` from the runner's `deploy` line of that commit (origin: else the mission's `claim` line).
 * Step 4 (P4): `strategyVersion` from the newest `claim` line of that mission before the deploy line, only with
 * `o.strategyVersion` (the live mission CLI knows the strategy commands: an older image's `sync` skips a row carrying it).
 */
export function scorecardRows(guardLines: unknown[], runner: HistoryEntry[], secrets: string[], o: { strategyVersion?: boolean } = {}): ChangeRow[] {
  // S3-R12 (m1): an `once --inject-failure` commit (any runner line of it marked injected: deploy, end, unsettled) is a demo of the
  // Guard's watch, not a change: its outcome is no row (so no rate, rollback count or median counts it), as signals.ts and churn
  const injected = new Set(runner.filter((e) => e.injected === true && typeof e.commit === 'string').map((e) => e.commit as string));
  const byCommit = new Map<string, { mission: string; origin?: string; strategyVersion?: number }>();
  const claimOrigin = new Map<string, string>();
  const claimStrategy = new Map<string, number | undefined>();
  for (const e of runner) {
    if (e.event === 'claim' && typeof e.mission === 'string' && typeof e.origin === 'string') claimOrigin.set(e.mission, e.origin);
    // every claim resets it: a claim without a version (a revert, the seed text) must not inherit an earlier claim's
    if (e.event === 'claim' && typeof e.mission === 'string') {
      const v = e.strategyVersion;
      claimStrategy.set(e.mission, typeof v === 'number' && int4(v) && v >= 1 ? v : undefined);
    }
    if (e.event === 'deploy' && typeof e.mission === 'string' && typeof e.commit === 'string') {
      const origin = typeof e.origin === 'string' ? e.origin : claimOrigin.get(e.mission);
      const strategyVersion = claimStrategy.get(e.mission);
      byCommit.set(e.commit, { mission: e.mission, ...(origin !== undefined ? { origin } : {}), ...(strategyVersion !== undefined ? { strategyVersion } : {}) });
    }
  }
  const checks = new Map<string, number>();
  const switched = new Map<string, number>();
  const rows: ChangeRow[] = [];
  for (const l of guardLines) {
    if (!isRec(l) || typeof l.sha !== 'string') continue;
    const sha = l.sha;
    if (l.event === 'end' && l.step === 'checks' && typeof l.detail === 'string') {
      const m = CHECKS_RE.exec(l.detail);
      if (m) checks.set(sha, Number(m[1]));
      continue;
    }
    if (l.event === 'end' && l.step === 'switch' && l.ok === true) {
      const t = typeof l.at === 'string' ? Date.parse(l.at) : Number.NaN;
      if (Number.isFinite(t)) switched.set(sha, t);
      continue;
    }
    if (l.event !== 'outcome' || typeof l.outcome !== 'string') continue;
    const at = iso(l.at);
    if (!SHA_RE.test(sha) || at === null || !OUTCOMES.includes(l.outcome) || injected.has(sha)) continue;
    const row: ChangeRow = { commit: sha, at, outcome: l.outcome };
    if (typeof l.failedStep === 'string') {
      const f = clean(l.failedStep, secrets, 80);
      if (f) row.failedStep = f;
    }
    const who = byCommit.get(sha);
    if (who && MISSION_RE.test(who.mission)) {
      row.mission = who.mission;
      if (who.origin !== undefined && ORIGINS.includes(who.origin)) row.origin = who.origin;
      if (o.strategyVersion === true && who.strategyVersion !== undefined) row.strategyVersion = who.strategyVersion;
    }
    const passed = checks.get(sha);
    if (passed !== undefined && int4(passed)) row.testsPassed = passed;
    const sw = switched.get(sha);
    if (l.outcome === 'rolled_back' && sw !== undefined) {
      const s = Math.round((Date.parse(at) - sw) / 1000);
      if (int4(s)) row.rollbackSeconds = s;
    }
    if (typeof l.reason === 'string') {
      const r = clean(l.reason, secrets, REASON_MAX);
      if (r) row.reason = r;
    }
    rows.push(row);
  }
  return rows.slice(-ROWS_MAX);
}

/** step 6: the sync's chat bounds (EVOLVE_CHAT_BOUNDS in shared/contracts/src/evolve-loop.ts; the CLI refuses a whole sync past them) */
export const CHAT_SYNC_BOUNDS = { question: 300, answer: 600, why: 200, persona: 40, answers: 9, series: 30, failed: 999 } as const;

const chatNum = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);
const chatCount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(CHAT_SYNC_BOUNDS.failed, Math.max(0, Math.floor(v))) : 0);

/**
 * Step 6 (§4.6): the daily chat check for the status, from outcomes.jsonl. The sync is strict (Task 5: one text past its bound, a NUL or
 * a lone surrogate refuses the whole sync, the change rows too), so every text is redacted again here (with every form of every
 * secret), then cut to its bound; numbers are clamped; the series point has no `at` (chatSeries keeps it, the CLI's point is strict).
 */
export function chatStatus(records: OutcomeRecord[], secrets: string[]): NonNullable<EvolveRunnerStatus['chat']> {
  const series = chatSeries(records).slice(-CHAT_SYNC_BOUNDS.series).map((p) => ({ day: p.day, score: chatNum(p.score, 0, 5), failed: chatCount(p.failed) }));
  const lastRec = [...records].reverse().find((r) => r.kind === 'chat');
  const at = lastRec ? iso(lastRec.at) : null;
  const answers = (Array.isArray(lastRec?.answers) ? lastRec.answers : [])
    .filter((a) => a && typeof a === 'object' && Number.isInteger(a.turn) && a.turn >= 1 && a.turn <= 3)
    .slice(0, CHAT_SYNC_BOUNDS.answers)
    .map((a) => ({ persona: clean(String(a.persona ?? ''), secrets, CHAT_SYNC_BOUNDS.persona) || '?', turn: a.turn,
      question: clean(String(a.question ?? ''), secrets, CHAT_SYNC_BOUNDS.question), answer: clean(String(a.answer ?? ''), secrets, CHAT_SYNC_BOUNDS.answer),
      score: chatNum(a.score, 1, 5), failed: a.failed === true, why: clean(String(a.why ?? ''), secrets, CHAT_SYNC_BOUNDS.why) }));
  return { series, last: lastRec && at ? { at, score: chatNum(lastRec.score, 0, 5), failed: chatCount(lastRec.failed), answers } : null };
}

/**
 * The runner's status for the Evolution page. `paused` is redacted and cut to 200 (the one pause-reason cap, D9). Step 5 (S5-R12,
 * C6): `attacks` (the 7-day attack counts from recent runner history, injected runs left out) only with `o.attacks`: the live
 * image's `config` reports the Attacker switch (an older image's strict sync schema refuses the field). Step 6 (C6): `outcomes` (the
 * 7-day counts) and `chat` (chatStatus) only when `o.outcomes` is given: the records, passed only for an image whose `config` reports
 * `outcomeEnabled`.
 */
export function runnerStatus(o: {
  now: number; paused: string | null; quotaUntil: number | null; history: HistoryEntry[]; limits: Limits; churn: ChurnEntry[]; secrets: string[];
  attacks?: boolean; outcomes?: OutcomeRecord[];
}): EvolveRunnerStatus {
  const at = iso(o.now) ?? new Date(0).toISOString();
  const lastIdea = [...o.history].reverse().find((e) => e.event === 'idea');
  return {
    at,
    paused: o.paused === null ? null : clean(o.paused.trim(), o.secrets, PAUSE_MAX),
    quotaUntil: o.quotaUntil === null ? null : iso(o.quotaUntil),
    streak: rollbackStreak(o.history),
    changesToday: claimsToday(o.history, o.now),
    // step 9 (S9-R4): no limit (null) is carried as 0, the stored meaning: the CLI's sync schema takes only int4 (one bad envelope
    // drops the whole sync)
    limits: {
      changesPerDay: limitNum(o.limits.changesPerDay),
      wallMinutes: o.limits.wallMs === null ? 0 : Math.round(o.limits.wallMs / 60_000),
      engineerMinutes: o.limits.engineerMs === null ? 0 : Math.round(o.limits.engineerMs / 60_000),
      rollbacksToPause: limitNum(o.limits.rollbacksToPause),
      ideasEnabled: o.limits.ideasEnabled,
    },
    blockedAreas: blockedAreas(o.churn).map((a) => a.slice(0, 400)).slice(0, ROWS_MAX),
    lastIdeaAt: lastIdea ? iso(lastIdea.at) : null,
    ...(o.attacks === true ? { attacks: attackCounts(o.history, o.now) } : {}),
    ...(Array.isArray(o.outcomes) ? { outcomes: outcomeCounts(o.outcomes, o.now), chat: chatStatus(o.outcomes, o.secrets) } : {}),
  };
}

/** sha256 of the payload without `runner.at` (F10: an unchanged payload is not synced again) */
export function payloadHash(p: { changes: ChangeRow[]; runner: EvolveRunnerStatus }): string {
  const { at: _at, ...runner } = p.runner;
  return createHash('sha256').update(JSON.stringify({ changes: p.changes, runner })).digest('hex');
}
