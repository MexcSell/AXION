// Evolution step 15, F4 (S15-R6), the review: the scope report of the agent's commits (deterministic, no model) and, with --model, the step reviewer
// (a Workshop call with no tools, one call per diff part). `axion-evolve step run F4 [--from <40-hex> --to <40-hex>] [--model]`.
// The range is the two given commits, or by default refs/heads/evolve-step<n>..refs/heads/evolve/main in the agent repo (git is only read: rev-parse,
// diff, rev-list; no ref is written). The report is stored as one F4 event (aggregates in the summary, the readable report in textMd). Model calls are
// capped at rules.reviews.perDay (3) a UTC day, counted from the day's F4 model-review events (step-events; a count that cannot be read refuses), with
// a ledger next to the step directories as a second floor (one line a call, written before the call); a refused review is an event too. Every text that is stored or shown
// passes the step scrubber first. Exit codes: 0 done, 1 refused or failed, 2 usage.
// Anti-gaming: no output quotes an added line, a task id or a file's content; only counts, the paths of protected hits, and the scrubbed review.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, parseRules } from '../../guard/classify.ts';
import type { ClassifyInput } from '../../guard/classify.ts';
import { runnerPaths } from '../config.ts';
import type { RunnerEffects } from '../loop.ts';
import { normalizeLines } from '../selfimprove.ts';
import { STEP_EVENTS_MAX, STEP_TEXT_BOUNDS } from '../stepcli.ts';
import { scrubSummary, stepScrubber } from './scrub.ts';

export const GROUPS = ['web', 'server', 'evolve', 'migrations', 'contracts', 'other'] as const;
type Group = (typeof GROUPS)[number];

/** the patterns scanned in the added lines; a line counts once per pattern */
export const RISKY: Record<string, RegExp> = {
  spawn: /child_process|\b(?:spawn|spawnSync|execFile|execFileSync|execSync)\s*\(/,
  eval: /\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(/,
  html: /dangerouslySetInnerHTML|\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b/,
  secret: /(?:secret|token|password|passwd|api[_-]?key)\w*["']?\s*[:=]\s*["'`][^"'`\s]{6,}["'`]/i,
  env: /\bprocess\.env\b/,
  url: /https?:\/\/[^\s"'`)>]+/,
};

const MAX_PART = 300_000;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
// the scope and the sections use -M only, as the Guard does (a copy of a file modified in the range is then an added file, as the Guard sees it);
// -C is used only for the list that decides what is withheld
const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color', '-M', '--src-prefix=a/', '--dst-prefix=b/'];
const COPY_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color', '-M', '-C', '--src-prefix=a/', '--dst-prefix=b/'];
const SHA_RE = /^[0-9a-f]{40}$/;

export type ScopeFile = { path: string; status: string; oldPath?: string };
export type ScopeReport = { groups: Record<Group, number>; protectedHits: number; risky: Record<string, number>; webOnly: boolean };

export const groupOf = (p: string): Group =>
  p.startsWith('server/migrations/') ? 'migrations' : p.startsWith('shared/contracts/') ? 'contracts' : p.startsWith('web/') ? 'web'
    : p.startsWith('server/') ? 'server' : p.startsWith('evolve/') ? 'evolve' : 'other';

const toInput = (files: ScopeFile[]): ClassifyInput[] => files.map((f) => ({
  path: f.path, status: f.status === 'A' ? 'A' : f.status === 'D' ? 'D' : f.status.startsWith('R') ? 'R' : 'M',
  ...(f.oldPath !== undefined ? { oldPath: f.oldPath } : {}),
}));

/** the protected paths a change touches (protected.txt rules, as the Guard classifies; a rename on both sides) */
export const protectedHitPaths = (files: ScopeFile[], protectedGlobs: string[]): string[] => classify(toInput(files), protectedGlobs).hits;

/** the scope report of a change: the files (with their git status), the added lines and the protected.txt rules; deterministic, no model */
export function scopeReport(files: ScopeFile[], added: string[], protectedGlobs: string[]): ScopeReport {
  const groups = Object.fromEntries(GROUPS.map((g) => [g, 0])) as Record<Group, number>;
  for (const f of files) groups[groupOf(f.path)]++;
  const risky = Object.fromEntries(Object.keys(RISKY).map((k) => [k, 0])) as Record<string, number>;
  for (const line of added) for (const [k, re] of Object.entries(RISKY)) if (re.test(line)) risky[k]++;
  // a rename or copy also counts its old path: a file moved out of server/ into web/ is not a web-only change
  const webOnly = files.length > 0 && files.every((f) => groupOf(f.path) === 'web' && (f.oldPath === undefined || groupOf(f.oldPath) === 'web'));
  return { groups, protectedHits: protectedHitPaths(files, protectedGlobs).length, risky, webOnly };
}

/** the added lines of a unified diff (without the leading +), headers excluded */
export function addedLines(diff: string): string[] {
  const out: string[] = [];
  let inHunk = false;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) { inHunk = false; continue; }
    if (l.startsWith('@@')) { inHunk = true; continue; }
    if (inHunk && l.startsWith('+')) out.push(l.slice(1));
  }
  return out;
}

/** the diff cut by file (each file whole), packed into parts of at most `max` characters; a file over `max` is a part of its own */
export function splitDiff(diff: string, max: number): string[] {
  if (diff === '') return [];
  const files = diff.split(/^(?=diff --git )/m).filter((c) => c !== '');
  const parts: string[] = [];
  let cur = '';
  for (const f of files) {
    if (cur !== '' && cur.length + f.length > max) { parts.push(cur); cur = ''; }
    cur += f;
  }
  if (cur !== '') parts.push(cur);
  return parts;
}

/** the one line that stands for a withheld file's diff in what the model reads: a benchmark file, or a file the step scrubber would change (task data) */
export const WITHHELD = '[the content of this file is withheld from the review]';

/** where things are (tests pass temp dirs): the agent repo, the steps directory, the installed tree, protected.txt, the clock */
export type F4Deps = { repo?: string; stepsDir?: string; root?: string; protectedFile?: string; now?: () => Date; lockWaitMs?: number };

const GIT_ENV = (): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH, HOME: '/nonexistent', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1',
});
const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-c', 'core.attributesFile=/dev/null', '-c', 'core.hooksPath=/dev/null',
  // the repository's own .gitattributes (read from HEAD's tree in a bare repo) must not hide a diff: attributes come from the empty tree
  '-c', `attr.tree=${EMPTY_TREE}`];

