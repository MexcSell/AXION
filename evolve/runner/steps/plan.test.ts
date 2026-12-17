// Evolution step 16 (S16-R1..R4): the plan advances itself in the step tick. A fake store answers the mission CLI's step commands (step-state, step-events,
// step-event with the plan marks' unique key, step-file with the requests' unique key, step-request, step-pin), a fake proc answers systemctl, systemd-run,
// docker and git (any other argv throws), and the build unit is simulated by the test (its F2 end event and its pool file). Fixtures are synthetic: 9xx
// ids and missions only; no real id, text or rate is named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { canonicalJson, parseStepRules, parseStepSummary, withoutPin } from '../../../shared/contracts/src/evolve-steps.ts';
import type { StepRules2, StepSummary } from '../../../shared/contracts/src/evolve-steps.ts';
import type { RunnerEffects } from '../loop.ts';
import type { Proc } from '../effects.ts';
import { checkStepSummary } from '../stepcli.ts';
import type { StepStateAnswer } from '../stepcli.ts';
import type { BatchStatus } from '../screen.ts';
import { BUILD_STARTS_PER_DAY, HEARTBEAT_STALE_MS, PLAN_REASONS, phaseViews, planTick } from './plan.ts';
import type { PlanEvent, PlanRequest } from './plan.ts';
import { codePins, PINNED, rulesSha256 } from './rules.ts';
import { STEP_TICK_QUIET_MS, stepTick } from './tick.ts';

const N = 931;
const BASE = 'a'.repeat(40), CUR = 'b'.repeat(40);
const T0 = Date.parse('2026-12-10T08:00:00.000Z');
const iso = (t: number) => new Date(t).toISOString();
const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const IDS = ['T-901', 'T-902', 'T-903', 'T-904'];
const RULES: StepRules2 = parseStepRules({
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'build', build: { base: BASE, missionFrom: 901, missionTo: 960, excludeCommitted: true, maxCandidates: 40 } },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: CUR } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 3 },
}, 'frozen') as StepRules2;
const poolBytes = (ids: string[] = IDS) => Buffer.from(`${JSON.stringify({ version: 3, benchBase: BASE, built: 'x', skipped: [], dropTests: [],
  tasks: ids.map((id, i) => ({ id, missions: [`M-9${String(i).padStart(2, '0')}`], request: 'synthetic', revertPatch: 'p', judgeTests: [], judgeFiles: {}, hiddenTests: [], split: 'train' })) }, null, 1)}\n`);

type Row = { id: string; fn: string; params: Record<string, unknown>; requestedBy: string; at: string; phase: string | null; attempt: number | null; state: string; reason: string | null; claimedAt: string | null };
type Ev = { id: number; kind: string; at: string; actor: string; summary: StepSummary };
type Version = { version: number; rules: StepRules2; sha256: string; codePins: Record<string, string>; frozenAt: string; frozenBy: string };

/** the store, the host (units, docker), the disk (a temp dir) and what happened; all of it can be cloned (a restart, or a snapshot to replay) */
type World = {
  dir: string; now: number; seq: number;
  step: { number: number; state: string; title: string; goal: string; designMd: string | null; designState: string; golive: null };
  versions: Version[]; rows: Row[]; events: Ev[]; ended: number[];
  units: Record<string, 'active' | 'inactive'>; docker: { containers: string[]; images: string[] };
  systemdDown: boolean; dockerDown: boolean; stopSticks: boolean; runAnswer: 'ok' | 'fail-started' | 'fail';
  batch: Partial<Record<'A' | 'B', BatchStatus>>; selectExit: number; ships: boolean;
  /** counted writes (the crash point); `crashAt`: the write of that number throws instead, and every call after it */
  writes: string[]; crashAt: number | null; dead: boolean; crashed: boolean;
  /** what ran: unit starts, in-process selects and results, existed answers */
  starts: string[]; selects: number[]; results: number[]; existed: string[]; pins: number;
  /** a race between two reads: `between` runs once, right after the first answer of either the F2 events or `systemctl is-active`; `onStop`, inside `systemctl stop` */
  between?: () => void; onStop?: () => void;
};

function newWorld(o: { phases?: StepRules2['plan']['phases']; pinned?: boolean } = {}): World {
  const dir = mkdtempSync(join(tmpdir(), 'plan-test-'));
  const root = join(dir, 'tree');
  PINNED.forEach((p, i) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), `// synthetic ${i}\n`); });
  mkdirSync(join(dir, 'steps', String(N)), { recursive: true });
  mkdirSync(join(dir, 'live.git', 'info'), { recursive: true });
  writeFileSync(join(dir, 'live.git', 'info', 'attributes'), '* -diff\n');
  mkdirSync(join(dir, 'trial'));
  const rules: StepRules2 = { ...structuredClone(RULES), plan: { kind: 'measure', phases: o.phases ?? RULES.plan.phases } };
  const v1: Version = { version: 1, rules, sha256: rulesSha256(rules), codePins: codePins(root), frozenAt: iso(T0 - 3_600_000), frozenBy: 'u-owner' };
  return {
    dir, now: T0, seq: 0,
    step: { number: N, state: 'frozen', title: 'A step', goal: 'A goal', designMd: '# Design', designState: 'published', golive: null },
    versions: [v1], rows: [], events: [], ended: [],
    units: {}, docker: { containers: [], images: [] }, systemdDown: false, dockerDown: false, stopSticks: false, runAnswer: 'ok',
    batch: {}, selectExit: 0, ships: false,
    writes: [], crashAt: null, dead: false, crashed: false, starts: [], selects: [], results: [], existed: [], pins: 0,
  };
}

/** a restart's copy (or a snapshot): the store and the host cloned, the disk copied to a new temp dir */
function cloneWorld(w: World): World {
  const c = structuredClone(w);
  c.dir = mkdtempSync(join(tmpdir(), 'plan-test-'));
  cpSync(w.dir, c.dir, { recursive: true, preserveTimestamps: true });
  return c;
}

const paths = (w: World) => ({ root: join(w.dir, 'tree'), stepsDir: join(w.dir, 'steps'), stepDir: join(w.dir, 'steps', String(N)), trialBase: join(w.dir, 'trial'), live: join(w.dir, 'live.git') });

class Crash extends Error {}
/** a counted write: throws at the crash point (and on every call once dead) */
function write(w: World, what: string): void {
  if (w.dead) throw new Crash('dead');
  if (w.crashAt !== null && w.writes.length + 1 === w.crashAt) { w.dead = true; w.crashed = true; throw new Crash('crash'); }
  w.writes.push(what);
}
const alive = (w: World): void => { if (w.dead) throw new Crash('dead'); };

function addEvent(w: World, kind: string, summary: StepSummary, actor = 'runner'): void {
  w.events.push({ id: ++w.seq, kind, at: iso(w.now), actor, summary: parseStepSummary(summary) });
}

