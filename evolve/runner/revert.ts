// Evolution step 3 (S5, C4): a thumbs-down on a live change becomes a revert change. Pure: every effect comes in through
// RunnerEffects (effects.ts builds the revert in the bare repo.git with `git merge-tree` + `commit-tree`, never a worktree,
// never `git revert`, never `axion-guard revert`, which only steps back one commit at the tip).
//
// The tick (loop.ts) files at most one request per tick, after the pause checks (never while Settings › Evolution is paused,
// F17), before `next` (reverts are claimed first): the first VALID entry of `config.revertRequests` (M10: mission M-<n>,
// a 40-hex commit, a user id that cannot pass as an option, and the commit is this runner's went-live record of that mission).
// An invalid or refused entry is skipped for the rest of the process with one `note` line; it never starves the entries after
// it. A filing that fails (staffing_unfinished included) is surfaced once and never retried in a loop.
//
// The change (runChange, loop.ts, one attempt, no engineer, no reviewer): prepareRevert decides noop / failed / ready:
//   the went-live record must name the commit (live slots run agent-written code and can write the DB: the host record
//   decides) → not an ancestor of live, or already `reverted` in churn ⇒ noop → revertCommit: noop ⇒ noop; conflict ⇒ failed
//   with the files; refused ⇒ failed → the diff gates (a secret ⇒ failed) → ready. Then typecheck → Guard as any change; a
//   protected path or a flag is held for the owner (R34). The deploy and held lines carry `revertOf`, so whoever sees the
//   revert go live (runChange, approve, settle) writes the `reverted` churn entry (recordReverted, once per commit).

import { gates, redactSecrets } from './gates.ts';
import type { GateResult } from './gates.ts';
import { areasOf, blockedPatch } from './churn.ts';
import { AGENTS } from './config.ts';
import type { Mission } from './prompts.ts';
import type { CliConfig, Diff, EvolvePatch, FinishEvolve, HistoryEntry, ProgressBody, RunnerEffects } from './loop.ts';

const SHA_RE = /^[0-9a-f]{40}$/;
const MISSION_RE = /^M-\d{1,9}$/;
/** a user id as the CLI's `--by` (users.id, e.g. u-xxxxxx): never starts with `-` (it is an argv value), at most 120 */
const BY_RE = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,119}$/;
const short = (sha: string) => sha.slice(0, 12);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type RevertRequest = CliConfig['revertRequests'][number];
/** what a revert's deploy and held lines carry: the reverted change, its own patch id (on its parent) and its areas */
export type RevertOf = NonNullable<HistoryEntry['revertOf']>;

/** M10: a revert request the runner may hand to `file --origin revert` (shape only; the went-live record is checked too) */
export function validRequest(r: unknown): r is RevertRequest {
  if (!r || typeof r !== 'object') return false;
  const o = r as Record<string, unknown>;
  return typeof o.mission === 'string' && MISSION_RE.test(o.mission) && typeof o.commit === 'string' && SHA_RE.test(o.commit)
    && typeof o.by === 'string' && BY_RE.test(o.by);
}

/** per runner (never a module global, as syncState): the request keys parked (skipped, filed, given up) and the failed tries */
const seen = new WeakMap<RunnerEffects, { parked: Set<string>; tries: Map<string, number> }>();
/** a failing filing (a CLI or docker error, a refusal) is tried at most this often per process, then parked until a restart */
export const REVERT_FILE_TRIES = 3;

async function note(fx: RunnerEffects, reason: string): Promise<void> {
  fx.log(reason);
  await fx.appendHistory({ event: 'note', reason: reason.slice(0, 300) }).catch((e) => fx.log(`history note failed: ${msg(e).slice(0, 200)}`));
}

