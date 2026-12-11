// The seeded order the bench builders and the select step share. A leaf module: it imports nothing from the runner (steps/select.ts
// imports it, and build-tasks.ts imports the runner's bench.ts, so select.ts importing build-tasks.ts closed an import cycle).

export const SPLIT_SEED = 0x5eed4;

/** a seeded PRNG (mulberry32): the split is the same on every build of the same task ids */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** the tasks in the seeded Fisher–Yates order of their ids (sorted first, so the same tasks give the same order whatever order they arrive in) */
export function seededOrder<T extends { id: string }>(xs: T[], seed = SPLIT_SEED): T[] {
  const byId = new Map(xs.map((t) => [t.id, t]));
  const order = [...byId.keys()].sort();
  const rnd = prng(seed);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order.map((id) => byId.get(id)!);
}
