// Evolution step 15, F6 (S15-R8), the release writing. From a step's facts (aggregates only) it writes the dated VERSION.md section, the next
// Unreleased section, the README version line, the GitHub release notes and the commands to paste, into <stepsDir>/<n>/release/ (dir 700, files 600),
// scrubbed with the step scrubber, and records one F6 event. The runner holds no GitHub credentials: the commands are only ever text (the tag command's
// <sha> stays a placeholder for the controller). `--fixture <file>` reads the facts from a file (step 14's, committed) and writes no event: that step
// is not in the live tables (no backfill). Live, the facts come from flags, the step's number and title from `step-state`, and the change counts from
// outcomes.jsonl since `--since` (by default the step's first event, step-events firstAt). Anti-gaming: no id, task text or per-task number is read or written here.

import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { runnerPaths } from '../config.ts';
import { STEP_NUMBER_BOUNDS, STEP_TEXT_BOUNDS } from '../stepcli.ts';
import { redactSecrets } from '../gates.ts';
import { scrubSummary, stepScrubber } from './scrub.ts';

export type ReleaseFacts = { version: string; next: string; date: string; step: number; title: string; checksPassed: number; checksTotal: number;
  failed: string[]; items: string[]; changes: { total: number; kept: number } };

export const F6_USAGE = 'usage: axion-evolve step run F6 --fixture <file>\n'
  + '       axion-evolve step run F6 --version <v> --next <v> --checks <passed>/<total> [--since <ISO time>] [--date <YYYY-MM-DD>] [--failed <text>]... [--item <text>]...';