/** what is wrong with a request (its raw values are DB data: never copied into a note, only named) */
function badFields(r: unknown): string {
  const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
  const bad = [
    ...(typeof o.mission === 'string' && MISSION_RE.test(o.mission) ? [] : ['mission (M-<n>)']),
    ...(typeof o.commit === 'string' && SHA_RE.test(o.commit) ? [] : ['commit (40 hex)']),
    ...(typeof o.by === 'string' && BY_RE.test(o.by) ? [] : ['by (a user id)']),
  ];
  const of = typeof o.mission === 'string' && MISSION_RE.test(o.mission) ? ` of ${o.mission}` : '';
  return `${bad.join(', ')}${of}`;
}

/**
 * F16/F17/M10: one revert request filed per tick (the caller checked the pauses). Never throws. An invalid request, one that
 * is not this runner's went-live record, a filed one or one that already has a revert is parked for the process with one
 * note. A failing filing is noted once and tried again at later ticks, at most REVERT_FILE_TRIES times, then parked (a
 * runner restart tries it again); staffing_unfinished is parked at once (the mission exists; `next` never claims it).
 */
export async function fileRevertRequest(fx: RunnerEffects, cfg: CliConfig): Promise<{ id: string } | null> {
  let st = seen.get(fx);
  if (!st) { st = { parked: new Set(), tries: new Map() }; seen.set(fx, st); }
  for (const r of cfg.revertRequests.slice(0, 5)) {
    const key = validRequest(r) ? `${r.mission}:${r.commit}` : `bad:${JSON.stringify(r).slice(0, 200)}`;
    if (st.parked.has(key)) continue;
    if (!validRequest(r)) {
      st.parked.add(key);
      await note(fx, `revert request skipped: not a valid request (bad ${badFields(r)})`);
      continue;
    }
    // S3-R11: a record that cannot be read skips the request for this tick only (not parked, no note); only a read that finds
    // another commit or none parks it
    let wl: string | null;
    try { wl = await fx.wentLive(r.mission); } catch (e) {
      fx.log(`revert request of ${short(r.commit)} (${r.mission}): the went-live record cannot be read (${msg(e).slice(0, 120)}); tried again at the next tick`);
      continue;
    }
    if (wl !== r.commit) {
      st.parked.add(key);
      await note(fx, `revert request skipped: ${short(r.commit)} of ${r.mission} is not the change this runner made live for that mission (went-live record: ${wl ? short(wl) : 'none'})`);
      continue;
    }
    try {
      const res = await fx.missions.fileRevert(r);
      st.parked.add(key);
      if ('id' in res) {
        await note(fx, `revert request filed: ${res.id} undoes ${short(r.commit)} of ${r.mission} (an owner's thumbs-down)`);
        return res;
      }
      await note(fx, `revert request of ${short(r.commit)} (${r.mission}): a revert was already filed (${res.exists})`);
    } catch (e) {
      const n = (st.tries.get(key) ?? 0) + 1;
      st.tries.set(key, n);
      const text = msg(e);
      const staffing = /staffing_unfinished/.test(text);
      const last = staffing || n >= REVERT_FILE_TRIES;
      if (last) st.parked.add(key);
      // the CLI's answer is redacted like every other runner text; without the secrets nothing of it is shown
      const secrets = await fx.secrets().catch(() => [] as string[]);
      const why = secrets.length ? redactSecrets(text, secrets).slice(0, 200) : '(details withheld: the secrets cannot be read)';
      // staffing_unfinished: the mission exists but its staffing did not finish, so `next` never claims it (the owner must look
      // at it). Noted once (the first failure), never retried in a loop.
      if (n === 1) await note(fx, `revert request of ${short(r.commit)} (${r.mission}) could not be filed${last ? '' : ` (tried again at the next ticks, at most ${REVERT_FILE_TRIES} times)`}: ${why}`);
      else if (last) fx.log(`revert request of ${short(r.commit)} (${r.mission}): filing failed ${n} times; parked until the runner restarts`);
    }
    return null;
  }
  return null;
}

/**
 * Step 6 (S6-R10, F1; controller ruling C1): is the reverted commit an outcome demo (`once --inject-slowdown | --inject-chat-break`)? Its
 * runner-history lines carry injectKind 'outcome' (the claim line has no commit), or outcomes.jsonl's record of the commit carries `demo`
 * (it outlives the history trim). A source that cannot be read is skipped: at worst a demo's churn entry is written, never a real one lost.
 */
