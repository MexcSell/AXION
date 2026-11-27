// Evolution step 3: anti-churn. Pure. Every change the Guard rejected for its own fault, rolled back, or that was reverted is
// an entry of <root>/churn.jsonl (append-only, never trimmed, mode 600; effects.ts):
//   - the same patch (`git patch-id --stable` of the engineer's diff) is never handed to the Guard again (loop.ts);
//   - an area (a directory, at most 4 segments deep) with two different rolled-back or reverted commits is blocked for ideas.
// Entries are never written for `once --inject-failure` runs (the injected failures block nothing).

import type { ClassifyInput } from '../guard/classify.ts';

export type ChurnKind = 'rejected' | 'rolled_back' | 'reverted';
export type ChurnEntry = { at: string; kind: ChurnKind; mission: string; commit: string; patchId: string; areas: string[] };

/**
 * The Guard steps whose rejection is the change's own fault. A rejection at another step (lock, classify, base, backup, migrate,
 * drain) is a host or base fault: M-137 was rejected at backup.
 */
export const CHURN_STEPS = ['build', 'checks', 'boot', 'start', 'smoke'] as const;

export function churnKind(outcome: string, failedStep?: string): ChurnKind | null {
  if (outcome === 'rolled_back') return 'rolled_back';
  if (outcome === 'reverted') return 'reverted';
  if (outcome === 'rejected' && failedStep !== undefined && (CHURN_STEPS as readonly string[]).includes(failedStep)) return 'rejected';
  return null;
}

const dirOf = (p: string) => {
  const segs = p.split('/');
  segs.pop();
  return segs.length === 0 ? '.' : segs.slice(0, 4).join('/');
};

/** the directories a change touches: for each path (and oldPath) its dirname cut to 4 segments (`.` for a root file); unique, sorted */
export function areasOf(files: ClassifyInput[]): string[] {
  const out = new Set<string>();
  for (const f of files) for (const p of [f.path, f.oldPath]) if (typeof p === 'string' && p !== '') out.add(dirOf(p));
  return [...out].sort();
}

/** the newest entry with this patch id, or null (an empty id never matches) */
export function blockedPatch(entries: ChurnEntry[], patchId: string): ChurnEntry | null {
  if (!patchId) return null;
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].patchId === patchId) return entries[i];
  return null;
}

/** the directories with at least two distinct commits that were rolled back or reverted (rejections never block an area); sorted */
export function blockedAreas(entries: ChurnEntry[]): string[] {
  const commits = new Map<string, Set<string>>();
  for (const e of entries) {
    if (e.kind !== 'rolled_back' && e.kind !== 'reverted') continue;
    for (const a of e.areas) {
      const s = commits.get(a) ?? new Set<string>();
      s.add(e.commit);
      commits.set(a, s);
    }
  }
  return [...commits].filter(([, s]) => s.size >= 2).map(([a]) => a).sort();
}

/** an idea area entry as a repo directory or file: leading `./` and `/`, trailing `/**`, `/*`, `/` stripped; '' = the repo root */
function normalArea(raw: string): string {
  let a = raw.trim();
  for (let prev = ''; prev !== a;) {
    prev = a;
    a = a.replace(/^(?:\.\/|\/)+/, '').replace(/\/\*\*$/, '').replace(/\/\*$/, '').replace(/\/+$/, '');
  }
  return a === '.' || a === '*' || a === '**' ? '' : a;
}

/**
 * The blocked directory an idea's area overlaps, or null. An area entry `a` (normalArea) overlaps a blocked directory `d` when
 * it is `d`, inside `d`, or a parent of `d`; a sibling (`web/src/ab` vs `web/src/a`) does not. M4 (Task 5 review): a whole-repo
 * entry (`**`, `*`, `.`, `/`, `./`, empty) is the repo root, the parent of every directory, so it overlaps every blocked one.
 * The mission CLI's isCanonicalArea (and parseIdeas) refuse such entries anyway; this keeps the check fail-closed on its own.
 */
export function areaBlocked(entries: ChurnEntry[], area: string[]): string | null {
  const blocked = blockedAreas(entries);
  for (const raw of area) {
    const a = normalArea(raw);
    const d = blocked.find((x) => a === '' || a === x || a.startsWith(`${x}/`) || x.startsWith(`${a}/`));
    if (d !== undefined) return d;
  }
  return null;
}
