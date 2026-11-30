// Evolution step 4.1 (F5): an unfinished Guard deploy that a host reboot cut off, cleared by the runner itself at startup.
//
// A reboot during `axion-guard deploy` leaves state.json `deploying` (and the Guard's lock file: a SIGTERM ends the Guard without
// its release). Every tick then halts until the owner runs `axion-guard rollback`. At startup only (after the open deploys are
// settled, so the rollback's outcome line is never read as the change's own), the runner runs `axion-guard rollback` itself when,
// and only when, all of these hold:
//   - state.json has `deploying` and its step is before `switch` (lock … drain: the rollback only stops the candidate slot and
//     clears the marker; the live slot and the front are untouched, deploy.ts's rollback table);
//   - the Guard's lock file exists, holds a pid and a boot id, and that boot id is not this boot's (both non-empty): the deploy
//     ran during another boot. A deploy writes `deploying` only under the lock, and any Guard that took the lock during this boot
//     would have rewritten (and on release removed) the file, so its boot id proves no Guard has run since that boot;
//   - its pid is not a live process (the brief's rule; after a reboot the pid may belong to an unrelated process, which keeps the
//     halt: fail closed).
// Anything else (switch or later, no lock file, no boot id, this boot, a live pid, an unreadable file) keeps today's halt: the
// owner decides. The command is argv only (`axion-guard rollback`); its success is state.json without `deploying` afterwards. A
// `recover` line records every rollback the runner ran. Never throws.

import { STEPS } from '../guard/state.ts';
import { redactSecrets } from './gates.ts';
import type { RunnerEffects } from './loop.ts';

/** the Guard lock file as found (effects.ts guardLock); pid null = no pid in it, a boot id '' = none written / unknown */
export type GuardLockInfo = { pid: number | null; lockBoot: string; currentBoot: string; alive: boolean };
/** state.json's `deploying` */
export type GuardDeploying = { sha: string; step: string; startedAt: string };

const SWITCH = STEPS.indexOf('switch');
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** whether the runner may run `axion-guard rollback` for this unfinished deploy (null lock = no lock file) */
export function rebootVerdict(dep: GuardDeploying, lock: GuardLockInfo | null): { ok: true } | { ok: false; why: string } {
  const i = (STEPS as readonly string[]).indexOf(dep.step);
  if (i < 0) return { ok: false, why: `its step ${JSON.stringify(dep.step.slice(0, 40))} is not a deploy step` };
  if (i >= SWITCH) return { ok: false, why: `it reached step ${dep.step} (at or after the switch, the front may have moved)` };
  if (lock === null) return { ok: false, why: 'the Guard\'s lock file is gone, so nothing shows the deploy ran during another boot' };
  if (lock.pid === null) return { ok: false, why: 'the Guard\'s lock file holds no pid' };
  if (lock.lockBoot === '' || lock.currentBoot === '') return { ok: false, why: 'the boot ids cannot be compared (none in the lock file, or none for this boot)' };
  if (lock.lockBoot === lock.currentBoot) return { ok: false, why: `the Guard's lock (pid ${lock.pid}) was taken during this boot` };
  if (lock.alive) return { ok: false, why: `the lock's pid ${lock.pid} is a live process now` };
  return { ok: true };
}

/** F5: at runner startup, clear an unfinished Guard deploy a host reboot left (see the header); otherwise leave it for the owner */
export async function recoverRebootDeploy(fx: RunnerEffects): Promise<'rolled_back' | 'left' | 'none' | 'error'> {
  let dep: GuardDeploying | null;
  try { dep = await fx.guardDeployState(); } catch (e) {
    fx.log(`startup: state.json cannot be read (${msg(e).slice(0, 200)}); an unfinished deploy is left for the owner`);
    return 'left';
  }
  if (dep === null) return 'none';
  const what = `the Guard's unfinished deploy of ${dep.sha.slice(0, 12)} (step ${dep.step}, started ${dep.startedAt.slice(0, 40)})`;
  let lock: GuardLockInfo | null;
  try { lock = await fx.guardLock(); } catch (e) {
    fx.log(`startup: ${what} is left for the owner: the Guard's lock file cannot be read (${msg(e).slice(0, 200)})`);
    return 'left';
  }
  const v = rebootVerdict(dep, lock);
  if (!v.ok) {
    fx.log(`startup: ${what} is left for the owner (axion-guard status; axion-guard rollback if no Guard runs): ${v.why}`);
    return 'left';
  }
  if (fx.stopping()) return 'left';
  fx.log(`startup: ${what} was cut off by a host reboot (its lock is from boot ${lock!.lockBoot.slice(0, 36)}); running axion-guard rollback`);
  const secrets = await fx.secrets().catch(() => [] as string[]);
  const red = (s: string) => (secrets.length ? redactSecrets(s, secrets) : '(details withheld: no secrets to redact them with)');
  let r: { code: number; text: string };
  try { r = await fx.guardRollback(); } catch (e) { r = { code: 1, text: `axion-guard rollback could not be run: ${msg(e)}` }; }
  let after: GuardDeploying | null | 'unreadable';
  try { after = await fx.guardDeployState(); } catch { after = 'unreadable'; }
  const ok = r.code === 0 && after === null;
  const reason = red(ok ? `host reboot: axion-guard rollback cleared the unfinished deploy (${r.text.trim().slice(0, 200)})`
    : `host reboot: axion-guard rollback exited ${r.code}${after === null ? '' : after === 'unreadable' ? ', state.json cannot be read' : `, state.json still shows deploying step ${after.step}`}`
      + ` (${r.text.trim().slice(-200)}); the runner stays halted for the owner`).slice(0, 300);
  await fx.appendHistory({ event: 'recover', guardRollback: true, sha: dep.sha, step: dep.step, outcome: ok ? 'rolled_back' : 'error', reason })
    .catch((e: unknown) => fx.log(`startup: the recover line could not be written (${red(msg(e)).slice(0, 200)})`));
  fx.log(`startup: ${reason}`);
  return ok ? 'rolled_back' : 'error';
}
