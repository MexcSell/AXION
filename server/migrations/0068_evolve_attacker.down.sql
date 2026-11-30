-- Evolution step 5: down (re-runnable). Drops only the column 0068 added.
alter table evolve_settings drop column if exists attacker_enabled;
