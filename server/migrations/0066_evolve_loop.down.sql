-- Evolution step 3: down (re-runnable). Drops only the five tables 0066 created (their index goes with evolve_changes).
drop table if exists evolve_reverts;
drop table if exists evolve_thumbs;
drop table if exists evolve_runner_status;
drop table if exists evolve_changes;
drop table if exists evolve_settings;
