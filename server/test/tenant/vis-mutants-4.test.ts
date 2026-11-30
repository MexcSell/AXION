import { vi } from 'vitest';
vi.mock('../../src/agents/seed.ts', async (orig) => { const real = await orig<typeof import('../../src/agents/seed.ts')>(); const m = await import('./seedmock.ts'); return { ...real, seedCompany: (c: any, t: string) => (t === 't-1' ? real.seedCompany(c, t) : m.seedPrefixedCompany(c, t)) }; });
import { visMutantSuite } from './vis-mutants-suite.ts';

// shard 4 of 4 of the seeded visibility leaks (vis-mutants-suite.ts)
visMutantSuite(4);
