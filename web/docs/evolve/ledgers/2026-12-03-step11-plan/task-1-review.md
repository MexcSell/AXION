### Spec Compliance

- ✅ Spec compliant.
- Every brief item is present: `scanFlags(text, file?)` with `file` optional (gates.ts:118); the `/\.\s*request\s*\.\s*fetch\s*\(/g` removal only for files starting `web/scripts/`, replaced with `.request.get(` for the fetch rule only (gates.ts:114-120); `gates()` passes `a.file` (gates.ts:320); FLAG_LIST text updated (prompts.ts:27); tests (a)-(g) all present (gates.test.ts).
- Anti-goals: url rule and every other rule read the original `text` (gates.ts:120), so an outside URL and a bare `fetch(` on the same line still fire. App code (`web/src`, `server/`) and paths like `server/web/scripts/`, `evolve/web/scripts/` are unchanged (startsWith, tested). No task id, per-task result or repeat subset appears in code, tests, comments or prompt text (the fixture is named after the script file only).
- prompts.test.ts is outside the brief's file list, but it pins FLAG_LIST text and the reviewer prompt hash, so the change is required, not extra.
- Check run: `node --test --experimental-strip-types gates.test.ts prompts.test.ts` -> 42 pass, 0 fail, no warnings.
- Check: the only callers of `scanFlags`/`FLAG_RULES` outside the tests are gates.ts:320 and prompts.ts (comment), so no other call site is affected by the new optional parameter.

### Strengths
- Minimal, well-scoped implementation: one regex, one ternary, the fetch rule alone sees the rewritten line.
- Tests cover the brief's cases and more: whitespace and newline variants, `server/web/scripts` and `evolve/web/scripts` prefix lookalikes, `xrequest.` and `p.requests.`, `fetchAll` not matched, same-line bare `fetch(` and `WebSocket`, `&& fetch` alias after replacement, url-only result with no fetch, and the full M-252 diff via `gates()` with a negative control (script moved to web/src is flagged).
- RED/GREEN evidence in the report is credible, and the conservative choice (`request?.fetch(`, `.fetch?.(` stay flagged) is safe.

### Issues

#### Critical (Must Fix)
None.

#### Important (Should Fix)
None.

#### Minor (Nice to Have)
- prompts.test.ts:~207 comment: "sha256 of the step 3 reviewer prompt (main 7b1be67b) ... re-pinned for S11-R1" now reads as if the hash is still that of step 3; the test title still says "unchanged (pinned against step 3)". Harmless, but the title could say the pin moved with FLAG_LIST.
- prompts.ts:27 wording "to the test server" states an intent the scanner cannot check (any `.request.fetch(` with a literal-free URL passes, as `.request.get(` does today). This matches the S11-R1 "cost if wrong" note, so no change is needed; it is only noted.

### Assessment

**Task quality:** Approved

**Reasoning:** The change is narrow, matches S11-R1 and its anti-goals exactly, and the tests (including the real-diff pin and its negative control) verify actual scanner behavior. The focused test run passes.
