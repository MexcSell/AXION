// Evolution step 15 (S15-R2, R3, R9): `axion-evolve step <create|freeze|golive|close|status|run>`, dispatched from cli.ts (one `case 'step'`).
// The controller's tool for a step's record: create (the design, title and goal pass the step scrubber first, R7), freeze (the pool and the code
// pins are computed here from the installed tree, ruling R6 of S15), golive (the controller's git dir, F5's input), close (review I1: the step's end) and status; `run F2..F6` hands over to the
// function modules (f2-build.ts .. f6-release.ts; this is the only file that imports them). Exit codes: 0 done, 1 refused or failed, 2 usage.
// Anti-gaming: no output names a task id or a file's content; the pool is reported as a count and a hash only.
// Step 16 (S16-R1, R3): `freeze` takes schema 2 rules (a build pool is frozen without a pool hash: its build pins it); `status` shows a schema 2 step's
// plan phases (as the runner's marks say, plan.ts phaseViews) and its pool pin state, and never runs schema 1's reserve check on a build pool.

import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { runnerPaths } from '../config.ts';
import { parseStepRules, STEP_NUMBER_BOUNDS, STEP_TEXT_BOUNDS } from '../stepcli.ts';
import type { StepOk } from '../stepcli.ts';
import { buildPoolOf, checkPins, checkPool, codePins, resolvePool, rulesSha256, POOL_UNREADABLE } from './rules.ts';
import { PLAN_REASONS, phaseViews } from './plan.ts';
import type { PlanEvent } from './plan.ts';
import { stepScrubber } from './scrub.ts';
import * as f2 from './f2-build.ts';
import * as f3 from './f3-calibrate.ts';
import * as f4 from './f4-review.ts';
import * as f5 from './f5-golive.ts';
import * as f6 from './f6-release.ts';

type Fn = (fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void) => Promise<number>;
const FUNCTIONS: Record<string, Fn> = { F2: f2.run, F3: f3.run, F4: f4.run, F5: f5.run, F6: f6.run };

export const STEP_USAGE = [
  'usage: axion-evolve step create --number <n> --title <t> --goal <g> --design <file>',
  '       axion-evolve step freeze --number <n> --rules <file>',
  '       axion-evolve step golive --number <n> --git-dir <absolute path>',
  '       axion-evolve step close --number <n> --outcome closed|abandoned',
  '       axion-evolve step status',
  '       axion-evolve step run F2|F3|F4|F5|F6 [args...]',
].join('\n');

/** where the tree is that the pool and the pins come from, and where the steps' own directories are (tests pass temp dirs) */
export type StepCommandDeps = { root?: string; stepsDir?: string };

/** the installed tree: this file is <root>/evolve/runner/steps/command.ts (the Guard's copy <guard root>/guard when installed) */
const installedRoot = (): string => fileURLToPath(new URL('../../..', import.meta.url));

/** `--key value` pairs, each key of `keys` exactly once; null on anything else */
function flags(args: string[], keys: string[]): Record<string, string> | null {
  const o: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i];
    if (!k?.startsWith('--') || !keys.includes(k.slice(2)) || k.slice(2) in o || args[i + 1] === undefined) return null;
    o[k.slice(2)] = args[i + 1];
  }
  return keys.every((k) => k in o) ? o : null;
}

const parseNumber = (s: string | undefined): number | null =>
  s !== undefined && /^[1-9]\d{0,3}$/.test(s) && Number(s) >= STEP_NUMBER_BOUNDS.min && Number(s) <= STEP_NUMBER_BOUNDS.max ? Number(s) : null;

/** a refusal as one line: the code is one of the CLI's fixed words */
const refusal = (what: string, r: Extract<StepOk, { ok: false }>): string => `axion-evolve step ${what}: refused (${String(r.refusal.error).slice(0, 40)})`;

/** the server's rule for a golive git dir (GOLIVE_DIR, 200 characters): it is pasted into the tmux golive line, so only this charset passes */
export const GOLIVE_DIR_RE = /^\/[A-Za-z0-9_.@+-]+(\/[A-Za-z0-9_.@+-]+)*$/;
export const GOLIVE_DIR_MAX = 200;

