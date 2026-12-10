// axion-evolve: the runner's command line (evolution step 2). Installed as /usr/local/bin/axion-evolve (evolve/bin/axion-evolve),
// running the Guard's own installed copy under <root>/guard; agents never write there.
//
//   axion-evolve run                      the service (axion-evolve.service): startup (sweep, reconcile, recover), then poll every 30 s
//   axion-evolve once [--inject-failure]  startup and at most one change, then exit; --inject-failure (Claude Code's exit demo
//                                         only) adds the failure commit the Guard's watch must roll back. Never from `run`.
//   axion-evolve once --inject-vacuous    step 4 (P11): adds a vacuous browser check after the engineer; the proof check must
//                                         refuse it (the change ends failed, never held or deployed). Never from `run`.
//   axion-evolve once --inject-defect     step 5 (S5-R10, P7): removes a line of the engineer's product code (one attempt); the
//                                         attacker must find it; the change ends failed right after the attack (found: defect, else
//                                         missed), never held or deployed. Refused while the Attacker is off. Never from `run`.
//   axion-evolve approve <mission> [--wait <min>]   deploy the change held for the owner (Claude Code / the owner only); waits for the runner lock (S11-R2)
//   axion-evolve status                   PAUSED, the quota pause, locks, the limits in force, day count, rollback streak,
//                                         blocked areas, the last history lines
//   axion-evolve pause [reason…]          write PAUSED (a running change stops at its next step, `failed`); reason ≤ 200
//   axion-evolve pause --settings [reason…]  the Settings › Evolution pause from the host (the mission CLI's settings-pause, the
//                                         reason on stdin, as the first approved administrator); PAUSED is not touched
//   axion-evolve resume                   remove PAUSED and QUOTA-PAUSE.json (also ends a rollback streak)
//   axion-evolve resume --settings        lift the Settings › Evolution pause (settings-resume); PAUSED is not touched
//   axion-evolve sweep                    remove the Workshop and typecheck containers (the unit's ExecStopPost); skipped while
//                                         a live runner holds runner.lock; never touches the Guard
//   axion-evolve file --owner <name> --text <text>   file an owner request (an `improve` mission of that administrator,
//                                         staffed to the end) through the mission CLI in the live image; prints its id (M6).
//                                         The text is not secret (argv is fine), at most 20000 characters
//   axion-evolve ideas --dry-run          step 3 (C7): one GM idea round (signals → idea call → pick → judge) under runner.lock,
//                                         ignoring ideas on/off and the cadence; prints one JSON line {signalsBytes, ideas, dropped,
//                                         picked, judged, wouldFile}; writes nothing (no history, pause, quota pause or mission)
//   axion-evolve ideas --on | --off       step 3 (G3): Settings › Evolution ideas on/off from the host (the mission CLI's
//                                         settings-set, as the first approved administrator); prints the stored settings
//   axion-evolve strategy status          step 4 (Task 3): the active strategy in the DB (its version and both guidance slots,
//                                         redacted) and what the runner would use; reads only, writes nothing (no seed)
//   axion-evolve strategy propose --dry-run   step 4 (Task 6): one GM strategy proposal and its screen under runner.lock,
//                                         ignoring the switch, the day cap and the cooling-off; prints one JSON line {evidenceSha256,
//                                         evidenceBytes, removedPaths, missions, decisions, candidate, screen, outcome}; writes
//                                         nothing (no candidate, history line, bench run or quota pause)
//   axion-evolve strategy rollback <v>    step 4 (Task 6, S4-R17): make version v active again (only one that was active before:
//                                         the seed or a retired one), as the first approved administrator; starts the 24 h
//                                         cooling-off (no promotion). Exit 0 done, 1 refused
//   axion-evolve self-improve --on | --off   step 4 (Task 6): Settings › Evolution self-improvement on/off from the host (the
//                                         mission CLI's settings-set, as the first approved administrator); prints the stored settings
//   axion-evolve self-improve --now       step 7 (Task 4b, §5.7): one self-improvement tick now under runner.lock (the one-off work or the
//                                         cycle, as an idle tick would run it; step 8: or the re-judge of a pool member) when the switch is on; step 9:
//                                         the day's cap refuses only a cycle (a cycle counts toward it; the one-off work and a re-judge never do; 0 = no
//                                         day cap); else prints why. Prints the result as one JSON line. Exit 0 ran,
//                                         1 refused/error/nothing ran (a skipped re-judge too), 4 busy
//   axion-evolve self-improve --clear-courtesy   S7-R22: the owner ends the 24 h quota courtesy now (one runner-history line,
//                                         population/courtesy-cleared); a later usage-limit error starts it again. Exit 0 (prints the reason)
//   axion-evolve population               step 7 (Task 4b), step 8: the bench base, the judge (the sequential rule; the margin M and its A/A
//                                         flips, recorded only), the pool (version, mean x/N over its runs, novelty, joined, a re-judge's
//                                         reason), the re-judge's engineer minutes, the archive count and the last draw; reads only
//   axion-evolve attacker --on | --off    step 5: Settings › Evolution's Attacker on/off from the host (the mission CLI's settings-set,
//                                         as the first approved administrator; only when the live image knows the switch, C6); --on
//                                         also starts the brake's window afresh (D4); prints the stored settings
//   axion-evolve once --inject-slowdown   step 6 (S6-R11): adds a 1.5 s delay to GET /api/v1/missions (lock mode) on top of the engineer's
//   axion-evolve once --inject-chat-break  change, or cuts the company context out of the GM's answers. Both are allowed to go live (no
//                                         alarm); the next plain tick's outcome check measures them and always reverts them. Refused while
//                                         the outcome check is off (chat-break also when today's persona A/B runs are used up). Never from `run`.
//   axion-evolve outcomes --on | --off    step 6: Settings › Evolution's outcome check on/off from the host (settings-set, as the first
//                                         approved administrator; only when the live image knows the switch, C6); --on also starts the
//                                         brake's window afresh; prints the stored settings
//   axion-evolve chat-check --on | --off | --now   step 6: the daily chat check on/off (as above); --now runs it at once under runner.lock
//                                         (whatever the switch and the day), prints its record as one JSON line
//   axion-evolve outcome --now            step 9 (final review I1; golive.sh): the outcome check a tick runs at its start, once, under
//                                         runner.lock, also while PAUSED (measuring is not new work): the newest live change without an
//                                         outcome is measured (or skipped, e.g. with the outcome check off, as the tick would) and its
//                                         revert filed when the check says so. Nothing is claimed, no idea round, no cycle. Refused while
//                                         Settings › Evolution or a quota pause is on, or on an image without the outcome check. Prints one
//                                         JSON line {mission, outcome[, revert]} or {mission: null} (nothing pending). Exit 0 measured or
//                                         nothing pending, 1 refused or not measured (see the log), 4 busy
//   axion-evolve measure <cand> [--base <sha>] [--personas]   step 6 (S6-P14): one `axion-guard measure` under runner.lock; prints the
//                                         verdict as one JSON line, records it `manual` in outcomes.jsonl (it counts toward the persona cap,
//                                         never the brake), never files a revert or writes a mission. The base defaults to the previous live
//                                         commit when <cand> is live; the A/A of S6-R13 is --base <live> = <live>. Exit 0 measured, 1 error
//                                         or refused, 4 busy
//   axion-evolve bench --strategy <v> [--split train|holdout]   step 4 (Task 5): one manual replay-benchmark run of strategy
//                                         version v on one split (default train) under runner.lock (at most 2 per UTC day); it
//                                         stops between tasks when a mission is claimable or a pause is set. Prints one JSON line
//                                         (a holdout run: aggregates only). Exit 0 done, 1 error or refused, 4 busy, 5 stopped
//   axion-evolve step create|freeze|golive|status|run   step 15 (S15-R2, R3, R9): the controller's tool for a step's record; the rest of the line goes
//                                         to steps/command.ts. create --number <n> --title <t> --goal <g> --design <file> (the text passes
//                                         the step scrubber first); freeze --number <n> --rules <file> (the pool and the code pins are
//                                         computed from the installed tree and must match the file); golive --number <n> --git-dir <absolute path>;
//                                         status; run F2|F3|F4|F5|F6 [args...] (a function of the step; each takes its own arguments). Exit 0 done, 1 refused or failed, 2 usage
// run, once and approve: the first SIGTERM/SIGINT stops after the current step and removes the Workshop and typecheck
// containers at once (the Workshop holds TOKEN1; its 30 min wall lives in the runner); a second one exits now. A Guard
// deploy runs detached in its own session and is never signalled.
// Exit codes: 0 live (or a noop revert) / done, 1 the change or approval ended otherwise (or an error), 2 usage, 3 needs the owner's approval,
// 4 busy (the runner lock is held), 5 nothing claimed (idle, paused, halted or the day cap). `once` prints one JSON line.

