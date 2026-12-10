// The Workshop (evolution step 2): the engineer and reviewer agents run the Claude CLI (Claude 1 only) in a throw-away
// container of the Workshop image (evolve/docker/workshop.Dockerfile):
//   - the uid:gid of axion-ws (cfg.user, looked up by the runner; R31: a non-login system user, never 1000 = a login account),
//     read-only root, tmpfs /tmp and HOME=/home/w, no capabilities, no-new-privileges, pids/memory limits;
//   - network axion-workshop (internal, inhibit_ipv4) whose only way out is axion-egress (api.anthropic.com:443);
//   - the only host mount: the engineer's exported tree <changeDir>/tree at /work (the reviewer and the idea judge get none;
//     the GM's idea call gets the exported live tree read-only, step 3); never a git directory, the Docker socket or the DB;
//   - the token reaches the container only through the root-only --env-file (CLAUDE_CODE_OAUTH_TOKEN=<TOKEN1>), never argv;
//   - the CLI: the Global Constraints flag set, tools Read,Edit,Write,Glob,Grep (engineer) or none (reviewer), dontAsk, and
//     the settings below (allow scoped to /work, deny protected paths and git files for Edit/Write, deny Read — which also
//     governs Grep and Glob — on /proc, /etc, /srv, /root, HOME and /tmp). Verified against the real CLI 2.1.325 (Task 3).
// Prompts go on stdin (a diff can exceed the 128 KB argv string limit). At the wall cap the container is killed, removed
// and confirmed gone (containerAlive otherwise). CLI errors and reviewer concerns have every secret form redacted.

import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { globToRegExp, isCanonicalPath } from '../guard/classify.ts';
import { LOG_OPTS } from '../guard/effects-docker.ts';
import { attackerPrompt, engineerPrompt, parseReport, parseReview, reviewerPrompt } from './prompts.ts';
import type { Mission } from './prompts.ts';
import { loadRules, redactSecrets, SAFE_PATH } from './gates.ts';
import { HANG_GUARD_MS, isQuotaError, quotaUntil } from './limits.ts';
import { ATTACK_LIMITS, IDEAS } from './config.ts';
import { ATTACK_MISSION_RE, attackPaths } from './attack.ts';
import { capGuidance } from './strategy.ts';

export type RunResult = { code: number; stdout: string; stderr: string };
export type ExecOpts = { input?: string; timeoutMs?: number };
export interface Exec {
  /** Runs `cmd` with `args` (no shell); `input` is written to stdin. Resolves with the exit code; rejects only if it cannot run or times out. */
  run(cmd: string, args: string[], opts?: ExecOpts): Promise<RunResult>;
  /** Resolves after `ms`, or early when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const ENGINEER_TOOLS = 'Read,Edit,Write,Glob,Grep';
/** step 3: the GM's idea call reads the code only */
export const IDEA_TOOLS = 'Read,Glob,Grep';
/** step 5 (P5): the attacker reads the code and writes its attack files only (no Edit) */
export const ATTACKER_TOOLS = 'Read,Write,Glob,Grep';
export const WORK = '/work';
export const HOME = '/home/w';
const MODEL_RE = /^claude-[a-z0-9-]{1,60}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,40}$/;
const OUT_CAP = 16 * 1024 * 1024;
/** absolute directories the agents may not read (Read rules also cover Grep and Glob, verified in Task 3) */
const NO_READ = ['/proc', '/etc', '/srv', '/root', HOME, '/tmp'];
/** git internals and attributes (the runner commits from its own git dir; still never let the agent write them) */
const GIT_RULES = ['**/.git/**', '**/.git*', '**/.gitattributes'];

export type WorkshopConfig = {
  image: string;
  network: string;
  /** root-only file holding CLAUDE_CODE_OAUTH_TOKEN=<TOKEN1> */
  envFile: string;
  proxyUrl: string;
  /** R31: `<uid>:<gid>` the container runs as (axion-ws, looked up at run time); required, never 0, no default */
  user: string;
  /** container names: <namePrefix>-<mission>-a<n>[-review] */
  namePrefix: string;
  model: string;
  engineerCapMs: number;
  reviewerCapMs: number;
  /** step 3: the GM's idea call and the idea judge (host ceilings: 10 and 5 min) */
  ideaCapMs: number;
  judgeCapMs: number;
  /** step 5: the attacker's wall cap (ATTACK_LIMITS.attackerMs, 10 min) */
  attackerCapMs: number;
  /** a larger diff is not sent to the reviewer (not ok) */
  maxReviewDiff: number;
  /** protected rules (the runner's installed evolve/protected.txt) */
  rules: string[];
  /**
   * secret values (secrets/*.env): every form of them is redacted from CLI errors, refusals and reviewer concerns, on the
   * raw text before any cut or quoting (I3). Required and non-empty: runEngineer/runReviewer throw otherwise (fail closed).
   */
  secrets: string[];
};

