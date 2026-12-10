// Evolution step 15 (S15-R9): the step scrubber. Every text a step function stores or shows (a design, an event's text, a summary string) passes it
// first. Its union is the runner's own (selfimprove.ts forbiddenUnion: every committed task set and reserve, so step 14's too) plus every task set,
// qualified file and reserve output in <stepsDir>/*/ (the uncommitted candidates of F2's build, S15-R9 I8). Fail closed: a task file that cannot
// be read or parsed stops the scrubber (a fixed text), it is never skipped. Anti-gaming: no text here quotes an id, a path or a file's content.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { forbiddenUnion, normalizeLines, scrubber } from '../selfimprove.ts';
import type { BenchTaskSet } from '../bench.ts';
import { checkStepSummary, STEP_SUMMARY_BOUNDS } from '../stepcli.ts';
import type { StepEventDto } from '../../../shared/contracts/src/evolve-steps.ts';

/** the one text a failure carries (a parse error can quote an id or the file's content) */
export const SCRUB_UNREADABLE = 'the step scrubber cannot read a task file (it stops rather than skip one)';

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);

/**
 * A task set as the scrubber needs it, read leniently (a candidate file of the build need not pass parseTaskSet): a list of tasks, or an object with
 * the lists `tasks`, `qualified` and `qualifying` (build-tasks' --qualified-out; every list that is present counts, not one of them); each task's id, missions (M-<n> only), judge and hidden test paths and check names; `skipped` missions and `dropTests`.
 */
function leniently(v: unknown): BenchTaskSet {
  const raw: unknown[] = Array.isArray(v) ? v : isRec(v) ? ['tasks', 'qualified', 'qualifying'].flatMap((k) => (Array.isArray(v[k]) ? (v[k] as unknown[]) : [])) : [];
  const o = isRec(v) ? v : {};
  const tasks = raw.filter(isRec).filter((t) => typeof t.id === 'string' && t.id.length >= 2).map((t) => ({
    id: t.id as string, missions: strs(t.missions).filter((m) => /^M-\d{1,9}$/.test(m)), request: '', revertPatch: '',
    judgeTests: strs(t.judgeTests), judgeFiles: {}, hiddenTests: strs(t.hiddenTests), split: 'train' as const, checkNames: strs(t.checkNames),
  }));
  const skipped = Array.isArray(o.skipped) ? o.skipped.filter(isRec).map((s) => ({ mission: String(s.mission), why: '' })) : [];
  return { benchBase: '', built: '', tasks, skipped, dropTests: strs(o.dropTests) };
}

/** every *.json file of a directory (one level), sorted */
function jsonFiles(dir: string): string[] {
  try { return readdirSync(dir).filter((n) => n.endsWith('.json')).sort().map((n) => join(dir, n)); } catch { return []; }
}

function readSet(file: string): BenchTaskSet {
  try { return leniently(JSON.parse(readFileSync(file, 'utf8'))); } catch { throw new Error(SCRUB_UNREADABLE); }
}

/**
 * The scrubber over everything a step must never name: the committed sets and reserves under `root`/evolve/bench (tasks.json, tasks-v<k>.json,
 * reserve.json, reserve-v<k>.json) and every .json file in each directory <stepsDir>/<n>/ (task sets, qualified files, reserve outputs; one level
 * deep inside the step's directory and its subdirectories). Built once from what is on disk now; build a new one per use.
 */
export function stepScrubber(root: string, stepsDir: string): (s: string) => string {
  const files: string[] = [];
  const bench = join(root, 'evolve', 'bench');
  for (const f of jsonFiles(bench)) if (/^(tasks|reserve)(-v\d+)?\.json$/.test(f.slice(bench.length + 1))) files.push(f);
  if (existsSync(stepsDir)) {
    let steps: string[] = [];
    try { steps = readdirSync(stepsDir).sort(); } catch { throw new Error(SCRUB_UNREADABLE); }
    for (const n of steps) {
      const d = join(stepsDir, n);
      let st;
      try { st = statSync(d); } catch { continue; }
      if (!st.isDirectory()) continue;
      files.push(...jsonFiles(d));
      let subs: string[] = [];
      try { subs = readdirSync(d).sort(); } catch { throw new Error(SCRUB_UNREADABLE); }
      for (const s of subs) {
        const sd = join(d, s);
        try { if (statSync(sd).isDirectory()) files.push(...jsonFiles(sd)); } catch { /* vanished: nothing to read */ }
      }
    }
  }
  const scrub = scrubber(forbiddenUnion(files.map(readSet)));
  // like cleanText (selfimprove.ts): zero-width, soft-hyphen and control characters removed and NFKC applied (a split or fullwidth id is whole only then), before and after the scrub
  return (s: string) => normalizeLines(scrub(normalizeLines(s)));
}

/**
 * An event summary with its strings scrubbed (and cut to the summary's string limit), an object or other non-aggregate value dropped, a key that
 * the scrubber would change dropped; null when the shape is wrong (not a plain object, too many keys, a bad key). The result passes the contract's check.
 */
export function scrubSummary(s: Record<string, unknown>, scrub: (x: string) => string): StepEventDto['summary'] | null {
  if (Object.prototype.toString.call(s) !== '[object Object]') return null;
  const L = STEP_SUMMARY_BOUNDS;
  const entries = Object.entries(s);
  if (entries.length > L.keys) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    if (k.length > L.key || !/^[A-Za-z][A-Za-z0-9_]*$/.test(k)) return null;
    if (scrub(k) !== k) continue;
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    else if (typeof v === 'string') out[k] = scrub(v).slice(0, L.string);
    else if (Array.isArray(v) && v.length <= L.array && v.every((n) => typeof n === 'number' && Number.isFinite(n))) out[k] = [...(v as number[])];
    // anything else (an object, a null, a mixed list) is no aggregate: dropped
  }
  try { return checkStepSummary(out); } catch { return null; }
}
