// The replay benchmark's task builder (evolution step 4, Task 5, spec §6.3 and §11 S4-R13/S4-R16). Run by Claude Code, once,
// on the bench base B (never by the runner, never by an agent):
//
//   AXION_GUARD_ROOT=<trial root> AXION_GUARD_PREFIX=<trial prefix> node evolve/bench/build-tasks.ts --repo <trial root>/repo.git --base <B> \
//     --requests evolve/bench/requests.json --out evolve/bench/tasks.json [--missions M-138,M-139,…] [--guard-cli <path>]
//
// P9: only with a trial Guard (`node <worktree>/evolve/guard/cli.ts test`, AXION_GUARD_ROOT = the trial root, whose repo.git
// is --repo); a root under /srv/axion-evolve and the live docker prefix `axion` are refused (S4-R29). P8: the request texts come from --requests ({"M-n": text}), which
// the controller reads from the live DB read-only (runner commits carry only a cut title).
//
// For each candidate mission (its commit is the one whose subject starts `evolve(M-n):` in B's history):
//   - its files are split by fileKind (C5): tests (web/scripts/*.mjs other than _*.mjs, server/test/**/*.test.ts), helpers
//     (web/scripts/_*.mjs, other server/test/** files: never reverted, never judged) and product files (everything else);
//   - the judge = its added or changed test files that exist at B, with their content at B (G1 fixed them, S4-R13);
//   - the revert = its product diff reversed and applied 3-way to B in a temporary index. Every mission is tried alone first;
//     one that reverts cleanly is its own task (S4-R28). Only a conflicting one is stacked: with the later candidates (history
//     order) that touch the conflicting files, added one at a time, stopping as soon as the revert applies (the conflicting
//     missions newest first, so each takes only the few later ones it needs). The stack is one
//     task with the requests joined in history order and the union of their tests as the judge (S4-R13). A mission is in at
//     most one task.
// Then the Guard decides (`axion-guard test`, the results from its history `test` end event, P3), on trees shaped like the
// engineer's (S4-R26: no web/docs/, no evolve/bench/, no evolve/e2e-scripts.txt, no candidate's test files, the task's judge files laid back on): one
// run of B with every judge test (a judge test that fails on B becomes the task's `hiddenTests`, S4-R13), and one run per task
// of the reverted tree (pushed as incoming/bench-build-<task>). A task is kept only if its revert applies, at least one judge
// test fails on the reverted tree, and every kept judge test passes on B. Every skipped mission is written with why.
// `dropTests` (every candidate's tests) is written too: the bench drops it from every tree. The split: 70% train, 30% holdout,
// by a seeded shuffle (seed 0x5eed4) of the task ids in sorted order. The refs are deleted afterwards.
//
// Step 7 (S7-R20, design §5.1): `--from-went-live <went-live.jsonl> --history <runner-history.jsonl> [--max 20]` builds the v2 set
// (`version: 2`): the candidates are every mission of the went-live record from M-161 on, minus the injected demos (a history line
// with `injected`, KNOWN_INJECTED_MISSIONS), the reverts (origin `revert`, or a went-live commit whose subject starts `Revert` or
// contains `injected`), plus CANDIDATES. The same three rules and stacking. More than --max tasks qualify: the "hard" missions
// (a runner-history line with attempt >= 2, or a proof line refused) are kept first, then the seeded shuffle fills up to --max;
// the split is stratified (the hard tasks and the others are each split 70/30). A task left out by --max is written to `skipped`.
//
// Step 12 (S12-R1..R5): `… --version 3 --old-sets <tasks-v1.json>,<tasks-v2.json> --train 16 --holdout 8` (with --from-went-live
// and --history; no --max) builds the v3 set (`version: 3`) from the same candidates: the base runs three times and a judge test
// is kept only when it passes in all three (else hidden); each task gets `checkNames` (checkNamesOf on the shaped reverted tree's
// product files; an unsafe name skips the task, a name built at run time is only counted); the reverted tree runs twice and the
// task is kept only when one and the same kept test fails in both (a Guard error is tried once more on the same ref); a task
// whose mission set formed a near-constant v2 train task is left out; then selectV3 (a v1 or v2 train mission is never holdout).
// `--qualified-out <file>` also writes every qualifying task before the selection (a controller scratch file: never committed).
// Step 16 (S16-R3): `--qualified-only` (with --version 3 and --qualified-out; --out is optional and never written) writes the qualified file and no
// tasks file: the selection (selectV3) is not run, so a pool of any size works; the summary line holds counts only. `reserve.ts --pool` turns the
// qualified file into the step's pool file.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BENCH_DROP_PATHS, benchRemovedPath, fileKind, judgeArgs, parseTaskSet, TASK_ID_RE } from '../runner/bench.ts';
import { parseTestEnd } from '../runner/proof.ts';
import { KNOWN_INJECTED_MISSIONS } from '../runner/selfimprove.ts';
import type { BenchTask, BenchTaskSet } from '../runner/bench.ts';

/** the candidate missions (spec §6.3) */
export const CANDIDATES = ['M-138', 'M-139', 'M-140', 'M-142', ...Array.from({ length: 10 }, (_, i) => `M-${147 + i}`), 'M-158', 'M-159', 'M-160'];
export const SPLIT_SEED = 0x5eed4;
export const TRAIN_SHARE = 0.7;
export const BUILD_REF_PREFIX = 'incoming/bench-build-';
/** the builder's floor: with --version, the went-live record's missions are candidates from this mission number on (selectCandidates' default `from`) */
export const VERSION_FLOOR = 161;
const LIVE_ROOT = '/srv/axion-evolve';
/** no task text may carry a credential marker (tasks.json is committed; Global Constraints) */
const MARKERS = ['sk-ant-', 'CLAUDE_CODE_OAUTH', '-----BEGIN'];
const BUSY_WAIT_MS = 60_000;
const BUSY_MAX_MS = 30 * 60_000;

export type JudgeAnswer = { kind: 'ok'; results: Map<string, boolean> } | { kind: 'error'; text: string };
/** `axion-guard test <ref>` with these judge tests (repo paths) for the commit `sha` the ref points at */
export type JudgeRun = (ref: string, sha: string, judge: string[]) => Promise<JudgeAnswer>;

type GitResult = { code: number; stdout: string; stderr: string };
const GIT_ENV = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1',
  GIT_AUTHOR_NAME: 'axion bench builder', GIT_AUTHOR_EMAIL: 'evolve@axion.invalid', GIT_COMMITTER_NAME: 'axion bench builder', GIT_COMMITTER_EMAIL: 'evolve@axion.invalid',
};

