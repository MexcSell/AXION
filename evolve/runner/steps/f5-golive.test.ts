// Evolution step 15 (S15-R7): F5, the go-live preparation, against fake reads (GoliveIo) and a fake mission CLI. Fixtures are synthetic (9xx ids).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changed, goliveLine, nextLetter, oldSession, outcomeCheck, parseLiveCommit, realIo, refresh, run, runWith, stale, validGoliveDir } from './f5-golive.ts';
import type { GoliveIo, GoliveState, Triple } from './f5-golive.ts';
import type { RunnerEffects } from '../loop.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40);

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

test('stale is true exactly while the line cannot go live; changed compares the triple with the previous run', () => {
  const t: Triple = { live: A, main: A, staged: C };
  const anc = (ok: string[]) => (a: string, b: string) => b === C && ok.includes(a);
  assert.equal(stale(t, anc([A])), false);
  assert.equal(stale({ ...t, live: B }, anc([A])), true, 'live moved off staged');
  assert.equal(stale({ ...t, main: B }, anc([A])), true, 'main moved off staged');
  assert.equal(stale({ ...t, live: B, main: B }, anc([A, B])), false, 'moved but still ancestors');
  assert.equal(stale({ ...t, staged: B }, () => true), false, 'a changed staged ref alone is not stale');
  assert.equal(stale({ ...t, staged: '' }, anc([A])), true, 'no staged commit');
  assert.equal(stale(t, anc([A]), false), true, 'sha not in the git dir');
  assert.equal(changed(null, t), false);
  assert.equal(changed(t, t), false);
  assert.equal(changed(t, { ...t, staged: B }), true);
  assert.equal(changed(t, { ...t, live: B }), true);
});

test('validGoliveDir is the server rule: charset, 200 characters, no . or .. segment', () => {
  assert.equal(validGoliveDir('/home/luca/AXION-s14/.git'), true);
  for (const d of ['rel/x', '/a b', '/a/../b', '/a/./b', '/a//b', '/a/b/', '/a%b', '/a:b', "/a'b", `/${'x'.repeat(200)}`, '/']) assert.equal(validGoliveDir(d), false, d);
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
  assert.equal(outcomeCheck([{ event: 'end', outcome: 'live' }, { event: 'outcome', mission: 'M-901', outcome: 'kept' }]), false, 'a live end with no mission fails closed');
  assert.equal(outcomeCheck([{ event: 'end', mission: 'M-900', outcome: 'live' }, { event: 'outcome', mission: 'M-900', outcome: 'kept' }, { event: 'end', mission: 'M-901', outcome: 'rolled_back' }]), true);
});

type World = { branch: string | null; branchThrows?: boolean; runnerFree: boolean; live: string | null; main: string; staged: string | null; ancestors: string[]; sessions: string[]; history: unknown[] | null; state: GoliveState | null; golive: unknown; stepsFlag: boolean; refuse: boolean; commitOk: boolean; liveThrows: boolean; mainThrows: boolean; ancThrows: boolean; keep?: boolean };
function setup(w: Partial<World> = {}) {
  const world: World = { branch: 'evolve-step15', runnerFree: true, live: A, main: A, staged: C, ancestors: [A], sessions: [], history: [], state: null, golive: { gitDir: '/w/s15/.git', incomingRef: 'evolve-step15' }, stepsFlag: true, refuse: false, commitOk: true, liveThrows: false, mainThrows: false, ancThrows: false, ...w };
  const events: { number: number; fn: string; actor: string; summary: Record<string, unknown>; textMd: string | null }[] = [];
  const written: GoliveState[] = [];
  /** the baselines written: the states whose three values were readable (a digest-only write keeps an empty triple) */
  const base = () => written.filter((w) => w.live && w.main && w.staged).map((w) => ({ live: w.live, main: w.main, staged: w.staged }));
  const fx = {
    missions: {
      async config() { return { settings: null, revertRequests: [], queuedIdeas: 0, ...(world.stepsFlag ? { steps: true } : {}) }; },
      async stepState() { return { step: world.golive === undefined ? null : { number: 15, state: 'frozen', title: 't', goal: 'g', designMd: null, designState: 'published', golive: world.golive }, rules: null, requests: [] }; },
      async stepEvent(b: never) { if (world.refuse) return { ok: false as const, refusal: { error: 'no_such_step' } }; events.push(b); return { ok: true as const }; },
    },
    async liveSha() { if (world.mainThrows) throw new Error('x'); return world.main; },
    holdsLock() { return false; },
  } as unknown as RunnerEffects;
  const io: GoliveIo = {
    async runnerFree() { return world.runnerFree; },
    async liveCommit() { if (world.liveThrows) throw new Error('x'); return world.live; },
    async history() { return world.history as never; },
    async commitIn() { return world.commitOk; },
    async branch() { if (world.branchThrows) throw new Error('x'); return world.branch; },
    async staged() { return world.staged; },
    async isAncestor(_g, a, b) { if (world.ancThrows) throw new Error('x'); return b === world.staged && world.ancestors.includes(a); },
    async sessions() { return world.sessions; },
    async readState() { return world.state; },
    async writeState(_n, t) { written.push(t); if (world.keep) world.state = t; },
    scrub: () => (s) => s,
  };
  const out: string[] = [], err: string[] = [];
  return { world, events, written, base, out, err, fx, io, go: (args: string[] = []) => runWith(fx, args, (s) => out.push(s), (s) => err.push(s), io) };
}

