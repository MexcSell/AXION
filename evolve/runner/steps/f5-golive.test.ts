// Evolution step 15 (S15-R7): F5, the go-live preparation, against fake reads (GoliveIo) and a fake mission CLI. Fixtures are synthetic (9xx ids).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goliveLine, nextLetter, oldSession, outcomeCheck, parseLiveCommit, realIo, run, runWith, stale } from './f5-golive.ts';
import type { GoliveIo, Triple } from './f5-golive.ts';
import type { RunnerEffects } from '../loop.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);

test('goliveLine equals the line handed over for step 14 go-live 2, byte for byte', () => {
  const expected = 'tmux kill-session -t golive14a 2>/dev/null; TMUX= tmux new -s golive14b \'cd /home/luca/AXION-s14 && evolve/golive.sh /home/luca/AXION-s14/.git 88cc7774d9eccb1ccb79f3460f08e1a42235f20c evolve-step14; echo "exit $?"; read\'';
  assert.equal(goliveLine({ n: 14, letter: 'b', old: 'golive14a', worktree: '/home/luca/AXION-s14', gitDir: '/home/luca/AXION-s14/.git', sha: '88cc7774d9eccb1ccb79f3460f08e1a42235f20c' }), expected);
});

test('goliveLine: no old session, no kill prefix; unsafe inputs throw', () => {
  const o = { n: 15, letter: 'a', old: null, worktree: '/w/x', gitDir: '/w/x/.git', sha: A };
  assert.ok(goliveLine(o).startsWith('TMUX= tmux new -s golive15a '));
  assert.ok(!goliveLine(o).includes('kill-session'));
  assert.throws(() => goliveLine({ ...o, worktree: "/w/x'; rm -rf /" }));
  assert.throws(() => goliveLine({ ...o, gitDir: '/w/../x/.git' }));
  assert.throws(() => goliveLine({ ...o, old: 'golive14a; x' }));
  assert.throws(() => goliveLine({ ...o, sha: 'abc' }));
  assert.throws(() => goliveLine({ ...o, letter: 'ab' }));
});

test('nextLetter and oldSession', () => {
  assert.equal(nextLetter([], 15), 'a');
  assert.equal(nextLetter(['golive15a', 'golive14b'], 15), 'b');
  assert.equal(nextLetter(['golive14b', 'other'], 15), 'a');
  assert.equal(nextLetter(['golive15a', 'golive15c'], 15), 'd');
  assert.throws(() => nextLetter(['golive15z'], 15));
  assert.equal(oldSession([]), null);
  assert.equal(oldSession(['x', 'golive9a', 'golive14a', 'golive14b']), 'golive14b');
  assert.equal(oldSession(['golive9a', 'golive14a']), 'golive14a');
});

test('stale flips when live moves to a non-ancestor of staged, when main does, and when staged changes', () => {
  const t: Triple = { live: A, main: A, staged: C };
  const anc = (ok: string[]) => (a: string, b: string) => b === C && ok.includes(a);
  assert.equal(stale(null, t, anc([A])), false);
  assert.equal(stale(t, t, anc([])), false);
  assert.equal(stale(t, { ...t, live: B }, anc([A])), true);
  assert.equal(stale(t, { ...t, live: B, main: B }, anc([A, B])), false);
  assert.equal(stale(t, { ...t, main: B }, anc([A])), true);
  assert.equal(stale(t, { ...t, staged: B }, anc([A, B])), true);
});

test('parseLiveCommit reads the commit under active slot, not under previous', () => {
  const s = `active slot: blue\n  commit: ${A}\n  since: x\nprevious: green\n  commit: ${B}\n`;
  assert.equal(parseLiveCommit(s), A);
  assert.equal(parseLiveCommit(`previous: green\n  commit: ${B}\n`), null);
  assert.equal(parseLiveCommit('active slot: blue\n  commit: abc\n'), null);
});

test('outcomeCheck: missing outcome fails, a later one passes, a revert fails, no live change passes', () => {
  assert.equal(outcomeCheck([]), true);
  assert.equal(outcomeCheck([{ event: 'end', mission: 'M-901', outcome: 'live' }]), false);
  assert.equal(outcomeCheck([{ event: 'end', mission: 'M-901', outcome: 'live' }, { event: 'outcome', mission: 'M-902', outcome: 'kept' }]), false);
  assert.equal(outcomeCheck([{ event: 'end', mission: 'M-901', outcome: 'live' }, { event: 'outcome', mission: 'M-901', outcome: 'kept' }]), true);
  assert.equal(outcomeCheck([{ event: 'end', mission: 'M-901', outcome: 'live' }, { event: 'outcome', mission: 'M-901', outcome: 'reverted' }]), false);
  assert.equal(outcomeCheck([{ event: 'end', mission: 'M-900', outcome: 'live' }, { event: 'outcome', mission: 'M-900', outcome: 'kept' }, { event: 'end', mission: 'M-901', outcome: 'rolled_back' }]), true);
});