function gitOf(repoArg: string) {
  const repo = resolve(repoArg);
  /** `wt`: an (empty) work tree for the index-only commands that insist on one (git rm --cached) */
  const run = (args: string[], o: { input?: string; index?: string; wt?: string } = {}): GitResult => {
    const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', '-c', 'core.quotePath=false', '-c', 'gc.auto=0', '--git-dir', repo,
      ...(o.wt ? ['--work-tree', o.wt] : []), ...args], {
      ...(o.wt ? { cwd: o.wt } : {}),
      input: o.input ?? '', encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
      env: { ...GIT_ENV, ...(o.index ? { GIT_INDEX_FILE: o.index } : {}) },
    });
    if (r.error) throw r.error;
    return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  };
  const must = (args: string[], o: { input?: string; index?: string; wt?: string } = {}): string => {
    const r = run(args, o);
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${(r.stderr || r.stdout).trim().split('\n')[0] ?? `exit ${r.code}`}`);
    return r.stdout;
  };
  return { run, must };
}
type Git = ReturnType<typeof gitOf>;

const firstLine = (s: string) => s.trim().split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
const missionNo = (m: string) => Number(m.slice(2));

/** mission id → its commits on `base` (subject `evolve(M-n): …`, anchored: a `Revert "evolve(M-n) …"` is not one), oldest first */
export function missionCommits(git: Git, base: string): Map<string, { sha: string; parents: string[]; pos: number }[]> {
  const out = new Map<string, { sha: string; parents: string[]; pos: number }[]>();
  let pos = 0;
  for (const l of git.must(['log', '--reverse', '--topo-order', '--format=%H%x1f%P%x1f%s', base, '--']).split('\n')) {
    pos++;
    const [sha, parents, subject] = l.split('\x1f');
    if (!sha || subject === undefined) continue;
    const m = /^evolve\((M-\d+)\):/.exec(subject);
    if (!m) continue;
    out.set(m[1], [...(out.get(m[1]) ?? []), { sha, parents: parents.split(' ').filter(Boolean), pos }]);
  }
  return out;
}

/** the files a commit changed against its parent (no rename detection: a rename is a delete and an add) */
function changedFiles(git: Git, sha: string, parent: string): { status: string; path: string }[] {
  const parts = git.must(['diff', '--name-status', '-z', '--no-renames', parent, sha, '--']).split('\0');
  const out: { status: string; path: string }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) out.push({ status: parts[i], path: parts[i + 1] });
  return out;
}

const existsAt = (git: Git, rev: string, path: string) => git.run(['cat-file', '-e', `${rev}:${path}`]).code === 0;

/** a seeded PRNG (mulberry32): the split is the same on every build of the same task ids */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 70/30 by a seeded Fisher–Yates shuffle of the ids in sorted order (6 tasks → 4 train, 2 holdout) */
export function splitOf(ids: string[], seed = SPLIT_SEED): Map<string, 'train' | 'holdout'> {
  const order = [...new Set(ids)].sort();
  const rnd = prng(seed);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const train = Math.round(order.length * TRAIN_SHARE);
  return new Map(order.map((id, i) => [id, i < train ? 'train' : 'holdout']));
}

/** the split of the step 7 set (S7-R20): the hard tasks and the others each split 70/30, so both splits get hard tasks */
export function splitStratified(ids: string[], hard: ReadonlySet<string>, seed = SPLIT_SEED): Map<string, 'train' | 'holdout'> {
  const uniq = [...new Set(ids)];
  return new Map([...splitOf(uniq.filter((i) => hard.has(i)), seed), ...splitOf(uniq.filter((i) => !hard.has(i)), seed)]);
}

/** a task is hard when any of its missions is (a stack of missions) */
const isHardTask = (t: { missions: string[] }, hard: ReadonlySet<string>) => t.missions.some((m) => hard.has(m));

/** the tasks in the seeded Fisher–Yates order of their ids (sorted first, so the same tasks give the same order whatever order they arrive in) */
export function seededOrder<T extends { id: string }>(xs: T[], seed = SPLIT_SEED): T[] {
  const byId = new Map(xs.map((t) => [t.id, t]));
  const order = [...byId.keys()].sort();
  const rnd = prng(seed);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order.map((id) => byId.get(id)!);
}

/**
 * S7-R20: at most `max` tasks. More than that: the hard tasks first, then the rest by the seeded shuffle (of the ids in sorted
 * order, so the same tasks give the same pick whatever order they arrive in); more hard tasks than `max`: the shuffle cuts them.
 * The result is sorted by id.
 */
export function selectTasks<T extends { id: string; missions: string[] }>(tasks: T[], o: { max: number; hard: ReadonlySet<string>; seed?: number }): T[] {
  if (tasks.length <= o.max) return [...tasks].sort((a, b) => a.id.localeCompare(b.id));
  const hard = seededOrder(tasks.filter((t) => isHardTask(t, o.hard)), o.seed).slice(0, o.max);
  const rest = seededOrder(tasks.filter((t) => !isHardTask(t, o.hard)), o.seed).slice(0, o.max - hard.length);
  return [...hard, ...rest].sort((a, b) => a.id.localeCompare(b.id));
}

/** every well-formed JSON object line of a .jsonl text (a torn or foreign line is skipped) */
function jsonLines(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const l of text.split('\n')) {
    if (l.trim() === '') continue;
    try {
      const v = JSON.parse(l) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v as Record<string, unknown>);
    } catch { /* a torn line */ }
  }
  return out;
}
/**
 * S12-R4: the v3 selection. Order: the hard tasks (any mission hard), then the others, each by the seeded shuffle. Train is the
 * first `train` of that order; holdout is the first `holdout` of the rest, in the same order, that hold no train-only mission
 * (a mission of a v1 or v2 train task); everything else is `left`. Fewer than train + holdout tasks (a short build): train is
 * two thirds of them, rounded up (at most `train`), holdout whatever of the rest may be holdout (at most `holdout`), and then
 * the leftovers (train-only ones, which holdout cannot take) top train up, in the same order, to at most `train`.
 */
export function selectV3<T extends { id: string; missions: string[] }>(tasks: T[], o: { trainOnly: ReadonlySet<string>; hard: ReadonlySet<string>; train: number; holdout: number; seed?: number }): { train: T[]; holdout: T[]; left: T[] } {
  const order = [...seededOrder(tasks.filter((t) => isHardTask(t, o.hard)), o.seed), ...seededOrder(tasks.filter((t) => !isHardTask(t, o.hard)), o.seed)];
  const short = order.length < o.train + o.holdout;
  const nTrain = short ? Math.min(o.train, Math.ceil((order.length * 2) / 3)) : o.train;
  const train = order.slice(0, nTrain);
  const after = order.slice(nTrain);
  const holdout = after.filter((t) => !isTrainOnly(t, o.trainOnly)).slice(0, o.holdout);
  const taken = new Set(holdout);
  const left = after.filter((t) => !taken.has(t));
  if (!short) return { train, holdout, left };
  const topUp = left.slice(0, Math.max(0, o.train - train.length));
  return { train: [...train, ...topUp], holdout, left: left.slice(topUp.length) };
}
const isTrainOnly = (t: { missions: string[] }, trainOnly: ReadonlySet<string>) => t.missions.some((m) => trainOnly.has(m));

/**
 * S12-R3: the mission sets (each and the list sorted) of the v2 train tasks that were near-constant on the v2 base: at least 10
 * results over the train runs of purpose cycle, aa, seed, rejudge or repeat that ended `done` on that base, and 90% solved or
 * at most one unsolved. `historyText` is runner-history.jsonl; a task is looked up by its id inside v2 only.
 */
export function nearConstantMissionSets(historyText: string, v2: BenchTaskSet): string[][] {
  const base = v2.benchBase.slice(0, 12);
  const purposes = new Set(['cycle', 'aa', 'seed', 'rejudge', 'repeat']);
  const started = new Set<string>();
  const done = new Set<string>();
  const lines = jsonLines(historyText).filter((r) => typeof r.run === 'string' && (r.event === undefined || r.event === 'bench'));
  for (const r of lines) {
    if (r.outcome === 'start' && r.split === 'train' && typeof r.purpose === 'string' && purposes.has(r.purpose) && typeof r.reason === 'string' && / on ([0-9a-f]{12})/.exec(r.reason)?.[1] === base) started.add(r.run as string);
    if (r.outcome === 'done') done.add(r.run as string);
  }
  const train = new Map(v2.tasks.filter((t) => t.split === 'train').map((t) => [t.id, t]));
  const count = new Map<string, { solved: number; unsolved: number }>();
  for (const r of lines) {
    if (!started.has(r.run as string) || !done.has(r.run as string) || typeof r.task !== 'string' || !train.has(r.task)) continue;
    if (r.outcome !== 'solved' && r.outcome !== 'unsolved') continue;
    const c = count.get(r.task) ?? { solved: 0, unsolved: 0 };
    c[r.outcome]++;
    count.set(r.task, c);
  }
  const sets: string[][] = [];
  for (const [id, c] of count) {
    const n = c.solved + c.unsolved;
    if (n >= 10 && (c.solved / n >= 0.9 || c.unsolved <= 1)) sets.push([...train.get(id)!.missions].sort(byMission));
  }
  return sets.sort((a, b) => byMission(a.join(','), b.join(',')));
}
const byMission = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
/** a mission set as nearConstantMissionSets keys it (sorted, joined) */
const missionSetKey = (ms: readonly string[]) => [...ms].sort(byMission).join(',');

/** a string literal at `at` (a quote or backtick): its value, whether a template holds `${`, and the index after it; null when none starts there */
function literalAt(src: string, at: number): { value: string; dynamic: boolean; end: number } | null {
  const q = src[at];
  if (q !== "'" && q !== '"' && q !== '`') return null;
  let value = '';
  let dynamic = false;
  for (let i = at + 1; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      const n = src[++i] ?? '';
      const hex = n === 'x' ? /^[0-9a-fA-F]{2}/.exec(src.slice(i + 1, i + 3)) : n === 'u' ? /^(?:\{([0-9a-fA-F]{1,6})\}|[0-9a-fA-F]{4})/.exec(src.slice(i + 1, i + 8)) : null;
      if (hex) { value += String.fromCodePoint(parseInt(hex[1] ?? hex[0], 16)); i += hex[0].length; } else value += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
    } else if (c === q) return { value, dynamic, end: i + 1 };
    else {
      if (q === '`' && c === '$' && src[i + 1] === '{') dynamic = true;
      value += c;
    }
  }
  return { value, dynamic, end: src.length };
}
const skipSpace = (src: string, at: number) => { let i = at; while (i < src.length && /\s/.test(src[i])) i++; return i; };
/** the index of the `)` closing a call whose arguments start at `at` (strings are skipped; the end of the source when unclosed) */
function callEnd(src: string, at: number): number {
  let depth = 1;
  for (let i = at; i < src.length; i++) {
    const lit = literalAt(src, i);
    if (lit) { i = lit.end - 1; continue; }
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i;
  }
  return src.length;
}

