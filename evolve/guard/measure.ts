// Step 6 (outcome metrics and simulated users): the pure core of `axion-guard measure`. No I/O here: Docker, the files and
// the history go through MeasureEffects (effects-measure.ts is the real one).
//
// A run, under the Guard lock after the leftover sweep (cli.ts), in this order (the step 6 plan, Task 1):
//   1. images: the kept app images of both commits (imageOf + docker image inspect; a missing one is error 'image', nothing
//      started), the dump (findDump + the effects' lstat checks, error 'backup'), the cached browsers/deps image (S6-P12);
//   2. one isolated network per copy (S6-P9), its postgres, pg_restore --no-owner --no-acl, the manifest count check;
//   3. the facts sheet, read once from the base copy (or the only copy) before any app boots (S6-P8);
//   4. the password hash (deps image, --network none), the 3 accounts and the stamping (S6-R16) in each copy's database;
//   5. token-less apps, health reporting exactly the expected commit, their IPs (S6-P1), the journeys container;
//   6. with --personas: the apps go, stamp again, max(messages.id), the egress joins, the apps boot with the chat token
//      (S6-P5, S6-P6), the personas container, the answers counted (more than asked: error 'count');
//   7. cleanup of every object of the run, in `finally`, also on every error path.
// --chat-only: one copy (-nc, -pgc, -appc) of the live image, the token boot straight after stamping, no journeys.
// The end line is the ONLY place the metrics go (invariant 6): `{step: 'measure', event: 'end', ok: true, detail, metrics}`,
// or `ok: false` with `failedStep` and a redacted `reason`. It never writes an outcome, state.json, a slot or the front.
// Every text that came from candidate code or a model is stripped, redacted and bounded (invariant 5; redactUntrusted).

import type { GuardState } from './state.ts';
import type { HistoryEntry } from './deploy.ts';
import { JOURNEYS_RESULT_MARK, MEASURE_BOUNDS, PERSONAS_RESULT_MARK, roundOrder } from './measure-types.ts';
import type { ChatAnswer, ChatSide, Facts, JourneyRun, MeasureMetrics, PersonaTranscript, Side } from './measure-types.ts';
import { redactUntrusted } from './test-run.ts';

export const MEASURE_FAILED_STEPS = ['image', 'backup', 'restore', 'accounts', 'boot', 'journeys', 'personas', 'count', 'prepare'] as const;
export type MeasureFailedStep = typeof MEASURE_FAILED_STEPS[number];

/** an error of one phase of a run: the end line's failedStep. Anything else thrown is 'prepare' (the Guard's own fault). */
export class MeasureError extends Error {
  readonly failedStep: MeasureFailedStep;
  constructor(failedStep: MeasureFailedStep, message: string) { super(message); this.failedStep = failedStep; }
}

const SHA_RE = /^[0-9a-f]{40}$/;
/** the server's tenant (server/src/config.ts DEFAULT_TENANT); the env sets no other */
export const TENANT = 't-1';
const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** S6-P13: the only dump name measure mounts (backup.sh / db-backup.mjs: axion-<utc>.dump) */
export const DUMP_NAME_RE = /^axion-[A-Za-z0-9T:._-]+\.dump$/;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

// ---- images and the dump ----

/** the app image tag of `sha`: activeImage when it is the live commit, previousImage when it is the previous one, else null */
export function imageOf(state: GuardState | null, sha: string): string | null {
  if (!state) return null;
  if (state.activeSha === sha && state.activeImage) return state.activeImage;
  if (state.previousSha === sha && state.previousImage) return state.previousImage;
  return null;
}

/**
 * S6-P13: the dump of the newest Guard history line `{sha, step: 'backup', event: 'end', ok: true}` (any sha when `sha` is
 * null: --chat-only). Its `detail` is the path backup() returned. It must lie directly in `backupsDir` and be named
 * axion-<…>.dump; the newest line decides (a bad path is refused, never an older one used instead). Throws error 'backup'.
 * The effects check the file itself (a regular file, no symbolic link on the way).
 */
export function findDump(historyText: string, sha: string | null, backupsDir: string): string {
  let path: string | null = null;
  for (const line of historyText.split('\n')) {
    if (line.trim() === '') continue;
    let e: unknown;
    try { e = JSON.parse(line); } catch { continue; }
    if (!isObject(e) || e.step !== 'backup' || e.event !== 'end' || e.ok !== true) continue;
    if (sha !== null && e.sha !== sha) continue;
    path = typeof e.detail === 'string' ? e.detail : '';
  }
  if (path === null) throw new MeasureError('backup', sha ? `no backup of ${sha} in the Guard's history (its deploy took none)` : 'no backup in the Guard\'s history');
  const dir = backupsDir.replace(/\/+$/, '');
  const name = path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : null;
  if (name === null || !DUMP_NAME_RE.test(name) || name.includes('/') || name.startsWith('.')) {
    throw new MeasureError('backup', `the backup path ${JSON.stringify(path.slice(0, 200))} is not an axion-<…>.dump directly in ${dir}`);
  }
  return path;
}

// ---- the env allow-list (S6-P6) ----

export type ChatToken = {
  /** the n of CHAT_MODEL=claude-<n> and CLAUDE_CODE_OAUTH_TOKEN<n> */
  n: string;
  token: string;
  chatModel: string;
  /** live.env's CLOUD_MODEL<n>, if it has one */
  cloudModel: string | null;
};

const CHAT_MODEL_RE = /^claude-([1-9][0-9]?)$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

