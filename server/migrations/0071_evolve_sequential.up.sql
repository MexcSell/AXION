-- Evolution step 8 (a fair, sequential judge). Expand-only: a widening of one CHECK on a 0067 table and four nullable columns on a 0070 table;
-- nothing is dropped, renamed or narrowed, so the step 7 image keeps running on this schema (it never writes the new values and names the
-- columns it reads; a step 8 runner against it fails closed, since its config answers no `sequential: true`).
-- Written by the host runner's mission CLI (bench-start, population-set, strategy-rejudge); read by GET /evolve/population and the runner.

-- Bench runs gain the purposes `repeat` (a child's or the active's repeat run on a task subset, S8-R5) and `rejudge` (the one re-judge of a
-- pool member, S8-R11). The CHECK is widened (drop, then re-add the same name on the same table: the c80 lint exception, 0064 and 0070).
alter table evolve_bench_runs drop constraint evolve_bench_runs_purpose_check;
alter table evolve_bench_runs add constraint evolve_bench_runs_purpose_check check (purpose in ('cycle','manual','aa','seed','repeat','rejudge'));

-- A member's runs and mean solved count over them (aggregates only, anti-gaming; train_solved stays the first full run's count), and the
-- once-per-member-per-base re-judge mark with its reason (S8-R10, S8-R11). Null on an older row.
alter table evolve_population add column runs int check (runs >= 1);
alter table evolve_population add column mean_solved double precision check (mean_solved >= 0);
alter table evolve_population add column rejudged_at timestamptz;
alter table evolve_population add column rejudge_reason text check (length(rejudge_reason) <= 600);