import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { approve, claimsToday, once, quotaReason, rollbackStreak, runForever } from './loop.ts';
import { ideasDryRun } from './ideas.ts';
import { redactSecrets } from './gates.ts';
import type { RunnerEffects, TickResult } from './loop.ts';
import { makeEffects } from './effects.ts';
import { runnerPaths } from './config.ts';
import { effectiveLimits, limitText, weeklyBudgetMin } from './limits.ts';
import type { DbSettings, Limits } from './limits.ts';
import { blockedAreas } from './churn.ts';
import type { RunnerPaths } from './config.ts';
import { capGuidance, SEED_STRATEGY } from './strategy.ts';
import { benchStopReason, closeLeftoverBenchRuns, parseTaskSet, runBench, TASK_SET_UNUSABLE } from './bench.ts';
import { coolingOff, cyclesPerDay, cyclesToday, proposeDryRun, selfImproveTick } from './selfimprove.ts';
import { COURTESY_CLEARED, COURTESY_CLEARED_REASON } from './oneoff.ts';
import { POPULATION } from './population.ts';
import { SCREENING, screeningState } from './screen.ts';
import { SEQUENTIAL, barText } from './calibrate.ts';
import type { HistoryEntry } from './loop.ts';
import { ATTACKER_OFF, ATTACKER_ON, attackerState } from './attack.ts';
import type { BenchOutcome, BenchSplit } from './bench.ts';
import { chatCheckTick, manualMeasure, outcomeState, outcomeTick, personaRunsLeft } from './outcome-tick.ts';
import type { OutcomeDemo } from './outcome-tick.ts';
import { OUTCOME_LIMITS } from './config.ts';
import { stepCommand } from './steps/command.ts';

export const USAGE = `usage: axion-evolve <command>
  axion-evolve run                      (the service: loop forever, poll 30 s)
  axion-evolve once [--inject-failure]  (one change, then exit; --inject-failure: Claude Code's exit demo only)
  axion-evolve once --inject-vacuous    (one change with a vacuous test the proof check must refuse; a demo only)
  axion-evolve once --inject-defect     (one change with a planted defect the attacker must find; a demo only; needs the Attacker on)
  axion-evolve once --inject-slowdown   (one change with a 1.5 s delay the outcome check must find; goes live, always reverted; needs the outcome check on)
  axion-evolve once --inject-chat-break (one change without the GM's company context; goes live, always reverted; needs the outcome check on and a persona run left today)
  axion-evolve approve <mission> [--wait <minutes>]   (deploy the change held for the owner's approval; waits for the runner lock, default 60, 0 = no wait, at most 240)
  axion-evolve status
  axion-evolve pause [reason…]
  axion-evolve pause --settings [reason…]   (the Settings › Evolution pause, from the host)
  axion-evolve resume
  axion-evolve resume --settings        (lift the Settings › Evolution pause)
  axion-evolve sweep                    (remove the Workshop/typecheck containers; the unit's ExecStopPost)
  axion-evolve file --owner <name> --text <text>   (file an owner request: an improve mission; prints its id)
  axion-evolve ideas --dry-run          (one GM idea round, nothing filed or written; prints one JSON line)
  axion-evolve ideas --on | --off       (Settings › Evolution: the GM's ideas on or off)
  axion-evolve strategy status          (the active strategy: version and guidance; writes nothing)
  axion-evolve strategy propose --dry-run   (one GM strategy proposal and screen; nothing written; prints one JSON line)
  axion-evolve strategy rollback <v>    (make an earlier active version active again; 24 h without promotion)
  axion-evolve self-improve --on | --off   (Settings › Evolution: the self-improvement cycle on or off)
  axion-evolve self-improve --now       (one self-improvement tick now; the day's cap refuses only a cycle; prints one JSON line)
  axion-evolve self-improve --clear-courtesy   (end the 24 h wait after a usage-limit error now; a new error starts it again)
  axion-evolve population               (the bench base, the judge, the pool with each member's mean over its runs, the re-judge minutes, the archive count and the last draw)
  axion-evolve attacker --on | --off    (Settings › Evolution: the Attacker on or off)
  axion-evolve outcomes --on | --off    (Settings › Evolution: the outcome check on or off)
  axion-evolve chat-check --on | --off | --now   (Settings › Evolution: the daily chat check on or off; --now runs it at once)
  axion-evolve outcome --now            (the outcome check of the newest live change now, also while paused; claims nothing; prints one JSON line)
  axion-evolve measure <cand> [--base <sha>] [--personas]   (one outcome measurement; prints the verdict; never reverts)
  axion-evolve bench --strategy <v> [--split train|holdout]   (one manual replay-benchmark run; at most 2 per UTC day)
  axion-evolve step create --number <n> --title <t> --goal <g> --design <file>   (step 15: a step's draft; the text is scrubbed first)
  axion-evolve step freeze --number <n> --rules <file>   (step 15: freeze the rules with the pool and the code pins computed here)
  axion-evolve step golive --number <n> --git-dir <absolute path>   (step 15: record the controller's git dir; the incoming ref is evolve-step<n>)
  axion-evolve step close --number <n> --outcome closed|abandoned   (step 15: end a step; the next step then governs)
  axion-evolve step status | step run F2|F3|F4|F5|F6 [args...]   (step 15: the current step; run a function of it)
exit codes: 0 live/noop/done, 1 failed/refused/error, 2 usage, 3 needs the owner's approval, 4 busy, 5 nothing claimed (bench: stopped)`;

export type Command =
  | { cmd: 'help' } | { cmd: 'run' } | { cmd: 'once'; inject: boolean; vacuous?: true; defect?: true; outcomeDemo?: OutcomeDemo } | { cmd: 'approve'; mission: string; waitMin?: number }
  | { cmd: 'status' } | { cmd: 'pause'; reason: string; settings?: true } | { cmd: 'resume'; settings?: true } | { cmd: 'sweep' }
  | { cmd: 'file'; owner: string; text: string } | { cmd: 'ideas'; mode: 'dry-run' | 'on' | 'off' }
  | { cmd: 'strategy'; action: 'status' } | { cmd: 'strategy'; action: 'propose' } | { cmd: 'strategy'; action: 'rollback'; version: number }
  | { cmd: 'self-improve'; on: boolean } | { cmd: 'self-improve'; now: true } | { cmd: 'self-improve'; clearCourtesy: true } | { cmd: 'population' }
  | { cmd: 'attacker'; on: boolean }
  | { cmd: 'outcomes'; on: boolean } | { cmd: 'chat-check'; mode: 'on' | 'off' | 'now' } | { cmd: 'outcome'; now: true }
  | { cmd: 'measure'; cand: string; base?: string; personas: boolean }
  | { cmd: 'bench'; strategy: number; split: BenchSplit }
  | { cmd: 'step'; argv: string[] };