/** KEY=VALUE as docker --env-file reads it (no quotes; the last one wins); the value trimmed */
function envValue(text: string, key: string): string | undefined {
  let v: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0 && line.slice(0, i).trim() === key) v = line.slice(i + 1).trim();
  }
  return v;
}

/**
 * S6-P6: the live chat token: n from live.env's CHAT_MODEL=claude-<n> (refuse anything else), CLAUDE_CODE_OAUTH_TOKEN<n>
 * (must be set) and CLOUD_MODEL<n> when present. Error 'prepare'; the messages name variables, never values.
 */
export function chatTokenFrom(liveEnvText: string): ChatToken {
  const chatModel = envValue(liveEnvText, 'CHAT_MODEL') ?? '';
  const m = CHAT_MODEL_RE.exec(chatModel);
  if (!m) throw new MeasureError('prepare', 'live.env\'s CHAT_MODEL must be claude-<n> (1..99): a chat check needs the live chat model\'s numbered token');
  const n = m[1];
  const token = envValue(liveEnvText, `CLAUDE_CODE_OAUTH_TOKEN${n}`) ?? '';
  if (token === '' || /\s/.test(token)) throw new MeasureError('prepare', `live.env has no usable CLAUDE_CODE_OAUTH_TOKEN${n} (CHAT_MODEL=claude-${n})`);
  const cloud = envValue(liveEnvText, `CLOUD_MODEL${n}`);
  if (cloud !== undefined && cloud !== '' && !MODEL_RE.test(cloud)) throw new MeasureError('prepare', `live.env's CLOUD_MODEL${n} is not a model id`);
  return { n, token, chatModel, cloudModel: cloud ? cloud : null };
}

/** invariant 2: the only DATABASE_URL a sandbox app gets: this run's own postgres of that side */
const SANDBOX_DB_RE = (side: Side) => new RegExp(`^postgresql://postgres:[0-9a-f]{16,128}@axion(-[a-z0-9]+)*-measure-[0-9a-f]{8}-pg${side === 'base' ? 'b' : 'c'}:5432/axion$`);

/**
 * S6-P6: a sandbox app's environment, exactly: bootOffline's names (AXION_LEADER=lock: the responder sweep runs on leader
 * acquire), DATABASE_URL (this run's own postgres of that side, else it throws) and AXION_MIGRATE_ON_START; with `token`
 * (the personas phase only) also CHAT_MODEL, CLAUDE_CODE_OAUTH_TOKEN<n>, CLOUD_MODEL<n> if live.env has it, HTTPS_PROXY=<the
 * egress> and NO_PROXY=127.0.0.1,localhost. Nothing else. `args` holds names only for every value that is a secret or comes
 * from live.env; `env` holds those values (they go to the docker CLI's environment, never argv).
 */
export function appEnv(o: { side: Side; dbUrl: string; migrate: boolean; token?: ChatToken; egressUrl?: string }): { args: string[]; env: Record<string, string> } {
  if (!SANDBOX_DB_RE(o.side).test(o.dbUrl)) throw new Error(`appEnv: the DATABASE_URL of the ${o.side} copy must name this run's measure postgres of that side`);
  const args = ['-e', 'DATABASE_URL', '-e', `AXION_MIGRATE_ON_START=${o.migrate ? 1 : 0}`, '-e', 'AXION_LEADER=lock', '-e', 'UPLOAD_DIR=/tmp/uploads',
    '-e', 'AUDIT_ANCHOR_FILE=/tmp/audit-anchors.jsonl', '-e', 'CLOUD_MODEL_HOME=/tmp/cloud-home', '-e', 'BACKUP_DIR=/tmp/backups'];
  const env: Record<string, string> = { DATABASE_URL: o.dbUrl };
  if (o.token) {
    const t = o.token;
    if (!/^[1-9][0-9]?$/.test(t.n) || t.chatModel !== `claude-${t.n}`) throw new Error('appEnv: the chat token does not match its CHAT_MODEL');
    if (!o.egressUrl || !/^http:\/\/[a-z0-9][a-z0-9.-]*:\d{1,5}$/.test(o.egressUrl)) throw new Error('appEnv: a token boot needs the egress URL');
    args.push('-e', 'CHAT_MODEL', '-e', `CLAUDE_CODE_OAUTH_TOKEN${t.n}`);
    env.CHAT_MODEL = t.chatModel;
    env[`CLAUDE_CODE_OAUTH_TOKEN${t.n}`] = t.token;
    if (t.cloudModel !== null) {
      args.push('-e', `CLOUD_MODEL${t.n}`);
      env[`CLOUD_MODEL${t.n}`] = t.cloudModel;
    }
    args.push('-e', `HTTPS_PROXY=${o.egressUrl}`, '-e', 'NO_PROXY=127.0.0.1,localhost');
  }
  return { args, env };
}

/** S6-P7: AXION_MIGRATE_ON_START: 1 for the candidate, for the base when base == candidate (A/A) and for --chat-only; else 0 */
export function migrateFlag(side: Side, cand: string, base: string | null, chatOnly: boolean): boolean {
  return side === 'cand' || chatOnly || base === cand;
}

// ---- the sandbox accounts (S6-R9) ----

