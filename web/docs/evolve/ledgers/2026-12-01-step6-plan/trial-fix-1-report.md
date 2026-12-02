# Trial fix 1: a fresh page per journey (evolve/outcomes/journeys.mjs)

Commit: 41fbd303 on evolve-step6 (on top of c52fb317). Not pushed. Only evolve/outcomes/journeys.mjs and journeys.test.ts changed.

## What changed
- The per-context body of `main` moved into `contextRuns(browser, ctx, targets, account, journeys)`. One browser context per (round, side), the axion_dev cookie added once per context, sign-in first, a failed sign-in fails the rest without opening any page (and without the 20 s waits).
- Each journey now does `context.newPage()`, attaches the response/console/pageerror listeners (`attachListeners(page, rec, origin)`), runs `oneJourney`, then awaits `page.close()` before the next journey opens its page (at most one page open at a time). The session cookie lives in the context, so the signed-in session carries over.
- The listeners are bound to the journey's own record (no shared mutable `cur`), so a late event of a closed page cannot land in the next journey. Anything the close itself raises (events during close) is discarded: the failed count and error list are snapshotted before the close and restored after it, so closing is never a failure or a console error.
- Unchanged: result line, `readyMs` (first goto to last marker), the sign-in 401 exclusion (rec.signIn), signatures, 20 s waits, no sleeps, markers-only selectors.
- `main(env, deps = {})` gained `deps.chromium` (test seam; default still `createRequire('/app/web/package.json')('playwright').chromium`). The Guard's invocation is unchanged.

## Evidence
- RED: new tests run against the old journeys.mjs: 2 failed (`Cannot find module 'playwright'`, since the old main ignores the injected browser and loads the real one); the 7 old tests passed.
- GREEN: `node --test evolve/outcomes/*.test.ts evolve/guard/*.test.ts` -> 292 pass, 0 fail (290 before + 2 new). `node --check evolve/outcomes/journeys.mjs` ok.
- New tests (fake browser/context/page): one context per (round, side); cookies added once per context; one page per journey, each with one listener of each kind; every page closed; max one page open at once; goto/close alternate in order; close-time console error, pageerror and 500 response count for nothing; the only failed request is the injected 404; the sign-in 401 is excluded; a failed sign-in opens exactly one page and fails the other six without readyMs.
- Local e2e trial (axion_e2e7, ports 5792/5793, account Luca/script-pass-1, plan [[base,cand],[cand,base]], both sides the same local Vite stack, real Chromium, run through a scratchpad wrapper that passes `deps.chromium` because /app/web does not exist on this machine): 28 runs, 135 s. gm-chat (the 7th journey) ok in all 4 contexts (1.4-1.55 s), settings ok. missions fails in every context because the e2e DB has no visible mission (same as Task 2; data, not a defect). One extra failure: agents in context 1 (first, cold Vite dev server) with `Failed to fetch dynamically imported module .../Operations.tsx` and `net::ERR_NETWORK_CHANGED`; agents passed in the other 3 contexts. That is the cold dev server on its first load (the Guard measures a built site), not position-dependent exhaustion. Console error in every journey is the same `status of # (Forbidden)` signature of the e2e stack.

## Concerns
- The real fix is only proven against the real Docker/read-only image by re-running the trial there; locally the old script did not reproduce the failure either (Task 2 had gm-chat ok), so the local run shows no regression, not the cure. The isolation of the 7th-load failure on the host is the evidence for the cure.
- Closing and opening a page per journey adds a small constant to total run time (not to readyMs, which starts at the journey's goto).
- The full-load count per page is now 1; if Chromium exhaustion were per-context rather than per-page, this would not help (the isolation showed per-page position, so it should).

# Trial fix 2: sandbox HTTP of personas.mjs on node:http

Commit: see `git log` on evolve-step6 (message `fix(evolve/6 personas): sandbox HTTP via node:http ...`). Only evolve/outcomes/personas.mjs and personas.test.ts. Not pushed.

## What changed
- New exported `nodeHttpFetch(url, init)` built on `node:http` with its own `Agent({keepAlive:false})`: no global fetch, no proxy (HTTPS_PROXY / NODE_USE_ENV_PROXY never apply to the sandbox calls). It gives the subset of fetch the script uses: method, headers, body (content-length set), `signal` (the callers' `AbortSignal.timeout(FETCH_MS)` still bounds each request and destroys the socket), result `{status, headers.get, headers.getSetCookie, json(), text()}`. https URLs are rejected ("plain http").
- `run` uses `d.fetch ?? nodeHttpFetch` (was `globalThis.fetch`); the `d.fetch` injection seam and every fake-fetch test are unchanged. Signing in, the 90 s answer wait, the deadline and redaction are untouched. The Claude CLI call is a child process and is not affected.

## Evidence
- Reproduced: global `fetch('http://127.0.0.1:4190/')` against a local server fails with `fetch failed` / cause `bad port`.
- RED: the 4 new tests against the old personas.mjs fail (28 pass, 4 fail in personas.test.ts).
- GREEN: `node --test evolve/outcomes/*.test.ts evolve/guard/*.test.ts` -> 296 pass, 0 fail, 0 skipped (292 + 4). `node --check` ok.
- New tests: (1) a real node:http round trip against `http.createServer` on an ephemeral port with `globalThis.fetch` replaced by a thrower: sign-in returns the session (cookie from a two-value set-cookie, csrf), the post is 201 with a seq, the read returns the agent reply, cookie and x-csrf reach the server, 401/404 are statuses; (2) the same round trip bound to 127.0.0.1:4190 (skips, with the reason, if 4190 is in use; it ran here); (3) a never-answering server is cut by `AbortSignal.timeout(150)`; (4) source check: the default is `nodeHttpFetch` and no `fetch(` / `globalThis.fetch` remains in the code.

## Concerns
- Not tested against the real image; Node there must be the same family (node:http is stable across versions). The proxy bypass relies on the private Agent: if the image ever sets a global dispatcher it does not affect node:http either.
- journeys.mjs is unaffected (Chromium does not block 4190).
