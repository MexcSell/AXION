// Evolution step 16 (S16-R4): the trial root the runner sets up and removes. Every root is a temp directory (the base dir is injected); nothing
// reaches /var/lib/axion-trial or the live repo.git. One test runs real git, on a temp bare repository only. Synthetic step numbers (9xx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realProc } from '../effects.ts';
import type { Proc, ProcResult } from '../effects.ts';
import { ensureTrialRoot, removeTrialRoot } from './trial.ts';

const ATTR = '* -export-ignore -export-subst\n';

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'trial-root-'));
  const base = join(dir, 'axion-trial'), live = join(dir, 'live', 'repo.git');
  mkdirSync(join(live, 'info'), { recursive: true });
  writeFileSync(join(live, 'info', 'attributes'), ATTR);
  return { dir, base, live, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** a fake git: `clone` makes the target directory (a bare repo's shape); `fail` makes it a partial clone that exits 128 */
function fakeGit(o: { fail?: boolean; throws?: boolean } = {}) {
  const calls: string[][] = [];
  const p: Proc = async (cmd, args): Promise<ProcResult> => {
    calls.push([cmd, ...args]);
    if (o.throws) throw new Error('git: ENOENT');
    const target = args.at(-1)!;
    mkdirSync(join(target, 'objects'), { recursive: true });
    writeFileSync(join(target, 'HEAD'), 'ref: refs/heads/main\n');
    return o.fail ? { code: 128, stdout: '', stderr: 'fatal', truncated: false } : { code: 0, stdout: '', stderr: '', truncated: false };
  };
  return { p, calls };
}

test('ensureTrialRoot clones bare --no-local to a temp name, copies info/attributes, then renames to repo.git; the root is mode 700', async () => {
  const w = world();
  try {
    writeFileSync(join(w.live, 'info', 'attributes'), '* -export-ignore -export-subst\n# synthetic 916\n');
    const g = fakeGit();
    assert.equal(await ensureTrialRoot(g.p, 916, w.live, w.base), 'ok');
    const root = join(w.base, '916');
    assert.equal(g.calls.length, 1);
    const [cmd, ...args] = g.calls[0];
    assert.equal(cmd, 'git');
    assert.deepEqual(args.slice(0, 4), ['clone', '--bare', '--no-local', w.live]);
    assert.match(args[4], new RegExp(`^${root.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/repo\\.git\\.tmp-[0-9a-f]+$`), 'a temp name next to repo.git');
    assert.equal(args.length, 5);
    assert.equal(readFileSync(join(root, 'repo.git', 'info', 'attributes'), 'utf8'), '* -export-ignore -export-subst\n# synthetic 916\n', 'the live attributes, copied');
    assert.equal(statSync(root).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(root), ['repo.git'], 'no temp left');
  } finally { w.done(); }
});

test('ensureTrialRoot: a repo.git with info/attributes is kept as it is (no clone)', async () => {
  const w = world();
  try {
    mkdirSync(join(w.base, '916', 'repo.git', 'info'), { recursive: true });
    writeFileSync(join(w.base, '916', 'repo.git', 'info', 'attributes'), ATTR);
    writeFileSync(join(w.base, '916', 'repo.git', 'marker'), 'old');
    const g = fakeGit();
    assert.equal(await ensureTrialRoot(g.p, 916, w.live, w.base), 'ok');
    assert.equal(g.calls.length, 0);
    assert.ok(existsSync(join(w.base, '916', 'repo.git', 'marker')));
  } finally { w.done(); }
});

test('ensureTrialRoot: a repo.git without info/attributes (a killed or hand-made one) is replaced by a fresh clone; stale temps are removed', async () => {
  const w = world();
  try {
    const root = join(w.base, '916');
    mkdirSync(join(root, 'repo.git', 'objects'), { recursive: true });
    writeFileSync(join(root, 'repo.git', 'marker'), 'old');
    mkdirSync(join(root, 'repo.git.tmp-0123abcd', 'objects'), { recursive: true });
    const g = fakeGit();
    assert.equal(await ensureTrialRoot(g.p, 916, w.live, w.base), 'ok');
    assert.equal(g.calls.length, 1);
    assert.ok(!existsSync(join(root, 'repo.git', 'marker')), 'the old one is gone');
    assert.equal(readFileSync(join(root, 'repo.git', 'info', 'attributes'), 'utf8'), ATTR);
    assert.deepEqual(readdirSync(root), ['repo.git']);
  } finally { w.done(); }
});

test('ensureTrialRoot: a failed clone, a git that cannot run or a live repo without attributes leaves no repo.git and no temp', async () => {
  for (const [what, g, prep] of [
    ['exit 128', fakeGit({ fail: true }), () => {}],
    ['throws', fakeGit({ throws: true }), () => {}],
    ['no live attributes', fakeGit(), (w: ReturnType<typeof world>) => rmSync(join(w.live, 'info', 'attributes'))],
  ] as const) {
    const w = world();
    try {
      prep(w);
      assert.equal(await ensureTrialRoot(g.p, 916, w.live, w.base), 'failed', what);
      const root = join(w.base, '916');
      assert.ok(!existsSync(join(root, 'repo.git')), what);
      assert.deepEqual(existsSync(root) ? readdirSync(root) : [], [], `${what}: no temp left`);
    } finally { w.done(); }
  }
});

test('ensureTrialRoot and removeTrialRoot refuse a step number that is not 1..9999 (nothing made or removed)', async () => {
  const w = world();
  try {
    const g = fakeGit();
    for (const n of [0, -1, 1.5, 10_000, Number.NaN]) assert.equal(await ensureTrialRoot(g.p, n, w.live, w.base), 'failed');
    assert.equal(g.calls.length, 0);
    assert.ok(!existsSync(w.base));
    mkdirSync(w.base);
    for (const n of [0, 1.5, Number.NaN]) await assert.rejects(() => removeTrialRoot(n, w.base));
    assert.ok(existsSync(w.base));
  } finally { w.done(); }
});

test('removeTrialRoot removes <base>/<n> only, and a missing one is fine', async () => {
  const w = world();
  try {
    mkdirSync(join(w.base, '916', 'repo.git'), { recursive: true });
    mkdirSync(join(w.base, '917'), { recursive: true });
    await removeTrialRoot(916, w.base);
    assert.deepEqual(readdirSync(w.base), ['917']);
    await removeTrialRoot(916, w.base);
  } finally { w.done(); }
});

test('real git (temp repositories only): the trial repo.git is a bare clone with the live commits and the attributes', async () => {
  const w = world();
  try {
    const work = join(w.dir, 'work');
    rmSync(w.live, { recursive: true });
    execFileSync('git', ['init', '-q', '--bare', w.live]);
    mkdirSync(join(w.live, 'info'), { recursive: true });
    writeFileSync(join(w.live, 'info', 'attributes'), ATTR);
    execFileSync('git', ['init', '-q', work]);
    writeFileSync(join(work, 'a.txt'), 'synthetic\n');
    const g = (args: string[]) => execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args]).toString().trim();
    g(['add', 'a.txt']);
    g(['commit', '-q', '-m', 'synthetic 916']);
    g(['push', '-q', w.live, 'HEAD:refs/heads/main']);
    const sha = g(['rev-parse', 'HEAD']);
    assert.equal(await ensureTrialRoot(realProc, 916, w.live, w.base), 'ok');
    const trial = join(w.base, '916', 'repo.git');
    assert.equal(execFileSync('git', ['--git-dir', trial, 'rev-parse', 'refs/heads/main']).toString().trim(), sha);
    assert.equal(execFileSync('git', ['--git-dir', trial, 'rev-parse', '--is-bare-repository']).toString().trim(), 'true');
    assert.equal(readFileSync(join(trial, 'info', 'attributes'), 'utf8'), ATTR);
  } finally { w.done(); }
});