/** the runner's effects over the world (a new object each time: a new memo, as after a restart) */
function effects(w: World): RunnerEffects {
  const top = () => w.versions[w.versions.length - 1]!;
  const fx = {
    now: () => w.now,
    log: (_s: string) => {},
    logs: [] as string[],
    async secrets() { return ['synthetic-secret-value-9xx-0002']; },
    async stepPool(n: number) {
      alive(w);
      const f = join(paths(w).stepsDir, String(n), 'pool.json');
      if (!existsSync(f)) return null;
      const bytes = readFileSync(f);
      return { raw: JSON.parse(bytes.toString('utf8')) as unknown, sha256: sha256(bytes) };
    },
    missions: {
      async stepState(): Promise<StepStateAnswer> {
        alive(w);
        const v = w.step.state === 'frozen' || w.step.state === 'draft' ? top() : null;
        const gov = w.step.state === 'frozen' || w.step.state === 'draft';
        return {
          step: gov ? { ...w.step } as StepStateAnswer['step'] : null,
          rules: gov && v ? { version: v.version, rules: structuredClone(v.rules), sha256: v.sha256, codePins: { ...v.codePins }, frozenAt: w.versions[0]!.frozenAt } : null,
          requests: gov ? w.rows.filter((r) => r.state === 'pending').map((r) => ({ id: r.id, fn: r.fn as never, params: { ...r.params }, requestedBy: r.requestedBy, at: r.at, phase: r.phase as never, attempt: r.attempt })) : [],
          claimed: gov ? w.rows.filter((r) => r.state === 'claimed').map((r) => ({ id: r.id, fn: r.fn as never, claimedAt: r.claimedAt!, phase: r.phase as never, attempt: r.attempt })) : [],
          ended: [...w.ended],
          planRequests: gov ? w.rows.filter((r) => r.phase !== null).map((r): PlanRequest => ({ id: r.id, fn: r.fn as never, phase: r.phase as never, attempt: r.attempt!, state: r.state as never, reason: r.reason, at: r.at })) : [],
        };
      },
      async stepEvents(q: { number: number; kind?: string }) {
        alive(w);
        const events = w.events.filter((e) => q.kind === undefined || e.kind === q.kind).slice().reverse().slice(0, 500)
          .map((e) => ({ id: String(e.id), kind: e.kind as never, at: e.at, actor: e.actor as never, summary: structuredClone(e.summary) }));
        const hook = w.between;
        if (hook && q.kind === 'F2') { w.between = undefined; hook(); }
        return { events, firstAt: w.events[0]?.at ?? null };
      },
      async stepEvent(b: { number: number; fn: string; actor: string; summary: StepSummary; textMd: string | null }) {
        const s = parseStepSummary(b.summary);
        if (b.fn === 'plan') {
          const dup = w.events.some((e) => e.kind === 'plan' && e.summary.phase === s.phase && e.summary.attempt === s.attempt && e.summary.mark === s.mark);
          if (dup) { alive(w); w.existed.push(`mark ${s.phase} ${s.attempt} ${s.mark}`); return { ok: true as const, existed: true as const }; }
        }
        write(w, b.fn === 'plan' ? `mark ${s.phase} ${s.attempt} ${s.mark}` : `event ${b.fn}`);
        addEvent(w, b.fn, s, b.actor);
        return { ok: true as const };
      },
      async stepFile(q: { number: number; fn: string; params: Record<string, unknown> }) {
        const { phase, attempt } = q.params as { phase: string; attempt: number };
        if (w.rows.some((r) => r.phase === phase && r.attempt === attempt)) { alive(w); w.existed.push(`file ${phase} ${attempt}`); return { ok: true as const, id: null, existed: true }; }
        write(w, `file ${phase} ${attempt}`);
        const id = `r-${++w.seq}`;
        w.rows.push({ id, fn: q.fn, params: { ...q.params }, requestedBy: 'runner', at: iso(w.now), phase, attempt, state: 'pending', reason: null, claimedAt: null });
        return { ok: true as const, id, existed: false };
      },
      async stepRequest(b: { id: string; state: string; reason?: string }) {
        const r = w.rows.find((x) => x.id === b.id);
        const okMove = r && ((r.state === 'pending' && (b.state === 'claimed' || b.state === 'refused')) || (r.state === 'claimed' && (b.state === 'done' || b.state === 'refused')));
        if (!okMove) { alive(w); return { ok: false as const, refusal: { error: r ? 'bad_transition' : 'no_such_request' } }; }
        write(w, `request ${r.fn}${r.phase ? ` ${r.phase} ${r.attempt}` : ''} ${b.state}`);
        r.state = b.state; r.reason = b.reason ?? null;
        if (b.state === 'claimed') r.claimedAt = iso(w.now);
        return { ok: true as const, id: r.id, state: r.state, fn: r.fn as never, params: { ...r.params }, requestedBy: r.requestedBy };
      },
      async stepPin(q: { number: number; rules: StepRules2 }) {
        alive(w);
        w.pins++;
        const prev = top();
        const rules = parseStepRules(q.rules, 'pinned') as StepRules2;
        if (w.versions.some((v) => v.frozenBy === 'runner')) return { ok: false as const, refusal: { error: 'already_pinned' } };
        if (prev.rules.pool.source !== 'build' || prev.rules.pool.poolFileSha256 !== undefined) return { ok: false as const, refusal: { error: 'not_build' } };
        if (canonicalJson(withoutPin(rules)) !== canonicalJson(prev.rules)) return { ok: false as const, refusal: { error: 'differs' } };
        write(w, 'pin');
        const v: Version = { version: prev.version + 1, rules, sha256: rulesSha256(rules), codePins: { ...prev.codePins }, frozenAt: iso(w.now), frozenBy: 'runner' };
        w.versions.push(v);
        addEvent(w, 'F1', { version: v.version, rulesSha256: v.sha256, pinned: true, poolCount: rules.pool.poolCount! });
        return { ok: true as const, version: v.version, sha256: v.sha256, previous: prev.sha256 };
      },
    },
  };
  return fx as unknown as RunnerEffects;
}

/** systemctl, systemd-run, docker and git as the unit and trial modules call them; anything else throws */
function procOf(w: World): Proc {
  return async (cmd, args) => {
    alive(w);
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', truncated: false });
    const a = args.join(' ');
    if (cmd === 'systemctl' && args[0] === 'list-units') {
      assert.equal(a, 'list-units --state=active,activating,deactivating --plain --no-legend axion-step*-f2-*');
      if (w.systemdDown) return { code: 1, stdout: '', stderr: '', truncated: false };
      return ok(Object.entries(w.units).filter(([, s]) => s === 'active').map(([u]) => `${u}.service loaded active running x\n`).join(''));
    }
    if (cmd === 'systemctl' && args[0] === 'is-active' && args.length === 2) {
      if (w.systemdDown) return { code: 1, stdout: '', stderr: '', truncated: false };
      const answer = ok(`${w.units[args[1]!] ?? 'inactive'}\n`);
      const hook = w.between;
      if (hook) { w.between = undefined; hook(); }
      return answer;
    }
    if (cmd === 'systemctl' && args[0] === 'stop' && args.length === 2) {
      write(w, `systemctl stop ${args[1]}`);
      const hook = w.onStop;
      if (hook) { w.onStop = undefined; hook(); }
      if (!w.stopSticks) w.units[args[1]!] = 'inactive';
      return ok();
    }
    if (cmd === 'systemd-run') {
      const unit = args[1]!;
      // the argv is the step number and the attempt only (S16-R4)
      assert.match(a, /^--unit axion-step\d+-f2-[1-3] --collect --property=KillMode=mixed --property=TimeoutStopSec=300 --property=RuntimeMaxSec=86400 node \/opt\/axion\/evolve\/runner\/cli\.ts step run F2 build --step \d+ --attempt [1-3]$/);
      write(w, `systemd-run ${unit}`);
      if (w.runAnswer === 'fail') return { code: 1, stdout: '', stderr: '', truncated: false };
      w.starts.push(unit);
      w.units[unit] = 'active';
      return w.runAnswer === 'fail-started' ? { code: 1, stdout: '', stderr: '', truncated: false } : ok();
    }
    if (cmd === 'docker') {
      if (w.dockerDown) return { code: 1, stdout: '', stderr: '', truncated: false };
      if (a === 'ps -a --format {{.Names}}') return ok(w.docker.containers.map((c) => `${c}\n`).join(''));
      if (a === 'images --format {{.Repository}}:{{.Tag}} {{.ID}}') return ok(w.docker.images.map((i) => `${i} sha256x\n`).join(''));
      if (args[0] === 'rm' || args[0] === 'rmi') {
        const ref = args[args.length - 1]!;
        write(w, `docker ${args[0]} ${ref}`);
        w.docker.containers = w.docker.containers.filter((c) => c !== ref);
        w.docker.images = w.docker.images.filter((i) => i !== ref);
        return ok();
      }
    }
    if (cmd === 'git' && args[0] === 'clone' && args[1] === '--bare' && args[2] === '--no-local') {
      write(w, 'git clone');
      mkdirSync(args[4]!, { recursive: true });
      return ok();
    }
    throw new Error(`an unexpected program: ${cmd} ${a}`);
  };
}

/** the fake in-process functions: select writes its F3 event (with the attempt), result its F6 event; each run is counted */
function fns(w: World) {
  return {
    select: async (fx: RunnerEffects, n: number, attempt: number) => {
      w.selects.push(attempt);
      if (w.selectExit !== 0) { await fx.missions.stepEvent({ number: n, fn: 'F3', actor: 'runner', summary: { kind: 'select', refused: true, reason: 'the pool cannot be read', attempt }, textMd: null }); return w.selectExit; }
      await fx.missions.stepEvent({ number: n, fn: 'F3', actor: 'runner', summary: { kind: 'select', pool: 4, aMid: 1, bConfirmed: 1, ships: w.ships, attempt }, textMd: 'aggregates' });
      return 0;
    },
    result: async (fx: RunnerEffects, n: number, attempt: number) => {
      w.results.push(attempt);
      await fx.missions.stepEvent({ number: n, fn: 'F6', actor: 'runner', summary: { kind: 'result', phase: 'report', attempt }, textMd: '# Result' });
      return 0;
    },
    batch: async (_fx: RunnerEffects, _g: unknown, b: 'A' | 'B'): Promise<BatchStatus> => {
      alive(w);
      return w.batch[b] ?? { batch: b, done: false, capped: false, waiting: null, unscreened: 0, refused: null };
    },
  };
}