/** everything but `secrets` and `user`, which the caller must always supply (secrets/*.env values; axion-ws's uid:gid) */
export const WORKSHOP_DEFAULTS: Omit<WorkshopConfig, 'secrets' | 'user'> = {
  image: 'axion-workshop:current',
  network: 'axion-workshop',
  envFile: '/srv/axion-evolve/secrets/workshop.env',
  proxyUrl: 'http://axion-egress:3128',
  namePrefix: 'axion-workshop',
  model: 'claude-opus-5-5',
  engineerCapMs: 30 * 60_000,
  reviewerCapMs: 5 * 60_000,
  ideaCapMs: IDEAS.ideaMs,
  judgeCapMs: IDEAS.judgeMs,
  attackerCapMs: ATTACK_LIMITS.attackerMs,
  maxReviewDiff: 400_000,
  get rules() { return loadRules(); },
};

function checkSecrets(cfg: WorkshopConfig) {
  const s = (cfg as Partial<WorkshopConfig>).secrets;
  if (!Array.isArray(s) || s.length === 0 || !s.every((v) => typeof v === 'string')) {
    throw new Error('WorkshopConfig.secrets is required (the secrets/*.env values); refusing to run without redaction');
  }
  const u = (cfg as Partial<WorkshopConfig>).user;
  const m = typeof u === 'string' ? /^(\d{1,10}):(\d{1,10})$/.exec(u) : null;
  if (!m || Number(m[1]) === 0 || Number(m[2]) === 0) {
    throw new Error(`WorkshopConfig.user must be the <uid>:<gid> of the Workshop user (axion-ws), never 0, got ${JSON.stringify(u ?? null)}`);
  }
}

/** characters a path may have to be written into a permission rule (no glob, escape, quote or bracket characters) */
/** largest --settings JSON passed in argv (one argv string may be at most 131072 bytes) */
export const MAX_SETTINGS = 120_000;

/**
 * The files (and symlinks; never followed) of an exported tree that existing `modify:` rules cover, as sorted repo-relative
 * paths, matched with the Guard's globs. Throws when the tree cannot be read.
 */
export function existingModifyFiles(treeDir: string, protectedPatterns: string[]): string[] {
  const res = protectedPatterns.filter((r) => r.startsWith('modify:')).map((r) => globToRegExp(r.slice('modify:'.length)));
  if (res.length === 0) return [];
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const e of readdirSync(join(treeDir, rel), { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (res.some((re) => re.test(p))) out.push(p);
    }
  };
  walk('');
  return out.sort();
}

/**
 * The --settings JSON for every Workshop run.
 *  - every plain protected rule (and the git rules): Edit and Write denied directory-wide;
 *  - a `modify:` rule (new files allowed, e.g. server/test/**): NO directory-wide deny (R27; with CLI 2.1.325 an Edit deny
 *    on a directory also refuses Write of a new file there); instead the files that already exist under it in the exported
 *    tree (`existingModify`, from existingModifyFiles) get exact Edit and Write denies, so they cannot be changed;
 *  - Read (which governs Grep and Glob too) denied on /proc, /etc, /srv, /root, HOME and /tmp.
 * Throws on an `existingModify` path that is not canonical or has characters outside SAFE_PATH (it would not be a literal rule).
 */
export function cliSettings(protectedPatterns: string[], existingModify: string[] = [], secrets: string[] = []): object {
  const at = (p: string) => `/${WORK}/${p}`; // `//work/…`: an absolute path in the CLI's rule syntax
  for (const p of existingModify) {
    // redact the raw name first, then cut and quote (a cut or JSON escaping would leave a partial, unredactable value)
    if (!isCanonicalPath(p) || !SAFE_PATH.test(p)) throw new Error(`unusable file name under a modify: rule: ${JSON.stringify(redactSecrets(p, secrets).slice(0, 120))}`);
  }
  const writeDeny = [...protectedPatterns.filter((r) => !r.startsWith('modify:')), ...GIT_RULES, ...existingModify]
    .flatMap((p) => [`Edit(${at(p)})`, `Write(${at(p)})`]);
  const readDeny = NO_READ.flatMap((d) => [`Read(/${d})`, `Read(/${d}/**)`]);
  return {
    permissions: {
      allow: ['Read', 'Glob', 'Grep', 'Edit', 'Write'].map((t) => `${t}(/${WORK}/**)`),
      deny: [...new Set([...writeDeny, ...readDeny])],
    },
  };
}

