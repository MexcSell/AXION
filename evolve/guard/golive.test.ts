// evolve/golive.sh (evolution step 9, design §4) with fake `axion-evolve`, `axion-guard`, `systemctl`, `git`, `id` and an
// install.sh on PATH: a JSON state, a call log and one-shot failure injection (`failOnce`, matched as a prefix of the logged
// call), like install-lib.test.ts. No real systemd, Guard, runner or install.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const GOLIVE = new URL('../golive.sh', import.meta.url).pathname;

const OLD = '4b1cd0260628d34c9b682b8a1f437d90a6a467a5';
const MID = '5c2de1371739e45dac793c9b2a548e1b7a578b6b';
const NEW = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432';
const OTHER = '1111111111111111111111111111111111111111';
const REF = 'evolve-step9';
const LOG_PREFIX = 'FAKE_LOG';

/** One node script, invoked under the names axion-evolve, axion-guard, systemctl, git, id and install.sh (by basename). */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const S = process.env.FAKE_STATE, L = process.env.FAKE_LOG;
const st = JSON.parse(fs.readFileSync(S, 'utf8'));
const me = path.basename(process.argv[1]); const a = process.argv.slice(2);
const save = () => fs.writeFileSync(S, JSON.stringify(st));
const say = (s) => { process.stdout.write(s); save(); process.exit(0); };
const die = (m, c = 1) => { process.stderr.write(m + '\\n'); save(); process.exit(c); };
const line = me + ' ' + a.join(' ');
if (me !== 'git') fs.appendFileSync(L, line + '\\n');
else if (!/rev-parse|cat-file|merge-base/.test(line)) die('fake git: unexpected ' + line, 99);
else fs.appendFileSync(L, line.replace(/--git-dir=\\S+ /, '') + '\\n');
const fi = (st.failOnce || []).findIndex((p) => line.startsWith(p));
if (fi >= 0) { st.failOnce.splice(fi, 1); die('injected failure: ' + line); }
/** polls the runner stays busy for: each status call of the runner or the guard counts one; at 0 the "while waiting" events happen */
const busy = () => (st.busyPolls || 0) > 0;
const tick = () => {
  if ((st.busyPolls || 0) > 0) { st.busyPolls--; if (st.busyPolls === 0) { st.guardPending = false; if (st.liveAfterWait) st.live = st.liveAfterWait; } }
};

