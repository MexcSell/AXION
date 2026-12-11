// Evolution step 15, F3 (S15-R5), the calibration as a step function: `axion-evolve step run F3 --base <40-hex> --n <8..32>` reads the first n complete
// full-set train runs of a bench base (a 0/1 list per run in one fixed task order), computes the sorted rates, the constant count, the minutes per
// task, the disagreement between runs and the variance of the run totals against luck, simulates the five fixed bar sets against both shapes of the
// active, and writes <stepsDir>/<step>/calibration.json (mode 0600, the canonical format) plus one F3 event. The definitions are the hand script
// of step 14's (S14-R6): a rate is the share of runs that solved a task, sorted ascending (no id leaves this module); minutes per task is the sum of
// the engineer seconds / 60 / (runs x tasks). Anti-gaming: nothing here names a task id or a per-task result; only sorted rates and aggregates.

import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { runnerPaths } from '../config.ts';
import { BAR_SETS, barSetIndex, calibrationTable, chooseIndex, parseCalibration, SEQUENTIAL } from '../calibrate.ts';
import type { Calibration, ShapeRows } from '../calibrate.ts';
import { checkPins } from './rules.ts';
import { scrubSummary, stepScrubber } from './scrub.ts';

/** where the tree is that the pins are checked against, and where the steps' own directories are (tests pass temp dirs; command.ts passes neither) */
export type F3Deps = { root?: string; stepsDir?: string };

/** the installed tree: this file is <root>/evolve/runner/steps/f3-calibrate.ts (the same place command.ts computes its root from) */
const installedRoot = (): string => fileURLToPath(new URL('../../..', import.meta.url));

export type TrainRun = { purpose: string; strategyVersion: number; engineerSeconds: number; solved: number[] };
export type Disagreement = { same: number; samePairs: number; cross: number; crossPairs: number; luck: number };
export type Variance = { observed: number; luck: number };

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length);

/**
 * The calibration of the first `n` runs on `base`, and the figures that go with it (all invariant under a permutation of the task columns).
 * Disagreement is the mean share of tasks on which a pair of runs differs (same-strategy pairs: equal strategy version); luck is the mean over tasks
 * of 2p(1-p); the variance is the population variance of the run totals against the sum of p(1-p). A mean over no pair is 0 (its pair count says so).
 * Throws a fixed text when there are fewer than `n` runs, no task, or runs of different widths.
 */
export function calibrationFrom(runs: TrainRun[], base: string, n: number):
  { cal: Calibration; constant: number; disagreement: Disagreement; variance: Variance } {
  if (!Number.isInteger(n) || n < 2) throw new Error('calibration: n is not an integer >= 2');
  if (runs.length < n) throw new Error('calibration: fewer runs than n');
  const use = runs.slice(0, n);
  const tasks = use[0]!.solved.length;
  if (tasks < 1 || use.some((r) => r.solved.length !== tasks)) throw new Error('calibration: the runs do not share one task list');
  const rates: number[] = [];
  for (let t = 0; t < tasks; t++) rates.push(use.reduce((s, r) => s + r.solved[t]!, 0) / n);
  rates.sort((a, b) => a - b);
  const seconds = use.reduce((s, r) => s + r.engineerSeconds, 0);
  const minutesPerTask = seconds / (n * tasks) / 60;
  const constant = rates.filter((x) => x === 0 || x === 1).length;
  const same: number[] = [], cross: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let d = 0;
      for (let t = 0; t < tasks; t++) if (use[i]!.solved[t] !== use[j]!.solved[t]) d++;
      (use[i]!.strategyVersion === use[j]!.strategyVersion ? same : cross).push(d / tasks);
    }
  }
  const totals = use.map((r) => r.solved.reduce((s, v) => s + v, 0));
  const m = mean(totals);
  return {
    cal: { benchBase: base, runs: n, rates, minutesPerTask },
    constant,
    disagreement: { same: mean(same), samePairs: same.length, cross: mean(cross), crossPairs: cross.length, luck: mean(rates.map((x) => 2 * x * (1 - x))) },
    variance: { observed: mean(totals.map((x) => (x - m) ** 2)), luck: rates.reduce((s, x) => s + x * (1 - x), 0) },
  };
}

