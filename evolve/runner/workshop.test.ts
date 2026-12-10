import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attackerArgs, attackerSettings, cliSettings, engineerArgs, ideaArgs, ideaSettings, reviewerArgs, runAttacker, runEngineer, runIdea, runJudge, runProposer, runReviewer, runStepReviewer, WORKSHOP_DEFAULTS, ENGINEER_TOOLS, existingModifyFiles } from './workshop.ts';
import type { Exec, ExecOpts, RunResult } from './workshop.ts';
import { loadRules } from './gates.ts';
import { HANG_GUARD_MS } from './limits.ts';
import { LOG_OPTS } from '../guard/effects-docker.ts';

const RULES = loadRules();

/** a change dir with an exported tree: two existing files under modify: rules, one ordinary file */
function changeDir(extra: string[] = []): string {
  const d = mkdtempSync(join(tmpdir(), 'axion-ws-test-'));
  for (const f of ['server/test/a.test.ts', 'server/test/deep/b.test.ts', 'web/scripts/x.sh', 'web/src/c.ts', ...extra]) {
    mkdirSync(join(d, 'tree', f, '..'), { recursive: true });
    writeFileSync(join(d, 'tree', f), 'x');
  }
  return d;
}
const CHANGE = changeDir();
const EXISTING = ['server/test/a.test.ts', 'server/test/deep/b.test.ts', 'web/scripts/x.sh'];
const MODEL = 'claude-opus-5-5';
const mission = { id: 'M-7', title: 'Bigger button', text: 'Make it bigger', criteria: ['40px'] };

const CONSTRAINT_FLAGS = ['-p', '--model', MODEL, '--output-format', 'json', '--setting-sources', '', '--strict-mcp-config',
  '--disable-slash-commands', '--no-session-persistence', '--permission-mode', 'dontAsk'];

test('cliSettings: allow only the five file tools, scoped to /work', () => {
  const s = cliSettings(RULES) as { permissions: { allow: string[]; deny: string[] } };
  assert.deepEqual(s.permissions.allow, ['Read(//work/**)', 'Glob(//work/**)', 'Grep(//work/**)', 'Edit(//work/**)', 'Write(//work/**)']);
  assert.ok(!JSON.stringify(s).includes('Bash'));
});

test('cliSettings: Edit and Write denied directory-wide on every plain protected pattern, never on a modify: one (R27), and on git files', () => {
  const s = cliSettings(RULES, EXISTING) as { permissions: { deny: string[] } };
  const deny = s.permissions.deny;
  for (const r of RULES) {
    const p = r.replace(/^modify:/, '');
    const plain = !r.startsWith('modify:');
    assert.equal(deny.includes(`Edit(//work/${p})`), plain, `Edit ${r}`);
    assert.equal(deny.includes(`Write(//work/${p})`), plain, `Write ${r}`);
  }
  assert.ok(!deny.some((d) => /\((?:\/\/work\/)?(?:server\/test|web\/scripts)\/\*\*\)$/.test(d)), 'no directory-wide modify: deny');
  for (const p of ['.claude/**', '**/CLAUDE.md', '**/.mcp.json', '.github/**', '**/.vscode/**', '**/.cursor/**', '**/.idea/**', '**/*.code-workspace',
    '**/.devcontainer.json', 'web/docs/evolve/**', 'web/docs/improve/**', 'server/src/jobs/run-halts.ts', 'server/src/db.ts']) {
    assert.ok(deny.includes(`Write(//work/${p})`) && deny.includes(`Edit(//work/${p})`), `R26/R32/R33 ${p}`);
  }
  for (const p of ['**/.git/**', '**/.git*', '**/.gitattributes']) {
    assert.ok(deny.includes(`Edit(//work/${p})`) && deny.includes(`Write(//work/${p})`), p);
  }
});

test('R27: the existing files under modify: rules get exact Edit and Write denies, in order, nothing else', () => {
  const deny = (cliSettings(RULES, EXISTING) as { permissions: { deny: string[] } }).permissions.deny;
  for (const f of EXISTING) assert.ok(deny.includes(`Edit(//work/${f})`) && deny.includes(`Write(//work/${f})`), f);
  assert.ok(!deny.some((d) => d.includes('web/src/c.ts')));
  const none = (cliSettings(RULES) as { permissions: { deny: string[] } }).permissions.deny;
  assert.ok(!none.some((d) => d.includes('server/test/a.test.ts')));
});

test('R27: a path with characters outside [A-Za-z0-9_./@+-] (or not canonical) is refused', () => {
  for (const bad of ['server/test/a b.ts', 'server/test/a*.ts', 'server/test/[x].ts', 'server/test/a).ts', 'server/test/!a', 'server/test/a\\b', '/etc/x', 'server/test/../x', 'server/test/a\n.ts', 'server/test/ä.ts']) {
    assert.throws(() => cliSettings(RULES, [bad]), /unusable file name/, JSON.stringify(bad));
  }
  assert.doesNotThrow(() => cliSettings(RULES, ['server/test/@x/a+b_c-d.e.test.ts']));
});

test('R27: existingModifyFiles walks the tree (files and symlinks, not directories) with the guard globs', () => {
  const d = changeDir(['server/test/fixtures/data.json', 'server/testx/no.ts']);
  symlinkSync('/proc/self/environ', join(d, 'tree', 'server/test/link'));
  assert.deepEqual(existingModifyFiles(join(d, 'tree'), RULES), [
    'server/test/a.test.ts', 'server/test/deep/b.test.ts', 'server/test/fixtures/data.json', 'server/test/link', 'web/scripts/x.sh',
  ]);
});

