### Task 4a: runner, the verdict rule and the pure outcome logic (wave 1, after T0)

**Files:**
- `evolve/runner/outcome.ts` (new, pure part)
- `evolve/runner/config.ts` (`OUTCOME_LIMITS`, `OUTCOME_FLOOR`, `CHAT_PATHS`)
- `evolve/runner/outcome.test.ts`

**Interfaces (all pure):**
- **The verdict:** `verdict(m: MeasureMetrics, lim = OUTCOME_LIMITS): { verdict: 'kept'|'reverted'|'error'; reason: string; rule?: 'broken'|'slower'|'console'|'chat'; journey?: string; numbers: Record<string, number> }`. The rules:
  1. **broken:** base 3/3 ok and the candidate fails at least 2 runs.
  2. **slower:**
     - only when all 6 runs of the journey are ok;
     - every candidate `readyMs` is above every base one;
     - the candidate median is at least 1.3 × the base median;
     - and it is at least 300 ms above it.
  3. **console (S6-R12):**
     - a signature appears in at least 2 of 3 candidate runs and in no base run;
     - and the candidate's total on that journey is at least the base's total + 2.
  4. **chat:**
     - a persona with a judge error on either side is dropped from both sides (pairing);
     - the candidate score is at most the base score − 1.0;
     - and the candidate has at least as many failed answers as the base;
     - more than 1 judge error, or `answersCaused > answersAsked`, gives `error`.
  - Rules are checked in order; the first hit decides. Anything else is `kept`.
- **The other helpers:**
  - `chatScore(side)`;
  - `isChatChange(files)` (`CHAT_PATHS`: `server/src/conversations/**`, `server/src/cloud/**`, `web/src/features/chat/**`, `shared/contracts/src/conversations.ts`);
  - `measureSkip({enabled, supported, origin, injected, injectKind, live, baseKept, stale})`, returning the reason or null;
  - `personaCapLeft(records, now)`;
  - `outcomeBrake(records)` (more than 4 errors in the last 8 counted records since the last brake or switch-on; injected, skipped and uncounted records are left out);
  - `outcomeCounts(records, now)` (7 days);
  - `chatSeries(records)` (30 days, one per UTC day, newest);
  - `chatAlert(score, failed)`;
  - `parseMeasureEnd(historyText, cand)` (as `parseTestEnd`: a matching sha and `step: 'measure'`);
  - `missingJourneyMarkers(contract, found: Set<string>)`;
  - `OutcomeRecord`, the outcomes.jsonl line type: `{at, kind: 'change'|'chat'|'manual'|'brake'|'switch', mission?, commit?, base?, verdict?, rule?, personas?, score?, failed?, answers?, injected?, uncounted?}`.

- [ ] **Tests first:**
  - every rule at its boundary (`exactly 1.3× and +300 ms reverts; 1.29× keeps; +299 ms keeps`);
  - A/A-like noise keeps: overlapping times, a single slow run, one flaky base run, a signature also in one base run, a candidate score 0.9 lower, and a 1.0 lower score with fewer failed answers;
  - `a failed run's readyMs never enters rule 2`;
  - `judge errors drop the persona from both sides; 2 judge errors is error`;
  - `answers caused > asked is error`;
  - `limits are never below the floor`;
  - the brake fires at 5 of 8 and not at 4, restarts after a switch-on, and ignores injected/skipped records;
  - the cap: the 5th persona run of the day is refused, and the count resets at UTC midnight;
  - every skip reason;
  - `parseMeasureEnd ignores another sha and a start line`;
  - the series keeps 30 days and one score per day.
- [ ] Commit `evolve(6/runner): the outcome verdict rule and its pure helpers`.

**Implements:** §4.5, §5 (caps, brake), S6-R3, S6-R6, S6-R12 (rule 3), S6-R13 (floor).


---
## From the plan: Global constraints (OUTCOME_LIMITS and OUTCOME_FLOOR values are exact)

- **Inherited:** every constraint in `/home/luca/AXION-evolve/.superpowers/sdd/2026-11-29-step4-plan/global.md` and the step 5 plan's Global Constraints. Test objects use the prefix `axion-t6-`. No test touches real Docker, `/srv` or a real Guard.
- **Measure names:**
  - Every Docker object of a run is `<p>-measure-<8hex>` plus a suffix: `-nb`, `-nc` (networks), `-pgb`, `-pgc`, `-appb`, `-appc`, `-hash`, `-jour`, `-pers`.
  - `sweepLeftovers` removes them, after `network disconnect -f <net> <egress>`.
