# AXION — the Agent Company OS

AXION runs a company of AI agents. You give it missions; a GM agent staffs them from an organisation of specialist agents,
the agents plan and work in conversations, and you approve the decisions that matter. AXION also improves itself: its
agents propose, build and test changes to AXION's own code, and a Guard decides what goes live.

**Version:** 1.13.0 (2026-12-18); 1.14.0 in progress. See [VERSION.md](VERSION.md) for the release history.

## What it does

- **Missions workspace:** each mission has a hierarchy of agents, conversations, tasks, approvals, artifacts, a timeline and
  results. A server-side state machine moves missions through their phases.
- **Agents and organisation:** an agent registry with immutable versions, an org graph, departments, capability coverage,
  mentoring plans, and org change proposals with dry run, approval and rollback.
- **Approvals and notifications:** risk-tiered approvals, an inbox with pending and resolved tabs, and a durable event log
  with live updates (SSE).
- **Chat:** private GM, administrator and agent channels, answered by a cloud model the administrator picks in Settings.
- **Models:** cloud model providers, a playground, and a router that replaces an unusable model.
- **Plug-ins:** Job Search (sites, jobs, bids, profile documents).
- **News:** a news tab in Notifications, filled by hand or by the agents.
- **Accounts:** sign-in with administrator approval of users and devices. The first account becomes the administrator.
- **Interface:** a React app with four skins (Luminous, Flat, Pretty, Fancy), each in light and dark, and contextual `?` help on
  every page. Pages are built to fit on one screen.

## How AXION improves itself

The evolution system lives in `evolve/` and runs on the host next to the live site.

- **Guard** (`evolve/guard`): the live site runs in Docker as blue and green slots behind a front proxy. Every change is
  built, tested, migrated, switched and watched, and rolled back if it fails. Protected areas (auth, migrations, the Guard,
  tests, deployment) need the owner's approval.
- **Runner** (`evolve/runner`): agents write changes in an isolated workshop container. The GM proposes ideas, an engineer
  builds them, a proof check makes sure new tests fail on the old code, and an attacker tries to break the change before it
  goes live.
- **Outcome checks** (`evolve/outcomes`): after a change goes live, browser journeys and simulated chat users compare the new
  version with the old one. A change that makes things worse is reverted automatically.
- **Self-improvement:** the agents' working method is a versioned strategy. A small population of strategies competes on a
  replay benchmark (`evolve/bench`) built from real past changes, and a calibrated sequential judge decides when a new
  strategy replaces the active one.
- **Limits:** changes per day, minutes per change, cycles per day and bench minutes per week are set in Settings ›
  Evolution (0 means no limit). After an account hits its usage limit, the bench waits 24 hours so live chat recovers first.
- **Steps** (`evolve/runner/steps`): the parts of an evolution step run inside AXION. A step's design and rules are frozen
  before any data comes in; then the runner builds and screens benchmark tasks on a trial Guard, does the calibration math,
  writes scope reports and a model review, prepares the go-live line the owner runs as root, and writes the release texts.
  Evolution › Steps shows each step and lets an administrator request a freeze or a run.
  A frozen step follows its plan of phases (build, batch A, batch B, select, report) by itself: the build runs in its own
  systemd unit, the pool it builds is pinned into the step's rules, and the step stops at "ready" for the owner's close.
  From the page the owner can also retry a failed phase, abandon a step or close it.

Each evolution step has a design, a plan and a report in `web/docs/evolve/`.

## Repository layout

| Path | Contents |
| --- | --- |
| `web/` | React 19 + Vite + TypeScript client, browser check scripts (`web/scripts/`), docs (`web/docs/`) |
| `server/` | Fastify + PostgreSQL API, SQL migrations (`server/migrations/`), tests |
| `shared/contracts/` | Types and limits shared by the server, the web app and the runner |
| `evolve/` | Guard, runner, benchmark, outcome checks, install and go-live scripts |
| `update/` | The owner's specifications and update requests |

## Run it

Requirements: Node.js 24, PostgreSQL 16, and Docker for the evolution system.

```bash
# API on 127.0.0.1:5191 (migrates on start); configuration in server/.env, see server/README.md
cd server && npm ci && npm start

# Web app on 127.0.0.1:5190, in a second terminal from the repository root
cd web && npm ci && npm run build && npm start
```

- Configuration, databases and cloud model tokens: [server/README.md](server/README.md). Secrets live in `.env` files with
  mode 600 and are never committed.
- Web app details and browser checks: [web/README.md](web/README.md).
- The evolution system is installed on the host with `evolve/install.sh` and updated with `evolve/golive.sh`. Both need root.

## Tests

```bash
cd server && npx vitest run               # server (needs TEST_DATABASE_URL)
cd evolve/runner && node --test --experimental-strip-types *.test.ts
cd evolve/guard && node --test --experimental-strip-types *.test.ts
cd evolve && node --test --experimental-strip-types bench/*.test.ts outcomes/*.test.ts
cd web && npx tsc --noEmit -p . && ./scripts/api-e2e.sh <script.mjs>   # browser checks on a fresh API
```

## Notices

Third-party components and their licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
