// Step 6 (Task 1): the pure core of `axion-guard measure` (measure.ts): image and dump choice, the env allow-list, the sandbox
// SQL, the strict result-line parsers and runMeasure's history lines (with a fake MeasureEffects; the Docker side is
// effects-measure.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GuardState } from './state.ts';
import type { HistoryEntry } from './deploy.ts';
import { JOURNEYS_RESULT_MARK, MEASURE_BOUNDS, PERSONAS_RESULT_MARK, roundOrder } from './measure-types.ts';
import type { JourneyRun, MeasureMetrics, PersonaTranscript, Side } from './measure-types.ts';
import {
  ACCOUNTS, accountsSql, answersAskedSql, answersCausedSql, appEnv, ARGON2_RE, chatTokenFrom, countFrom, DEV_COOKIE_RE, devCookie, factsFrom,
  cutToBytes, FACTS_SQL, findDump, fitEndLine, HASH_JS, MEASURE_TIMEOUT_MS, SIGNATURE_BYTE_STEPS, imageOf, journeysFromStdout, manifestCounts, MeasureError, migrateFlag, personasFromStdout,
  restoreCountsSql, RESULT_LINE_MAX_BYTES, runMeasure, STAMP_SQL, TENANT,
} from './measure.ts';
import type { MeasureEffects, SandboxPlan, SandboxResult } from './measure.ts';

const CAND = 'c'.repeat(40);
const BASE = 'b'.repeat(40);
const OLD = 'e'.repeat(40);
const CAND_IMG = 'cccccccccccc-20261201T100000Z';
const BASE_IMG = 'bbbbbbbbbbbb-20261130T100000Z';
const STATE: GuardState = { active: 'green', activeImage: CAND_IMG, activeSha: CAND, previousImage: BASE_IMG, previousSha: BASE };
const BACKUPS = '/srv/axion-evolve/backups';
const HASH = `$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(22)}$${'B'.repeat(43)}`;
const PGB = `postgresql://postgres:${'0'.repeat(46)}02@axion-measure-00000001-pgb:5432/axion`;
const PGC = PGB.replace('-pgb:', '-pgc:');
const NAMES = ['sign-in', 'missions'];
const PERSONAS = ACCOUNTS.map((a) => a.persona);

test('imageOf: the active image for the live commit, the previous one for the previous commit, else null', () => {
  assert.equal(imageOf(STATE, CAND), CAND_IMG);
  assert.equal(imageOf(STATE, BASE), BASE_IMG);
  assert.equal(imageOf(STATE, OLD), null);
  assert.equal(imageOf(null, CAND), null);
  assert.equal(imageOf({ ...STATE, previousImage: null, previousSha: null }, BASE), null);
});

test('migrateFlag (S6-P7): 1 for the candidate, for A/A and for --chat-only; 0 for a different base', () => {
  assert.equal(migrateFlag('cand', CAND, BASE, false), true);
  assert.equal(migrateFlag('base', CAND, BASE, false), false);
  assert.equal(migrateFlag('base', CAND, CAND, false), true, 'A/A: the dump predates the candidate\'s migrations');
  assert.equal(migrateFlag('cand', CAND, null, true), true);
});

test('appEnv (S6-P6): exactly bootOffline\'s names plus DATABASE_URL and the migrate flag; the token, CHAT_MODEL and the proxy only with a token', () => {
  const plain = appEnv({ side: 'base', dbUrl: PGB, migrate: false });
  assert.deepEqual(plain.args, ['-e', 'DATABASE_URL', '-e', 'AXION_MIGRATE_ON_START=0', '-e', 'AXION_LEADER=lock', '-e', 'UPLOAD_DIR=/tmp/uploads',
    '-e', 'AUDIT_ANCHOR_FILE=/tmp/audit-anchors.jsonl', '-e', 'CLOUD_MODEL_HOME=/tmp/cloud-home', '-e', 'BACKUP_DIR=/tmp/backups']);
  assert.deepEqual(plain.env, { DATABASE_URL: PGB });
  const tok = appEnv({ side: 'cand', dbUrl: PGC, migrate: true, token: { n: '2', token: 'sk-ant-oat01-secret', chatModel: 'claude-2', cloudModel: 'claude-opus-5-5' }, egressUrl: 'http://axion-egress:3128' });
  assert.deepEqual(tok.args, ['-e', 'DATABASE_URL', '-e', 'AXION_MIGRATE_ON_START=1', '-e', 'AXION_LEADER=lock', '-e', 'UPLOAD_DIR=/tmp/uploads',
    '-e', 'AUDIT_ANCHOR_FILE=/tmp/audit-anchors.jsonl', '-e', 'CLOUD_MODEL_HOME=/tmp/cloud-home', '-e', 'BACKUP_DIR=/tmp/backups',
    '-e', 'CHAT_MODEL', '-e', 'CLAUDE_CODE_OAUTH_TOKEN2', '-e', 'CLOUD_MODEL2', '-e', 'HTTPS_PROXY=http://axion-egress:3128', '-e', 'NO_PROXY=127.0.0.1,localhost']);
  assert.deepEqual(tok.env, { DATABASE_URL: PGC, CHAT_MODEL: 'claude-2', CLAUDE_CODE_OAUTH_TOKEN2: 'sk-ant-oat01-secret', CLOUD_MODEL2: 'claude-opus-5-5' });
  assert.ok(!tok.args.join(' ').includes('secret'), 'the token value is never in argv');
  const noModel = appEnv({ side: 'cand', dbUrl: PGC, migrate: true, token: { n: '1', token: 't'.repeat(20), chatModel: 'claude-1', cloudModel: null }, egressUrl: 'http://axion-egress:3128' });
  assert.ok(!noModel.args.some((x) => /^CLOUD_MODEL\d/.test(x)));
  // invariant 2: only the run's own measure postgres of that side
  for (const [side, url] of [['base', PGC], ['cand', PGB], ['base', 'postgresql:///axion?host=/var/run/postgresql&user=axion'],
    ['base', 'postgresql://postgres:pw@axion-blue:5432/axion'], ['base', `${PGB}x`]] as [Side, string][]) {
    assert.throws(() => appEnv({ side, dbUrl: url, migrate: false }), /DATABASE_URL/, url);
  }
  assert.throws(() => appEnv({ side: 'cand', dbUrl: PGC, migrate: true, token: { n: '1', token: 't'.repeat(20), chatModel: 'claude-1', cloudModel: null } }), /egress/);
});