/**
 * Step 3: the --settings of the GM's idea call and the idea judge: Read, Glob and Grep allowed on /work only; Edit and Write
 * denied everywhere; Read denied on /proc, /etc, /srv, /root, HOME and /tmp (as for every Workshop run).
 */
export function ideaSettings(): object {
  return {
    permissions: {
      allow: ['Read', 'Glob', 'Grep'].map((t) => `${t}(/${WORK}/**)`),
      deny: ['Edit(//**)', 'Write(//**)', ...NO_READ.flatMap((d) => [`Read(/${d})`, `Read(/${d}/**)`])],
    },
  };
}

/**
 * Step 5 (P5): the attacker's --settings. Read, Glob and Grep allowed on /work; Write allowed on exactly the 6 attack paths of the
 * mission (attack.ts attackPaths) and nowhere else (dontAsk refuses anything not allowed); no broad Edit or Write deny (with CLI
 * 2.1.325 a directory-wide deny also refuses Write of a new file under it, R27), and Edit is not a tool of the run; Read denied
 * on /proc, /etc, /srv, /root, HOME and /tmp as for every Workshop run. The runner checks the tree after the run as well.
 */
export function attackerSettings(mission: string): object {
  return {
    permissions: {
      // exit check (M-189): Claude Code checks a Write against Edit(path) rules only, and Glob/Grep against Read(path): a Write(path)
      // or Glob/Grep(path) rule is accepted but never matches, so under dontAsk the attacker could not write its files. The tool
      // list has no Edit, so these rules let the Write tool create the attack files and nothing else
      allow: [`Read(/${WORK}/**)`, ...attackPaths(mission).map((p) => `Edit(/${WORK}/${p})`)],
      deny: NO_READ.flatMap((d) => [`Read(/${d})`, `Read(/${d}/**)`]),
    },
  };
}

function baseArgs(model: string, settings: object): string[] {
  if (!MODEL_RE.test(model)) throw new Error('invalid model id');
  return ['-p', '--model', model, '--output-format', 'json', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands',
    '--no-session-persistence', '--permission-mode', 'dontAsk', '--settings', JSON.stringify(settings)];
}

/** the claude argv of an engineer run (the prompt goes on stdin) */
export function engineerArgs(o: { model: string; settings: object }): string[] {
  return [...baseArgs(o.model, o.settings), '--tools', ENGINEER_TOOLS];
}

/** the claude argv of a reviewer run: no tools (the prompt, with the diff, goes on stdin) */
export function reviewerArgs(o: { model: string; settings: object }): string[] {
  return [...baseArgs(o.model, o.settings), '--tools', ''];
}

/** step 3: the claude argv of the GM's idea call: Read, Glob and Grep only (the prompt goes on stdin) */
export function ideaArgs(o: { model: string; settings: object }): string[] {
  return [...baseArgs(o.model, o.settings), '--tools', IDEA_TOOLS];
}

/** step 5 (P5): the claude argv of the attacker: Read, Write, Glob and Grep (the prompt goes on stdin) */
export function attackerArgs(o: { model: string; settings: object }): string[] {
  return [...baseArgs(o.model, o.settings), '--tools', ATTACKER_TOOLS];
}

/** `readOnly` (step 3, the GM's idea call): the tree is mounted `:ro` */
function dockerRun(cfg: WorkshopConfig, name: string, mount: string | null, claudeArgs: string[], readOnly = false): string[] {
  return [
    'run', '--rm', '-i', '--name', name, '--network', cfg.network, ...LOG_OPTS,
    '--user', cfg.user, '--read-only', '--tmpfs', '/tmp', '--tmpfs', HOME, '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '4g',
    ...(mount ? ['-v', `${mount}:${WORK}${readOnly ? ':ro' : ''}`] : []),
    '--env-file', cfg.envFile,
    '-e', `HOME=${HOME}`, '-e', `HTTPS_PROXY=${cfg.proxyUrl}`, '-e', 'NO_PROXY=', '-e', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
    '-w', mount ? WORK : HOME, cfg.image, 'claude', ...claudeArgs,
  ];
}

