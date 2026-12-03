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
    if (st.foreignPause) { st.paused = true; st.pausedWhy = st.foreignPause; } if (st.quotaAfterWait) st.quota = true; if (st.unfinishedAfterWait) { st.unfinished = true; st.guardPending = true; } if (st.pendingAfterWait) st.guardPending = true; if (st.liftPause) st.paused = false; } }
};

if (me === 'id') say(String(st.uid ?? 0) + '\\n');
if (me === 'axion-evolve') {
  if (a[0] === 'status') {
    st.statusCalls = (st.statusCalls || 0) + 1; if (st.failStatusNth === st.statusCalls) die('status unreadable');
    const was = busy(); tick();
    say('paused: ' + (st.paused ? 'YES (' + st.pausedWhy + ')' : 'no') + '\\n'
      + 'quota pause: ' + (st.quota ? 'until 2026-12-03T09:00:00.000Z (usage limit)' : 'no') + '\\n' + 'runner lock: ' + (was ? 'held by pid 1263716' : 'free') + '\\n'
      + 'guard: ' + (was && st.busyKind === 'guard' ? 'deploying (its lock is held)' : 'idle') + '\\n' + 'changes today: 3\\n');
  }
  if (a[0] === 'pause') { st.paused = true; st.pausedWhy = 'paused by the owner at 2026-12-03T05:00:00.000Z: ' + a.slice(1).join(' '); say(''); }
  if (a[0] === 'resume') { st.paused = false; st.quota = false; say(''); }
  if (a[0] === 'outcome' && a[1] === '--now') {
    /* the runner's outcome --now: busy (exit 4) for outcomeBusy calls; an older runner (exit 2, usage); a refusal (outcomeExit); else the
       newest live change without an outcome line gets outcomeVerdict (default kept) and, when reverted, a revert_filed line */
    st.outcomeCalls = (st.outcomeCalls || 0) + 1; st.outcomePausedAt = st.outcomePausedAt || []; st.outcomePausedAt.push(!!st.paused);
    if ((st.outcomeBusy || 0) > 0) { st.outcomeBusy--; die('axion-evolve outcome --now: the runner lock is held (a change or an approve is running); try again later', 4); }
    if (st.outcomeOld) die('axion-evolve: unknown command "outcome"\\nusage: axion-evolve <command>', 2);
    if (st.outcomeExit) die('axion-evolve outcome --now: refused: paused in Settings › Evolution', st.outcomeExit);
    const H = process.env.FAKE_HISTORY;
    const rows = fs.readFileSync(H, 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l));
    let i = -1; rows.forEach((r, k) => { if (r.event === 'end' && r.outcome === 'live') i = k; });
    const m = i >= 0 ? rows[i].mission : null;
    if (st.outcomeNull || !m || rows.slice(i + 1).some((r) => r.event === 'outcome' && r.mission === m)) say(JSON.stringify({ mission: null }) + '\\n');
    const v = st.outcomeVerdict || 'kept';
    fs.appendFileSync(H, JSON.stringify({ at: 'x', event: 'outcome', mission: m, outcome: v }) + '\\n');
    if (st.outcomeFailAfterLine) die('axion-evolve outcome --now: outcomes.jsonl: EIO', 1); /* the history line is written first */
    if (v === 'reverted') fs.appendFileSync(H, JSON.stringify({ at: 'x', event: 'outcome', mission: m, outcome: 'revert_filed', revertMission: 'M-70' }) + '\\n');
    say(JSON.stringify({ mission: m, outcome: v, ...(v === 'reverted' ? { revert: 'M-70' } : {}) }) + '\\n');
  }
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
    /* a Guard double fault: its rollback failed too, state.json keeps the deploy (pending + deploying) */
    if (st.deployDoubleFault) { st.unfinished = true; st.guardPending = true; die('advance failed and liveSha() failed too: state.json keeps deploying step record'); }
    if (st.deployFails) die('deploy failed: rolled back to ' + st.live);
    st.live = a[a.indexOf('--approve') + 1]; say('deployed\\n');
  }
}
if (me === 'install.sh' && st.installRefuse === 'early') { process.stderr.write('install: the runner is running (axion-evolve.service, or an axion-evolve once/approve holding /srv/axion-evolve/runner.lock); stop it first (systemctl stop axion-evolve), then start it again after the install\\n'); process.exit(2); }
if (me === 'install.sh' && st.installRefuse === 'late') { process.stdout.write('== 0. the native site is retired\\n'); process.stderr.write("install: refused: the slots' user axion must not be a login account (see above)\\n"); process.exit(2); }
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
  uid?: number; live: string; installed?: string; paused?: boolean; pausedWhy?: string; quota?: boolean; quotaAfterWait?: boolean; unfinishedAfterWait?: boolean; pendingAfterWait?: boolean; liftPause?: boolean; failStatusNth?: number; statusCalls?: number; unfinishedForCalls?: number; foreignPause?: string;
  outcomeBusy?: number; outcomeOld?: boolean; outcomeExit?: number; outcomeVerdict?: string; outcomeFailAfterLine?: boolean; outcomeNull?: boolean; outcomeCalls?: number; outcomePausedAt?: boolean[]; deployDoubleFault?: boolean;
  unfinished?: boolean; installDelayMs?: number; deployDelayMs?: number; runner?: string; busyPolls?: number; busyKind?: string;
  guardPending?: boolean; liveAfterWait?: string; deployFails?: boolean; failOnce?: string[]; refs: Record<string, Record<string, string>>;
  commits: string[]; lineage: string[]; stoppedWhileBusy?: boolean; stoppedPaused?: boolean; startedPaused?: boolean; reloads?: number;
  deployArgs?: string[]; installRefuse?: 'early' | 'late';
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
const PAUSE_LINE = `axion-evolve pause golive ${NEW.slice(0, 12)}`;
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