type World = { runnerFree: boolean; live: string | null; main: string; staged: string | null; ancestors: string[]; sessions: string[]; history: unknown[]; state: Triple | null; golive: unknown; stepsFlag: boolean; refuse: boolean };
function setup(w: Partial<World> = {}) {
  const world: World = { runnerFree: true, live: A, main: A, staged: C, ancestors: [A], sessions: [], history: [], state: null, golive: { gitDir: '/w/s15/.git', incomingRef: 'evolve-step15' }, stepsFlag: true, refuse: false, ...w };
  const events: { number: number; fn: string; actor: string; summary: Record<string, unknown>; textMd: string | null }[] = [];
  const written: Triple[] = [];
  const fx = {
    missions: {
      async config() { return { settings: null, revertRequests: [], queuedIdeas: 0, ...(world.stepsFlag ? { steps: true } : {}) }; },
      async stepState() { return { step: world.golive === undefined ? null : { number: 15, state: 'frozen', title: 't', goal: 'g', designMd: null, designState: 'published', golive: world.golive }, rules: null, requests: [] }; },
      async stepEvent(b: never) { if (world.refuse) return { ok: false as const, refusal: { error: 'no_such_step' } }; events.push(b); return { ok: true as const }; },
    },
    async liveSha() { return world.main; },
    async readHistory() { return world.history; },
    holdsLock() { return false; },
  } as unknown as RunnerEffects;
  const io: GoliveIo = {
    async runnerFree() { return world.runnerFree; },
    async liveCommit() { return world.live; },
    async staged() { return world.staged; },
    async isAncestor(_g, a, b) { return b === world.staged && world.ancestors.includes(a); },
    async sessions() { return world.sessions; },
    async readState() { return world.state; },
    async writeState(_n, t) { written.push(t); },
    scrub: () => (s) => s,
  };
  const out: string[] = [], err: string[] = [];
  return { world, events, written, out, err, go: (args: string[] = []) => runWith(fx, args, (s) => out.push(s), (s) => err.push(s), io) };
}

test('F5 all green: one event with the four checks, the line in textMd, state written, exit 0', async () => {
  const t = setup({ sessions: ['golive14b'] });
  assert.equal(await t.go(), 0);
  assert.equal(t.events.length, 1);
  const e = t.events[0];
  assert.deepEqual([e.number, e.fn, e.actor], [15, 'F5', 'runner']);
  assert.deepEqual(e.summary, { check_runner: true, check_merged: true, check_outcome: true, check_sessions: true, stale: false, sha12: C.slice(0, 12) });
  assert.equal(e.textMd, `tmux kill-session -t golive14b 2>/dev/null; TMUX= tmux new -s golive15a 'cd /w/s15 && evolve/golive.sh /w/s15/.git ${C} evolve-step15; echo "exit $?"; read'`);
  assert.deepEqual(t.written, [{ live: A, main: A, staged: C }]);
  assert.ok(t.out.join('\n').includes(e.textMd!));
});

test('F5: a held runner lock fails runner; a missing outcome line fails outcome; sessions never fail; merged fails when live is no ancestor', async () => {
  const t = setup({ runnerFree: false, history: [{ event: 'end', mission: 'M-901', outcome: 'live' }], ancestors: [], sessions: ['golive15a', 'golive15b'] });
  assert.equal(await t.go(), 0);
  assert.deepEqual(t.events[0].summary, { check_runner: false, check_merged: false, check_outcome: false, check_sessions: true, stale: false, sha12: C.slice(0, 12) });
  assert.ok((t.events[0].textMd ?? '').includes('-s golive15c '));
});

test('F5 stale: the previous triple is compared; a moved live that is still an ancestor is not stale', async () => {
  const t = setup({ state: { live: B, main: B, staged: C }, ancestors: [A, B] });
  await t.go();
  assert.equal(t.events[0].summary.stale, false);
  const u = setup({ state: { live: B, main: B, staged: C }, ancestors: [] });
  await u.go();
  assert.equal(u.events[0].summary.stale, true);
  const v = setup({ state: { live: A, main: A, staged: B } });
  await v.go();
  assert.equal(v.events[0].summary.stale, true);
});

