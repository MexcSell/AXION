-- Evolution step 6 (the outcome check). Expand-only: two new columns with defaults on the 0066 settings table; nothing is dropped, renamed or
-- altered, so the step 5 image keeps running on this schema. Settings › Evolution: the Outcome check and the Chat check switches, both off by
-- default (S6-R7). Written by the admin API (PUT /evolve/settings) and the host runner's mission CLI (`settings-set`, also the error-rate brake
-- S6-R6); read by `config`.
alter table evolve_settings add column outcome_enabled boolean not null default false, add column chat_check_enabled boolean not null default false;
