# Evolution ledgers (archived 2026-12-02)

Copies of the working ledgers from `.superpowers/sdd/` (git-ignored), kept here so they survive a clean checkout.

- `2026-12-01-step6-plan/`: step 6 (outcome metrics and simulated users). `progress.md` holds every ruling and parked finding.
- `2026-12-02-step7-plan/`: step 7 (strategy population and novelty archive). `progress.md` holds rulings S7-R1..R21,
  go-live (X `ff8057ee`, 2026-12-02 13:02Z) and the parked findings; `final-findings.md` and `final-fix-report.md` hold the final review.
- `2026-12-03-step8-plan/`: step 8 (the fair sequential judge). `progress.md` holds the ledger rulings, go-live (`4b1cd026`,
  2026-12-03 04:54Z) and the parked findings; `fix-wave.md`, `fix-wave-report.md` hold the final review's fix wave. Archived at the
  step 8 close. The `tN` ids in its briefs and reports are test-fixture ids from the committed runner tests.
- `2026-12-03-step9-plan/`: step 9 (0 = no limit, up to 20 cycles a day, `golive.sh`). `progress.md` holds the ledger rulings, the
  go-live (`11848936`, 2026-12-03 09:20Z, one `golive.sh` command) and the close; task and final reviews alongside.
- `2026-12-03-step10-plan/`: step 10 (make the 20 cycles count: pool turnover, run-1 bar 1/2). `progress.md` holds the ledger
  rulings, both go-live attempts (rejected `cc811fec`, live `40a76223` 2026-12-03 14:45Z) and the close; task and final reviews
  alongside.
- `2026-12-03-step11-plan/`: step 11 (approvals and go-lives at 20 cycles a day). `progress.md` holds the ledger rulings, the
  go-live (`394a5f73`, 2026-12-04 00:25Z, one `golive.sh` command) and the close; task, final and fix-wave reviews alongside.
- `step7-prep/`: notes taken before the step 7 design.

The review diffs were left out: each is `git diff <base>..<head>` for the range in its file name.

Status at archive time: step 7 is live, but its exit check, report, merge to main and `release_1.4.0` tag are not done.
The owner halted development and paused the runner at 2026-12-02 15:23:40Z.
