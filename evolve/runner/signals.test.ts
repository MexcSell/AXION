// Signals for the GM's idea call (signals.ts): bounded, redacted, no mission text or chat (C1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { boundSignals, SIGNAL_BOUNDS } from './signals.ts';
import type { RawSignals } from './signals.ts';
import type { CliSignals, HistoryEntry } from './loop.ts';
import { secretForms } from './gates.ts';

const SECRET = ['sk', 'ant', 'oat01', randomBytes(24).toString('base64url')].join('-');
const sha = (n: number) => n.toString(16).padStart(40, 'a');
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const noCli: CliSignals = { halts: [], missions: [] };
const raw = (o: Partial<RawSignals> = {}): RawSignals => ({ guard: [], runner: [], logs: '', backlog: '', cli: noCli, ...o });
const noSecret = (v: unknown) => {
  const s = JSON.stringify(v);
  for (const f of secretForms(SECRET)) assert.ok(!s.includes(f), 'a form of the secret reached the signals');
};
const outcome = (i: number, reason = `r${i}`) => ({ at: `2026-11-27T10:${String(i % 60).padStart(2, '0')}:00.000Z`, sha: sha(i), step: 'record', event: 'outcome', outcome: 'rejected', failedStep: 'checks', reason });
const end = (i: number, reason = `e${i}`): HistoryEntry => ({ at: `2026-11-27T11:00:${String(i % 60).padStart(2, '0')}.000Z`, event: 'end', mission: `M-${i}`, outcome: 'rolled_back', reason });
const logLine = (o: Record<string, unknown>) => JSON.stringify({ level: 50, time: 1764237600000, pid: 1, hostname: 'h', ...o });

test('boundSignals caps every source at its bound and the whole at 24000 bytes', () => {
  const B = SIGNAL_BOUNDS;
  assert.deepEqual(B, { guardOutcomes: 20, guardReason: 300, runnerEnds: 20, runnerReason: 200, logTail: 2000, logEntries: 30, logField: 160,
    halts: 5, haltReason: 200, missions: 30, checks: 3, checksDetail: 300, backlogBytes: 6000, totalBytes: 24_000 });
  // small: every per-source bound applies, nothing else dropped
  const s = boundSignals(raw({
    guard: Array.from({ length: 50 }, (_, i) => outcome(i, 'x'.repeat(1000))),
    runner: Array.from({ length: 50 }, (_, i) => end(i, 'y'.repeat(1000))),
    logs: Array.from({ length: 60 }, (_, i) => logLine({ msg: `boom ${i}`, err: { type: 'Error', message: 'z'.repeat(500) } })).join('\n'),
    backlog: 'b'.repeat(50_000),
    cli: {
      halts: Array.from({ length: 9 }, (_, i) => ({ scope: 'global', target: '*', halted: i % 2 === 0, reason: 'h'.repeat(900), at: '2026-11-27T09:00:00.000Z' })),
      missions: Array.from({ length: 50 }, (_, i) => ({ id: `M-${i}`, title: 't'.repeat(400), origin: 'owner', state: 'live', status: 'completed', updatedAt: '2026-11-27T09:00:00.000Z' })),
    },
  }), [SECRET]);
  assert.ok(s.guard.length <= B.guardOutcomes);
  assert.equal(s.guard[0].sha12, sha(49).slice(0, 12), 'newest first');
  assert.ok(s.guard.every((g) => g.reason.length <= B.guardReason));
  assert.ok(s.runner.length <= B.runnerEnds && s.runner.every((r) => r.reason.length <= B.runnerReason));
  assert.ok(s.errors.length <= B.logEntries && s.errors.every((e) => e.errMessage.length <= B.logField));
  assert.ok(s.halts.length <= B.halts && s.halts.every((h) => h.reason.length <= B.haltReason));
  assert.ok(s.missions.length <= B.missions && s.missions.every((m) => m.title.length <= 120));
  assert.ok(Buffer.byteLength(s.backlog) <= B.backlogBytes);
  assert.ok(bytes(s) <= B.totalBytes, String(bytes(s)));
  // the whole: the largest source loses its oldest entries first
  const before = boundSignals(raw({ logs: Array.from({ length: 30 }, (_, i) => logLine({ msg: `m${i}-${'q'.repeat(150)}`, err: { type: `T${i}-${'w'.repeat(150)}`, message: 'v'.repeat(300) }, req: { method: 'GET', url: `/api/v1/x${i}${'p'.repeat(150)}` } })).join('\n'),
    backlog: 'b'.repeat(6000), guard: Array.from({ length: 20 }, (_, i) => outcome(i, 'x'.repeat(300))) }), [SECRET]);
  assert.ok(bytes(before) <= B.totalBytes, String(bytes(before)));
  assert.ok(before.errors.length < 30, 'the largest source (errors) lost entries');
  assert.equal(before.errors[0].msg.slice(0, 4), 'm29-', 'the newest errors stay');
  assert.equal(before.guard.length, 20, 'a smaller source is untouched');
});