type Envelope = { is_error?: unknown; subtype?: unknown; result?: unknown; permission_denials?: unknown };
/** quota (step 3, B8): Claude 1's usage limit, seen in the raw stderr or in the `result` of an error envelope (never in an answer) */
type CliOutcome = { ok: true; result: string; denials: number }
  | { ok: false; timedOut: boolean; error: string; containerAlive?: true; quota?: { until: number };
    /** step 4 (S4-R27): the run failed for a reason outside the agent's work (docker, the CLI, the API), not a timeout or max turns */
    infra?: true };

const tail = (s: string, n = 400) => (s.length > n ? `…${s.slice(-n)}` : s).trim();
const NO_SUCH = /no such (container|object)/i;
const DOCKER_T = { timeoutMs: 60_000 };

/** `docker kill`, tried twice; an already stopped or removed container counts as killed */
async function kill(x: Exec, name: string): Promise<void> {
  for (let i = 0; i < 2; i++) {
    const r = await x.run('docker', ['kill', name], DOCKER_T).catch(() => null);
    if (r && (r.code === 0 || NO_SUCH.test(r.stderr) || /is not running/i.test(r.stderr))) return;
  }
}

/** `docker rm -f` then `docker container inspect` until the container is confirmed gone (two rounds, 500 ms apart); false = it still exists */
async function ensureGone(x: Exec, name: string): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    if (i > 0) await x.sleep(500);
    await x.run('docker', ['rm', '-f', name], DOCKER_T).catch(() => null);
    const r = await x.run('docker', ['container', 'inspect', '--format', '{{.State.Status}}', name], DOCKER_T).catch(() => null);
    if (r && r.code !== 0 && NO_SUCH.test(r.stderr)) return true;
  }
  return false;
}

/**
 * One containerised CLI run: remove a leftover of the same name, run, kill at the cap, parse the JSON envelope.
 * After ANY non-ok outcome (timeout, failed docker client, signal-killed client, lost daemon connection, a CLI error) the
 * container is killed, removed and confirmed gone (I5); if it still exists the outcome says containerAlive: the caller
 * must not diff or commit the tree (the container may still write to /work). Raw texts are redacted before any cut.
 * Step 3 (B8): a non-ok outcome carries `quota` when its raw stderr, or the `result` of an envelope with `is_error: true`,
 * matches QUOTA_PATTERNS (scanned before any cut; the shown error stays redacted). Stdout that is not such an envelope is
 * never scanned, so an agent's text that mentions `ratelimit.ts` or `429` cannot trip it.
 */
async function cliRun(x: Exec, name: string, args: string[], input: string, capMs: number, secrets: string[]): Promise<CliOutcome> {
  const red = (t: string) => redactSecrets(t, secrets);
  await x.run('docker', ['rm', '-f', name], DOCKER_T);
  const ac = new AbortController();
  const runP = x.run('docker', args, { input, timeoutMs: capMs + 120_000 }).then((r) => ({ r }), (e: unknown) => ({ e }));
  const first = await Promise.race([runP, x.sleep(capMs, ac.signal).then(() => 'cap' as const)]);
  ac.abort();
  let done: { r: RunResult } | { e: unknown } | null = first === 'cap' ? null : first;
  const timedOut = done === null;
  if (timedOut) {
    await kill(x, name);
    // the docker client ends once the container is gone; bounded wait (the client has its own backstop timeout)
    done = await Promise.race([runP, x.sleep(30_000).then(() => null)]);
  }
  const outcome = ((): CliOutcome => {
    if (timedOut) return { ok: false, timedOut: true, error: `killed at the wall cap (${Math.round(capMs / 1000)} s)` };
    if (done === null || 'e' in done) {
      const e = done === null ? 'no result' : done.e;
      return { ok: false, timedOut: false, infra: true, error: `docker client failed: ${tail(red(e instanceof Error ? e.message : String(e)))}` };
    }
    const r = done.r;
    // B8: the raw texts, before any cut or redaction (only stderr and an error envelope's result)
    const quota = (raw: string): { quota?: { until: number } } => (isQuotaError(raw) ? { quota: { until: quotaUntil(raw, Date.now()) } } : {});
    if (r.code !== 0 && r.stdout.trim() === '') return { ok: false, timedOut: false, infra: true, error: `exit ${r.code}: ${tail(red(r.stderr))}`, ...quota(r.stderr) };
    let env: Envelope;
    try {
      env = JSON.parse(r.stdout.trim()) as Envelope;
    } catch {
      return { ok: false, timedOut: false, infra: true, error: `unparsable CLI output (exit ${r.code})`, ...quota(r.stderr) };
    }
    if (env.is_error !== false || env.subtype !== 'success' || typeof env.result !== 'string') {
      const q = env.is_error === true && typeof env.result === 'string' && isQuotaError(env.result) ? quota(env.result) : quota(r.stderr);
      const limit = q.quota ? '; Claude 1\'s usage limit was reached' : '';
      // error_max_turns is the agent's own run running out; any other error subtype is the CLI or the API failing
      return { ok: false, timedOut: false, error: `CLI error: ${tail(red(String(env.subtype)), 80)} (exit ${r.code})${limit}`, ...q,
        ...(env.subtype === 'error_max_turns' ? {} : { infra: true as const }) };
    }
    return { ok: true, result: env.result, denials: Array.isArray(env.permission_denials) ? env.permission_denials.length : 0 };
  })();
  if (outcome.ok) return outcome;
  if (!timedOut) await kill(x, name);
  if (!(await ensureGone(x, name))) {
    return { ...outcome, containerAlive: true, error: `${outcome.error}; container ${name} still exists after kill and rm -f: do not use the tree` };
  }
  return outcome;
}