/** D9: the one pause-reason cap (EVOLVE_PAUSE_REASON_MAX) */
export const PAUSE_REASON_MAX = 200;
/** M6: the mission CLI's own cap (server CAPS.missionText) */
export const FILE_TEXT_MAX = 20_000;
const OWNER_RE = /^[^\s\-\p{Cc}][^\p{Cc}]{0,63}$/u;

/** S11-R2: `approve --wait <minutes>`: the default and the most */
export const APPROVE_WAIT_DEFAULT_MIN = 60;
export const APPROVE_WAIT_MAX_MIN = 240;

export class UsageError extends Error {}

export function parseArgs(argv: string[]): Command {
  const [cmd, ...rest] = argv;
  const none = () => { if (rest.length) throw new UsageError(`${cmd} takes no arguments`); };
  switch (cmd) {
    case undefined: case 'help': case '--help': case '-h': return { cmd: 'help' };
    // the service never injects: `run --inject-failure` is a usage error like any other argument
    case 'run': none(); return { cmd: 'run' };
    case 'once':
      if (rest.length > 1 || (rest.length === 1 && !['--inject-failure', '--inject-vacuous', '--inject-defect', '--inject-slowdown', '--inject-chat-break'].includes(rest[0]))) {
        throw new UsageError('once takes only --inject-failure, --inject-vacuous, --inject-defect, --inject-slowdown or --inject-chat-break');
      }
      if (rest[0] === '--inject-vacuous') return { cmd: 'once', inject: false, vacuous: true };
      if (rest[0] === '--inject-defect') return { cmd: 'once', inject: false, defect: true };
      if (rest[0] === '--inject-slowdown') return { cmd: 'once', inject: false, outcomeDemo: 'slowdown' };
      if (rest[0] === '--inject-chat-break') return { cmd: 'once', inject: false, outcomeDemo: 'chat-break' };
      return { cmd: 'once', inject: rest[0] === '--inject-failure' };
    case 'approve': {
      // S11-R2: `approve <mission> [--wait <minutes>]`, 0..240 whole minutes (the CLI's default is APPROVE_WAIT_DEFAULT_MIN)
      const i = rest.indexOf('--wait');
      const ids = i < 0 ? rest : rest.filter((_, k) => k !== i && k !== i + 1);
      if (ids.length !== 1 || ids[0].startsWith('--') || (i >= 0 && rest.indexOf('--wait', i + 1) >= 0)) throw new UsageError('approve takes one mission id and optionally --wait <minutes>');
      if (i < 0) return { cmd: 'approve', mission: ids[0] };
      const w = rest[i + 1];
      if (w === undefined || !/^\d{1,3}$/.test(w) || Number(w) > APPROVE_WAIT_MAX_MIN) throw new UsageError(`approve: --wait takes whole minutes, 0 to ${APPROVE_WAIT_MAX_MIN}`);
      return { cmd: 'approve', mission: ids[0], waitMin: Number(w) };
    }
    case 'status': none(); return { cmd: 'status' };
    case 'pause': {
      const settings = rest[0] === '--settings';
      const reason = (settings ? rest.slice(1) : rest).join(' ').replace(/\s+/g, ' ').trim().slice(0, PAUSE_REASON_MAX);
      return settings ? { cmd: 'pause', reason, settings: true } : { cmd: 'pause', reason };
    }
    case 'resume':
      if (rest.length === 1 && rest[0] === '--settings') return { cmd: 'resume', settings: true };
      none(); return { cmd: 'resume' };
    case 'sweep': none(); return { cmd: 'sweep' };
    case 'file': {
      const o: Record<string, string> = {};
      for (let i = 0; i < rest.length; i += 2) {
        const k = rest[i];
        if ((k !== '--owner' && k !== '--text') || rest[i + 1] === undefined || k.slice(2) in o) throw new UsageError('file takes --owner <name> --text <text>, each once');
        o[k.slice(2)] = rest[i + 1];
      }
      if (o.owner === undefined || o.text === undefined) throw new UsageError('file takes --owner <name> --text <text>');
      if (!OWNER_RE.test(o.owner)) throw new UsageError('file: --owner must be a user name (1-64 characters, no control characters, not starting with - or a space)');
      if (o.text.trim() === '') throw new UsageError('file: --text is empty');
      if (o.text.length > FILE_TEXT_MAX) throw new UsageError(`file: --text is longer than ${FILE_TEXT_MAX} characters`);
      if (o.text.includes('\u0000')) throw new UsageError('file: --text contains a NUL character');
      return { cmd: 'file', owner: o.owner, text: o.text };
    }
    case 'ideas': {
      const modes = { '--dry-run': 'dry-run', '--on': 'on', '--off': 'off' } as const;
      if (rest.length !== 1 || !Object.hasOwn(modes, rest[0])) throw new UsageError('ideas takes exactly one of --dry-run, --on, --off');
      return { cmd: 'ideas', mode: modes[rest[0] as keyof typeof modes] };
    }
    case 'strategy':
      if (rest.length === 1 && rest[0] === 'status') return { cmd: 'strategy', action: 'status' };
      if (rest.length === 2 && rest[0] === 'propose' && rest[1] === '--dry-run') return { cmd: 'strategy', action: 'propose' };
      if (rest.length === 2 && rest[0] === 'rollback') {
        if (!/^[1-9]\d{0,8}$/.test(rest[1])) throw new UsageError('strategy rollback: the version is a number (1, 2, …)');
        return { cmd: 'strategy', action: 'rollback', version: Number(rest[1]) };
      }
      throw new UsageError('strategy takes status, propose --dry-run or rollback <version>');
    case 'self-improve':
      if (rest.length === 1 && rest[0] === '--now') return { cmd: 'self-improve', now: true };
      if (rest.length === 1 && rest[0] === '--clear-courtesy') return { cmd: 'self-improve', clearCourtesy: true };
      if (rest.length !== 1 || (rest[0] !== '--on' && rest[0] !== '--off')) throw new UsageError('self-improve takes exactly one of --on, --off, --now, --clear-courtesy');
      return { cmd: 'self-improve', on: rest[0] === '--on' };
    case 'population': none(); return { cmd: 'population' };
    case 'attacker':
      if (rest.length !== 1 || (rest[0] !== '--on' && rest[0] !== '--off')) throw new UsageError('attacker takes exactly one of --on, --off');
      return { cmd: 'attacker', on: rest[0] === '--on' };
    case 'outcomes':
      if (rest.length !== 1 || (rest[0] !== '--on' && rest[0] !== '--off')) throw new UsageError('outcomes takes exactly one of --on, --off');
      return { cmd: 'outcomes', on: rest[0] === '--on' };
    case 'outcome':
      if (rest.length !== 1 || rest[0] !== '--now') throw new UsageError('outcome takes exactly --now');
      return { cmd: 'outcome', now: true };
    case 'chat-check': {
      const modes = { '--on': 'on', '--off': 'off', '--now': 'now' } as const;
      if (rest.length !== 1 || !Object.hasOwn(modes, rest[0])) throw new UsageError('chat-check takes exactly one of --on, --off, --now');
      return { cmd: 'chat-check', mode: modes[rest[0] as keyof typeof modes] };
    }
    case 'measure': {
      // S6-P14: only full lower-case shas reach the Guard's argv (never a ref, an option or a revision expression)
      const SHA = /^[0-9a-f]{40}$/;
      const [cand, ...flags] = rest;
      if (cand === undefined || !SHA.test(cand)) throw new UsageError('measure takes the candidate commit (40 lower-case hex) first');
      let base: string | undefined;
      let personas = false;
      for (let i = 0; i < flags.length; i++) {
        if (flags[i] === '--personas' && !personas) { personas = true; continue; }
        if (flags[i] === '--base' && base === undefined && flags[i + 1] !== undefined && SHA.test(flags[i + 1])) { base = flags[++i]; continue; }
        throw new UsageError('measure <cand> [--base <40-hex>] [--personas], each once');
      }
      return { cmd: 'measure', cand, ...(base !== undefined ? { base } : {}), personas };
    }
    case 'bench': {
      const o: Record<string, string> = {};
      for (let i = 0; i < rest.length; i += 2) {
        const k = rest[i];
        if ((k !== '--strategy' && k !== '--split') || rest[i + 1] === undefined || k.slice(2) in o) throw new UsageError('bench takes --strategy <version> [--split train|holdout], each once');
        o[k.slice(2)] = rest[i + 1];
      }
      if (o.strategy === undefined || !/^[1-9]\d{0,8}$/.test(o.strategy)) throw new UsageError('bench: --strategy must be a version number (1, 2, …)');
      const split = o.split ?? 'train';
      if (split !== 'train' && split !== 'holdout') throw new UsageError('bench: --split is train or holdout');
      return { cmd: 'bench', strategy: Number(o.strategy), split };
    }
    // step 15: the subcommands are parsed (and refused with exit 2) by steps/command.ts
    case 'step': return { cmd: 'step', argv: rest };
    default: throw new UsageError(`unknown command ${JSON.stringify(cmd)}`);
  }
}