test('F5 without a golive record exits 2 with the fixed text and records nothing; an image without steps exits 1', async () => {
  const t = setup({ golive: null });
  assert.equal(await t.go(), 2);
  assert.equal(t.events.length, 0);
  assert.ok(t.err[0].includes('no golive record'));
  const u = setup({ stepsFlag: false });
  assert.equal(await u.go(), 1);
  assert.equal(await setup().go(['x']), 2);
});

test('F5 with the staged ref missing: no line, event still recorded; a refused event exits 1 and writes no state', async () => {
  const t = setup({ staged: null });
  assert.equal(await t.go(), 0);
  assert.equal(t.events[0].textMd, null);
  assert.equal(t.events[0].summary.sha12, 'none');
  const u = setup({ refuse: true });
  assert.equal(await u.go(), 1);
  assert.equal(u.written.length, 0);
});

test('F5: a line the scrubber would change is not shown', async () => {
  const t = setup();
  const fx = { missions: { async config() { return { steps: true }; }, async stepState() { return { step: { number: 15, golive: { gitDir: '/w/s15/.git', incomingRef: 'evolve-step15' } } }; }, async stepEvent(b: never) { t.events.push(b); return { ok: true as const }; } }, async liveSha() { return A; }, async readHistory() { return []; } } as unknown as RunnerEffects;
  const io2: GoliveIo = { runnerFree: async () => true, liveCommit: async () => A, staged: async () => C, isAncestor: async () => true, sessions: async () => [], readState: async () => null, writeState: async () => {}, scrub: () => (s) => s.replace('evolve/golive.sh', 'X') };
  assert.equal(await runWith(fx, [], () => {}, () => {}, io2), 0);
  assert.equal(t.events[0].textMd, null);
});

test('realIo: git ancestry and the staged ref against a throwaway repository; unsafe ref names read as missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'f5-io-'));
  try {
    const repo = join(dir, 'repo.git');
    mkdirSync(join(dir, 'w'));
    execFileSync('git', ['init', '-q', '-b', 'main', join(dir, 'w')]);
    const wg = (...a: string[]) => execFileSync('git', ['-C', join(dir, 'w'), '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
    writeFileSync(join(dir, 'w', 'f'), '1'); wg('add', 'f'); wg('commit', '-q', '-m', 'one');
    const one = wg('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'w', 'f'), '2'); wg('commit', '-q', '-am', 'two');
    const two = wg('rev-parse', 'HEAD');
    execFileSync('git', ['clone', '-q', '--bare', join(dir, 'w'), repo]);
    execFileSync('git', ['--git-dir', repo, 'branch', 'evolve-step915', two]);
    const io = realIo({ stepsDir: join(dir, 'steps'), repo, root: dir });
    assert.equal(await io.staged('evolve-step915'), two);
    assert.equal(await io.staged('evolve-step916'), null);
    assert.equal(await io.staged('evolve-step915; id'), null);
    assert.equal(await io.isAncestor(repo, one, two), true);
    assert.equal(await io.isAncestor(repo, two, one), false);
    assert.equal(await io.isAncestor(repo, 'x', two), false);
    assert.equal(await io.readState(915), null);
    // the runner lock is read from the lock file as `axion-evolve status` does: empty or missing = free, a pid line = held
    const lockFile = join(dir, 'runner.lock');
    const fxn = { holdsLock: () => false, lock: async () => { throw new Error('the lock must not be taken'); } } as unknown as RunnerEffects;
    const rio = realIo({ stepsDir: join(dir, 'steps'), repo, root: dir, lockFile });
    assert.equal(await rio.runnerFree(fxn), true);
    writeFileSync(lockFile, '4242\n');
    assert.equal(await rio.runnerFree(fxn), false);
    assert.equal(await rio.runnerFree({ holdsLock: () => true } as unknown as RunnerEffects), true);
    await io.writeState(915, { live: one, main: one, staged: two });
    assert.deepEqual(await io.readState(915), { live: one, main: one, staged: two });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('F5 over three runs: stale shows on the run that sees the change, then the new triple is the baseline (one-event flag)', async () => {
  const t = setup({ live: A, main: A, ancestors: [A] });
  const run1 = async () => { t.world.state = t.written.at(-1) ?? null; await t.go(); return t.events.at(-1)!.summary.stale; };
  assert.equal(await run1(), false);
  t.world.live = B; t.world.main = B;           // live moves to a commit that is not an ancestor of staged
  assert.equal(await run1(), true);
  assert.equal(await run1(), false);            // same triple again: the flag is not kept
});