/** one tick of the runner's early part, through the real tick (routing included); a crash is a tick that stopped half way */
async function tickOf(w: World, fx: RunnerEffects, extra: Record<string, unknown> = {}): Promise<string> {
  const p = paths(w);
  const f = fns(w);
  const r = await stepTick(fx, { steps: true, part: 'early', root: p.root, stepsDir: p.stepsDir,
    plan: { proc: procOf(w), trialBase: p.trialBase, liveRepo: p.live, cli: '/opt/axion/evolve/runner/cli.ts', select: f.select, result: f.result, batch: f.batch, ...extra } });
  w.now += STEP_TICK_QUIET_MS + 60_000; // past the quiet window: the next tick reads again
  return r;
}

/** the build unit of attempt k ends: its pool file (when ok) and its F2 events (start, end), then the unit is gone */
function finishBuild(w: World, k: number, o: { ok?: boolean; ids?: string[]; left?: string[] } = {}): void {
  const ok = o.ok ?? true;
  if (ok) writeFileSync(join(paths(w).stepDir, 'pool.json'), poolBytes(o.ids));
  addEvent(w, 'F2', { stage: 'start', candidates: 6, attempt: k });
  addEvent(w, 'F2', { stage: 'end', ok, qualified: ok ? (o.ids ?? IDS).length : 0, left: 0, cleanupOk: true, stopped: false, attempt: k });
  for (const x of o.left ?? []) w.docker.containers.push(x);
  w.units[`axion-step${N}-f2-${k}`] = 'inactive';
}
/** the build of attempt k beats now (its heartbeat file's mtime) */
function beat(w: World, ageMs = 0): void {
  const f = join(paths(w).stepDir, 'f2.heartbeat');
  writeFileSync(f, 'x\n');
  const t = (w.now - ageMs) / 1000;
  utimesSync(f, t, t);
}
/** the owner's Retry of a failed phase (the server's retryPhase: the next attempt, from the phase alone) */
function retry(w: World, phase: string, attempt: number): void {
  const params = phase === 'build' ? { phase, attempt } : phase === 'select' ? { mode: 'select', phase, attempt } : phase === 'report' ? { kind: 'result', phase, attempt } : { phase, attempt };
  const fn = phase === 'build' ? 'F2' : phase === 'select' ? 'F3' : phase === 'report' ? 'F6' : 'plan';
  w.rows.push({ id: `r-${++w.seq}`, fn, params, requestedBy: 'u-owner', at: iso(w.now), phase, attempt, state: 'pending', reason: null, claimedAt: null });
}
const marks = (w: World) => w.events.filter((e) => e.kind === 'plan').map((e) => `${e.summary.phase} ${e.summary.attempt} ${e.summary.mark}`);
const markOf = (w: World, phase: string, attempt: number, mark: string) => w.events.find((e) => e.kind === 'plan' && e.summary.phase === phase && e.summary.attempt === attempt && e.summary.mark === mark);
const DONE: BatchStatus = { batch: 'A', done: true, capped: false, waiting: null, unscreened: 0, refused: null };
const done = (w: World) => { rmSync(w.dir, { recursive: true, force: true }); };

/** the invariants of any history: marks once each with waitingOn, fixed reasons, a refused plan request always has its failed mark, no id in a mark */
function invariants(w: World): void {
  const seen = new Set<string>();
  for (const e of w.events.filter((x) => x.kind === 'plan')) {
    const key = `${e.summary.phase} ${e.summary.attempt} ${e.summary.mark}`;
    assert.ok(!seen.has(key), `a mark twice: ${key}`);
    seen.add(key);
    assert.ok(typeof e.summary.waitingOn === 'string', `a mark without waitingOn: ${key}`);
    if (e.summary.mark === 'failed') assert.ok((Object.values(PLAN_REASONS) as string[]).includes(e.summary.reason as string), `a failed mark without a fixed reason: ${key}`);
    if (e.summary.mark === 'start' || e.summary.mark === 'done') assert.equal(e.summary.waitingOn, 'runner');
    if (e.summary.mark === 'failed') assert.equal(e.summary.waitingOn, 'owner-retry');
  }
  const keys = w.rows.filter((r) => r.phase !== null).map((r) => `${r.phase} ${r.attempt}`);
  assert.equal(new Set(keys).size, keys.length, 'a request filed twice');
  const planned = w.versions[0]!.rules.plan.phases as string[];
  for (const r of w.rows.filter((x) => x.phase !== null && planned.includes(x.phase) && x.state === 'refused')) assert.ok(markOf(w, r.phase!, r.attempt!, 'failed'), `a refused request without its failed mark: ${r.phase} ${r.attempt}`);
  assert.equal(new Set(w.starts).size, w.starts.length, 'a unit started twice');
  assert.equal(new Set(w.selects).size, w.selects.length, 'a selection ran twice for one attempt');
  assert.equal(new Set(w.results).size, w.results.length, 'a result ran twice for one attempt');
  assert.ok(w.versions.filter((v) => v.frozenBy === 'runner').length <= 1);
  assert.ok(!/T-9\d\d|M-9\d\d/.test(JSON.stringify(w.events.filter((e) => e.kind === 'plan'))), 'no id in a mark');
}

// ---- phaseViews (pure) ----

const ev = (fn: string, summary: StepSummary, at = '2026-12-10T08:00:00.000Z'): PlanEvent => ({ fn: fn as never, at, summary });
const pm = (phase: string, attempt: number, mark: string, extra: StepSummary = {}) => ev('plan', { phase, attempt, mark, waitingOn: 'runner', ...extra });
const preq = (phase: string, attempt: number, state: string, fn = 'F2'): PlanRequest => ({ id: `q-${phase}-${attempt}`, fn: fn as never, phase: phase as never, attempt, state: state as never, reason: null, at: '2026-12-10T08:00:00.000Z' });
type Unit = { active: boolean; heartbeatAgeMs: number | null };
const LIVE: Unit = { active: true, heartbeatAgeMs: 1000 };
const views = (events: PlanEvent[], requests: PlanRequest[] = [], batches: Partial<Record<'A' | 'B', BatchStatus>> = {}, unit = LIVE, rules = RULES) =>
  phaseViews(rules, [...events].reverse(), requests, batches, unit).map((v) => `${v.phase}:${v.state}:${v.attempt}${v.reason ? `:${v.reason}` : ''}`);

test('phaseViews: from the marks alone: todo, running (a start), done, failed with its reason; the highest attempt counts; a ready mark is no phase state', () => {
  assert.deepEqual(views([]), ['build:todo:0', 'batchA:todo:0', 'batchB:todo:0', 'select:todo:0', 'report:todo:0']);
  assert.deepEqual(views([pm('build', 1, 'start'), pm('build', 1, 'failed', { reason: PLAN_REASONS.noPool }), pm('build', 2, 'start')], [preq('build', 1, 'refused'), preq('build', 2, 'claimed')]).slice(0, 1),
    ['build:running:2']);
  assert.deepEqual(views([pm('build', 1, 'start'), pm('build', 1, 'done'), pm('batchA', 1, 'start'), pm('batchA', 1, 'failed', { reason: PLAN_REASONS.poolDiffers })]).slice(0, 2),
    ['build:done:1', `batchA:failed:1:${PLAN_REASONS.poolDiffers}`]);
  const all = (['build', 'batchA', 'batchB', 'select', 'report'] as const).flatMap((p) => [pm(p, 1, 'start'), pm(p, 1, 'done')]);
  assert.deepEqual(views([...all, pm('report', 1, 'ready')]), ['build:done:1', 'batchA:done:1', 'batchB:done:1', 'select:done:1', 'report:done:1']);
});

test('phaseViews: the requests: a pending or claimed later attempt runs at that attempt; a refused one with no mark is failed (refused); a done one adds nothing', () => {
  const failed1 = [pm('select', 1, 'start'), pm('select', 1, 'failed', { reason: PLAN_REASONS.selectFailed })];
  const sel = (rs: PlanRequest[]) => views(failed1, rs)[3];
  assert.equal(sel([]), `select:failed:1:${PLAN_REASONS.selectFailed}`);
  assert.equal(sel([preq('select', 2, 'pending', 'F3')]), 'select:running:2', 'a retry filed: running at attempt 2, not yet started');
  assert.equal(sel([preq('select', 2, 'refused', 'F3')]), `select:failed:2:${PLAN_REASONS.refused}`);
  assert.equal(sel([preq('select', 1, 'done', 'F3')]), `select:failed:1:${PLAN_REASONS.selectFailed}`);
  assert.equal(views([], [preq('build', 1, 'pending')], {}, { active: false, heartbeatAgeMs: null })[0], 'build:running:1', 'a pending build has not started: no unit evidence');
});

