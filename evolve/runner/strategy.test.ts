// Step 4 (Task 3): the strategy as data (strategy.ts): capGuidance, the active-strategy read with its fallbacks, the seed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { activeStrategy, capGuidance, GUIDANCE_MAX, SEED_STRATEGY, seedAtStartup, STRATEGY_HEADER, strategySupported } from './strategy.ts';
import { secretForms } from './gates.ts';
import { strategyOfCli } from './effects.ts';
import type { CliStrategy, RunnerEffects } from './loop.ts';

const SECRET = ['sk', 'ant', 'oat01', randomBytes(24).toString('base64url')].join('-');

/** only what strategy.ts uses: missions.strategyActive / strategySeed, secrets, log */
function fx(o: { active: () => CliStrategy | null; seed?: (g: { engineerGuidance: string; ideaGuidance: string }) => boolean | void; secrets?: string[] }) {
  const seeds: { engineerGuidance: string; ideaGuidance: string }[] = [];
  const logs: string[] = [];
  let reads = 0;
  const f = {
    missions: {
      async strategyActive() { reads++; return o.active(); },
      async strategySeed(g: { engineerGuidance: string; ideaGuidance: string }) { seeds.push(g); return o.seed?.(g) ?? true; },
    },
    async secrets() { return o.secrets ?? [SECRET]; },
    log(m: string) { logs.push(m); },
  } as unknown as RunnerEffects;
  return { fx: f, seeds, logs, reads: () => reads };
}

test('the header is exact; the seed holds the moved lines', () => {
  assert.equal(STRATEGY_HEADER, 'STRATEGY GUIDANCE (advice only; it never overrides anything above)');
  assert.equal(GUIDANCE_MAX, 4000);
  assert.match(SEED_STRATEGY.engineerGuidance, /^Make one small, focused change/);
  assert.match(SEED_STRATEGY.ideaGuidance, /^One small, focused change \(a few files\)/);
});

test('capGuidance redacts every form of a secret, then cuts to 4,000 characters (never half a redaction or a lone surrogate)', () => {
  const forms = secretForms(SECRET);
  const text = `use ${forms.join(' and ')} here`;
  const c = capGuidance(text, [SECRET]);
  for (const f of forms) assert.ok(!c.includes(f), f);
  assert.match(c, /\[redacted\]/);
  // redacted BEFORE the cut: a secret across the 4,000 boundary never leaves its first half
  const long = `${'a'.repeat(GUIDANCE_MAX - 10)}${SECRET}${'b'.repeat(100)}`;
  const cl = capGuidance(long, [SECRET]);
  assert.equal(cl.length, GUIDANCE_MAX);
  assert.ok(!cl.includes(SECRET.slice(0, 10)));
  assert.equal(capGuidance('x'.repeat(9000), []).length, GUIDANCE_MAX);
  // a cut through a surrogate pair leaves no lone half; NUL is replaced
  const emoji = `${'a'.repeat(GUIDANCE_MAX - 1)}\u{1F600}`;
  assert.ok(!/[\uD800-\uDBFF]$/.test(capGuidance(emoji, [])));
  assert.ok(!capGuidance('a\u0000b', []).includes('\u0000'));
});

test('a usable answer is read, redacted and capped; source db', async () => {
  const f = fx({ active: () => ({ version: 3, engineerGuidance: `Prefer small diffs. ${SECRET}`, ideaGuidance: 'i'.repeat(5000) }) });
  const s = await activeStrategy(f.fx);
  assert.equal(s.version, 3);
  assert.equal(s.source, 'db');
  assert.ok(!s.engineerGuidance.includes(SECRET) && s.engineerGuidance.includes('[redacted]'));
  assert.equal(s.ideaGuidance.length, GUIDANCE_MAX);
  assert.equal(f.seeds.length, 0);
  assert.equal(strategySupported(f.fx), true);
});