const SELECTOR_CALLS = /(?<![\w$])(?:locator|querySelectorAll|querySelector|waitForSelector)\(|(?<![\w$])\$\$?\(/g;
const TEXT_CALLS = /(?<![\w$])(?:getByText|getByLabel|getByPlaceholder|getByTitle|toHaveText|toContainText)\(/g;
const DATA_ATTR = /\bdata-[a-z0-9][a-z0-9-]*[a-z0-9]/g;
const REGEX_TEST = /\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+)\/[a-z]*\.test\(/g;
const META = new Set(['\\', '.', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|', '^', '$']);

/** S12-R1 (d): the literal prefix of a regex source, up to the first unescaped metacharacter, `\/` unescaped */
function regexPrefix(source: string): string {
  let out = '';
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\' && source[i + 1] === '/') { out += '/'; i++; } else if (META.has(c)) break; else out += c;
  }
  return out;
}

/**
 * S12-R1: the names a judge file reads that the engineer could not guess: `data-…` attributes (with the values it selects:
 * `data-x="v"`, listed when the attribute is new, or when it exists but none of `data-x="v"`, `data-x='v'`, `"v"`, `'v'` is in
 * the tree), `#id`, `.class` (listed as `.class`, searched as the bare class name) and `[aria-label="…"]` (listed as the label)
 * in selector strings, `getByTestId('x')` (listed as `data-testid="x"`, searched as `x`), texts (getBy…, role names, hasText,
 * toHaveText, text= selectors) and the literal prefix of a regex used with `.test(` (2 words or more). A name is listed when
 * the tree (`inTree`) lacks it and the request does not hold it. Files by path, names by first appearance. A template literal
 * with `${` where a name would be, or `data-${`, sets `dynamic` and lists nothing for that occurrence. `unsafe` is the reason
 * when a listed name is over 120 characters or holds a secret marker (never the name itself), else null.
 */
export function checkNamesOf(judgeFiles: Record<string, string>, request: string, inTree: (name: string) => boolean): { names: string[]; dynamic: boolean; unsafe: string | null } {
  const names: string[] = [];
  let dynamic = false;
  for (const path of Object.keys(judgeFiles).sort()) {
    const src = judgeFiles[path];
    const found: { pos: number; name: string; known: () => boolean }[] = [];
    /** `search`: what the tree and the request are searched for (the name itself unless given); `known`: a rule of its own */
    const add = (pos: number, name: string, o: { search?: string; known?: () => boolean } = {}) => {
      const search = o.search ?? name;
      if (name.trim() !== '' && search.trim() !== '') found.push({ pos, name, known: o.known ?? (() => inTree(search) || request.includes(search)) });
    };
    // a literal in a name position: its value, or a dynamic mark
    const take = (at: number): string | null => {
      const lit = literalAt(src, skipSpace(src, at));
      if (!lit) return null;
      if (lit.dynamic) { dynamic = true; return null; }
      return lit.value;
    };
    // (a)
    const values = new Map<string, { pos: number; value: string }[]>();
    for (const m of src.matchAll(DATA_ATTR)) {
      if (/^-?\$\{/.test(src.slice(m.index + m[0].length, m.index + m[0].length + 3))) { dynamic = true; continue; }
      add(m.index, m[0]);
      for (const v of src.matchAll(new RegExp(`\\[${m[0]}=\\\\?["']([^"'\\\\]*)\\\\?["']`, 'g'))) {
        const list = values.get(m[0]) ?? [];
        if (!list.some((x) => x.value === v[1])) list.push({ pos: v.index, value: v[1] });
        values.set(m[0], list);
      }
    }
    if (/data-\$\{/.test(src)) dynamic = true;
    for (const [attr, list] of values) {
      for (let i = found.length - 1; i >= 0; i--) if (found[i].name === attr) found.splice(i, 1);
      for (const v of list) {
        const name = `${attr}="${v.value}"`;
        // known: the attribute is in the tree with this value (in either quote, or the quoted value alone, as JSX writes it)
        const inTreeWithValue = () => inTree(attr) && [name, `${attr}='${v.value}'`, `"${v.value}"`, `'${v.value}'`].some(inTree);
        add(v.pos, name, { known: () => inTreeWithValue() || request.includes(name) });
      }
    }
    // (b) and the text= selectors of (c)
    for (const m of src.matchAll(SELECTOR_CALLS)) {
      const at = skipSpace(src, m.index + m[0].length);
      const lit = literalAt(src, at);
      if (!lit) continue;
      if (lit.dynamic) { dynamic = true; continue; }
      for (const id of lit.value.matchAll(/#([A-Za-z][\w-]*)/g)) add(m.index, `#${id[1]}`);
      for (const t of lit.value.matchAll(/(?<![\w-])text=(?:"([^"]*)"|'([^']*)'|([^\s/][^]*?)(?=\s*>>|$))/g)) add(m.index, t[1] ?? t[2] ?? t[3] ?? '');
      // `.class` (never after a word character: `1.5`, `file.mjs`; never inside a quoted value or a text= part); the product writes the bare name
      const bare = lit.value.replace(/"[^"]*"|'[^']*'/g, '""').replace(/(?<![\w-])text=[^]*?(?=>>|$)/g, '');
      for (const c of bare.matchAll(/(?<!\w)\.([A-Za-z_][\w-]*)/g)) add(m.index, `.${c[1]}`, { search: c[1] });
      for (const a of lit.value.matchAll(/\[aria-label\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) add(m.index, a[1] ?? a[2] ?? '');
    }
    for (const m of src.matchAll(/(?<![\w$])getByTestId\(/g)) { const t = take(m.index + m[0].length); if (t !== null) add(m.index, `data-testid="${t}"`, { search: t }); }
    // (c)
    for (const m of src.matchAll(TEXT_CALLS)) { const t = take(m.index + m[0].length); if (t !== null) add(m.index, t); }
    for (const m of src.matchAll(/(?<![\w$])getByRole\(/g)) {
      const args = src.slice(m.index + m[0].length, callEnd(src, m.index + m[0].length));
      for (const n of args.matchAll(/\bname\s*:\s*/g)) {
        const lit = literalAt(args, n.index + n[0].length);
        if (!lit) continue;
        if (lit.dynamic) dynamic = true; else add(m.index, lit.value);
      }
    }
    for (const m of src.matchAll(/\bhasText\s*:\s*/g)) { const t = take(m.index + m[0].length); if (t !== null) add(m.index, t); }
    // (d)
    for (const m of src.matchAll(REGEX_TEST)) {
      const prefix = regexPrefix(m[1]).trimEnd();
      if (prefix.split(/\s+/).filter(Boolean).length >= 2) add(m.index, prefix);
    }
    for (const f of found.sort((a, b) => a.pos - b.pos)) {
      if (!names.includes(f.name) && !f.known()) names.push(f.name);
    }
  }
  const bad = names.find((n) => n.length > 120 || MARKERS.some((k) => n.includes(k)));
  const marker = bad === undefined ? undefined : MARKERS.find((k) => bad.includes(k));
  return { names, dynamic, unsafe: bad === undefined ? null : marker ? `a check name holds ${marker}` : 'a check name is longer than 120 characters' };
}

const MISSION_RE = /^M-\d{1,9}$/;

export type WentLiveEntry = { mission: string; commit: string };
/** went-live.jsonl: the newest line of each mission ({at, mission, commit}); lines without a mission id and a commit are skipped */
export function parseWentLive(text: string): WentLiveEntry[] {
  const by = new Map<string, WentLiveEntry>();
  for (const r of jsonLines(text)) {
    if (typeof r.mission !== 'string' || !MISSION_RE.test(r.mission) || typeof r.commit !== 'string' || r.commit === '') continue;
    by.set(r.mission, { mission: r.mission, commit: r.commit });
  }
  return [...by.values()];
}

/**
 * runner-history.jsonl: the injected demo missions (a line with `injected` true or a kind string), the hard missions (S7-R20: a
 * line with `attempt` >= 2, or a `proof` event whose outcome is `refused`) and the missions filed as reverts (a line with origin
 * `revert`, which the claim, deploy and held lines carry, or with `revertOf`)
 */
export function historyFacts(text: string): { injected: Set<string>; hard: Set<string>; revert: Set<string> } {
  const injected = new Set<string>();
  const hard = new Set<string>();
  const revert = new Set<string>();
  for (const r of jsonLines(text)) {
    if (typeof r.mission !== 'string' || !MISSION_RE.test(r.mission)) continue;
    if (r.injected === true || (typeof r.injected === 'string' && r.injected !== '')) injected.add(r.mission);
    if ((typeof r.attempt === 'number' && r.attempt >= 2) || (r.event === 'proof' && r.outcome === 'refused')) hard.add(r.mission);
    if (r.origin === 'revert' || (r.revertOf && typeof r.revertOf === 'object')) revert.add(r.mission);
  }
  return { injected, hard, revert };
}

/**
 * S7 §5.1: the candidate missions from the went-live record: M-<from> and later, minus injected demos (history `injected`,
 * KNOWN_INJECTED_MISSIONS), reverts (history lines with origin `revert` or `revertOf`) and a went-live commit whose
 * `subjects` entry starts with `Revert` or contains `injected` (a commit not in `subjects` is no exclusion); plus `extra`
 * (CANDIDATES), which are never excluded. In mission-number order.
 */
export function selectCandidates(o: { wentLive: WentLiveEntry[]; subjects: Record<string, string> | ReadonlyMap<string, string>; injected?: Iterable<string>; revert?: Iterable<string>; from?: number; extra?: readonly string[] }): { missions: string[]; excluded: { mission: string; why: string }[] } {
  const injected = new Set([...KNOWN_INJECTED_MISSIONS, ...(o.injected ?? [])]);
  const revert = new Set(o.revert ?? []);
  const subjectOf = (c: string): string | undefined => (o.subjects instanceof Map ? o.subjects.get(c) : (Object.hasOwn(o.subjects, c) ? (o.subjects as Record<string, string>)[c] : undefined));
  const from = o.from ?? VERSION_FLOOR;
  const keep = new Set<string>();
  const excluded: { mission: string; why: string }[] = [];
  for (const e of o.wentLive) {
    if (missionNo(e.mission) < from) continue;
    const subject = subjectOf(e.commit) ?? '';
    const why = injected.has(e.mission) ? 'an injected demo run'
      : revert.has(e.mission) ? 'a revert mission'
        : /^Revert/.test(subject) ? 'its went-live commit is a Revert'
          : /injected/i.test(subject) ? 'its went-live commit is an injected demo' : null;
    if (why) excluded.push({ mission: e.mission, why }); else keep.add(e.mission);
  }
  for (const m of o.extra ?? CANDIDATES) keep.add(m);
  const sort = (a: string, b: string) => missionNo(a) - missionNo(b);
  return { missions: [...keep].sort(sort), excluded: excluded.sort((a, b) => sort(a.mission, b.mission)) };
}

type Prepared = { mission: string; pos: number; commits: { sha: string; parent: string; product: string[] }[]; product: string[]; tests: string[]; request: string };
type Pending = { id: string; missions: string[]; request: string; tree: string; revertPatch: string; judge: string[] };
type Revert = { ok: true; tree: string; patch: string } | { ok: false; why: string; conflicts: string[] };

/**
 * S4-R26: what every bench tree lacks besides the test files (the docs describe the past missions' fixes; the task set; m3: the
 * e2e list, which names the judge scripts): the runner's own list, so both build the same tree shape
 */
export const TREE_DROP_DIRS = BENCH_DROP_PATHS;

/** the product revert of `commits` (in history order; applied newest first) on `base`, in a temporary index: the reverted tree and its patch */
function revertOn(git: Git, base: string, commits: Prepared['commits']): Revert {
  const dir = mkdtempSync(join(tmpdir(), 'axion-bench-build-'));
  try {
    const index = join(dir, 'index');
    git.must(['read-tree', base], { index });
    for (const c of [...commits].reverse()) {
      const patch = git.must(['diff', '--binary', '--no-renames', c.sha, c.parent, '--', ...c.product]);
      if (patch.trim() === '') continue;
      const r = git.run(['apply', '--cached', '--3way', '--binary', '-'], { index, input: patch });
      if (r.code !== 0) {
        const conflicts = [...new Set([...`${r.stderr}\n${r.stdout}`.matchAll(/^U (.+)$/gm)].map((m) => m[1]))];
        return { ok: false, conflicts, why: conflicts.length ? `conflicts in ${conflicts.join(', ')}` : firstLine(r.stderr || r.stdout) || `git apply exit ${r.code}` };
      }
    }
    const tree = git.must(['write-tree'], { index }).trim();
    const patch = git.must(['diff', '--binary', '--no-renames', base, tree, '--']);
    if (patch.trim() === '') return { ok: false, conflicts: [], why: 'the revert changes nothing on the bench base (the change is gone already)' };
    // the stored patch must re-apply to the base exactly (the bench applies it without --3way)
    const check = join(dir, 'check');
    git.must(['read-tree', base], { index: check });
    const a = git.run(['apply', '--cached', '--binary', '-'], { index: check, input: patch });
    if (a.code !== 0 || git.must(['write-tree'], { index: check }).trim() !== tree) return { ok: false, conflicts: [], why: 'the revert patch does not re-apply to the bench base' };
    return { ok: true, tree, patch };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * S4-R26: a commit on `parent` of `tree` shaped like a bench tree: `drop` (test paths) and TREE_DROP_DIRS removed, then
 * `lay` (the judge files) written back. The Guard judges the same shape the engineer's work is judged in.
 */
function shapedCommit(git: Git, tree: string, parent: string, drop: string[], lay: Record<string, string>, message: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'axion-bench-shape-'));
  try {
    const index = join(dir, 'index');
    git.must(['read-tree', tree], { index });
    git.must(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...drop, ...TREE_DROP_DIRS], { index, wt: dir });
    for (const [path, content] of Object.entries(lay)) {
      const blob = git.must(['hash-object', '-w', '--stdin'], { input: content }).trim();
      git.must(['update-index', '--add', '--replace', '--cacheinfo', `100644,${blob},${path}`], { index });
    }
    const t = git.must(['write-tree'], { index }).trim();
    return git.must(['commit-tree', t, '-p', parent, '-F', '-'], { input: message }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * S12-R1: the texts of the product files of `commit` (a shaped reverted tree): `fileKind` product only (helpers and tests never
 * count), nothing the bench drops (BENCH_DROP_PATHS, `drop`). Searched in memory (a name may start with `-`, hold regex
 * metacharacters or a newline); blobs are read once, by id, across tasks (`cache`).
 */
function productTexts(git: Git, commit: string, drop: string[], cache: Map<string, string>): string[] {
  const out: string[] = [];
  for (const e of git.must(['ls-tree', '-r', '-z', commit]).split('\0')) {
    const tab = e.indexOf('\t');
    if (tab < 0) continue;
    const [, type, oid] = e.slice(0, tab).split(' ');
    const path = e.slice(tab + 1);
    if (type !== 'blob' || fileKind(path) !== 'product' || benchRemovedPath(path, drop)) continue;
    let text = cache.get(oid);
    if (text === undefined) {
      text = git.must(['cat-file', 'blob', oid]);
      cache.set(oid, text);
    }
    out.push(text);
  }
  return out;
}

export type BuildOptions = {
  repo: string;
  base: string;
  requests: Record<string, string>;
  judge: JudgeRun;
  missions?: string[];
  /** step 7: 2 writes `version: 2`; step 12 (S12-R1, S12-R2, S12-R4): 3 writes `version: 3` (stable checks, checkNames, the v3 selection) */
  version?: 2 | 3;
  /** step 7 (S7-R20): at most this many tasks (hard first, then the seeded shuffle); the split is stratified by `hard`; not with version 3 */
  max?: number;
  /** step 7 (S7-R20): the hard missions (a task is hard when any of its missions is) */
  hard?: ReadonlySet<string>;
  /** version 3: the v1 and the v2 task set (their train missions are train-only; v2's near-constant train tasks are left out) */
  oldSets?: BenchTaskSet[];
  /** version 3: runner-history.jsonl (S12-R3: the near-constant v2 train tasks) */
  history?: string;
  /** version 3 (S12-R4): at most this many train and holdout tasks */
  train?: number;
  holdout?: number;
  /** version 3, step 16 (S16-R3): skip the selection (selectV3): every qualifying task goes to `v3Summary` and the set holds no task; train and holdout are not used */
  qualifiedOnly?: boolean;
  /**
   * version 3: told once, after the selection: every qualifying task (full, before the selection: a re-selection needs no new
   * Guard run) and the check-name counts of the kept tasks (with listed names, with a name built at run time). Ids and texts
   * stay with the caller (the CLI's --qualified-out scratch file); the counts are counts only.
   */
  v3Summary?: (s: V3Summary) => void;
  log?: (m: string) => void;
  now?: () => number;
};

export type V3Summary = { qualifying: Omit<BenchTask, 'split'>[]; withNames: number; withDynamicNames: number };

/** S12-R4: the v3 set's size (the CLI's defaults) */
export const V3_TRAIN = 16;
export const V3_HOLDOUT = 8;

/** version 3: the old sets (exactly one v1 and one v2), the history and the sizes, checked before anything runs */
function v3Inputs(o: BuildOptions): { v1: BenchTaskSet; v2: BenchTaskSet; history: string; train: number; holdout: number } {
  if (o.max !== undefined) throw new Error('max is not used with version 3 (train and holdout are)');
  const sets = o.oldSets ?? [];
  const v1 = sets.filter((s) => s.version === undefined);
  const v2 = sets.filter((s) => s.version === 2);
  if (sets.length !== 2 || v1.length !== 1 || v2.length !== 1) throw new Error('version 3 needs oldSets: exactly the v1 and the v2 task set');
  if (typeof o.history !== 'string') throw new Error('version 3 needs history (runner-history.jsonl)');
  const size = (n: number | undefined, what: string) => {
    if (n === undefined || !Number.isInteger(n) || n < 1) throw new Error(`version 3 needs ${what} (a positive integer)`);
    return n;
  };
  if (o.qualifiedOnly) return { v1: v1[0], v2: v2[0], history: o.history, train: 0, holdout: 0 };
  return { v1: v1[0], v2: v2[0], history: o.history, train: size(o.train, 'train'), holdout: size(o.holdout, 'holdout') };
}

/** S12-R2: the skip reason of a reverted tree whose failing kept test is not one and the same in both runs */
const UNRELIABLE = 'the task does not fail reliably when reverted (no kept judge test fails in both runs)';

export async function buildTasks(o: BuildOptions): Promise<BenchTaskSet> {
  const v3 = o.version === 3 ? v3Inputs(o) : null;
  const git = gitOf(o.repo);
  const log = o.log ?? ((m: string) => { process.stderr.write(`build-tasks: ${m}\n`); });
  const base = git.must(['rev-parse', '--verify', '--end-of-options', `${o.base}^{commit}`]).trim();
  if (!/^[0-9a-f]{40}$/.test(base) || base !== o.base) throw new Error(`--base must be the full 40-hex id of a commit in ${o.repo} (got ${JSON.stringify(o.base)})`);
  const skipped: { mission: string; why: string }[] = [];
  const skip = (missions: string[], why: string) => { for (const m of missions) { skipped.push({ mission: m, why }); log(`${m}: skipped: ${why}`); } };
  const byMission = missionCommits(git, base);
  const candidates = [...new Set(o.missions ?? CANDIDATES)];

  // ---- each mission on its own: commits, request, files (git only) ----
  const prepared: Prepared[] = [];
  for (const m of candidates) {
    if (!/^M-\d{1,9}$/.test(m)) { skip([m], 'not a mission id'); continue; }
    const cs = byMission.get(m) ?? [];
    if (cs.length === 0) { skip([m], `no commit "evolve(${m}): …" in the history of the bench base`); continue; }
    if (cs.some((c) => c.parents.length !== 1)) { skip([m], 'a merge commit (or a root commit) is not reverted'); continue; }
    const request = o.requests[m];
    if (typeof request !== 'string' || request.trim() === '') { skip([m], 'no request text in --requests'); continue; }
    const commits = cs.map((c) => {
      const files = changedFiles(git, c.sha, c.parents[0]);
      return { sha: c.sha, parent: c.parents[0], files, product: files.filter((f) => fileKind(f.path) === 'product').map((f) => f.path) };
    });
    const product = [...new Set(commits.flatMap((c) => c.product))];
    const tests = [...new Set(commits.flatMap((c) => c.files.filter((f) => fileKind(f.path) === 'test' && f.status !== 'D').map((f) => f.path)))]
      .filter((p) => existsAt(git, base, p));
    if (product.length === 0) { skip([m], 'no product files (a test-only change)'); continue; }
    if (tests.length === 0) { skip([m], 'no test file of its own exists at the bench base'); continue; }
    try { judgeArgs(tests); } catch (e) { skip([m], e instanceof Error ? e.message : String(e)); continue; }
    prepared.push({ mission: m, pos: cs[0].pos, commits: commits.map(({ sha, parent, product: p }) => ({ sha, parent, product: p })), product, tests, request });
  }
  // m1: history order (the position of each mission's first commit on base), never the mission number
  prepared.sort((a, b) => a.pos - b.pos);
  const inHistory = (ps: Prepared[]) => [...ps].sort((a, b) => a.pos - b.pos);
  const stackCommits = (ps: Prepared[]) => inHistory(ps).flatMap((x) => x.commits).sort((a, b) => (byPos.get(a.sha) ?? 0) - (byPos.get(b.sha) ?? 0));
  const byPos = new Map([...byMission.values()].flat().map((c) => [c.sha, c.pos]));

  // ---- the reverts (S4-R28): every mission alone first; a clean one is its own task ----
  const alone = new Map(prepared.map((p) => [p.mission, revertOn(git, base, p.commits)]));
  const used = new Set<string>();
  const groups: { stack: Prepared[]; r: Extract<Revert, { ok: true }> }[] = [];
  // ---- only a conflicting one is stacked: with the later missions that touch the conflicting files, one at a time (history
  // order), stopping as soon as the revert applies; a mission is in at most one task ----
  // the conflicting missions newest first: a newer one takes the few missions that resolve it before an older one, whose
  // conflicts reach over more later history, could gather them all into one wide stack (measured on e1bf6aa3: stacks of 2)
  for (const p of [...prepared].reverse()) {
    const a = alone.get(p.mission)!;
    if (a.ok || used.has(p.mission)) continue;
    const stack = [p];
    let conflicts = a.conflicts;
    let r: Revert = a;
    while (!r.ok && conflicts.length > 0 && stack.length < 8) {
      const cands = prepared.filter((x) => x.pos > p.pos && !used.has(x.mission) && !stack.includes(x) && x.product.some((f) => conflicts.includes(f)));
      if (cands.length === 0) break;
      // the first candidate (history order) whose addition makes the revert apply; else the first one, and go on from there
      let picked: { q: Prepared; r: Revert } | null = null;
      for (const q of cands) {
        const t = revertOn(git, base, stackCommits([...stack, q]));
        if (t.ok) { picked = { q, r: t }; break; }
        picked ??= { q, r: t };
      }
      stack.push(picked!.q);
      r = picked!.r;
      if (!r.ok && r.conflicts.length > 0) conflicts = r.conflicts;
    }
    if (!r.ok) {
      const tried = stack.length > 1 ? `; as a stack with ${stack.slice(1).map((x) => x.mission).join(', ')}: ${r.why}` : '; no later candidate touches the conflicting files';
      skip([p.mission], `the revert does not apply to the bench base (alone: ${a.why}${tried})`);
      continue;
    }
    for (const x of stack) used.add(x.mission);
    groups.push({ stack: inHistory(stack), r });
  }
  for (const p of prepared) {
    const a = alone.get(p.mission)!;
    if (a.ok && !used.has(p.mission)) groups.push({ stack: [p], r: a });
  }
  const pending: Pending[] = [];
  for (const { stack, r } of groups.sort((x, y) => x.stack[0].pos - y.stack[0].pos)) {
    const id = `t${stack.map((x) => missionNo(x.mission)).join('-')}`;
    if (!TASK_ID_RE.test(id)) { skip(stack.map((x) => x.mission), `the task id ${id} is too long (a stack of ${stack.length})`); continue; }
    const request = stack.length === 1 ? stack[0].request : stack.map((x) => x.request.trim()).join('\n\n---\n\n');
    const judge = [...new Set(stack.flatMap((x) => x.tests))];
    pending.push({ id, missions: stack.map((x) => x.mission), request, tree: r.tree, revertPatch: r.patch, judge });
    log(`${id}: the revert applies (${stack.length > 1 ? `a stack of ${stack.map((x) => x.mission).join(', ')}` : stack[0].mission}); judge ${judge.join(', ')}`);
  }

  // ---- the judge (S4-R26: on trees shaped like the engineer's: no web/docs/, no evolve/bench/, no other task's tests) ----
  const tasks: Omit<BenchTask, 'split'>[] = [];
  const allJudge = [...new Set(pending.flatMap((p) => p.judge))].sort();
  /** every candidate's tests (skipped ones too): none of them is in any bench tree (the bench drops this list as dropTests) */
  const dropAll = [...new Set(prepared.flatMap((p) => p.tests))].sort();
  const blob = (f: string) => git.must(['cat-file', 'blob', `${base}:${f}`]);
  /** S12-R1: the product blobs read so far (by id; the reverted trees share most of them) */
  const blobCache = new Map<string, string>();
  /** S12-R1: the tasks whose judge builds a name at run time (counted, never named) */
  const dynamicIds = new Set<string>();
  if (pending.length > 0) {
    const baseRef = `${BUILD_REF_PREFIX}base`;
    // the base with every judge file laid back (each test runs on its own, so the other tests' presence changes no result)
    const baseShaped = shapedCommit(git, base, base, [], {}, `bench build: the bench base, shaped like a bench tree\n`);
    git.must(['update-ref', `refs/heads/${baseRef}`, baseShaped]);
    try {
      // S12-R2 (version 3): three runs of the base; a judge test is kept only when it passes in all three
      const baseRuns: Map<string, boolean>[] = [];
      for (let run = 1; run <= (v3 ? 3 : 1); run++) {
        log(`the Guard tests the bench base ${base.slice(0, 12)} (shaped: ${baseShaped.slice(0, 12)}) with ${allJudge.length} judge tests${v3 ? ` (run ${run} of 3)` : ''}`);
        const b = await o.judge(baseRef, baseShaped, allJudge);
        if (b.kind !== 'ok') throw new Error(`the Guard test of the bench base failed: ${b.text}`);
        baseRuns.push(b.results);
      }
      const passes = (f: string) => baseRuns.every((r) => r.get(f) === true);
      for (const p of pending) {
        const kept = p.judge.filter(passes);
        const hidden = p.judge.filter((f) => !passes(f));
        if (hidden.length) log(`${p.id}: hidden (fails on the bench base${v3 ? ' in a run' : ''} or gave no result): ${hidden.join(', ')}`);
        if (kept.length === 0) { skip(p.missions, `every judge test fails on the bench base or gave no result (${hidden.join(', ')})`); continue; }
        const text = [p.request, p.revertPatch, ...kept.map(blob)];
        if (text.some((x) => MARKERS.some((mk) => x.includes(mk)))) { skip(p.missions, 'a credential marker in the request, the revert or a judge file'); continue; }
        const judgeFiles = Object.fromEntries(kept.map((f) => [f, blob(f)]));
        const sha = shapedCommit(git, p.tree, base, dropAll, judgeFiles, `bench build: ${p.id} reverted (${p.missions.join(', ')}), shaped like its bench tree\n`);
        // S12-R1 (version 3): the names the kept judge reads that neither the request nor a product file of this shaped tree gives
        let checkNames: string[] | null = null;
        if (v3) {
          const texts = productTexts(git, sha, dropAll, blobCache);
          const c = checkNamesOf(judgeFiles, p.request, (n) => texts.some((t) => t.includes(n)));
          if (c.unsafe !== null) { skip(p.missions, c.unsafe); continue; }
          if (c.dynamic) dynamicIds.add(p.id);
          checkNames = c.names;
        }
        const ref = `${BUILD_REF_PREFIX}${p.id}`;
        git.must(['update-ref', `refs/heads/${ref}`, sha]);
        // S12-R2 (version 3): two runs of the reverted tree; kept only when one and the same kept test fails in both; a Guard
        // error (infrastructure, not a test result) is tried once more on the same ref
        let failing: string[] | null = null;
        let why: string | null = null;
        try {
          for (let run = 1; run <= (v3 ? 2 : 1) && why === null; run++) {
            log(`${p.id}: the Guard tests the reverted tree ${sha.slice(0, 12)}${v3 ? ` (run ${run} of 2)` : ''}`);
            let r = await o.judge(ref, sha, kept);
            if (v3 && r.kind !== 'ok') {
              log(`${p.id}: the Guard test of the reverted tree failed; trying once more`);
              r = await o.judge(ref, sha, kept);
            }
            if (r.kind !== 'ok') { why = `the Guard test of the reverted tree failed: ${r.text.slice(0, 300)}`; break; }
            const results = r.results;
            const missing = kept.filter((f) => !results.has(f));
            if (missing.length) { why = `the Guard gave no result on the reverted tree for ${missing.join(', ')}`; break; }
            const now = kept.filter((f) => results.get(f) === false);
            failing = failing === null ? now : failing.filter((f) => now.includes(f));
            if (failing.length === 0) why = run === 1 ? `the judge tests pass on the reverted tree, so they do not measure the change (${kept.join(', ')})` : UNRELIABLE;
          }
        } finally {
          git.run(['update-ref', '-d', `refs/heads/${ref}`]);
        }
        if (why !== null || failing === null) { skip(p.missions, why ?? UNRELIABLE); continue; }
        tasks.push({ id: p.id, missions: p.missions, request: p.request, revertPatch: p.revertPatch, judgeTests: kept, judgeFiles, hiddenTests: hidden, ...(checkNames ? { checkNames } : {}) });
        log(`${p.id}: kept (fails on the reverted tree${v3 ? ' in both runs' : ''}: ${failing.join(', ')})`);
      }
    } finally {
      git.run(['update-ref', '-d', `refs/heads/${baseRef}`]);
    }
  }
  const hard = o.hard ?? new Set<string>();
  let kept = tasks;
  let split: Map<string, 'train' | 'holdout'>;
  if (v3) {
    // ---- S12-R3: a task whose mission set formed a near-constant v2 train task is left out (no rate is written anywhere) ----
    const near = new Set(nearConstantMissionSets(v3.history, v3.v2).map(missionSetKey));
    const qualifying = tasks.filter((t) => !near.has(missionSetKey(t.missions)));
    for (const t of tasks) if (near.has(missionSetKey(t.missions))) skip(t.missions, 'left out');
    // ---- S12-R4: the hard missions first, then the seeded shuffle; a mission of a v1 or v2 train task is never holdout ----
    const trainOnly = new Set([v3.v1, v3.v2].flatMap((s) => s.tasks.filter((t) => t.split === 'train').flatMap((t) => t.missions)));
    if (o.qualifiedOnly) {
      // step 16 (S16-R3): no selection: the qualified tasks are the caller's (the pool); the set holds none
      kept = [];
      split = new Map();
      log(`${qualifying.length} qualifying (${tasks.length - qualifying.length} left out as near-constant); no selection (qualified only)`);
    } else {
      const sel = selectV3(qualifying, { trainOnly, hard, train: v3.train, holdout: v3.holdout });
      // a short build (fewer than train + holdout qualify) leaves only what neither part may take
      const leftWhy = qualifying.length < v3.train + v3.holdout ? 'left out: no room in train or holdout'
        : `left out: more than ${v3.train} train and ${v3.holdout} holdout tasks qualify (the hard missions first, then the seeded shuffle)`;
      for (const t of sel.left) skip(t.missions, leftWhy);
      kept = [...sel.train, ...sel.holdout];
      split = new Map([...sel.train.map((t) => [t.id, 'train'] as const), ...sel.holdout.map((t) => [t.id, 'holdout'] as const)]);
      log(`the v3 selection: ${sel.train.length} train and ${sel.holdout.length} holdout (of ${qualifying.length} qualifying; ${tasks.length - qualifying.length} left out as near-constant, ${sel.left.length} left over)`);
    }
    // S12-R1: counts only (exit check 5.2), never a name
    const counted = o.qualifiedOnly ? qualifying : kept;
    const withNames = counted.filter((t) => (t.checkNames ?? []).length > 0).length;
    const withDynamicNames = counted.filter((t) => dynamicIds.has(t.id)).length;
    log(`check names: ${counted.length} tasks; ${withNames} with listed names; ${withDynamicNames} with a name built at run time (counted, not listed)`);
    o.v3Summary?.({ qualifying, withNames, withDynamicNames });
  } else {
    // ---- step 7 (S7-R20): over --max: the hard tasks first, then the seeded shuffle; the left-out ones are skipped with why ----
    if (o.max !== undefined) {
      kept = selectTasks(tasks, { max: o.max, hard });
      const keptIds = new Set(kept.map((t) => t.id));
      for (const t of tasks) if (!keptIds.has(t.id)) skip(t.missions, `left out: more than --max ${o.max} tasks qualify (the hard missions first, then the seeded shuffle)`);
    }
    const hardIds = new Set(kept.filter((t) => isHardTask(t, hard)).map((t) => t.id));
    split = o.hard ? splitStratified(kept.map((t) => t.id), hardIds) : splitOf(kept.map((t) => t.id));
  }
  const out: BenchTaskSet = {
    ...(o.version === 2 ? { version: 2 as const } : v3 ? { version: 3 as const } : {}),
    benchBase: base,
    dropTests: dropAll,
    built: new Date(o.now?.() ?? Date.now()).toISOString(),
    tasks: kept.sort((a, b) => a.id.localeCompare(b.id)).map((t) => ({ ...t, split: split.get(t.id)! })),
    skipped: skipped.sort((a, b) => missionNo(a.mission) - missionNo(b.mission)),
  };
  return out;
}

/**
 * The trial Guard (P9): `node <guardCli> test <ref> --scripts … --server-tests …` with AXION_GUARD_ROOT = root; busy (exit 4)
 * is waited for (60 s, at most 30 min); the results come from <root>/history.jsonl (the `test` end event of `sha` written
 * after the call started: read from the offset taken before it, P3; parseTestEnd, as the runner's guardTest), never from its stdout.
 */
export function guardJudge(o: { guardCli: string; root: string; prefix: string; sleep?: (ms: number) => Promise<void>; log?: (m: string) => void }): JudgeRun {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return async (ref, sha, judge) => {
    const { scripts, serverTests } = judgeArgs(judge);
    const args = [o.guardCli, 'test', ref, ...(scripts.length ? ['--scripts', scripts.join(',')] : []), ...(serverTests.length ? ['--server-tests', serverTests.join(',')] : [])];
    const t0 = Date.now();
    for (;;) {
      const hist = join(o.root, 'history.jsonl');
      let offset = 0;
      try { offset = statSync(hist).size; } catch { /* no history yet */ }
      const r = await new Promise<{ code: number; err: string }>((done) => {
        const child = spawn(process.execPath, args, { env: { ...process.env, AXION_GUARD_ROOT: o.root, AXION_GUARD_PREFIX: o.prefix }, stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        child.stderr.on('data', (b: Buffer) => { err = (err + b.toString('utf8')).slice(-8000); });
        child.on('error', (e) => done({ code: 1, err: e.message }));
        child.on('close', (code) => done({ code: code ?? 1, err }));
      });
      if (r.code === 4) {
        if (Date.now() - t0 + BUSY_WAIT_MS > BUSY_MAX_MS) return { kind: 'error', text: 'the Guard stayed busy for 30 min' };
        o.log?.('the Guard is busy; trying again in 60 s');
        await sleep(BUSY_WAIT_MS);
        continue;
      }
      if (r.code !== 0) return { kind: 'error', text: `axion-guard test exited ${r.code}: ${r.err.trim().split('\n').slice(-5).join(' | ').slice(0, 600)}` };
      let buf: Buffer;
      try { buf = readFileSync(hist); } catch (e) {
        return { kind: 'error', text: `the Guard's history cannot be read: ${e instanceof Error ? e.message : String(e)}` };
      }
      // a stale offset (the history shrank meanwhile): an older run's end line cannot be told apart; fail closed
      if (buf.length < offset) return { kind: 'error', text: `the Guard's history shrank during axion-guard test of ${sha.slice(0, 12)}` };
      const end = parseTestEnd(buf.subarray(offset).toString('utf8'), sha);
      if (!end) return { kind: 'error', text: `axion-guard test exited 0 but its history has no test end event for ${sha.slice(0, 12)}` };
      if (!end.ok || end.results === null) return { kind: 'error', text: `axion-guard test recorded no results for ${sha.slice(0, 12)}${end.detail ? `: ${end.detail}` : ''}` };
      return { kind: 'ok', results: end.results };
    }
  };
}

export class UsageError extends Error {}

export function parseArgs(argv: string[]): { repo: string; base: string; requests: string; out?: string; missions?: string[]; guardCli?: string; fromWentLive?: string; history?: string; max: number;
  version?: 2 | 3; oldSets?: string[]; train?: number; holdout?: number; qualifiedOut?: string; qualifiedOnly?: boolean } {
  const o: Record<string, string> = {};
  // step 16 (S16-R3): --qualified-only is a flag without a value (the rest are pairs)
  const qualifiedOnly = argv.includes('--qualified-only');
  if (argv.filter((x) => x === '--qualified-only').length > 1) throw new UsageError('unknown or repeated option "--qualified-only"');
  argv = argv.filter((x) => x !== '--qualified-only');
  const keys = ['--repo', '--base', '--requests', '--out', '--missions', '--guard-cli', '--from-went-live', '--history', '--max', '--version', '--old-sets', '--train', '--holdout', '--qualified-out'];
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!keys.includes(k) || argv[i + 1] === undefined || k in o) throw new UsageError(`unknown or repeated option ${JSON.stringify(k)}`);
    o[k] = argv[i + 1];
  }
  for (const k of qualifiedOnly ? ['--repo', '--base', '--requests'] : ['--repo', '--base', '--requests', '--out']) if (o[k] === undefined) throw new UsageError(`${k} is required`);
  if (!/^[0-9a-f]{40}$/.test(o['--base'])) throw new UsageError('--base must be a full 40-hex commit id');
  const missions = o['--missions']?.split(',').map((s) => s.trim()).filter(Boolean);
  if (missions && !missions.every((m) => /^M-\d{1,9}$/.test(m))) throw new UsageError('--missions takes M-<n>,M-<n>,…');
  if (o['--from-went-live'] !== undefined && missions) throw new UsageError('--from-went-live and --missions are exclusive');
  if (o['--from-went-live'] !== undefined && o['--history'] === undefined) throw new UsageError('--from-went-live needs --history (the injected and the hard missions come from it)');
  if (o['--from-went-live'] === undefined && (o['--history'] !== undefined || o['--max'] !== undefined)) throw new UsageError('--history and --max belong to --from-went-live');
  const max = o['--max'] === undefined ? 20 : Number(o['--max']);
  if (!Number.isInteger(max) || max < 1 || max > 200) throw new UsageError('--max must be an integer from 1 to 200');
  // step 12 (S12-R5): --version 3 builds the v3 set from the went-live record, with the v1 and v2 sets; --max is v2's, not v3's
  const version = o['--version'] === undefined ? undefined : o['--version'] === '2' ? 2 as const : o['--version'] === '3' ? 3 as const : null;
  if (version === null) throw new UsageError('--version takes 2 or 3');
  if (version !== undefined && o['--from-went-live'] === undefined) throw new UsageError('--version belongs to --from-went-live');
  if (qualifiedOnly && (version !== 3 || o['--qualified-out'] === undefined)) throw new UsageError('--qualified-only needs --version 3 and --qualified-out');
  if (qualifiedOnly && (o['--train'] !== undefined || o['--holdout'] !== undefined)) throw new UsageError('--train and --holdout are not used with --qualified-only (no selection)');
  let v3: { oldSets: string[]; train: number; holdout: number; qualifiedOut?: string } | null = null;
  if (version === 3) {
    if (o['--max'] !== undefined) throw new UsageError('--max is not used with --version 3 (--train and --holdout are)');
    if (o['--old-sets'] === undefined) throw new UsageError('--version 3 needs --old-sets <tasks-v1.json>,<tasks-v2.json>');
    const oldSets = o['--old-sets'].split(',').map((s) => s.trim());
    if (oldSets.length !== 2 || oldSets.some((s) => s === '')) throw new UsageError('--old-sets takes two files: <tasks-v1.json>,<tasks-v2.json>');
    const size = (k: string, d: number) => {
      const n = o[k] === undefined ? d : Number(o[k]);
      if (!Number.isInteger(n) || n < 1 || n > 200) throw new UsageError(`${k} must be an integer from 1 to 200`);
      return n;
    };
    if (o['--qualified-out'] === '') throw new UsageError('--qualified-out takes a file');
    v3 = { oldSets, train: size('--train', V3_TRAIN), holdout: size('--holdout', V3_HOLDOUT), ...(o['--qualified-out'] !== undefined ? { qualifiedOut: o['--qualified-out'] } : {}) };
  } else if (['--old-sets', '--train', '--holdout', '--qualified-out'].some((k) => o[k] !== undefined)) throw new UsageError('--old-sets, --train, --holdout and --qualified-out belong to --version 3');
  return { repo: o['--repo'], base: o['--base'], requests: o['--requests'], ...(o['--out'] !== undefined ? { out: o['--out'] } : {}), max, ...(qualifiedOnly ? { qualifiedOnly } : {}), ...(missions ? { missions } : {}), ...(o['--guard-cli'] ? { guardCli: o['--guard-cli'] } : {}),
    ...(o['--from-went-live'] !== undefined ? { fromWentLive: o['--from-went-live'], history: o['--history'] } : {}), ...(version !== undefined ? { version } : {}), ...(v3 ?? {}) };
}

export const USAGE = 'usage: AXION_GUARD_ROOT=<trial root> AXION_GUARD_PREFIX=<trial prefix> node evolve/bench/build-tasks.ts --repo <trial root>/repo.git --base <40-hex> '
  + '--requests <requests.json> --out <tasks.json> [--missions M-1,M-2,…] [--guard-cli <evolve/guard/cli.ts>]\n       or, step 7: … --from-went-live <went-live.jsonl> --history <runner-history.jsonl> [--max 20] (instead of --missions)'
  + '\n       or, step 12: … --from-went-live <went-live.jsonl> --history <runner-history.jsonl> --version 3 --old-sets <tasks-v1.json>,<tasks-v2.json> --train 16 --holdout 8'
  + ' [--qualified-out <scratch file>] (every qualifying task before the selection, for a re-selection without new Guard runs; names tasks: never commit it)'
  + '\n       or, step 16: … --version 3 --old-sets <tasks-v1.json>,<tasks-v2.json> --qualified-out <scratch file> --qualified-only (no selection and no tasks file; --out is not written)';

export async function main(argv: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  let a: ReturnType<typeof parseArgs>;
  try { a = parseArgs(argv); } catch (e) {
    process.stderr.write(`build-tasks: ${e instanceof Error ? e.message : String(e)}\n${USAGE}\n`);
    return 2;
  }
  const root = env.AXION_GUARD_ROOT?.trim();
  if (!root) { process.stderr.write(`build-tasks: AXION_GUARD_ROOT must name the trial Guard's root (P9)\n${USAGE}\n`); return 2; }
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const live = real(LIVE_ROOT);
  if (real(root) === live || real(root).startsWith(`${live}/`) || resolve(root).startsWith(`${LIVE_ROOT}/`) || resolve(root) === LIVE_ROOT) {
    process.stderr.write('build-tasks: refused: AXION_GUARD_ROOT is (under) the live root /srv/axion-evolve; run it with a trial Guard only (P9, S4-R29)\n');
    return 2;
  }
  // S4-R29: the trial Guard's docker names must never be the live Guard's (its sweep removes axion-checks-* and the like)
  const prefix = env.AXION_GUARD_PREFIX?.trim() ?? '';
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(prefix) || prefix === 'axion') {
    process.stderr.write('build-tasks: refused: AXION_GUARD_PREFIX must be set to a trial prefix (a plain lower-case name, never "axion"), e.g. axion-t4 (S4-R29)\n');
    return 2;
  }
  if (real(a.repo) !== real(join(root, 'repo.git'))) { process.stderr.write(`build-tasks: --repo must be the trial Guard's own repository ${join(root, 'repo.git')} (it reads the refs there)\n`); return 2; }
  let requests: Record<string, string>;
  try {
    const v = JSON.parse(readFileSync(a.requests, 'utf8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.values(v).every((x) => typeof x === 'string')) throw new Error('not an object of strings');
    requests = v as Record<string, string>;
  } catch (e) {
    process.stderr.write(`build-tasks: --requests ${a.requests}: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  const guardCli = a.guardCli ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'guard', 'cli.ts');
  const log = (m: string) => { process.stderr.write(`build-tasks: ${m}\n`); };
  let missions = a.missions;
  let hard: Set<string> | undefined;
  let historyText = '';
  let oldSets: BenchTaskSet[] | undefined;
  if (a.version === 3 && a.oldSets) {
    // S12-R5: the v1 and the v2 set (their train missions are train-only; v2's near-constant train tasks are left out)
    try {
      oldSets = a.oldSets.map((f) => parseTaskSet(JSON.parse(readFileSync(f, 'utf8'))));
    } catch (e) {
      process.stderr.write(`build-tasks: --old-sets: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
    if (oldSets.filter((s) => s.version === undefined).length !== 1 || oldSets.filter((s) => s.version === 2).length !== 1) {
      process.stderr.write('build-tasks: --old-sets must be the v1 set (no version) and the v2 set (version 2)\n');
      return 2;
    }
  }
  if (a.fromWentLive !== undefined && a.history !== undefined) {
    // step 7: the candidates from the went-live record; the commit subjects are read here with git (the pure selection takes them as data)
    let wl: WentLiveEntry[];
    let facts: ReturnType<typeof historyFacts>;
    try {
      wl = parseWentLive(readFileSync(a.fromWentLive, 'utf8'));
      historyText = readFileSync(a.history, 'utf8');
      facts = historyFacts(historyText);
    } catch (e) {
      process.stderr.write(`build-tasks: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
    const g = gitOf(a.repo);
    const subjects = new Map<string, string>();
    const unread: string[] = [];
    for (const e of wl) {
      const r = /^[0-9a-f]{7,40}$/.test(e.commit) ? g.run(['log', '-1', '--format=%s', e.commit, '--']) : null;
      if (r && r.code === 0) subjects.set(e.commit, firstLine(r.stdout)); else unread.push(e.mission);
    }
    // a went-live commit that is not in --repo cannot be checked for a Revert / injected subject: say how many
    if (unread.length) log(`${unread.length} went-live commit(s) not readable in --repo (their Revert/injected subject check is skipped): ${unread.join(', ')}`);
    const sel = selectCandidates({ wentLive: wl, subjects, injected: facts.injected, revert: facts.revert });
    for (const x of sel.excluded) log(`${x.mission}: not a candidate: ${x.why}`);
    missions = sel.missions;
    hard = facts.hard;
    log(`${missions.length} candidates; ${[...hard].filter((m) => missions!.includes(m)).length} hard`);
  }
  const v3 = a.version === 3 && oldSets ? { version: 3 as const, oldSets, history: historyText, train: a.train, holdout: a.holdout, ...(a.qualifiedOnly ? { qualifiedOnly: true } : {}) } : null;
  let summary: V3Summary | null = null;
  const set = await buildTasks({ repo: a.repo, base: a.base, requests, judge: guardJudge({ guardCli, root, prefix, log }), log, ...(missions ? { missions } : {}),
    ...(hard ? (v3 ? { ...v3, hard, v3Summary: (s: V3Summary) => { summary = s; } } : { version: 2 as const, max: a.max, hard }) : {}) });
  const counts = summary as V3Summary | null;
  // --qualified-out: the controller's scratch file (it names tasks; never committed), written before the set
  if (a.qualifiedOut !== undefined && counts) {
    writeFileSync(a.qualifiedOut, `${JSON.stringify({ version: 3, benchBase: set.benchBase, dropTests: set.dropTests, qualifying: counts.qualifying }, null, 1)}\n`);
  }
  if (a.qualifiedOnly) {
    // step 16 (S16-R3): no tasks file; counts only (never an id)
    process.stdout.write(`${JSON.stringify({ benchBase: set.benchBase, version: 3, qualified: counts ? counts.qualifying.length : 0, skipped: set.skipped.length,
      ...(counts ? { withNames: counts.withNames, withDynamicNames: counts.withDynamicNames } : {}) })}\n`);
    return 0;
  }
  writeFileSync(a.out!, `${JSON.stringify(set, null, 1)}\n`);
  const train = set.tasks.filter((t) => t.split === 'train').length;
  const hardTasks = hard ? set.tasks.filter((t) => t.missions.some((m) => hard!.has(m))).map((t) => t.id) : [];
  // v3: counts only (no task id in its summary)
  process.stdout.write(`${JSON.stringify({ out: a.out, benchBase: set.benchBase, ...(v3 ? { version: 3 } : {}), tasks: set.tasks.length, train, holdout: set.tasks.length - train, skipped: set.skipped.length,
    ...(hard ? { hard: v3 ? hardTasks.length : hardTasks } : {}), ...(counts ? { withNames: counts.withNames, withDynamicNames: counts.withDynamicNames } : {}) })}\n`);
  return 0;
}

function isMain(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (e: unknown) => { process.stderr.write(`build-tasks: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`); process.exitCode = 1; },
  );
}
