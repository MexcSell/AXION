# Task 11 review: the Steps tab (S15-R3, R7, R8)

Reviewed: diff 0540f933..8a33ac61 (web/ only), brief, report, and the contract/server it consumes
(`shared/contracts/src/evolve-steps.ts`, `server/src/evolve-loop/steps.ts`). Nothing run except one scratch check of `sha256Hex`
(see risk 5). No dev server, no test suite.

## Spec Compliance

- ✅ Fourth tab "Steps" with the `Footprints` icon: `web/src/config/nav.ts:45`, `EvolvePage.tsx` (icons array aligned with tabs, toolbar help key).
- ✅ Shared `TopBoard`/`FrameBody` used as the other tabs do; the panel is a `fit-scroll` child with a grid layout (`evolve.css` `.stp-*`).
- ✅ Step list (number, title, state chip, hourglass for pending-scrub, six function dots): `Steps.tsx` `StepList`.
- ✅ Design rendered as markdown: `StepMarkdown.tsx`; non-author pending-scrub draft shows blank header "Waiting for the scrub" and a `data-design-hidden` note (`Steps.tsx` `DesignCard`, header `hidden` flag); author sees the text with a "waiting for the scrub" chip.
- ✅ Rules card: table, 12-hex bold hash (full hash in tooltip), freeze time, frozen-by, Freeze button (owner hint client-side, server authoritative), confirmation button/label names the first 12 hex (`StepRules.tsx` `FreezeModal`).
- ✅ R6 behaviour: POST `/freeze {rules}`; "Freeze requested — the runner records it within a minute" while an F1 request is pending/claimed; refusal note only for the newest F1 request; Freeze disabled for pending-scrub, closed, non-owner, pending.
- ✅ Function timeline F1..F6, newest event as numbers, Run for F3..F6 only, F3 form (base 40 hex, n within `STEP_RULE_RANGES.trainRuns`), F2 labelled CLI, F1 via Freeze.
- ✅ Go-live card from `StepDto.golive` only: monospace `<pre>`, Copy, red "stale" badge, four checks, stale line struck through with "do not run it".
- ✅ api.ts: `useEvolveSteps`, `useEvolveStep(n, poll)`, `saveStepDraft`, `freezeStep`, `requestStepFunction`; 403 maps to `forbidden` and an access message.
- ✅ Help: `evolve.steps`, `.freeze`, `.golive` plus list/design/rules/functions; a `?` on each card.
- ✅ Animation (motion/react with reduced-motion respected), lucide icons.
- ✅ Browser script covers list, hash prefix, copy, stale stub, F3/F5 bodies, freeze body, 403, member, FORBIDDEN_FILE.
- ⚠️ "Fits one screen" at 1440x900: CSS looks coherent (grid rows `minmax(0,1fr)`, 560 px floor, internal scroll regions) but cannot be verified without rendering; the report says it was measured, and the script asserts it.
- ⚠️ The real-server parts of the script (signIn, member 403, FORBIDDEN_FILE) are unexercised by the implementer; the controller runs them.
- Contract and server files untouched, as required.

## Named risks

1. Markdown safety: OK. `StepMarkdown` builds React nodes only (no `dangerouslySetInnerHTML`, no HTML strings); text goes through React's escaping. Links accepted only if the URL matches `^https?://[^\s<>"']+$` (so `javascript:`/`data:` are plain text), with `rel="noopener noreferrer"`. Code, headings, tables, blockquotes are text children. No image support. I traced the block loop for non-advancing paths (unclosed fence, bare `#`, bare `-`, `>`), none loops forever.
2. Per-task data: OK. The page renders only `StepDto` fields. Event `textMd` is never shown except as the go-live line (which the server derives from F5). Summary strings are truncated to 12 chars (+ ellipsis) and server-limited by `parseStepSummary`; the rules table shows the pool as selector, count and 8-hex hash. Request `reason` and API errors are rendered as text.
3. Copy: OK. `copy()` passes `golive.line` straight to `navigator.clipboard.writeText`; the fallback copies the same string via a textarea. The `<pre>` shows `{line}` unmodified.
4. Request bodies: OK. F3 sends `{fn:'F3', base, n}` (base validated `isHex(.,40)`, n integer in range; matches `parseStepRequest`); F4 sends `{fn:'F4', model:boolean}` (allowed; `model` required); F5/F6 `{fn}`; freeze sends `{rules}` where `rules` is the output of `parseStepRules` (server re-parses it identically). Route paths match `steps.ts` (`PUT /steps/:n`, `POST /steps/:n/freeze`, `POST /steps/:n/requests`).
5. SHA-256 and canonicalisation: OK. `stepHash.ts` imports `canonicalJson` from `@contracts`; only `evolve-steps.ts` exports it through the index (the `exec-profile.ts` variant is not re-exported). Server hashes `sha256(canonicalJson(r))` of the parsed rules, and the client hashes `canonicalJson(parseStepRules(raw))`, so same function, same parsed object. I extracted `sha256Hex` and compared it with Node `createHash('sha256')` on 8 inputs (empty, "abc", multi-byte UTF-8, lengths 55/56/63/64, 1000 bytes): all equal. Padding, length words, rotations and unsigned handling are correct. K/H0 derived from cbrt/sqrt fractional bits is exact enough in doubles.

## Strengths

- Safe, dependency-free markdown renderer with a strict URL allow-list.
- Hash in the confirmation is computed locally and proven equal to Node's; invalid rules name the contract field, never the text (consistent with the contract's field-only errors).
- Pending/refused/stale states are all modelled; a refusal note cannot outlive a newer request (`newerRefusal`, newest-first).
- All hooks run before the early returns in `StepsPanel`; polling only while a request is open; writes feed back through `apply` so no second read.
- Help copy and ARIA (regions, live status, labelled scrollers) are thorough; reduced motion honoured.
- Browser script is meaningful: stubs the data at the network, uses the real server for member 403.

## Issues

### Critical
None.

### Important
None.

### Minor
1. `StepGolive.tsx:378`: Copy stays enabled when `golive.stale`. The line is struck through and the footer says "do not run it", but a stale root command is still one click from the clipboard. Fix: disable or relabel the button when stale (the script only checks Copy on a fresh line, so no test change needed beyond adding one).
2. `StepTimeline.tsx:733-734`: F3's `base`/`n` state is seeded from `step.rules` at mount; if the rules land after the timeline mounted (a freeze completing under the poll), the form keeps `''`/16 until the step changes. Fix: reseed when `step.rules?.sha256` changes (or derive defaults at open time).
3. `StepTimeline.tsx:700,763`: each row shows only the first 2 numbers (rest in a "+n" chip and tooltip). Acceptable for one-screen fit but F3's rows can hide the more useful numbers behind the tooltip; consider ordering by importance or showing 3 at wide widths.
4. `StepMarkdown.tsx:423`: `\*[^*\n]+\*` italicises text such as `2 * 3 * 4`; list items of mixed ordered/unordered kinds merge into one list. Cosmetic only; the output is still escaped.
5. `StepMarkdown.tsx:433`: link text can differ from the URL (display "docs", target elsewhere). Design text is scrubbed and admin-only, so low risk; showing the host in a tooltip would remove the doubt.
6. `Steps.tsx:846-854`: owner is derived client-side from the accounts store; if that list is partial the button is dimmed wrongly or enabled wrongly. Harmless because the server returns 403, and the modal shows a banner; just note the dependency.

## Assessment

- Spec compliance: ✅ (two items marked ⚠️ cannot be verified without running: one-screen fit, real-server script parts)
- Task quality: **Approved** (0 Critical, 0 Important, 6 Minor)
