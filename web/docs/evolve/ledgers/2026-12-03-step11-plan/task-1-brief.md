### Task 1: the scanner (S11-R1)

**Files:** Modify `evolve/runner/gates.ts`, `evolve/runner/prompts.ts` (`FLAG_LIST` text); Test `evolve/runner/gates.test.ts`.

**Interfaces:** Produces: `scanFlags(text: string, file?: string): string[]` (file optional: without it, or outside `web/scripts/`, behaviour unchanged); `gates()` passes `a.file`.

- [ ] **Step 1: failing tests:** (a) M-252's added line `const propose = async (title, sub, key) => p.request.fetch(base + '/api/v1/organization/proposals', { method: 'POST', … });` in `web/scripts/api-org-proposals-stale.mjs` → no flag; (b) the same line in `web/src/x.ts` → `fetch`; (c) `web/scripts/a.mjs`: `await p.request.fetch(u); await fetch(u);` → `fetch`; (d) `web/scripts/a.mjs`: `await ctx.request.fetch('https://evil.example/x')` → `url` (and no `fetch`); (e) `page.request.fetch(` in `web/scripts/sub/b.mjs` → no flag; (f) `request.fetch(` without a receiver dot, `xrequest.fetch(` → still `fetch`; (g) `gates()` on the full M-252 diff (put it in a fixture string: 2 files, `web/scripts/api-org-proposals-stale.mjs` added, `web/src/features/agents/ServerProposals.tsx` modified with plain JSX) → `flags` empty.
- [ ] **Step 2: run, see them fail.**
- [ ] **Step 3: implement:** for files under `web/scripts/`, remove each `/\.\s*request\s*\.\s*fetch\s*\(/` occurrence (replace it with `.request.get(`, which no rule flags) before testing the `fetch` rule only; every other rule sees the original line.
- [ ] **Step 4:** whole runner suite green.
- [ ] **Step 5: commit by path.** `evolve(11): S11-R1 a browser test's own .request.fetch( is not a network-call flag`

