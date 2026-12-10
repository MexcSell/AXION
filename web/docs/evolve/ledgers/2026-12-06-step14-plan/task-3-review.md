# Task 3 review: reserveNext (commit 0d2208d3)

## Spec compliance: ✅ (no gaps against the brief, S14-R1 matching, S14-R2 transform)

Checked against the code:
- Signature and return shape match the brief. Reserve is `version: prev.version`, `benchBase: o.benchBase`, `dropTests` from the qualified file, `skipped: []`, each task `split: 'train'`, file order kept, result passed through `parseTaskSet`.
- Rebuilt = id in prev (id derives from the mission set, build-tasks.ts:663), counted and dropped, judgeTests ignored. A stack of a prev mission plus a new one has a new id, so it is kept as new (S14-R1 last bullet).
- Left out = no mission number above `cut`, counted in `leftOutOld`. Collision against every id in `old` throws a fixed text, checked only for kept tasks (the reserve's ids), as S14-R2 words it.
- Qualified file's benchBase is not compared with prev's. Version != 3, missing `qualifying`/`dropTests`, bad cut, bad task shape all throw fixed texts. Every catch replaces `parseTaskSet`'s messages (which quote ids) with a fixed text.
- CLI `--next` form: required options, 40-hex base, comma list of old files, prints only `{out, tasks, rebuilt, leftOutOld}`. `reserveOf` and its CLI are untouched (diff shows only additions plus the dispatch line in `main`).
- Anti-gaming: no real id, text, or rate in code, tests, comments or error texts. Synthetic ids t2xx / missions M-9xx.

Tests run: `reserve.test.ts` 10/10 pass. `git diff --quiet` clean after the mutations below.

Mutations run (each restored): `>` to `>=` on the cut (1 fail), drop `continue` after rebuilt (3 fail), remove the collision throw (2 fail), `version: 3` literal (2 fail), split holdout (1 fail), remove version check (2 fail), remove cut check (1 fail), disable `--next` dispatch (1 fail), benchBase from prev (4 fail), dropTests from prev (3 fail). All caught. One survivor: the `--cut` digit validation in `parseNextArgs` (below).

## Findings

### Critical
none

### Important
none

### Minor
1. evolve/bench/reserve.test.ts (CLI `--next` test, line `run([...ok.slice(0, 9), '--cut', 'x', ...ok.slice(11)])`): `ok.slice(0, 9)` already contains `--cut 940` (indices 7-8), so this argv repeats `--cut` and omits `--base`. It returns 2 because of the repeated option, not because `x` is not a number. Mutation `if (false)` in place of the `--cut` regex at reserve.ts (parseNextArgs) leaves all 10 tests green. Failure scenario: someone loosens the regex; `--cut x` then reaches `reserveNext` as NaN and exits 1 instead of the documented usage code 2, with no test noticing. Fix: use `[...ok.slice(0, 7), '--cut', 'x', ...ok.slice(9)]`.
2. evolve/bench/reserve.ts (mainNext dispatch, `argv.includes('--next')`): any value equal to `--next` anywhere dispatches to the new form (for example a legacy `--out --next`). Harmless in practice (exit 2 or a written file named `--next`); `argv[0] === '--next'` would be tighter. Cosmetic.
3. evolve/bench/reserve.ts (reserveNext loop): a qualified file with a repeated prev id counts `rebuilt` twice, and a repeated kept id only fails later in `parseTaskSet` with the generic "not a valid task set" text. Counts only feed a report, and the builder never emits duplicates, so low impact. A distinct "repeated id" text would make the controller's failure clearer.
4. evolve/bench/reserve.test.ts: the synthetic ids t201..t271 have the real id format `t<mission number>`, and M-2xx is inside the real mission range. Whether any equals a real task id could not be checked without opening evolve/bench/*.json. The mission numbers in fixtures are M-9xx so the ids are not derived from them, but the brief asks for synthetic ids; t9xx would be safer against an accidental real match. Not a rule breach if no match exists.

## ⚠️ Cannot verify from diff
- That the real step 14 qualified file has `dropTests` and `version: 3` as the header comment says (written by the builder, not in this diff). The code throws a fixed text if not.
- That ids in the real v4 `tasks.json` are mission-set ids in the same order as the new build's stacks (id equality stands in for mission-set equality; true for build-tasks.ts:663 when the stack order is the same, which is mission order).
- `tsc` for evolve/ (report says it is not in server's tsconfig; not run).
