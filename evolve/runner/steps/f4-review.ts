// Evolution step 15, F4 (S15-R6), the review: the scope report of the agent's commits (deterministic, no model) and, with --model, the step reviewer
// (a Workshop call with no tools, one call per diff part). `axion-evolve step run F4 [--from <40-hex> --to <40-hex>] [--model]`.
// The range is the two given commits, or by default refs/heads/evolve-step<n>..refs/heads/evolve/main in the agent repo (git is only read: rev-parse,
// diff, rev-list; no ref is written). The report is stored as one F4 event (aggregates in the summary, the readable report in textMd). Model calls are
// capped at rules.reviews.perDay (3) a UTC day, counted from the calls this function made today (a ledger next to the step directories, one line a
// call, written before the call; the runner has no reader for past events); a refused review is an event too. Every text that is stored or shown
// passes the step scrubber first. Exit codes: 0 done, 1 refused or failed, 2 usage.
// Anti-gaming: no output quotes an added line, a task id or a file's content; only counts, the paths of protected hits, and the scrubbed review.

import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, parseRules } from '../../guard/classify.ts';
import type { ClassifyInput } from '../../guard/classify.ts';
import { runnerPaths } from '../config.ts';
import type { RunnerEffects } from '../loop.ts';
import { STEP_TEXT_BOUNDS } from '../stepcli.ts';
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
  return { groups, protectedHits: protectedHitPaths(files, protectedGlobs).length, risky, webOnly: files.length > 0 && groups.web === files.length };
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

/** the one line that stands for a benchmark file's diff in what the model reads: its content (task text, test names) is never sent or quoted */
export const WITHHELD = '[the content of this benchmark file is withheld from the review]';

/** the diff with every file section under evolve/bench/ replaced by its header line and WITHHELD (the scope counts use the whole diff) */
export function withholdBench(diff: string): string {
  return diff.split(/^(?=diff --git )/m).map((c) => {
    const head = c.slice(0, c.indexOf('\n') < 0 ? c.length : c.indexOf('\n'));
    return head.startsWith('diff --git ') && /(?: [ab]\/)evolve\/bench\//.test(head) ? `${head}\n${WITHHELD}\n` : c;
  }).join('');
}

/** where things are (tests pass temp dirs): the agent repo, the steps directory, the installed tree, protected.txt, the clock */
export type F4Deps = { repo?: string; stepsDir?: string; root?: string; protectedFile?: string; now?: () => Date };

const GIT_ENV = (): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH, HOME: '/nonexistent', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
});
const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-c', 'core.attributesFile=/dev/null', '-c', 'core.hooksPath=/dev/null'];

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

const USAGE = 'usage: axion-evolve step run F4 [--from <40-hex sha> --to <40-hex sha>] [--model]';

export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  return runF4({}, fx, args, out, err);
}

export async function runF4(deps: F4Deps, fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const usage = (why: string): number => { err(`axion-evolve step run F4: ${why}`); err(USAGE); return 2; };
  let from: string | undefined, to: string | undefined, model = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--model' && !model) model = true;
    else if ((a === '--from' || a === '--to') && args[i + 1] !== undefined && (a === '--from' ? from : to) === undefined) {
      const v = args[++i];
      if (!SHA_RE.test(v)) return usage(`${a} takes a full 40-character lowercase hex sha`);
      if (a === '--from') from = v; else to = v;
    } else return usage('unknown or repeated argument');
  }
  if ((from === undefined) !== (to === undefined)) return usage('--from and --to go together');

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
  const files = parseNameStatus(await git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M', '--name-status', '-z', range, '--']));
  const diff = await git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M', '-U3', range, '--']);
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
  if (!(await ev(scopeSummary, report))) return 1;
  out(report);
  if (!model) return 0;

  // ---- the model review ----
  const parts = splitDiff(withholdBench(diff), MAX_PART);
  if (parts.length === 0) { out('F4: nothing to review (no changes in the range); no model call'); return 0; }
  const perDay = state.rules?.rules.reviews.perDay ?? 3;
  const day = now().toISOString().slice(0, 10);
  const ledger = join(stepsDir, 'f4-model-calls.jsonl');
  const used = existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter((l) => { try { return (JSON.parse(l) as { day?: unknown }).day === day; } catch { return false; } }).length : 0;
  if (used + parts.length > perDay) {
    // all or nothing: a review that cannot finish today makes no call
    const s = scrubSummary({ model: false, refused: 'perDay', used, parts: parts.length, limit: perDay }, scrub);
    if (s !== null) await ev(s, null);
    err(`axion-evolve step run F4: refused: ${used} model reviews today, ${parts.length} needed, at most ${perDay} a UTC day`);
    return 1;
  }
  if (typeof fx.stepReview !== 'function') { err('axion-evolve step run F4: this runner has no step reviewer'); return 1; }
  const template = readFileSync(new URL('./review-prompt.md', import.meta.url), 'utf8');
  const design = scrub(state.step.designMd ?? '');
  mkdirSync(stepsDir, { recursive: true, mode: 0o700 });
  for (let i = 0; i < parts.length; i++) {
    const body = parts[i].length > MAX_PART ? `${parts[i].slice(0, MAX_PART)}\n[the rest of this file's diff was cut: it is over ${MAX_PART} characters]\n` : parts[i];
    const subst: Record<string, string> = { PART: String(i + 1), PARTS: String(parts.length), DESIGN: design, DIFF: body };
    // one pass: a placeholder inside the design or the diff is not expanded
    const prompt = template.replace(/\{\{(PARTS|PART|DESIGN|DIFF)\}\}/g, (_m, k: string) => subst[k]);
    // the call is counted before it is made: a call that dies still cost the quota
    appendFileSync(ledger, `${JSON.stringify({ day, part: i + 1 })}\n`, { mode: 0o600 });
    const r = await fx.stepReview(prompt);
    if (!r.ok) {
      const s = scrubSummary({ model: true, ok: false, part: i + 1, parts: parts.length, timedOut: r.timedOut, quota: r.quota !== undefined }, scrub);
      if (s !== null) await ev(s, null);
      err(`axion-evolve step run F4: the review call for part ${i + 1} of ${parts.length} failed${r.timedOut ? ' (timed out)' : r.quota ? ' (quota)' : ''}`);
      return 1;
    }
    const text = scrub(`## Review, part ${i + 1} of ${parts.length}\n\n${r.text}`).slice(0, STEP_TEXT_BOUNDS.textMd);
    const s = scrubSummary({ model: true, ok: true, part: i + 1, parts: parts.length, chars: text.length }, scrub);
    if (s === null || !(await ev(s, text))) return 1;
    out(text);
  }
  return 0;
}