test('R27: runEngineer refuses the run (no docker call) when a modify: file name is unusable or the tree is missing', async () => {
  const d = changeDir(['server/test/a b.test.ts']);
  const { exec, calls } = fakeExec();
  const r = await runEngineer({ changeDir: d, mission, attempt: 1 }, exec, cfg);
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /unusable file name/);
  const r2 = await runEngineer({ changeDir: '/nonexistent/axion-ws', mission, attempt: 1 }, exec, cfg);
  assert.equal(r2.ok, false);
  assert.match(r2.error ?? '', /tree/);
  assert.equal(calls.length, 0);
});

test('R27: a tree whose exact rules would not fit in one argv string refuses the run', async () => {
  const d = changeDir(Array.from({ length: 2600 }, (_, i) => `server/test/generated/file-${String(i).padStart(5, '0')}.test.ts`));
  const { exec, calls } = fakeExec();
  const r = await runEngineer({ changeDir: d, mission, attempt: 1 }, exec, cfg);
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /settings are too large/);
  assert.equal(calls.length, 0);
});

test('cliSettings: Read (which also governs Grep and Glob) is denied on /proc, /etc, /srv, /root, HOME and /tmp', () => {
  const deny = (cliSettings([]) as { permissions: { deny: string[] } }).permissions.deny;
  for (const d of ['proc', 'etc', 'srv', 'root', 'home/w', 'tmp']) {
    assert.ok(deny.includes(`Read(//${d})`) && deny.includes(`Read(//${d}/**)`), d);
  }
});

test('engineerArgs / reviewerArgs: exactly the constraint flags; tools Read,Edit,Write,Glob,Grep or none; no Bash', () => {
  const settings = cliSettings(RULES);
  assert.deepEqual(engineerArgs({ model: MODEL, settings }), [...CONSTRAINT_FLAGS, '--settings', JSON.stringify(settings), '--tools', 'Read,Edit,Write,Glob,Grep']);
  assert.deepEqual(reviewerArgs({ model: MODEL, settings }), [...CONSTRAINT_FLAGS, '--settings', JSON.stringify(settings), '--tools', '']);
  assert.equal(ENGINEER_TOOLS, 'Read,Edit,Write,Glob,Grep');
  for (const a of [engineerArgs({ model: MODEL, settings }), reviewerArgs({ model: MODEL, settings })]) {
    assert.ok(!a.some((x) => /bash|webfetch|websearch/i.test(x.replace(JSON.stringify(settings), ''))));
    assert.ok(!a.includes('--dangerously-skip-permissions') && !a.includes('--allowedTools'));
  }
  assert.throws(() => engineerArgs({ model: 'gpt; rm', settings }), /model/);
});

type Call = { cmd: string; args: string[]; opts?: ExecOpts };

/**
 * A recording fake Exec. `docker run` answers `runAnswer`; with `hang`, it only ends after a working `docker kill <name>`
 * (or `rm -f`). `killFails`: kill answers an error and stops nothing. `alive`: the container never goes away (rm -f fails,
 * inspect finds it). `runRejects`: the docker client itself fails (e.g. the backstop timeout).
 */
function fakeExec(o: { runAnswer?: Partial<RunResult>; hang?: boolean; killFails?: boolean; alive?: boolean; runRejects?: boolean; stillRunning?: boolean } = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let release: (() => void) | null = null;
  let running = false;
  const exec: Exec = {
    async run(cmd, args, opts) {
      calls.push({ cmd, args: [...args], ...(opts ? { opts } : {}) });
      if (args[0] === 'run') {
        if (o.runRejects) { running = true; throw new Error('docker run timed out after 1 ms'); }
        if (o.hang) {
          running = true;
          await new Promise<void>((r) => { release = r; });
          return { code: 137, stdout: '', stderr: '' };
        }
        if (o.stillRunning) running = true;
        return { code: 0, stdout: '', stderr: '', ...o.runAnswer };
      }
      if (args[0] === 'kill') {
        if (o.killFails || o.alive) return { code: 1, stdout: '', stderr: 'Error response from daemon: cannot kill container: timeout' };
        running = false; release?.();
      }
      if (args[0] === 'rm' && running) {
        if (o.alive) return { code: 1, stdout: '', stderr: 'Error response from daemon: could not remove' };
        running = false; release?.();
      }
      if (args[0] === 'container' && args[1] === 'inspect') {
        return running ? { code: 0, stdout: 'running\n', stderr: '' } : { code: 1, stdout: '', stderr: `Error: No such container: ${args[args.length - 1]}` };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
    sleep(ms, signal) {
      sleeps.push(ms);
      // the wall cap "expires" at once when the run hangs; a sleep without a signal (grace waits) ends at once
      if (o.hang || !signal) return Promise.resolve();
      return new Promise((r) => signal.addEventListener('abort', () => r(), { once: true }));
    },
  };
  return { exec, calls, sleeps };
}

const envelope = (result: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, num_turns: 3, permission_denials: [], ...extra });

const FAKE_SECRET = 'fk' + 'e'.repeat(20) + Date.now().toString(36);
const cfg = { ...WORKSHOP_DEFAULTS, image: 'axion-workshop:abc123def456', rules: RULES, secrets: [FAKE_SECRET], user: '987:982' };
/** every 12-character window of `secret` (what survives a cut through a value) */
const windows = (secret: string) => Array.from({ length: secret.length - 11 }, (_, i) => secret.slice(i, i + 12));

test('runEngineer: removes a leftover container, then the exact docker run argv; the prompt goes on stdin', async () => {
  const { exec, calls } = fakeExec({ runAnswer: { stdout: envelope('done <report>{"goal":"g"}</report>') } });
  const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 2, feedback: 'tsc failed' }, exec, cfg);
  assert.deepEqual(r, { ok: true, report: '{"goal":"g"}', timedOut: false, denials: 0 });
  assert.deepEqual(calls[0].args, ['rm', '-f', 'axion-workshop-M-7-a2']);
  const settings = cliSettings(RULES, EXISTING);
  assert.deepEqual(calls[1].cmd, 'docker');
  assert.deepEqual(calls[1].args, [
    'run', '--rm', '-i', '--name', 'axion-workshop-M-7-a2', '--network', 'axion-workshop', ...LOG_OPTS,
    '--user', '987:982', '--read-only', '--tmpfs', '/tmp', '--tmpfs', '/home/w', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '4g',
    '-v', `${CHANGE}/tree:/work`, '--env-file', '/srv/axion-evolve/secrets/workshop.env',
    '-e', 'HOME=/home/w', '-e', 'HTTPS_PROXY=http://axion-egress:3128', '-e', 'NO_PROXY=', '-e', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
    '-w', '/work', 'axion-workshop:abc123def456', 'claude', ...engineerArgs({ model: MODEL, settings }),
  ]);
  assert.match(calls[1].opts?.input ?? '', /Make it bigger/);
  assert.match(calls[1].opts?.input ?? '', /tsc failed/);
  assert.equal(calls.length, 2);
  assert.ok(!calls.some((c) => c.args.some((a) => a.includes('docker.sock') || a.includes('postgresql'))));
});