if (me === 'id') say(String(st.uid ?? 0) + '\\n');
if (me === 'axion-evolve') {
  if (a[0] === 'status') {
    const was = busy(); tick();
    say('paused: ' + (st.paused ? 'YES (paused by ' + (st.pausedBy || 'the owner') + ' at 2026-12-03T03:59:57.643Z)' : 'no') + '\\n'
      + 'quota pause: no\\n' + 'runner lock: ' + (was ? 'held by pid 1263716' : 'free') + '\\n'
      + 'guard: ' + (was && st.busyKind === 'guard' ? 'deploying (its lock is held)' : 'idle') + '\\n' + 'changes today: 3\\n');
  }
  if (a[0] === 'pause') { st.paused = true; st.pausedBy = 'golive ' + a.slice(1).join(' '); say(''); }
  if (a[0] === 'resume') { st.paused = false; say(''); }
}
if (me === 'axion-guard') {
  if (a[0] === 'status') {
    say('active slot: green\\n  image:    4b1cd0260628-20261203T044350Z\\n  commit:   ' + st.live + '\\n  checks:   5130 passed (3 skipped)\\n'
      + 'previous:   4d66b7f42346-20261203T035412Z (commit 4d66b7f423467def178d6a16794ec179a0facb40)\\nfront port: 5190\\ndatabase:   axion\\n'
      + (st.guardPending ? 'pending (deploy in progress): front port 5190, database axion\\n' : 'no deploy in progress\\n'));
  }
  if (a[0] === 'deploy') {
    st.deployArgs = a;
    if (st.deployFails) { st.live = st.live; die('deploy failed: rolled back to ' + st.live); }
    st.live = a[a.indexOf('--approve') + 1]; say('deployed\\n');
  }
}
if (me === 'install.sh') { st.installed = a[1]; say('install: done (guard ' + a[1] + ')\\n'); }
if (me === 'systemctl') {
  if (a[0] === 'stop') { st.stoppedWhileBusy = busy() || !!st.guardPending; st.stoppedPaused = st.paused; st.runner = 'stopped'; say(''); }
  if (a[0] === 'start') { st.runner = 'started'; st.startedPaused = st.paused; say(''); }
  if (a[0] === 'daemon-reload') { st.reloads = (st.reloads || 0) + 1; say(''); }
}
if (me === 'git') {
  const rest = a.filter((x) => !x.startsWith('--git-dir='));
  const dir = a.find((x) => x.startsWith('--git-dir=')).slice(10);
  if (rest[0] === 'rev-parse') { const v = (st.refs[dir] || {})[rest[1]]; if (!v) die('fatal: bad revision', 128); say(v + '\\n'); }
  if (rest[0] === 'cat-file') { if (!(st.commits || []).includes(rest[2].replace('^{commit}', ''))) die('fatal: not a valid object', 128); say(''); }
  if (rest[0] === 'merge-base') {
    const i = st.lineage.indexOf(rest[2]), j = st.lineage.indexOf(rest[3]);
    if (i < 0 || j < 0) die('fatal: not a valid commit', 128);
    process.exit(i <= j ? 0 : 1);
  }
}
die('fake: unexpected ' + line, 99);
`;

type State = {
  uid?: number; live: string; installed?: string; paused?: boolean; pausedBy?: string; runner?: string; busyPolls?: number; busyKind?: string;
  guardPending?: boolean; liveAfterWait?: string; deployFails?: boolean; failOnce?: string[]; refs: Record<string, Record<string, string>>;
  commits: string[]; lineage: string[]; stoppedWhileBusy?: boolean; stoppedPaused?: boolean; startedPaused?: boolean; reloads?: number;
  deployArgs?: string[];
};

const base = (over: Partial<State> = {}): State => ({
  live: OLD, installed: OLD, paused: false, runner: 'started', failOnce: [],
  refs: { '/agent.git': { [`refs/heads/${REF}`]: NEW } }, commits: [OLD, MID, NEW], lineage: [OLD, MID, NEW], ...over,
});

function world(s: State, env: Record<string, string> = {}) {
  const d = mkdtempSync(join(tmpdir(), 'guard-golive-'));
  writeFileSync(join(d, LOG_PREFIX), '');
  for (const b of ['axion-evolve', 'axion-guard', 'systemctl', 'git', 'id', 'install.sh']) { writeFileSync(join(d, b), FAKE); chmodSync(join(d, b), 0o755); }
  writeFileSync(join(d, 'state.json'), JSON.stringify(s));
  const run = (args: string[] = ['/repo/.git', NEW, REF]) => {
    const r = spawnSync('bash', [GOLIVE, ...args], {
      encoding: 'utf8',
      env: { PATH: `${d}:${process.env.PATH}`, FAKE_STATE: join(d, 'state.json'), FAKE_LOG: join(d, LOG_PREFIX), AGENT_REPO: '/agent.git',
        INSTALL_SH: join(d, 'install.sh'), GOLIVE_POLL_S: '0.02', GOLIVE_WAIT_S: '5', ...env },
    });
    const lines = r.stdout.trim().split('\n');
    return { code: r.status, out: r.stdout, err: r.stderr, last: lines.at(-1) ?? '' };
  };
  return {
    run,
    state: () => JSON.parse(readFileSync(join(d, 'state.json'), 'utf8')) as State,
    log: () => readFileSync(join(d, LOG_PREFIX), 'utf8').trim().split('\n').filter(Boolean),
  };
}

const sideEffects = (log: string[]) => log.filter((l) => /^(systemctl|install\.sh|axion-guard deploy|axion-evolve (pause|resume))/.test(l));
const steps = (out: string) => out.split('\n').filter((l) => /^golive: \d: /.test(l)).map((l) => l.slice(8, 9));

test('exit 0: pause, wait for idle, stop, install, deploy the same commit, daemon-reload, start, resume; one line per step', () => {
  const w = world(base({ busyPolls: 3 }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(sideEffects(w.log()), [
    `axion-evolve pause golive ${NEW.slice(0, 12)}`,
    'systemctl stop axion-evolve',
    `install.sh /repo/.git ${NEW}`,
    `axion-guard deploy ${REF} --approve ${NEW} --approve-base ${OLD}`,
    'systemctl daemon-reload',
    'systemctl start axion-evolve',
    'axion-evolve resume',
  ]);
  const st = w.state();
  assert.equal(st.stoppedWhileBusy, false, 'the runner was stopped only once it was idle');
  assert.equal(st.stoppedPaused, true, 'and only after the pause');
  assert.equal(st.paused, false); assert.equal(st.live, NEW); assert.equal(st.installed, NEW); assert.equal(st.runner, 'started');
  assert.deepEqual(steps(r.out).filter((x, i, a) => a.indexOf(x) === i), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  assert.match(r.out, /golive: 4: idle/);
  assert.match(r.last, /^golive: done: 9f8e7d6c5b4a is installed and live \(exit 0\)\. Host: runner started; not paused.*installed = 9f8e7d6c5b4a; live = 9f8e7d6c5b4a\.$/);
});

test('exit 0, the pause was the owner\'s: golive does not pause again and does not resume', () => {
  const w = world(base({ paused: true, pausedBy: 'the owner' }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(sideEffects(w.log()).filter((l) => /^axion-evolve/.test(l)), []);
  assert.equal(w.state().paused, true, 'still paused');
  assert.equal(w.state().live, NEW);
  assert.match(r.out, /was already paused/);
  assert.match(r.last, /\(exit 0\)\. Host: runner started; paused \(already paused before golive; left as it was\)/);
});

test('exit 2: not root: nothing runs', () => {
  const w = world(base({ uid: 1000 }));
  const r = w.run();
  assert.equal(r.code, 2);
  assert.match(r.out, /golive: 1: refused: run as root/);
  assert.deepEqual(sideEffects(w.log()), []);
});

test('exit 2: the commit does not exist in the git dir (and a short sha is refused)', () => {
  const w = world(base({ commits: [OLD] }));
  const r = w.run();
  assert.equal(r.code, 2);
  assert.match(r.out, /golive: 1: refused: commit 9f8e7d6c5b4a does not exist/);
  assert.match(r.last, /\(exit 2\)\. Host: runner running \(untouched\); not paused by golive/);
  assert.deepEqual(sideEffects(w.log()), []);
  const s = w.run(['/repo/.git', NEW.slice(0, 12), REF]);
  assert.equal(s.code, 2); assert.match(s.out, /full 40-character/);
});

test('exit 2: the agent repo ref is missing or another commit', () => {
  for (const refs of [{ '/agent.git': { [`refs/heads/${REF}`]: OTHER } }, { '/agent.git': {} }]) {
    const w = world(base({ refs }));
    const r = w.run();
    assert.equal(r.code, 2);
    assert.match(r.out, new RegExp(`golive: 1: refused: the agent repo's refs/heads/${REF} is (${OTHER}|missing), not ${NEW}`));
    assert.deepEqual(sideEffects(w.log()), []);
  }
});

