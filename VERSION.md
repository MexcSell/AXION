# AXION versions

**Current release:** 1.10.0 (2026-12-06, tag `release_1.10.0`)
**In progress:** 1.11.0, evolution step 14 (see [Unreleased](#unreleased-1110))

## How versions work

- AXION uses `MAJOR.MINOR.PATCH`. Every release is a tag `release_<version>` on `main` with a matching GitHub release.
- **MINOR:** one per completed evolution step (or, before step 6, one per development phase). This is the normal release.
- **PATCH:** a fix released between steps, with no new step.
- **MAJOR:** reserved for a change that breaks how AXION is installed or run. None so far.
- Changes the runner's agents make on their own go live continuously through the Guard. They are summarised in the release
  that first includes them on `main`. Version notes never name a mission, task or check that a benchmark task is built from
  (the runner's scrubber is the test).

### At every release

1. Move the [Unreleased](#unreleased-1110) section below to a new dated entry, and start a new empty Unreleased section.
2. Update **Current release** above and the version line in [README.md](README.md).
3. Update anything in [README.md](README.md) that the release changed (features, layout, how to run).
4. Push `main`, tag `release_<version>`, and publish the GitHub release with the same notes.

## Unreleased (1.11.0)

**Evolution step 14: power with headroom.** In progress: go-live 1 and go-live 2 are live; the binding check on 16 runs is
pending. Design: `web/docs/evolve/2026-12-06-step14-design.md`.

- **Fresh benchmark tasks:** a build on a separate trial Guard turned recent live changes into new candidate tasks. 38 of
  them form reserve v2 (`evolve/bench/reserve.json`); step 13's reserve is kept as `reserve-v1.json`.
- **Screening:** the runner ran each reserve task 3 times in idle time, under its own 200-minute cap (114 of 114 results).
- **Task set v5** (`evolve/bench/tasks.json`): 16 train tasks chosen by the step 13 rule, fixed in advance. All 16 were observed
  to vary between runs (v4: 13). v4 is kept as `tasks-v4.json`, and every older set stays off-limits to strategies.
- **Budget fixes:** the weekly bench minimum is now 120 minutes (0 still means no limit; migration 0074), and a cycle reserves
  110 minutes, enough for a full 16-task cycle.
- **Runner-built improvements** since 1.10.0: stale and loading states, filters, undo and focus fixes on several pages, each
  measured after it went live.

## Released

| Version | Date | What it brought |
| --- | --- | --- |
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