export const F6_FACTS_INVALID = 'the release facts are not valid';

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const word = (n: number): string => WORDS[n] ?? String(n);
const cap = (s: string): string => (s === '' ? s : s[0].toUpperCase() + s.slice(1));
const sentence = (s: string): string => { const t = s.trim(); return /[.!?]$/.test(t) ? t : `${t}.`; };
/** a real calendar date (the round trip through UTC refuses 2026-99-99 and 2026-02-30) */
const realDate = (d: string): boolean => { const t = Date.parse(`${d}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d; };
const parts = (v: string): number[] => v.split('.').map(Number);
/** whether version `a` is greater than `b` (MAJOR.MINOR.PATCH, numerically) */
const greater = (a: string, b: string): boolean => { const x = parts(a), y = parts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const isInt = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi;
const oneLine = (s: unknown, max: number): s is string => typeof s === 'string' && s.trim() !== '' && s.length <= max && !/[\p{Cc}]/u.test(s);

/** a facts object checked field by field (a fixed text on failure, never the value); null for a wrong shape */
export function parseReleaseFacts(x: unknown): ReleaseFacts | null {
  if (Object.prototype.toString.call(x) !== '[object Object]') return null;
  const o = x as Record<string, unknown>;
  const c = o.changes as Record<string, unknown> | null;
  if (typeof o.version !== 'string' || !VERSION.test(o.version) || typeof o.next !== 'string' || !VERSION.test(o.next) || typeof o.date !== 'string' || !DATE.test(o.date) || !realDate(o.date) || !greater(o.next, o.version)) return null;
  if (!isInt(o.step, STEP_NUMBER_BOUNDS.min, STEP_NUMBER_BOUNDS.max) || !oneLine(o.title, STEP_TEXT_BOUNDS.title)) return null;
  if (!isInt(o.checksTotal, 1, 99) || !isInt(o.checksPassed, 0, o.checksTotal)) return null;
  if (!Array.isArray(o.failed) || o.failed.length > 20 || !o.failed.every((s) => oneLine(s, 600))) return null;
  if (o.failed.length > 0 && o.checksPassed === o.checksTotal) return null; // every check passing and a failed check named contradict
  if (!Array.isArray(o.items) || o.items.length > 30 || !o.items.every((s) => oneLine(s, 1200))) return null;
  if (Object.prototype.toString.call(c) !== '[object Object]' || !isInt(c!.total, 0, 1_000_000) || !isInt(c!.kept, 0, c!.total as number)) return null;
  return { version: o.version, next: o.next, date: o.date, step: o.step, title: o.title, checksPassed: o.checksPassed, checksTotal: o.checksTotal,
    failed: o.failed as string[], items: o.items as string[], changes: { total: c!.total as number, kept: c!.kept as number } };
}

/** the texts of a release; <notes> in the last command stands for the notes file's path, <sha> for the commit the controller tags */
export function releaseTexts(f: ReleaseFacts): { versionSection: string; unreleased: string; readmeLine: string; notes: string; commands: string[] } {
  const v = f.version;
  const checks = f.checksPassed === f.checksTotal
    ? `${f.checksTotal === 8 ? 'All eight' : `All ${word(f.checksTotal)}`} exit checks pass.`
    : `${cap(word(f.checksPassed))} of the ${word(f.checksTotal)} exit checks pass.`;
  const failed = f.failed.map(sentence).join(' ');
  const lead = `**Evolution step ${f.step}: ${f.title}.** ${[checks, failed].filter(Boolean).join(' ')}`;
  const { total, kept } = f.changes;
  const change = total === 0
    ? 'No agent changes went live since the previous release.'
    : `**Runner-built improvements** since the previous release: ${total} change${total === 1 ? '' : 's'}, ${kept === total ? (total === 1 ? 'measured as kept' : 'all measured as kept') : `${kept} measured as kept`} after ${total === 1 ? 'it' : 'they'} went live.`;
  const bullets = [...f.items, change].map((s) => `- ${s}`).join('\n');
  const report = `Report: \`web/docs/evolve/step${f.step}-report.md\`.`;
  const versionSection = `## ${v} (${f.date})\n\n${lead} ${report}\n\n${bullets}\n`;
  const unreleased = `## Unreleased (${f.next})\n\n**Evolution step ${f.step + 1}.** Not started.\n`;
  const readmeLine = `**Version:** ${v} (${f.date}); ${f.next} in progress.`;
  const notes = `**AXION ${v} (${f.date}), evolution step ${f.step}: ${f.title}.**\n\n${[checks, failed].filter(Boolean).join(' ')} ${report}\n\n${bullets}\n\nThe full release history is in VERSION.md.\n`;
  // the title is free text from the step table: nothing that a shell reads inside double quotes survives in a command
  const safe = f.title.replace(/["$`\\!<>\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
  const commands = [
    'git push origin main',
    `git tag -a release_${v} -m "AXION ${v}: evolution step ${f.step} (${safe})" <sha>`,
    `git push origin release_${v}`,
    `gh release create release_${v} --repo MexcSell/AXION --title "AXION ${v} — Evolution step ${f.step}: ${safe}" --notes-file <notes>`,
  ];
  return { versionSection, unreleased, readmeLine, notes, commands };
}

/** where the tree is (the scrubber's committed sets) and where the steps' directories are; tests pass temp dirs */
export type F6Deps = { root?: string; stepsDir?: string };
const installedRoot = (): string => fileURLToPath(new URL('../../..', import.meta.url));

/** `--key value` pairs; `--failed` and `--item` may repeat, every other key once; null on anything else */
function parseFlags(args: string[]): { once: Record<string, string>; failed: string[]; items: string[] } | null {
  const once: Record<string, string> = {}, failed: string[] = [], items: string[] = [];
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i], v = args[i + 1];
    if (!k?.startsWith('--') || v === undefined) return null;
    const key = k.slice(2);
    if (key === 'failed') failed.push(v);
    else if (key === 'item') items.push(v);
    else if (['fixture', 'version', 'next', 'checks', 'since', 'date'].includes(key) && !(key in once)) once[key] = v;
    else return null;
  }
  return { once, failed, items };
}

const mode = async (path: string, m: number): Promise<void> => { await chmod(path, m); };

export async function runWith(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void, deps: F6Deps = {}): Promise<number> {
  const usage = (why: string): number => { err(`axion-evolve step run F6: ${why}`); err(F6_USAGE); return 2; };
  const root = deps.root ?? installedRoot();
  const stepsDir = deps.stepsDir ?? join(runnerPaths().root, 'steps');
  const p = parseFlags(args);
  if (!p) return usage('the arguments are not valid');
  const fixture = p.once.fixture !== undefined;
  let facts: ReleaseFacts | null;
  if (fixture) {
    if (Object.keys(p.once).length !== 1 || p.failed.length || p.items.length) return usage('--fixture stands alone');
    let raw: unknown;
    try { raw = JSON.parse(await readFile(p.once.fixture, 'utf8')); } catch { return usage('the fixture cannot be read or is not JSON'); }
    facts = parseReleaseFacts(raw);
    if (!facts) { err(`axion-evolve step run F6: ${F6_FACTS_INVALID}`); return 1; }
  } else {
    const { version, next, checks, since } = p.once;
    const m = /^(\d{1,2})\/(\d{1,2})$/.exec(checks ?? '');
    let sinceMs = since === undefined ? NaN : Date.parse(since);
    if (!version || !next || !m || (since !== undefined && Number.isNaN(sinceMs))) return usage('--version, --next and --checks are needed (and --since, when given, is a time)');
    const failedN = p.failed.length;
    if (Number(m[1]) > Number(m[2]) || Number(m[2]) < 1) return usage('--checks is passed/total with passed at most total');
    if (Number(m[1]) === Number(m[2]) && failedN > 0) return usage('--failed is refused when every check passes');
    if (!VERSION.test(version) || !VERSION.test(next) || !greater(next, version)) return usage('--version and --next are MAJOR.MINOR.PATCH and --next is greater');
    if (p.once.date !== undefined && !(DATE.test(p.once.date) && realDate(p.once.date))) return usage('--date is a real date, YYYY-MM-DD');
    if ((await fx.missions.config()).steps !== true) { err('axion-evolve step run F6: the live image has no step commands yet (its config does not report steps); nothing changed'); return 1; }
    const st = (await fx.missions.stepState()).step;
    if (!st) { err('axion-evolve step run F6: no step is a draft or frozen'); return 1; }
    // without --since: from the step's first event (step-events firstAt; the flag overrides it)
    if (since === undefined) {
      let first: string | null;
      try { first = (await fx.missions.stepEvents({ number: st.number })).firstAt; } catch { err('axion-evolve step run F6: refused: the step\'s first event cannot be read: pass --since'); return 1; }
      if (first === null) { err('axion-evolve step run F6: refused: the step has no event yet: pass --since'); return 1; }
      sinceMs = Date.parse(first);
    }
    // the step's changes: the outcome check's records of live changes since the step's first event (a demo or an injected record is no change)
    const recs = (await fx.readOutcomes()).filter((r) => r.kind === 'change' && r.demo === undefined && r.injected !== true && r.uncounted !== true && Date.parse(r.at) >= sinceMs);
    facts = parseReleaseFacts({ version, next, date: p.once.date ?? new Date(fx.now()).toISOString().slice(0, 10), step: st.number, title: st.title,
      checksPassed: Number(m[1]), checksTotal: Number(m[2]), failed: p.failed, items: p.items, changes: { total: recs.length, kept: recs.filter((r) => r.verdict === 'kept').length } });
    if (!facts) { err(`axion-evolve step run F6: ${F6_FACTS_INVALID}`); return 1; }
  }
  // every text passes the step scrubber before it is written or stored (fail closed: a scrubber that cannot be built stops the function)
  const scrub = stepScrubber(root, stepsDir);
  // free text also passes the runner's secret redaction (the values of secrets/*.env), as every other text the runner stores does; secrets that cannot
  // be read (the read fails, or finds none: "empty = refuse to work") refuse the function before anything is written (the notes go to a public release)
  const secrets = await Promise.resolve().then(() => fx.secrets()).catch(() => [] as string[]);
  if (secrets.length === 0) { err('axion-evolve step run F6: refused: the secrets (secrets/*.env) cannot be read, so the texts cannot be redacted; nothing written'); return 1; }
  const clean = (x: string): string => scrub(redactSecrets(x, secrets));
  const t = releaseTexts({ ...facts, title: clean(facts.title), failed: facts.failed.map(clean), items: facts.items.map(clean) });
  const dir = join(stepsDir, String(facts.step), 'release');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await mode(join(stepsDir, String(facts.step)), 0o700);
  await mode(dir, 0o700);
  const notesPath = join(dir, 'notes.md');
  const files: [string, string][] = [
    ['versionSection.md', t.versionSection], ['unreleased.md', t.unreleased], ['readme-line.txt', `${t.readmeLine}\n`], ['notes.md', t.notes],
    ['commands.txt', `${t.commands.map((c) => c.replace(/ --notes-file <notes>$/, () => ` --notes-file ${notesPath}`)).join('\n')}\n`],
  ];
  for (const [name, text] of files) {
    const s = scrub(text);
    await writeFile(join(dir, name), s, { mode: 0o600 });
    await mode(join(dir, name), 0o600);
  }
  out(`axion-evolve step run F6: wrote ${files.length} files for ${facts.version} to ${dir}`);
  if (fixture) { out('axion-evolve step run F6: fixture run: no event recorded (the fixture\'s step is not in the live tables)'); return 0; }
  const summary = scrubSummary({ version: facts.version, checksPassed: facts.checksPassed, checksTotal: facts.checksTotal, changesTotal: facts.changes.total, changesKept: facts.changes.kept }, scrub);
  if (!summary) { err('axion-evolve step run F6: the event summary is not valid'); return 1; }
  const r = await fx.missions.stepEvent({ number: facts.step, fn: 'F6', actor: 'runner', summary, textMd: scrub(t.notes).slice(0, STEP_TEXT_BOUNDS.textMd) });
  if (!r.ok) { err(`axion-evolve step run F6: the event was refused (${r.refusal.error}); the files are written`); return 1; }
  out(`axion-evolve step run F6: F6 event recorded for step ${facts.step}`);
  return 0;
}

export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  return runWith(fx, args, out, err);
}