test('phaseViews: the build\'s evidence: its end event of the same attempt; without one, the unit gone or a stale heartbeat fails it; an ok end stays running', () => {
  const run2 = [pm('build', 1, 'start'), pm('build', 1, 'failed', { reason: PLAN_REASONS.noPool }), pm('build', 2, 'start')];
  const b = (events: PlanEvent[], unit: Unit = LIVE, reqs: PlanRequest[] = []) => views(events, reqs, {}, unit)[0];
  assert.equal(b(run2), 'build:running:2');
  assert.equal(b([...run2, ev('F2', { stage: 'end', ok: false, attempt: 1 })]), 'build:running:2', 'an earlier attempt\'s end is not this attempt\'s');
  assert.equal(b([...run2, ev('F2', { stage: 'end', ok: false, attempt: 2 })]), `build:failed:2:${PLAN_REASONS.noPool}`);
  assert.equal(b([...run2, ev('F2', { stage: 'end', ok: true, attempt: 2 })], { active: false, heartbeatAgeMs: null }), 'build:running:2', 'the pin and the leftovers come first');
  assert.equal(b(run2, { active: false, heartbeatAgeMs: null }), `build:failed:2:${PLAN_REASONS.stoppedWithout}`);
  assert.equal(b(run2, { active: true, heartbeatAgeMs: HEARTBEAT_STALE_MS + 1 }), `build:failed:2:${PLAN_REASONS.stoppedWithout}`);
  assert.equal(b(run2, { active: true, heartbeatAgeMs: HEARTBEAT_STALE_MS }), 'build:running:2');
  assert.equal(b([], { active: false, heartbeatAgeMs: null }, [preq('build', 1, 'claimed')]), `build:failed:1:${PLAN_REASONS.stoppedWithout}`, 'claimed, and no unit: it never started');
});

test('phaseViews: a screening batch ends from batchStatus (done; refused: the word\'s fixed reason; a wait stays running); select and report from their own events', () => {
  const a = [pm('build', 1, 'start'), pm('build', 1, 'done'), pm('batchA', 1, 'start')];
  const st = (o: Partial<BatchStatus>): BatchStatus => ({ batch: 'A', done: false, capped: false, waiting: null, unscreened: 0, refused: null, ...o });
  assert.equal(views(a, [], { A: st({}) })[1], 'batchA:running:1');
  assert.equal(views(a, [], { A: st({ waiting: 'daily-cap' }) })[1], 'batchA:running:1', 'a wait is not a failure');
  assert.equal(views(a, [], { A: st({ done: true, capped: true, unscreened: 2 }) })[1], 'batchA:done:1');
  assert.equal(views(a, [], { A: st({ refused: 'pool' }) })[1], `batchA:failed:1:${PLAN_REASONS.poolDiffers}`);
  assert.equal(views(a, [], { A: st({ refused: 'pins' }) })[1], `batchA:failed:1:${PLAN_REASONS.pins}`);
  assert.equal(views(a, [], { A: st({ refused: 'rules' }) })[1], `batchA:failed:1:${PLAN_REASONS.rules}`);
  const s2 = [pm('select', 1, 'start'), pm('select', 1, 'failed', { reason: PLAN_REASONS.restarted }), pm('select', 2, 'start')];
  assert.equal(views([...s2, ev('F3', { kind: 'select', ships: true, attempt: 1 })])[3], 'select:running:2', 'attempt 1\'s event is not attempt 2\'s');
  assert.equal(views([...s2, ev('F3', { kind: 'select', ships: false, attempt: 2 })])[3], 'select:done:2');
  assert.equal(views([...s2, ev('F3', { kind: 'select', refused: true, attempt: 2 })])[3], `select:failed:2:${PLAN_REASONS.selectFailed}`);
  assert.equal(views([pm('report', 1, 'start'), ev('F6', { kind: 'result', phase: 'report', attempt: 1 })])[4], 'report:done:1');
  assert.equal(views([pm('report', 1, 'start'), ev('F6', { kind: 'release', attempt: 1 })])[4], 'report:running:1', 'a release event is no result');
});

test('phaseViews: only the phases the frozen plan names, in its order', () => {
  const reserve = { ...structuredClone(RULES), plan: { kind: 'measure' as const, phases: ['batchA', 'select'] as StepRules2['plan']['phases'] } };
  assert.deepEqual(views([pm('batchA', 1, 'start'), pm('batchB', 1, 'start')], [], {}, LIVE, reserve), ['batchA:running:1', 'select:todo:0']);
});

test('PLAN_REASONS: fixed texts of at most 80 characters that an event summary takes (no id, no digit)', () => {
  for (const [k, r] of Object.entries(PLAN_REASONS)) {
    assert.ok(r.length <= 80, k);
    assert.ok(!/\d|T-|M-/.test(r), k);
    assert.deepEqual(checkStepSummary({ phase: 'build', attempt: 1, mark: 'failed', waitingOn: 'owner-retry', reason: r }).reason, r);
  }
  assert.equal(HEARTBEAT_STALE_MS, 15 * 60_000);
  assert.equal(BUILD_STARTS_PER_DAY, 2);
});

// ---- planTick over the fake store ----

/** runs ticks with a new runner (no memo) after each crash, applying the outside world (the unit ends, the batches end) until ready or `max` ticks */
async function drive(w: World, o: { max?: number; retry?: boolean; build?: (w: World, k: number) => void } = {}): Promise<{ results: string[] }> {
  let fx = effects(w);
  const results: string[] = [];
  for (let i = 0; i < (o.max ?? 80); i++) {
    if (markOf(w, RULES.plan.phases.at(-1)!, 1, 'ready') || w.events.some((e) => e.kind === 'plan' && e.summary.mark === 'ready')) break;
    // the outside world: an active unit ends with its pool; both batches end once started; a failed phase is retried by the owner (below the cap)
    for (const [u, st] of Object.entries(w.units)) if (st === 'active') (o.build ?? ((x, k) => finishBuild(x, k)))(w, Number(u.split('-').at(-1)));
    w.batch = { A: { ...DONE, batch: 'A' }, B: { ...DONE, batch: 'B' } };
    if (o.retry !== false) {
      for (const phase of RULES.plan.phases) {
        const f = w.events.filter((e) => e.kind === 'plan' && e.summary.phase === phase).map((e) => e.summary);
        const top = f.reduce((a, s) => Math.max(a, s.attempt as number), 0);
        if (f.some((s) => s.attempt === top && s.mark === 'failed') && top < 3 && !w.rows.some((r) => r.phase === phase && r.attempt === top + 1)) retry(w, phase, top + 1);
      }
    }
    results.push(await tickOf(w, fx));
    if (w.dead) { w.dead = false; w.crashAt = null; fx = effects(w); } // the runner restarts: a new process, the store as the crash left it
  }
  return { results };
}