test('only level ≥ 50 JSON lines; query strings and emails removed; duplicates counted', () => {
  const logs = [
    'plain text line',
    logLine({ level: 30, msg: 'incoming request' }),
    logLine({ level: 40, msg: 'a warning' }),
    logLine({ level: '60', msg: 'level as a string is not a number' }),
    logLine({ msg: 'unhandled error', err: { type: 'TypeError', message: 'x of undefined for luca@example.com', stack: 'at a.ts:1' }, req: { method: 'POST', url: '/api/v1/missions/M-3?token=abc&email=a@b.co', remoteAddress: '10.0.0.9' } }),
    logLine({ msg: 'unhandled error', err: { type: 'TypeError', message: 'x of undefined for luca@example.com' }, req: { method: 'POST', url: '/api/v1/missions/M-3?other=1' } }),
    logLine({ level: 60, msg: 'fatal: lost the leader lock' }),
    '{not json',
  ].join('\n');
  const s = boundSignals(raw({ logs }), [SECRET]);
  assert.equal(s.errors.length, 2);
  const e = s.errors.find((x) => x.msg === 'unhandled error')!;
  assert.equal(e.count, 2);
  assert.equal(e.route, 'POST /api/v1/missions/M-3');
  assert.equal(e.errType, 'TypeError');
  assert.equal(e.errMessage, 'x of undefined for [email]');
  assert.deepEqual(Object.keys(e).sort(), ['count', 'errMessage', 'errType', 'msg', 'route', 'time']);
  const t = JSON.stringify(s);
  for (const gone of ['token=abc', 'luca@example.com', 'a@b.co', '10.0.0.9', 'at a.ts:1', 'incoming request', 'a warning', 'level as a string']) assert.ok(!t.includes(gone), gone);
  assert.ok(s.errors.some((x) => x.msg === 'fatal: lost the leader lock' && x.count === 1 && x.route === ''));
  // only the last logTail lines are read
  const many = [logLine({ msg: 'old one' }), ...Array.from({ length: SIGNAL_BOUNDS.logTail }, () => logLine({ level: 30, msg: 'info' }))].join('\n');
  assert.deepEqual(boundSignals(raw({ logs: many }), [SECRET]).errors, []);
});

test('a secret in a log line, a Guard reason and the backlog is [redacted]', () => {
  const hex = Buffer.from(SECRET).toString('hex');
  const s = boundSignals(raw({
    guard: [outcome(1, `checks failed: token ${SECRET} leaked`), { at: '2026-11-27T10:00:00.000Z', sha: sha(2), step: 'checks', event: 'end', ok: false, detail: `FAIL ${hex}` }],
    runner: [end(3, `the engineer said ${SECRET}`)],
    logs: logLine({ msg: `auth ${SECRET}`, err: { type: 'Error', message: `bad ${SECRET.slice(0, 100)}` } }),
    backlog: `# Backlog\n- rotate ${SECRET}\n`,
    cli: { halts: [{ scope: 'global', target: '*', halted: true, reason: `halted: ${SECRET}`, at: '2026-11-27T09:00:00.000Z' }],
      missions: [{ id: 'M-1', title: `t ${SECRET}`, origin: 'owner', state: 'live', status: 'completed', updatedAt: '2026-11-27T09:00:00.000Z' }] },
  }), [SECRET]);
  noSecret(s);
  assert.match(s.guard[0].reason, /\[redacted\]/);
  assert.match(s.checks[0].detail, /\[redacted\]/);
  assert.match(s.errors[0].msg, /\[redacted\]/);
  assert.match(s.backlog, /\[redacted\]/);
  assert.match(s.halts[0].reason, /\[redacted\]/);
  // a secret that the 160-character cut would split is redacted before the cut
  const cutAt = boundSignals(raw({ logs: logLine({ msg: `${'.'.repeat(150)}${SECRET}` }) }), [SECRET]);
  for (let i = 0; i + 12 <= SECRET.length; i++) assert.ok(!cutAt.errors[0].msg.includes(SECRET.slice(i, i + 12)));
});