function checkMission(m: Mission, attempt: number) {
  if (!ID_RE.test(m.id)) throw new Error(`invalid mission id: ${JSON.stringify(m.id)}`);
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 99) throw new Error(`invalid attempt: ${attempt}`);
}

export type EngineerResult = {
  ok: boolean; report: string; timedOut: boolean;
  /** why not ok; secret forms redacted */
  error?: string;
  denials?: number;
  /** the container could not be confirmed gone: do not diff or commit the tree (I5) */
  containerAlive?: true;
  /** step 3 (B8): Claude 1's usage limit was reached; the runner pauses until then and requeues the mission */
  quota?: { until: number };
  /** step 4 (S4-R27): the run failed outside the agent's work (docker, the CLI, the API, a refusal before the run) */
  infra?: true;
};
/** the reviewer's verdict; `quota` as in EngineerResult */
export type ReviewResult = { ok: boolean; concerns: string[]; quota?: { until: number } };

/**
 * One engineer attempt on the exported tree at <changeDir>/tree (owned by cfg.user). ok = the CLI finished without error and
 * the answer ends with a <report> block; `denials` = tool calls the permission layer refused. The tree holds the result.
 * `capMs` (step 3): the effective cap of this run (the DB's engineer minutes and the change's remaining wall time); it never
 * exceeds cfg.engineerCapMs (the host ceiling). Step 9 (S9-R4b): `noEngineerLimit` (engineerMinutes 0 in Settings › Evolution): the
 * clamp is the host hang guard (HANG_GUARD_MS, 4 h) instead; a capMs that is missing or not a positive finite number is still
 * cfg.engineerCapMs.
 */