test('planTick: from the freeze to ready, every phase, one action a tick (the writes of each tick), then nothing', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    const step = async (): Promise<[string, string[]]> => { const n = w.writes.length; const r = await tickOf(w, fx); return [r, w.writes.slice(n)]; };
    assert.deepEqual(await step(), ['served', ['file build 1']]);
    assert.deepEqual(await step(), ['served', ['request F2 build 1 claimed', 'mark build 1 start', 'git clone', `systemd-run axion-step${N}-f2-1`]]);
    assert.ok(existsSync(join(w.dir, 'trial', String(N), 'repo.git', 'info', 'attributes')), 'the trial root is set up before the unit starts');
    beat(w);
    assert.deepEqual(await step(), ['none', []], 'the build runs: nothing to do');
    finishBuild(w, 1);
    assert.deepEqual(await step(), ['served', ['pin', 'mark build 1 done', 'request F2 build 1 done']]);
    const v2 = w.versions[1]!;
    const bytes = poolBytes();
    const pin = v2.rules.pool as { poolSha256?: string; poolCount?: number; poolFileSha256?: string };
    assert.deepEqual([v2.version, v2.frozenBy, pin.poolSha256, pin.poolCount, pin.poolFileSha256],
      [2, 'runner', sha256([...IDS].sort().join('\n')), IDS.length, sha256(bytes)]);
    assert.deepEqual(v2.codePins, w.versions[0]!.codePins, 'the pin copies the code pins');
    assert.deepEqual(await step(), ['served', ['mark batchA 1 start']], 'a screening phase writes start instead of a request');
    assert.deepEqual(await step(), ['none', []], 'batch A screens: a running batch is no action');
    w.batch.A = { ...DONE, batch: 'A', capped: true, unscreened: 1 };
    assert.deepEqual(await step(), ['served', ['mark batchA 1 done']]);
    assert.deepEqual(markOf(w, 'batchA', 1, 'done')!.summary, { phase: 'batchA', attempt: 1, mark: 'done', waitingOn: 'runner', capped: true, unscreened: 1 });
    assert.deepEqual(await step(), ['served', ['mark batchB 1 start']]);
    w.batch.B = { ...DONE, batch: 'B' };
    assert.deepEqual(await step(), ['served', ['mark batchB 1 done']]);
    assert.deepEqual(await step(), ['served', ['file select 1']]);
    assert.deepEqual(await step(), ['served', ['request F3 select 1 claimed', 'mark select 1 start', 'event F3', 'mark select 1 done', 'request F3 select 1 done']]);
    assert.deepEqual(await step(), ['served', ['file report 1']]);
    assert.deepEqual(await step(), ['served', ['request F6 report 1 claimed', 'mark report 1 start', 'event F6', 'mark report 1 done', 'request F6 report 1 done']]);
    assert.deepEqual(await step(), ['served', ['mark report 1 ready']]);
    assert.deepEqual(markOf(w, 'report', 1, 'ready')!.summary, { phase: 'report', attempt: 1, mark: 'ready', waitingOn: 'owner-close' });
    for (let i = 0; i < 3; i++) assert.deepEqual(await step(), ['none', []], 'ready: nothing more, and no write');
    assert.deepEqual(w.existed, []);
    assert.deepEqual([w.starts, w.selects, w.results], [[`axion-step${N}-f2-1`], [1], [1]]);
    invariants(w);
  } finally { done(w); }
});

test('Review Focus 1: a snapshot after every tick, replayed by a new runner (no memo), does exactly what the next tick does: nothing twice', async () => {
  const w = newWorld();
  const copies: World[] = [];
  try {
    const fx = effects(w);
    const outside: ((x: World) => void)[] = [
      () => {}, () => {}, (x) => beat(x), (x) => finishBuild(x, 1), () => {}, () => {}, (x) => { x.batch.A = { ...DONE, batch: 'A' }; }, () => {},
      (x) => { x.batch.B = { ...DONE, batch: 'B' }; }, () => {}, () => {}, () => {}, () => {}, () => {}, () => {},
    ];
    for (const ext of outside) {
      ext(w);
      // the snapshot: the store, the host and the disk as they are between two ticks; a new runner replays the next tick on it
      const snap = cloneWorld(w);
      copies.push(snap);
      const n0 = w.writes.length, s0 = snap.writes.length;
      const replay = await tickOf(snap, effects(snap));
      const real = await tickOf(w, fx);
      assert.deepEqual([replay, snap.writes.slice(s0)], [real, w.writes.slice(n0)], `the replay of tick ${copies.length} differs`);
      assert.deepEqual(snap.existed, w.existed);
      invariants(snap);
    }
    assert.ok(markOf(w, 'report', 1, 'ready'));
    invariants(w);
  } finally { done(w); for (const c of copies) done(c); }
});

test('Review Focus 1: a crash at every write (between the claim and the unit, during the unit, between the end and the pin, between a mark and the next filing), then a new runner: ready, or a failed phase with a fixed reason and a Retry; nothing twice', async () => {
  const clean = newWorld();
  await drive(clean);
  const total = clean.writes.length;
  assert.ok(markOf(clean, 'report', 1, 'ready'));
  done(clean);
  assert.ok(total >= 20, String(total));
  let retried = 0;
  for (let k = 1; k <= total; k++) {
    const w = newWorld();
    try {
      w.crashAt = k;
      await drive(w, { max: 120 });
      assert.ok(w.crashed, `the crash at write ${k} happened`);
      if (w.rows.some((r) => r.attempt === 2)) retried++;
      assert.ok(w.events.some((e) => e.kind === 'plan' && e.summary.mark === 'ready'), `crash at write ${k}: the plan did not reach ready (${marks(w).join(', ')})`);
      invariants(w);
      assert.ok(!w.rows.some((r) => r.state === 'claimed' || r.state === 'pending'), `crash at write ${k}: a request is left open`);
      // a crash between the claim and the unit fails the attempt with a fixed reason and the owner's Retry builds again; never a second unit for one attempt
      const failed = w.events.filter((e) => e.kind === 'plan' && e.summary.mark === 'failed').map((e) => e.summary.reason);
      for (const r of failed) assert.ok([PLAN_REASONS.stoppedWithout, PLAN_REASONS.restarted].includes(r as never), `crash at write ${k}: ${String(r)}`);
    } finally { done(w); }
  }
  // the window between a claim and its run was reached (failed, then the owner's Retry); a resumed action reads the marks first, so it rewrites none
  assert.ok(retried > 0, String(retried));
});

test('a failed build (no pool), then the owner\'s Retry: attempt 2 builds and the plan goes on; the failed mark waits on the owner', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    finishBuild(w, 1, { ok: false, left: [`axion-t${N}t-guard-1`] });
    assert.equal(await tickOf(w, fx), 'served');
    assert.deepEqual(markOf(w, 'build', 1, 'failed')!.summary, { phase: 'build', attempt: 1, mark: 'failed', waitingOn: 'owner-retry', reason: PLAN_REASONS.noPool, left: 0 });
    assert.deepEqual(w.docker.containers, [], 'every end path removes the trial leftovers first');
    assert.equal(w.rows[0]!.state, 'refused');
    assert.equal(w.rows[0]!.reason, PLAN_REASONS.noPool);
    for (let i = 0; i < 3; i++) assert.equal(await tickOf(w, fx), 'none', 'the runner never re-files on its own');
    retry(w, 'build', 2);
    const n = w.writes.length;
    assert.equal(await tickOf(w, fx), 'served');
    assert.deepEqual(w.writes.slice(n), ['request F2 build 2 claimed', 'mark build 2 start', `systemd-run axion-step${N}-f2-2`], 'the trial root is there: no second clone');
    beat(w, 20 * 60_000); // the first attempt's heartbeat file, 20 minutes old: not this attempt's beat
    assert.equal(await tickOf(w, fx), 'none', 'a fresh unit with an old heartbeat file is not stale');
    finishBuild(w, 2);
    assert.equal(await tickOf(w, fx), 'served');
    assert.ok(markOf(w, 'build', 2, 'done'));
    await drive(w);
    assert.ok(markOf(w, 'report', 1, 'ready'));
    invariants(w);
  } finally { done(w); }
});

test('the attempt cap: three failed attempts leave the phase failed at attempt 3 (waiting on the owner: abandon); the runner files nothing more', async () => {
  const w = newWorld();
  try {
    // two UTC days, as the day's limit holds the third start until the next day
    await drive(w, { max: 30, build: (x, k) => finishBuild(x, k, { ok: false }) });
    w.now += 24 * 3_600_000;
    await drive(w, { max: 30, build: (x, k) => finishBuild(x, k, { ok: false }) });
    assert.deepEqual(marks(w), ['build 1 start', 'build 1 failed', 'build 2 start', 'build 2 failed', 'build 3 start', 'build 3 failed']);
    assert.equal(markOf(w, 'build', 3, 'failed')!.summary.waitingOn, 'owner-retry');
    assert.deepEqual(w.rows.map((r) => [r.attempt, r.state]), [[1, 'refused'], [2, 'refused'], [3, 'refused']]);
    const n = w.writes.length;
    for (let i = 0; i < 3; i++) assert.equal(await tickOf(w, effects(w)), 'none');
    assert.equal(w.writes.length, n);
    invariants(w);
  } finally { done(w); }
});