test('chatTokenFrom (S6-P6): n from CHAT_MODEL=claude-<n>, its numbered token and CLOUD_MODEL<n>; anything else is refused', () => {
  assert.deepEqual(chatTokenFrom('DATABASE_URL=x\nCHAT_MODEL=claude-2\nCLAUDE_CODE_OAUTH_TOKEN1=one\nCLAUDE_CODE_OAUTH_TOKEN2=two-token-value\nCLOUD_MODEL2=claude-sonnet-5\n'),
    { n: '2', token: 'two-token-value', chatModel: 'claude-2', cloudModel: 'claude-sonnet-5' });
  assert.deepEqual(chatTokenFrom('CHAT_MODEL=claude-1\nCLAUDE_CODE_OAUTH_TOKEN1=one-token\n'), { n: '1', token: 'one-token', chatModel: 'claude-1', cloudModel: null });
  for (const bad of ['', 'CHAT_MODEL=claude\nCLAUDE_CODE_OAUTH_TOKEN=x', 'CHAT_MODEL=gpt-1\nCLAUDE_CODE_OAUTH_TOKEN1=x', 'CHAT_MODEL=claude-1x\nCLAUDE_CODE_OAUTH_TOKEN1=x',
    'CHAT_MODEL=claude-0\nCLAUDE_CODE_OAUTH_TOKEN0=x', 'CHAT_MODEL=claude-3\nCLAUDE_CODE_OAUTH_TOKEN1=x', 'CHAT_MODEL=claude-1\nCLAUDE_CODE_OAUTH_TOKEN1=  ',
    'CHAT_MODEL=claude-1\nCLAUDE_CODE_OAUTH_TOKEN1=x\nCLOUD_MODEL1=bad model; rm']) {
    assert.throws(() => chatTokenFrom(bad), (e: unknown) => e instanceof MeasureError && e.failedStep === 'prepare', bad);
  }
  try { chatTokenFrom('CHAT_MODEL=claude-3\nCLAUDE_CODE_OAUTH_TOKEN3=\nCLAUDE_CODE_OAUTH_TOKEN1=leak-me-please'); assert.fail('refused'); } catch (e) {
    assert.ok(!(e as Error).message.includes('leak-me'), 'the error names variables, never values');
  }
});

test('findDump (S6-P13): the candidate\'s newest ok backup line (any sha for --chat-only); a path outside backups or a non-.dump is refused', () => {
  const line = (o: Partial<HistoryEntry>) => JSON.stringify({ at: '2026-12-01T00:00:00.000Z', step: 'backup', event: 'end', ok: true, ...o });
  const text = [
    line({ sha: CAND, detail: `${BACKUPS}/axion-20261201T080000Z.dump` }),
    line({ sha: CAND, event: 'start' }),
    'not json',
    line({ sha: CAND, detail: `${BACKUPS}/axion-20261201T090000Z.dump` }),
    line({ sha: CAND, ok: false, detail: 'backup failed: disk' }),
    line({ sha: OLD, detail: `${BACKUPS}/axion-20261201T110000Z.dump` }),
    '',
  ].join('\n');
  assert.equal(findDump(text, CAND, BACKUPS), `${BACKUPS}/axion-20261201T090000Z.dump`);
  assert.equal(findDump(text, null, BACKUPS), `${BACKUPS}/axion-20261201T110000Z.dump`);
  const isBackup = (e: unknown) => e instanceof MeasureError && e.failedStep === 'backup';
  assert.throws(() => findDump(text, BASE, BACKUPS), isBackup, 'no backup line for that commit');
  for (const bad of ['/tmp/axion-1.dump', `${BACKUPS}/../secrets/axion-1.dump`, `${BACKUPS}/sub/axion-1.dump`, `${BACKUPS}/axion-1.sql`, `${BACKUPS}/backup.dump`,
    `${BACKUPS}/axion-1.dump.part`, `${BACKUPS}/axion 1.dump`, 'axion-1.dump', `${BACKUPS}//axion-1.dump`]) {
    assert.throws(() => findDump(line({ sha: CAND, detail: bad }), CAND, BACKUPS), isBackup, bad);
  }
  // the newest line decides: a bad newest path is refused, never an older one used instead
  assert.throws(() => findDump(`${line({ sha: CAND, detail: `${BACKUPS}/axion-1.dump` })}\n${line({ sha: CAND, detail: '/etc/shadow' })}`, CAND, BACKUPS), isBackup);
});