export async function runEngineer(
  o: { changeDir: string; mission: Mission; attempt: number; feedback?: string; capMs?: number; guidance?: string; noEngineerLimit?: true },
  x: Exec,
  cfg: WorkshopConfig,
): Promise<EngineerResult> {
  checkMission(o.mission, o.attempt);
  checkSecrets(cfg);
  if (!isAbsolute(o.changeDir) || /[:,\0\n]/.test(o.changeDir) || o.changeDir.split('/').includes('..')) {
    throw new Error(`invalid changeDir: ${JSON.stringify(o.changeDir)}`);
  }
  const rules = cfg.rules;
  const tree = `${o.changeDir.replace(/\/+$/, '')}/tree`;
  // R27: the existing files under modify: rules, read from the exported tree right before the run
  let settings: object;
  try {
    settings = cliSettings(rules, existingModifyFiles(tree, rules), cfg.secrets);
  } catch (e) {
    return { ok: false, report: '', timedOut: false, infra: true, error: redactSecrets(`refused before the run (exported tree): ${e instanceof Error ? e.message : String(e)}`, cfg.secrets) };
  }
  // the settings travel as one argv string (Linux MAX_ARG_STRLEN 128 KiB; 852 rules ≈ 39 KB in Task 3): refuse well before it
  const size = JSON.stringify(settings).length;
  if (size > MAX_SETTINGS) return { ok: false, report: '', timedOut: false, infra: true, error: `refused before the run: the settings are too large (${size} bytes, ${MAX_SETTINGS} allowed)` };
  const name = `${cfg.namePrefix}-${o.mission.id}-a${o.attempt}`;
  // step 4 (Task 3): the active strategy's engineer guidance, appended after the fixed text (C4: the prompt is built here).
  // S4-R21: redacted and capped again here, with the Workshop's own secrets (checkSecrets above: never without them), whatever
  // the caller did
  const guidance = o.guidance === undefined ? undefined : capGuidance(o.guidance, cfg.secrets);
  const prompt = engineerPrompt({ mission: o.mission, attempt: o.attempt, feedback: o.feedback, protectedPatterns: rules, guidance });
  const args = dockerRun(cfg, name, tree, engineerArgs({ model: cfg.model, settings }));
  const ceiling = o.noEngineerLimit === true ? HANG_GUARD_MS : cfg.engineerCapMs;
  const capMs = typeof o.capMs === 'number' && Number.isFinite(o.capMs) && o.capMs > 0 ? Math.min(o.capMs, ceiling) : cfg.engineerCapMs;
  const r = await cliRun(x, name, args, prompt, capMs, cfg.secrets);
  if (!r.ok) {
    return { ok: false, report: '', timedOut: r.timedOut, error: redactSecrets(r.error, cfg.secrets), ...(r.containerAlive ? { containerAlive: true as const } : {}),
      ...(r.quota ? { quota: r.quota } : {}), ...(r.infra ? { infra: true as const } : {}) };
  }
  const report = parseReport(r.result);
  if (report === null) return { ok: false, report: '', timedOut: false, error: 'no report block in the answer', denials: r.denials };
  return { ok: true, report: report.slice(0, 10_000), timedOut: false, denials: r.denials };
}

/** The reviewer's verdict on the diff (no tools, no mount). Anything but a clear ok (unparsable, error, timeout, too big) is not ok. */
export async function runReviewer(
  o: { mission: Mission; diff: string; attempt?: number },
  x: Exec,
  cfg: WorkshopConfig,
): Promise<ReviewResult> {
  const attempt = o.attempt ?? 1;
  checkMission(o.mission, attempt);
  checkSecrets(cfg);
  if (o.diff.length > cfg.maxReviewDiff) return { ok: false, concerns: [`the diff is too large to review (${o.diff.length} characters)`] };
  const name = `${cfg.namePrefix}-${o.mission.id}-a${attempt}-review`;
  const args = dockerRun(cfg, name, null, reviewerArgs({ model: cfg.model, settings: cliSettings(cfg.rules) }));
  // step 3 (C1): an idea mission's review also judges the idea (reviewerPrompt keys the rule on the origin)
  const prompt = reviewerPrompt({ mission: o.mission, diff: o.diff, ...(o.mission.idea ? { idea: o.mission.idea } : {}) });
  const r = await cliRun(x, name, args, prompt, cfg.reviewerCapMs, cfg.secrets);
  if (!r.ok) return { ok: false, concerns: [redactSecrets(`review did not complete: ${r.error}`, cfg.secrets)], ...(r.quota ? { quota: r.quota } : {}) };
  const v = parseReview(r.result);
  return { ok: v.ok, concerns: v.concerns.map((c) => redactSecrets(c, cfg.secrets)) };
}

/**
 * Step 3: a run of the GM's idea call or of the idea judge. `text` is the agent's answer with every secret form redacted;
 * `quota` and `containerAlive` as in EngineerResult.
 */
export type WorkshopRun = { ok: boolean; text: string; timedOut: boolean; error?: string; quota?: { until: number }; containerAlive?: true };

async function plainRun(x: Exec, cfg: WorkshopConfig, name: string, args: string[], prompt: string, capMs: number): Promise<WorkshopRun> {
  const r = await cliRun(x, name, args, prompt, capMs, cfg.secrets);
  if (!r.ok) {
    return { ok: false, text: '', timedOut: r.timedOut, error: redactSecrets(r.error, cfg.secrets), ...(r.quota ? { quota: r.quota } : {}),
      ...(r.containerAlive ? { containerAlive: true as const } : {}) };
  }
  return { ok: true, text: redactSecrets(r.result, cfg.secrets), timedOut: false };
}

