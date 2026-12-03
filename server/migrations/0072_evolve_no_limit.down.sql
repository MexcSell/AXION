-- Evolution step 9: down (re-runnable). Narrows the cycles CHECK back to 0067's 0..2 (this fails while a stored value is above 2, which is
-- correct: the step 8 image could not hold it), drops the weekly budget column and puts changes_per_day's column default back to 12.
alter table evolve_settings drop constraint if exists evolve_settings_bench_cycles_per_day_check;
alter table evolve_settings add constraint evolve_settings_bench_cycles_per_day_check check (bench_cycles_per_day between 0 and 2);
alter table evolve_settings drop column if exists bench_weekly_minutes;
alter table evolve_settings alter column changes_per_day set default 12;
