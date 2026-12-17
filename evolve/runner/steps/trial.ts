// Evolution step 16 (S16-R4): the trial root is the runner's job. /var/lib/axion-trial/<n> (from the step number alone, mode 700) holds a bare
// `--no-local` clone of the live repo.git. The clone goes to a temporary name first; the live info/attributes (the only file install.sh writes for a
// Guard repository besides repo.git itself; step 15's first build failed without it) is copied in, and only then is it renamed to repo.git. So a
// killed clone is never taken for a finished one: a repo.git without info/attributes is not one of ours and is replaced. The root is removed after the
// step ends. Git runs through the injectable Proc (argument arrays, no shell). Nothing here writes to the live repository.

import { randomBytes } from 'node:crypto';
import { chmod, copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Proc } from '../effects.ts';

/** where the trial roots live; a test passes its own */
export const TRIAL_BASE = '/var/lib/axion-trial';
const ATTRIBUTES = join('info', 'attributes');
const TMP_PREFIX = 'repo.git.tmp-';
/** a clone of the live repository may take a while */
const CLONE_MS = 30 * 60_000;

const isStep = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= 9999;
const exists = async (p: string): Promise<boolean> => { try { await stat(p); return true; } catch { return false; } };

/**
 * Makes sure `<base>/<n>/repo.git` is a finished trial clone of `liveRepo`: 'ok' when it already has info/attributes (nothing is done), else a fresh
 * clone (temporary name, attributes copied, rename; a leftover temporary or an unfinished repo.git is removed first). 'failed' on any problem, with the
 * temporary removed; never throws.
 */
export async function ensureTrialRoot(p: Proc, n: number, liveRepo: string, base: string = TRIAL_BASE): Promise<'ok' | 'failed'> {
  if (!isStep(n)) return 'failed';
  const root = join(base, String(n));
  const repo = join(root, 'repo.git');
  let tmp: string | null = null;
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await chmod(root, 0o700);
    if (await exists(join(repo, ATTRIBUTES))) return 'ok';
    for (const e of await readdir(root)) if (e.startsWith(TMP_PREFIX)) await rm(join(root, e), { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
    tmp = join(root, `${TMP_PREFIX}${randomBytes(6).toString('hex')}`);
    const r = await p('git', ['clone', '--bare', '--no-local', liveRepo, tmp], { timeoutMs: CLONE_MS });
    if (r.code !== 0) throw new Error('the clone failed');
    await mkdir(join(tmp, 'info'), { recursive: true });
    await copyFile(join(liveRepo, ATTRIBUTES), join(tmp, ATTRIBUTES));
    await rename(tmp, repo);
    tmp = null;
    return 'ok';
  } catch {
    if (tmp !== null) { try { await rm(tmp, { recursive: true, force: true }); } catch { /* the next call removes it */ } }
    return 'failed';
  }
}

/** removes `<base>/<n>` (the step's trial root) and everything in it; a missing one is fine; throws on a number that is not 1..9999 */
export async function removeTrialRoot(n: number, base: string = TRIAL_BASE): Promise<void> {
  if (!isStep(n)) throw new Error('removeTrialRoot: not a step number');
  await rm(join(base, String(n)), { recursive: true, force: true });
}