/** the idea call's tree: exportTree's <changes>/idea-<yyyymmddhhmmss>/a1 (F12); step 4: the proposer's is propose-<…> */
const READ_ONLY_DIR_RE = { idea: /\/(idea-\d{14})\/a1\/?$/, propose: /\/(propose-\d{14})\/a1\/?$/ } as const;

/** a read-only GM run on <changeDir>/tree (the idea call, the strategy proposer): the same mount, tools and wall */
function readOnlyRun(kind: keyof typeof READ_ONLY_DIR_RE, o: { changeDir: string; prompt: string }, x: Exec, cfg: WorkshopConfig): Promise<WorkshopRun> {
  checkSecrets(cfg);
  const m = READ_ONLY_DIR_RE[kind].exec(o.changeDir);
  if (!isAbsolute(o.changeDir) || /[:,\0\n]/.test(o.changeDir) || o.changeDir.split('/').includes('..') || !m) {
    throw new Error(`invalid changeDir for the ${kind} call (want <changes>/${kind}-<yyyymmddhhmmss>/a1): ${JSON.stringify(o.changeDir)}`);
  }
  const name = `${cfg.namePrefix}-${m[1]}`;
  const tree = `${o.changeDir.replace(/\/+$/, '')}/tree`;
  const args = dockerRun(cfg, name, tree, ideaArgs({ model: cfg.model, settings: ideaSettings() }), true);
  return plainRun(x, cfg, name, args, o.prompt, cfg.ideaCapMs);
}

/**
 * Step 3 (S1): the GM's idea call. The exported live tree <changeDir>/tree is mounted read-only at /work; tools Read, Glob,
 * Grep (ideaSettings: Edit and Write denied everywhere); the prompt (bounded, redacted signals) on stdin; cfg.ideaCapMs wall.
 * The container is <namePrefix>-idea-<yyyymmddhhmmss>, named after the tree. Throws on a changeDir of another shape.
 */
export async function runIdea(o: { changeDir: string; prompt: string }, x: Exec, cfg: WorkshopConfig): Promise<WorkshopRun> {
  return readOnlyRun('idea', o, x, cfg);
}

/**
 * Step 4 (Task 6): the GM's strategy proposal, exactly like the idea call (read-only /work, Read/Glob/Grep, cfg.ideaCapMs) on the
 * proposer's tree <changes>/propose-<yyyymmddhhmmss>/a1/tree (no tests, evolve/ or web/docs/: S4-R10, C11); the container is
 * <namePrefix>-propose-<yyyymmddhhmmss>. Throws on a changeDir of another shape.
 */
export async function runProposer(o: { changeDir: string; prompt: string }, x: Exec, cfg: WorkshopConfig): Promise<WorkshopRun> {
  return readOnlyRun('propose', o, x, cfg);
}

/**
 * Step 3 (C1): the idea judge (tester-01): no tools, no mount; the container <namePrefix>-<name>; cfg.judgeCapMs wall. Step 5 (C7):
 * `capMs` (the attack's referee: 2 min) lowers the wall of this call; it never exceeds cfg.judgeCapMs.
 */
export async function runJudge(o: { prompt: string; name: string; capMs?: number }, x: Exec, cfg: WorkshopConfig): Promise<WorkshopRun> {
  checkSecrets(cfg);
  if (!ID_RE.test(o.name)) throw new Error(`invalid judge run name: ${JSON.stringify(o.name)}`);
  const name = `${cfg.namePrefix}-${o.name}`;
  const args = dockerRun(cfg, name, null, reviewerArgs({ model: cfg.model, settings: ideaSettings() }));
  const capMs = typeof o.capMs === 'number' && Number.isFinite(o.capMs) && o.capMs > 0 ? Math.min(o.capMs, cfg.judgeCapMs) : cfg.judgeCapMs;
  return plainRun(x, cfg, name, args, o.prompt, capMs);
}

/**
 * Step 15 (S15-R6): the step reviewer, a Workshop model call with no tools and no mount (like the idea judge, with the Workshop model and
 * env file); the prompt (the template, the step's design and one diff part) on stdin; cfg.reviewerCapMs wall. The container is
 * <namePrefix>-step-review-<n> (`name` only for tests); the answer is redacted of every secret form. The caller counts and scrubs.
 */
