# Task 1 report (S11-R1 scanner)

Status: DONE

## Implemented
- evolve/runner/gates.ts: `scanFlags(text, file?)`. When `file` starts with `web/scripts/`, every `/\.\s*request\s*\.\s*fetch\s*\(/` occurrence is replaced by `.request.get(` for the `fetch` rule only; all other rules (url included) see the original line. `gates()` passes `a.file`. No file / other path: unchanged.
- evolve/runner/prompts.ts: `FLAG_LIST` network-call parenthesis now ends "...sendBeacon; a browser test in web/scripts/ may use its page's p.request.fetch( to the test server)"; rest of list kept.
- evolve/runner/prompts.test.ts (outside the brief's file list, but pinned the exact FLAG_LIST text): updated the pinned engineer-rule 5 string, and re-pinned the reviewerPrompt sha256 (the reviewer prompt embeds FLAG_LIST), comment says why.
- evolve/runner/gates.test.ts: 6 new tests (a)-(g): exempt in web/scripts (incl. sub dir, whitespace variants); same line in web/src, no file, `server/web/scripts/`, `evolve/web/scripts/` still `fetch` (and via gates()); bare fetch/WebSocket on the same line still `fetch`; `ctx.request.fetch('https://evil.example/x')` -> exactly `['url']`; `request.fetch(`, `xrequest.fetch(`, `p.requests.fetch(` still `fetch`; real M-252 diff (full, as a lines array fixture) via gates() -> all three lists empty, and the same diff with the script moved to web/src is flagged.

## TDD
RED: `node --test --experimental-strip-types gates.test.ts`: new tests (a),(c)-(e),(g) failed (e.g. actual `['fetch','url']` expected `['url']`; real diff flagged `network call ... api-org-proposals-stale.mjs:51`).
GREEN: after the change, `cd evolve/runner && node --test --experimental-strip-types *.test.ts` -> tests 748, pass 748, fail 0.

## Notes
- Only a dotted `.request.fetch(` is exempt; `p.request?.fetch(` and `.request.fetch?.(` remain flagged (conservative).
- Committed by path only (4 files).
