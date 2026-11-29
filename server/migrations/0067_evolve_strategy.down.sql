-- Evolution step 4: down (re-runnable). Drops only what 0067 created: the three tables (their indexes go with them) and the four columns.
alter table evolve_changes drop column if exists strategy_version;
alter table evolve_settings drop column if exists last_rollback_at;
alter table evolve_settings drop column if exists bench_cycles_per_day;
alter table evolve_settings drop column if exists self_improve_enabled;
drop table if exists evolve_bench_results;
drop table if exists evolve_bench_runs;
drop table if exists evolve_strategies;
