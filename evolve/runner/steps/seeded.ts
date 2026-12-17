// The seeded order the bench builders and the select step share. A leaf module: it imports nothing. It lives in the runner (go-live 1 fix,
// 2026-12-15) because the app and checks images never hold evolve/bench (.dockerignore), and select.ts reaches the server's tests and type
// check through loop.ts → screen.ts; evolve/bench/seeded.ts re-exports it, so the bench builders keep the same order.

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