export type Account = { persona: string; name: string; role: 'admin' | 'member'; id: string; device: string; hue: number };
/** the 3 fixed persona/journey accounts, created only in a sandbox database: an admin and two members (the journeys use the admin) */
export const ACCOUNTS: readonly Account[] = [
  { persona: 'owner', name: 'Measure Owner', role: 'admin', id: 'u-measure-owner', device: 'd-measure-owner', hue: 210 },
  { persona: 'member', name: 'Measure Member', role: 'member', id: 'u-measure-member', device: 'd-measure-member', hue: 130 },
  { persona: 'newcomer', name: 'Measure Newcomer', role: 'member', id: 'u-measure-newcomer', device: 'd-measure-newcomer', hue: 30 },
];
/** the fixed axion_dev cookie format of a sandbox account (the server's own rule is ^[A-Za-z0-9_-]{8,64}$); a fresh value per run */
export const DEV_COOKIE_RE = /^measure-(owner|member|newcomer)-[0-9a-f]{16}$/;
export function devCookie(persona: string, hex16: string): string {
  const v = `measure-${persona}-${hex16}`;
  if (!DEV_COOKIE_RE.test(v)) throw new Error(`not a sandbox device cookie: ${JSON.stringify(v)}`);
  return v;
}

/** an argon2id hash as @node-rs/argon2 prints it */
export const ARGON2_RE = /^\$argon2id\$v=19\$m=\d{1,7},t=\d{1,3},p=\d{1,3}\$[A-Za-z0-9+/]{11,64}\$[A-Za-z0-9+/]{16,128}$/;
/**
 * The fixed inline code the hash container runs (deps image, --network none): prints the argon2 hash of $AXION_MEASURE_PW
 * with the server's own library (the sign-in checks passwords with it). The password reaches it only in its environment.
 */
export const HASH_JS = "const a=require('/app/server/node_modules/@node-rs/argon2');a.hash(process.env.AXION_MEASURE_PW).then((h)=>{process.stdout.write(h+'\\n')},(e)=>{process.stderr.write(String(e)+'\\n');process.exit(1)})";

const sqlText = (s: string) => {
  if (!/^[A-Za-z0-9 ._:$/+=,-]*$/.test(s)) throw new Error(`not a plain SQL literal: ${JSON.stringify(s.slice(0, 80))}`);
  return `'${s}'`;
};

/**
 * The 3 accounts in one sandbox database: each user approved (role as ACCOUNTS), each with one approved device whose
 * client_id is the sha256 of its axion_dev cookie (the server stores only that hash). One password hash for all three. Only
 * the hash and the cookie hashes are in the SQL (never the password); every value is checked against a strict pattern.
 */
export function accountsSql(tenant: string, hash: string, devHashes: Record<string, string>): string {
  if (!TENANT_RE.test(tenant)) throw new Error(`not a tenant id: ${JSON.stringify(tenant)}`);
  if (!ARGON2_RE.test(hash)) throw new Error('not an argon2id hash');
  const keys = Object.keys(devHashes).sort();
  if (keys.join(',') !== ACCOUNTS.map((a) => a.persona).sort().join(',')) throw new Error('accountsSql needs one device hash per account');
  for (const a of ACCOUNTS) if (!/^[0-9a-f]{64}$/.test(devHashes[a.persona])) throw new Error(`not a sha256: the device of ${a.persona}`);
  const t = sqlText(tenant);
  const users = ACCOUNTS.map((a) => `(${sqlText(a.id)}, ${t}, ${sqlText(a.name)}, ${sqlText(a.name.toLocaleLowerCase('en-US'))}, ${sqlText(hash)}, ${sqlText(a.role)}, 'approved', `
    + `'{"kind":"initials","hue":${a.hue}}'::jsonb, now(), 'axion-guard measure')`);
  const devices = ACCOUNTS.map((a) => `(${sqlText(a.device)}, ${t}, ${sqlText(a.id)}, ${sqlText(devHashes[a.persona])}, 'Measure sandbox', 'desktop', 'Chromium', 'approved')`);
  return 'begin; '
    + `insert into users (id, tenant_id, name, name_key, pass_hash, role, status, avatar, approved_at, approved_by) values ${users.join(', ')}; `
    + `insert into devices (id, tenant_id, user_id, client_id, name, kind, browser, status) values ${devices.join(', ')}; `
    + 'commit;';
}

// ---- fixed SQL for the copies (run only through `docker exec <p>-measure-<id>-pg[bc] psql`) ----

/** S6-R16: every message still waiting for an answer (its latest receipt queued or delivered) is marked handled, so the responder's startup sweep answers nothing old */
export const STAMP_SQL = 'insert into message_receipts (message_id, state) select m.id, \'acknowledged\' from messages m '
  + 'where (select r.state from message_receipts r where r.message_id = m.id order by r.id desc limit 1) in (\'queued\', \'delivered\');';
/** the newest message id before the token boot: the answer counts look only past it */
export const MAX_MESSAGE_ID_SQL = 'select coalesce(max(id), 0) from messages;';

const sinceId = (since: string) => {
  if (!/^(0|[1-9][0-9]{0,17})$/.test(since)) throw new Error(`not a message id: ${JSON.stringify(since)}`);
  return since;
};
const DIRECT = 'join conversation_threads t on t.id = m.thread_id where t.scope = \'direct\' and t.kind in (\'gm\', \'agent-direct\')';
/** S6-R16: the agent answers in the direct chats since `sinceMessageId` (every one the run caused) */
export function answersCausedSql(sinceMessageId: string): string {
  return `select count(*) from messages m ${DIRECT} and m.author_kind = 'agent' and m.id > ${sinceId(sinceMessageId)};`;
}
/** the persons' messages in the direct chats since `sinceMessageId` (what the run asked) */
export function answersAskedSql(sinceMessageId: string): string {
  return `select count(*) from messages m ${DIRECT} and m.author_kind = 'human' and m.id > ${sinceId(sinceMessageId)};`;
}

