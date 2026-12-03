-- Evolution step 9 ("0 = no limit"). Expand-only for the step 8 image: it widens one CHECK, adds one column with a default and changes one
-- column default; nothing is dropped, renamed or narrowed for the rows it reads and writes (it never writes more than 2 cycles a day, and it does
-- not name the new column). Written by the admin API (PUT /evolve/settings) and the host runner's mission CLI (settings-set); read by the runner.

-- Cycles per UTC day: 0..20 (0 = no limit, S9-R1/S9-R2; it was 0..2). The CHECK keeps the name Postgres gave 0067's inline check
-- (drop, then re-add the same name on the same table, as 0071 did for the purpose check).
alter table evolve_settings drop constraint evolve_settings_bench_cycles_per_day_check;
alter table evolve_settings add constraint evolve_settings_bench_cycles_per_day_check check (bench_cycles_per_day between 0 and 20);

-- The weekly bench budget in engineer minutes (S9-R6): 0 = no limit, else 60..10080 (one week). Default 240, the host's old constant.
alter table evolve_settings add column bench_weekly_minutes int not null default 240 check (bench_weekly_minutes = 0 or bench_weekly_minutes between 60 and 10080);

-- A row first written by a patch without changes_per_day used to get 12 (0066) while the API default is 48 (S9-R4c).
alter table evolve_settings alter column changes_per_day set default 48;