export function onceCode(r: TickResult): number {
  if (r.kind === 'busy') return 4;
  if (r.kind !== 'change') return 5;
  // S3-R11: a revert with nothing to undo (noop) completed the mission: no failure
  return r.outcome.outcome === 'live' || r.outcome.outcome === 'noop' ? 0 : r.outcome.outcome === 'needs_owner' ? 3 : 1;
}

const minutes = (ms: number | null): number | null => (ms === null ? null : Math.round(ms / 60_000));

/**
 * step 9 (exit check 1): `cycles per day: N | no limit | off` (off: self-improvement off, or benchCyclesPerDay absent or unusable,
 * S9-R3) and `bench minutes per week: N | no limit` (absent → 240, S9-R3; a value that cannot be read says so). `st` undefined: `config`
 * could not be read.
 */
function selfImproveLimitLines(st: DbSettings | null | undefined): string[] {
  if (st === undefined) return ['cycles per day: ? (the settings cannot be read)', 'bench minutes per week: ? (the settings cannot be read)'];
  const perDay = cyclesPerDay(st);
  const on = (st as Partial<DbSettings> | null)?.selfImproveEnabled === true;
  let weekly: string;
  try { weekly = limitText(weeklyBudgetMin(st), ''); } catch (e) { weekly = `? (${(e instanceof Error ? e.message : String(e)).slice(0, 160)}; no cycle starts)`; }
  return [`cycles per day: ${!on || perDay === 'off' ? 'off' : limitText(perDay, '')}`, `bench minutes per week: ${weekly}`];
}

async function status(fx: RunnerEffects, paths: RunnerPaths): Promise<string> {
  const h = await fx.readHistory();
  const paused = await fx.paused();
  const lock = await readFile(paths.lock, 'utf8').then((t) => t.split('\n')[0].trim(), () => null);
  let limits: Limits | null = null;
  let why = '';
  /** the settings as `config` answered them; undefined when `config` could not be read */
  let st: DbSettings | null | undefined;
  try {
    st = (await fx.missions.config()).settings;
    limits = effectiveLimits(st);
  } catch (e) { why = e instanceof Error ? e.message : String(e); }
  const q = await fx.quotaPause();
  const blocked = blockedAreas(await fx.readChurn());
  const lines = [
    `paused: ${paused === null ? 'no' : `YES (${paused})`}`,
    `quota pause: ${q === null ? 'no' : q.until > fx.now() ? `until ${new Date(q.until).toISOString()} (${q.reason})` : `ended at ${new Date(q.until).toISOString()} (removed at the next tick)`}`,
    `runner lock: ${lock ? `held by pid ${lock}` : 'free'}`,
    `guard: ${(await fx.guardBusy()) ? 'deploying (its lock is held)' : 'idle'}`,
    // step 9 (S9-R4): a stored 0 is "no limit"
    limits
      ? `limits in force: ${limits.changesPerDay === null ? 'no limit on changes/day' : `${limits.changesPerDay} changes/day`}, `
        + `wall ${limitText(minutes(limits.wallMs), 'min')}, engineer ${limitText(minutes(limits.engineerMs), 'min')}, `
        + `${limits.rollbacksToPause === null ? 'no pause after rolled-back changes (no limit)' : `pause after ${limits.rollbacksToPause} rolled back`}, ideas ${limits.ideasEnabled ? 'on' : 'off'}`
      : `limits in force: the Evolution settings cannot be read (${why.slice(0, 200)}); the runner stays paused until they can`,
    // step 9 (exit check 1): the two self-improvement numbers; 0 is "no limit", absent or self-improvement off is "off"
    ...selfImproveLimitLines(st),
    `changes today (UTC): ${claimsToday(h, fx.now())} ${!limits ? 'of ?' : limits.changesPerDay === null ? '(no limit)' : `of ${limits.changesPerDay}`}`,
    `rolled back in a row: ${rollbackStreak(h)} (${!limits ? 'pauses at ?' : limits.rollbacksToPause === null ? 'never pauses: no limit' : `pauses at ${limits.rollbacksToPause}`})`,
    `blocked areas (anti-churn): ${blocked.length ? blocked.join(', ') : 'none'}`,
    'last entries of runner-history.jsonl:',
    ...h.slice(-12).map((e) => `  ${e.at} ${e.event}${e.mission ? ` ${e.mission}` : ''}${e.attempt ? ` a${e.attempt}` : ''}${e.outcome ? ` ${e.outcome}` : ''}${e.commit ? ` ${e.commit.slice(0, 12)}` : ''}${e.reason ? ` — ${e.reason}` : ''}`),
  ];
  return lines.join('\n');
}

/**
 * `strategy status` (step 4): `strategy-active` read once, nothing written (no seed). The guidance is shown redacted and capped
 * as the prompts get it (capGuidance); an unreadable strategy says what the runner would use instead.
 */
async function strategyStatus(fx: RunnerEffects): Promise<{ code: number; text: string }> {
  const secrets = await fx.secrets().catch(() => [] as string[]);
  if (secrets.length === 0) return { code: 1, text: 'axion-evolve strategy status: the secrets (secrets/*.env) cannot be read; nothing is shown unredacted' };
  const slot = (name: string, g: string) => [`${name} (${g.length} characters):`, ...(g === '' ? ['  (empty)'] : g.split('\n').map((l) => `  ${l}`))];
  let s: Awaited<ReturnType<RunnerEffects['missions']['strategyActive']>>;
  try {
    s = await fx.missions.strategyActive();
  } catch (e) {
    const m = capGuidance(e instanceof Error ? e.message : String(e), secrets).slice(0, 300);
    return { code: 1, text: [`active strategy: cannot be read (${m})`, `the runner uses the last version it read, else the seed text (v1):`,
      ...slot('engineer guidance', SEED_STRATEGY.engineerGuidance), ...slot('idea guidance', SEED_STRATEGY.ideaGuidance)].join('\n') };
  }
  if (s === null) {
    return { code: 0, text: ['active strategy: none in the database (the runner seeds v1 at its next start or claim)', 'v1 (the seed):',
      ...slot('engineer guidance', SEED_STRATEGY.engineerGuidance), ...slot('idea guidance', SEED_STRATEGY.ideaGuidance)].join('\n') };
  }
  return { code: 0, text: [`active strategy: v${s.version}`, ...slot('engineer guidance', capGuidance(s.engineerGuidance, secrets)),
    ...slot('idea guidance', capGuidance(s.ideaGuidance, secrets))].join('\n') };
}

