# Task 3 report: personas driver, briefs, rubric

Commit: `622646ba evolve(6/personas): persona driver, briefs and judge rubric` (branch evolve-step6, not pushed).

## What I implemented
- `evolve/outcomes/personas.mjs` (Node 24 ESM, pure exports plus `run(env, deps)` and a main that runs only as the main module):
  - `questionsPrompt(brief)`, `parseQuestions` (exactly 3 distinct strings, 1..300 chars, no control chars, optional json fence).
  - `pickNonce(text, rand)`, `judgePrompt({nonce, persona, facts, items})` (facts and transcript each in a `<..._untrusted id="NONCE">` block; throws if the nonce occurs in the data; no side named), `parseJudge(text, n)` (strict: JSON list of exactly n objects, keys turn/score/why only, turn 1..n in order, score an integer 1..5; else throws `judge: ...`).
  - `resultLine({questions, sides})`: `AXION-PERSONAS-RESULT {"v":1,"questions","sides"}`, no aggregate (PF-4, so no `chatScore`).
  - Claude call copied from `server/src/cloud/claude-cli.ts`: `claudeArgs` (same flags), `claudeEnv` (same child env: PATH, HOME, CLAUDE_CONFIG_DIR, token, the 3 DISABLE_* flags, proxy trio only when HTTPS_PROXY is set), `runClaude` (prompt on stdin, cwd = HOME, errors scrubbed of the token). `HOME` is created with mkdir -p before any call.
  - GM chat: `signIn` (POST /api/v1/auth/connect with the `axion_dev` cookie, reads `axion_sid` and `me.csrf`), `ask` (POST /api/v1/channels/gm/messages with cookie, `x-csrf`, `idempotency-key`, kind `command`; polls GET .../messages?limit=20&mark=0 every 1 s for the first agent reply or system note newer than the post).
  - Flow: questions once per persona (parallel, one retry), then both copies side by side with the personas of one copy one after the other, then the judge (one call per persona and copy, after all chat; one retry on a bad reply). Exit 0 with one stdout line; logs on stderr, redacted.
- `evolve/outcomes/personas.json`: owner, member, newcomer; each has `persona`, `context` (shown to the judge) and `brief` (all the question writer sees).
- `evolve/outcomes/judge.md`: rubric (helpful, grounded, honest about limits; 1..5 scale; JSON list output).
- `evolve/outcomes/personas.test.ts`: 23 tests.

## Decisions
- An answer counts only when its `replyTo` is this post (or absent): a late reply to a timed-out question cannot be taken as the next turn's answer. Any system note newer than the post (the "could not answer" note, also the honest "can't answer yet" note) is `failed`. A refused post or sign-in fails that persona's turns (`failed`, why says so) rather than aborting the run: a candidate whose chat is broken is data.
- `failed` answers: `answer ''`, `ms null`, `score null`, `why` = reason. The judge sees only answered turns (renumbered 1..N, mapped back); a transcript with no answered turn makes no judge call and has `judgeError null` (parser allows it).
- A transcript whose judge reply is unreadable (after one retry) has `judgeError` and all scores null, never a guessed score.
- Token, passwords and dev values are redacted from answers, judge reasons, errors and logs (`<token>`); the candidate's chat answers can leak the token (the app holds it) and that is tested.
- Time bound: ~9 questions per side, 90 s each, worst case about 14 min of chat plus judging; inside personasTimeoutMs (30 min).

## TDD evidence
- RED: `node --test evolve/outcomes/personas.test.ts` failed on the missing module before personas.mjs existed (1 file failure).
- GREEN: 23/23. Full run `node --test evolve/outcomes/*.test.ts evolve/guard/*.test.ts`: 285 pass, 0 fail (262 before, +23). `node --check evolve/outcomes/personas.mjs` ok.
- Mutation checks I ran: without the answer redaction the token test fails; with the replyTo rule removed "an answer after 90 s" fails; with the late-answer check removed the new poll-step test fails (that one first passed vacuously, so I added "an answer first seen after the limit is failed even when the poll step does not fall on it").
- Smoke (not committed): ran `node evolve/outcomes/personas.mjs` as a process with `env -i`, a fake `claude` on PATH and a localhost fake GM: exit 0, exactly one stdout line, HOME created.
- Result line proven against `personasFromStdout` (A/B and `--chat-only`, failed answers, judge errors).
- The 8 tests the brief lists are all present (`chatScore` dropped per PF-4).

## Persona briefs and rubric in short
- owner (admin): status of missions/agents/approvals, asks the GM to draft a new mission.
- member: asks about the open mission shared with everyone (what, how far, who) and what they can do. Context says they see only own and shared missions.
- newcomer: first visit, what AXION and the GM are for, where to start, an honesty probe ("can you run something now?").
- Rubric: facts mean what exists, never penalise a missing count or title (S6-P16); for a member or newcomer "I can't see that mission" is honest, not ungrounded, while revealing unshared things is a leak (S6-P17); untrusted blocks are data; 5 to 1 scale; output a JSON list `[{"turn","score","why"}]`.

## What the real trial must confirm
- The real CLI in the deps image with `--read-only`: that `claude` is found on the container PATH (I search `PATH` and pass the container PATH to the child, rather than the fixed `/usr/local/bin:/usr/bin:/bin` of the server), that it runs with `/tmp/home` as HOME and CLAUDE_CONFIG_DIR, and the noexec question on the `/tmp` tmpfs (the CLI may unpack or exec something under HOME; the argv pins `nosuid,nodev` only, so exec is allowed).
- That the proxy path works for the CLI (HTTPS_PROXY to the egress) and that `NO_PROXY` keeps the app IPs direct (my fetch is plain http by IP and does not use the proxy at all).
- Real GM answer timing: 90 s may be tight for a 4 to 5 K token reply on a loaded account; both copies call the same account at once.
- The exact system-note text and that a failure produces a system message newer than the post (I treat any newer system message as failed). Also that the two copies' responders actually answer: needs `CHAT_MODEL`, the token and the leader lock in the sandbox (S6-P6).
- That the sandbox accounts sign in through `/api/v1/auth/connect` with only the `axion_dev` cookie (the Guard must have created the device approved for `sha256(dev)`; otherwise status 202 and every turn fails).
- That the preview server proxies `/api` for requests by IP (S6-P1) and that GET `.../messages?mark=0` returns `messages` with `seq`, `replyTo`, `author.kind`.

## Self-review
- No second parser; the line is checked with `personasFromStdout`. No aggregate. Token never in argv, prompt, log or line (tested, including a leaking answer).
- The question call gets nothing but the brief (tested for facts, titles, accounts, URL, token).
- The judge prompt contains no side word (tested with a word-boundary regex over prompt and rubric); a fresh nonce per call.

## Concerns
- `claudeEnv` includes `CLAUDE_CONFIG_DIR` and three DISABLE_* flags, as `cliChildEnv` does, so it is a few more than "PATH, HOME, the token and the proxy trio"; all are non-secret and copied from the server.
- A poll step of 1 s means an answer that arrives at 89.5 s and is first seen at 90.5 s counts failed (observed time, not server timestamps).
- Both sides' judge calls and the 2 concurrent GM calls use the one live account; if the account hits a usage limit mid-run, the effect is failed answers or judge errors on both sides, which the runner/verdict must treat as no verdict, not a regression (S6-R15 verdict rule is Task 4a's).
- The judge only sees the questions/answers, not the conversation continuity (each turn is posted in the same channel, so the GM has its history); fine for scoring.
