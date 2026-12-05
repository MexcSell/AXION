-- Evolution step 13 (screening the reserve). Expand-only: a widening of one CHECK on a 0067 table; nothing is dropped, renamed or narrowed, so
-- the step 12 image keeps running on this schema (it never writes the new value; a step 13 runner against it fails closed, since its config
-- answers no `screening: true`).
-- Written by the host runner's mission CLI (bench-start); read by bench-task-counts, bench-usage and GET /evolve/bench-runs.

-- Bench runs gain the purpose `screen` (the active's train run on the reserve tasks in an idle tick, S13-R2). The CHECK is widened (drop, then
-- re-add the same name on the same table: the c80 lint exception, 0064, 0070 and 0071).
alter table evolve_bench_runs drop constraint evolve_bench_runs_purpose_check;
alter table evolve_bench_runs add constraint evolve_bench_runs_purpose_check check (purpose in ('cycle','manual','aa','seed','repeat','rejudge','screen'));