/** a re-judge's stored reason with its label once: the re-judge writes it with "re-judged: " already; another gets the label */
const rejudgedText = (reason: string): string => (/^re-judged\b/.test(reason) ? reason : `re-judged: ${reason}`);

/**
 * `axion-evolve population` (step 7): reads only. The pool and the margin from the mission CLI (aggregates only, never a
 * descriptor), the archive count from bench-results (every listed version with a train run on the base, done or raced-out), the
 * last draw from runner-history (its `selection` field). An image without the population commands (C6) is refused.
 */
async function populationText(fx: RunnerEffects): Promise<{ code: number; text: string }> {
  const cfg = await fx.missions.config();
  if (cfg.population !== true) return { code: 1, text: 'axion-evolve population: the live image is older than step 7 (its config does not report population: true); nothing to show' };
  // a read or parse failure prints only the fixed text: the parser's message can quote a task id or text (anti-gaming)
  let set: ReturnType<typeof parseTaskSet>;
  try { set = parseTaskSet(await fx.benchTasks()); } catch { return { code: 1, text: `axion-evolve population: ${TASK_SET_UNUSABLE}` }; }
  const base = set.benchBase;
  const N = set.tasks.filter((t) => t.split === 'train').length;
  const m = await fx.missions.benchMargin({ benchBase: base });
  const rows = await fx.missions.populationList({ benchBase: base });
  const list = await fx.missions.strategyList();
  const active = list.find((s) => s.state === 'active')?.version ?? null;
  let archive = 0;
  for (const s of list) {
    const runs = await fx.missions.benchResults({ strategyVersion: s.version, benchBase: base, split: 'train' });
    if (runs.some((r) => r.benchBase === base && r.strategyVersion === s.version && (r.state === 'done' || r.state === 'raced-out'))) archive++;
  }
  const pool = rows.filter((r) => r.inPool).sort((a, b) => a.version - b.version);
  const h: HistoryEntry[] = await fx.readHistory().catch(() => [] as HistoryEntry[]);
  const last = [...h].reverse().find((e) => e.event === 'self-improve' && e.selection);
  const sel = last?.selection;
  const usage = await fx.missions.benchUsage({ benchBase: base }).catch(() => null);
  // step 13 (S13-R2): the screening line, only while screening is open (the step's own state; a read failure prints no line, never its text)
  const sc = await screeningState(fx, set, { steps: cfg.steps === true }).catch(() => null);
  const screening = sc?.kind === 'open'
    ? `screening: ${sc.k} of ${sc.n * SCREENING.resultsPerTask} task results on ${sc.base.slice(0, 12)} (${Math.round(sc.seconds / 60)} of ${SCREENING.capMin} engineer-minutes)`
    // step 15 (fix round 1, M3): a governing step's screening, counts only
    : sc?.kind === 'step' ? `screening: step ${sc.number} on ${sc.base.slice(0, 12)}: ${sc.screening.kind === 'open' ? `batch ${sc.screening.batch} open, next chunk ${sc.screening.chunk.length} tasks`
      : sc.screening.kind === 'refused' ? `refused (${sc.screening.reason})` : sc.screening.kind}`
      + (sc.seconds === null || sc.secondsToday === null ? '' : ` (${Math.round(sc.seconds / 60)} of ${sc.capMin} engineer-minutes, ${Math.round(sc.secondsToday / 60)} of ${sc.dailyCapMin} today)`)
    : null;
  const rejudgeLine = usage ? `re-judge: ${(usage.rejudgeSeconds / 60).toFixed(1)} of ${POPULATION.rejudgeCapMin} engineer-minutes used on this base`
    : 're-judge: not known (the live image does not report the re-judge minutes)';
  const lines = [
    `bench base: ${base} (task set v${set.version ?? 1}, built ${set.built || 'unknown'}; ${N} train tasks)`,
    `judge: sequential (${barText(SEQUENTIAL.go)} to continue after run 1; ${barText(SEQUENTIAL.pass2)} passes after run 2, under ${barText(SEQUENTIAL.continue2)} refused; ${barText(SEQUENTIAL.pass3)} passes after run 3); `
      + `${m.margin === null ? 'M not set yet (the one-off work is not done)' : `M ${m.margin} recorded (A/A flips ${m.flips})`}, no longer decides`,
    `pool (${pool.length} of 5):`,
    // S8-R15: the mean over the runs; an older row (no runs, no mean) reads as its first run over 1 run. Counts and means only, never a task id
    ...(pool.length === 0 ? ['  (empty)'] : pool.map((r) => {
      const runs = r.runs ?? 1, mean = r.meanSolved ?? r.trainSolved;
      return `  v${r.version}${r.version === active ? ' (active)' : ''}  mean ${mean === null ? '?' : mean.toFixed(1)}/${N} over ${runs} run${runs === 1 ? '' : 's'}`
        + `  novelty ${r.novelty === null ? '?' : r.novelty.toFixed(2)}  joined ${r.joinedAt}${r.rejudgedAt && r.rejudgeReason ? `  ${rejudgedText(r.rejudgeReason).slice(0, 120)}` : ''}`;
    })),
    rejudgeLine,
    ...(screening ? [screening] : []),
    `archive: ${archive} strategies with a train run on this base`,
    sel ? `last draw: ${last!.at} (cycle ${last!.cycle ?? '?'}, seed ${sel.seed}): v${sel.chosen} chosen; weights ${sel.versions.map((v, i) => `v${v} ${(sel.weights[i] ?? 0).toFixed(2)}`).join(', ')}`
      : 'last draw: none yet',
  ];
  return { code: 0, text: lines.join('\n') };
}

/**
 * `axion-evolve self-improve --now` (step 7, §5.7): one self-improvement tick now, under runner.lock, as an idle tick runs it (the
 * one-off work while it is open, then step 13's screening, then step 8's re-judge, else the cycle), when the switch is on. Step 9: the day cap is the tick's own:
 * it refuses only a cycle (a cycle counts toward it); a qualifying re-judge or the one-off work runs whatever the day count (neither
 * takes a day slot). Refused otherwise, with the reason. Prints the result as one JSON line.
 */