export async function runStepReviewer(cfg: WorkshopConfig, prompt: string, x: Exec = realExec, name?: string): Promise<WorkshopRun> {
  checkSecrets(cfg);
  const id = name ?? `step-review-${Date.now().toString(36)}`;
  if (!ID_RE.test(id)) throw new Error(`invalid step review run name: ${JSON.stringify(id)}`);
  const full = `${cfg.namePrefix}-${id}`;
  const args = dockerRun(cfg, full, null, reviewerArgs({ model: cfg.model, settings: ideaSettings() }));
  return plainRun(x, cfg, full, args, prompt, cfg.reviewerCapMs);
}

/** step 5 (C8): the attacker's tree: <changes>/<mission>/a<n>-attack (never the engineer's a<n>) */
const ATTACK_DIR_RE = /\/(M-\d{1,30})\/a(\d{1,2})-attack\/?$/;

/**
 * Step 5 (spec §4.2, P5, C8): the attacker. A Workshop container (the engineer's image, network, user and token) named
 * <namePrefix>-<mission>-a<n>-attack on the candidate's fresh tree <changes>/<mission>/a<n>-attack/tree (read-write: it writes its
 * attack files there); tools Read, Write, Glob, Grep (attackerSettings); the fixed prompt (attackerPrompt: no strategy text) on
 * stdin; cfg.attackerCapMs wall. Throws on a changeDir of another shape or one of another mission or attempt.
 */
export async function runAttacker(o: { changeDir: string; mission: Mission; attempt: number; diff: string; ownTests: string[] }, x: Exec, cfg: WorkshopConfig): Promise<WorkshopRun> {
  checkMission(o.mission, o.attempt);
  checkSecrets(cfg);
  if (!ATTACK_MISSION_RE.test(o.mission.id)) throw new Error(`invalid mission id for an attack: ${JSON.stringify(o.mission.id)}`);
  const m = ATTACK_DIR_RE.exec(o.changeDir);
  if (!isAbsolute(o.changeDir) || /[:,\0\n]/.test(o.changeDir) || o.changeDir.split('/').includes('..') || !m || m[1] !== o.mission.id || Number(m[2]) !== o.attempt) {
    throw new Error(`invalid changeDir for the attacker (want <changes>/${o.mission.id}/a${o.attempt}-attack): ${JSON.stringify(o.changeDir)}`);
  }
  const name = `${cfg.namePrefix}-${o.mission.id}-a${o.attempt}-attack`;
  const tree = `${o.changeDir.replace(/\/+$/, '')}/tree`;
  const args = dockerRun(cfg, name, tree, attackerArgs({ model: cfg.model, settings: attackerSettings(o.mission.id) }));
  const prompt = attackerPrompt({ mission: o.mission, diff: o.diff, ownTests: o.ownTests, paths: attackPaths(o.mission.id), maxFiles: ATTACK_LIMITS.maxFiles, diffMax: ATTACK_LIMITS.promptDiffChars });
  return plainRun(x, cfg, name, args, prompt, cfg.attackerCapMs);
}

function collector() {
  const chunks: Buffer[] = [];
  let size = 0;
  return {
    add(b: Buffer) { chunks.push(b); size += b.length; while (size > OUT_CAP && chunks.length > 1) size -= chunks.shift()!.length; },
    text: () => Buffer.concat(chunks).toString('utf8'),
  };
}

/** The real Exec (argument arrays, never a shell; the host.ts pattern plus stdin). */
export const realExec: Exec = {
  run(cmd, args, opts = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
      const out = collector();
      const err = collector();
      child.stdout.on('data', (b: Buffer) => out.add(b));
      child.stderr.on('data', (b: Buffer) => err.add(b));
      child.stdin.on('error', () => { /* the child closed stdin early; its exit code tells */ });
      child.stdin.end(opts.input ?? '');
      let timedOut = false;
      const timer = opts.timeoutMs
        ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
          setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
        }, opts.timeoutMs)
        : null;
      child.on('error', (e) => { if (timer) clearTimeout(timer); reject(new Error(`${cmd}: ${e.message}`)); });
      child.on('close', (code, signal) => {
        if (timer) clearTimeout(timer);
        if (timedOut) { reject(new Error(`${cmd} ${args[0] ?? ''} timed out after ${opts.timeoutMs} ms`)); return; }
        resolve({ code: code ?? (signal ? 128 : 1), stdout: out.text(), stderr: err.text() });
      });
    });
  },
  sleep(ms, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) { resolve(); return; }
      const t = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
    });
  },
};
