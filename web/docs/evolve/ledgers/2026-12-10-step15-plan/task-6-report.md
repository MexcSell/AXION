# Task 6 report: F4, the scope report and the step reviewer (S15-R6)

Status: DONE_WITH_CONCERNS. Worktree /home/luca/AXION-s15-t6, branch s15-t6, commits 05648dbd and 06cc796b (on 02b8b22b).

## What was built
- `evolve/runner/steps/f4-review.ts`: exports `scopeReport`, `RISKY`, `splitDiff`, `addedLines`, `withholdBench`, `runF4(deps, ...)`, and `run(fx, args, out, err)` (the unchanged signature, calling `runF4` with default paths).
  - Args: `[--from <40-hex> --to <40-hex>] [--model]`. A non-hex, short or lone sha or an unknown argument exits 2. A commit that is not in the repo exits 1.
  - Range: the default is `refs/heads/evolve-step<n>..refs/heads/evolve/main` (n from `stepState`) in `runnerPaths().repo` (= `<root>/repo.git`, `/srv/axion-evolve/repo.git` on live). git is read only (rev-parse, diff, rev-list), with config isolated and no ext-diff or textconv. The diff is three-dot (merge base), so it holds only the range commits' changes.
  - Scope report, no model: groups (web, server, evolve, migrations, contracts, other), protected hits, `RISKY` counts (spawn, eval, html, secret, env, url; lines matching, one per pattern per line), webOnly, and the paths touched, grouped, with the git status letter.
  - Protected hits use the Guard's own `classify` and `parseRules` over the installed `evolve/protected.txt` (the glob matcher is reused, none written).
  - One F4 event: a numeric summary (`model: false`, counts, 12-char shas) and the readable report in `textMd`, scrubbed. The event actor is `runner`.
- `--model`: `splitDiff(withholdBench(diff), 300000)`, one `fx.stepReview` call per part. Prompt = `steps/review-prompt.md` (a template) + the step's design (scrubbed) + the part, filled in one pass.
  - The reply is scrubbed, then stored as an F4 event (`model: true`) and printed.
  - A failed call leaves an event with fixed fields, a fixed error line, and exit 1.
  - `evolve/bench/*` sections of the diff are replaced by a one-line placeholder before the call. They still count in the scope report.
  - A single file over 300 000 characters is its own part and is cut to 300 000 with a marker.
- Cap: `rules.reviews.perDay` (default 3). It is all or nothing: if used + parts > limit, no call is made, a refusal event is written (`model: false, refused: 'perDay'`), and the exit is 1.
- `evolve/runner/workshop.ts`: `runStepReviewer(cfg, prompt, x = realExec, name?)`. No tools, no mount, the Workshop model and env-file, `plainRun`, wall `reviewerCapMs` (5 min), answer redacted.
- `review-prompt.md`: correctness, security, anti-gaming leaks, scope; answer as Critical, Important, Minor, then a verdict line; the diff and design are data.

## Tests
- `f4-review.test.ts` (13): the groups, protected hits, RISKY counts, `addedLines`, `splitDiff`, the default and explicit range on a temp bare repo (no ref changes), exit 2 cases, the model path with the scrub (a 9xx id gone from the prompt, event and output), the fourth review refused with an event, a failed call, multi-part split with the cap counted per part, the missing reviewer, and the bench withhold.
- `workshop.test.ts` +1: `runStepReviewer`.
- Full runner suite 889/889. `cd server && npx tsc --noEmit -p .` is clean.
- The server tsc does NOT cover `evolve/runner/steps/*`. I type-checked `f4-review.ts` and its test with a throwaway tsconfig extending the server's, and it is clean. Not run: server DB tests (none added).

## Concerns
1. The daily cap counts a local ledger, not F4 events. The runner has no step-events read (`step-state` returns no events; the CLI has none). The ledger is `<stepsDir>/f4-model-calls.jsonl`, one line per call, written before the call. Deleting it resets the cap, which an append-only event table would not allow.
   - A step-events read would fix it. Task 8's F6 also needs one. Swap the count in `runF4` when it exists; the events still carry `model: true`.