async function selfImproveNow(fx: RunnerEffects, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const release = await fx.lock();
  if (!release) { err('axion-evolve self-improve --now: the runner lock is held (a change or an approve is running); try again later'); return 4; }
  try {
    const cfg = await fx.missions.config();
    const st = cfg.settings;
    const refuse = (why: string) => { err(`axion-evolve self-improve --now: refused: ${why}`); return 1; };
    if (!st || (st as { selfImproveEnabled?: unknown }).selfImproveEnabled !== true) return refuse('self-improvement is off (axion-evolve self-improve --on)');
    if (st.paused) return refuse(`paused in Settings › Evolution (${String(st.pauseReason ?? 'no reason given').slice(0, 160)})`);
    const perDay = cyclesPerDay(st);
    // S9-R3: absent or unusable is off (a stored 0 is no day cap)
    if (perDay === 'off') return refuse('benchCyclesPerDay is missing or not a usable number in the settings (an older live image?); no cycle runs');
    const cool = coolingOff((st as { lastRollbackAt?: unknown }).lastRollbackAt, fx.now());
    if (cool !== null) return refuse(`cooling-off: ${cool}`);
    // what an earlier runner left (M14, C8), as before a manual bench run
    const k = await fx.killWorkers();
    if (k.length) err(`axion-evolve self-improve --now: removed leftover containers ${k.join(', ')}`);
    await closeLeftoverBenchRuns(fx);
    await fx.benchRemove();
    // step 15 (review Minor 4): the step tick's early part runs, but never answers --now: the cycle path goes on and decides the answer
    const r = await selfImproveTick(fx, effectiveLimits(st), cfg, { now: true });
    if (r === null) {
      const n = cyclesToday(await fx.readHistory(), fx.now());
      const cap = perDay !== null && n >= perDay ? `${n} self-improvement cycle${n === 1 ? '' : 's'} today already (at most ${perDay} per UTC day)` : null;
      const why = (await benchStopReason(fx)) ?? cap ?? 'see the runner log (the one-off work or a stop)';
      err(`axion-evolve self-improve --now: nothing ran: ${why}`);
      return 1;
    }
    out(JSON.stringify(r));
    // final review F1: 1 = nothing ran as well: the quota courtesy or a fail-closed skip (a `skipped` with no version: a cycle's own
    // `skipped` names its candidate), the weekly budget, a one-off tick that could not run anything; step 8: a re-judge tick that was skipped
    const nothing = r.outcome === 'budget' || (r.outcome === 'skipped' && r.version === undefined) || (r.outcome === 'one-off' && r.oneOff === 'skipped')
      || (r.outcome === 'rejudge' && r.rejudge === 'skipped');
    // step 13 (S13-R2): a screening chunk whose run failed exits 1 (a stopped one ran until the stop: 0)
    const failed = r.outcome === 'screening' && r.screening === 'error';
    if (nothing) {
      err(`axion-evolve self-improve --now: nothing ran: ${r.reason ?? (r.outcome === 'one-off' ? 'the one-off work could not run now (see the runner log)'
        : r.outcome === 'rejudge' ? 'the re-judge could not run now (see the runner log)' : r.outcome)}`);
    }
    return r.outcome === 'error' || nothing || failed ? 1 : 0;
  } catch (e) {
    const sec = await fx.secrets().catch(() => [] as string[]);
    const m = e instanceof Error ? e.message : String(e);
    err(`axion-evolve self-improve --now: ${sec.length ? redactSecrets(m, sec).slice(0, 500) : 'failed (details withheld: the secrets to redact them with cannot be read)'}`);
    return 1;
  } finally { await release(); }
}

/** the bench command's JSON line: per-task results for a train run only (C9: holdout shows aggregates only) */
/**
 * `axion-evolve outcome --now` (step 9, final review I1): golive.sh measures the newest live change while the runner is paused, instead
 * of resuming it into a full tick (which could claim and then lose a revert, a mission or a cycle). Under runner.lock; exactly the
 * tick's outcomeTick (with PAUSED not a stop), so what it writes, files and skips is the tick's; nothing else of a tick runs.
 */
async function outcomeNow(fx: RunnerEffects, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const name = 'axion-evolve outcome --now';
  const release = await fx.lock();
  if (!release) { err(`${name}: the runner lock is held (a change or an approve is running); try again later`); return 4; }
  try {
    const cfg = await fx.missions.config();
    // C6: an image without the outcome check never measures (the tick does nothing there either)
    if (!outcomeState(cfg).supported) { err(`${name}: refused: the live image has no outcome check (its config does not report outcomeEnabled)`); return 1; }
    // the tick measures nothing while these hold (outcomeTick's own Settings check; the tick's quota check comes before it)
    if (cfg.settings?.paused === true) { err(`${name}: refused: paused in Settings › Evolution (the outcome check does not measure while it is)`); return 1; }
    const q = await quotaReason(fx);
    if (q !== null) { err(`${name}: refused: ${q}`); return 1; }
    const r = await outcomeTick(fx, { cfg, ignorePaused: true });
    if (r.wrote) {
      out(JSON.stringify({ mission: r.wrote.mission, outcome: r.wrote.outcome, ...(r.wrote.revert ? { revert: r.wrote.revert } : {}) }));
      return 0;
    }
    if (r.pending === null) { out(JSON.stringify({ mission: null })); return 0; }
    err(`${name}: ${r.pending ? `${r.pending.mission} was not measured` : 'the outcome check did not run'} (a run halt, a stop, unreadable secrets or an error; see the log)`);
    return 1;
  } finally { await release(); }
}

export function benchLine(r: BenchOutcome, split: BenchSplit, version: number): Record<string, unknown> {
  if (r.kind !== 'done') return { strategy: version, split, ...r };
  return { kind: 'done', strategy: version, split, solved: r.solved, total: r.total, engineerSeconds: r.engineerSeconds,
    ...(split === 'train' ? { perTask: Object.fromEntries(r.perTask) } : {}) };
}

export type MainDeps = {
  env?: Record<string, string | undefined>;
  out?: (s: string) => void;
  err?: (s: string) => void;
  /** tests: the effects to use instead of the real ones */
  effects?: (o: { paths: RunnerPaths; stopping: () => boolean; signal: AbortSignal }) => RunnerEffects;
  /** tests: no process signal handlers */
  noSignals?: boolean;
  /** tests: receives the stop handler instead of process.on */
  onSignal?: (handler: (sig: string) => void) => void;
  exit?: (code: number) => void;
};

