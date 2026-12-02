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

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BENCH_DROP_PATHS, fileKind, judgeArgs, TASK_ID_RE } from '../runner/bench.ts';
import { parseTestEnd } from '../runner/proof.ts';
import { KNOWN_INJECTED_MISSIONS } from '../runner/selfimprove.ts';
import type { BenchTask, BenchTaskSet } from '../runner/bench.ts';

/** the candidate missions (spec §6.3) */
export const CANDIDATES = ['M-138', 'M-139', 'M-140', 'M-142', ...Array.from({ length: 10 }, (_, i) => `M-${147 + i}`), 'M-158', 'M-159', 'M-160'];
export const SPLIT_SEED = 0x5eed4;
export const TRAIN_SHARE = 0.7;
export const BUILD_REF_PREFIX = 'incoming/bench-build-';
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

/**
 * S7-R20: at most `max` tasks. More than that: the hard tasks first, then the rest by the seeded shuffle (of the ids in sorted
 * order, so the same tasks give the same pick whatever order they arrive in); more hard tasks than `max`: the shuffle cuts them.
 * The result is sorted by id.
 */
export function selectTasks<T extends { id: string; missions: string[] }>(tasks: T[], o: { max: number; hard: ReadonlySet<string>; seed?: number }): T[] {
  if (tasks.length <= o.max) return [...tasks].sort((a, b) => a.id.localeCompare(b.id));
  const shuffled = (xs: T[]): T[] => {
    const byId = new Map(xs.map((t) => [t.id, t]));
    const order = [...byId.keys()].sort();
    const rnd = prng(o.seed ?? SPLIT_SEED);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order.map((id) => byId.get(id)!);
  };
  const hard = shuffled(tasks.filter((t) => isHardTask(t, o.hard))).slice(0, o.max);
  const rest = shuffled(tasks.filter((t) => !isHardTask(t, o.hard))).slice(0, o.max - hard.length);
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
  const from = o.from ?? 161;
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

export type BuildOptions = {
  repo: string;
  base: string;
  requests: Record<string, string>;
  judge: JudgeRun;
  missions?: string[];
  /** step 7: 2 writes `version: 2` */
  version?: 2;
  /** step 7 (S7-R20): at most this many tasks (hard first, then the seeded shuffle); the split is stratified by `hard` */
  max?: number;
  /** step 7 (S7-R20): the hard missions (a task is hard when any of its missions is) */
  hard?: ReadonlySet<string>;
  log?: (m: string) => void;
  now?: () => number;
};

export async function buildTasks(o: BuildOptions): Promise<BenchTaskSet> {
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
  if (pending.length > 0) {
    const baseRef = `${BUILD_REF_PREFIX}base`;
    // the base with every judge file laid back (each test runs on its own, so the other tests' presence changes no result)
    const baseShaped = shapedCommit(git, base, base, [], {}, `bench build: the bench base, shaped like a bench tree\n`);
    git.must(['update-ref', `refs/heads/${baseRef}`, baseShaped]);
    try {
      log(`the Guard tests the bench base ${base.slice(0, 12)} (shaped: ${baseShaped.slice(0, 12)}) with ${allJudge.length} judge tests`);
      const b = await o.judge(baseRef, baseShaped, allJudge);
      if (b.kind !== 'ok') throw new Error(`the Guard test of the bench base failed: ${b.text}`);
      for (const p of pending) {
        const kept = p.judge.filter((f) => b.results.get(f) === true);
        const hidden = p.judge.filter((f) => b.results.get(f) !== true);
        if (hidden.length) log(`${p.id}: hidden (fails on the bench base or gave no result): ${hidden.join(', ')}`);
        if (kept.length === 0) { skip(p.missions, `every judge test fails on the bench base or gave no result (${hidden.join(', ')})`); continue; }
        const text = [p.request, p.revertPatch, ...kept.map(blob)];
        if (text.some((x) => MARKERS.some((mk) => x.includes(mk)))) { skip(p.missions, 'a credential marker in the request, the revert or a judge file'); continue; }
        const judgeFiles = Object.fromEntries(kept.map((f) => [f, blob(f)]));
        const sha = shapedCommit(git, p.tree, base, dropAll, judgeFiles, `bench build: ${p.id} reverted (${p.missions.join(', ')}), shaped like its bench tree\n`);
        const ref = `${BUILD_REF_PREFIX}${p.id}`;
        git.must(['update-ref', `refs/heads/${ref}`, sha]);
        let r: JudgeAnswer;
        try {
          log(`${p.id}: the Guard tests the reverted tree ${sha.slice(0, 12)}`);
          r = await o.judge(ref, sha, kept);
        } finally {
          git.run(['update-ref', '-d', `refs/heads/${ref}`]);
        }
        if (r.kind !== 'ok') { skip(p.missions, `the Guard test of the reverted tree failed: ${r.text.slice(0, 300)}`); continue; }
        const missing = kept.filter((f) => !r.results.has(f));
        if (missing.length) { skip(p.missions, `the Guard gave no result on the reverted tree for ${missing.join(', ')}`); continue; }
        const failing = kept.filter((f) => r.results.get(f) === false);
        if (failing.length === 0) { skip(p.missions, `the judge tests pass on the reverted tree, so they do not measure the change (${kept.join(', ')})`); continue; }
        tasks.push({ id: p.id, missions: p.missions, request: p.request, revertPatch: p.revertPatch, judgeTests: kept, judgeFiles, hiddenTests: hidden });
        log(`${p.id}: kept (fails on the reverted tree: ${failing.join(', ')})`);
      }
    } finally {
      git.run(['update-ref', '-d', `refs/heads/${baseRef}`]);
    }
  }
  // ---- step 7 (S7-R20): over --max: the hard tasks first, then the seeded shuffle; the left-out ones are skipped with why ----
  const hard = o.hard ?? new Set<string>();
  let kept = tasks;
  if (o.max !== undefined) {
    kept = selectTasks(tasks, { max: o.max, hard });
    const keptIds = new Set(kept.map((t) => t.id));
    for (const t of tasks) if (!keptIds.has(t.id)) skip(t.missions, `left out: more than --max ${o.max} tasks qualify (the hard missions first, then the seeded shuffle)`);
  }
  const hardIds = new Set(kept.filter((t) => isHardTask(t, hard)).map((t) => t.id));
  const split = o.hard ? splitStratified(kept.map((t) => t.id), hardIds) : splitOf(kept.map((t) => t.id));
  const out: BenchTaskSet = {
    ...(o.version === 2 ? { version: 2 as const } : {}),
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

export function parseArgs(argv: string[]): { repo: string; base: string; requests: string; out: string; missions?: string[]; guardCli?: string; fromWentLive?: string; history?: string; max: number } {
  const o: Record<string, string> = {};
  const keys = ['--repo', '--base', '--requests', '--out', '--missions', '--guard-cli', '--from-went-live', '--history', '--max'];
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!keys.includes(k) || argv[i + 1] === undefined || k in o) throw new UsageError(`unknown or repeated option ${JSON.stringify(k)}`);
    o[k] = argv[i + 1];
  }
  for (const k of ['--repo', '--base', '--requests', '--out']) if (o[k] === undefined) throw new UsageError(`${k} is required`);
  if (!/^[0-9a-f]{40}$/.test(o['--base'])) throw new UsageError('--base must be a full 40-hex commit id');
  const missions = o['--missions']?.split(',').map((s) => s.trim()).filter(Boolean);
  if (missions && !missions.every((m) => /^M-\d{1,9}$/.test(m))) throw new UsageError('--missions takes M-<n>,M-<n>,…');
  if (o['--from-went-live'] !== undefined && missions) throw new UsageError('--from-went-live and --missions are exclusive');
  if (o['--from-went-live'] !== undefined && o['--history'] === undefined) throw new UsageError('--from-went-live needs --history (the injected and the hard missions come from it)');
  if (o['--from-went-live'] === undefined && (o['--history'] !== undefined || o['--max'] !== undefined)) throw new UsageError('--history and --max belong to --from-went-live');
  const max = o['--max'] === undefined ? 20 : Number(o['--max']);
  if (!Number.isInteger(max) || max < 1 || max > 200) throw new UsageError('--max must be an integer from 1 to 200');
  return { repo: o['--repo'], base: o['--base'], requests: o['--requests'], out: o['--out'], max, ...(missions ? { missions } : {}), ...(o['--guard-cli'] ? { guardCli: o['--guard-cli'] } : {}),
    ...(o['--from-went-live'] !== undefined ? { fromWentLive: o['--from-went-live'], history: o['--history'] } : {}) };
}

export const USAGE = 'usage: AXION_GUARD_ROOT=<trial root> AXION_GUARD_PREFIX=<trial prefix> node evolve/bench/build-tasks.ts --repo <trial root>/repo.git --base <40-hex> '
  + '--requests <requests.json> --out <tasks.json> [--missions M-1,M-2,…] [--guard-cli <evolve/guard/cli.ts>]\n       or, step 7: … --from-went-live <went-live.jsonl> --history <runner-history.jsonl> [--max 20] (instead of --missions)';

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
  if (a.fromWentLive !== undefined && a.history !== undefined) {
    // step 7: the candidates from the went-live record; the commit subjects are read here with git (the pure selection takes them as data)
    let wl: WentLiveEntry[];
    let facts: ReturnType<typeof historyFacts>;
    try {
      wl = parseWentLive(readFileSync(a.fromWentLive, 'utf8'));
      facts = historyFacts(readFileSync(a.history, 'utf8'));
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
  const set = await buildTasks({ repo: a.repo, base: a.base, requests, judge: guardJudge({ guardCli, root, prefix, log }), log, ...(missions ? { missions } : {}),
    ...(hard ? { version: 2 as const, max: a.max, hard } : {}) });
  writeFileSync(a.out, `${JSON.stringify(set, null, 1)}\n`);
  const train = set.tasks.filter((t) => t.split === 'train').length;
  const hardTasks = hard ? set.tasks.filter((t) => t.missions.some((m) => hard!.has(m))).map((t) => t.id) : [];
  process.stdout.write(`${JSON.stringify({ out: a.out, benchBase: set.benchBase, tasks: set.tasks.length, train, holdout: set.tasks.length - train, skipped: set.skipped.length, ...(hard ? { hard: hardTasks } : {}) })}\n`);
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