/** one whole number printed by psql -At */
export function countFrom(stdout: string, what: string): number {
  const t = stdout.trim();
  // the output is not quoted: a copy's database is written by candidate code
  if (!/^(0|[1-9][0-9]{0,17})$/.test(t)) throw new Error(`${what}: psql printed no whole number (${t.length} characters)`);
  return Number(t);
}

const OPEN_EXCLUDED = "('completed', 'failed', 'canceled', 'archived')";
/**
 * S6-P16: the facts sheet (the admin's view of company-context.ts): missions by status, the agent count, the newest 20 open
 * mission titles (at most 100 characters) with their shared flag, and the pending approvals count; one JSON row.
 */
export const FACTS_SQL = 'select json_build_object('
  + `'missionsByStatus', coalesce((select json_object_agg(status, n) from (select status, count(*)::int as n from missions where tenant_id = '${TENANT}' and deleted_at is null group by status) s), '{}'::json), `
  + `'agents', (select count(*)::int from agent_definitions where tenant_id = '${TENANT}'), `
  + `'agentsByDepartment', coalesce((select json_object_agg(d.dept, d.names) from (select left(coalesce(dept, ''), 60) as dept, `
  + `json_agg(left(coalesce(name, ''), 60) order by name) as names from agent_definitions where tenant_id = '${TENANT}' group by 1) d), '{}'::json), `
  + `'openMissions', coalesce((select json_agg(json_build_object('title', o.title, 'shared', o.shared) order by o.updated_at desc) from (select left(coalesce(r.title, ''), 100) as title, m.shared, m.updated_at from missions m `
  + `left join mission_revisions r on r.mission_id = m.id and r.revision = m.current_revision where m.tenant_id = '${TENANT}' and m.deleted_at is null and m.status not in ${OPEN_EXCLUDED} `
  + 'order by m.updated_at desc limit 20) o), \'[]\'::json), '
  + `'pendingApprovals', (select count(*)::int from approval_requests a join missions m on m.id = a.mission_id where a.tenant_id = '${TENANT}' and a.state = 'pending' and m.deleted_at is null)`
  + ');';

const STATUS_RE = /^[a-z_]{1,40}$/;
const wholeNumber = (v: unknown, max = 1e9) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

/** strict parse of FACTS_SQL's row: error 'restore'. Titles are live user text: stripped, redacted and bounded */
export function factsFrom(stdout: string, secrets: string[] = []): Facts {
  const bad = (why: string): never => { throw new MeasureError('restore', `the facts sheet is not valid: ${why}`); };
  let v: unknown;
  try { v = JSON.parse(stdout.trim()); } catch { bad('not JSON'); }
  if (!isObject(v)) return bad('not an object');
  const keys = Object.keys(v).sort().join(',');
  if (keys !== 'agents,agentsByDepartment,missionsByStatus,openMissions,pendingApprovals') bad(`keys ${keys}`);
  const byStatus: Record<string, number> = {};
  if (!isObject(v.missionsByStatus)) bad('missionsByStatus');
  for (const [k, n] of Object.entries(v.missionsByStatus as Record<string, unknown>)) {
    if (!STATUS_RE.test(k) || !wholeNumber(n)) bad(`missionsByStatus ${JSON.stringify(k)}`);
    byStatus[k] = n as number;
  }
  if (!wholeNumber(v.agents) || !wholeNumber(v.pendingApprovals)) bad('agents / pendingApprovals');
  // S6-R21: department -> agent names (config data, still redacted and bounded like titles); the judge checks the roster against it
  if (!isObject(v.agentsByDepartment)) bad('agentsByDepartment');
  const byDept: Record<string, string[]> = {};
  for (const [dept, names] of Object.entries(v.agentsByDepartment as Record<string, unknown>).slice(0, MEASURE_BOUNDS.departments)) {
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) bad(`agentsByDepartment ${JSON.stringify(dept).slice(0, 80)}`);
    const key = redactUntrusted(dept, secrets, MEASURE_BOUNDS.agentName) || '(none)';
    byDept[key] = (names as string[]).slice(0, MEASURE_BOUNDS.agentsPerDepartment).map((n) => redactUntrusted(n, secrets, MEASURE_BOUNDS.agentName));
  }
  if (!Array.isArray(v.openMissions)) bad('openMissions');
  const open = (v.openMissions as unknown[]).slice(0, MEASURE_BOUNDS.openMissions).map((m) => {
    if (!isObject(m) || typeof m.title !== 'string' || typeof m.shared !== 'boolean' || Object.keys(m).length !== 2) return bad('an open mission');
    return { title: redactUntrusted(m.title, secrets, MEASURE_BOUNDS.title), shared: m.shared };
  });
  return { missionsByStatus: byStatus, agents: v.agents as number, agentsByDepartment: byDept, openMissions: open, pendingApprovals: v.pendingApprovals as number };
}

/** the tables db-backup.mjs counts into its manifest (the restore check compares only these) */
export const RESTORE_TABLES = ['tenants', 'users', 'devices', 'sessions', 'audit_events', 'missions', 'mission_revisions', 'mission_runs', 'tasks', 'uploads',
  'idempotency_keys', 'events', 'approval_requests', 'approval_decisions', 'notifications', 'notification_reads', 'schema_migrations'] as const;