test('runEngineer: at the wall cap the container is killed (docker kill) and the result says timedOut', async () => {
  const { exec, calls } = fakeExec({ hang: true });
  const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, cfg);
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.equal(r.containerAlive, undefined);
  assert.deepEqual(calls.map((c) => c.args.slice(0, 2)), [['rm', '-f'], ['run', '--rm'], ['kill', 'axion-workshop-M-7-a1'], ['rm', '-f'], ['container', 'inspect']]);
  assert.equal(calls[4].args[calls[4].args.length - 1], 'axion-workshop-M-7-a1');
});

test('I5: a failed docker kill is retried, then rm -f; the container is confirmed gone with docker inspect', async () => {
  const { exec, calls } = fakeExec({ hang: true, killFails: true });
  const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, cfg);
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.equal(r.containerAlive, undefined);
  assert.deepEqual(calls.map((c) => c.args[0] === 'container' ? 'inspect' : c.args[0]), ['rm', 'run', 'kill', 'kill', 'rm', 'inspect']);
});

test('I5: a container that cannot be removed is a hard error (containerAlive), for a timeout and for a failed docker client', async () => {
  for (const mode of [{ hang: true, alive: true }, { runRejects: true, alive: true }]) {
    const { exec, calls } = fakeExec(mode);
    const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, cfg);
    assert.equal(r.ok, false);
    assert.equal(r.containerAlive, true);
    assert.match(r.error ?? '', /still exists.*do not use the tree/);
    assert.ok(calls.filter((c) => c.args[0] === 'container' && c.args[1] === 'inspect').length >= 2, 'inspected after each rm -f');
  }
  const rv = await runReviewer({ mission, diff: '+x\n' }, fakeExec({ hang: true, alive: true }).exec, cfg);
  assert.equal(rv.ok, false);
  assert.ok(rv.concerns.some((c) => /still exists/.test(c)));
});

test('I5: a failed docker client (not a timeout) is cleaned up the same way', async () => {
  const { exec, calls } = fakeExec({ runRejects: true });
  const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, cfg);
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, false);
  assert.equal(r.containerAlive, undefined);
  assert.deepEqual(calls.map((c) => c.args[0] === 'container' ? 'inspect' : c.args[0]), ['rm', 'run', 'kill', 'rm', 'inspect']);
});

test('I3: secret values (any form) are redacted from the CLI error and the reviewer concerns', async () => {
  const secret = 'pw' + 'a1b2c3d4e5f6a7b8';
  const scfg = { ...cfg, secrets: [secret] };
  const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, fakeExec({ runAnswer: { code: 1, stderr: `auth failed for ${secret} (${Buffer.from(secret).toString('hex')})` } }).exec, scfg);
  assert.ok(!(r.error ?? '').includes(secret) && !(r.error ?? '').includes(Buffer.from(secret).toString('hex')), r.error ?? '');
  assert.match(r.error ?? '', /\[redacted\]/);
  const rv = await runReviewer({ mission, diff: '+x\n' }, fakeExec({ runAnswer: { stdout: envelope(`{"ok": false, "concerns": ["it adds ${secret}"]}`) } }).exec, scfg);
  assert.deepEqual(rv, { ok: false, concerns: ['it adds [redacted]'] });
  const rv2 = await runReviewer({ mission, diff: '+x\n' }, fakeExec({ runAnswer: { code: 1, stderr: `bad ${secret}` } }).exec, scfg);
  assert.ok(!rv2.concerns.join(' ').includes(secret));
});

test('fix 2 I3: the raw stderr is redacted before it is cut (a secret across the 400-char tail leaves nothing of 12 chars)', async () => {
  const secret = 'pw' + 'Q7'.repeat(19);
  for (const filler of [380, 395, 390]) {
    const stderr = `auth failed: ${secret}${'.'.repeat(filler)}`;
    const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, fakeExec({ runAnswer: { code: 1, stderr } }).exec, { ...cfg, secrets: [secret] });
    for (const w of windows(secret)) assert.ok(!(r.error ?? '').includes(w), `filler ${filler}: window survived`);
  }
  const rv = await runReviewer({ mission, diff: '+x\n' }, fakeExec({ runAnswer: { code: 1, stderr: `x ${secret}${'.'.repeat(385)}` } }).exec, { ...cfg, secrets: [secret] });
  for (const w of windows(secret)) assert.ok(!rv.concerns.join(' ').includes(w));
});

test('fix 2 I3: a long or quote-bearing file name is redacted before it is cut or JSON-escaped', () => {
  const secret = 'pw' + 'Z9'.repeat(19);
  const quoted = 'pw"q\\' + 'R5'.repeat(8);
  for (const [name, sec] of [[`server/test/${'x'.repeat(95)}${secret} .ts`, secret], [`server/test/${quoted} .ts`, quoted]] as const) {
    let msg = '';
    try { cliSettings(RULES, [name], [sec]); } catch (e) { msg = (e as Error).message; }
    assert.match(msg, /unusable file name/);
    for (const w of windows(sec)) assert.ok(!msg.includes(w) && !msg.includes(JSON.stringify(w).slice(1, -1)), `window survived in: ${msg.slice(0, 60)}`);
  }
});