test('accounts (S6-R9): 3 fixed accounts (an admin, two members), approved, each with an approved device keyed by the sha256 of its fixed-format axion_dev cookie', () => {
  assert.deepEqual(ACCOUNTS.map((a) => [a.persona, a.role]), [['owner', 'admin'], ['member', 'member'], ['newcomer', 'member']]);
  const dev = devCookie('member', '0123456789abcdef');
  assert.match(dev, DEV_COOKIE_RE);
  assert.match(dev, /^[A-Za-z0-9_-]{8,64}$/, 'the server\'s own axion_dev rule');
  assert.throws(() => devCookie('member', 'xyz'));
  const devHashes = { owner: '1'.repeat(64), member: '2'.repeat(64), newcomer: '3'.repeat(64) };
  const sql = accountsSql(TENANT, HASH, devHashes);
  assert.equal(TENANT, 't-1');
  for (const a of ACCOUNTS) {
    assert.ok(sql.includes(`'${a.id}'`) && sql.includes(`'${a.name}'`) && sql.includes(`'${a.name.toLocaleLowerCase('en-US')}'`), a.persona);
  }
  assert.equal(sql.match(/'approved'/g)?.length, 6, 'three users and three devices, all approved');
  for (const h of Object.values(devHashes)) assert.ok(sql.includes(`'${h}'`));
  assert.ok(sql.includes(HASH));
  assert.match(sql, /^begin;/);
  assert.match(sql, /commit;$/);
  for (const [t, h, d] of [['t-1\'', HASH, devHashes], [TENANT, 'plain', devHashes], [TENANT, `${HASH}'`, devHashes], [TENANT, HASH, { ...devHashes, member: 'x' }],
    [TENANT, HASH, { owner: devHashes.owner }]] as [string, string, Record<string, string>][]) {
    assert.throws(() => accountsSql(t, h, d), Error, JSON.stringify([t, h, d]));
  }
  assert.match(HASH, ARGON2_RE);
  assert.ok(HASH_JS.includes('/app/server/node_modules/@node-rs/argon2') && HASH_JS.includes('AXION_MEASURE_PW'), 'the fixed inline code reads the password from its env');
});

test('STAMP_SQL (S6-R16): an acknowledged receipt for every message whose latest receipt is queued or delivered; the answer counts look only past the id', () => {
  assert.match(STAMP_SQL, /insert into message_receipts\s*\(message_id, state\)/);
  assert.match(STAMP_SQL, /'acknowledged'/);
  assert.match(STAMP_SQL, /order by r\.id desc limit 1\) in \('queued', ?'delivered'\)/);
  const caused = answersCausedSql('41');
  assert.match(caused, /author_kind = 'agent'/);
  assert.match(caused, /kind in \('gm', ?'agent-direct'\)/);
  assert.match(caused, /m\.id > 41\b/);
  assert.match(answersAskedSql('41'), /author_kind = 'human'/);
  for (const bad of ['', '-1', '1; drop table x', '1e3', '01x', '9'.repeat(20)]) {
    assert.throws(() => answersCausedSql(bad), Error, bad);
    assert.throws(() => answersAskedSql(bad), Error, bad);
  }
  assert.equal(countFrom('17\n', 'x'), 17);
  for (const bad of ['', '\n', '-1', 'x', '1 2', '1.5']) assert.throws(() => countFrom(bad, 'x'), Error, JSON.stringify(bad));
});

