-- Evolution step 14: down (re-runnable). The weekly CHECK goes back to 0072's 0 or 60..10080 (every stored value fits it: raised values stay 120).
alter table evolve_settings drop constraint if exists evolve_settings_bench_weekly_minutes_check;
alter table evolve_settings add constraint evolve_settings_bench_weekly_minutes_check check (bench_weekly_minutes = 0 or bench_weekly_minutes between 60 and 10080);