/** the counts of a dump's .json manifest, for the known tables only; throws when it is not a manifest */
export function manifestCounts(text: string): Record<string, number> {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Error('the dump\'s manifest is not JSON'); }
  if (!isObject(v) || !isObject(v.counts)) throw new Error('the dump\'s manifest has no counts');
  const out: Record<string, number> = {};
  for (const t of RESTORE_TABLES) {
    const n = v.counts[t];
    if (n === undefined) continue;
    if (!wholeNumber(n, 1e15)) throw new Error(`the dump's manifest count of ${t} is not a whole number`);
    out[t] = n as number;
  }
  return out;
}

/** one JSON row of the restored counts of `tables` (each must be a RESTORE_TABLES name) */
export function restoreCountsSql(tables: string[]): string {
  for (const t of tables) if (!(RESTORE_TABLES as readonly string[]).includes(t)) throw new Error(`not a manifest table: ${JSON.stringify(t)}`);
  return `select json_build_object(${tables.map((t) => `'${t}', (select count(*) from ${t})`).join(', ')});`;
}

// ---- the result lines (PF-3: THE parsers; the scripts' tests import them) ----

/** a result line longer than this is refused before it is parsed (the end line itself is bounded by MEASURE_BOUNDS.endLineBytes) */
export const RESULT_LINE_MAX_BYTES = 4 * MEASURE_BOUNDS.endLineBytes;
const MS_MAX = 3_600_000;
const FAILED_REQUESTS_MAX = 100_000;

/** the last non-empty stdout line, which must be `<mark>{json}`: anything else is `step`'s error (quoting the line redacted) */
function resultJson(stdout: string, mark: string, step: MeasureFailedStep, what: string, secrets: string[]): unknown {
  const last = stdout.trimEnd().split('\n').at(-1) ?? '';
  if (Buffer.byteLength(last) > RESULT_LINE_MAX_BYTES) throw new MeasureError(step, `the ${what} result line is over ${RESULT_LINE_MAX_BYTES} bytes`);
  if (!last.startsWith(mark)) {
    throw new MeasureError(step, `the ${what} printed no result line last (last line: ${JSON.stringify(redactUntrusted(last, secrets, 200))})`);
  }
  try { return JSON.parse(last.slice(mark.length)); } catch { throw new MeasureError(step, `the ${what} result line is not JSON`); }
}

function exactKeys(o: Record<string, unknown>, keys: string[], fail: (why: string) => never, at: string): void {
  const have = Object.keys(o).sort().join(',');
  const want = [...keys].sort().join(',');
  if (have !== want) fail(`${at}: keys ${have}, expected ${want}`);
}

/**
 * The journeys container's result (`AXION-JOURNEYS-RESULT {v:1, runs}`, its last stdout line). Strict: exactly one run per
 * (round, side, journey) of `plan` × `journeys` (the contract's names), no other key anywhere; readyMs null or 0..1 h,
 * failedRequests a whole number. Console signatures are untrusted text: stripped, redacted with `secrets`, cut to
 * MEASURE_BOUNDS.signature, at most MEASURE_BOUNDS.signaturesPerRun per run. Any violation: error 'journeys', never metrics.
 */
export function journeysFromStdout(stdout: string, o: { plan: Side[][]; journeys: string[]; secrets: string[] }): JourneyRun[] {
  const fail = (why: string): never => { throw new MeasureError('journeys', `the journeys result is not valid: ${why}`); };
  const v = resultJson(stdout, JOURNEYS_RESULT_MARK, 'journeys', 'journeys', o.secrets);
  if (!isObject(v)) return fail('not an object');
  exactKeys(v, ['v', 'runs'], fail, 'the line');
  if (v.v !== 1) fail(`v ${JSON.stringify(v.v)}`);
  if (!Array.isArray(v.runs)) return fail('runs is not a list');
  const want = new Set(o.plan.flatMap((sides, i) => sides.flatMap((s) => o.journeys.map((j) => `${i + 1}/${s}/${j}`))));
  if (v.runs.length !== want.size) fail(`${v.runs.length} runs, expected ${want.size}`);
  const seen = new Set<string>();
  return (v.runs as unknown[]).map((r, i): JourneyRun => {
    const at = `run ${i + 1}`;
    if (!isObject(r)) return fail(`${at} is not an object`);
    exactKeys(r, ['round', 'side', 'journey', 'ok', 'readyMs', 'failedRequests', 'consoleErrors'], fail, at);
    const key = `${String(r.round)}/${String(r.side)}/${String(r.journey)}`;
    if (!Number.isInteger(r.round) || (r.side !== 'base' && r.side !== 'cand') || typeof r.journey !== 'string' || !want.has(key)) fail(`${at}: ${redactUntrusted(key, o.secrets, 80)} is not in the plan`);
    if (seen.has(key)) fail(`${at}: ${key} twice`);
    seen.add(key);
    if (typeof r.ok !== 'boolean') fail(`${at}: ok`);
    if (r.readyMs !== null && !(typeof r.readyMs === 'number' && Number.isFinite(r.readyMs) && r.readyMs >= 0 && r.readyMs <= MS_MAX)) fail(`${at}: readyMs`);
    if (!wholeNumber(r.failedRequests, FAILED_REQUESTS_MAX)) fail(`${at}: failedRequests`);
    if (!Array.isArray(r.consoleErrors) || !r.consoleErrors.every((x) => typeof x === 'string')) fail(`${at}: consoleErrors`);
    const consoleErrors = (r.consoleErrors as string[]).slice(0, MEASURE_BOUNDS.signaturesPerRun).map((x) => redactUntrusted(x, o.secrets, MEASURE_BOUNDS.signature));
    return { round: r.round as number, side: r.side as Side, journey: r.journey as string, ok: r.ok as boolean, readyMs: r.readyMs as number | null,
      failedRequests: r.failedRequests as number, consoleErrors };
  });
}