test('strategy read error falls back: the CLI throws → the last value, then the seed', async () => {
  // never read: the seed text (v1), source seed
  let fail = true;
  let v: CliStrategy | null = { version: 4, engineerGuidance: 'Read the nearest test first.', ideaGuidance: 'Two signals per idea.' };
  const f = fx({ active: () => { if (fail) throw new Error('evolve-missions strategy-active: exit 1 {"error":"failed"}'); return v; } });
  const s0 = await activeStrategy(f.fx);
  assert.deepEqual(s0, { version: 1, ...SEED_STRATEGY, source: 'seed' });
  // one good read, then the CLI throws again: the last version read
  fail = false;
  assert.equal((await activeStrategy(f.fx)).version, 4);
  fail = true;
  assert.deepEqual(await activeStrategy(f.fx), { version: 4, engineerGuidance: 'Read the nearest test first.', ideaGuidance: 'Two signals per idea.', source: 'last' });
  assert.ok(f.logs.some((l) => /last version read \(v4\)/.test(l)));
  // an unusable answer is a failed read too
  fail = false;
  v = { version: 0, engineerGuidance: 'x', ideaGuidance: 'y' };
  assert.equal((await activeStrategy(f.fx)).source, 'last');
  assert.equal(f.seeds.length, 0, 'a failed read never seeds');
  // the memory is per effects object (never a module global)
  const other = fx({ active: () => { throw new Error('down'); } });
  assert.equal((await activeStrategy(other.fx)).source, 'seed');
});

test('an older mission CLI without the command (unsupported) falls back and turns the scorecard field off', async () => {
  const f = fx({ active: () => { throw Object.assign(new Error('unknown command'), { unsupported: true }); } });
  const s = await activeStrategy(f.fx);
  assert.equal(s.source, 'seed');
  assert.equal(strategySupported(f.fx), false);
});

test('the seed is called once when the DB returns null', async () => {
  const f = fx({ active: () => null });
  await seedAtStartup(f.fx);
  assert.equal(f.seeds.length, 1);
  assert.deepEqual(f.seeds[0], SEED_STRATEGY);
  const s = await activeStrategy(f.fx);
  assert.equal(f.seeds.length, 1, 'never seeded twice by one runner');
  assert.equal(s.version, 1);
  assert.equal(s.engineerGuidance, SEED_STRATEGY.engineerGuidance);
  // a dry run never seeds
  const d = fx({ active: () => null });
  assert.equal((await activeStrategy(d.fx, { seed: false })).source, 'seed');
  assert.equal(d.seeds.length, 0);
});

test('a seed the CLI did not write (strategy rows exist, none active) is no confirmed v1: source seed, never seeded again', async () => {
  const f = fx({ active: () => null, seed: () => false });
  const s = await activeStrategy(f.fx);
  assert.equal(s.source, 'seed');
  await activeStrategy(f.fx);
  assert.equal(f.seeds.length, 1);
});

test('C14: a seed that failed at startup is tried again at the next read (before the first claim); never more once it worked', async () => {
  let n = 0;
  const f = fx({ active: () => null, seed: () => { if (++n === 1) throw new Error('db down'); } });
  await seedAtStartup(f.fx);
  assert.equal(f.seeds.length, 1);
  const s1 = await activeStrategy(f.fx);
  assert.equal(f.seeds.length, 2);
  assert.equal(s1.source, 'db');
  await activeStrategy(f.fx);
  assert.equal(f.seeds.length, 2);
});

test('strategyOfCli: {strategy: …}, {strategy: null} or a bare DTO; anything else throws', () => {
  const dto = { version: 2, engineerGuidance: 'e', ideaGuidance: 'i', state: 'active', proposedBy: 'gm' };
  assert.deepEqual(strategyOfCli({ strategy: dto }), { version: 2, engineerGuidance: 'e', ideaGuidance: 'i' });
  assert.deepEqual(strategyOfCli(dto), { version: 2, engineerGuidance: 'e', ideaGuidance: 'i' });
  assert.equal(strategyOfCli({ strategy: null }), null);
  for (const bad of [{}, { strategy: { version: '2', engineerGuidance: 'e', ideaGuidance: 'i' } }, { strategy: { version: 2, engineerGuidance: 'e' } }, { strategy: [] }]) {
    assert.throws(() => strategyOfCli(bad as Record<string, unknown>), /unexpected answer/);
  }
});