2. Files outside the brief's list: `loop.ts` (optional `stepReview?` on `RunnerEffects`), `effects.ts` (the method calling `runStepReviewer` with `workshopCfg()`), `command.test.ts` line 63. The first two are the only way F4 can reach the Workshop config, which is private to effects.ts. Line 63 is the stub loop (`not built` for F2..F6): F4 now answers its own usage lines. Every wave-3 branch changes that same line, so expect a conflict at each merge.
3. A diff of more than 3 parts can never be reviewed by model on the default range, because of the all-or-nothing cap. The controller must narrow it with `--from/--to`.
4. The review wall is 5 min for up to 300k characters, unmeasured. A timeout still costs one of the day's calls.
5. Not tested against the real repo or Docker: the `stepReview` wiring in `effects.ts` and the git helper's environment (a repo owned by another user may need `safe.directory`).
6. Choices to confirm: the three-dot diff, event actor `runner`, the template's file name and wording, and paths (not content) listed in `textMd`.

## Fix round 1
Commit: see `git log` on s15-t6 (top commit "F4 review fixes"). Runner suite 897/897; server tsc clean; f4-review.ts and its test type-check clean with the throwaway tsconfig.
- C1: the model path builds one section per file from `git diff -z --name-status -M -C` (fixed `--src-prefix=a/ --dst-prefix=b/`, `GIT_LITERAL_PATHSPECS=1`, one `git diff ... -- <old> <new>` per entry). A section is withheld (header line plus one placeholder line, the path scrubbed) when any path is under `evolve/bench/`, when the step scrubber would change a path, or when it would change the section (also after `normalizeLines`). Sent sections therefore pass the scrubber unchanged. `-C` is new: with `-M` only, a bench file moved and copied left the copy as a plain add. The model event gains `withheld` (count). Tests: quoted bench path, move plus copy of a bench file, a web file holding a fixture id, a clean file sent.
- I1: `webOnly` also requires the old path of a rename/copy to be in web/. Group counts stay per new path.
- I2: every git call adds `-c attr.tree=<empty tree>`; test with `* -diff` in HEAD.
- I3: `--part <k>`; the cap counts parts; a part reviewed ok for the same from/to/part/parts today is skipped with a note and not charged. Without `--part`, with fewer reviews left than parts to do (and at least one left), exit 2 with a usage line naming the part count. With none left: the refusal event, exit 1.
- M1 clamp to 3. M2 a throw from `stepReview` leaves a failed event (`threw`) and exit 1. M3 an unparsable ledger line counts as used; the check and the charge happen under an O_EXCL lock (a lock older than 60 s is cleared); the ledger has `kind: call|ok` lines. M4 `cut` flag in the model event. M5 `normalizeLines` before the output scrub.
- Left: M6. Note: a source file that is also a copy source may appear twice in the prompt (once on its own, once with the copy); harmless.

## Fix round 2
Runner suite 904/904; f4-review.test.ts 28/28; server tsc clean (plus the throwaway tsconfig for steps/f4-review.*).
- N1: the scope name-status, diff and the sent sections use `-M` only (a copy of a modified file is an added file, as the Guard sees it). `-C` is used only for a separate name-status list that adds withholds (the new path of any pair whose old path is a bench path).
- Residual a: a section is withheld when its new blob (from `git diff --raw --no-abbrev -z -M`) equals a blob under `evolve/bench/` at the range's from or to commit (`git ls-tree -r --full-tree <sha> -- evolve/bench/`; the shared git helper adds the attr.tree -c). Mutation-checked: the test fails without the rule.
- N3: the placeholder header path goes through `normalizeLines` before the scrub.
- N5: `benchish()` treats `evolve`, `evolve/bench` and anything under `evolve/bench/` (also after normalizing) as a bench path.
- N2: a lock not taken in time is `refused: 'lock'` with its own line (wait is `deps.lockWaitMs`, default 5 s); fresh-lock test added.
- N4: a stale lock (over 60 s) is taken over only under an O_EXCL guard file: re-stat the lock, remove it only if its inode and mtime are unchanged, create once; a loser removes nothing and waits. Test: a stale lock under a fresh guard is left alone.
- N6: the ledger's `call` and `ok` lines carry a 16-hex sha256 of the part's text; "reviewed today" needs the same hash.
- `--part` above the part count exits 2 before any event (the sections are built before the scope event).