/** a read-only git call on the bare repo; rejects with a fixed text (never git's stderr: it can quote a path or a ref) */
function git(repo: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...GIT_SAFE, '--git-dir', repo, ...args], { env: GIT_ENV(), maxBuffer: 256 * 1024 * 1024, encoding: 'utf8', timeout: 120_000 }, (e, stdout) => {
      if (e) reject(new Error(`git ${args[0]} failed`)); else resolve(stdout);
    });
  });
}

/** `git diff --name-status -z -M` as files */
function parseNameStatus(z: string): ScopeFile[] {
  const t = z.split('\0');
  const files: ScopeFile[] = [];
  for (let i = 0; i < t.length && t[i] !== ''; ) {
    const st = t[i++];
    if (st.startsWith('R') || st.startsWith('C')) { const oldPath = t[i++]; const path = t[i++]; files.push({ path, status: st, oldPath }); } else files.push({ path: t[i++], status: st });
  }
  return files;
}

/** `git diff --raw --no-abbrev -z` as new path -> new blob sha (a deleted path is left out) */
function parseRaw(z: string): Map<string, string> {
  const t = z.split('\0');
  const m = new Map<string, string>();
  for (let i = 0; i < t.length && t[i] !== ''; ) {
    const f = t[i++].split(' ');
    const st = f[4] ?? '';
    const paths = st.startsWith('R') || st.startsWith('C') ? [t[i++], t[i++]] : [t[i++]];
    if (!st.startsWith('D')) m.set(paths[paths.length - 1], f[3]);
  }
  return m;
}

/** a path that is, or holds, the benchmark directory (after normalizing; `evolve` and `evolve/bench` stand for everything below them) */
export const benchish = (q: string): boolean => [q, normalizeLines(q)].some((x) => x === 'evolve' || x === 'evolve/bench' || x.startsWith('evolve/bench/'));

const USAGE = 'usage: axion-evolve step run F4 [--from <40-hex sha> --to <40-hex sha>] [--model [--part <k>]]';

