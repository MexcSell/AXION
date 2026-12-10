// Evolution step 15, F5 (S15-R7), the go-live preparation: a stub until its task fills it in (a later task replaces the body and keeps this signature; command.ts is the only importer).

import type { RunnerEffects } from '../loop.ts';

export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  void fx; void args; void out;
  err('not built');
  return 2;
}