test('F5 all green: one event with the four checks, the line in textMd, state written, exit 0', async () => {
  const t = setup({ sessions: ['golive14b'] });
  assert.equal(await t.go(), 0);
  assert.equal(t.events.length, 1);
  const e = t.events[0];
  assert.deepEqual([e.number, e.fn, e.actor], [15, 'F5', 'runner']);
  assert.deepEqual(e.summary, { check_runner: true, check_merged: true, check_outcome: true, check_sessions: true, stale: false, changed: false, sha12: C.slice(0, 12) });
  assert.equal(e.textMd, `tmux kill-session -t golive14b 2>/dev/null; TMUX= tmux new -s golive15a 'cd /w/s15 && evolve/golive.sh /w/s15/.git ${C} evolve-step15; echo "exit $?"; read'`);
  assert.deepEqual(t.base(), [{ live: A, main: A, staged: C }]);
  assert.equal(typeof t.written[0].digest, 'string');
  assert.ok(t.out.join('\n').includes(e.textMd!));
});

test('F5: a held runner lock fails runner; a missing outcome line fails outcome; sessions never fail; merged fails when live is no ancestor', async () => {
  const t = setup({ runnerFree: false, history: [{ event: 'end', mission: 'M-901', outcome: 'live' }], ancestors: [], sessions: ['golive15a', 'golive15b'] });
  assert.equal(await t.go(), 0);
  assert.deepEqual(t.events[0].summary, { check_runner: false, check_merged: false, check_outcome: false, check_sessions: true, stale: true, changed: false, sha12: C.slice(0, 12) });
  assert.ok((t.events[0].textMd ?? '').includes('-s golive15c '));
});

test('F5 stale/changed over runs: a still-bad line stays stale every run; a fixed staged change is stale false and changed true, then changed false', async () => {
  const t = setup({ ancestors: [] });                      // live is no ancestor of staged
  let last: { stale: unknown; changed: unknown } | null = null;
  const go = async () => { t.world.state = t.written.at(-1) ?? null; await t.go(); const s = t.events.at(-1)!.summary; return (last = { stale: s.stale, changed: s.changed }); };
  assert.deepEqual(await go(), { stale: true, changed: false });
  assert.deepEqual(await go(), { stale: true, changed: false }, 'same bad line, still stale');
  assert.deepEqual(await go(), { stale: true, changed: false });
  t.world.staged = B; t.world.ancestors = [A];             // a new staged commit that contains live and main
  assert.deepEqual(await go(), { stale: false, changed: true });
  assert.deepEqual(await go(), { stale: false, changed: false });
  assert.ok(last);
});

test('F5: a moved live that is still an ancestor is not stale (changed true); a sha missing from the git dir is stale with no line', async () => {
  const t = setup({ state: { live: B, main: B, staged: C }, ancestors: [A] });
  await t.go();
  assert.equal(t.events[0].summary.stale, false);
  assert.equal(t.events[0].summary.changed, true);
  const u = setup({ commitOk: false });
  await u.go();
  assert.equal(u.events[0].summary.stale, true);
  assert.equal(u.events[0].textMd, null);
});

