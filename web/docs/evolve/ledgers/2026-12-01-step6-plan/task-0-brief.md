### Task 0: shared shapes (wave 0, about 45 min)

**Files:** `evolve/guard/measure-types.ts`, `evolve/guard/measure-types.test.ts`, `evolve/outcomes/journey-contract.json` (a first draft T2 may refine; it must parse).

- [ ] **Tests first:**
  - `parseContract refuses bad names, routes and sizes`;
  - `contractMarkers is sorted and unique`;
  - `roundOrder alternates (S6-R13)`;
  - `the installed contract parses`.
- [ ] Implement. Commit `evolve(6/0): measure shapes and the journey contract`.

**Implements:** S6-R12 (contract shape), S6-R13 (order). **Acceptance:** guard tests green.


---
## From the plan: Shared shapes (exact values to use verbatim)
## Shared shapes (T0 writes them; every other task uses them)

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


## From the plan: Global constraints
## Global constraints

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