/**
 * review C1: F5's line runs `cd <dirname(g)> && evolve/golive.sh <g> ...`, so the git dir must be a worktree's `.git`: its last segment is `.git`,
 * git reads it as a git dir (`git --git-dir <g> rev-parse --git-dir`, fixed argv: a directory and a worktree's gitfile alike) and the worktree holds
 * evolve/golive.sh. A worktree's own directory under <main>/.git/worktrees passes git but not the segment rule (its parent is no worktree).
 * Re-review N1: every worktree of the repository passes those (one object store), so the branch checked out at <g> (`git --git-dir <g> symbolic-ref
 * --short HEAD`, fixed argv) must be exactly the step's incoming ref, evolve-step<n>: the main checkout or another step's worktree is refused.
 */
export async function goliveGitDir(g: string, n: number): Promise<boolean> {
  if (g.length > GOLIVE_DIR_MAX || !GOLIVE_DIR_RE.test(g) || g.split('/').some((x) => x === '.' || x === '..') || basename(g) !== '.git') return false;
  const read = await new Promise<boolean>((resolve) => {
    execFile('git', ['--git-dir', g, 'rev-parse', '--git-dir'], { timeout: 30_000, windowsHide: true }, (e) => resolve(e === null));
  });
  if (!read || (await f5.goliveBranch(g)) !== `evolve-step${n}`) return false;
  return stat(join(dirname(g), 'evolve', 'golive.sh')).then((s) => s.isFile(), () => false);
}