test('re-review N1: a git dir without evolve-step<n> checked out (another branch, a detached HEAD, a read that fails) is stale with no line; the event is still recorded', async () => {
  for (const w of [{ branch: 'main' }, { branch: 'evolve-step14' }, { branch: null }, { branchThrows: true }] as Partial<World>[]) {
    const t = setup(w);
    assert.equal(await t.go(), 0, JSON.stringify(w));
    assert.equal(t.events.length, 1);
    assert.equal(t.events[0].textMd, null, JSON.stringify(w));
    assert.equal(t.events[0].summary.stale, true, JSON.stringify(w));
    assert.ok(t.err.some((l) => /does not have evolve-step<n> checked out/.test(l)));
    assert.equal(t.out.at(-1), 'no line: the staged ref is missing or the line is not valid');
  }
});

test('F5: an unreadable live commit, an unreadable evolve/main and an ancestry error each give merged false (and stale)', async () => {
  for (const w of [{ live: null }, { liveThrows: true }, { mainThrows: true }, { ancThrows: true }] as Partial<World>[]) {
    const t = setup(w);
    assert.equal(await t.go(), 0);
    assert.equal(t.events[0].summary.check_merged, false, JSON.stringify(w));
    assert.equal(t.events[0].summary.stale, true, JSON.stringify(w));
    if (!w.ancThrows) assert.equal(t.base().length, 0, 'an unreadable value does not move the baseline');
  }
});

test('F5: an unreadable runner history fails outcome (fail closed)', async () => {
  const t = setup({ history: null });
  await t.go();
  assert.equal(t.events[0].summary.check_outcome, false);
  const u = setup({ history: [{ event: 'end', outcome: 'live' }] });
  await u.go();
  assert.equal(u.events[0].summary.check_outcome, false);
});

test('F5: an incoming ref other than evolve-step<n> gives no line; a missing staged ref is stale, no line, the baseline does not move', async () => {
  const t = setup({ golive: { gitDir: '/w/s15/.git', incomingRef: 'evolve-step16' } });
  await t.go();
  assert.equal(t.events[0].textMd, null);
  assert.equal(t.events[0].summary.stale, true);
  assert.equal(t.base().length, 0);
  const u = setup({ staged: null, state: { live: A, main: A, staged: C } });
  await u.go();
  assert.equal(u.events[0].summary.stale, true);
  assert.equal(u.events[0].summary.changed, false);
  assert.equal(u.events[0].textMd, null);
  // the baseline does not move: only the previous triple is written back, with the new digest
  assert.ok(u.base().every((b) => b.live === A && b.main === A && b.staged === C));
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
  assert.equal(t.events[0].summary.stale, true);
  assert.equal(t.events[0].summary.sha12, 'none');
  const u = setup({ refuse: true });
  assert.equal(await u.go(), 1);
  assert.equal(u.base().length, 0);
});