test('exit 3 before the wait: live is not an ancestor of the commit: nothing is paused', () => {
  // OTHER sits after NEW in the lineage, so it is not an ancestor of NEW
  const w = world(base({ live: OTHER, lineage: [OLD, MID, NEW, OTHER], commits: [OLD, MID, NEW, OTHER] }));
  const r = w.run();
  assert.equal(r.code, 3);
  assert.match(r.out, /golive: 2: refused: live 111111111111 is not an ancestor of 9f8e7d6c5b4a; merge evolve\/main first/);
  assert.deepEqual(sideEffects(w.log()), []);
  assert.match(r.last, /\(exit 3\)\. Host: runner running \(untouched\); not paused by golive/);
});

test('exit 3 after the wait: live moved to a commit that is not an ancestor; resumes its own pause, stops nothing', () => {
  const w = world(base({ busyPolls: 2, liveAfterWait: OTHER, lineage: [OLD, MID, NEW, OTHER], commits: [OLD, MID, NEW, OTHER] }));
  const r = w.run();
  assert.equal(r.code, 3);
  assert.match(r.out, /golive: 5: live moved to 111111111111 and is not an ancestor/);
  assert.deepEqual(sideEffects(w.log()), [`axion-evolve pause golive ${NEW.slice(0, 12)}`, 'axion-evolve resume']);
  assert.equal(w.state().paused, false);
  assert.match(r.last, /\(exit 3\)\. Host: runner running \(untouched\); not paused \(golive resumed its own pause\); installed = 111111111111.*live = 111111111111/);
});

test('exit 3 after the wait with the owner\'s pause: not resumed', () => {
  const w = world(base({ paused: true, busyPolls: 2, liveAfterWait: OTHER, lineage: [OLD, MID, NEW, OTHER], commits: [OLD, MID, NEW, OTHER] }));
  const r = w.run();
  assert.equal(r.code, 3);
  assert.deepEqual(sideEffects(w.log()), []);
  assert.equal(w.state().paused, true);
});