/** the canonical bytes of a calibration file: the four keys in this order, no runsPerRate, one trailing newline */
export function calibrationText(cal: Calibration): string {
  return `${JSON.stringify({ benchBase: cal.benchBase, runs: cal.runs, rates: cal.rates, minutesPerTask: cal.minutesPerTask })}\n`;
}

const USAGE = 'usage: axion-evolve step run F3 --base <40 hex> --n <8 to 32>';
const N_MIN = 8, N_MAX = 32;

/** `--base <40 hex> --n <8..32>`, each once; null on anything else */
function parseArgs(args: string[]): { base: string; n: number } | null {
  const o: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i];
    if (k !== '--base' && k !== '--n') return null;
    if (k.slice(2) in o || args[i + 1] === undefined) return null;
    o[k.slice(2)] = args[i + 1]!;
  }
  if (o.base === undefined || o.n === undefined || !/^[0-9a-f]{40}$/.test(o.base) || !/^\d{1,2}$/.test(o.n)) return null;
  const n = Number(o.n);
  return n >= N_MIN && n <= N_MAX ? { base: o.base, n } : null;
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const SHAPES = ['aa', 'rejudged'] as const;
const SHAPE_TEXT = { aa: 'active A/A', rejudged: 'active re-judged' } as const;
const CHILD_ROWS = ['-0.15 per task', 'the same', '+0.15 per task', '+0.30 per task'] as const;