test('the day\'s limit: a third build start on one UTC day waits (no claim, no attempt spent) and starts the next day', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await drive(w, { max: 12, build: (x, k) => finishBuild(x, k, { ok: false }) });
    assert.deepEqual(marks(w), ['build 1 start', 'build 1 failed', 'build 2 start', 'build 2 failed']);
    assert.deepEqual(w.rows.map((r) => [r.attempt, r.state]), [[1, 'refused'], [2, 'refused'], [3, 'pending']], 'the owner\'s third attempt is filed');
    const n = w.writes.length;
    for (let i = 0; i < 3; i++) assert.equal(await tickOf(w, fx), 'none');
    assert.equal(w.writes.length, n, 'nothing claimed, nothing started');
    assert.equal(w.rows[2]!.state, 'pending');
    w.now = Date.parse('2026-12-11T00:01:00.000Z');
    assert.equal(await tickOf(w, fx), 'served');
    assert.deepEqual(w.writes.slice(n), ['request F2 build 3 claimed', 'mark build 3 start', `systemd-run axion-step${N}-f2-3`]);
    invariants(w);
  } finally { done(w); }
});

test('S16-R4 stop: the owner\'s stop stops the unit, removes the leftovers, fails the build ("stopped by the owner"), refuses F2, and is done; a late stop never fails an ended build', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    beat(w);
    w.docker.images.push(`axion-t${N}t-app:latest`);
    w.rows.push({ id: 'r-stop', fn: 'stop', params: {}, requestedBy: 'u-owner', at: iso(w.now), phase: null, attempt: null, state: 'pending', reason: null, claimedAt: null });
    const n = w.writes.length;
    assert.equal(await tickOf(w, fx), 'served');
    assert.deepEqual(w.writes.slice(n), ['request stop claimed', `systemctl stop axion-step${N}-f2-1`, `docker rmi axion-t${N}t-app:latest`, 'mark build 1 failed', 'request F2 build 1 refused', 'request stop done']);
    assert.equal(markOf(w, 'build', 1, 'failed')!.summary.reason, PLAN_REASONS.stopped);
    assert.equal(w.rows[0]!.reason, PLAN_REASONS.stopped);
    invariants(w);
  } finally { done(w); }
  const u = newWorld();
  try {
    const fx = effects(u);
    await tickOf(u, fx); await tickOf(u, fx);
    finishBuild(u, 1);
    u.rows.push({ id: 'r-stop', fn: 'stop', params: {}, requestedBy: 'u-owner', at: iso(u.now), phase: null, attempt: null, state: 'pending', reason: null, claimedAt: null });
    assert.equal(await tickOf(u, fx), 'served');
    assert.deepEqual(u.rows.find((r) => r.id === 'r-stop')!.state, 'refused');
    assert.equal(u.rows.find((r) => r.id === 'r-stop')!.reason, PLAN_REASONS.notRunning);
    assert.equal(await tickOf(u, fx), 'served');
    assert.ok(markOf(u, 'build', 1, 'done'), 'the ended build is pinned and done');
    assert.ok(!u.writes.some((x) => x.startsWith('systemctl stop')));
    invariants(u);
  } finally { done(u); }
});

test('S16-R4: a stale heartbeat with the unit still active: the unit is stopped first, then the leftovers, then failed ("the build stopped without finishing")', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    beat(w);
    assert.equal(await tickOf(w, fx), 'none');
    w.now += HEARTBEAT_STALE_MS; // no beat for over 15 minutes, the unit still active
    const n = w.writes.length;
    assert.equal(await tickOf(w, fx), 'served');
    assert.deepEqual(w.writes.slice(n), [`systemctl stop axion-step${N}-f2-1`, 'mark build 1 failed', 'request F2 build 1 refused']);
    assert.equal(markOf(w, 'build', 1, 'failed')!.summary.reason, PLAN_REASONS.stoppedWithout);
    invariants(w);
  } finally { done(w); }
  // a unit that will not stop: asked again next tick, nothing marked
  const u = newWorld();
  try {
    const fx = effects(u);
    await tickOf(u, fx); await tickOf(u, fx);
    beat(u, HEARTBEAT_STALE_MS + 60_000);
    u.now += HEARTBEAT_STALE_MS + 60_000;
    u.stopSticks = true;
    assert.equal(await tickOf(u, fx), 'none', 'nothing written: the rest of the tick runs');
    assert.ok(!markOf(u, 'build', 1, 'failed'));
    assert.equal(u.rows[0]!.state, 'claimed');
  } finally { done(u); }
  // the end says ok but the unit lingers past the stale limit: it is stopped first, then the pin and done (never pinned while it runs)
  const o = newWorld();
  try {
    const fx = effects(o);
    await tickOf(o, fx); await tickOf(o, fx);
    finishBuild(o, 1);
    o.units[`axion-step${N}-f2-1`] = 'active';
    beat(o, HEARTBEAT_STALE_MS + 60_000);
    o.now += HEARTBEAT_STALE_MS + 60_000;
    const n = o.writes.length;
    assert.equal(await tickOf(o, fx), 'served');
    assert.equal(o.writes[n], `systemctl stop axion-step${N}-f2-1`);
    assert.ok(markOf(o, 'build', 1, 'done'));
    assert.ok(!markOf(o, 'build', 1, 'failed'));
    invariants(o);
  } finally { done(o); }
});

test('a rejection is never read as clean or gone: systemd or docker that answer nothing mark nothing, start nothing and claim nothing', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    w.systemdDown = true;
    w.units[`axion-step${N}-f2-1`] = 'inactive'; // gone, but systemd cannot say so
    const n = w.writes.length;
    for (let i = 0; i < 2; i++) assert.equal(await tickOf(w, fx), 'none');
    assert.equal(w.writes.length, n);
    w.systemdDown = false;
    w.dockerDown = true;
    assert.equal(await tickOf(w, fx), 'none', 'the leftovers cannot be listed: no failed mark yet');
    assert.equal(w.writes.length, n);
    w.dockerDown = false;
    assert.equal(await tickOf(w, fx), 'served');
    assert.equal(markOf(w, 'build', 1, 'failed')!.summary.reason, PLAN_REASONS.stoppedWithout);
  } finally { done(w); }
  const u = newWorld();
  try {
    const fx = effects(u);
    await tickOf(u, fx);
    u.dockerDown = true;
    assert.equal(await tickOf(u, fx), 'none');
    assert.equal(u.rows[0]!.state, 'pending', 'not claimed while docker cannot list the trial prefix');
    u.dockerDown = false;
    u.docker.containers.push(`axion-t${N}t-old`);
    const n = u.writes.length;
    assert.equal(await tickOf(u, fx), 'served');
    assert.deepEqual(u.writes.slice(n), [`docker rm axion-t${N}t-old`], 'leftovers first: removed, not claimed');
    assert.equal(await tickOf(u, fx), 'served');
    assert.equal(u.rows[0]!.state, 'claimed');
  } finally { done(u); }
});

test('Review Focus 4: the pool file changes after the pin: batch A fails ("the pool file differs from its pin", from the real batchStatus); Retry only checks again', async () => {
  const w = newWorld({ phases: ['build', 'batchA', 'select'] });
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    finishBuild(w, 1);
    await tickOf(w, fx);
    assert.ok(markOf(w, 'build', 1, 'done'));
    // a rerun, a hand edit or a restore: another file in the step directory
    writeFileSync(join(paths(w).stepDir, 'pool.json'), poolBytes(['T-901', 'T-902', 'T-905']));
    const real = { batch: undefined };
    assert.equal(await tickOf(w, fx, real), 'served');
    assert.equal(await tickOf(w, fx, real), 'served');
    assert.deepEqual(markOf(w, 'batchA', 1, 'failed')!.summary, { phase: 'batchA', attempt: 1, mark: 'failed', waitingOn: 'owner-retry', reason: PLAN_REASONS.poolDiffers });
    retry(w, 'batchA', 2);
    const n = w.writes.length;
    assert.equal(await tickOf(w, fx, real), 'served');
    assert.deepEqual(w.writes.slice(n), ['request plan batchA 2 claimed', 'mark batchA 2 start', 'request plan batchA 2 done']);
    assert.equal(await tickOf(w, fx, real), 'served');
    assert.equal(markOf(w, 'batchA', 2, 'failed')!.summary.reason, PLAN_REASONS.poolDiffers, 'the file still differs: failed again, nothing else ran');
    assert.ok(!w.rows.some((r) => r.phase === 'select'));
    invariants(w);
  } finally { done(w); }
});

test('S16-R4: the trial root of an ended step is removed, one a tick, also when no step governs; a missing one is no action', async () => {
  const w = newWorld();
  try {
    w.step.state = 'closed';
    w.ended = [N, 932, 933];
    for (const n of [N, 933]) { mkdirSync(join(w.dir, 'trial', String(n), 'repo.git'), { recursive: true }); writeFileSync(join(w.dir, 'trial', String(n), 'repo.git', 'HEAD'), 'x\n'); }
    const fx = effects(w);
    assert.equal(await tickOf(w, fx), 'served');
    assert.ok(!existsSync(join(w.dir, 'trial', String(N))));
    assert.ok(existsSync(join(w.dir, 'trial', '933')));
    assert.equal(await tickOf(w, fx), 'served');
    assert.ok(!existsSync(join(w.dir, 'trial', '933')));
    assert.equal(await tickOf(w, fx), 'none');
    assert.deepEqual(w.writes, []);
  } finally { done(w); }
});