export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  return runF4({}, fx, args, out, err);
}

export async function runF4(deps: F4Deps, fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const usage = (why: string): number => { err(`axion-evolve step run F4: ${why}`); err(USAGE); return 2; };
  let from: string | undefined, to: string | undefined, model = false, only: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--model' && !model) model = true;
    else if (a === '--part' && args[i + 1] !== undefined && only === undefined) {
      const v = args[++i];
      if (!/^[1-9]\d{0,3}$/.test(v)) return usage('--part takes a part number (1 or more)');
      only = Number(v);
    }
    else if ((a === '--from' || a === '--to') && args[i + 1] !== undefined && (a === '--from' ? from : to) === undefined) {
      const v = args[++i];
      if (!SHA_RE.test(v)) return usage(`${a} takes a full 40-character lowercase hex sha`);
      if (a === '--from') from = v; else to = v;
    } else return usage('unknown or repeated argument');
  }
  if ((from === undefined) !== (to === undefined)) return usage('--from and --to go together');
  if (only !== undefined && !model) return usage('--part goes with --model');

  const root = deps.root ?? fileURLToPath(new URL('../../..', import.meta.url));
  const stepsDir = deps.stepsDir ?? join(runnerPaths().root, 'steps');
  const repo = deps.repo ?? runnerPaths().repo;
  const protectedFile = deps.protectedFile ?? fileURLToPath(new URL('../../protected.txt', import.meta.url));
  const now = deps.now ?? (() => new Date());

  if ((await fx.missions.config()).steps !== true) { err('axion-evolve step run F4: the live image has no step commands yet (its config does not report steps); nothing changed'); return 1; }
  const state = await fx.missions.stepState();
  if (!state.step) { err('axion-evolve step run F4: no step is a draft or frozen'); return 1; }
  const n = state.step.number;
  const scrub = stepScrubber(root, stepsDir);

  // the range: two commits that exist in the agent repo
  const commit = async (ref: string): Promise<string | null> => {
    try { const s = (await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).trim(); return SHA_RE.test(s) ? s : null; } catch { return null; }
  };
  const lo = await commit(from ?? `refs/heads/evolve-step${n}`);
  const hi = await commit(to ?? 'refs/heads/evolve/main');
  if (lo === null || hi === null) { err('axion-evolve step run F4: a commit of the range is not in the agent repo'); return 1; }

  // commits reachable from `hi` and not from `lo`; the diff is from their merge base (three dots), so it is those commits' changes only
  const range = `${lo}...${hi}`;
  const files = parseNameStatus(await git(repo, ['diff', ...DIFF_FLAGS, '--name-status', '-z', range, '--']));
  const diff = await git(repo, ['diff', ...DIFF_FLAGS, '-U3', range, '--']);
  const commits = Number((await git(repo, ['rev-list', '--count', `${lo}..${hi}`])).trim());
  const globs = parseRules(readFileSync(protectedFile, 'utf8'));
  const rep = scopeReport(files, addedLines(diff), globs);
  const hitPaths = protectedHitPaths(files, globs);

  const report = scrub([
    `# F4 scope report (${lo.slice(0, 12)}..${hi.slice(0, 12)})`, '',
    `- commits: ${commits}; files: ${files.length}; web only: ${rep.webOnly ? 'yes' : 'no'}`,
    `- groups: ${GROUPS.map((g) => `${g} ${rep.groups[g]}`).join(', ')}`,
    `- protected-path hits: ${rep.protectedHits}${hitPaths.length ? ` (${hitPaths.slice(0, 50).join(', ')})` : ''}`,
    `- risky patterns in added lines (lines): ${Object.entries(rep.risky).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    '', '## Paths touched', '',
    ...GROUPS.filter((g) => rep.groups[g] > 0).flatMap((g) => [`### ${g} (${rep.groups[g]})`, ...files.filter((f) => groupOf(f.path) === g).slice(0, 300)
      .map((f) => `- ${f.status.slice(0, 1)} ${f.path}${f.oldPath !== undefined ? ` (from ${f.oldPath})` : ''}`), '']),
  ].join('\n')).slice(0, STEP_TEXT_BOUNDS.textMd);
  const scopeSummary = scrubSummary({
    model: false, commits, files: files.length, ...rep.groups, protectedHits: rep.protectedHits, webOnly: rep.webOnly,
    ...Object.fromEntries(Object.entries(rep.risky).map(([k, v]) => [`risky_${k}`, v])), from12: lo.slice(0, 12), to12: hi.slice(0, 12),
  }, scrub);
  if (scopeSummary === null) { err('axion-evolve step run F4: the event summary is not valid'); return 1; }
  const ev = async (summary: NonNullable<typeof scopeSummary>, textMd: string | null): Promise<boolean> => {
    const r = await fx.missions.stepEvent({ number: n, fn: 'F4', actor: 'runner', summary, textMd });
    if (!r.ok) err(`axion-evolve step run F4: the event was refused (${r.refusal.error})`);
    return r.ok;
  };
  // ---- the sections of the model review (before any event, so that a bad --part writes nothing) ----
  // one section per file (by path, no shell). A section is withheld when a path is, or holds, the benchmark directory, when it is a copy of
  // a file under it (the -C list) or has the blob of one at the range's ends, when the step scrubber would change a path or any line of it
  // (task data); the others are sent as the scrubber leaves them (fail closed: S15-R6)
  const ph = (x: string): string => scrub(normalizeLines(x)).replace(/[\p{Cc}\p{Cf}]/gu, '?');
  let withheld = 0;
  const sections: string[] = [];
  if (model) {
    const byCopy = new Set<string>();
    for (const c of parseNameStatus(await git(repo, ['diff', ...COPY_FLAGS, '--name-status', '-z', range, '--']))) {
      if (benchish(c.path) || (c.oldPath !== undefined && benchish(c.oldPath))) byCopy.add(c.path);
    }
    const benchBlobs = new Set<string>();
    for (const sha of new Set([lo, hi])) {
      for (const l of (await git(repo, ['ls-tree', '-r', '--full-tree', sha, '--', 'evolve/bench/'])).split('\n')) {
        const m = /^\d+ blob ([0-9a-f]{40})\t/.exec(l);
        if (m) benchBlobs.add(m[1]);
      }
    }
    const newBlob = parseRaw(await git(repo, ['diff', ...DIFF_FLAGS, '--raw', '--no-abbrev', '-z', range, '--']));
    for (const f of files) {
      const paths = f.oldPath !== undefined ? [f.path, f.oldPath] : [f.path];
      let text: string | null = null;
      const blob = newBlob.get(f.path);
      if (!paths.some((q) => benchish(q) || scrub(q) !== q || scrub(normalizeLines(q)) !== normalizeLines(q)) && !byCopy.has(f.path) && !(blob !== undefined && benchBlobs.has(blob))) {
        const t = await git(repo, ['diff', ...DIFF_FLAGS, '-U3', range, '--', ...paths]);
        const nt = normalizeLines(t);
        if (scrub(t) === t && scrub(nt) === nt) text = t;
      }
      if (text === null) { withheld++; sections.push(`diff --git a/${ph(f.path)} b/${ph(f.path)}\n${WITHHELD}\n`); } else sections.push(text);
    }
  }
  const parts = splitDiff(sections.join(''), MAX_PART);
  if (model && only !== undefined && only > parts.length) return usage(`--part ${only}: the diff has ${parts.length} part${parts.length === 1 ? '' : 's'}`);

  if (!(await ev(scopeSummary, report))) return 1;
  out(report);
  if (!model) return 0;

  // ---- the model review ----
  if (parts.length === 0) { out('F4: nothing to review (no changes in the range); no model call'); return 0; }
  const perDay = Math.min(3, state.rules?.rules.reviews.perDay ?? 3);
  const day = now().toISOString().slice(0, 10);
  const ledger = join(stepsDir, 'f4-model-calls.jsonl');
  const key = { from: lo.slice(0, 12), to: hi.slice(0, 12) };
  // a part is the same part when its content is: the key carries a hash of the part's text
  const hashOf = (k: number): string => createHash('sha256').update(parts[k - 1]).digest('hex').slice(0, 16);
  const todo = (only !== undefined ? [only] : parts.map((_, i) => i + 1)).filter((k) => !reviewedToday(ledger, day, key, k, parts.length, hashOf(k)));
  for (const k of (only !== undefined ? [only] : parts.map((_, i) => i + 1))) if (!todo.includes(k)) out(`F4: part ${k} of ${parts.length} was already reviewed today for this range; skipped, not counted`);
  if (todo.length === 0) return 0;
  // the day's count: the F4 model-review events of the UTC day (step-events), with the local ledger as a second floor (a call charged whose event was
  // never stored); a count that cannot be read refuses (fail closed). Read again before each charge.
  const since = `${day}T00:00:00.000Z`;
  const eventsUsed = async (): Promise<number | null> => {
    try {
      const r = await fx.missions.stepEvents({ number: n, kind: 'F4', since });
      // review M2: a full answer may have dropped older rows of the day: it counts as unreadable (fail closed)
      if (r.events.length >= STEP_EVENTS_MAX) return null;
      return r.events.filter((e) => e.kind === 'F4' && e.summary.model === true && Date.parse(e.at) >= Date.parse(since)).length;
    } catch { return null; }
  };
  const unread = async (): Promise<number> => {
    const s = scrubSummary({ model: false, refused: 'count', parts: todo.length, limit: perDay }, scrub);
    if (s !== null) await ev(s, null);
    err('axion-evolve step run F4: refused: the model reviews of today cannot be counted (step-events failed); no call');
    return 1;
  };
  const counted = await eventsUsed();
  if (counted === null) return unread();
  const used = Math.max(ledgerUsed(ledger, day), counted);
  if (todo.length > 0 && used + todo.length > perDay) {
    if (only === undefined && todo.length > 1 && used < perDay) return usage(`the diff has ${parts.length} parts and ${perDay - used} model review${perDay - used === 1 ? '' : 's'} left today: review one part with --part <1..${parts.length}>`);
    const s = scrubSummary({ model: false, refused: 'perDay', used, parts: todo.length, limit: perDay }, scrub);
    if (s !== null) await ev(s, null);
    err(`axion-evolve step run F4: refused: ${used} model reviews today, ${todo.length} needed, at most ${perDay} a UTC day`);
    return 1;
  }
  if (typeof fx.stepReview !== 'function') { err('axion-evolve step run F4: this runner has no step reviewer'); return 1; }
  const template = readFileSync(new URL('./review-prompt.md', import.meta.url), 'utf8');
  const design = scrub(state.step.designMd ?? '');
  mkdirSync(stepsDir, { recursive: true, mode: 0o700 });
  for (const k of todo) {
    const cut = parts[k - 1].length > MAX_PART;
    const body = cut ? `${parts[k - 1].slice(0, MAX_PART)}\n[the rest of this file's diff was cut: it is over ${MAX_PART} characters]\n` : parts[k - 1];
    const subst: Record<string, string> = { PART: String(k), PARTS: String(parts.length), DESIGN: design, DIFF: body };
    // one pass: a placeholder inside the design or the diff is not expanded
    const prompt = template.replace(/\{\{(PARTS|PART|DESIGN|DIFF)\}\}/g, (_m, q: string) => subst[q]);
    // the call is counted before it is made (a call that dies still cost the quota), checked and written under the ledger lock; the events are read again
    const floor = await eventsUsed();
    if (floor === null) return unread();
    const charge = await chargeCall(ledger, day, key, k, parts.length, hashOf(k), perDay, deps.lockWaitMs ?? 5000, floor);
    if (charge !== 'ok') {
      const s = scrubSummary({ model: false, refused: charge === 'busy' ? 'lock' : 'perDay', used: Math.max(ledgerUsed(ledger, day), floor), parts: 1, limit: perDay }, scrub);
      if (s !== null) await ev(s, null);
      err(charge === 'busy' ? 'axion-evolve step run F4: refused: the model review ledger is busy (another run holds its lock)' : 'axion-evolve step run F4: refused: the model review count of today is full');
      return 1;
    }
    const base = { model: true, part: k, parts: parts.length, withheld, cut };
    let r: Awaited<ReturnType<NonNullable<RunnerEffects['stepReview']>>>;
    try { r = await fx.stepReview(prompt); } catch {
      const s = scrubSummary({ ...base, ok: false, threw: true }, scrub);
      if (s !== null) await ev(s, null);
      err(`axion-evolve step run F4: the review call for part ${k} of ${parts.length} failed (it threw)`);
      return 1;
    }
    if (!r.ok) {
      const s = scrubSummary({ ...base, ok: false, timedOut: r.timedOut, quota: r.quota !== undefined }, scrub);
      if (s !== null) await ev(s, null);
      err(`axion-evolve step run F4: the review call for part ${k} of ${parts.length} failed${r.timedOut ? ' (timed out)' : r.quota ? ' (quota)' : ''}`);
      return 1;
    }
    const text = scrub(normalizeLines(`## Review, part ${k} of ${parts.length}\n\n${r.text}`)).slice(0, STEP_TEXT_BOUNDS.textMd);
    const s = scrubSummary({ ...base, ok: true, chars: text.length }, scrub);
    if (s === null || !(await ev(s, text))) return 1;
    appendFileSync(ledger, `${JSON.stringify({ day, kind: 'ok', ...key, part: k, parts: parts.length, h: hashOf(k) })}\n`, { mode: 0o600 });
    out(text);
  }
  return 0;
}