- **No build in measure.** It uses only kept app images and cached `<p>-build:browsers-*` / `deps-*` images.
- **Defaults:** both switches are off (S6-R7). Migration **0069** only adds the two boolean columns.
- **Caps (`OUTCOME_LIMITS` in `evolve/runner/config.ts`):**
  - `personaAbPerDay: 4`, `answerMs: 90_000`, `brakeWindow: 8`, `brakeMax: 4`, `guardBusyMaxMs: 30 min`;
  - `slowRatio: 1.3`, `slowMinMs: 300`, `brokenCandFails: 2`, `consoleRuns: 2`, `consoleExtra: 2`, `chatDrop: 1.0`;
  - `chatAlertScore: 3.0`, `chatAlertFails: 3`, `seriesDays: 30`, `countDays: 7`.
  - `OUTCOME_FLOOR` holds the design values. A test pins every limit at or above its floor (S6-R13: raise only).
- **Rollout (C6 pattern from step 5):** the runner sends `outcome`, `chat-alert`, `--by-system`, the status fields and the settings keys only when `config` reports `outcomeEnabled` as a boolean. An older image's strict schemas never see them.

## From the plan: Shared shapes (implemented in evolve/guard/measure-types.ts; import, do not redefine)

`evolve/guard/measure-types.ts` (pure, no I/O, imported by the Guard and the runner):

```ts
export type Side = 'base' | 'cand';
export type JourneyRun = { round: number; side: Side; journey: string; ok: boolean; readyMs: number | null; failedRequests: number; consoleErrors: string[] };
export type ChatAnswer = { turn: 1 | 2 | 3; question: string; answer: string; ms: number | null; failed: boolean; score: number | null; why: string };
export type PersonaTranscript = { persona: string; answers: ChatAnswer[]; judgeError: string | null };
export type ChatSide = { personas: PersonaTranscript[]; answersAsked: number; answersCaused: number };
export type Facts = { missionsByStatus: Record<string, number>; agents: number; openMissions: { title: string; shared: boolean }[]; pendingApprovals: number };
export type MeasureMetrics = { v: 1; kind: 'ab' | 'chat'; cand: string; base: string | null; order: Side[][]; journeys: JourneyRun[];
  chat: { base: ChatSide | null; cand: ChatSide } | null; facts: Facts | null; seconds: number };
export const MEASURE_BOUNDS = { signature: 200, signaturesPerRun: 10, question: 300, answer: 600, why: 200, openMissions: 20, title: 100, endLineBytes: 131_072 } as const;
export const JOURNEYS_RESULT_MARK = 'AXION-JOURNEYS-RESULT ';
export const PERSONAS_RESULT_MARK = 'AXION-PERSONAS-RESULT ';
export type JourneyContract = { version: 1; journeys: { name: string; route: string; ready: string; open?: string; then?: string; post?: boolean; sent?: string }[] };
export function parseContract(text: string): JourneyContract;   // strict: names /^[a-z][a-z0-9-]{1,40}$/, routes start with '/', 1..10 journeys
export function contractMarkers(c: JourneyContract): string[];  // every ready/then/sent/open marker, sorted, unique
export function roundOrder(rounds = 3): Side[][];               // S6-R13: [['base','cand'],['cand','base'],['base','cand']]
```

- **Script result lines:** the last stdout line, `<MARK>{json}`. The journeys line is `{v:1, runs: JourneyRun[]}`. The personas line is `{v:1, questions: Record<persona, string[3]>, sides: {base?: {personas: PersonaTranscript[]}, cand: {…}}}`.
- **Script exit codes:** 0 = it ran (a failed journey or answer is data). Non-zero = an infrastructure error.
- **Guard history end line:** `{at, sha: cand, step: 'measure', event: 'end', ok: true, detail, metrics}`, or `ok: false` with `failedStep` (one of `image`, `backup`, `restore`, `accounts`, `boot`, `journeys`, `personas`, `count`, `prepare`) and `reason`.

---

## Controller rulings and facts from earlier tasks (binding)
- PF-4: `chatScore` lives ONLY here (evolve/runner/outcome.ts). The personas result carries per-answer `score` (integer 1..5 or null) and `failed`. A failed answer counts as 1. Judge errors are per transcript (`judgeError` non-null on a PersonaTranscript), so that persona is dropped from BOTH sides (pairing).
- T1-F1: at the Guard's last resort, console signatures may be cut to as little as 16 bytes, so two signatures sharing a prefix can merge. Rule 3 must still work on whatever strings arrive (exact string equality is correct).
- The Guard's history `measure` end line (Task 1): `{at, sha: cand, step: 'measure', event: 'end', ok: true, detail, metrics}` or `ok: false` with `failedStep` and `reason`. `parseMeasureEnd(historyText, cand)` must ignore start lines and other shas, take the newest matching end line, and return either the metrics or the failure. Copy the pattern of `parseTestEnd` (find it in evolve/runner).
- Rule 2 uses only runs where all 6 runs of that journey are ok, so a failed run's readyMs (null) never enters it.
- S6-R13: the limits may be raised from the A/A calibration, never lowered below OUTCOME_FLOOR; a test pins every limit >= its floor.
