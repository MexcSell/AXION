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

import { gates } from './gates.ts';
import type { GateResult } from './gates.ts';
import { areasOf } from './churn.ts';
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

/** per runner (never a module global, as syncState): the request keys already skipped or filed, so each gets one note */
const seen = new WeakMap<RunnerEffects, Set<string>>();

async function note(fx: RunnerEffects, reason: string): Promise<void> {
  fx.log(reason);
  await fx.appendHistory({ event: 'note', reason: reason.slice(0, 300) }).catch((e) => fx.log(`history note failed: ${msg(e).slice(0, 200)}`));
}

/**
 * F16/F17/M10: one revert request filed per tick (the caller checked the pauses). Never throws: a failure is surfaced once
 * (log and `note`) and the request is not tried again by this process (a runner restart tries it again).
 */
export async function fileRevertRequest(fx: RunnerEffects, cfg: CliConfig): Promise<{ id: string } | null> {
  let done = seen.get(fx);
  if (!done) { done = new Set(); seen.set(fx, done); }
  for (const r of cfg.revertRequests.slice(0, 5)) {
    const key = validRequest(r) ? `${r.mission}:${r.commit}` : `bad:${JSON.stringify(r).slice(0, 200)}`;
    if (done.has(key)) continue;
    done.add(key);
    if (!validRequest(r)) {
      await note(fx, `revert request skipped: not a valid request (mission M-<n>, a 40-hex commit, a user id): ${JSON.stringify(r).slice(0, 160)}`);
      continue;
    }
    const wl = await fx.wentLive(r.mission).catch(() => null);
    if (wl !== r.commit) {
      await note(fx, `revert request skipped: ${short(r.commit)} of ${r.mission} is not the change this runner made live for that mission (went-live record: ${wl ? short(wl) : 'none'})`);
      continue;
    }
    try {
      const res = await fx.missions.fileRevert(r);
      if ('id' in res) {
        await note(fx, `revert request filed: ${res.id} undoes ${short(r.commit)} of ${r.mission} (thumbs-down by ${r.by})`);
        return res;
      }
      await note(fx, `revert request of ${short(r.commit)} (${r.mission}): a revert was already filed (${res.exists})`);
    } catch (e) {
      // staffing_unfinished: the mission exists but its staffing did not finish, so `next` never claims it (the owner must
      // look at it); any other failure is surfaced the same way. Either is noted once, never retried in a loop.
      await note(fx, `revert request of ${short(r.commit)} (${r.mission}) could not be filed: ${msg(e).slice(0, 200)}`);
    }
    return null;
  }
  return null;
}

/** the `reverted` churn entry of a revert that went live (runChange, approve, settle): once per commit; a failure is logged */
export async function recordReverted(fx: RunnerEffects, r: RevertOf | undefined): Promise<void> {
  if (!r || typeof r !== 'object' || typeof r.mission !== 'string' || !MISSION_RE.test(r.mission) || typeof r.commit !== 'string' || !SHA_RE.test(r.commit)) return;
  try {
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