test('facts (S6-P8, S6-P16): missions by status, agents, at most 20 open titles of at most 100 characters with the shared flag, pending approvals; strict', () => {
  assert.match(FACTS_SQL, /json_build_object/);
  assert.match(FACTS_SQL, /limit 20/);
  assert.match(FACTS_SQL, /tenant_id = 't-1'/);
  const titles = Array.from({ length: 25 }, (_, i) => ({ title: `${'T'.repeat(150)}${i}`, shared: i % 2 === 0 }));
  const f = factsFrom(`${JSON.stringify({ missionsByStatus: { running: 3, completed: 9 }, agents: 12, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: titles, pendingApprovals: 2 })}\n`);
  assert.equal(f.openMissions.length, MEASURE_BOUNDS.openMissions);
  assert.ok(f.openMissions.every((m) => m.title.length <= MEASURE_BOUNDS.title));
  assert.deepEqual([f.missionsByStatus, f.agents, f.pendingApprovals, f.openMissions[1].shared], [{ running: 3, completed: 9 }, 12, 2, false]);
  // a title is live user text: control characters stripped, secrets redacted
  const g = factsFrom(JSON.stringify({ missionsByStatus: {}, agents: 0, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [{ title: 'Fix \u001b[31mred\u0007 sk-ant-api03-abcdefghijk', shared: true }], pendingApprovals: 0 }));
  // S6-R21: the roster: department -> names, kept; a name or department with a secret or control characters is cleaned; bounded
  const r = factsFrom(JSON.stringify({ missionsByStatus: {}, agents: 3, agentsByDepartment: { 'R&D': ['Analyst-01', 'Researcher-01'], '': ['Loose \u0007sk-ant-api03-abcdefghijk'] }, openMissions: [], pendingApprovals: 0 }));
  assert.deepEqual(r.agentsByDepartment, { 'R&D': ['Analyst-01', 'Researcher-01'], '(none)': ['Loose [redacted]'] });
  const many = Object.fromEntries(Array.from({ length: MEASURE_BOUNDS.departments + 5 }, (_, i) => [`D${i}`, Array.from({ length: MEASURE_BOUNDS.agentsPerDepartment + 5 }, (_, j) => `A${j}-${'x'.repeat(100)}`)]));
  const b = factsFrom(JSON.stringify({ missionsByStatus: {}, agents: 1, agentsByDepartment: many, openMissions: [], pendingApprovals: 0 }));
  assert.equal(Object.keys(b.agentsByDepartment).length, MEASURE_BOUNDS.departments);
  assert.ok(Object.values(b.agentsByDepartment).every((l) => l.length === MEASURE_BOUNDS.agentsPerDepartment && l.every((n) => n.length <= MEASURE_BOUNDS.agentName)));
  for (const badRoster of [[], 'x', { QA: 'Tester-01' }, { QA: [1] }]) {
    assert.throws(() => factsFrom(JSON.stringify({ missionsByStatus: {}, agents: 1, agentsByDepartment: badRoster, openMissions: [], pendingApprovals: 0 })), /agentsByDepartment/, JSON.stringify(badRoster));
  }
  assert.throws(() => factsFrom(JSON.stringify({ missionsByStatus: {}, agents: 1, openMissions: [], pendingApprovals: 0 })), /keys/, 'the roster is required');
  assert.equal(g.openMissions[0].title, 'Fix red [redacted]');
  for (const bad of ['', 'null', '[]', '{}', JSON.stringify({ missionsByStatus: { running: -1 }, agents: 0, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [], pendingApprovals: 0 }),
    JSON.stringify({ missionsByStatus: {}, agents: 1.5, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [], pendingApprovals: 0 }),
    JSON.stringify({ missionsByStatus: {}, agents: 1, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [{ title: 1, shared: true }], pendingApprovals: 0 }),
    JSON.stringify({ missionsByStatus: {}, agents: 1, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [], pendingApprovals: 0, extra: 1 }),
    JSON.stringify({ missionsByStatus: { 'Bad Key': 1 }, agents: 1, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [], pendingApprovals: 0 })]) {
    assert.throws(() => factsFrom(bad), (e: unknown) => e instanceof MeasureError && e.failedStep === 'restore', bad);
  }
});

test('the restore check: manifest counts of the backup\'s own tables only, compared through fixed SQL', () => {
  assert.deepEqual(manifestCounts(JSON.stringify({ createdAt: 'x', counts: { missions: 3, users: 2, 'x; drop': 1, unknown_table: 4 } })), { missions: 3, users: 2 });
  assert.throws(() => manifestCounts('nope'));
  assert.throws(() => manifestCounts(JSON.stringify({ counts: { missions: -1 } })));
  const sql = restoreCountsSql(['missions', 'users']);
  assert.match(sql, /'missions', \(select count\(\*\) from missions\)/);
  assert.throws(() => restoreCountsSql(['missions; drop table users']));
});

// ---- the result lines (PF-3: THE parsers; Tasks 2 and 3 import them) ----

const run = (round: number, side: Side, journey: string, o: Partial<JourneyRun> = {}): JourneyRun =>
  ({ round, side, journey, ok: true, readyMs: 800, failedRequests: 0, consoleErrors: [], ...o });
const allRuns = (o: (r: JourneyRun) => Partial<JourneyRun> = () => ({})) => roundOrder().flatMap((sides, i) => sides.flatMap((side) => NAMES.map((j) => {
  const r = run(i + 1, side, j);
  return { ...r, ...o(r) };
})));
const jline = (v: unknown) => `chromium starting\n${JOURNEYS_RESULT_MARK}${JSON.stringify(v)}\n`;
const J = { plan: roundOrder(), journeys: NAMES, secrets: ['live-db-password-1'] };

test('journeysFromStdout: the last line, one run per (round, side, journey) of the plan, nothing else', () => {
  const runs = journeysFromStdout(jline({ v: 1, runs: allRuns() }), J);
  assert.equal(runs.length, 12);
  assert.deepEqual(runs[0], run(1, 'base', 'sign-in'));
  const bad: [string, unknown][] = [
    ['no mark', null], ['not last', 'x'], ['v2', { v: 2, runs: allRuns() }], ['extra key', { v: 1, runs: allRuns(), note: 1 }],
    ['missing run', { v: 1, runs: allRuns().slice(1) }], ['duplicate', { v: 1, runs: [...allRuns(), allRuns()[0]] }],
    ['unknown journey', { v: 1, runs: allRuns((r) => (r.journey === 'missions' && r.round === 3 && r.side === 'cand' ? { journey: 'evil' } : {})) }],
    ['round 4', { v: 1, runs: allRuns((r) => (r.round === 3 && r.side === 'base' && r.journey === 'missions' ? { round: 4 } : {})) }],
    ['run key', { v: 1, runs: allRuns().map((r, i) => (i === 3 ? { ...r, pass: true } : r)) }],
    ['ok string', { v: 1, runs: allRuns((r) => (r.round === 2 ? { ok: 'yes' as unknown as boolean } : {})) }],
    ['negative ms', { v: 1, runs: allRuns((r) => (r.round === 1 ? { readyMs: -1 } : {})) }],
    ['NaN-like ms', { v: 1, runs: allRuns((r) => (r.round === 1 ? { readyMs: '5' as unknown as number } : {})) }],
    ['huge ms', { v: 1, runs: allRuns((r) => (r.round === 1 ? { readyMs: 1e9 } : {})) }],
    ['float failures', { v: 1, runs: allRuns((r) => (r.round === 1 ? { failedRequests: 1.5 } : {})) }],
    ['console not strings', { v: 1, runs: allRuns((r) => (r.round === 1 ? { consoleErrors: [1] as unknown as string[] } : {})) }],
  ];
  for (const [why, v] of bad) {
    const out = v === null ? 'no result here\n' : typeof v === 'string' ? `${jline({ v: 1, runs: allRuns() })}trailing line\n` : jline(v);
    assert.throws(() => journeysFromStdout(out, J), (e: unknown) => e instanceof MeasureError && e.failedStep === 'journeys', why);
  }
  assert.throws(() => journeysFromStdout(`${JOURNEYS_RESULT_MARK}{not json\n`, J), /not JSON/);
});