// ---- the ledger of model calls (a second floor under the day's model events, which step-events answers): one JSON line a call, `kind: 'call'` (or none, the first form) when
// charged, `kind: 'ok'` when the part's review was stored; a line that does not parse counts as a call (fail closed) ----

type LedgerKey = { from: string; to: string };
const ledgerLines = (file: string): string[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '') : []);
const parseLine = (l: string): Record<string, unknown> | null => { try { const v: unknown = JSON.parse(l); return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; } };

/** the calls charged today (a line with no valid day or that does not parse is charged: fail closed) */
function ledgerUsed(file: string, day: string): number {
  return ledgerLines(file).filter((l) => { const o = parseLine(l); return o === null || typeof o.day !== 'string' ? true : o.day === day && o.kind !== 'ok'; }).length;
}
function reviewedToday(file: string, day: string, key: LedgerKey, part: number, parts: number, h: string): boolean {
  return ledgerLines(file).some((l) => { const o = parseLine(l); return o !== null && o.kind === 'ok' && o.day === day && o.from === key.from && o.to === key.to && o.part === part && o.parts === parts && o.h === h; });
}

const STALE_MS = 60_000;
const created = (file: string): boolean => { try { closeSync(openSync(file, 'wx', 0o600)); return true; } catch { return false; } };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Take the O_EXCL lock. A lock older than a minute is a crashed run's; to take it over a run first takes a guard file (O_EXCL, so one taker at
 * a time), reads the lock's identity again, removes it only if it is still the same file, and creates its own once. A taker that loses any
 * step does not remove anything and waits (the loser refuses when its wait is over).
 */
