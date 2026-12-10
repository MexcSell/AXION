-- Evolution step 15: down (re-runnable). Drops exactly what 0075 added: the three stamp triggers, the index, the check and the three columns of
-- evolve_bench_runs, the four step tables (their triggers go with them) and the guard functions. The stamps go with their columns.
drop trigger if exists evolve_step_stamp_delete_guard on evolve_bench_runs;
drop trigger if exists evolve_step_stamp_update_guard on evolve_bench_runs;
drop trigger if exists evolve_step_stamp_guard on evolve_bench_runs;
drop index if exists evolve_bench_runs_step;
alter table evolve_bench_runs drop constraint if exists evolve_bench_runs_step_stamp_check;
alter table evolve_bench_runs drop column if exists step_batch;
alter table evolve_bench_runs drop column if exists rules_sha256;
alter table evolve_bench_runs drop column if exists step_number;
drop table if exists evolve_step_requests;
drop table if exists evolve_step_events;
drop table if exists evolve_step_rules;
drop table if exists evolve_steps;
drop function if exists evolve_step_stamp_delete_guard();
drop function if exists evolve_step_stamp_guard();
drop function if exists evolve_step_events_insert_guard();
drop function if exists evolve_step_events_guard();
drop function if exists evolve_step_rules_guard();
drop function if exists evolve_step_rules_insert_guard();
drop function if exists evolve_step_state_guard();
