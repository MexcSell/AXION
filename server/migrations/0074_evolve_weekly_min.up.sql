-- Evolution step 14 (the budget fixes, S14-R7 M2). The weekly bench budget's smallest non-zero value rises from 60 to 120 engineer minutes: a
-- cycle reserves 110 (the runner's POPULATION.cycleReserveMin), so a budget of 60..109 could never start one. 0 (no limit) stays valid.
-- Written by the admin API (PUT /evolve/settings) and the host runner's mission CLI (settings-set); read by the runner.

-- A stored 1..119 is raised to 120 first (live holds 0, so nothing there changes), so the new CHECK holds for every existing row.
update evolve_settings set bench_weekly_minutes = 120 where bench_weekly_minutes between 1 and 119;

-- The CHECK keeps the name Postgres gave 0072's inline column check (drop, then re-add the same name on the same table, as 0072 did for the
-- cycles check and 0073 for the purpose check).
alter table evolve_settings drop constraint evolve_settings_bench_weekly_minutes_check;
alter table evolve_settings add constraint evolve_settings_bench_weekly_minutes_check check (bench_weekly_minutes = 0 or bench_weekly_minutes between 120 and 10080);