test('fix 2 (a): every non-ok CLI outcome is followed by kill + rm -f + inspect; a survivor is containerAlive', async () => {
  for (const answer of [{ code: 128, stdout: '', stderr: '' }, { code: 1, stdout: '', stderr: 'error during connect: lost connection' }, { stdout: 'not json' },
    { stdout: envelope('x', { is_error: true, subtype: 'error_during_execution' }) }]) {
    const { exec, calls } = fakeExec({ runAnswer: answer });
    const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, cfg);
    assert.equal(r.ok, false);
    assert.deepEqual(calls.map((c) => c.args[0] === 'container' ? 'inspect' : c.args[0]), ['rm', 'run', 'kill', 'rm', 'inspect'], JSON.stringify(answer));
  }
  const { exec, calls, sleeps } = fakeExec({ runAnswer: { code: 1, stderr: 'boom' }, alive: true, stillRunning: true });
  const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, cfg);
  assert.equal(r.containerAlive, true);
  assert.equal(calls.filter((c) => c.args[0] === 'container').length, 2);
  // (b) a 500 ms pause between the two rm -f / inspect rounds
  assert.ok(sleeps.includes(500), JSON.stringify(sleeps));
});

test('fix 2 (c): secrets are required (no silent empty default)', async () => {
  const { secrets: _drop, ...noSecrets } = cfg;
  const { exec, calls } = fakeExec();
  await assert.rejects(runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, noSecrets as typeof cfg), /secrets/);
  await assert.rejects(runReviewer({ mission, diff: '+x\n' }, exec, noSecrets as typeof cfg), /secrets/);
  await assert.rejects(runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, { ...cfg, secrets: [] }), /secrets/);
  assert.equal(calls.length, 0);
  assert.equal('secrets' in WORKSHOP_DEFAULTS, false);
});

test('runEngineer: a CLI error, unparsable output or a missing report block is not ok', async () => {
  for (const [answer, why] of [
    [{ code: 1, stdout: '', stderr: 'boom' }, /exit 1/],
    [{ stdout: 'not json' }, /unparsable/],
    [{ stdout: envelope('x', { is_error: true, subtype: 'error_max_turns' }) }, /error_max_turns/],
    [{ stdout: envelope('I changed things') }, /no report/],
  ] as const) {
    const { exec } = fakeExec({ runAnswer: answer });
    const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, cfg);
    assert.equal(r.ok, false);
    assert.equal(r.timedOut, false);
    assert.match(r.error ?? '', why);
  }
});

test('runEngineer: bad ids, attempts or change dirs are refused before any docker call', async () => {
  const { exec, calls } = fakeExec();
  await assert.rejects(runEngineer({ changeDir: '/w/x', mission: { ...mission, id: '../x' }, attempt: 1 }, exec, cfg), /mission id/);
  await assert.rejects(runEngineer({ changeDir: '/w/x', mission, attempt: 0 }, exec, cfg), /attempt/);
  await assert.rejects(runEngineer({ changeDir: 'rel/x', mission, attempt: 1 }, exec, cfg), /changeDir/);
  await assert.rejects(runEngineer({ changeDir: '/w/x:/etc', mission, attempt: 1 }, exec, cfg), /changeDir/);
  assert.equal(calls.length, 0);
});

test('runReviewer: no tools, no mount, diff on stdin; the JSON answer decides', async () => {
  const { exec, calls } = fakeExec({ runAnswer: { stdout: envelope('```json\n{"ok": false, "concerns": ["no test"]}\n```') } });
  const r = await runReviewer({ mission, diff: '+x\n', attempt: 1 }, exec, cfg);
  assert.deepEqual(r, { ok: false, concerns: ['no test'] });
  const run = calls.find((c) => c.args[0] === 'run')!;
  assert.ok(!run.args.includes('-v'));
  assert.equal(run.args[run.args.indexOf('--name') + 1], 'axion-workshop-M-7-a1-review');
  assert.deepEqual(run.args.slice(run.args.indexOf('claude') + 1), reviewerArgs({ model: MODEL, settings: cliSettings(RULES) }));
  assert.match(run.opts?.input ?? '', /\+x/);
});

test('runReviewer: unparsable, CLI failure, timeout or an oversized diff → not ok with a reason', async () => {
  const r1 = await runReviewer({ mission, diff: '+x\n' }, fakeExec({ runAnswer: { stdout: envelope('looks good to me') } }).exec, cfg);
  assert.equal(r1.ok, false);
  assert.ok(r1.concerns.length > 0);
  const r2 = await runReviewer({ mission, diff: '+x\n' }, fakeExec({ runAnswer: { code: 1, stderr: 'boom' } }).exec, cfg);
  assert.equal(r2.ok, false);
  const t = fakeExec({ hang: true });
  const r3 = await runReviewer({ mission, diff: '+x\n' }, t.exec, cfg);
  assert.equal(r3.ok, false);
  assert.ok(t.calls.some((c) => c.args[0] === 'kill'));
  const big = fakeExec();
  const r4 = await runReviewer({ mission, diff: 'x'.repeat(cfg.maxReviewDiff + 1) }, big.exec, cfg);
  assert.equal(r4.ok, false);
  assert.equal(big.calls.length, 0);
});

