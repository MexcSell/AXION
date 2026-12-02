# Task 0 report: measure shapes and the first journey contract

Commit: see `git log -1` on evolve-step6, subject `evolve(6/0): measure shapes and the journey contract`.

## Implemented
- `evolve/guard/measure-types.ts`: all types, `MEASURE_BOUNDS`, `JOURNEYS_RESULT_MARK`, `PERSONAS_RESULT_MARK`, `JourneyContract`, `parseContract`, `contractMarkers`, `roundOrder` (verbatim from the brief).
- `evolve/guard/measure-types.test.ts`: the four named tests.
- `evolve/outcomes/journey-contract.json`: 6-journey draft (overview, missions -> mission, agents -> agent profile, evolution `/evolve`, settings, gm-chat post on `/overview`). Routes checked against web/src/App.tsx (`/overview`, `/missions`, `/agents`, `/evolve`, `/settings`). Markers: overview-ready, missions-ready, mission-row, mission-ready, agents-ready, agent-row, agent-profile-ready, evolve-ready, settings-ready, chat-ready, chat-answered. No `data-journey` attributes exist in web/src yet (Task 2).

## TDD
- RED: `node --test evolve/guard/measure-types.test.ts` -> fail, `ERR_MODULE_NOT_FOUND ... measure-types.ts` (module not yet written; expected).
- GREEN: `node --test evolve/guard/*.test.ts` -> tests 205, pass 205, fail 0 (201 before + 4).

## Choices
- Marker rule: ready/open/then/sent use the same regex as names, `/^[a-z][a-z0-9-]{1,40}$/` (so they are safe in a CSS attribute selector). `post` must be a boolean.
- Unknown keys are refused at top level and per journey; the first problem throws an Error naming the journey index and name.
- `open`/`then`/`post`/`sent` semantics are documented in the type's doc comment (open = element to click, then = marker after it, post = send a chat message, sent = marker once the reply arrived). Task 2 may reshape the JSON, not the parse rules (PF-1).
- `roundOrder(0)` returns `[]`; negative counts clamp to 0.
- Duplicate marker values across journeys are allowed (contractMarkers dedupes).

## Self-review
- Erasable TS only; no I/O; matches brief signatures. Parsed output copies only known fields, so optional fields are absent (not undefined) when not given.
- No concerns.