export async function isOutcomeDemo(fx: RunnerEffects, mission: string, commit: string): Promise<boolean> {
  try {
    if ((await fx.readHistory()).some((e) => e.mission === mission && e.injectKind === 'outcome' && (e.commit === undefined || e.commit === commit))) return true;
  } catch { /* the outcome records below */ }
  try {
    if ((await fx.readOutcomes()).some((x) => x.kind === 'change' && x.commit === commit && x.demo !== undefined)) return true;
  } catch { /* neither can be read: not known as a demo */ }
  return false;
}

/**
 * the `reverted` churn entry of a revert that went live (runChange, approve, settle): once per commit; a failure is logged. Never for an
 * outcome demo's revert: a demo is injected and stays out of every evidence and limit (S6-R10), so two demo reverts never block an area
 */
export async function recordReverted(fx: RunnerEffects, r: RevertOf | undefined): Promise<void> {
  if (!r || typeof r !== 'object' || typeof r.mission !== 'string' || !MISSION_RE.test(r.mission) || typeof r.commit !== 'string' || !SHA_RE.test(r.commit)) return;
  try {
    if (await isOutcomeDemo(fx, r.mission, r.commit)) { fx.log(`the revert of ${short(r.commit)} (${r.mission}) undid an outcome demo: no churn entry (S6-R10)`); return; }
    if ((await fx.readChurn()).some((x) => x.kind === 'reverted' && x.commit === r.commit)) return;
    // an empty patch id is kept (patch-id failed): the area count and the "already reverted" check need the entry anyway
    const areas = Array.isArray(r.areas) ? r.areas.filter((a) => typeof a === 'string') : [];
    await fx.appendChurn({ kind: 'reverted', mission: r.mission, commit: r.commit, patchId: typeof r.patchId === 'string' ? r.patchId : '', areas });
  } catch (e) {
    fx.log(`reverted churn entry for ${r.mission} (${short(r.commit)}) not written: ${msg(e).slice(0, 200)}`);
  }
}

export type RevertReady = {
  kind: 'ready'; changeDir: string; base: string; sha: string; message: string; d: Diff; g: GateResult;
  /** the revert's own patch id ('' when patch-id failed) and areas (the deploy line's tags) */
  patchId: string; areas: string[]; revertOf: RevertOf;
};
export type RevertEnd = { kind: 'end'; outcome: 'noop' | 'failed'; text: string; evolve: FinishEvolve };

/** the commit message body (effects.ts puts `Revert "<target subject>"` and a blank line before it) */
export const revertMessage = (commit: string, mission: string) => `This reverts commit ${commit} (owner thumbs-down on ${mission}).\n`;

/**
 * A claimed revert mission up to the typecheck: the went-live check, the noop checks, the revert commit, the diff gates and the
 * patch ids. `say` is the change's writer (a refusal throws Gone into runChange). Never imports objects (F14: commit-tree
 * already wrote into repo.git; the empty change directory has no scratch objects).
 */