test('a malformed or oversized result line is an error, never metrics (the parsers)', () => {
  const huge = jline({ v: 1, runs: allRuns(), pad: 'x'.repeat(RESULT_LINE_MAX_BYTES) });
  assert.throws(() => journeysFromStdout(huge, J), /over \d+ bytes/);
  assert.throws(() => personasFromStdout(`${PERSONAS_RESULT_MARK}${'x'.repeat(RESULT_LINE_MAX_BYTES + 1)}`, P), /over \d+ bytes/);
  // the error text quotes the last line only redacted and cut
  try { journeysFromStdout(`AXION-JOURNEYS-RESULTX live-db-password-1 ${'z'.repeat(5000)}\n`, J); assert.fail('refused'); } catch (e) {
    assert.ok(!(e as Error).message.includes('live-db-password-1'));
    assert.ok((e as Error).message.length < 600);
  }
});

test('journeysFromStdout: console signatures stripped, redacted and cut to MEASURE_BOUNDS; at most signaturesPerRun per run', () => {
  const sig = `TypeError at \u001b[1mx\u0000 live-db-password-1 ${'s'.repeat(400)}`;
  const runs = journeysFromStdout(jline({ v: 1, runs: allRuns((r) => (r.side === 'cand' ? { consoleErrors: Array.from({ length: 30 }, () => sig) } : {})) }), J);
  const c = runs.find((r) => r.side === 'cand')!;
  assert.equal(c.consoleErrors.length, MEASURE_BOUNDS.signaturesPerRun);
  assert.equal(c.consoleErrors[0].length, MEASURE_BOUNDS.signature);
  assert.match(c.consoleErrors[0], /^TypeError at x \[redacted\] s+$/);
});

const TURNS = (p: string) => [1, 2, 3].map((t) => `${p} question ${t}?`);
const QUESTIONS = Object.fromEntries(PERSONAS.map((p) => [p, TURNS(p)]));
const transcript = (persona: string, o: { judgeError?: string; answer?: string; why?: string; score?: number | null; failed?: boolean } = {}): PersonaTranscript => ({
  persona,
  answers: TURNS(persona).map((q, i) => ({ turn: (i + 1) as 1 | 2 | 3, question: q, answer: o.answer ?? `answer ${i}`, ms: 1200, failed: o.failed ?? false,
    score: o.judgeError ? null : o.score === undefined ? 4 : o.score, why: o.why ?? 'grounded' })),
  judgeError: o.judgeError ?? null,
});
const pline = (v: unknown) => `judge done\n${PERSONAS_RESULT_MARK}${JSON.stringify(v)}\n`;
const P = { personas: PERSONAS, sides: ['base', 'cand'] as Side[], secrets: ['tok-sk-secret-value'] };
const sideOf = (f: (p: string) => PersonaTranscript = (p) => transcript(p)) => ({ personas: PERSONAS.map(f) });

