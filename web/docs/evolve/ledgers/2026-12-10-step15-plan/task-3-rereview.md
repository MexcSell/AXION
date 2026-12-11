# Task 3 re-review (fix round 1, commit 69e581cc)

Scope: I1, I2, M1, M6, M8. Read from the diff and the code; ran only steps/scrub, command and rules tests (22 pass) to confirm the normalization behaviour.

- I1 fixed. stepScrubber now returns `s => normalizeLines(scrub(normalizeLines(s)))`, the same order as cleanText(lines=true). Normalization is applied to the input text only; the forbidden union is built from the raw task files as before, so nothing stored in or compared against the union changes. Create runs title, goal and design through this closure and scrubSummary uses the same closure, so both are covered. The test hides `t9<ZWSP>01`, fullwidth `t901`, `M<ZWSP>-9001`, `M-x<SHY>02` and a summary string. Stored text is now NFKC-normalized and stripped of invisible/control characters (CR included), the same as every other runner text path; length caps are re-checked after the scrub.
- I2 fixed. GOLIVE_DIR_RE is character-for-character the server's GOLIVE_DIR (server/src/cli/evolve-missions.ts:983), the cap is 200 (server `.max(200)`), and the `.`/`..` segment rule matches the server's refine. The regex has no `m` flag, so `$` cannot match before a newline; the charset excludes newline, space, quote, `$`, backtick, `;`, a trailing slash and `/`. HEAD must be a regular file and objects a directory, checked on `join(g,'HEAD')` / `join(g,'objects')` of an already charset-validated path (no `..`, no `.`, no relative form), so there is no relative-path route around it. Every refusal is `usage()` (exit 2) and sits before `needSteps` and `stepGolive`, so no CLI call is made. The test covers all the listed cases and asserts `calls == []`. The check is a heuristic (an empty HEAD file plus an empty objects directory passes); that matches the brief's "looks like a git dir".
- M1 fixed. The catch-all prints only a fixed word (the subcommand, only if it is one of the five known words), the error name and code each only if they match `^[A-Za-z0-9_]{1,40}$`, and "details withheld". The message is never read, so a path or id cannot be printed. Test throws an error whose message holds a path and a t-id and checks for no `srv`, `t901`, `.json`.
- M6 fixed. `String(r.refusal.error).slice(0, 40)`; tested with 100 characters.
- M8 fixed. Named test `checkPins({})` returns every PINNED path sorted.

New Critical / Important: none.

Minor (new, not blocking): the catch-all's name/code could in principle carry an id-like identifier if a thrown error class or code were named so; no such throw exists today (StepInputError, Error, node fs codes). The "x of 3 texts changed" count now also counts pure normalization changes, which is accurate wording-wise.

Out of scope (Critical only): none.

Verdict: clean.