test('ready waits on the controller when the selection ships; a plan without a build (a reserve pool) starts at batch A and screens only what it names', async () => {
  const w = newWorld({ phases: ['build', 'select'] });
  try {
    w.ships = true;
    // a plan of build and select only is refused by the contract (select needs batchA): build, batchA and select
    w.versions[0]!.rules.plan.phases = ['build', 'batchA', 'select'];
    w.versions[0]!.sha256 = rulesSha256(w.versions[0]!.rules);
    await drive(w);
    assert.deepEqual(marks(w), ['build 1 start', 'build 1 done', 'batchA 1 start', 'batchA 1 done', 'select 1 start', 'select 1 done', 'select 1 ready']);
    assert.equal(markOf(w, 'select', 1, 'ready')!.summary.waitingOn, 'controller');
    invariants(w);
  } finally { done(w); }
});

test('the select phase that refuses: failed with a fixed reason; its Retry (attempt 2) runs it once more and goes on', async () => {
  const w = newWorld();
  try {
    w.selectExit = 1;
    await drive(w, { max: 14, retry: false });
    assert.equal(markOf(w, 'select', 1, 'failed')!.summary.reason, PLAN_REASONS.selectFailed);
    w.selectExit = 0;
    await drive(w);
    assert.deepEqual(w.selects, [1, 2]);
    assert.ok(markOf(w, 'select', 2, 'done'));
    assert.ok(markOf(w, 'report', 1, 'ready'));
    invariants(w);
  } finally { done(w); }
});

test('a plan request that is not valid is refused with its failed mark (Retry stays possible); one for a phase outside the plan is refused unmarked', async () => {
  const w = newWorld({ phases: ['build', 'batchA', 'select'] });
  try {
    w.rows.push({ id: 'r-bad', fn: 'F2', params: { phase: 'build', attempt: 2 }, requestedBy: 'u-owner', at: iso(w.now), phase: 'build', attempt: 1, state: 'pending', reason: null, claimedAt: null });
    w.rows.push({ id: 'r-out', fn: 'F6', params: { kind: 'result', phase: 'report', attempt: 1 }, requestedBy: 'u-owner', at: iso(w.now), phase: 'report', attempt: 1, state: 'pending', reason: null, claimedAt: null });
    const fx = effects(w);
    assert.equal(await tickOf(w, fx), 'served');
    assert.deepEqual([w.rows[0]!.state, w.rows[0]!.reason], ['refused', PLAN_REASONS.invalid]);
    assert.equal(markOf(w, 'build', 1, 'failed')!.summary.reason, PLAN_REASONS.invalid);
    assert.equal(await tickOf(w, fx), 'served');
    assert.deepEqual([w.rows[1]!.state, w.rows[1]!.reason], ['refused', PLAN_REASONS.notInPlan]);
    assert.ok(!markOf(w, 'report', 1, 'failed'));
    invariants(w);
  } finally { done(w); }
});

test('planTick reads nothing for a draft, a schema 1 step or no rules, and never throws (a CLI that fails is none)', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    const s = await fx.missions.stepState();
    assert.equal(await planTick(fx, { ...s, step: { ...s.step!, state: 'draft' } }, {}), 'none');
    assert.equal(await planTick(fx, { ...s, rules: null }, {}), 'none');
    (fx.missions as { stepEvents: unknown }).stepEvents = async () => { throw new Error('evolve-missions step-events: failed (exit 1 ["error"])'); };
    assert.equal(await planTick(fx, s, { stepsDir: paths(w).stepsDir }), 'none');
    assert.deepEqual(w.writes, []);
  } finally { done(w); }
});

test('a unit start that answers badly: systemd is asked; a unit that runs is the build (no failed mark), one that does not fails the attempt ("could not be started")', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    w.runAnswer = 'fail-started';
    await tickOf(w, fx);
    assert.equal(await tickOf(w, fx), 'served');
    assert.ok(markOf(w, 'build', 1, 'start') && !markOf(w, 'build', 1, 'failed'));
    assert.equal(w.rows[0]!.state, 'claimed');
    beat(w);
    assert.equal(await tickOf(w, fx), 'none', 'the build runs');
    finishBuild(w, 1);
    assert.equal(await tickOf(w, fx), 'served');
    assert.ok(markOf(w, 'build', 1, 'done'));
  } finally { done(w); }
  const u = newWorld();
  try {
    const fx = effects(u);
    u.runAnswer = 'fail';
    await tickOf(u, fx);
    assert.equal(await tickOf(u, fx), 'served');
    assert.equal(markOf(u, 'build', 1, 'failed')!.summary.reason, PLAN_REASONS.unitFailed);
    assert.equal(u.rows[0]!.state, 'refused');
    invariants(u);
  } finally { done(u); }
});

test('review I-1: a build that writes its ok end and exits between the two reads is pinned, never failed (systemd is asked first, the events after)', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    beat(w);
    // the unit writes its ok end and exits right after the tick's first read (before the fix: the F2 events, so the tick saw no end and a gone unit)
    w.between = () => finishBuild(w, 1);
    await tickOf(w, fx);
    assert.ok(!w.between, 'the race ran');
    assert.ok(!markOf(w, 'build', 1, 'failed'));
    await tickOf(w, fx);
    assert.ok(markOf(w, 'build', 1, 'done'), 'build 1 done');
    assert.ok(!markOf(w, 'build', 1, 'failed'));
    invariants(w);
  } finally { done(w); }
});

test('review I-1: the stop window: an ok end from before the stop was filed is the build\'s (the stop is refused, the pool pinned); an end after the filing is the owner\'s stop', async () => {
  // the build ended ok, its unit still lingers, then the owner files a stop: the unit is stopped, the end is read after it, and it wins
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    finishBuild(w, 1);
    w.units[`axion-step${N}-f2-1`] = 'active';
    w.rows.push({ id: 'r-stop', fn: 'stop', params: {}, requestedBy: 'u-owner', at: iso(w.now + 1000), phase: null, attempt: null, state: 'pending', reason: null, claimedAt: null });
    w.now += 2000;
    assert.equal(await tickOf(w, fx), 'served');
    assert.equal(w.rows.find((r) => r.id === 'r-stop')!.reason, PLAN_REASONS.notRunning);
    assert.ok(!markOf(w, 'build', 1, 'failed'));
    await tickOf(w, fx);
    assert.ok(markOf(w, 'build', 1, 'done'), 'the pool is pinned and the build done');
    invariants(w);
  } finally { done(w); }
  // the stop is filed, and the build writes an ok end while systemctl stops it: the owner's stop wins
  const u = newWorld();
  try {
    const fx = effects(u);
    await tickOf(u, fx); await tickOf(u, fx);
    beat(u);
    u.rows.push({ id: 'r-stop', fn: 'stop', params: {}, requestedBy: 'u-owner', at: iso(u.now - 1000), phase: null, attempt: null, state: 'pending', reason: null, claimedAt: null });
    u.onStop = () => finishBuild(u, 1);
    assert.equal(await tickOf(u, fx), 'served');
    assert.equal(markOf(u, 'build', 1, 'failed')!.summary.reason, PLAN_REASONS.stopped);
    assert.equal(u.rows.find((r) => r.id === 'r-stop')!.state, 'done');
    invariants(u);
  } finally { done(u); }
});

test('another build unit on the host is a wait before the claim: no attempt and no day start are spent', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    w.units[`axion-step${N + 1}-f2-1`] = 'active';
    await tickOf(w, fx); // files build attempt 1
    const n = w.writes.length;
    assert.equal(await tickOf(w, fx), 'none');
    assert.deepEqual(w.writes.slice(n), []);
    assert.equal(w.rows[0]!.state, 'pending');
    w.units[`axion-step${N + 1}-f2-1`] = 'inactive';
    assert.equal(await tickOf(w, fx), 'served');
    assert.equal(w.rows[0]!.state, 'claimed');
    assert.equal(w.rows[0]!.attempt, 1);
    assert.ok(markOf(w, 'build', 1, 'start'));
  } finally { done(w); }
});