export async function main(argv: string[], deps: MainDeps = {}): Promise<number> {
  const out = deps.out ?? ((s: string) => { process.stdout.write(`${s}\n`); });
  const err = deps.err ?? ((s: string) => { process.stderr.write(`${s}\n`); });
  let c: Command;
  try {
    c = parseArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    err(`axion-evolve: ${e.message}`);
    err(USAGE);
    return 2;
  }
  if (c.cmd === 'help') { out(USAGE); return 0; }
  const env = deps.env ?? process.env;
  const paths = runnerPaths(env);
  const ac = new AbortController();
  let stopping = false;
  const stopping_ = () => stopping;
  const fx = deps.effects
    ? deps.effects({ paths, stopping: stopping_, signal: ac.signal })
    : makeEffects({ paths, stopping: stopping_, signal: ac.signal, prefix: env.AXION_GUARD_PREFIX?.trim() || 'axion' });
  // the idea dry run runs Workshop containers (TOKEN1) too: a stop signal removes them
  if ((c.cmd === 'run' || c.cmd === 'once' || c.cmd === 'approve' || c.cmd === 'bench' || (c.cmd === 'ideas' && c.mode === 'dry-run')
    || (c.cmd === 'strategy' && c.action === 'propose') || (c.cmd === 'self-improve' && 'now' in c)) && !deps.noSignals) {
    let seen = 0;
    const stop = (sig: string) => {
      if (++seen > 1) { err(`axion-evolve: ${sig} again: exiting now (a running Guard deploy goes on by itself)`); (deps.exit ?? process.exit)(130); return; }
      err(`axion-evolve: ${sig}: stopping after the current step; removing this runner's Workshop and typecheck containers (never the Guard)`);
      stopping = true;
      ac.abort();
      // S11-R2: Ctrl-C ends an approve's wait at once: its marker goes now (the runner may run again); a second signal exits without the loop
      if (c.cmd === 'approve') void fx.clearApproveWaiting(process.pid).catch(() => { /* a stale marker is removed by the next tick */ });
      // only this process's own workers: a process that does not hold runner.lock (waiting for it, or approve before it
      // got it) must not remove the containers of the runner that does
      if (!fx.holdsLock()) { err('axion-evolve: not holding runner.lock: no containers removed'); return; }
      void fx.killWorkers().then((k) => { if (k.length) err(`axion-evolve: removed ${k.join(', ')}`); }, (e: unknown) => err(`axion-evolve: removing the workers failed: ${e instanceof Error ? e.message : String(e)}`));
    };
    if (deps.onSignal) deps.onSignal(stop);
    else { process.on('SIGTERM', () => stop('SIGTERM')); process.on('SIGINT', () => stop('SIGINT')); }
  }
  switch (c.cmd) {
    case 'run':
      err('axion-evolve: the runner starts');
      await runForever(fx);
      err('axion-evolve: the runner stopped');
      return 0;
    case 'once': {
      if (c.defect) {
        // P7: refused while the Attacker is off (or the live image has no switch); nothing is claimed
        let st: ReturnType<typeof attackerState>;
        try { st = attackerState(await fx.missions.config()); } catch (e) {
          err(`axion-evolve once --inject-defect: the Evolution settings cannot be read (${e instanceof Error ? e.message.slice(0, 200) : String(e)}); refused`);
          return 1;
        }
        if (!st.enabled) {
          err(`axion-evolve once --inject-defect: refused: ${st.supported ? 'the Attacker is off (axion-evolve attacker --on)' : 'the live image has no Attacker switch'}; nothing was claimed`);
          return 1;
        }
      }
      if (c.outcomeDemo) {
        // S6-R11: refused while the outcome check is off or unknown (the demo would stay live unmeasured), the chat break also when the
        // day's persona A/B runs are used up; nothing is claimed (the tick checks again under the lock)
        const flag = `--inject-${c.outcomeDemo}`;
        let st: ReturnType<typeof outcomeState>;
        try { st = outcomeState(await fx.missions.config()); } catch (e) {
          err(`axion-evolve once ${flag}: the Evolution settings cannot be read (${e instanceof Error ? e.message.slice(0, 200) : String(e)}); refused`);
          return 1;
        }
        if (!st.enabled) {
          err(`axion-evolve once ${flag}: refused: ${st.supported ? 'the outcome check is off (axion-evolve outcomes --on)' : 'the live image has no outcome check'}; nothing was claimed`);
          return 1;
        }
        if (c.outcomeDemo === 'chat-break') {
          let left = 0;
          try { left = personaRunsLeft(await fx.readOutcomes(), await fx.readHistory(), fx.now()); } catch { left = 0; }
          if (left <= 0) {
            err(`axion-evolve once ${flag}: refused: the ${OUTCOME_LIMITS.personaAbPerDay} persona A/B runs of today are used up (or outcomes.jsonl cannot be read), so the personas could not measure it; nothing was claimed`);
            return 1;
          }
        }
      }
      const r = await once(fx, { inject: c.inject, ...(c.vacuous ? { vacuous: true } : {}), ...(c.defect ? { defect: true } : {}), ...(c.outcomeDemo ? { outcomeDemo: c.outcomeDemo } : {}) });
      out(JSON.stringify(r.kind === 'change' ? { kind: 'change', ...r.outcome, ...(c.inject || c.vacuous || c.defect || c.outcomeDemo ? { injected: true } : {}) } : r));
      return onceCode(r);
    }
    case 'approve': {
      const r = await approve(fx, c.mission, { waitMs: (c.waitMin ?? APPROVE_WAIT_DEFAULT_MIN) * 60_000 });
      (r.code === 0 ? out : err)(`axion-evolve approve ${c.mission}: ${r.message}`);
      return r.code;
    }
    case 'status':
      out(await status(fx, paths));
      return 0;
    case 'pause': {
      if (c.settings) {
        // the Settings › Evolution pause (the DB); PAUSED is not touched
        await fx.missions.settingsPause(c.reason || 'paused from the host');
        out('axion-evolve: Settings › Evolution paused (a running change stops at its next step; lift it with: axion-evolve resume --settings)');
        return 0;
      }
      const why = `paused by the owner at ${new Date(fx.now()).toISOString()}${c.reason ? `: ${c.reason}` : ''}`;
      await fx.writePaused(why);
      await fx.appendHistory({ event: 'pause', reason: why });
      out(`axion-evolve: ${why} (a running change stops at its next step; resume with: axion-evolve resume)`);
      return 0;
    }
    case 'sweep': {
      // never under a live runner: its own containers are its business (it removes them on a stop signal)
      const release = await fx.lock();
      if (!release) { out('axion-evolve sweep: a live runner holds runner.lock; nothing removed'); return 0; }
      try {
        const k = await fx.killWorkers();
        out(`axion-evolve sweep: ${k.length ? `removed ${k.join(', ')}` : 'nothing to remove'}`);
      } finally { await release(); }
      return 0;
    }
    case 'file': {
      const r = await fx.missions.file(c.owner, c.text);
      out(JSON.stringify({ id: r.id }));
      return 0;
    }
    case 'ideas': {
      if (c.mode !== 'dry-run') {
        const on = c.mode === 'on';
        await fx.missions.settingsSet({ ideasEnabled: on });
        // setting up before the 24 h clock is not intervention (G3); the stored settings, read back
        const st = (await fx.missions.config()).settings;
        out(`axion-evolve: ideas ${on ? 'on' : 'off'} in Settings › Evolution; stored settings: ${JSON.stringify(st)}`);
        return 0;
      }
      const release = await fx.lock();
      if (!release) { err('axion-evolve ideas --dry-run: the runner lock is held (a change or an approve is running); try again later'); return 4; }
      try {
        const r = await ideasDryRun(fx);
        out(JSON.stringify(r));
        return r.error ? 1 : 0;
      } catch (e) {
        const s = await fx.secrets().catch(() => [] as string[]);
        const m = e instanceof Error ? e.message : String(e);
        err(`axion-evolve ideas --dry-run: ${s.length ? redactSecrets(m, s).slice(0, 500) : 'failed (details withheld: the secrets to redact them with cannot be read)'}`);
        return 1;
      } finally { await release(); }
    }
    case 'bench': {
      const release = await fx.lock();
      if (!release) { err('axion-evolve bench: the runner lock is held (a change or an approve is running); try again later'); return 4; }
      try {
        // what an earlier runner left (M14, C8): its open runs ended stopped, its Workshop containers, trees and refs removed (m6)
        const k = await fx.killWorkers();
        if (k.length) err(`axion-evolve bench: removed leftover containers ${k.join(', ')}`);
        await closeLeftoverBenchRuns(fx);
        await fx.benchRemove();
        const s = (await fx.missions.strategyList()).find((x) => x.version === c.strategy);
        if (!s) { err(`axion-evolve bench: there is no strategy v${c.strategy}`); return 1; }
        const r = await runBench(fx, { strategy: s, split: c.split, purpose: 'manual' });
        out(JSON.stringify(benchLine(r, c.split, c.strategy)));
        return r.kind === 'done' ? 0 : r.kind === 'stopped' ? 5 : 1;
      } catch (e) {
        const sec = await fx.secrets().catch(() => [] as string[]);
        const m = e instanceof Error ? e.message : String(e);
        err(`axion-evolve bench: ${sec.length ? redactSecrets(m, sec).slice(0, 500) : 'failed (details withheld: the secrets to redact them with cannot be read)'}`);
        return 1;
      } finally { await release(); }
    }
    // step 15 (S15-R2, R3, R9): the step command; its stepsDir is <root>/steps
    case 'step': return stepCommand(fx, c.argv, out, err, { stepsDir: join(paths.root, 'steps') });
    case 'strategy': {
      if (c.action === 'propose') {
        const release = await fx.lock();
        if (!release) { err('axion-evolve strategy propose --dry-run: the runner lock is held (a change or an approve is running); try again later'); return 4; }
        try {
          const r = await proposeDryRun(fx);
          out(JSON.stringify(r));
          return r.error ? 1 : 0;
        } catch (e) {
          const s = await fx.secrets().catch(() => [] as string[]);
          const m = e instanceof Error ? e.message : String(e);
          err(`axion-evolve strategy propose --dry-run: ${s.length ? redactSecrets(m, s).slice(0, 500) : 'failed (details withheld: the secrets to redact them with cannot be read)'}`);
          return 1;
        } finally { await release(); }
      }
      if (c.action === 'rollback') {
        const r = await fx.missions.strategyActivate({ version: c.version });
        if (!r.ok) {
          const why: Record<string, string> = { no_such_strategy: 'there is no such version', already_active: 'it is the active version already',
            never_active: 'it was never active (only the seed or a retired version can be made active again)', bench_running: 'a self-improvement bench run is going on; try again when it ends' };
          err(`axion-evolve strategy rollback ${c.version}: refused (${r.refusal.error}): ${why[r.refusal.error] ?? 'see the error'}`);
          return 1;
        }
        out(`axion-evolve: strategy v${r.version} is active${r.retired !== null ? ` (v${r.retired} retired)` : ''}; no promotion for 24 h (cooling-off)`);
        return 0;
      }
      const r = await strategyStatus(fx);
      (r.code === 0 ? out : err)(r.text);
      return r.code;
    }
    case 'population': {
      const r = await populationText(fx);
      (r.code === 0 ? out : err)(r.text);
      return r.code;
    }
    case 'self-improve': {
      if ('now' in c) return selfImproveNow(fx, out, err);
      if ('clearCourtesy' in c) {
        await fx.appendHistory({ event: 'population', outcome: COURTESY_CLEARED, reason: COURTESY_CLEARED_REASON });
        out(`axion-evolve: ${COURTESY_CLEARED_REASON}`);
        return 0;
      }
      await fx.missions.settingsSet({ selfImproveEnabled: c.on });
      const st = (await fx.missions.config()).settings;
      out(`axion-evolve: self-improvement ${c.on ? 'on' : 'off'} in Settings › Evolution; stored settings: ${JSON.stringify(st)}`);
      return 0;
    }
    case 'attacker': {
      // C6: settings-set {attackerEnabled} only to a step 5 image. A config with settings that lack the switch is an older image;
      // with no settings row (settings null) the version cannot be read, so the write itself is the probe (M5): a step 5 image
      // creates the row, an older strict schema refuses the patch and changes nothing
      const cfg = await fx.missions.config();
      if (cfg.settings !== null && !attackerState(cfg).supported) {
        err('axion-evolve attacker: the live image is older than step 5 (its config does not report attackerEnabled); nothing changed');
        return 1;
      }
      try {
        await fx.missions.settingsSet({ attackerEnabled: c.on });
      } catch (e) {
        if (cfg.settings !== null) throw e;
        err(`axion-evolve attacker: settings-set refused the switch (no settings row yet, and the live image may be older than step 5): ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
        return 1;
      }
      // S5-R14 (D4): the switch as recorded; a switch-on starts the brake's window afresh
      await fx.appendHistory({ event: 'note', outcome: c.on ? ATTACKER_ON : ATTACKER_OFF, reason: `the Attacker was switched ${c.on ? 'on' : 'off'} from the host (axion-evolve attacker --${c.on ? 'on' : 'off'})` });
      const st = (await fx.missions.config()).settings;
      out(`axion-evolve: the Attacker ${c.on ? 'on' : 'off'} in Settings › Evolution; stored settings: ${JSON.stringify(st)}`);
      return 0;
    }
    case 'outcomes':
    case 'chat-check': {
      const what = c.cmd === 'outcomes' ? 'the outcome check' : 'the daily chat check';
      // C6: only a step 6 image (its config reports outcomeEnabled) ever gets a step 6 settings key or command. No settings row: the write
      // is the probe (as attacker, M5): a step 6 image creates the row, an older strict schema refuses it and nothing changes
      const cfg = await fx.missions.config();
      const st = outcomeState(cfg);
      if ((cfg.settings !== null || (c.cmd === 'chat-check' && c.mode === 'now')) && !st.supported) {
        err(`axion-evolve ${c.cmd}: the live image is older than step 6 (its config does not report outcomeEnabled); nothing changed`);
        return 1;
      }
      if (c.cmd === 'chat-check' && c.mode === 'now') {
        const release = await fx.lock();
        if (!release) { err('axion-evolve chat-check --now: the runner lock is held (a change or an approve is running); try again later'); return 4; }
        try {
          const rec = await chatCheckTick(fx, { cfg, now: fx.now(), force: true });
          if (!rec) { err('axion-evolve chat-check --now: nothing ran (the Guard is busy, the live commit is unknown or the secrets cannot be read; see the log)'); return 1; }
          out(JSON.stringify({ at: rec.at, commit: rec.commit, score: rec.score ?? null, failed: rec.failed ?? 0, answers: rec.answers?.length ?? 0,
            ...(rec.verdict ? { verdict: rec.verdict } : {}), ...(rec.reason ? { reason: rec.reason } : {}) }));
          return rec.verdict === 'error' ? 1 : 0;
        } finally { await release(); }
      }
      const on = c.cmd === 'outcomes' ? c.on : c.mode === 'on';
      const patch = c.cmd === 'outcomes' ? { outcomeEnabled: on } : { chatCheckEnabled: on };
      try {
        await fx.missions.settingsSet(patch);
      } catch (e) {
        if (cfg.settings !== null) throw e;
        err(`axion-evolve ${c.cmd}: settings-set refused the switch (no settings row yet, and the live image may be older than step 6): ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
        return 1;
      }
      // the outcome switch as recorded (outcomes.jsonl): a switch-on starts the brake's window afresh (S6-R6)
      if (c.cmd === 'outcomes') await fx.appendOutcome({ at: new Date(fx.now()).toISOString(), kind: 'switch', on });
      const stored = (await fx.missions.config()).settings;
      out(`axion-evolve: ${what} ${on ? 'on' : 'off'} in Settings › Evolution; stored settings: ${JSON.stringify(stored)}`);
      return 0;
    }
    case 'outcome': return outcomeNow(fx, out, err);
    case 'measure': {
      const release = await fx.lock();
      if (!release) { err('axion-evolve measure: the runner lock is held (a change or an approve is running); try again later'); return 4; }
      try {
        const r = await manualMeasure(fx, { cand: c.cand, ...(c.base !== undefined ? { base: c.base } : {}), personas: c.personas });
        (r.code === 0 ? out : err)(JSON.stringify(r.line));
        return r.code;
      } finally { await release(); }
    }
    case 'resume': {
      if (c.settings) {
        await fx.missions.settingsResume();
        out('axion-evolve: the Settings › Evolution pause is lifted (PAUSED and the quota pause are not touched)');
        return 0;
      }
      const was = await fx.clearPaused();
      const quota = (await fx.quotaPause()) !== null;
      if (quota) await fx.clearQuotaPause();
      const what = [was ? 'PAUSED removed' : '', quota ? 'QUOTA-PAUSE.json removed' : ''].filter(Boolean).join(', ');
      await fx.appendHistory({ event: 'resume', reason: what || 'nothing was paused' });
      out(`axion-evolve: ${what ? `resumed (${what}; the rollback streak starts over)` : 'was not paused'}`);
      return 0;
    }
  }
}

function isMain(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (e: unknown) => { process.stderr.write(`axion-evolve: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`); process.exitCode = 1; },
  );
}
