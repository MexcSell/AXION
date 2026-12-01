-- Evolution step 6: down (re-runnable). Drops only the columns 0069 added.
alter table evolve_settings drop column if exists outcome_enabled, drop column if exists chat_check_enabled;