export type PersonasResult = { questions: Record<string, string[]>; sides: Partial<Record<Side, PersonaTranscript[]>> };

/**
 * The personas container's result (`AXION-PERSONAS-RESULT {v:1, questions, sides}`, its last stdout line). Strict: questions
 * holds exactly `personas`, 3 each; sides holds exactly `sides`, each with every persona once (in any order; returned in
 * `personas` order), 3 answers with turns 1, 2, 3 whose questions are the persona's questions in order (S6-R15: both copies
 * got the same ones); score an integer 1..5 or null; a transcript with a judgeError has no score, one without has a score
 * on every answer that did not fail. No other key anywhere. Questions, answers, reasons and judge errors are untrusted text:
 * stripped, redacted with `secrets` and cut to MEASURE_BOUNDS. Any violation: error 'personas', never metrics.
 */
export function personasFromStdout(stdout: string, o: { personas: string[]; sides: Side[]; secrets: string[] }): PersonasResult {
  const fail = (why: string): never => { throw new MeasureError('personas', `the personas result is not valid: ${why}`); };
  const v = resultJson(stdout, PERSONAS_RESULT_MARK, 'personas', 'personas', o.secrets);
  if (!isObject(v)) return fail('not an object');
  exactKeys(v, ['v', 'questions', 'sides'], fail, 'the line');
  if (v.v !== 1) fail(`v ${JSON.stringify(v.v)}`);
  if (!isObject(v.questions)) return fail('questions');
  exactKeys(v.questions, o.personas, fail, 'questions');
  const rawQ: Record<string, string[]> = {};
  for (const p of o.personas) {
    const q = v.questions[p];
    if (!Array.isArray(q) || q.length !== 3 || !q.every((x) => typeof x === 'string')) fail(`questions of ${p}: 3 strings`);
    rawQ[p] = q as string[];
  }
  const text = (s: string, max: number) => redactUntrusted(s, o.secrets, max);
  if (!isObject(v.sides)) return fail('sides');
  exactKeys(v.sides, o.sides, fail, 'sides');
  const sides: Partial<Record<Side, PersonaTranscript[]>> = {};
  for (const side of o.sides) {
    const s = v.sides[side];
    if (!isObject(s)) return fail(`side ${side}`);
    exactKeys(s, ['personas'], fail, `side ${side}`);
    if (!Array.isArray(s.personas) || s.personas.length !== o.personas.length) return fail(`side ${side}: ${o.personas.length} personas`);
    const byPersona = new Map<string, PersonaTranscript>();
    for (const t of s.personas as unknown[]) {
      if (!isObject(t)) return fail(`side ${side}: a transcript`);
      exactKeys(t, ['persona', 'answers', 'judgeError'], fail, `side ${side} transcript`);
      const p = t.persona;
      if (typeof p !== 'string' || !o.personas.includes(p) || byPersona.has(p)) return fail(`side ${side}: persona ${typeof p === 'string' && byPersona.has(p) ? `${p} twice` : 'not one of the run\'s personas'}`);
      const at = `${side}/${p}`;
      if (t.judgeError !== null && typeof t.judgeError !== 'string') fail(`${at}: judgeError`);
      const judged = t.judgeError === null;
      if (!Array.isArray(t.answers) || t.answers.length !== 3) return fail(`${at}: 3 answers`);
      const answers = (t.answers as unknown[]).map((a, i): ChatAnswer => {
        if (!isObject(a)) return fail(`${at}: answer ${i + 1}`);
        exactKeys(a, ['turn', 'question', 'answer', 'ms', 'failed', 'score', 'why'], fail, `${at} answer ${i + 1}`);
        if (a.turn !== i + 1) fail(`${at}: answer ${i + 1} has turn ${JSON.stringify(a.turn)}`);
        if (a.question !== rawQ[p][i]) fail(`${at}: turn ${i + 1} asked another question than the persona's (S6-R15)`);
        if (typeof a.answer !== 'string' || typeof a.why !== 'string' || typeof a.failed !== 'boolean') fail(`${at}: turn ${i + 1} answer/why/failed`);
        if (a.ms !== null && !(typeof a.ms === 'number' && Number.isFinite(a.ms) && a.ms >= 0 && a.ms <= MS_MAX)) fail(`${at}: turn ${i + 1} ms`);
        const scored = typeof a.score === 'number' && Number.isInteger(a.score) && a.score >= 1 && a.score <= 5;
        if (a.score !== null && !scored) fail(`${at}: turn ${i + 1} score ${JSON.stringify(a.score)}`);
        if (!judged && a.score !== null) fail(`${at}: a judge error carries no score`);
        if (judged && a.score === null && a.failed !== true) fail(`${at}: turn ${i + 1} has no score and no judge error`);
        return { turn: (i + 1) as 1 | 2 | 3, question: text(a.question as string, MEASURE_BOUNDS.question), answer: text(a.answer as string, MEASURE_BOUNDS.answer),
          ms: a.ms as number | null, failed: a.failed as boolean, score: a.score as number | null, why: text(a.why as string, MEASURE_BOUNDS.why) };
      });
      byPersona.set(p, { persona: p, answers, judgeError: judged ? null : text(t.judgeError as string, MEASURE_BOUNDS.why) });
    }
    sides[side] = o.personas.map((p) => byPersona.get(p)!);
  }
  const questions = Object.fromEntries(o.personas.map((p) => [p, rawQ[p].map((q) => text(q, MEASURE_BOUNDS.question))]));
  return { questions, sides };
}