export async function stepCommand(fx: RunnerEffects, argv: string[], out: (s: string) => void, err: (s: string) => void, deps: StepCommandDeps = {}): Promise<number> {
  const root = deps.root ?? installedRoot();
  const stepsDir = deps.stepsDir ?? join(runnerPaths().root, 'steps');
  const usage = (why: string): number => { err(`axion-evolve step: ${why}`); err(STEP_USAGE); return 2; };
  const [sub, ...rest] = argv;
  // a step command only goes to an image that has the step commands (C6)
  const needSteps = async (what: string): Promise<boolean> => {
    if ((await fx.missions.config()).steps === true) return true;
    err(`axion-evolve step ${what}: the live image has no step commands yet (its config does not report steps); nothing changed`);
    return false;
  };
  try {
    switch (sub) {
      case 'create': {
        const f = flags(rest, ['number', 'title', 'goal', 'design']);
        const n = parseNumber(f?.number);
        if (!f || n === null) return usage('create takes --number <n> --title <t> --goal <g> --design <file>, each once (n 1 to 9999)');
        let design: string;
        try { design = await readFile(f.design, 'utf8'); } catch { return usage('create: the design file cannot be read'); }
        const B = STEP_TEXT_BOUNDS;
        if (design.trim() === '' || design.length > B.designMd || design.includes('\0')) return usage(`create: the design is empty, over ${B.designMd} characters or holds a NUL`);
        if (f.title.trim() === '' || f.title.length > B.title) return usage(`create: --title is empty or over ${B.title} characters`);
        if (f.goal.trim() === '' || f.goal.length > B.goal) return usage(`create: --goal is empty or over ${B.goal} characters`);
        // R7: the text is stored as published, so the step scrubber runs here, over all three
        const scrub = stepScrubber(root, stepsDir);
        const t = { title: scrub(f.title), goal: scrub(f.goal), designMd: scrub(design) };
        const changed = [t.title !== f.title, t.goal !== f.goal, t.designMd !== design].filter(Boolean).length;
        if (t.title.length > B.title || t.goal.length > B.goal || t.designMd.length > B.designMd) return usage('create: a text is over its cap after the scrub');
        if (!(await needSteps('create'))) return 1;
        const r = await fx.missions.stepCreate({ number: n, ...t });
        if (!r.ok) { err(refusal('create', r)); return 1; }
        out(`axion-evolve step create: step ${n} created as a published draft (${changed} of 3 texts changed by the scrubber)`);
        return 0;
      }
      case 'freeze': {
        const f = flags(rest, ['number', 'rules']);
        const n = parseNumber(f?.number);
        if (!f || n === null) return usage('freeze takes --number <n> --rules <file>, each once (n 1 to 9999)');
        let rules;
        try { rules = parseStepRules(JSON.parse(await readFile(f.rules, 'utf8'))); } catch { return usage('freeze: the rules file cannot be read or is not valid rules'); }
        // ruling R6 of S15: a reserve pool is resolved here, from the installed tree; the file's hash and count must equal it before anything is sent.
        // Step 16 (S16-R3): a build pool's version 1 holds no pool hash (the plan's pin adds it after the build): no pool to resolve
        let pool: { sha256: string; count: number } | null = null;
        if (buildPoolOf(rules) === null) {
          const named = rules.pool as { poolSha256?: string; poolCount?: number };
          try { pool = resolvePool(rules, root); } catch { err(`axion-evolve step freeze: ${POOL_UNREADABLE}`); return 1; }
          if (pool.sha256 !== named.poolSha256 || pool.count !== named.poolCount) {
            err(`axion-evolve step freeze: refused: the pool resolves to ${pool.count} tasks with sha256 ${pool.sha256}, the rules file says ${named.poolCount} and ${named.poolSha256}`);
            return 1;
          }
          if (checkPool(rules, root) !== 'ok') { err('axion-evolve step freeze: refused: the reserve\'s base is not the rules\' benchBase'); return 1; }
        }
        let pins;
        try { pins = codePins(root); } catch (e) { err(`axion-evolve step freeze: ${e instanceof Error ? e.message : 'the code pins cannot be computed'}`); return 1; }
        if (!(await needSteps('freeze'))) return 1;
        const r = await fx.missions.stepFreeze({ number: n, rules, codePins: pins });
        if (!r.ok) { err(refusal('freeze', r)); return 1; }
        out(`axion-evolve step freeze: step ${n} rules version ${r.version} frozen; sha256 ${r.sha256}; ${pool === null ? 'a build pool (pinned after its build)' : `pool ${pool.count} tasks`}; ${Object.keys(pins).length} code pins`);
        if (r.sha256 !== rulesSha256(rules)) { err('axion-evolve step freeze: the server\'s rules hash differs from the runner\'s (the host copy of canonicalJson has drifted)'); return 1; }
        return 0;
      }
      case 'golive': {
        const f = flags(rest, ['number', 'git-dir']);
        const n = parseNumber(f?.number);
        if (!f || n === null) return usage('golive takes --number <n> --git-dir <absolute path>, each once (n 1 to 9999)');
        const g = f['git-dir'];
        if (g.length > GOLIVE_DIR_MAX || !GOLIVE_DIR_RE.test(g) || g.split('/').some((x) => x === '.' || x === '..')) return usage(`golive: --git-dir must be an absolute path of at most ${GOLIVE_DIR_MAX} characters from A-Z a-z 0-9 _ . @ + - and /, with no . or .. segment`);
        if (!(await goliveGitDir(g, n))) return usage(`golive: --git-dir must be <worktree>/.git (a git directory or a worktree's .git file that git reads) with evolve-step${n} checked out and evolve/golive.sh in <worktree>`);
        if (!(await needSteps('golive'))) return 1;
        const r = await fx.missions.stepGolive({ number: n, gitDir: g, incomingRef: `evolve-step${n}` });
        if (!r.ok) { err(refusal('golive', r)); return 1; }
        out(`axion-evolve step golive: step ${n} records its git dir and incoming ref evolve-step${n}`);
        return 0;
      }
      case 'close': {
        // review I1: the controller ends a step at its close (frozen → closed) or drops it (draft or frozen → abandoned); the next step then governs
        const f = flags(rest, ['number', 'outcome']);
        const n = parseNumber(f?.number);
        if (!f || n === null || (f.outcome !== 'closed' && f.outcome !== 'abandoned')) return usage('close takes --number <n> --outcome closed|abandoned, each once (n 1 to 9999)');
        if (!(await needSteps('close'))) return 1;
        const r = await fx.missions.stepClose({ number: n, outcome: f.outcome });
        if (!r.ok) { err(refusal('close', r)); return 1; }
        out(`axion-evolve step close: step ${n} moved from ${r.from} to ${r.state} (one note event recorded)`);
        return 0;
      }
      case 'status': {
        if (rest.length) return usage('status takes no arguments');
        if (!(await needSteps('status'))) return 1;
        const s = await fx.missions.stepState();
        if (!s.step) { out('no step is a draft or frozen'); return 0; }
        out(`step ${s.step.number}: ${s.step.state}, design ${s.step.designState}, golive ${s.step.golive ? 'recorded' : 'not recorded'}`);
        if (s.rules) {
          out(`rules: version ${s.rules.version}, sha256 ${s.rules.sha256}`);
          const r = s.rules.rules;
          if (r.schema === 2) {
            // step 16: a build pool's file lives in the step directory under the runner root (the steps directory's parent), never schema 1's reserve check
            const b = buildPoolOf(r);
            if (b === null) out(`pool: reserve, ${checkPool(r, root)}`);
            else if (b.poolFileSha256 === undefined) out('pool: build, not pinned yet (the plan pins it after the build)');
            else out(`pool: build, pinned (${b.poolCount} tasks), the file ${checkPool(r, dirname(stepsDir), s.step.number) === 'ok' ? 'matches its pin' : 'differs from its pin'}`);
            let events: PlanEvent[] = [];
            try { events = (await fx.missions.stepEvents({ number: s.step.number, kind: 'plan' })).events.map((e) => ({ fn: e.kind, at: e.at, summary: e.summary })); }
            catch { out('plan: the plan events cannot be read'); }
            // the runner's marks and the plan's requests only: no unit or batch is asked here (a running phase shows as running)
            const views = phaseViews(r, events, s.planRequests ?? [], {}, { active: true, heartbeatAgeMs: null });
            const known = Object.values(PLAN_REASONS) as string[];
            out(`plan: ${views.map((v) => `${v.phase} ${v.state}${v.attempt > 0 ? ` (attempt ${v.attempt})` : ''}`).join(', ')}`);
            for (const v of views) if (v.state === 'failed') out(`  ${v.phase}: ${v.reason !== null && known.includes(v.reason) ? v.reason : 'failed (no fixed reason)'}`);
            const ready = events.find((e) => e.summary.mark === 'ready');
            if (ready) out(`plan: ready, waiting on ${typeof ready.summary.waitingOn === 'string' && /^[a-z-]{1,20}$/.test(ready.summary.waitingOn) ? ready.summary.waitingOn : 'the owner'}`);
          } else out(`pool: ${checkPool(r, root)}`);
          const bad = checkPins(s.rules.codePins, root);
          out(`code pins: ${bad.length === 0 ? 'ok' : `differ (${bad.join(', ')})`}`);
        } else out('rules: none yet');
        out(`pending requests: ${s.requests.length}${s.requests.length ? ` (${s.requests.map((q) => q.fn).join(', ')})` : ''}`);
        return 0;
      }
      case 'run': {
        const [name, ...args] = rest;
        if (name === undefined || !Object.hasOwn(FUNCTIONS, name)) return usage('run takes F2, F3, F4, F5 or F6 first');
        return await FUNCTIONS[name](fx, args, out, err);
      }
      default:
        return usage(sub === undefined ? 'a subcommand is needed' : 'unknown subcommand');
    }
  } catch (e) {
    // fixed word and the error's name and code only: deeper code (F2..F6) can throw paths or quoted content
    const w = (x: unknown) => (typeof x === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(x) ? x : '');
    const err_ = e as { name?: unknown; code?: unknown };
    err(`axion-evolve step ${['create', 'freeze', 'golive', 'close', 'status', 'run'].includes(sub ?? '') ? sub : ''}: failed (${[w(err_?.name), w(err_?.code)].filter(Boolean).join(' ') || 'error'}; details withheld)`);
    return 1;
  }
}