/** `deps` is the optional trailing parameter tests use for a temp tree and steps directory; command.ts calls with four arguments */
export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void, deps: F3Deps = {}): Promise<number> {
  const a = parseArgs(args);
  if (a === null) { err(`axion-evolve step run F3: bad arguments (--base 40 hex, --n ${N_MIN} to ${N_MAX}, each once)`); err(USAGE); return 2; }
  const root = deps.root ?? installedRoot();
  const stepsDir = deps.stepsDir ?? join(runnerPaths().root, 'steps');
  const s = await fx.missions.stepState();
  if (!s.step) { err('axion-evolve step run F3: refused: there is no step'); return 1; }
  const number = s.step.number;
  const scrub = stepScrubber(root, stepsDir);
  const event = async (summary: Record<string, unknown>, textMd: string | null): Promise<boolean> => {
    const checked = scrubSummary(summary, scrub);
    if (checked === null) throw new Error('the F3 event summary is not valid');
    return (await fx.missions.stepEvent({ number, fn: 'F3', actor: 'runner', summary: checked, textMd: textMd === null ? null : scrub(textMd) })).ok;
  };
  const refuse = async (reason: string, extra: Record<string, number> = {}): Promise<number> => {
    const stored = await event({ refused: true, reason, ...extra }, null);
    err(`axion-evolve step run F3: refused: ${reason}${stored ? '' : ' (the event was not stored)'}`);
    return 1;
  };
  if (s.step.state !== 'frozen' || !s.rules) return refuse('the step is not frozen');
  // the binding function runs only against the code that was frozen (S15-R2)
  const bad = checkPins(s.rules.codePins, root);
  if (bad.length > 0) return refuse('the code pins differ from the frozen ones', { pinsDiffer: bad.length });
  const runs = await fx.missions.stepTrainRuns({ base: a.base, n: a.n });
  if (runs.length < a.n) return refuse('fewer complete train runs than n', { runs: runs.length, wanted: a.n });

  const r = calibrationFrom(runs, a.base, a.n);
  const text = calibrationText(r.cal);
  parseCalibration(JSON.parse(text)); // the file must read back as a calibration
  // all five fixed sets against both shapes; `chooseIndex` over the full list is what `chooseBars` computes (which stops at the first set meeting every bound)
  const tables: ShapeRows[] = BAR_SETS.map((bars) => ({
    aa: calibrationTable(r.cal, { bars, active: 'aa' }), rejudged: calibrationTable(r.cal, { bars, active: 'rejudged' }),
  }));
  const chosen = chooseIndex(tables);
  const installed = barSetIndex(SEQUENTIAL);

  const dir = join(stepsDir, String(number));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'calibration.json');
  // S16-R10 item 6: the new bytes go to a temporary name; calibration.json (an earlier candidate) is replaced only once the event is stored
  const tmp = `${file}.tmp`;
  await writeFile(tmp, text, { mode: 0o600 });
  await chmod(tmp, 0o600);

  // S16-R10 item 5: the mid band is the frozen rules' select band (both bounds inclusive), not a constant of this file
  const band = s.rules.rules.select;
  const summary: Record<string, unknown> = {
    runs: a.n, constant: r.constant, minutesPerTask: r.cal.minutesPerTask,
    disagreementSame: r.disagreement.same, disagreementSamePairs: r.disagreement.samePairs,
    disagreementCross: r.disagreement.cross, disagreementCrossPairs: r.disagreement.crossPairs, disagreementLuck: r.disagreement.luck,
    varianceObserved: r.variance.observed, varianceLuck: r.variance.luck,
    always: r.cal.rates.filter((x) => x === 1).length, never: r.cal.rates.filter((x) => x === 0).length,
    mid: r.cal.rates.filter((x) => x >= band.pickLow && x <= band.pickHigh).length,
    other: r.cal.rates.filter((x) => x !== 0 && x !== 1 && !(x >= band.pickLow && x <= band.pickHigh)).length,
    binding: a.n === s.rules.rules.calibration.trainRuns,
    chooserIndex: chosen.index, installedIndex: installed, failed: chosen.failed.length,
  };
  const lines: string[] = [
    `Calibration on bench base ${a.base.slice(0, 12)}: ${r.cal.rates.length} train tasks, ${a.n} runs, ${r.constant} constant, ${r.cal.minutesPerTask.toFixed(3)} engineer-minutes per task.`,
    '',
    `Disagreement between two runs: same strategy ${pct(r.disagreement.same)} over ${r.disagreement.samePairs} pairs; cross strategy ${pct(r.disagreement.cross)} over ${r.disagreement.crossPairs} pairs; luck only ${pct(r.disagreement.luck)}.`,
    `Run totals: observed variance ${r.variance.observed.toFixed(2)}, luck only ${r.variance.luck.toFixed(2)}.`,
    '',
    '| set | shape | -0.15 | the same | +0.15 | +0.30 | the same trains (minutes) |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  BAR_SETS.forEach((_, i) => {
    for (const shape of SHAPES) {
      const rows = CHILD_ROWS.map((name) => tables[i]![shape].find((x) => x.child === name)!);
      const same = rows[1]!;
      // key set<A..E>_<shape>: the pass shares of -0.15, the same, +0.15 and +0.30, then the same's train minutes
      summary[`set${'ABCDE'[i]}_${shape}`] = [...rows.map((x) => x.pass), same.trainMinutes];
      lines.push(`| (${'abcde'[i]}) | ${SHAPE_TEXT[shape]} | ${rows.map((x) => pct(x.pass)).join(' | ')} | ${same.trainMinutes.toFixed(1)} |`);
    }
  });
  lines.push('', `Chosen: set (${'abcde'[chosen.index]}); installed: set (${'abcde'[installed]}).`);
  lines.push(chosen.failed.length === 0 ? 'Every bound is met.' : `Bounds not met (${chosen.failed.length}):`, ...chosen.failed.map((f) => `- ${f}`));
  // no candidate file without its event, and no earlier candidate lost to a failed run: only the temporary file is removed on a failure
  let stored = false;
  try {
    stored = await event(summary, lines.join('\n'));
    if (stored) await rename(tmp, file);
  } finally { if (!stored) await rm(tmp, { force: true }); }
  if (!stored) { err('axion-evolve step run F3: the event was refused'); return 1; }
  out(`axion-evolve step run F3: step ${number}: ${a.n} runs, ${r.constant} constant tasks, chooser picks set (${'abcde'[chosen.index]}), ${chosen.failed.length} bounds not met; wrote calibration.json (mode 0600)`);
  return 0;
}