// ---- the end line ----

const lineBytes = (e: HistoryEntry) => Buffer.byteLength(JSON.stringify(e));

function mapAnswers(m: MeasureMetrics, f: (a: ChatAnswer) => ChatAnswer): MeasureMetrics {
  if (!m.chat) return m;
  const side = (s: ChatSide | null): ChatSide | null => (s ? { ...s, personas: s.personas.map((p) => ({ ...p, answers: p.answers.map(f) })) } : null);
  return { ...m, chat: { base: side(m.chat.base), cand: side(m.chat.cand)! } };
}

/**
 * The longest prefix of `s` whose JSON string body is at most `maxBytes` UTF-8 bytes (an escaped `"` or `\\` counts 2, a CJK
 * character 3), never ending in half a surrogate pair. Deterministic: the same signature always gives the same cut, so equal
 * signatures stay equal (the verdict's console rule matches them across runs).
 */
export function cutToBytes(s: string, maxBytes: number): string {
  const size = (x: string) => Buffer.byteLength(JSON.stringify(x)) - 2;
  if (size(s) <= maxBytes) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (size(s.slice(0, mid)) <= maxBytes) lo = mid; else hi = mid - 1;
  }
  let out = s.slice(0, lo);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out;
}

/** the byte caps fitEndLine cuts every console signature to, one after the other (MEASURE_BOUNDS.signature is in UTF-16 units) */
export const SIGNATURE_BYTE_STEPS = [120, 60, 30, 16] as const;

/**
 * The end line within MEASURE_BOUNDS.endLineBytes, for any candidate output: kept as it is when it fits; else the answers are
 * cut (to 200 characters, then emptied), then the judge's reasons; then every console signature is cut to 120, 60, 30 and 16
 * bytes (cutToBytes: deterministic, the same cap for all, so equal signatures stay equal; the count of each run's signatures,
 * the scores, counts and journey numbers are never touched). If it still does not fit, error 'journeys' (the candidate's
 * console output, never the Guard's own fault).
 */
export function fitEndLine(e: HistoryEntry): HistoryEntry {
  const max = MEASURE_BOUNDS.endLineBytes;
  if (lineBytes(e) <= max) return e;
  if (!e.metrics) throw new MeasureError('prepare', `the end line is over ${max} bytes`);
  const answerSteps: ((a: ChatAnswer) => ChatAnswer)[] = [
    (a) => ({ ...a, answer: a.answer.slice(0, 200) }),
    (a) => ({ ...a, answer: '' }),
    (a) => ({ ...a, answer: '', why: '' }),
  ];
  let m: MeasureMetrics = e.metrics;
  for (const f of answerSteps) {
    m = mapAnswers(e.metrics, f);
    const cut: HistoryEntry = { ...e, metrics: m };
    if (lineBytes(cut) <= max) return cut;
  }
  for (const cap of SIGNATURE_BYTE_STEPS) {
    const cut: HistoryEntry = { ...e, metrics: { ...m, journeys: m.journeys.map((j) => ({ ...j, consoleErrors: j.consoleErrors.map((x) => cutToBytes(x, cap)) })) } };
    if (lineBytes(cut) <= max) return cut;
  }
  throw new MeasureError('journeys', `the journeys' console signatures do not fit the ${max}-byte end line even cut to ${SIGNATURE_BYTE_STEPS.at(-1)} bytes each`);
}

// ---- the run ----

/** what the Docker side runs (effects-measure.ts sandbox()) */
export type SandboxPlan = {
  kind: 'ab' | 'chat';
  /** image: the app image tag (`<p>-app:<image>`); migrate: AXION_MIGRATE_ON_START (S6-P7) */
  cand: { sha: string; image: string; migrate: boolean };
  /** null for --chat-only (one copy) */
  base: { sha: string; image: string; migrate: boolean } | null;
  /** the checked dump path (mounted :ro into each postgres) */
  dump: string;
  /** run the journeys (token-less copies) */
  journeys: boolean;
  /** run the personas (token boot) */
  personas: boolean;
  /** the run's start (the cached-image key's ISO week) */
  now: number;
  /** measureTimeoutMs after the start: no phase may run past it */
  deadline: number;
};
/** the sandbox's outputs, already parsed, redacted and bounded (journeysFromStdout / personasFromStdout / factsFrom) */
export type SandboxResult = { facts: Facts; journeys: JourneyRun[]; chat: { base: ChatSide | null; cand: ChatSide } | null };

export interface MeasureEffects {
  /** cfg.backupsDir */
  readonly backupsDir: string;
  now(): number;
  record(e: HistoryEntry): Promise<void>;
  /** whether `<p>-app:<tag>` exists (docker image inspect), bounded by the run's `deadline` */
  imageKept(tag: string, deadline: number): Promise<boolean>;
  /** S6-P13: the dump is a regular file with no symbolic link on its path; throws error 'backup' */
  checkDump(path: string): Promise<void>;
  /** steps 1 (the cached images) to 7 (cleanup); throws MeasureError for its phase */
  sandbox(plan: SandboxPlan): Promise<SandboxResult>;
  /** untrusted text made safe for the history (the run's secrets: live.env values, its passwords) */
  redact(text: string, max: number): string;
}

