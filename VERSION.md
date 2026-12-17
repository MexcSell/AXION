# AXION versions

**Current release:** 1.13.0 (2026-12-18, tag `release_1.13.0`)
**In progress:** 1.14.0, evolution step 17 (see [Unreleased](#unreleased-1140))

## How versions work

- AXION uses `MAJOR.MINOR.PATCH`. Every release is a tag `release_<version>` on `main` with a matching GitHub release.
- **MINOR:** one per completed evolution step (or, before step 6, one per development phase). This is the normal release.
- **PATCH:** a fix released between steps, with no new step.
- **MAJOR:** reserved for a change that breaks how AXION is installed or run. None so far.
- Changes the runner's agents make on their own go live continuously through the Guard. They are summarised in the release
  that first includes them on `main`. Version notes never name a mission, task or check that a benchmark task is built from
  (the runner's scrubber is the test).

### At every release

1. Move the [Unreleased](#unreleased-1140) section below to a new dated entry, and start a new empty Unreleased section.
2. Update **Current release** above and the version line in [README.md](README.md).
3. Update anything in [README.md](README.md) that the release changed (features, layout, how to run).
4. Push `main`, tag `release_<version>`, and publish the GitHub release with the same notes.

## Unreleased (1.14.0)

**Evolution step 17.** Built, not live yet. Planned: a patrol that runs fixed checks every ten minutes and keeps a
ledger of findings that close themselves after a fix, the lineage of every artifact a mission makes, and a fix so that a
mission title is never read as a usage-limit error.

## 1.13.0 (2026-12-18)

**Evolution step 16: Steps continue from the website on their own.** Seven of the eight exit checks pass. Check 6 fails on one item: a step text stored before the build names a mission that the build later made a task source. Report: `web/docs/evolve/step16-report.md`.

- A frozen step follows its plan by itself: build, batch A, batch B, select and report, then it waits for the owner's close; nobody acted on step 16 between its freeze and ready
- The build runs in its own systemd unit on a trial root the runner sets up; its pool is pinned into the step's rules as version 2, and the database refuses any other change to frozen rules
- From Evolution › Steps the owner freezes a step, retries a failed phase, abandons or closes it; the page shows the phase map, where the step stands and its result text
- The selection (F3) and the step's result text (F6) run as phases of the plan
- Measured: 41 qualified tasks, 3 with a mid-range solve rate where about 12 are needed, so the candidate task set does not ship (power at +0.15 per task: 31% against the 50% target)
- **Runner-built improvements** since the previous release: 41 changes, 40 measured as kept after they went live.
- On `main` but not live yet: an administrator can turn a GM mission draft in chat into an Improve AXION mission. It goes
  live with a later step.

## 1.12.0 (2026-12-11)

**Evolution step 15: The parts of a step move into AXION.** All ten exit checks pass. Report: `web/docs/evolve/step15-report.md`.

- The six parts of a step run inside AXION: the design and its rules frozen before data (F1), the trial-Guard build and screening (F2), the calibration (F3), the scope report and model review (F4), the go-live line (F5) and the release texts (F6)
- Evolution › Steps shows each step, its frozen rules, the function timeline and the go-live line; an administrator can request a freeze or a run, and the runner carries it out
- The step tables are append-only where it matters: rules versions cannot change, no new version after a stamped run, states only move forward (migration 0075)
- Screening under a step's rules: batches A and B with early stop, a 600-minute total cap and a 240-minute daily cap
- Measured: the pool had 3 mid-range tasks (1 confirmed), so no task set v6 ships; the power problem from step 14 remains
- **Runner-built improvements** since the previous release: 21 changes, all measured as kept after they went live.

## 1.11.0 (2026-12-10)

**Evolution step 14: power with headroom.** Seven of the eight exit checks pass. The power check fails, and the report says
so plainly. Report: `web/docs/evolve/step14-report.md`. Design: `web/docs/evolve/2026-12-06-step14-design.md`.

- **Fresh benchmark tasks:** a build on a separate trial Guard turned recent live changes into new candidate tasks. 38 of
  them form reserve v2 (`evolve/bench/reserve.json`); step 13's reserve is kept as `reserve-v1.json`.
- **Screening:** the runner ran each reserve task 3 times in idle time, under its own 200-minute cap (114 of 114 results).
- **Task set v5** (`evolve/bench/tasks.json`): 16 train tasks chosen by the step 13 rule, fixed in advance. All 16 had varied in
  the counts used to choose them (v4: 13); on v5's own runs most did not (see below). v4 is kept as `tasks-v4.json`, and every older set stays off-limits to strategies.
- **Budget fixes:** the weekly bench minimum is now 120 minutes (0 still means no limit; migration 0074), and a cycle reserves
  110 minutes, enough for a full 16-task cycle.
- **The binding calibration** (`evolve/bench/calibration.json`): v5's first 16 train runs. A worse or an equal strategy
  almost never passes, but on these runs most tasks are solved every time. A better strategy therefore rarely passes either,
  below both the power target and the "+0.30" bound. The installed judge bars stay as they are. The cause, too few
  screening runs per task, is step 15's first job.
- **Runner-built improvements** since 1.10.0: 45 changes, all measured as kept after they went live. They include stale and
  loading states, filters, undo and focus fixes on several pages, and Job Search filters that live in the address bar.

## Released

| Version | Date | What it brought |
| --- | --- | --- |
| [1.12.0](https://github.com/MexcSell/AXION/releases/tag/release_1.12.0) | 2026-12-11 | Evolution step 15: the six parts of a step run inside AXION (rules frozen before data, trial build and screening, calibration, review, go-live line, release texts) and show in Evolution › Steps; no v6 (too few mid-range tasks) |
| [1.11.0](https://github.com/MexcSell/AXION/releases/tag/release_1.11.0) | 2026-12-10 | Evolution step 14: fresh benchmark tasks (reserve v2), screening, task set v5, budget fixes; the power check failed and is reported |
| [1.10.0](https://github.com/MexcSell/AXION/releases/tag/release_1.10.0) | 2026-12-06 | Evolution step 13: an informative train set (v4), screening of reserve tasks, a re-judge budget sized for 16 tasks, power as a stated goal |
| [1.9.0](https://github.com/MexcSell/AXION/releases/tag/release_1.9.0) | 2026-12-05 | Evolution step 12: task set v3 (16 train, 8 holdout), every older set off-limits, stricter judge bars |
| [1.8.0](https://github.com/MexcSell/AXION/releases/tag/release_1.8.0) | 2026-12-04 | Evolution step 11: approvals and go-lives at 20 cycles a day; `approve --wait`; a go-live can be rerun after a failure |
| [1.7.0](https://github.com/MexcSell/AXION/releases/tag/release_1.7.0) | 2026-12-03 | Evolution step 10: pool turnover, a half-task run-1 bar, repeat runs for near misses |
| [1.6.0](https://github.com/MexcSell/AXION/releases/tag/release_1.6.0) | 2026-12-03 | Evolution step 9: 0 = no limit, up to 20 cycles a day, one-command go-live (`evolve/golive.sh`) |
| [1.5.0](https://github.com/MexcSell/AXION/releases/tag/release_1.5.0) | 2026-12-03 | Evolution step 8: a fair sequential judge (means over several runs, calibrated bars) |
| [1.4.0](https://github.com/MexcSell/AXION/releases/tag/release_1.4.0) | 2026-12-02 | Evolution step 7: a population of strategies with a novelty archive |
| [1.3.0](https://github.com/MexcSell/AXION/releases/tag/release_1.3.0) | 2026-12-02 | Evolution step 6: outcome metrics and simulated users; bad changes revert themselves |
| [1.2.0](https://github.com/MexcSell/AXION/releases/tag/release_1.2.0) | 2026-12-01 | Autonomous evolution steps 1–5 (Guard, Workshop runner, ideas, self-improvement, attacker), live models and chat, Phase A |
| [1.1.0](https://github.com/MexcSell/AXION/releases/tag/release_1.1.0) | 2026-11-24 | The 30-hour improvement loop and Phase 2 (cycles c01–c99) |
| [1.0.0](https://github.com/MexcSell/AXION/releases/tag/release_1.0.0) | 2026-11-21 | First release: web app, Fastify + PostgreSQL server, missions, approvals, agents (nothing executes yet) |

Full notes for each release are on its GitHub release page. Step reports are in `web/docs/evolve/step<N>-report.md`.