test('R31: the Workshop user comes from the config (axion-ws, looked up by the runner); no default, never uid 0', async () => {
  assert.equal('user' in WORKSHOP_DEFAULTS, false, 'no baked-in uid');
  const { user: _u, ...noUser } = cfg;
  for (const bad of [noUser as typeof cfg, { ...cfg, user: '0:0' }, { ...cfg, user: '1000' }, { ...cfg, user: '987:0' }, { ...cfg, user: '-u:1' }]) {
    const { exec, calls } = fakeExec();
    await assert.rejects(runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, exec, bad), /user/);
    await assert.rejects(runReviewer({ mission, diff: '+x\n' }, exec, bad), /user/);
    assert.equal(calls.length, 0);
  }
  const { exec, calls } = fakeExec({ runAnswer: { stdout: envelope('{"ok":true,"concerns":[]}') } });
  await runReviewer({ mission, diff: '+x\n' }, exec, cfg);
  const run = calls.find((c) => c.args[0] === 'run')!.args;
  assert.equal(run[run.indexOf('--user') + 1], '987:982');
});

// ---- step 3: Claude 1's usage limit (B8) and the effective engineer cap ----

test('a CLI envelope {is_error:true, result:"Claude AI usage limit reached|<epoch>"} → not ok with quota.until = epoch*1000; the shown error has no secret', async () => {
  const epoch = Math.floor(Date.now() / 1000) + 2 * 3600;
  const stdout = JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: `Claude AI usage limit reached|${epoch} ${FAKE_SECRET}` });
  const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, fakeExec({ runAnswer: { code: 1, stdout, stderr: `x ${FAKE_SECRET}` } }).exec, cfg);
  assert.equal(r.ok, false);
  assert.deepEqual(r.quota, { until: epoch * 1000 });
  assert.ok(!(r.error ?? '').includes(FAKE_SECRET), r.error);
  const rv = await runReviewer({ mission, diff: '+x\n' }, fakeExec({ runAnswer: { code: 1, stdout } }).exec, cfg);
  assert.equal(rv.ok, false);
  assert.deepEqual(rv.quota, { until: epoch * 1000 });
  assert.ok(!rv.concerns.join(' ').includes(FAKE_SECRET));
  // the raw stderr too (exit ≠ 0, no stdout); no epoch → now + 60 min (clamped)
  const t0 = Date.now();
  const s = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, fakeExec({ runAnswer: { code: 1, stderr: 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}' } }).exec, cfg);
  assert.equal(s.ok, false);
  assert.ok(s.quota && s.quota.until >= t0 + 60 * 60_000 && s.quota.until <= Date.now() + 60 * 60_000, JSON.stringify(s.quota));
});

test('a non-envelope stdout mentioning "429" or "ratelimit.ts" with exit 1 → not quota; a successful answer that mentions it is not quota either', async () => {
  for (const stdout of ['edited web/src/ratelimit.ts', 'HTTP 429 handling added', '{"partial": "429"']) {
    const r = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, fakeExec({ runAnswer: { code: 1, stdout } }).exec, cfg);
    assert.equal(r.ok, false);
    assert.equal(r.quota, undefined, stdout);
  }
  const ok = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, fakeExec({ runAnswer: { stdout: envelope('added ratelimit.ts for 429 usage limit reached <report>{"goal":"g"}</report>') } }).exec, cfg);
  assert.equal(ok.ok, true);
  assert.equal(ok.quota, undefined);
  const env = await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, fakeExec({ runAnswer: { stdout: envelope('usage limit reached', { is_error: false, subtype: 'error_max_turns' }) } }).exec, cfg);
  assert.equal(env.ok, false);
  assert.equal(env.quota, undefined, 'only an error envelope (is_error: true) is scanned');
});

test('runEngineer: the effective cap (capMs) is used when it is below the ceiling; never above cfg.engineerCapMs', async () => {
  const a = fakeExec({ runAnswer: { stdout: envelope('<report>{}</report>') } });
  await runEngineer({ changeDir: CHANGE, mission, attempt: 1, capMs: 7 * 60_000 }, a.exec, cfg);
  assert.ok(a.sleeps.includes(7 * 60_000), String(a.sleeps));
  const b = fakeExec({ runAnswer: { stdout: envelope('<report>{}</report>') } });
  await runEngineer({ changeDir: CHANGE, mission, attempt: 1, capMs: 99 * 60_000 }, b.exec, cfg);
  assert.ok(b.sleeps.includes(cfg.engineerCapMs) && !b.sleeps.includes(99 * 60_000), String(b.sleeps));
});

test('step 9 (S9-R4b): engineerMinutes 0 (noEngineerLimit): the clamp is the 4 h hang guard, not the host 30 min; without it the 30 min stay; never above 4 h', async () => {
  const run = async (o: { capMs?: number; noEngineerLimit?: true }) => {
    const x = fakeExec({ runAnswer: { stdout: envelope('<report>{}</report>') } });
    await runEngineer({ changeDir: CHANGE, mission, attempt: 1, ...o }, x.exec, cfg);
    return x;
  };
  assert.equal(cfg.engineerCapMs, 30 * 60_000);
  const a = await run({ capMs: HANG_GUARD_MS, noEngineerLimit: true });
  assert.ok(a.sleeps.includes(HANG_GUARD_MS), String(a.sleeps));
  const b = await run({ capMs: 45 * 60_000, noEngineerLimit: true });
  assert.ok(b.sleeps.includes(45 * 60_000), String(b.sleeps));
  const c = await run({ capMs: 99 * 60 * 60_000, noEngineerLimit: true });
  assert.ok(c.sleeps.includes(HANG_GUARD_MS) && !c.sleeps.includes(99 * 60 * 60_000), String(c.sleeps));
  // the flag without a usable capMs: the host 30 min (fail closed), never the hang guard
  for (const capMs of [undefined, Number.POSITIVE_INFINITY, Number.NaN, 0, -5]) {
    const d = await run({ ...(capMs === undefined ? {} : { capMs }), noEngineerLimit: true });
    assert.ok(d.sleeps.includes(30 * 60_000) && !d.sleeps.includes(HANG_GUARD_MS), `${capMs}: ${String(d.sleeps)}`);
  }
  // a set engineer limit: the host 30 min clamp as before
  const e = await run({ capMs: 45 * 60_000 });
  assert.ok(e.sleeps.includes(30 * 60_000) && !e.sleeps.includes(45 * 60_000), String(e.sleeps));
});