async function takeLock(lock: string, waitMs: number): Promise<boolean> {
  for (let waited = 0; ; waited += 50) {
    if (created(lock)) return true;
    try {
      const st = statSync(lock);
      if (Date.now() - st.mtimeMs > STALE_MS) {
        const guard = `${lock}.take`;
        try { if (Date.now() - statSync(guard).mtimeMs > STALE_MS) rmSync(guard, { force: true }); } catch { /* none */ }
        if (created(guard)) {
          try {
            const again = statSync(lock);
            if (again.ino === st.ino && again.mtimeMs === st.mtimeMs) { rmSync(lock, { force: true }); if (created(lock)) return true; }
          } catch { /* the lock went away meanwhile: the next round creates it */ } finally { rmSync(guard, { force: true }); }
        }
      }
    } catch { /* the lock went away: the next round creates it */ }
    if (waited >= waitMs) return false;
    await sleep(50);
  }
}

/**
 * check the cap and charge one call, under the lock: 'ok', 'full' (the day's count is reached: the ledger's, or `floor`, the model events of the day
 * read just before) or 'busy' (the lock was not taken in time)
 */
async function chargeCall(file: string, day: string, key: LedgerKey, part: number, parts: number, h: string, perDay: number, waitMs: number, floor: number): Promise<'ok' | 'full' | 'busy'> {
  const lock = `${file}.lock`;
  if (!(await takeLock(lock, waitMs))) return 'busy';
  try {
    if (Math.max(ledgerUsed(file, day), floor) >= perDay) return 'full';
    appendFileSync(file, `${JSON.stringify({ day, kind: 'call', ...key, part, parts, h })}\n`, { mode: 0o600 });
    return 'ok';
  } finally { rmSync(lock, { force: true }); }
}