test('the end\'s count must be the pool file\'s: a count that differs is no pool (failed, nothing pinned)', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    finishBuild(w, 1);
    const end = w.events.filter((e) => e.kind === 'F2' && e.summary.stage === 'end').pop()!;
    end.summary = { ...end.summary, qualified: (end.summary.qualified as number) + 1 };
    assert.equal(await tickOf(w, fx), 'served');
    assert.equal(markOf(w, 'build', 1, 'failed')!.summary.reason, PLAN_REASONS.poolUnreadable);
    assert.equal(w.pins, 0);
    invariants(w);
  } finally { done(w); }
});

test('a stored failed mark whose reason is not a fixed text refuses its request with a fixed text', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    addEvent(w, 'plan', { phase: 'build', attempt: 1, mark: 'failed', waitingOn: 'owner-retry', reason: 'not one of the fixed texts' });
    assert.equal(await tickOf(w, fx), 'served');
    const row = w.rows.find((r) => r.phase === 'build')!;
    assert.equal(row.state, 'refused');
    assert.equal(row.reason, PLAN_REASONS.refused);
  } finally { done(w); }
});

// ---- final review fix wave ----

test('final review I-1: a running build whose request ended (refused or done by another hand) with no mark: its unit is stopped, the leftovers removed, then failed; Retry builds again', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    beat(w);
    // the claimed F2 is refused outside the plan (a stale-claim refusal, a manual step-request) while its unit still runs
    const row = w.rows.find((r) => r.phase === 'build' && r.attempt === 1)!;
    row.state = 'refused'; row.reason = 'the runner restarted while serving it';
    w.docker.containers.push(`axion-t${N}t-guard-1`);
    // systemd that answers nothing: a wait, no mark
    w.systemdDown = true;
    assert.equal(await tickOf(w, fx), 'none');
    assert.ok(!markOf(w, 'build', 1, 'failed'));
    w.systemdDown = false;
    const n = w.writes.length;
    assert.equal(await tickOf(w, fx), 'served');
    assert.deepEqual(w.writes.slice(n), [`systemctl stop axion-step${N}-f2-1`, `docker rm axion-t${N}t-guard-1`, 'mark build 1 failed']);
    assert.deepEqual(markOf(w, 'build', 1, 'failed')!.summary, { phase: 'build', attempt: 1, mark: 'failed', waitingOn: 'owner-retry', reason: PLAN_REASONS.requestEnded, left: 0 });
    assert.equal(w.units[`axion-step${N}-f2-1`], 'inactive');
    assert.equal(await tickOf(w, fx), 'none', 'once: nothing more until the owner acts');
    retry(w, 'build', 2);
    assert.equal(await tickOf(w, fx), 'served');
    assert.equal(w.rows.find((r) => r.phase === 'build' && r.attempt === 2)!.state, 'claimed');
    invariants(w);
  } finally { done(w); }
  // a unit that stays after the stop: asked again next tick, no mark yet
  const u = newWorld();
  try {
    const fx = effects(u);
    await tickOf(u, fx); await tickOf(u, fx);
    u.rows.find((r) => r.phase === 'build')!.state = 'done';
    u.stopSticks = true;
    assert.equal(await tickOf(u, fx), 'none');
    assert.ok(!markOf(u, 'build', 1, 'failed'));
    u.stopSticks = false;
    assert.equal(await tickOf(u, fx), 'served');
    assert.equal(markOf(u, 'build', 1, 'failed')!.summary.reason, PLAN_REASONS.requestEnded);
  } finally { done(u); }
});

test('final review I-1: a select or report that started and whose request ended with no event or mark is failed once; a batch whose request is done at its start keeps running', async () => {
  for (const phase of ['select', 'report'] as const) {
    const w = newWorld({ phases: [phase] });
    try {
      const fx = effects(w);
      addEvent(w, 'plan', { phase, attempt: 1, mark: 'start', waitingOn: 'runner' });
      w.rows.push({ id: 'r-x', fn: phase === 'select' ? 'F3' : 'F6', params: {}, requestedBy: 'runner', at: iso(w.now), phase, attempt: 1, state: 'refused', reason: 'the runner restarted while serving it', claimedAt: iso(w.now) });
      assert.equal(await tickOf(w, fx), 'served', phase);
      assert.equal(markOf(w, phase, 1, 'failed')!.summary.reason, PLAN_REASONS.requestEnded, phase);
      assert.equal(await tickOf(w, fx), 'none', phase);
      invariants(w);
    } finally { done(w); }
  }
  // batch A at attempt 2: its `plan` request is done at its start (by design), only the start mark: it screens on, never failed
  const b = newWorld({ phases: ['batchA'] });
  try {
    const fx = effects(b);
    addEvent(b, 'plan', { phase: 'batchA', attempt: 1, mark: 'start', waitingOn: 'runner' });
    addEvent(b, 'plan', { phase: 'batchA', attempt: 1, mark: 'failed', waitingOn: 'owner-retry', reason: PLAN_REASONS.poolDiffers });
    b.rows.push({ id: 'r-a2', fn: 'plan', params: { phase: 'batchA', attempt: 2 }, requestedBy: 'u-owner', at: iso(b.now), phase: 'batchA', attempt: 2, state: 'done', reason: null, claimedAt: iso(b.now) });
    addEvent(b, 'plan', { phase: 'batchA', attempt: 2, mark: 'start', waitingOn: 'runner' });
    for (let i = 0; i < 3; i++) assert.equal(await tickOf(b, fx), 'none');
    assert.ok(!markOf(b, 'batchA', 2, 'failed'));
    b.batch.A = { ...DONE, batch: 'A' };
    assert.equal(await tickOf(b, fx), 'served');
    assert.ok(markOf(b, 'batchA', 2, 'done'));
  } finally { done(b); }
});

test('final review M2: a stale f2.lock is removed before the unit starts when no build unit runs on the host; with another unit running it stays', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    const lock = join(paths(w).stepDir, 'f2.lock');
    writeFileSync(lock, '1\n'); // a pid that is alive but no F2 (pid reuse after a power loss)
    w.units[`axion-step${N + 1}-f2-1`] = 'active';
    await tickOf(w, fx); // files build attempt 1
    assert.equal(await tickOf(w, fx), 'none');
    assert.ok(existsSync(lock), 'another unit runs: nothing is touched');
    w.units[`axion-step${N + 1}-f2-1`] = 'inactive';
    assert.equal(await tickOf(w, fx), 'served');
    assert.ok(!existsSync(lock), 'no unit on the host: the lock is stale and removed');
    assert.deepEqual(w.starts, [`axion-step${N}-f2-1`]);
  } finally { done(w); }
});

test('final review (Task 8 minor): a stop or an end whose time does not parse proves no order: the owner\'s stop wins over an ok end', async () => {
  const w = newWorld();
  try {
    const fx = effects(w);
    await tickOf(w, fx); await tickOf(w, fx);
    finishBuild(w, 1);
    w.units[`axion-step${N}-f2-1`] = 'active';
    w.rows.push({ id: 'r-stop', fn: 'stop', params: {}, requestedBy: 'u-owner', at: 'not a time', phase: null, attempt: null, state: 'pending', reason: null, claimedAt: null });
    assert.equal(await tickOf(w, fx), 'served');
    assert.equal(markOf(w, 'build', 1, 'failed')!.summary.reason, PLAN_REASONS.stopped);
    assert.equal(w.rows.find((r) => r.id === 'r-stop')!.state, 'done');
    assert.equal(w.pins, 0);
  } finally { done(w); }
});

test('final review M8 at select: a build pool read that fails for a while (an IO error) waits before the claim; a torn file goes on to select, which refuses it', async () => {
  const w = newWorld({ phases: ['select'] });
  try {
    const fx = effects(w);
    let mode: 'io' | 'torn' = 'io';
    fx.stepPool = async () => {
      if (mode === 'io') throw Object.assign(new Error('the step pool file cannot be read'), { transient: true });
      throw new SyntaxError('not JSON');
    };
    assert.equal(await tickOf(w, fx), 'served'); // files select attempt 1
    for (let i = 0; i < 3; i++) assert.equal(await tickOf(w, fx), 'none');
    assert.deepEqual(w.selects, [], 'nothing ran');
    assert.ok(!markOf(w, 'select', 1, 'start'), 'no attempt spent');
    assert.equal(w.rows.filter((r) => r.phase === 'select' && r.state === 'pending').length, 1, 'the request still waits');
    mode = 'torn';
    assert.equal(await tickOf(w, fx), 'served');
    assert.deepEqual(w.selects, [1], 'an unmarked error is no wait: select runs (and refuses the pool itself)');
    invariants(w);
  } finally { done(w); }
});