test('M5 (final review): a leftover pending line alone (no UNFINISHED DEPLOY line, Guard idle) on two reads at step 2: exit 4 at once with the owner message, nothing changed', () => {
  const w = world(base({ guardPending: true }), { GOLIVE_WAIT_S: '30' });
  const t0 = Date.now();
  const r = w.run();
  assert.equal(r.code, 4, r.out);
  assert.ok(Date.now() - t0 < 10_000, 'not a wait until GOLIVE_WAIT_S');
  assert.match(r.out, /golive: 2: refused: axion-guard status shows 'pending \(deploy in progress\)' without an UNFINISHED DEPLOY line while the Guard is idle.*the owner must look/);
  assert.deepEqual(sideEffects(w.log()), []);
  assert.match(r.last, /refused, nothing changed \(exit 4\)/);
});

test('M5: a pending line alone that shows up during the wait (Guard idle) on two polls: exit 4 (paused, nothing stopped)', () => {
  const w = world(base({ busyPolls: 2, pendingAfterWait: true }), { GOLIVE_WAIT_S: '30' });
  const r = w.run();
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /golive: 4: axion-guard status shows 'pending \(deploy in progress\)' without an UNFINISHED DEPLOY line/);
  assert.equal(w.log().some((l) => l.startsWith('systemctl')), false); assert.equal(w.state().paused, true);
  assert.match(r.last, /gave up: nothing stopped, nothing installed \(exit 4\)\. Host: runner running \(untouched\); PAUSED by golive/);
});

