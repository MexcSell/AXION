-- Evolution step 8: down (re-runnable). Narrows the purpose CHECK back to 0070's four and drops the four columns 0071 added; runs that use
-- the new purposes (repeat, rejudge) are removed first, since the narrow CHECK could not hold them (their results go with them: on delete cascade).
delete from evolve_bench_runs where purpose in ('repeat','rejudge');
alter table evolve_bench_runs drop constraint if exists evolve_bench_runs_purpose_check;
alter table evolve_bench_runs add constraint evolve_bench_runs_purpose_check check (purpose in ('cycle','manual','aa','seed'));
alter table evolve_population drop column if exists runs;
alter table evolve_population drop column if exists mean_solved;
alter table evolve_population drop column if exists rejudged_at;
alter table evolve_population drop column if exists rejudge_reason;
