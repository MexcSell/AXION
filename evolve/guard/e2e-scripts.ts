// Which browser scripts (web/scripts/*.mjs, run by web/scripts/api-e2e.sh) the checks of one candidate run (G1). Pure; no I/O.
// The set, in this order, without duplicates (the first occurrence wins):
//   1. api-auth-flow.mjs (always, as before G1);
//   2. the regression list: the Guard's INSTALLED evolve/e2e-scripts.txt (cfg.e2eScriptsFile), never the candidate's copy
//      (same rule as protected.txt), in file order;
//   3. every web/scripts/*.mjs the candidate adds or modifies relative to the live commit, from the deploy's own diff
//      (`git diff --name-status -z -M <live> <sha>`, effects-git.ts), sorted. Deleted files are left out; a rename counts
//      with its new name only (its old name is gone). Only direct children of web/scripts/ are scripts.
// Every name must match E2E_SCRIPT_NAME_RE before it reaches a command line (no path separator, no space: api-e2e.sh runs
// an argument containing a space as a shell command). A changed script with any other name fails the candidate (it is not
// skipped: a test the Guard cannot run must not pass silently); a bad line in the installed list is a configuration error.
// The set reaches the checks container as AXION_E2E_SCRIPTS (space-separated). run-checks.sh fails the checks when a name
// in it is missing from the candidate's tree (a regression script cannot be dropped by deleting it), with one exception
// (G1 fix round, I1): a deploy that carries the owner's approval of this commit on this base drops every listed script
// the diff deletes or renames away (e.g. a thumbs-down revert of the change that added it). The deletion is a protected
// hit (modify:web/scripts/**), so it never happens without that approval; the checks detail names each dropped script.

import type { Change } from './deploy.ts';

/** no path separator, no space, not starting with `.` (`..mjs` would make run-checks.sh log into /out/e2e/. itself); the same rule
 * as run-checks.sh (pinned by e2e-scripts.test.ts) */
export const E2E_SCRIPT_NAME_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.mjs$/;
/** always run first: the script run-checks.sh ran on its own before G1 (its default when AXION_E2E_SCRIPTS is unset) */
export const ALWAYS_E2E = 'api-auth-flow.mjs';
const SCRIPTS_DIR = 'web/scripts/';

/** The installed regression list: one script name per line; blank lines and `#` comments are ignored. Throws on a bad name. */
export function parseE2eList(text: string): string[] {
  const names: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    if (!E2E_SCRIPT_NAME_RE.test(line)) {
      throw new Error(`e2e-scripts.txt line ${i + 1}: ${JSON.stringify(line)} is not a script name (${E2E_SCRIPT_NAME_RE.source})`);
    }
    if (!names.includes(line)) names.push(line);
  });
  return names;
}

/**
 * The browser scripts a candidate adds or modifies (every status except D; for a rename or copy its new path), sorted, and
 * the changed paths under web/scripts/ that look like scripts but whose name may not reach a command line (`bad`).
 */
export function changedE2eScripts(changes: Change[]): { scripts: string[]; bad: string[] } {
  const scripts = new Set<string>();
  const bad = new Set<string>();
  for (const c of changes) {
    if (c.status === 'D' || typeof c.path !== 'string' || !c.path.startsWith(SCRIPTS_DIR)) continue;
    const name = c.path.slice(SCRIPTS_DIR.length);
    if (name.includes('/') || !name.endsWith('.mjs')) continue; // a helper in a subdirectory, or not a script at all
    if (E2E_SCRIPT_NAME_RE.test(name)) scripts.add(name);
    else bad.add(c.path);
  }
  return { scripts: [...scripts].sort(), bad: [...bad].sort() };
}

/** The listed scripts the diff deletes, or renames/moves away (old path web/scripts/<name>, a different new path). */
export function removedE2eScripts(regression: string[], changes: Change[]): string[] {
  const gone = new Set<string>();
  for (const c of changes) {
    const old = c.status === 'D' ? c.path : c.status === 'R' && c.oldPath !== undefined && c.oldPath !== c.path ? c.oldPath : undefined;
    if (typeof old === 'string' && old.startsWith(SCRIPTS_DIR)) gone.add(old.slice(SCRIPTS_DIR.length));
  }
  return regression.filter((r) => gone.has(r));
}

/**
 * The deduplicated, ordered set for one candidate (see the header) and, with `approved` (the owner's approval of this commit
 * on this base), the listed scripts dropped because the diff removes them. Throws when a changed script's name is refused.
 */
export function selectE2eScripts(regression: string[], changes: Change[], opts: { approved?: boolean } = {}): { scripts: string[]; dropped: string[] } {
  for (const r of regression) {
    if (!E2E_SCRIPT_NAME_RE.test(r)) throw new Error(`regression list: ${JSON.stringify(r)} is not a script name (${E2E_SCRIPT_NAME_RE.source})`);
  }
  const { scripts, bad } = changedE2eScripts(changes);
  if (bad.length > 0) {
    throw new Error(`browser script name refused: ${bad.map((p) => JSON.stringify(p)).join(', ')} (a web/scripts/*.mjs name must match `
      + `${E2E_SCRIPT_NAME_RE.source}); rename it so the Guard can run it`);
  }
  const dropped = opts.approved === true ? removedE2eScripts(regression, changes) : [];
  const out: string[] = [];
  for (const s of [ALWAYS_E2E, ...regression.filter((r) => !dropped.includes(r)), ...scripts]) if (!out.includes(s)) out.push(s);
  return { scripts: out, dropped };
}