export async function prepareRevert(fx: RunnerEffects, m: Mission, o: {
  secrets: string[];
  say: (by: string, text: string, evolve: EvolvePatch, clear?: ProgressBody['clear']) => Promise<void>;
  clear: ProgressBody['clear'];
}): Promise<RevertReady | RevertEnd> {
  const r = m.revertOf;
  const failed = (text: string, evolve: FinishEvolve = {}): RevertEnd => ({ kind: 'end', outcome: 'failed', text, evolve: { ...evolve, state: 'failed' } });
  const noop = (text: string, evolve: FinishEvolve = {}): RevertEnd => ({ kind: 'end', outcome: 'noop', text, evolve });
  // 1. the host record decides (live slots run agent-written code and can write the DB)
  const wl = r && SHA_RE.test(r.commit) && MISSION_RE.test(r.mission) ? await fx.wentLive(r.mission) : null;
  if (!r || wl === null || wl !== r.commit) {
    return failed(`The revert was refused: ${r ? `${short(r.commit)} of ${r.mission}` : 'its target'} is not a change this runner made live (its went-live record: ${wl ? short(wl) : 'none'}). Nothing was deployed.`);
  }
  const live = await fx.liveSha();
  await o.say(AGENTS.gm, `The GM reverts ${short(r.commit)} of ${r.mission} on evolve/main ${short(live)}: the runner builds the revert with git (no engineer, no reviewer, one attempt), then the typecheck and the Guard.`,
    { state: 'working', attempt: 1, base: live }, o.clear);
  // 2. already gone: no longer in the live history, or reverted before (the target stays an ancestor of its own revert)
  const churn = await fx.readChurn().catch(() => []);
  const before = churn.find((e) => e.kind === 'reverted' && e.commit === r.commit);
  if (before) return noop(`Nothing to revert: ${short(r.commit)} of ${r.mission} was already reverted (by ${before.mission === r.mission ? 'an earlier revert' : before.mission}). Nothing was deployed.`, { base: live });
  if (!(await fx.isAncestor(r.commit, live))) return noop(`Nothing to revert: ${short(r.commit)} of ${r.mission} is not in the live code (evolve/main ${short(live)} does not contain it). Nothing was deployed.`, { base: live });
  // 3. the revert commit on top of live (merge-tree in the bare repo.git)
  const message = revertMessage(r.commit, r.mission);
  const rv = await fx.revertCommit({ id: m.id, target: r.commit, live, message });
  if (rv.kind === 'noop') return noop(`Nothing to revert: ${rv.why}. Nothing was deployed.`, { base: live });
  if (rv.kind === 'conflict') {
    const files = rv.files.slice(0, 40).join(', ') + (rv.files.length > 40 ? `, … (${rv.files.length} files)` : '');
    return failed(`The revert conflicts with later changes in: ${files}. Nothing was deployed.`, { base: live });
  }
  if (rv.kind === 'refused') return failed(`The revert was refused: ${rv.why}. Nothing was deployed.`, { base: live });
  // 4. the same diff gates as any change (the whole diff on live)
  const d = await fx.diff(rv.changeDir, live, rv.sha);
  const g = gates({ diff: d.text, files: d.files, secrets: o.secrets, report: '', message });
  if (g.secretHits.length > 0) {
    fx.log(`${m.id}: secret gate hit on the revert (${g.secretHits.length}); nothing deployed`);
    return failed('The revert was refused before anything was pushed: its diff contains a secret value, a credential marker or a binary file. Nothing from it is shown.');
  }
  let patchId = '';
  try { patchId = await fx.patchId(d.text); } catch (e) { fx.log(`${m.id}: git patch-id of the revert failed (${msg(e).slice(0, 120)})`); }
  // S3: a diff the Guard already refused or rolled back (or a reverted one) is never deployed again, a revert's included
  const same = blockedPatch(churn, patchId);
  if (same) {
    return failed(`The revert is identical (git patch-id) to the ${same.kind} change ${short(same.commit)} of ${same.mission}; nothing deployed.`, { base: live });
  }
  const areas = areasOf(d.files);
  // the reverted change's own patch id and areas (its diff on its parent): what the `reverted` churn entry records
  let target: { patchId: string; areas: string[] } = { patchId: '', areas };
  try {
    const td = await fx.diff(rv.changeDir, rv.parent, r.commit);
    target = { patchId: await fx.patchId(td.text).catch(() => ''), areas: areasOf(td.files) };
  } catch (e) {
    fx.log(`${m.id}: the diff of ${short(r.commit)} on its parent failed (${msg(e).slice(0, 120)}); the reverted entry uses the revert's areas`);
  }
  return { kind: 'ready', changeDir: rv.changeDir, base: live, sha: rv.sha, message, d, g, patchId, areas,
    revertOf: { mission: r.mission, commit: r.commit, patchId: target.patchId, areas: target.areas } };
}