test('personasFromStdout: the same 3 questions on both sides in order, 3 turns per persona, scores 1..5 or a judge error', () => {
  const r = personasFromStdout(pline({ v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf() } }), P);
  assert.deepEqual(Object.keys(r.sides).sort(), ['base', 'cand']);
  assert.equal(r.sides.cand!.length, 3);
  assert.deepEqual(r.sides.base![0], transcript('owner'));
  // a judge error carries no score; a failed answer may have none
  const ok2 = personasFromStdout(pline({ v: 1, questions: QUESTIONS, sides: { base: sideOf((p) => transcript(p, { judgeError: 'unparsable' })), cand: sideOf((p) => transcript(p, { failed: true, score: null })) } }), P);
  assert.equal(ok2.sides.base![0].judgeError, 'unparsable');
  const only = personasFromStdout(pline({ v: 1, questions: QUESTIONS, sides: { cand: sideOf() } }), { ...P, sides: ['cand'] });
  assert.equal(only.sides.base, undefined);
  const otherQ = { ...transcript('member'), answers: transcript('member').answers.map((a, i) => (i === 1 ? { ...a, question: 'something else?' } : a)) };
  const bad: [string, unknown][] = [
    ['v0', { v: 0, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf() } }],
    ['questions differ between sides', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf((p) => (p === 'member' ? otherQ : transcript(p))) } }],
    ['two questions', { v: 1, questions: { ...QUESTIONS, owner: TURNS('owner').slice(0, 2) }, sides: { base: sideOf(), cand: sideOf() } }],
    ['unknown persona', { v: 1, questions: { ...QUESTIONS, ghost: TURNS('ghost') }, sides: { base: sideOf(), cand: sideOf() } }],
    ['missing side', { v: 1, questions: QUESTIONS, sides: { cand: sideOf() } }],
    ['score 6', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf((p) => transcript(p, { score: 6 })) } }],
    ['score 2.5', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf((p) => transcript(p, { score: 2.5 })) } }],
    ['no score, no judge error', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf((p) => transcript(p, { score: null })) } }],
    ['judge error with scores', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf((p) => ({ ...transcript(p), judgeError: 'x' })) } }],
    ['two answers', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf((p) => ({ ...transcript(p), answers: transcript(p).answers.slice(0, 2) })) } }],
    ['turn order', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf((p) => ({ ...transcript(p), answers: [...transcript(p).answers].reverse() })) } }],
    ['extra key', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf() }, chatScore: 4 }],
    ['answer key', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: sideOf((p) => ({ ...transcript(p), answers: transcript(p).answers.map((a) => ({ ...a, side: 'cand' })) })) } }],
    ['duplicate persona', { v: 1, questions: QUESTIONS, sides: { base: sideOf(), cand: { personas: [transcript('owner'), transcript('owner'), transcript('member')] } } }],
  ];
  for (const [why, v] of bad) {
    assert.throws(() => personasFromStdout(pline(v), P), (e: unknown) => e instanceof MeasureError && e.failedStep === 'personas', why);
  }
});

test('personasFromStdout: answers, reasons, questions and judge errors stripped, redacted and cut to MEASURE_BOUNDS', () => {
  const long = `Sure ‮hidden‬ tok-sk-secret-value ${'a'.repeat(2000)}`;
  const q = Object.fromEntries(PERSONAS.map((p) => [p, TURNS(p).map((t) => `${t} ${'q'.repeat(500)}`)]));
  const tr = (p: string) => ({ ...transcript(p, { answer: long, why: long }), answers: transcript(p, { answer: long, why: long }).answers.map((a, i) => ({ ...a, question: q[p][i] })) });
  const r = personasFromStdout(pline({ v: 1, questions: q, sides: { cand: { personas: PERSONAS.map(tr) } } }), { ...P, sides: ['cand'] });
  const a = r.sides.cand![0].answers[0];
  assert.equal(a.answer.length, MEASURE_BOUNDS.answer);
  assert.equal(a.why.length, MEASURE_BOUNDS.why);
  assert.equal(a.question.length, MEASURE_BOUNDS.question);
  assert.match(a.answer, /^Sure hidden \[redacted\] a+$/);
  assert.equal(r.questions.owner[0].length, MEASURE_BOUNDS.question);
  const je = personasFromStdout(pline({ v: 1, questions: QUESTIONS, sides: { cand: { personas: PERSONAS.map((p) => transcript(p, { judgeError: `bad ${'j'.repeat(900)} tok-sk-secret-value` })) } } }), { ...P, sides: ['cand'] });
  assert.ok(je.sides.cand![0].judgeError!.length <= MEASURE_BOUNDS.why);
});

// ---- the end line ----

function metrics(answer = 'a', why = 'w'): MeasureMetrics {
  const side = { personas: PERSONAS.map((p) => transcript(p, { answer, why })), answersAsked: 9, answersCaused: 9 };
  return { v: 1, kind: 'ab', cand: CAND, base: BASE, order: roundOrder(), journeys: allRuns(), chat: { base: side, cand: side }, facts: null, seconds: 1 };
}
const endOf = (m: MeasureMetrics): HistoryEntry => ({ at: 'x', sha: CAND, step: 'measure', event: 'end', ok: true, detail: 'd', metrics: m });

test('fitEndLine: a line within endLineBytes is kept; otherwise answers are cut first, then the reasons; still too big is error journeys', () => {
  const small = endOf(metrics());
  assert.deepEqual(fitEndLine(small), small);
  const big = fitEndLine(endOf(metrics('A'.repeat(600), 'W'.repeat(200))));
  assert.ok(Buffer.byteLength(JSON.stringify(big)) <= MEASURE_BOUNDS.endLineBytes);
  // 18 answers of 600 and reasons of 200 fit; make them not fit by inflating the journeys too
  const m = metrics('A'.repeat(600), 'W'.repeat(200));
  m.journeys = Array.from({ length: 60 }, (_, i) => run(1 + (i % 3), 'cand', `j${i}`, { consoleErrors: Array.from({ length: 10 }, () => 'E'.repeat(200)) }));
  const cut = fitEndLine(endOf(m));
  assert.ok(Buffer.byteLength(JSON.stringify(cut)) <= MEASURE_BOUNDS.endLineBytes);
  const a = cut.metrics!.chat!.cand.personas[0].answers[0];
  assert.ok(a.answer.length < 600, 'answers go first');
  assert.equal(cut.metrics!.journeys[0].consoleErrors.length, 10, 'verdict inputs are never trimmed');
  // fix round 1 (I1): more runs than any contract gives (10 journeys × 6) that do not fit even at the smallest signature cut:
  // the candidate's console output, error journeys, never 'prepare' (the Guard's own fault)
  m.journeys = Array.from({ length: 1500 }, (_, i) => run(1, 'cand', `j${i}`, { consoleErrors: Array.from({ length: 10 }, () => 'E'.repeat(200)) }));
  assert.throws(() => fitEndLine(endOf(m)), (e: unknown) => e instanceof MeasureError && e.failedStep === 'journeys');
});