test('F5: a line the scrubber would change is not shown', async () => {
  const t = setup();
  const fx = { missions: { async config() { return { steps: true }; }, async stepState() { return { step: { number: 15, golive: { gitDir: '/w/s15/.git', incomingRef: 'evolve-step15' } } }; }, async stepEvent(b: never) { t.events.push(b); return { ok: true as const }; } }, async liveSha() { return A; } } as unknown as RunnerEffects;
  const io2: GoliveIo = { runnerFree: async () => true, liveCommit: async () => A, staged: async () => C, isAncestor: async () => true, commitIn: async () => true, branch: async () => 'evolve-step15', history: async () => [], sessions: async () => [], readState: async () => null, writeState: async () => {}, scrub: () => (s) => s.replace('evolve/golive.sh', 'X') };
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
    const gitDir = join(dir, 'w', '.git');
    assert.equal(await io.commitIn(repo, two), true);
    assert.equal(await io.commitIn(repo, 'd'.repeat(40)), false);
    assert.equal(await io.commitIn('/nonexistent/dir', two), false);
    assert.equal(gitDir.includes(' '), false);
    // the runner history: missing is [], a directory (any other error) is null, lines are read leniently
    const hf = join(dir, 'history.jsonl');
    const hio = realIo({ stepsDir: join(dir, 'steps'), repo, root: dir, historyFile: hf });
    assert.deepEqual(await hio.history(), []);
    writeFileSync(hf, `{"event":"end","mission":"M-901","outcome":"live"}\ntorn\n{"event":"outcome","mission":"M-901","outcome":"kept"}\n`);
    assert.equal((await hio.history())?.length, 2);
    rmSync(hf); mkdirSync(hf);
    assert.equal(await hio.history(), null);
    // the runner lock is read from the lock file as `axion-evolve status` does: empty or missing = free, a pid line = held
    const lockFile = join(dir, 'runner.lock');
    const fxn = { holdsLock: () => false, lock: async () => { throw new Error('the lock must not be taken'); } } as unknown as RunnerEffects;
    const rio = realIo({ stepsDir: join(dir, 'steps'), repo, root: dir, lockFile });
    assert.equal(await rio.runnerFree(fxn), true);
    writeFileSync(lockFile, '4242\n');
    assert.equal(await rio.runnerFree(fxn), false);
    writeFileSync(lockFile, '');
    assert.equal(await rio.runnerFree(fxn), false, 'an empty lock file is held');
    writeFileSync(lockFile, 'junk\n');
    assert.equal(await rio.runnerFree(fxn), false, 'a first line that is no pid is held');
    rmSync(lockFile); mkdirSync(lockFile);
    assert.equal(await rio.runnerFree(fxn), false, 'a read error other than missing is held');
    rmSync(lockFile, { recursive: true });
    assert.equal(await rio.runnerFree(fxn), true, 'only a missing file is free');
    writeFileSync(lockFile, '4242\n');
    assert.equal(await rio.runnerFree({ holdsLock: () => true } as unknown as RunnerEffects), true);
    await io.writeState(915, { live: one, main: one, staged: two });
    assert.deepEqual(await io.readState(915), { live: one, main: one, staged: two });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C1: for a `git worktree add` gitfile the real git reads pass and the line is step 14\'s form: cd <worktree> && evolve/golive.sh <worktree>/.git <sha> evolve-step<n>', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'f5-wt-'));
  try {
    const main = join(dir, 'main');
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
    g('init', '-q', '-b', 'main', main);
    writeFileSync(join(main, 'f'), '1'); g('-C', main, 'add', 'f'); g('-C', main, 'commit', '-q', '-m', 'one');
    const one = g('-C', main, 'rev-parse', 'HEAD');
    const wt = join(dir, 'AXION-s915');
    g('-C', main, 'worktree', 'add', '-q', '-b', 'evolve-step915', wt);
    writeFileSync(join(wt, 'f'), '2'); g('-C', wt, 'commit', '-q', '-am', 'two');
    const two = g('-C', wt, 'rev-parse', 'HEAD');
    const gitDir = join(wt, '.git');
    assert.ok(statSync(gitDir).isFile(), 'the worktree\'s .git is a gitfile');
    const real = realIo({ stepsDir: join(dir, 'steps'), repo: join(main, '.git'), root: dir });
    assert.equal(await real.commitIn(gitDir, two), true);
    assert.equal(await real.isAncestor(gitDir, one, two), true);
    assert.equal(await real.staged('evolve-step915'), two);
    // F5 with the real git reads and the other reads faked
    const events: { textMd: string | null }[] = [];
    const fx = {
      missions: {
        async config() { return { settings: null, revertRequests: [], queuedIdeas: 0, steps: true }; },
        async stepState() { return { step: { number: 915, state: 'frozen', title: 't', goal: 'g', designMd: null, designState: 'published', golive: { gitDir, incomingRef: 'evolve-step915' } }, rules: null, requests: [] }; },
        async stepEvent(b: { textMd: string | null }) { events.push(b); return { ok: true as const }; },
      },
      async liveSha() { return one; },
      holdsLock() { return true; },
    } as unknown as RunnerEffects;
    const io: GoliveIo = { ...real, liveCommit: async () => one, history: async () => [], sessions: async () => ['golive914a'], readState: async () => null, writeState: async () => {}, scrub: () => (s) => s };
    const out: string[] = [], err: string[] = [];
    assert.equal(await runWith(fx, [], (s) => out.push(s), (s) => err.push(s), io), 0, err.join('\n'));
    const line = `tmux kill-session -t golive914a 2>/dev/null; TMUX= tmux new -s golive915a 'cd ${wt} && evolve/golive.sh ${wt}/.git ${two} evolve-step915; echo "exit $?"; read'`;
    assert.equal(events[0].textMd, line);
    assert.equal(out.at(-1), line);
    // re-review N1: the main checkout (another branch) and another step's worktree share the objects, but neither has evolve-step915 checked out
    const other = join(dir, 'AXION-s916');
    g('-C', main, 'worktree', 'add', '-q', '-b', 'evolve-step916', other);
    assert.equal(await real.branch(gitDir), 'evolve-step915');
    for (const wrong of [join(main, '.git'), join(other, '.git')]) {
      assert.equal(await real.commitIn(wrong, two), true, 'the shared objects alone do not tell the trees apart');
      (fx.missions as unknown as { stepState: () => Promise<unknown> }).stepState = async () => ({ step: { number: 915, state: 'frozen', title: 't', goal: 'g', designMd: null, designState: 'published', golive: { gitDir: wrong, incomingRef: 'evolve-step915' } }, rules: null, requests: [] });
      assert.equal(await runWith(fx, [], () => {}, () => {}, io), 0);
      assert.equal(events.at(-1)!.textMd, null, wrong);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('F5 timed refresh: three identical refreshes write one event; a changed triple writes a new one; a run from a request or the CLI always writes', async () => {
  const t = setup({ keep: true, sessions: ['golive14b'] });
  const r1 = await refresh(t.fx, t.io);
  const r2 = await refresh(t.fx, t.io);
  const r3 = await refresh(t.fx, t.io);
  assert.deepEqual([r1, r2, r3].map((r) => [r.code, r.wrote]), [[0, true], [0, false], [0, false]]);
  assert.equal(t.events.length, 1);
  t.world.staged = D;
  t.world.ancestors = [A];
  const r4 = await refresh(t.fx, t.io);
  assert.deepEqual([r4.code, r4.wrote], [0, true]);
  assert.equal(t.events.length, 2);
  assert.equal(t.events[1].summary.changed, true);
  assert.equal((await refresh(t.fx, t.io)).wrote, false, 'the changed flag is gone on the next refresh and the digest matches');
  assert.equal(t.events.length, 2);
  // a check that flips is a difference
  t.world.runnerFree = false;
  assert.equal((await refresh(t.fx, t.io)).wrote, true);
  assert.equal(t.events.at(-1)!.summary.check_runner, false);
  t.world.runnerFree = true;
  assert.equal((await refresh(t.fx, t.io)).wrote, true, 'and flips back');
  assert.equal(t.events.length, 4);
  t.events.splice(2, 2);
  // a different line (a new session letter) with the same summary is a difference
  t.world.sessions = ['golive14b', 'golive15a'];
  assert.equal((await refresh(t.fx, t.io)).wrote, true);
  assert.equal(t.events.length, 3);
  // F5 from a request or the CLI writes even with nothing changed
  assert.equal(await t.go(), 0);
  assert.equal(t.events.length, 4);
  assert.equal(await t.go(), 0);
  assert.equal(t.events.length, 5);
});

test('F5 timed refresh: an unreadable triple keeps its digest, so it writes once, not every refresh', async () => {
  const t = setup({ keep: true, liveThrows: true });
  assert.equal((await refresh(t.fx, t.io)).wrote, true);
  assert.equal((await refresh(t.fx, t.io)).wrote, false);
  assert.equal(t.events.length, 1);
  assert.equal(t.base().length, 0, 'no baseline from an unreadable value');
});

test('realIo: a digest-only state (an empty triple) and a full one round-trip through golive.state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'f5-state-'));
  try {
    const io = realIo({ stepsDir: dir });
    assert.equal(await io.readState(915), null);
    await io.writeState(915, { live: '', main: '', staged: '', digest: 'x#0123456789ab' });
    assert.deepEqual(await io.readState(915), { live: '', main: '', staged: '', digest: 'x#0123456789ab' });
    await io.writeState(915, { live: A, main: A, staged: C, digest: 'y#0123456789ab' });
    assert.deepEqual(await io.readState(915), { live: A, main: A, staged: C, digest: 'y#0123456789ab' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