test('M5: a pending line during a running deploy (guard: deploying) is still waited through', () => {
  const w = world(base({ busyPolls: 4, busyKind: 'guard', guardPending: true }), { GOLIVE_WAIT_S: '30' });
  const r = w.run();
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /pending \(deploy in progress\)' without/);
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

test('F5: install.sh refuses before changing anything (exit 2, its runner-running line): exit 6, but the text says nothing was changed and to run golive again; no "mixed tree" wording; no deploy, no start', () => {
  const w = world(base({ installRefuse: 'early' }));
  const r = w.run();
  assert.equal(r.code, 6);
  assert.match(r.out, /golive: 7: install\.sh refused before changing anything \(the runner is running \(axion-evolve\.service, or an axion-evolve once\/approve holding .*runner\.lock\)/);
  assert.match(r.last, /^golive: install\.sh refused before changing anything \(the runner is running .*\); the runner stays stopped and paused; run golive again \(exit 6\)\. Host: runner stopped; PAUSED by golive; installed = unchanged.*live = 4b1cd0260628\.$/);
  assert.doesNotMatch(r.out, /mixed|do not restart anything|install\.sh FAILED/);
  assert.deepEqual(sideEffects(w.log()), [`axion-evolve pause golive ${NEW.slice(0, 12)}`, 'systemctl stop axion-evolve', `install.sh /repo/.git ${NEW}`]);
  const st = w.state(); assert.equal(st.paused, true); assert.equal(st.runner, 'stopped');
});

test('F5: an install.sh exit 2 after its first step (a changed tree: a refused login user) keeps the "mixed tree" text', () => {
  const w = world(base({ installRefuse: 'late' }));
  const r = w.run();
  assert.equal(r.code, 6);
  assert.match(r.out, /golive: 7: install\.sh FAILED/);
  assert.match(r.last, /the tree may be mixed|send this output to Claude Code, do not restart anything/);
  assert.doesNotMatch(r.last, /refused before changing anything/);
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

test('exit 7 and the re-install of live fails too: the runner stays stopped (a mixed tree must not run); M2: the last line states the end state exactly', () => {
  const w = world(base({ deployFails: true, failOnce: [`install.sh /repo/.git ${OLD}`] }));
  const r = w.run();
  assert.equal(r.code, 7);
  assert.match(r.out, /golive: 8: re-install of live 4b1cd0260628 FAILED/);
  assert.equal(w.log().some((l) => l === 'systemctl start axion-evolve'), false, 'never started');
  assert.equal(w.state().runner, 'stopped'); assert.equal(w.state().paused, true);
  assert.equal(r.last, 'golive: deploy failed (the Guard rolled back: live is still 4b1cd0260628) and the re-install of live failed; the runner stays stopped and paused; '
    + 'send this output to Claude Code (exit 7). Host: runner stopped; PAUSED by golive; installed = UNKNOWN (9f8e7d6c5b4a if install.sh refused before changing anything, '
    + 'else partly 4b1cd0260628); live = 4b1cd0260628.');
  assert.doesNotMatch(r.last, /mixed/);
});

test('M2: a Guard double fault (the deploy fails and axion-guard status still shows the deploy): no re-install, runner stopped and paused, installed = new, live as the Guard shows it', () => {
  const w = world(base({ deployDoubleFault: true }));
  const r = w.run();
  assert.equal(r.code, 7, r.out);
  assert.deepEqual(sideEffects(w.log()), [PAUSE_LINE, 'systemctl stop axion-evolve', `install.sh /repo/.git ${NEW}`, `axion-guard deploy ${REF} --approve ${NEW} --approve-base ${OLD}`]);
  assert.equal(w.log().filter((l) => l.startsWith('install.sh ')).length, 1, 'only the install of the new commit: the re-install is not tried');
  assert.equal(w.log().some((l) => l === 'systemctl start axion-evolve'), false, 'never started');
  const st = w.state(); assert.equal(st.runner, 'stopped'); assert.equal(st.paused, true); assert.equal(st.installed, NEW);
  assert.match(r.out, /golive: 8: axion-guard deploy FAILED and the Guard did not settle \(deploy state pending, live 4b1cd0260628\); no re-install/);
  assert.doesNotMatch(r.out, /rolled back to live .* by itself/);
  assert.equal(r.last, 'golive: deploy failed and the Guard did not settle; the runner stays stopped and paused; the owner looks at axion-guard status '
    + '(axion-guard rollback once no deploy runs); send this output to Claude Code (exit 7). Host: runner stopped; PAUSED by golive; installed = 9f8e7d6c5b4a '
    + '(the re-install of 4b1cd0260628 was not tried: the Guard did not settle); live = not settled (axion-guard status: commit 4b1cd0260628, deploy state pending).');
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

// ---- I3 / final review I1: the outcome of a change that just went live, measured while paused (axion-evolve outcome --now) --------
const END_LIVE = { event: 'end', mission: 'M-9', outcome: 'live', commit: OLD };
const historyOf = (w: { dir: string }) => readFileSync(join(w.dir, 'runner-history.jsonl'), 'utf8');

test('I1: a live change without an outcome line (kept): measured with outcome --now while paused (no resume before the deploy), then go live', () => {
  const hist = [END_LIVE, { event: 'outcome', mission: 'M-8', outcome: 'kept' }]; // an outcome of ANOTHER mission does not count
  const w = world(base(), {}, hist);
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(sideEffects(w.log()), [PAUSE_LINE, 'systemctl stop axion-evolve', `install.sh /repo/.git ${NEW}`,
    `axion-guard deploy ${REF} --approve ${NEW} --approve-base ${OLD}`, 'systemctl daemon-reload', 'systemctl start axion-evolve', 'axion-evolve resume']);
  const st = w.state();
  assert.equal(st.outcomeCalls, 1); assert.deepEqual(st.outcomePausedAt, [true], 'measured while paused');
  assert.ok(w.log().indexOf('axion-evolve outcome --now') < w.log().indexOf('systemctl stop axion-evolve'));
  assert.match(r.out, /golive: 4: M-9 went live and has no outcome line yet: measuring it while paused/);
  assert.match(r.out, /golive: 4: outcome of M-9: \{"mission":"M-9","outcome":"kept"\}/);
  assert.match(historyOf(w), /"event":"outcome","mission":"M-9","outcome":"kept"/);
  assert.equal(st.paused, false); assert.equal(st.live, NEW);
});

test('I1: the outcome is reverted (a revert was filed): golive resumes only its own pause and exits 3 before step 6', () => {
  const w = world(base({ outcomeVerdict: 'reverted' }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 3, r.out);
  assert.deepEqual(sideEffects(w.log()), [PAUSE_LINE, 'axion-evolve resume']);
  assert.equal(w.log().some((l) => l.startsWith('systemctl') || l.startsWith('install.sh') || l.startsWith('axion-guard deploy')), false);
  assert.equal(w.state().paused, false); assert.equal(w.state().live, OLD);
  assert.match(r.last, /^golive: a revert was filed for M-9; let it land, then merge evolve\/main and run golive again \(exit 3\)\. Host: runner running \(untouched\); not paused \(golive resumed its own pause\)/);
});

test('I1: reverted under the owner\'s pause: measured anyway (the pause does not block it), not resumed, exit 3', () => {
  const w = world(base({ paused: true, pausedWhy: OWNER_PAUSE, outcomeVerdict: 'reverted' }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 3, r.out);
  assert.deepEqual(w.state().outcomePausedAt, [true]);
  assert.deepEqual(sideEffects(w.log()), []);
  assert.equal(w.state().paused, true);
  assert.match(r.last, /a revert was filed for M-9; let it land.*\(exit 3\)\. Host: runner running \(untouched\); paused \(already paused before golive; left as it was\)/);
});

test('I1: the runner lock is busy for outcome --now at first, then free: retried, then measured, and golive goes on', () => {
  const w = world(base({ outcomeBusy: 3 }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(w.state().outcomeCalls, 4);
  assert.match(historyOf(w), /"mission":"M-9","outcome":"kept"/);
  assert.equal(w.state().live, NEW);
});

test('I1: the runner lock is never free for outcome --now: exit 4 when GOLIVE_WAIT_S runs out (paused, nothing stopped)', () => {
  const w = world(base({ outcomeBusy: 1_000_000 }), { GOLIVE_WAIT_S: '0.4' }, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /golive: 4: timed out after 0\.4s: the runner lock stayed held, so M-9 was not measured/);
  assert.deepEqual(sideEffects(w.log()), [PAUSE_LINE]);
  assert.equal(w.state().paused, true);
  assert.match(r.last, /\(exit 4\)\. Host: runner running \(untouched\); PAUSED by golive/);
});

test('I1: an installed runner older than step 9 (no outcome --now: exit 2): a warning that the change goes unmeasured, and golive goes on (the step 9 go-live itself)', () => {
  const w = world(base({ outcomeOld: true }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /golive: 4: WARNING: the installed runner has no 'axion-evolve outcome --now' \(older than step 9\): M-9 goes unmeasured/);
  assert.equal(sideEffects(w.log()).filter((l) => l === 'axion-evolve resume').length, 1, 'only the final resume');
  assert.equal(w.state().live, NEW);
});

test('I1: outcome --now refused (exit 1, e.g. the Settings pause): a warning with its reason, and golive goes on', () => {
  const w = world(base({ outcomeExit: 1 }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /golive: 4: WARNING: M-9 was not measured \(axion-evolve outcome --now exit 1: axion-evolve outcome --now: refused: paused in Settings › Evolution\); it goes unmeasured/);
  assert.equal(w.state().live, NEW);
});

test('I1: outcome --now wrote a reverted line and then failed (exit 1): still exit 3 before step 6 (the history line is the truth)', () => {
  const w = world(base({ outcomeVerdict: 'reverted', outcomeFailAfterLine: true }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 3, r.out);
  assert.doesNotMatch(historyOf(w), /revert_filed/, 'only the reverted line was written');
  assert.deepEqual(sideEffects(w.log()), [PAUSE_LINE, 'axion-evolve resume']);
  assert.match(r.last, /^golive: a revert was filed for M-9; let it land, then merge evolve\/main and run golive again \(exit 3\)/);
});

test('I1: outcome --now exit 0 with {mission: null} while M-9 still has no outcome line: a warning that it goes unmeasured, and golive goes on', () => {
  const w = world(base({ outcomeNull: true }), {}, [END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /golive: 4: WARNING: M-9 still has no outcome line \(\{"mission":null\}\); it goes unmeasured/);
  assert.equal(w.state().live, NEW);
});

test('I1: an outcome line already there (same mission, after the end line): outcome --now is not called', () => {
  const w = world(base(), {}, [END_LIVE, { event: 'outcome', mission: 'M-9', outcome: 'kept' }]);
  const r = w.run();
  assert.equal(r.code, 0);
  assert.equal(w.state().outcomeCalls, undefined);
  assert.equal(sideEffects(w.log()).filter((l) => l === 'axion-evolve resume').length, 1, 'only the final resume');
});

test('I1: an older reverted line of the mission (before its newest live end) does not stop golive', () => {
  const w = world(base(), {}, [{ event: 'end', mission: 'M-9', outcome: 'live', commit: MID }, { event: 'outcome', mission: 'M-9', outcome: 'reverted' }, END_LIVE]);
  const r = w.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(w.state().outcomeCalls, 1);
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

test('exit 5 for golive\'s own pause left in place when the status is unreadable at step 9 (same end state as a failed resume)', () => {
  const w = world(base({ failStatusNth: 3 })); // status calls: step 3, one idle poll, then step 9's resume_checked
  const r = w.run();
  assert.equal(r.code, 5, r.out);
  assert.equal(has(w.log(), 'axion-evolve resume'), false);
  assert.match(r.last, /golive did not resume.*\(exit 5\)\. Host: runner started; pause state unknown/);
  assert.equal(w.state().live, NEW);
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

test('M5: GOLIVE_POLL_S and GOLIVE_WAIT_S must be positive numbers (exit 2, nothing runs)', () => {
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

// ---- step 11: S11-R4 (one at a time; takes over an earlier golive's own pause) and S11-R5 (every line in the log) ----------------
const EARLIER = 'paused by the owner at 2026-12-03T05:00:00.000Z: golive 0123456789ab';
const NEW12 = NEW.slice(0, 12);
const pauseCalls = (log: string[]) => log.filter((l) => l.startsWith('axion-evolve pause') || l.startsWith('axion-evolve resume'));

/** a second process that holds $EVOLVE_ROOT/golive.lock (flock) until it is killed */
async function holdLock(dir: string) {
  const c = spawn('bash', ['-c', `exec 9>"${dir}/golive.lock"; flock 9; echo held; exec sleep 60`], { detached: true });
  let out = ''; c.stdout.on('data', (b) => { out += b; });
  await until(() => out.includes('held'));
  return { release: () => { try { process.kill(-(c.pid as number), 'SIGKILL'); } catch { /* gone */ } } };
}

test('S11-R4: a golive that runs while another holds golive.lock exits 2 at once with a clear line, before any pause or other call', async () => {
  const w = world(base());
  const h = await holdLock(w.dir);
  try {
    const r = w.run();
    assert.equal(r.code, 2, r.err + r.out);
    assert.match(r.out, /golive: 0: refused: another golive is running \(it holds .*golive\.lock\); wait for it to finish; nothing changed/);
    assert.match(r.last, /\(exit 2\)/);
    assert.deepEqual(w.log(), [], 'no axion-evolve, axion-guard, systemctl or install call at all');
    assert.match(readFileSync(join(w.dir, 'golive.log'), 'utf8'), /another golive is running/, 'and the refusal is in the log');
  } finally { h.release(); }
  // the lock goes with the process that held it: the next golive runs
  await new Promise((res) => setTimeout(res, 100));
  const again = w.run();
  assert.equal(again.code, 0, again.err + again.out);
});

test('S11-R4: a finished golive releases the lock (a second run right after is not refused), also after a refusal', () => {
  const w = world(base({ uid: 1000 }));
  assert.equal(w.run().code, 2);
  assert.doesNotMatch(w.run().out, /another golive/);
});

test('S11-R4: the pause of an earlier golive (no quota pause) is taken over: golive pauses with its own reason, says so, and resumes it at the end', () => {
  const w = world(base({ paused: true, pausedWhy: EARLIER }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(pauseCalls(w.log()), [PAUSE_LINE, 'axion-evolve resume']);
  assert.match(r.out, /golive: 3: took over the pause of an earlier golive \(0123456789ab\)/);
  assert.doesNotMatch(r.out, /already paused/);
  assert.equal(w.state().paused, false); assert.equal(w.state().live, NEW);
  assert.match(r.out, /golive: 9: resumed \(golive's own pause\)/);
  assert.match(r.last, /\(exit 0\)\. Host: runner started; not paused \(golive resumed its own pause\)/);
});

test('S11-R4: the taken-over pause is checked like golive\'s own: a pause that replaced it during the wait (the owner\'s, the runner\'s) is not resumed', () => {
  for (const why of ['paused by the owner at 2026-12-03T05:00:00.000Z: stop for lunch', 'paused after 2 rolled back in a row (golive 0123456789abc)']) {
    const w = world(base({ paused: true, pausedWhy: EARLIER, busyPolls: 2, foreignPause: why }));
    const r = w.run();
    assert.equal(r.code, 0, r.err + r.out);
    assert.deepEqual(pauseCalls(w.log()), [PAUSE_LINE], why);
    assert.equal(w.state().paused, true);
    assert.match(r.out, /golive: 9: not resumed: the pause is no longer golive's/);
  }
});

test('S11-R4: the pause of an earlier golive with a quota pause active is left alone, as today: no pause, no resume', () => {
  const w = world(base({ paused: true, pausedWhy: EARLIER, quota: true }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(pauseCalls(w.log()), []);
  assert.equal(w.state().paused, true); assert.equal(w.state().quota, true);
  assert.match(r.out, /was already paused/);
  assert.doesNotMatch(r.out, /took over/);
  assert.match(r.last, /paused \(already paused before golive; left as it was\)/);
});

test('S11-R4: any other pause reason is left alone (the owner\'s, the runner\'s, a golive-like tail that is not <12 lowercase hex>)', () => {
  for (const why of [OWNER_PAUSE, 'paused by the owner at 2026-12-03T05:00:00.000Z: golive', 'paused by the owner at 2026-12-03T05:00:00.000Z: golive 0123456789a',
    'paused by the owner at 2026-12-03T05:00:00.000Z: golive 0123456789abc', 'paused by the owner at 2026-12-03T05:00:00.000Z: golive 0123456789AB',
    'paused by the owner at 2026-12-03T05:00:00.000Z: golive 0123456789ab and more', 'paused after 2 rolled back changes in a row',
    'stop everything, golive 0123456789ab', 'paused by the owner at 2026-12-03T05:00:00.000Z: stop for the day: golive 0123456789ab']) {
    const w = world(base({ paused: true, pausedWhy: why }));
    const r = w.run();
    assert.equal(r.code, 0, r.err + r.out);
    assert.deepEqual(pauseCalls(w.log()), [], why);
    assert.equal(w.state().paused, true, why);
    assert.doesNotMatch(r.out, /took over/);
  }
});

test('S11-R4: exit 7 after a takeover still ends paused (the pause is golive\'s own reason, never resumed on the failure path)', () => {
  const w = world(base({ paused: true, pausedWhy: EARLIER, deployFails: true }));
  const r = w.run();
  assert.equal(r.code, 7, r.err + r.out);
  assert.deepEqual(pauseCalls(w.log()), [PAUSE_LINE]);
  assert.equal(w.state().paused, true);
  assert.match(w.state().pausedWhy ?? '', new RegExp(`: golive ${NEW12}$`));
  assert.match(r.out, /took over the pause of an earlier golive/);
});

test('S11-R4: the takeover pause command fails: exit 2, the earlier pause is untouched and reported as not golive\'s to resume', () => {
  const w = world(base({ paused: true, pausedWhy: EARLIER, failOnce: ['axion-evolve pause'] }));
  const r = w.run();
  assert.equal(r.code, 2, r.err + r.out);
  assert.equal(w.state().paused, true); assert.equal(w.state().pausedWhy, EARLIER);
  assert.deepEqual(sideEffects(w.log()).filter((l) => !l.startsWith('axion-evolve pause')), []);
  assert.doesNotMatch(r.last, /not paused by golive/);
});

test('S11-R5: every golive: line (each step and the final one) is on the terminal and in the log, in order; the install and deploy output is in it too', () => {
  const w = world(base({ busyPolls: 2 }));
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  const logText = readFileSync(join(w.dir, 'golive.log'), 'utf8');
  const shown = r.out.split('\n').filter((l) => l.startsWith('golive:'));
  assert.ok(shown.length >= 10);
  assert.deepEqual(logText.split('\n').filter((l) => l.startsWith('golive:')), shown, 'the same lines in the same order, the final line last');
  assert.equal(shown.at(-1), r.last);
  assert.match(logText, /install: done/);
  assert.equal((logText.match(/golive: 6: log of the install and the deploy/g) ?? []).length, 1, 'a line is not written twice');
});

test('S11-R5: a refusal before step 1 and a numeric-argument refusal are logged as well; without GOLIVE_LOG the default is $EVOLVE_ROOT/golive-<sha12>.log', () => {
  const w = world(base({ uid: 1000 }));
  const r = w.run();
  assert.equal(r.code, 2);
  assert.deepEqual(readFileSync(join(w.dir, 'golive.log'), 'utf8').split('\n').filter(Boolean), r.out.trim().split('\n'));
  const d = world(base({ paused: false }), { GOLIVE_LOG: '' });
  // an empty GOLIVE_LOG counts as unset (${GOLIVE_LOG:-…}): the default name under the root
  const e = d.run();
  assert.equal(e.code, 0, e.err + e.out);
  assert.match(readFileSync(join(d.dir, `golive-${NEW12}.log`), 'utf8'), /golive: done: .*\(exit 0\)/);
  const bad = world(base(), { GOLIVE_POLL_S: 'x' }).run();
  assert.equal(bad.code, 2); assert.match(bad.last, /refused, nothing changed/);
});

test('S11-R5: an unwritable log falls back to a temporary file and golive still runs', () => {
  const w = world(base(), { GOLIVE_LOG: '/proc/nope/golive.log' });
  const r = w.run();
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /golive: done: /);
});

test('S11-R4: run_critical\'s children (the install, the tail that shows the log) do not hold the lock: a kill -9 of golive cannot leave it held', () => {
  const w = world(base());
  const wrap = join(w.dir, 'install-wrap.sh');
  // a wrapper in place of install.sh: after the tail has started it lists the open fds of itself and of every process that tails the log
  writeFileSync(wrap, `#!/usr/bin/env bash
sleep 0.4
{ echo "install: $(ls /proc/$$/fd | tr '\\n' ' ')"
  for p in /proc/[0-9]*; do tr '\\0' ' ' <"$p/cmdline" 2>/dev/null | grep -q "^tail -c.*golive.log" && echo "tail: $(ls "$p/fd" | tr '\\n' ' ')"; done; } >"${w.dir}/fds"
exec "${join(w.dir, 'install.sh')}" "$@"
`);
  chmodSync(wrap, 0o755);
  const r = spawnSync('bash', [GOLIVE, '/repo/.git', NEW, REF], { encoding: 'utf8', env: { PATH: `${w.dir}:${process.env.PATH}`, FAKE_STATE: join(w.dir, 'state.json'), FAKE_LOG: join(w.dir, LOG_PREFIX), FAKE_HISTORY: join(w.dir, 'runner-history.jsonl'),
    EVOLVE_ROOT: w.dir, GOLIVE_LOG: join(w.dir, 'golive.log'), AGENT_REPO: '/agent.git', INSTALL_SH: wrap, GOLIVE_POLL_S: '0.02', GOLIVE_WAIT_S: '5' } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const lines = readFileSync(join(w.dir, 'fds'), 'utf8').trim().split('\n');
  assert.ok(lines.some((l) => l.startsWith('install: ')) && lines.some((l) => l.startsWith('tail: ')), `both were seen: ${lines.join(' | ')}`);
  for (const l of lines) assert.ok(!l.slice(l.indexOf(':') + 1).trim().split(/\s+/).includes('9'), `fd 9 (the lock) is closed in: ${l}`);
});