test('fix round 1 (I1): multi-byte and JSON-escaped console signatures that overflow the end line are cut by bytes, the same way for equal signatures; the line always fits', () => {
  // a 6-journey contract (the design's size): 36 runs × 10 signatures × 200 UTF-16 units; CJK is 3 bytes a unit, an emoji 4 bytes
  // per 2 units, `"` and `\\` 2 bytes each in JSON
  const kinds = ['漢'.repeat(200), '"\\'.repeat(100), `${'😀'.repeat(99)}x`, `TypeError: ${'字'.repeat(189)}`];
  const sigs = (r: number) => Array.from({ length: 10 }, (_, k) => `${kinds[k % kinds.length].slice(0, 199)}${k}`);
  const m = metrics();
  m.chat = null;
  m.journeys = roundOrder().flatMap((sides, i) => sides.flatMap((side) => ['a', 'b', 'c', 'd', 'e', 'f'].map((j) => run(i + 1, side, `journey-${j}`, { consoleErrors: sigs(i) }))));
  const e = endOf(m);
  assert.ok(Buffer.byteLength(JSON.stringify(e)) > MEASURE_BOUNDS.endLineBytes, 'it overflows uncut (the old code gave failedStep prepare)');
  const cut = fitEndLine(e);
  assert.ok(Buffer.byteLength(JSON.stringify(cut)) <= MEASURE_BOUNDS.endLineBytes);
  const c = cut.metrics!;
  assert.equal(c.journeys.length, 36);
  for (const [i, j] of c.journeys.entries()) {
    assert.equal(j.consoleErrors.length, 10, 'the count of signatures is never trimmed');
    j.consoleErrors.forEach((x, k) => {
      assert.ok(m.journeys[i].consoleErrors[k].startsWith(x), 'a prefix of the signature');
      assert.ok(x.length > 0);
      const last = x.charCodeAt(x.length - 1);
      assert.ok(!(last >= 0xd800 && last <= 0xdbff), 'never half a surrogate pair');
      assert.equal(x, c.journeys[0].consoleErrors[k], 'equal signatures stay equal in every run (rule 3 still matches them)');
    });
  }
  // deterministic and byte-bounded: the same cut for the same text, at most the cap in JSON bytes
  for (const cap of SIGNATURE_BYTE_STEPS) {
    for (const k of kinds) {
      const x = cutToBytes(k, cap);
      assert.equal(x, cutToBytes(k, cap));
      assert.ok(Buffer.byteLength(JSON.stringify(x)) - 2 <= cap, `${cap}: ${x}`);
    }
  }
  assert.equal(cutToBytes('abc', 16), 'abc');
  // through the core: such a candidate is measured (ok:true), not a 'prepare' error
  const { fx, lines } = fakeFx({ sandbox: async () => ({ facts: { missionsByStatus: {}, agents: 1, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [], pendingApprovals: 0 }, journeys: m.journeys, chat: null }) });
  return runMeasure(fx, REQ).then((r) => {
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.ok(Buffer.byteLength(JSON.stringify(lines.at(-1))) <= MEASURE_BOUNDS.endLineBytes);
  });
});

// ---- runMeasure with a fake MeasureEffects ----

function fakeFx(o: { kept?: string[]; sandbox?: (p: SandboxPlan) => Promise<SandboxResult>; dumpBad?: boolean } = {}) {
  const lines: HistoryEntry[] = [];
  const plans: SandboxPlan[] = [];
  const kept = o.kept ?? [CAND_IMG, BASE_IMG];
  let t = Date.parse('2026-12-01T12:00:00.000Z');
  const fx: MeasureEffects = {
    backupsDir: BACKUPS,
    now: () => (t += 1000),
    record: async (e) => { lines.push(e); },
    imageKept: async (tag) => kept.includes(tag),
    checkDump: async (p) => { if (o.dumpBad) throw new MeasureError('backup', `${p} is a symbolic link`); },
    sandbox: async (p) => { plans.push(p); return o.sandbox ? o.sandbox(p) : { facts: { missionsByStatus: {}, agents: 1, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [], pendingApprovals: 0 }, journeys: allRuns(), chat: null }; },
    redact: (s, max) => s.replaceAll('sk-live-token', '[redacted]').slice(0, max),
  };
  return { fx, lines, plans };
}
const HIST = JSON.stringify({ at: 'x', sha: CAND, step: 'backup', event: 'end', ok: true, detail: `${BACKUPS}/axion-20261201T090000Z.dump` });
const REQ = { cand: CAND, base: BASE, personas: false, chatOnly: false, state: STATE, historyText: HIST, now: Date.parse('2026-12-01T12:00:00.000Z') };