export type MeasureRequest = {
  cand: string;
  /** the base commit (A/A when equal to cand); null with chatOnly */
  base: string | null;
  personas: boolean;
  chatOnly: boolean;
  /** state.json (null when missing or unreadable: no image is kept) */
  state: GuardState | null;
  /** the Guard's history.jsonl (the backup lines) */
  historyText: string;
  now: number;
};
export type MeasureOutput = { ok: true; metrics: MeasureMetrics } | { ok: false; failedStep: MeasureFailedStep; reason: string };

/** the reason on an end line: at most this many characters */
export const REASON_MAX = 600;
/** the whole run's time limit (config measureTimeoutMs; the CLI passes the configured one) */
export const MEASURE_TIMEOUT_MS = 45 * 60_000;

/**
 * Call under the Guard lock after the leftover sweep. Throws (before any history line) only on a malformed request; else
 * writes `measure` start and end lines and returns the end line's outcome.
 */
export async function runMeasure(fx: MeasureEffects, req: MeasureRequest, o: { timeoutMs?: number } = {}): Promise<MeasureOutput> {
  if (!SHA_RE.test(req.cand)) throw new Error('measure: the candidate must be a full 40-char lowercase sha');
  if (req.chatOnly) {
    if (req.base !== null || req.personas) throw new Error('measure: --chat-only takes no --base and no --personas');
  } else if (req.base === null || !SHA_RE.test(req.base)) throw new Error('measure: --base <40-char sha> is required (or --chat-only)');
  const at = () => new Date(fx.now()).toISOString();
  const kind: 'ab' | 'chat' = req.chatOnly ? 'chat' : 'ab';
  const what = req.chatOnly ? `chat check of ${req.cand}` : `${req.cand} against ${req.base === req.cand ? 'itself (A/A)' : req.base}${req.personas ? ' with personas' : ''}`;
  const started = fx.now();
  // the whole run's limit (measureTimeoutMs): every docker call of the run is bounded by it, from the image checks on
  const deadline = started + (o.timeoutMs ?? MEASURE_TIMEOUT_MS);
  await fx.record({ at: new Date(started).toISOString(), sha: req.cand, step: 'measure', event: 'start', detail: `measure ${what}` });
  try {
    // 1. the kept app images (nothing is started before they, the dump and the cached images are known)
    if (req.chatOnly && (req.state?.activeSha !== req.cand)) throw new MeasureError('image', `--chat-only measures the live commit; ${req.cand} is not live`);
    const candImage = imageOf(req.state, req.cand);
    if (candImage === null) throw new MeasureError('image', `the candidate image of ${req.cand} is not kept (state.json keeps the active and the previous one)`);
    const baseImage = req.base === null ? null : imageOf(req.state, req.base);
    if (req.base !== null && baseImage === null) throw new MeasureError('image', `base image of ${req.base} not kept (state.json keeps the active and the previous one)`);
    for (const tag of new Set([candImage, ...(baseImage ? [baseImage] : [])])) {
      if (!(await fx.imageKept(tag, deadline))) throw new MeasureError('image', `${tag === candImage ? 'candidate' : 'base'} image ${tag} not kept (docker has no such image)`);
    }
    const dump = findDump(req.historyText, req.chatOnly ? null : req.cand, fx.backupsDir);
    await fx.checkDump(dump);
    const plan: SandboxPlan = {
      kind,
      cand: { sha: req.cand, image: candImage, migrate: migrateFlag('cand', req.cand, req.base, req.chatOnly) },
      base: req.base === null || baseImage === null ? null : { sha: req.base, image: baseImage, migrate: migrateFlag('base', req.cand, req.base, req.chatOnly) },
      dump, journeys: !req.chatOnly, personas: req.personas || req.chatOnly, now: req.now, deadline,
    };
    const r = await fx.sandbox(plan);
    // the core does not trust its effects for the count rule (S6-R16)
    for (const s of r.chat ? [r.chat.base, r.chat.cand] : []) {
      if (s && s.answersCaused > s.answersAsked) throw new MeasureError('count', `the copy answered ${s.answersCaused} messages, the run asked ${s.answersAsked}`);
    }
    const metrics: MeasureMetrics = {
      v: 1, kind, cand: req.cand, base: req.base, order: plan.journeys ? roundOrder() : [], journeys: r.journeys,
      chat: plan.personas ? r.chat : null, facts: r.facts, seconds: Math.max(0, Math.round((fx.now() - started) / 1000)),
    };
    const failedRuns = r.journeys.filter((j) => !j.ok).length;
    const answers = r.chat ? [r.chat.base, r.chat.cand].reduce((n, s) => n + (s ? s.personas.reduce((k, p) => k + p.answers.length, 0) : 0), 0) : 0;
    const detail = `measured ${what}: ${r.journeys.length} journey runs (${failedRuns} failed)${r.chat ? `, ${answers} chat answers` : ''}`;
    const end = fitEndLine({ at: at(), sha: req.cand, step: 'measure', event: 'end', ok: true, detail, metrics });
    await fx.record(end);
    return { ok: true, metrics: end.metrics! };
  } catch (e) {
    const failedStep: MeasureFailedStep = e instanceof MeasureError ? e.failedStep : 'prepare';
    const reason = fx.redact(msg(e), REASON_MAX) || 'unknown error';
    try {
      await fx.record({ at: at(), sha: req.cand, step: 'measure', event: 'end', ok: false, failedStep, reason, detail: reason });
    } catch { /* the return carries it */ }
    return { ok: false, failedStep, reason };
  }
}
