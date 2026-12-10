// Evolution step 15, F6 (S15-R8), the release report: a stub until its task fills it in (a later task replaces the body and keeps this signature; command.ts is the only importer).

import type { RunnerEffects } from '../loop.ts';

export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  void fx; void args; void out;
  err('not built');
  return 2;
}