// ---- step 3 (Task 6): the GM's idea call and the idea judge ----

test('runIdea: read-only mount, tools Read,Glob,Grep, no Edit/Write allowed, exact argv; runJudge: no tools, no mount', async () => {
  const d = mkdtempSync(join(tmpdir(), 'axion-ws-idea-'));
  const ideaDir = join(d, 'idea-20261127120000', 'a1');
  mkdirSync(join(ideaDir, 'tree'), { recursive: true });
  const settings = ideaSettings() as { permissions: { allow: string[]; deny: string[] } };
  assert.deepEqual(settings.permissions.allow, ['Read(//work/**)', 'Glob(//work/**)', 'Grep(//work/**)']);
  assert.ok(settings.permissions.deny.includes('Edit(//**)') && settings.permissions.deny.includes('Write(//**)'));
  for (const dd of ['proc', 'etc', 'srv', 'root', 'home/w', 'tmp']) assert.ok(settings.permissions.deny.includes(`Read(//${dd}/**)`), dd);
  assert.ok(!settings.permissions.allow.some((a) => /^(Edit|Write|Bash)/.test(a)));
  assert.deepEqual(ideaArgs({ model: MODEL, settings }), [...CONSTRAINT_FLAGS, '--settings', JSON.stringify(settings), '--tools', 'Read,Glob,Grep']);

  const { exec, calls, sleeps } = fakeExec({ runAnswer: { stdout: envelope(`<ideas>[]</ideas> ${FAKE_SECRET}`) } });
  const r = await runIdea({ changeDir: ideaDir, prompt: 'the GM prompt' }, exec, cfg);
  assert.equal(r.ok, true);
  assert.equal(r.timedOut, false);
  assert.match(r.text, /<ideas>\[\]<\/ideas> \[redacted\]/, 'the answer is redacted');
  assert.deepEqual(calls[0].args, ['rm', '-f', 'axion-workshop-idea-20261127120000']);
  assert.deepEqual(calls[1].args, [
    'run', '--rm', '-i', '--name', 'axion-workshop-idea-20261127120000', '--network', 'axion-workshop', ...LOG_OPTS,
    '--user', '987:982', '--read-only', '--tmpfs', '/tmp', '--tmpfs', '/home/w', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '4g',
    '-v', `${ideaDir}/tree:/work:ro`, '--env-file', '/srv/axion-evolve/secrets/workshop.env',
    '-e', 'HOME=/home/w', '-e', 'HTTPS_PROXY=http://axion-egress:3128', '-e', 'NO_PROXY=', '-e', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
    '-w', '/work', 'axion-workshop:abc123def456', 'claude', ...ideaArgs({ model: MODEL, settings: ideaSettings() }),
  ]);
  assert.equal(calls[1].opts?.input, 'the GM prompt');
  assert.ok(sleeps.includes(10 * 60_000), `the idea call's cap is 10 min: ${sleeps}`);
  assert.equal(WORKSHOP_DEFAULTS.ideaCapMs, 10 * 60_000);
  assert.equal(WORKSHOP_DEFAULTS.judgeCapMs, 5 * 60_000);
  // the tree path must be <changes>/idea-<yyyymmddhhmmss>/a1 (F12); anything else is refused before docker
  const bad = fakeExec();
  for (const cd of [join(d, 'M-1', 'a1'), join(d, 'idea-2026', 'a1'), 'rel/idea-20261127120000/a1', `${ideaDir}:/etc`, join(d, 'idea-20261127120000', 'a2')]) {
    await assert.rejects(runIdea({ changeDir: cd, prompt: 'p' }, bad.exec, cfg), /changeDir/, cd);
  }
  assert.equal(bad.calls.length, 0);

  const j = fakeExec({ runAnswer: { stdout: envelope('{"ok": true, "concerns": []}') } });
  const jr = await runJudge({ prompt: 'judge this', name: 'idea-20261127120000-judge' }, j.exec, cfg);
  assert.deepEqual(jr, { ok: true, text: '{"ok": true, "concerns": []}', timedOut: false });
  const run = j.calls.find((c) => c.args[0] === 'run')!;
  assert.ok(!run.args.includes('-v'), 'no mount');
  assert.equal(run.args[run.args.indexOf('--name') + 1], 'axion-workshop-idea-20261127120000-judge');
  assert.equal(run.args[run.args.indexOf('-w') + 1], '/home/w');
  assert.deepEqual(run.args.slice(run.args.indexOf('claude') + 1), [...CONSTRAINT_FLAGS, '--settings', JSON.stringify(ideaSettings()), '--tools', '']);
  assert.equal(run.opts?.input, 'judge this');
  assert.ok(j.sleeps.includes(5 * 60_000), `the judge's cap is 5 min: ${j.sleeps}`);
  await assert.rejects(runJudge({ prompt: 'p', name: '../x' }, fakeExec().exec, cfg), /name/);
  // quota and a container that will not go away are reported; secrets are required
  const epoch = Math.floor(Date.now() / 1000) + 3600;
  const q = await runIdea({ changeDir: ideaDir, prompt: 'p' }, fakeExec({ runAnswer: { code: 1, stderr: `usage limit reached|${epoch}` } }).exec, cfg);
  assert.deepEqual([q.ok, q.quota], [false, { until: epoch * 1000 }]);
  const alive = await runJudge({ prompt: 'p', name: 'idea-20261127120000-judge' }, fakeExec({ hang: true, alive: true }).exec, cfg);
  assert.equal(alive.containerAlive, true);
  await assert.rejects(runIdea({ changeDir: ideaDir, prompt: 'p' }, fakeExec().exec, { ...cfg, secrets: [] }), /secrets/);
});