test('runMeasure: start and end lines; the end line carries the metrics; the sandbox gets the images, the dump and the migrate flags', async () => {
  const { fx, lines, plans } = fakeFx();
  const r = await runMeasure(fx, REQ);
  assert.equal(r.ok, true);
  assert.deepEqual(lines.map((l) => [l.step, l.event, l.ok, l.sha]), [['measure', 'start', undefined, CAND], ['measure', 'end', true, CAND]]);
  const m = lines[1].metrics!;
  assert.deepEqual([m.v, m.kind, m.cand, m.base, m.order, m.journeys.length, m.chat], [1, 'ab', CAND, BASE, roundOrder(), 12, null]);
  assert.ok(Number.isInteger(m.seconds) && m.seconds >= 0);
  assert.deepEqual(plans[0], {
    kind: 'ab', cand: { sha: CAND, image: CAND_IMG, migrate: true }, base: { sha: BASE, image: BASE_IMG, migrate: false },
    dump: `${BACKUPS}/axion-20261201T090000Z.dump`, journeys: true, personas: false, now: REQ.now, deadline: Date.parse(lines[0].at) + MEASURE_TIMEOUT_MS,
  });
  // fix round 1 (I2): the deadline is the run's start plus measureTimeoutMs (the CLI passes the configured one)
  const t = fakeFx();
  await runMeasure(t.fx, REQ, { timeoutMs: 600_000 });
  assert.equal(t.plans[0].deadline, Date.parse(t.lines[0].at) + 600_000);
  assert.ok(!lines.some((l) => l.event === 'outcome' || 'outcome' in l), 'never an outcome line');
});

test('runMeasure: --chat-only measures the live image alone with the newest backup of any commit; a non-live commit is error image', async () => {
  const hist = `${HIST}\n${JSON.stringify({ at: 'y', sha: OLD, step: 'backup', event: 'end', ok: true, detail: `${BACKUPS}/axion-20261201T110000Z.dump` })}`;
  const chat = { base: null, cand: { personas: PERSONAS.map((p) => transcript(p)), answersAsked: 9, answersCaused: 9 } };
  const { fx, lines, plans } = fakeFx({ sandbox: async () => ({ facts: { missionsByStatus: {}, agents: 1, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [], pendingApprovals: 0 }, journeys: [], chat }) });
  const r = await runMeasure(fx, { ...REQ, base: null, chatOnly: true, historyText: hist });
  assert.equal(r.ok, true);
  assert.deepEqual([plans[0].kind, plans[0].base, plans[0].cand.migrate, plans[0].journeys, plans[0].personas, plans[0].dump],
    ['chat', null, true, false, true, `${BACKUPS}/axion-20261201T110000Z.dump`]);
  assert.deepEqual([lines[1].metrics!.kind, lines[1].metrics!.order, lines[1].metrics!.chat], ['chat', [], chat]);
  const g = fakeFx();
  const r2 = await runMeasure(g.fx, { ...REQ, cand: BASE, base: null, chatOnly: true });
  assert.deepEqual(r2, { ok: false, failedStep: 'image', reason: r2.ok ? '' : r2.reason });
  assert.equal(g.plans.length, 0);
});

test('runMeasure: every error is an end line ok:false with its failedStep and a redacted reason; anything unexpected is prepare', async () => {
  const cases: [Parameters<typeof fakeFx>[0], Partial<typeof REQ>, string][] = [
    [{ kept: [CAND_IMG] }, {}, 'image'],
    [{}, { state: null as unknown as GuardState }, 'image'],
    [{}, { historyText: '' }, 'backup'],
    [{ dumpBad: true }, {}, 'backup'],
    [{ sandbox: async () => { throw new MeasureError('boot', 'axion-measure-00000001-appc reports commit x; token sk-live-token'); } }, {}, 'boot'],
    [{ sandbox: async () => { throw new Error('docker: daemon gone sk-live-token'); } }, {}, 'prepare'],
  ];
  for (const [o, req, step] of cases) {
    const { fx, lines, plans } = fakeFx(o);
    const r = await runMeasure(fx, { ...REQ, ...req });
    assert.equal(r.ok, false, step);
    assert.equal(!r.ok && r.failedStep, step);
    const end = lines.at(-1)!;
    assert.deepEqual([end.step, end.event, end.ok, end.failedStep], ['measure', 'end', false, step]);
    assert.equal(end.metrics, undefined, 'never metrics on an error');
    assert.ok(!JSON.stringify(lines).includes('sk-live-token'), 'the reason is redacted');
    if (step === 'image' || step === 'backup') assert.equal(plans.length, 0, 'nothing started');
  }
});

test('runMeasure: answers caused beyond the asked count is error count (the core re-checks the sandbox\'s numbers)', async () => {
  const chat = { base: null, cand: { personas: PERSONAS.map((p) => transcript(p)), answersAsked: 9, answersCaused: 10 } };
  const { fx, lines } = fakeFx({ sandbox: async () => ({ facts: { missionsByStatus: {}, agents: 1, agentsByDepartment: { QA: ['Tester-01'] }, openMissions: [], pendingApprovals: 0 }, journeys: [], chat }) });
  const r = await runMeasure(fx, { ...REQ, base: null, chatOnly: true });
  assert.equal(!r.ok && r.failedStep, 'count');
  assert.equal(lines.at(-1)!.metrics, undefined);
});

test('runMeasure refuses a malformed request before any history line', async () => {
  for (const req of [{ cand: 'abc' }, { base: 'x' }, { chatOnly: true }, { base: null }, { base: null, personas: true, chatOnly: false }, { personas: true, chatOnly: true, base: null }]) {
    const { fx, lines } = fakeFx();
    await assert.rejects(runMeasure(fx, { ...REQ, ...req } as typeof REQ), Error, JSON.stringify(req));
    assert.deepEqual(lines, []);
  }
});
