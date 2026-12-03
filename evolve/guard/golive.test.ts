// evolve/golive.sh (evolution step 9, design §4) with fake `axion-evolve`, `axion-guard`, `systemctl`, `git`, `id` and an
// install.sh on PATH: a JSON state, a call log and one-shot failure injection (`failOnce`, matched as a prefix of the logged
// call), like install-lib.test.ts. No real systemd, Guard, runner or install.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const GOLIVE = new URL('../golive.sh', import.meta.url).pathname;

const OLD = '4b1cd0260628d34c9b682b8a1f437d90a6a467a5';
const MID = '5c2de1371739e45dac793c9b2a548e1b7a578b6b';
const NEW = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432';
const OTHER = '1111111111111111111111111111111111111111';
const REF = 'evolve-step9';
const LOG_PREFIX = 'FAKE_LOG';

/** One node script, invoked under the names axion-evolve, axion-guard, systemctl, git, id and install.sh (by basename). */
const FAKE = `#!/usr/bin/env node
const NEW_SHA = '${NEW}';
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
/** polls the runner stays busy for: each \`axion-evolve status\` call counts one (the guard's status does not); at 0 the "while waiting" events happen */
const busy = () => (st.busyPolls || 0) > 0;
const tick = () => {
  if ((st.busyPolls || 0) > 0) { st.busyPolls--; if (st.busyPolls === 0) { st.guardPending = false; if (st.liveAfterWait) st.live = st.liveAfterWait;
    if (st.foreignPause) { st.paused = true; st.pausedWhy = st.foreignPause; } if (st.quotaAfterWait) st.quota = true; if (st.unfinishedAfterWait) { st.unfinished = true; st.guardPending = true; } if (st.liftPause) st.paused = false; } }
};

if (me === 'id') say(String(st.uid ?? 0) + '\\n');
if (me === 'axion-evolve') {
  if (a[0] === 'status') {
    st.statusCalls = (st.statusCalls || 0) + 1; if (st.failStatusNth === st.statusCalls) die('status unreadable');
    if (st.statusFailAfterResume && st.resumedOnce) { st.statusFailAfterResume = false; die('status unreadable'); }
    const was = busy(); tick();
    if (st.noPausedLineAfterResume && st.resumedOnce) say('quota pause: no\\nrunner lock: free\\nguard: idle\\n');
    say('paused: ' + (st.paused ? 'YES (' + st.pausedWhy + ')' : 'no') + '\\n'
      + 'quota pause: ' + (st.quota ? 'until 2026-12-03T09:00:00.000Z (usage limit)' : 'no') + '\\n' + 'runner lock: ' + (was ? 'held by pid 1263716' : 'free') + '\\n'
      + 'guard: ' + (was && st.busyKind === 'guard' ? 'deploying (its lock is held)' : 'idle') + '\\n' + 'changes today: 3\\n');
  }
  if (a[0] === 'pause') { st.paused = true; st.pausedWhy = 'paused by the owner at 2026-12-03T05:00:00.000Z: ' + a.slice(1).join(' '); say(''); }
  if (a[0] === 'resume') { st.resumedOnce = true; st.paused = false; st.quota = false; if (st.pendingOutcome && st.outcomeDelayMs) { /* the runner measures it a little after the resume */
      const line = JSON.stringify({ at: 'x', event: 'outcome', mission: st.pendingOutcome, outcome: 'kept' }) + '\\n';
      require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => require("fs").appendFileSync(process.argv[1], process.argv[2]), +process.argv[3])', process.env.FAKE_HISTORY, line, String(st.outcomeDelayMs)], { detached: true, stdio: 'ignore' }).unref();
    }
    say(''); }
}
if (me === 'axion-guard') {
  if (a[0] === 'status') {
    const deploying = st.busyKind === 'guard' && busy();
    const markerOn = st.unfinished || ((st.unfinishedForCalls || 0) > 0 && (st.unfinishedForCalls--, true));
    say('active slot: green\\n  image:    4b1cd0260628-20261203T044350Z\\n  commit:   ' + st.live + '\\n  checks:   5130 passed (3 skipped)\\n'
      + 'previous:   4d66b7f42346-20261203T035412Z (commit 4d66b7f423467def178d6a16794ec179a0facb40)\\nfront port: 5190\\ndatabase:   axion\\n'
      // like the real status: a running deploy prints the pending line AND the UNFINISHED DEPLOY line (the Guard writes deploying at every step)
      + (st.guardPending || deploying ? 'pending (deploy in progress): front port 5190, database axion\\n' : '')
      + (markerOn || deploying ? 'UNFINISHED DEPLOY of ' + NEW_SHA + ' at step switch (started 2026-12-03T05:00:00.000Z): run \`axion-guard rollback\`\\n' : 'no deploy in progress\\n'));
  }
  if (a[0] === 'deploy') {
    st.deployArgs = a;
    if (st.deployDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, st.deployDelayMs);
    if (st.deployFails) die('deploy failed: rolled back to ' + st.live);
    st.live = a[a.indexOf('--approve') + 1]; say('deployed\\n');
  }
}
if (me === 'install.sh') { if (st.installDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, st.installDelayMs); st.installed = a[1]; say('install: done (guard ' + a[1] + ')\\n'); }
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
  uid?: number; live: string; installed?: string; paused?: boolean; pausedWhy?: string; quota?: boolean; quotaAfterWait?: boolean; unfinishedAfterWait?: boolean; liftPause?: boolean; statusFailAfterResume?: boolean; noPausedLineAfterResume?: boolean; failStatusNth?: number; statusCalls?: number; unfinishedForCalls?: number; resumedOnce?: boolean; foreignPause?: string;
  unfinished?: boolean; pendingOutcome?: string; outcomeDelayMs?: number; installDelayMs?: number; deployDelayMs?: number; runner?: string; busyPolls?: number; busyKind?: string;
  guardPending?: boolean; liveAfterWait?: string; deployFails?: boolean; failOnce?: string[]; refs: Record<string, Record<string, string>>;
  commits: string[]; lineage: string[]; stoppedWhileBusy?: boolean; stoppedPaused?: boolean; startedPaused?: boolean; reloads?: number;
  deployArgs?: string[];
};

const OWNER_PAUSE = 'paused by the owner at 2026-12-03T03:59:57.643Z';
const base = (over: Partial<State> = {}): State => ({
  live: OLD, installed: OLD, paused: false, runner: 'started', failOnce: [],
  refs: { '/agent.git': { [`refs/heads/${REF}`]: NEW } }, commits: [OLD, MID, NEW], lineage: [OLD, MID, NEW], ...over,
});

function world(s: State, env: Record<string, string> = {}, history: object[] = []) {
  const d = mkdtempSync(join(tmpdir(), 'guard-golive-'));
  writeFileSync(join(d, LOG_PREFIX), '');
  for (const b of ['axion-evolve', 'axion-guard', 'systemctl', 'git', 'id', 'install.sh']) { writeFileSync(join(d, b), FAKE); chmodSync(join(d, b), 0o755); }
  writeFileSync(join(d, 'state.json'), JSON.stringify(s));
  writeFileSync(join(d, 'runner-history.jsonl'), history.map((h) => JSON.stringify(h) + '\n').join(''));
  const envOf = (): Record<string, string> => ({ PATH: `${d}:${process.env.PATH}`, FAKE_STATE: join(d, 'state.json'), FAKE_LOG: join(d, LOG_PREFIX), FAKE_HISTORY: join(d, 'runner-history.jsonl'),
    EVOLVE_ROOT: d, GOLIVE_LOG: join(d, 'golive.log'), AGENT_REPO: '/agent.git', INSTALL_SH: join(d, 'install.sh'), GOLIVE_POLL_S: '0.02', GOLIVE_WAIT_S: '5', ...env });
  const spawnAsync = (args: string[] = ['/repo/.git', NEW, REF]) => {
    const c = spawn('bash', [GOLIVE, ...args], { env: envOf(), detached: true });
    let out = ''; c.stdout.on('data', (b) => { out += b; }); c.stderr.on('data', () => {});
    const done = new Promise<{ code: number | null; out: string; last: string }>((res) => c.on('close', (code) => res({ code, out, last: out.trim().split('\n').at(-1) ?? '' })));
    return { pid: c.pid as number, done, out: () => out };
  };
  const run = (args: string[] = ['/repo/.git', NEW, REF]) => {
    const r = spawnSync('bash', [GOLIVE, ...args], { encoding: 'utf8', env: envOf() });
    const lines = r.stdout.trim().split('\n');
    return { code: r.status, out: r.stdout, err: r.stderr, last: lines.at(-1) ?? '' };
  };
  return {
    dir: d,
    run,
    spawnAsync,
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
  const w = world(base({ paused: true, pausedWhy: OWNER_PAUSE }));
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
  assert.match(r.out, /timed out after 0\.3s \(deploy in progress or its state unreadable\)/);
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

const FOREIGN = 'paused by the owner at 2026-12-03T05:00:00.000Z: 2 rolled back in a row';
const has = (log: string[], l: string) => log.includes(l);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms = 8000) { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout waiting'); await sleep(20); } }

// ---- C1: resume only a pause that is still golive's and only without a quota pause ---------------------------------------
test('C1: the runner paused itself (rolled back in a row) during the wait: golive does not resume it', () => {
  const w = world(base({ busyPolls: 2, foreignPause: FOREIGN }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(has(w.log(), 'axion-evolve resume'), false, 'no resume of a pause that is not golive\'s');
  assert.equal(w.state().paused, true); assert.equal(w.state().live, NEW);
  assert.match(r.out, /golive: 9: not resumed: the pause is no longer golive's/);
  assert.match(r.last, /\(exit 0\)\. Host: runner started; PAUSED by someone else during golive \(paused: YES \(.*2 rolled back in a row\)\); golive did not resume it;/);
});

test('C1: an owner pause that replaced golive\'s during the wait is not resumed', () => {
  const w = world(base({ busyPolls: 2, foreignPause: 'paused by the owner at 2026-12-03T05:00:00.000Z' }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(has(w.log(), 'axion-evolve resume'), false); assert.equal(w.state().paused, true);
});

test('C1: a quota pause that started during the wait is not cleared: golive\'s own pause stays, the last line says why', () => {
  const w = world(base({ busyPolls: 2, quotaAfterWait: true }));
  const r = w.run();
  assert.equal(r.code, 5, r.err + r.out);
  assert.equal(has(w.log(), 'axion-evolve resume'), false); assert.equal(w.state().quota, true); assert.equal(w.state().paused, true);
  assert.match(r.out, /golive: 9: not resumed: a quota pause is active/);
  assert.match(r.last, /golive did not resume.*\(exit 5\)\. Host: runner started; PAUSED by golive and NOT resumed: a quota pause is active/);
});

test('C1 on the exit-3-after-wait path: a foreign pause is not resumed either', () => {
  const w = world(base({ busyPolls: 2, foreignPause: FOREIGN, liveAfterWait: OTHER, lineage: [OLD, MID, NEW, OTHER], commits: [OLD, MID, NEW, OTHER] }));
  const r = w.run();
  assert.equal(r.code, 3);
  assert.equal(has(w.log(), 'axion-evolve resume'), false); assert.equal(w.state().paused, true);
  assert.match(r.last, /PAUSED by someone else during golive/);
});

test('C1: the pause was lifted by someone else meanwhile: no resume call, reported', () => {
  const w = world(base({ busyPolls: 2, liftPause: true }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(has(w.log(), 'axion-evolve resume'), false);
  assert.match(r.last, /not paused \(the pause was lifted by someone else during golive\)/);
});

// ---- I1 -----------------------------------------------------------------------------------------------------------------
test('I1: an unreadable axion-evolve status at step 3 refuses (exit 2) before pausing', () => {
  const w = world(base({ failOnce: ['axion-evolve status'] }));
  const r = w.run();
  assert.equal(r.code, 2);
  assert.match(r.out, /golive: 3: refused: cannot tell whether the runner is paused/);
  assert.equal(sideEffects(w.log()).length, 0, 'nothing paused, stopped or installed');
});

// ---- I2: signals -------------------------------------------------------------------------------------------------------
test('I2: SIGHUP during the install and SIGINT during the deploy (sent to the whole process group): golive finishes, exit 0, says so', async () => {
  const w = world(base({ installDelayMs: 700, deployDelayMs: 700 }), { GOLIVE_POLL_S: '0.02' });
  const c = w.spawnAsync();
  await until(() => w.log().some((l) => l.startsWith('install.sh ')));
  process.kill(-c.pid, 'SIGHUP');
  await until(() => w.log().some((l) => l.startsWith('axion-guard deploy')));
  process.kill(-c.pid, 'SIGINT');
  const r = await c.done;
  assert.equal(r.code, 0, r.out);
  const st = w.state();
  assert.equal(st.installed, NEW); assert.equal(st.live, NEW); assert.equal(st.paused, false); assert.equal(st.runner, 'started');
  assert.match(r.out, /golive: signal: received and ignored/);
  assert.match(r.last, /\(exit 0\)\. Host: runner started; not paused.* 2 signal\(s\) received and ignored/);
  assert.match(readFileSync(join(w.dir, 'golive.log'), 'utf8'), /install: done/, 'the install output went to the log');
});

test('I2: SIGTERM during the wait (before step 6): final state line, exit 130, nothing stopped, the pause stays', async () => {
  const w = world(base({ busyPolls: 1_000_000 }), { GOLIVE_WAIT_S: '60' });
  const c = w.spawnAsync();
  await until(() => c.out().includes('golive: 3: paused')); // deterministic: the signal arrives after golive has noted its pause
  process.kill(c.pid, 'SIGTERM');
  const r = await c.done;
  assert.equal(r.code, 130, r.out);
  assert.match(r.last, /interrupted before anything was stopped.*\(exit 130\)\. Host: runner running \(untouched\); PAUSED by golive/);
  assert.equal(w.log().some((l) => l.startsWith('systemctl')), false); assert.equal(w.state().paused, true);
});

// ---- I3: the outcome of a change that just went live --------------------------------------------------------------------
const END_LIVE = { event: 'end', mission: 'M-9', outcome: 'live', commit: OLD };

test('I3: a live change without an outcome line, golive\'s own pause: resume, wait for the line, pause again, wait idle, then go live', () => {
  const hist = [END_LIVE, { event: 'outcome', mission: 'M-8', outcome: 'kept' }]; // an outcome of ANOTHER mission does not count
  const w = world(base({ pendingOutcome: 'M-9', outcomeDelayMs: 400 }), {}, hist);
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  const pauseLine = `axion-evolve pause golive ${NEW.slice(0, 12)}`;
  assert.deepEqual(sideEffects(w.log()), [pauseLine, 'axion-evolve resume', pauseLine, 'systemctl stop axion-evolve', `install.sh /repo/.git ${NEW}`,
    `axion-guard deploy ${REF} --approve ${NEW} --approve-base ${OLD}`, 'systemctl daemon-reload', 'systemctl start axion-evolve', 'axion-evolve resume']);
  assert.match(r.out, /golive: 4: waiting for the outcome of M-9/);
  assert.match(readFileSync(join(w.dir, 'runner-history.jsonl'), 'utf8'), /"event":"outcome","mission":"M-9"/);
  assert.equal(w.state().paused, false);
});

test('I3: an outcome line already there (same mission, after the end line): no extra resume', () => {
  const w = world(base(), {}, [END_LIVE, { event: 'outcome', mission: 'M-9', outcome: 'kept' }]);
  const r = w.run();
  assert.equal(r.code, 0);
  assert.equal(sideEffects(w.log()).filter((l) => l === 'axion-evolve resume').length, 1, 'only the final resume');
});

test('I3: the owner had paused: no resume, a warning that the change goes unmeasured, the deploy goes on', () => {
  const w = world(base({ paused: true, pausedWhy: OWNER_PAUSE, pendingOutcome: 'M-9', outcomeDelayMs: 400 }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /golive: 4: WARNING: M-9 went live and has no outcome line yet; the runner is paused by someone else/);
  assert.equal(w.log().filter((l) => l.startsWith('axion-evolve resume') || l.startsWith('axion-evolve pause')).length, 0);
  assert.equal(w.state().live, NEW); assert.equal(w.state().paused, true);
});

test('I3: the outcome line never comes: after GOLIVE_OUTCOME_WAIT_S golive pauses again, warns and goes on', () => {
  const w = world(base({ pendingOutcome: 'M-9' }), { GOLIVE_OUTCOME_WAIT_S: '0.3' }, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /golive: 4: WARNING: no outcome line for M-9 after 0\.3s; going on/);
  const pauseLine = `axion-evolve pause golive ${NEW.slice(0, 12)}`;
  assert.deepEqual(sideEffects(w.log()).slice(0, 4), [pauseLine, 'axion-evolve resume', pauseLine, 'systemctl stop axion-evolve']);
  assert.equal(w.state().live, NEW);
});

test('I3: the overall GOLIVE_WAIT_S runs out while waiting for the outcome: exit 4, paused again, nothing stopped', () => {
  const w = world(base({ pendingOutcome: 'M-9' }), { GOLIVE_WAIT_S: '0.5', GOLIVE_OUTCOME_WAIT_S: '30' }, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 4, r.out);
  assert.equal(w.log().some((l) => l.startsWith('systemctl')), false);
  assert.equal(w.state().paused, true);
  assert.match(r.last, /\(exit 4\)\. Host: runner running \(untouched\); PAUSED by golive/);
});

// ---- fix round 2 ---------------------------------------------------------------------------------------------------------
test('N1: a healthy Guard deploy (pending line AND UNFINISHED DEPLOY line, guard: deploying) is waited through at step 2 and in the wait', () => {
  const w = world(base({ busyPolls: 6, busyKind: 'guard' }), { GOLIVE_WAIT_S: '30' });
  const r = w.run();
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /UNFINISHED/);
  assert.equal(w.state().stoppedWhileBusy, false);
  assert.deepEqual(sideEffects(w.log()).slice(0, 2), [`axion-evolve pause golive ${NEW.slice(0, 12)}`, 'systemctl stop axion-evolve']);
});

test('N1: a marker that shows for one read only (a deploy just ending) is not stale: step 2 reads twice', () => {
  const w = world(base({ unfinishedForCalls: 1 }));
  const r = w.run();
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /UNFINISHED/);
});

test('N2: the status is unreadable right after the outcome wait: golive does not pause over it and does not resume: exit 4', () => {
  const w = world(base({ pendingOutcome: 'M-9', outcomeDelayMs: 300, statusFailAfterResume: true }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /golive: 4: cannot tell whether the runner is paused/);
  assert.deepEqual(sideEffects(w.log()), [`axion-evolve pause golive ${NEW.slice(0, 12)}`, 'axion-evolve resume']);
  assert.match(r.last, /\(exit 4\)\. Host: runner running \(untouched\); pause state unknown/);
});

test('exit 5 for golive\'s own pause left in place when the status is unreadable at step 9 (same end state as a failed resume)', () => {
  const w = world(base({ failStatusNth: 3 })); // status calls: step 3, one idle poll, then step 9's resume_checked
  const r = w.run();
  assert.equal(r.code, 5, r.out);
  assert.equal(has(w.log(), 'axion-evolve resume'), false);
  assert.match(r.last, /golive did not resume.*\(exit 5\)\. Host: runner started; pause state unknown/);
  assert.equal(w.state().live, NEW);
});

test('paused_now: a readable status without a paused: line is "cannot tell" (exit 4), not "not paused"', () => {
  const w = world(base({ pendingOutcome: 'M-9', outcomeDelayMs: 300, noPausedLineAfterResume: true }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /cannot tell whether the runner is paused/);
  assert.deepEqual(sideEffects(w.log()), [`axion-evolve pause golive ${NEW.slice(0, 12)}`, 'axion-evolve resume']);
});

// ---- minors -------------------------------------------------------------------------------------------------------------
test('M1: a KILLED deploy (pending line + UNFINISHED DEPLOY line, Guard lock free) at step 2: exit 4 at once, nothing changed', () => {
  const w = world(base({ unfinished: true, guardPending: true }));
  const r = w.run();
  assert.equal(r.code, 4);
  assert.match(r.out, /golive: 2: refused: axion-guard status shows an UNFINISHED DEPLOY while the Guard is idle.*the owner must look/);
  assert.equal(sideEffects(w.log()).length, 0);
});

test('M1: the UNFINISHED DEPLOY marker alone (no pending line, Guard idle) at step 2: exit 4, nothing changed', () => {
  const w = world(base({ unfinished: true }));
  const r = w.run();
  assert.equal(r.code, 4);
  assert.equal(sideEffects(w.log()).length, 0);
});

test('M1: a deploy killed during the wait (pending + UNFINISHED DEPLOY, Guard idle): exit 4 after two polls (paused, nothing stopped)', () => {
  const w = world(base({ busyPolls: 2, unfinishedAfterWait: true }), { GOLIVE_WAIT_S: '30' });
  const r = w.run();
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /golive: 4: axion-guard status shows an UNFINISHED DEPLOY while the Guard is idle/);
  assert.equal(w.log().some((l) => l.startsWith('systemctl')), false); assert.equal(w.state().paused, true);
});

test('M5: GOLIVE_POLL_S, GOLIVE_WAIT_S and GOLIVE_OUTCOME_WAIT_S must be positive numbers (exit 2, nothing runs)', () => {
  for (const env of [{ GOLIVE_POLL_S: 'abc' }, { GOLIVE_WAIT_S: '0' }, { GOLIVE_WAIT_S: '-5' }, { GOLIVE_POLL_S: '1e3' }]) {
    const w = world(base(), env);
    const r = w.run();
    assert.equal(r.code, 2, JSON.stringify(env) + r.out);
    assert.match(r.out, /must be a positive number/);
    assert.equal(w.log().length, 0);
  }
});

test('M6: a live commit reading "unknown" is "cannot read the live commit", not "merge evolve/main first"', () => {
  const w = world(base({ live: 'unknown' }));
  const r = w.run();
  assert.equal(r.code, 3);
  assert.match(r.out, /golive: 2: refused: cannot read the live commit/); assert.doesNotMatch(r.out, /merge evolve\/main first/);
  assert.equal(sideEffects(w.log()).length, 0);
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
    INSTALL_SH: join(bin, 'install.sh'), GOLIVE_POLL_S: '0.02', GOLIVE_WAIT_S: '5', EVOLVE_ROOT: bin, GOLIVE_LOG: join(bin, 'golive.log'), FAKE_HISTORY: join(bin, 'h') };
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