test('runStepReviewer: no tools, no mount, the prompt on stdin, the reviewer wall, the answer redacted; secrets are required', async () => {
  const { exec, calls, sleeps } = fakeExec({ runAnswer: { stdout: envelope(`## Critical\nNone. ${FAKE_SECRET}`) } });
  const r = await runStepReviewer(cfg, 'review this diff', exec, 'step-review-x1');
  assert.deepEqual(r, { ok: true, text: '## Critical\nNone. [redacted]', timedOut: false });
  const run = calls.find((c) => c.args[0] === 'run')!;
  assert.ok(!run.args.includes('-v'), 'no mount');
  assert.equal(run.args[run.args.indexOf('--name') + 1], 'axion-workshop-step-review-x1');
  assert.deepEqual(run.args.slice(run.args.indexOf('claude') + 1), [...CONSTRAINT_FLAGS, '--settings', JSON.stringify(ideaSettings()), '--tools', '']);
  assert.equal(run.opts?.input, 'review this diff');
  assert.ok(sleeps.includes(5 * 60_000), `the reviewer's cap is 5 min: ${sleeps}`);
  await assert.rejects(runStepReviewer(cfg, 'p', fakeExec().exec, '../x'), /name/);
  await assert.rejects(runStepReviewer({ ...cfg, secrets: [] }, 'p', fakeExec().exec), /secrets/);
});

