# Task 2 re-review (fix round 1: I1, M1, M5), commit 588de1ad

Scope: only the three findings and the lines the fix touches. No vitest run. I checked the matcher by running its two functions (copied verbatim) under node strip-types against edge cases and against the real `evolve/` tree.

## Verdicts

| Finding | Result |
|---|---|
| I1 (import guard) | ❌ Partly fixed. Coverage and import forms are right, but the comment stripper hides real imports. It already does so in a file in the tree. One new Important (N1). |
| M1 (bound before scrub) | ✅ |
| M5 (unused import) | ✅ |

## M1: fixed

`clip(scrubString(clip(String(r.text), CAPS.missionText), () => {}), CAPS.missionText)` (evolve-missions.ts:1145).
- The scan input is now at most 20,000 characters, and `clip` is surrogate-safe.
- The outer clip is still needed, because redaction tokens can lengthen the text.
- No unscanned text is returned.
- A secret cut at the boundary loses its shape. That was the accepted option in the original review, since F2's own scan is the real gate.
- The header doc is reworded to match.

## M5: fixed

`rulesSha256` is gone from the import at evolve-missions.ts:192. The remaining mentions are the key name in the doc comment, the zod `step` schema and the audit `detail` key. No use of the function remains in the file. Controller's tsc and tests are green.

The old `readFileSync`, `join`, `dirname` and `fileURLToPath` imports and the `RUNNER` constant were removed from evolve15-step-cli.test.ts. A grep finds no remaining use.

## I1: what is right

**Tree walk.** `sources()` recurses from `<repo>/evolve`, skips `node_modules` and `.git`, and keeps every `.ts` that is not `.test.ts`. That is 55 files today, including `runner/steps/*` and `guard/*`. It asserts more than 30 files, plus the presence of `runner/effects.ts` and `runner/steps`.

**Import forms.** I confirmed these are caught:
- multi-line `import {...} from`
- single and double quotes
- `import * as`, default imports, and `with {type:'json'}` attributes
- `export {...} from`, `export * from`, `export * as ns from`
- side-effect `import '...'`
- dynamic `import()` and `require()` (a non-literal argument is reported as `<non-literal>`)
- `import { type A, B } from`, which is flagged. That is correct for node strip-types: the inline `type` specifier is erased but the `import {} from '...'` statement stays and still loads the module. `import type` and `export type` pass.

**Alias coverage (minor gap).** The repo's only shared alias is `@contracts`, in `server/tsconfig.json` and `web/tsconfig.json`; the other alias, `@/*`, points at web/src. The guard's alias pattern is `^@[^/]+\/shared`, which does not match `@contracts`, so `from '@contracts'` is let through.
- This is low risk. Node cannot resolve `@contracts` anywhere, so the runner's own node tests would fail loudly.
- Adding `^@contracts` costs one line.
- `../../server/` and `../../web/` value imports are also not flagged. They are equally absent from `git archive evolve`, but they are outside I1's shared/ scope.
- The 5 `.mjs` files under `evolve/` (egress, outcomes, slot) are not scanned. I grepped them and none imports from shared/ or from `../`.

## New Important

**N1. The comment stripper can hide a real import, and it does so today in `evolve/runner/steps/scrub.ts`.** `stripComments` removes block comments first (`/\/\*[\s\S]*?\*\//g`) and line comments second. A `/*` that sits inside a line comment, a string or a regex starts a phantom block comment, which runs to the next `*/` anywhere later in the file.

- **Evidence in the tree.** scrub.ts line 5 reads `// ... in <stepsDir>/*/ (the uncommitted ...`. That `/*` swallows everything up to the `*/` that closes the JSDoc on line 14.
  - Lines 6–14 are blanked before matching. That includes `import type { StepEventDto } from '../../../shared/contracts/src/evolve-steps.ts'`, and also the imports of `../selfimprove.ts`, `../bench.ts` and `../stepcli.ts`.
  - I checked this by comparing raw and stripped text over all 55 files. scrub.ts is the only file where an import line with `shared/` disappears.
  - Today that import is `import type`, so the tree test passes, but it passes for the wrong reason. Turn that line into a value import and the guard stays green while the installed runner crashes. That is the exact R8 failure the guard exists to stop.
- **Same cause, reproduced.** Each of these stays green with a real value import of shared/ placed after it and before the next `*/`:
  - `// glob src/*`
  - `const g = 'dir/*';`
  - a regex literal `/\/*/`
- **Fix (about 3 lines).** Strip in one left-to-right pass, so whichever token starts first wins. For example: `src.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g, (m, p) => (p ?? ' '))`, with care for the preserved leading whitespace. A string-aware alternation can be added if desired.
- **Self-test.** Add a case shaped like scrub.ts line 5, `// see dir/*/ here\n...\n/** doc */\nimport { x } from '<shared>'`. It must be flagged.
- **Alternative.** Do not strip comments at all and accept loud false positives. Comments quoting an import are rare, and `import {` inside a comment can be reworded. That is simpler and fail-safe.

## Minor, optional

- **No-semicolon style.** The main regex starts at an `export type ...` with no `;` and runs on to the next `from '...'`. `export type A = number\nimport { x } from '<shared>'` is then taken as a type export and passes. The repo uses semicolons, so this is academic. The fix is to exclude newline-initial `import` from the lazy middle, or to match `import` and `export ... from` separately.
- **Over-reporting.** The guard also flags `import('...shared/...').Type` in type position, and an `import ... from` that appears inside a template string. Both are loud false positives, which is acceptable.
- **`createRequire(import.meta.url)(path)`** is not recognised. Unlikely in the runner.

## Final verdict

**Needs another round.** M1 and M5 are fixed. I1's design and coverage are sound, but the comment stripper makes the guard fail open on a pattern that already exists in the tree (N1, Important). The remaining fix is small:
- Do the single-pass strip, or skip stripping.
- Add the scrub.ts-shaped self-test.
- Optionally add `^@contracts` to the alias pattern.
