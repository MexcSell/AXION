-- Evolution step 7: down (re-runnable). Drops the three tables 0070 created and narrows the two CHECKs back; rows that use the new values
-- (raced-out, aa, seed) are removed first, since the narrow CHECK could not hold them.
delete from evolve_bench_runs where state = 'raced-out' or purpose in ('aa','seed');
alter table evolve_bench_runs drop constraint if exists evolve_bench_runs_purpose_check;
alter table evolve_bench_runs add constraint evolve_bench_runs_purpose_check check (purpose in ('cycle','manual'));
alter table evolve_bench_runs drop constraint if exists evolve_bench_runs_state_check;
alter table evolve_bench_runs add constraint evolve_bench_runs_state_check check (state in ('running','done','stopped','error'));
drop table if exists evolve_bench_margins;
drop table if exists evolve_selections;
drop table if exists evolve_population;