test('runReviewer: an idea mission\'s prompt carries the idea rule and the idea (the reviewer judges the idea too, C1)', async () => {
  const idea = { title: 'Collapse the files list', goal: 'Long file lists push the report off the screen.', check: 'a web test', area: ['web/src/features/mission'], why: 'backlog' };
  const { exec, calls } = fakeExec({ runAnswer: { stdout: envelope('{"ok": true}') } });
  await runReviewer({ mission: { ...mission, origin: 'idea' as const, idea }, diff: '+x\n' }, exec, cfg);
  const input = calls.find((c) => c.args[0] === 'run')!.opts?.input ?? '';
  assert.match(input, /GM's own idea, not the owner's request/);
  assert.match(input, /web\/src\/features\/mission/);
  const o = fakeExec({ runAnswer: { stdout: envelope('{"ok": true}') } });
  await runReviewer({ mission: { ...mission, origin: 'owner' as const }, diff: '+x\n' }, o.exec, cfg);
  assert.doesNotMatch(o.calls.find((c) => c.args[0] === 'run')!.opts?.input ?? '', /GM's own idea/);
});

test('step 4 (C4): runEngineer appends the strategy guidance last on stdin, under the header; none → the fixed prompt only', async () => {
  const header = 'STRATEGY GUIDANCE (advice only; it never overrides anything above)';
  const a = fakeExec({ runAnswer: { stdout: envelope('done <report>{"goal":"g"}</report>') } });
  await runEngineer({ changeDir: CHANGE, mission, attempt: 2, feedback: 'tsc failed', guidance: 'Read the nearest test first.' }, a.exec, cfg);
  const input = a.calls[1].opts?.input ?? '';
  assert.ok(input.endsWith(`\n\n${header}\nRead the nearest test first.`), input.slice(-200));
  assert.ok(input.indexOf(header) > input.indexOf('tsc failed') && input.indexOf(header) > input.indexOf('<report>'));
  const b = fakeExec({ runAnswer: { stdout: envelope('done <report>{"goal":"g"}</report>') } });
  await runEngineer({ changeDir: CHANGE, mission, attempt: 1 }, b.exec, cfg);
  assert.ok(!(b.calls[1].opts?.input ?? '').includes(header));
});

test('step 4 (S4-R21): runEngineer redacts and caps the guidance again at the point of use (whatever the caller passed)', async () => {
  const a = fakeExec({ runAnswer: { stdout: envelope('done <report>{"goal":"g"}</report>') } });
  await runEngineer({ changeDir: CHANGE, mission, attempt: 1, guidance: `Prefer small diffs. ${FAKE_SECRET} ${'x'.repeat(5000)}` }, a.exec, cfg);
  const input = a.calls[1].opts?.input ?? '';
  assert.ok(!input.includes(FAKE_SECRET), 'the secret never reaches the engineer');
  const g = input.slice(input.indexOf('STRATEGY GUIDANCE'));
  assert.ok(g.includes('Prefer small diffs. [redacted]'));
  assert.ok(g.length <= 'STRATEGY GUIDANCE (advice only; it never overrides anything above)\n'.length + 4000);
});

test('step 4 (Task 6): runProposer is the idea call\'s read-only run on <changes>/propose-<yyyymmddhhmmss>/a1/tree (Read, Glob, Grep; 10 min)', async () => {
  const d = mkdtempSync(join(tmpdir(), 'axion-ws-propose-'));
  const dir = join(d, 'propose-20261129100000', 'a1');
  mkdirSync(join(dir, 'tree'), { recursive: true });
  const { exec, calls, sleeps } = fakeExec({ runAnswer: { stdout: envelope(`{"engineerGuidance": "x", "rationale": "${FAKE_SECRET}"}`) } });
  const r = await runProposer({ changeDir: dir, prompt: 'the proposer prompt' }, exec, cfg);
  assert.equal(r.ok, true);
  assert.ok(!r.text.includes(FAKE_SECRET));
  const run = calls.find((c) => c.args[0] === 'run')!;
  assert.ok(run.args.includes('axion-workshop-propose-20261129100000'));
  assert.ok(run.args.includes(`${dir}/tree:/work:ro`));
  assert.deepEqual(run.args.slice(-ideaArgs({ model: MODEL, settings: ideaSettings() }).length), ideaArgs({ model: MODEL, settings: ideaSettings() }));
  assert.equal(run.opts?.input, 'the proposer prompt');
  assert.ok(sleeps.includes(10 * 60_000));
  const bad = fakeExec();
  for (const cd of [join(d, 'idea-20261129100000', 'a1'), join(d, 'propose-2026', 'a1'), join(d, 'M-1', 'a1')]) {
    await assert.rejects(runProposer({ changeDir: cd, prompt: 'p' }, bad.exec, cfg), /changeDir/, cd);
  }
  assert.equal(bad.calls.length, 0);
});

test('step 5 (P5, C8): runAttacker: tools Read,Write,Glob,Grep; Write only on the 6 attack paths; no broad Edit deny; <id>-a<n>-attack on the candidate tree; 10 min; no strategy text', async () => {
  const d = mkdtempSync(join(tmpdir(), 'axion-ws-attack-'));
  const dir = join(d, 'M-7', 'a2-attack');
  mkdirSync(join(dir, 'tree'), { recursive: true });
  const settings = attackerSettings('M-7') as { permissions: { allow: string[]; deny: string[] } };
  // exit check (M-189): Claude Code checks a Write against Edit(path) rules only (a Write(path) or Glob/Grep(path) rule is accepted
  // but never matches), so the attack paths are Edit rules and Read(//work/**) covers Glob and Grep; the tool list has no Edit
  assert.deepEqual(settings.permissions.allow, ['Read(//work/**)',
    'Edit(//work/web/scripts/attack-M-7-1.mjs)', 'Edit(//work/server/test/attack-M-7-1.test.ts)', 'Edit(//work/web/scripts/attack-M-7-2.mjs)',
    'Edit(//work/server/test/attack-M-7-2.test.ts)', 'Edit(//work/web/scripts/attack-M-7-3.mjs)', 'Edit(//work/server/test/attack-M-7-3.test.ts)']);
  assert.ok(!settings.permissions.allow.some((a) => /^(Write|Glob|Grep|Bash)/.test(a)), 'no rule that never matches, no shell');
  assert.ok(settings.permissions.allow.filter((a) => a.startsWith('Edit(')).every((a) => /^Edit\(\/\/work\/(web\/scripts|server\/test)\/attack-M-7-[123]\.(mjs|test\.ts)\)$/.test(a)), 'Edit only on the exact attack paths');
  assert.ok(!settings.permissions.deny.some((x) => /^(Edit|Write)\(/.test(x)), 'no Edit/Write deny (a directory deny refuses new files too, R27)');
  for (const dd of ['proc', 'etc', 'srv', 'root', 'home/w', 'tmp']) assert.ok(settings.permissions.deny.includes(`Read(//${dd}/**)`), dd);
  assert.deepEqual(attackerArgs({ model: MODEL, settings }), [...CONSTRAINT_FLAGS, '--settings', JSON.stringify(settings), '--tools', 'Read,Write,Glob,Grep']);
  assert.throws(() => attackerSettings('M-7/../x'), /M-<n>/);

  const { exec, calls, sleeps } = fakeExec({ runAnswer: { stdout: envelope(`wrote web/scripts/attack-M-7-1.mjs ${FAKE_SECRET}`) } });
  const m7 = { ...mission, origin: 'owner' as const };
  const r = await runAttacker({ changeDir: dir, mission: m7, attempt: 2, diff: '+export const x = 1;', ownTests: ['web/scripts/x-check.mjs'] }, exec, cfg);
  assert.deepEqual(r, { ok: true, text: 'wrote web/scripts/attack-M-7-1.mjs [redacted]', timedOut: false });
  assert.deepEqual(calls[0].args, ['rm', '-f', 'axion-workshop-M-7-a2-attack']);
  const run = calls[1].args;
  assert.equal(run[run.indexOf('--name') + 1], 'axion-workshop-M-7-a2-attack');
  assert.equal(run[run.indexOf('-v') + 1], `${dir}/tree:/work`, 'read-write: it writes its attack files');
  assert.deepEqual(run.slice(run.indexOf('claude') + 1), attackerArgs({ model: MODEL, settings: attackerSettings('M-7') }));
  const input = calls[1].opts?.input ?? '';
  assert.match(input, /web\/scripts\/attack-M-7-3\.mjs/);
  assert.match(input, /x-check\.mjs/);
  assert.match(input, /resolveBase\(\) in web\/scripts\/_base\.mjs/);
  assert.match(input, /Every test must PASS on a correct implementation/);
  assert.ok(!input.includes('STRATEGY GUIDANCE'), 'no strategy text');
  assert.ok(sleeps.includes(10 * 60_000), `the attacker's cap is 10 min: ${sleeps}`);
  assert.equal(WORKSHOP_DEFAULTS.attackerCapMs, 600_000);
  // only <changes>/<mission>/a<n>-attack of this mission and attempt; never the engineer's a<n>
  const bad = fakeExec();
  for (const cd of [join(d, 'M-7', 'a2'), join(d, 'M-8', 'a2-attack'), join(d, 'M-7', 'a1-attack'), 'rel/M-7/a2-attack', `${dir}:/etc`]) {
    await assert.rejects(runAttacker({ changeDir: cd, mission: m7, attempt: 2, diff: '', ownTests: [] }, bad.exec, cfg), /changeDir/, cd);
  }
  assert.equal(bad.calls.length, 0);
});

test('step 5 (C7): runJudge takes a lower wall cap (the referee: 2 min), never above judgeCapMs', async () => {
  const j = fakeExec({ runAnswer: { stdout: envelope('{"verdict": "invalid", "reason": "x"}') } });
  await runJudge({ prompt: 'p', name: 'M-7-a1-referee-1', capMs: 120_000 }, j.exec, cfg);
  assert.ok(j.sleeps.includes(120_000), `${j.sleeps}`);
  const k = fakeExec({ runAnswer: { stdout: envelope('{}') } });
  await runJudge({ prompt: 'p', name: 'M-7-a1-referee-1', capMs: 99 * 60_000 }, k.exec, cfg);
  assert.ok(k.sleeps.includes(5 * 60_000), `${k.sleeps}`);
});