test('no mission text field reaches Signals', () => {
  const cli = {
    halts: [],
    missions: [{ id: 'M-7', title: 'Bigger send button', origin: 'owner', state: 'live', status: 'completed', updatedAt: '2026-11-27T09:00:00.000Z',
      text: 'MEMBER-MISSION-TEXT secret plans', criteria: ['MEMBER-CRITERIA'], owner: 'MEMBER-NAME', chat: 'MEMBER-CHAT' }],
  } as unknown as CliSignals;
  const s = boundSignals(raw({ cli }), [SECRET]);
  assert.deepEqual(s.missions, [{ id: 'M-7', title: 'Bigger send button', origin: 'owner', state: 'live' }]);
  const t = JSON.stringify(s);
  for (const k of ['MEMBER-MISSION-TEXT', 'MEMBER-CRITERIA', 'MEMBER-NAME', 'MEMBER-CHAT', '"text"']) assert.ok(!t.includes(k), k);
  assert.deepEqual(Object.keys(s).sort(), ['backlog', 'checks', 'errors', 'guard', 'halts', 'missions', 'runner']);
});

test('the newest 3 checks end lines reach Signals.checks with detail cut to 300', () => {
  const guard = [
    ...Array.from({ length: 5 }, (_, i) => ({ at: `2026-11-27T10:0${i}:00.000Z`, sha: sha(i), step: 'checks', event: 'end', ok: i !== 3, detail: `${i}:${'d'.repeat(900)}` })),
    { at: '2026-11-27T10:09:00.000Z', sha: sha(9), step: 'checks', event: 'start' },
    { at: '2026-11-27T10:09:30.000Z', sha: sha(9), step: 'build', event: 'end', ok: true, detail: 'image' },
  ];
  const s = boundSignals(raw({ guard }), [SECRET]);
  assert.equal(s.checks.length, 3);
  assert.deepEqual(s.checks.map((c) => [c.sha12, c.ok, c.at]), [[sha(4).slice(0, 12), true, '2026-11-27T10:04:00.000Z'], [sha(3).slice(0, 12), false, '2026-11-27T10:03:00.000Z'], [sha(2).slice(0, 12), true, '2026-11-27T10:02:00.000Z']]);
  assert.ok(s.checks.every((c) => c.detail.length === 300), s.checks.map((c) => c.detail.length).join());
  assert.deepEqual(s.guard, [], 'no outcome lines');
});

test('an inject-failure run is no evidence: its runner lines and the Guard lines of its commits are left out', () => {
  const inj = 'f'.repeat(40);
  const s = boundSignals(raw({
    runner: [
      { at: '2026-11-27T11:00:00.000Z', event: 'deploy', mission: 'M-5', attempt: 1, commit: inj, injected: true },
      { at: '2026-11-27T11:10:00.000Z', event: 'end', mission: 'M-5', attempt: 1, commit: inj, outcome: 'rolled_back', reason: 'injected', injected: true },
      end(6, 'a real one'),
    ],
    guard: [
      { at: '2026-11-27T11:05:00.000Z', sha: inj, step: 'checks', event: 'end', ok: true, detail: 'passed 1 (baseline 1)' },
      { at: '2026-11-27T11:09:00.000Z', sha: inj, step: 'record', event: 'outcome', outcome: 'rolled_back', failedStep: 'watch', reason: 'watch failed: injected 503' },
      outcome(7, 'a real rejection'),
    ],
  }), [SECRET]);
  assert.deepEqual(s.runner.map((r) => r.mission), ['M-6']);
  assert.deepEqual(s.guard.map((g) => g.reason), ['a real rejection']);
  assert.deepEqual(s.checks, []);
  assert.ok(!JSON.stringify(s).includes('injected'));
});