test('a live that moved while waiting but is still an ancestor continues, and --approve-base is the new live', () => {
  const w = world(base({ busyPolls: 2, liveAfterWait: MID }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /golive: 5: live moved to 5c2de1371739 while waiting; still an ancestor/);
  assert.deepEqual(w.state().deployArgs, ['deploy', REF, '--approve', NEW, '--approve-base', MID]);
});

test('the wait also covers a Guard deploy in progress (pending line, guard deploying): the stop comes after both clear', () => {
  const w = world(base({ busyPolls: 4, busyKind: 'guard', guardPending: true }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(w.state().stoppedWhileBusy, false);
  assert.ok(w.log().filter((l) => l === 'axion-evolve status').length >= 4, 'it polled until idle');
});

test('exit 4: the runner never goes idle: timeout, still paused, nothing stopped or installed', () => {
  const w = world(base({ busyPolls: 1_000_000 }), { GOLIVE_WAIT_S: '0.3' });
  const r = w.run();
  assert.equal(r.code, 4);
  assert.match(r.out, /golive: 4: timed out after 0\.3s \(runner lock not free\)/);
  assert.deepEqual(sideEffects(w.log()), [`axion-evolve pause golive ${NEW.slice(0, 12)}`]);
  assert.equal(w.state().paused, true);
  assert.match(r.last, /\(exit 4\)\. Host: runner running \(untouched\); PAUSED by golive; installed = 4b1cd0260628 \(assumed = live\); live = 4b1cd0260628\./);
});

test('exit 4: a deploy in progress alone (pending line) blocks the stop until the timeout', () => {
  const w = world(base({ guardPending: true }), { GOLIVE_WAIT_S: '0.3' });
  const r = w.run();
  assert.equal(r.code, 4);
  assert.match(r.out, /timed out after 0\.3s \(deploy in progress\)/);
  assert.equal(w.log().some((l) => l.startsWith('systemctl')), false);
});

test('exit 5: systemctl stop fails: still paused, nothing installed', () => {
  const w = world(base({ failOnce: ['systemctl stop'] }));
  const r = w.run();
  assert.equal(r.code, 5);
  assert.match(r.out, /golive: 6: systemctl stop axion-evolve FAILED/);
  assert.deepEqual(sideEffects(w.log()).filter((l) => /^(install|axion-guard)/.test(l)), []);
  assert.equal(w.state().paused, true);
  assert.match(r.last, /\(exit 5\)\. Host: runner state unknown.*PAUSED by golive; installed = 4b1cd0260628/);
});

test('exit 6: install.sh fails: runner stays stopped and paused, no deploy, no start', () => {
  const w = world(base({ failOnce: ['install.sh'] }));
  const r = w.run();
  assert.equal(r.code, 6);
  assert.match(r.out, /golive: 7: install\.sh FAILED/);
  assert.deepEqual(sideEffects(w.log()), [`axion-evolve pause golive ${NEW.slice(0, 12)}`, 'systemctl stop axion-evolve', `install.sh /repo/.git ${NEW}`]);
  const st = w.state(); assert.equal(st.paused, true); assert.equal(st.runner, 'stopped');
  assert.match(r.last, /send this output to Claude Code.*\(exit 6\)\. Host: runner stopped; PAUSED by golive; installed = UNKNOWN.*live = 4b1cd0260628\.$/);
});

test('exit 5 (after a good deploy): systemctl start fails: installed = live, the pause is kept', () => {
  const w = world(base({ failOnce: ['systemctl start'] }));
  const r = w.run();
  assert.equal(r.code, 5);
  assert.match(r.out, /golive: 9: systemctl start axion-evolve FAILED/);
  assert.equal(w.log().includes('axion-evolve resume'), false);
  assert.equal(w.state().live, NEW); assert.equal(w.state().paused, true);
  assert.match(r.last, /\(exit 5\)\. Host: runner stopped; PAUSED by golive; installed = 9f8e7d6c5b4a; live = 9f8e7d6c5b4a\.$/);
});

test('exit 2: the pause itself fails: nothing stopped', () => {
  const w = world(base({ failOnce: ['axion-evolve pause'] }));
  const r = w.run();
  assert.equal(r.code, 2);
  assert.match(r.out, /golive: 3: axion-evolve pause FAILED/);
  assert.equal(w.log().some((l) => l.startsWith('systemctl')), false);
});

test('exit 7: deploy fails: the old live is installed again, the runner is started and stays paused', () => {
  const w = world(base({ deployFails: true }));
  const r = w.run();
  assert.equal(r.code, 7);
  assert.deepEqual(sideEffects(w.log()), [
    `axion-evolve pause golive ${NEW.slice(0, 12)}`,
    'systemctl stop axion-evolve',
    `install.sh /repo/.git ${NEW}`,
    `axion-guard deploy ${REF} --approve ${NEW} --approve-base ${OLD}`,
    `install.sh /repo/.git ${OLD}`,
    'systemctl daemon-reload',
    'systemctl start axion-evolve',
  ]);
  const st = w.state();
  assert.equal(st.installed, OLD, 'installed runner equals live again'); assert.equal(st.live, OLD);
  assert.equal(st.runner, 'started'); assert.equal(st.paused, true, 'left paused, never resumed'); assert.equal(st.startedPaused, true);
  assert.match(r.out, /golive: 8: installed 4b1cd0260628 again \(installed = live\)/);
  assert.match(r.last, /\(exit 7\)\. Host: runner started; PAUSED by golive; installed = 4b1cd0260628; live = 4b1cd0260628\.$/);
});

test('exit 7 and the re-install of live fails too: the runner stays stopped (a mixed tree must not run)', () => {
  const w = world(base({ deployFails: true, failOnce: [`install.sh /repo/.git ${OLD}`] }));
  const r = w.run();
  assert.equal(r.code, 7);
  assert.match(r.out, /golive: 8: re-install of live 4b1cd0260628 FAILED/);
  assert.equal(w.log().some((l) => l === 'systemctl start axion-evolve'), false, 'never started');
  assert.equal(w.state().runner, 'stopped'); assert.equal(w.state().paused, true);
  assert.match(r.last, /\(exit 7\)\. Host: runner stopped; PAUSED by golive; installed = UNKNOWN/);
});

test('the real git commands: cat-file, rev-parse of the incoming ref and merge-base --is-ancestor (no fake git)', () => {
  const d = mkdtempSync(join(tmpdir(), 'guard-golive-git-'));
  const sh = (c: string) => spawnSync('bash', ['-c', `set -e; cd ${d}; ${c}`], { encoding: 'utf8' });
  const g = 'git -c user.name=t -c user.email=t@t';
  const r0 = sh(`git init -q -b main work && cd work && ${g} commit -q --allow-empty -m a && ${g} commit -q --allow-empty -m b && git rev-parse HEAD~1 HEAD && git init -q --bare ../agent.git && git push -q ../agent.git HEAD:refs/heads/${REF}`);
  assert.equal(r0.status, 0, r0.stderr);
  const [liveSha, newSha] = r0.stdout.trim().split('\n');
  const gitDir = join(d, 'work', '.git');
  // the fakes without a fake git: real git answers steps 1, 2 and 5
  const bin = mkdtempSync(join(tmpdir(), 'guard-golive-nogit-'));
  for (const b of ['axion-evolve', 'axion-guard', 'systemctl', 'id', 'install.sh']) { writeFileSync(join(bin, b), FAKE); chmodSync(join(bin, b), 0o755); }
  writeFileSync(join(bin, 'state.json'), JSON.stringify(base({ live: liveSha })));
  writeFileSync(join(bin, LOG_PREFIX), '');
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_STATE: join(bin, 'state.json'), FAKE_LOG: join(bin, LOG_PREFIX), AGENT_REPO: join(d, 'agent.git'),
    INSTALL_SH: join(bin, 'install.sh'), GOLIVE_POLL_S: '0.02', GOLIVE_WAIT_S: '5' };
  const bad = spawnSync('bash', [GOLIVE, gitDir, liveSha, REF], { encoding: 'utf8', env });
  assert.equal(bad.status, 2, 'the agent repo ref is not that commit'); assert.match(bad.stdout, /refs\/heads\/evolve-step9 is/);
  const r = spawnSync('bash', [GOLIVE, gitDir, newSha, REF], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /golive: 1: ok/); assert.match(r.stdout, /golive: 2: ok/);
  // an unrelated live: not an ancestor
  const st = JSON.parse(readFileSync(join(bin, 'state.json'), 'utf8')); st.live = newSha; st.paused = false; writeFileSync(join(bin, 'state.json'), JSON.stringify(st));
  const other = sh(`cd work && git checkout -q --orphan o && ${g} commit -q --allow-empty -m o && git rev-parse HEAD && git push -q ../agent.git HEAD:refs/heads/unrelated`);
  assert.equal(other.status, 0, other.stderr);
  const orphan = other.stdout.trim();
  st.live = newSha; writeFileSync(join(bin, 'state.json'), JSON.stringify(st));
  const no = spawnSync('bash', [GOLIVE, gitDir, orphan, 'unrelated'], { encoding: 'utf8', env });
  assert.equal(no.status, 3, no.stdout); assert.match(no.stdout, /not an ancestor/);
});
