-- Evolution step 5 (the attacker). Expand-only: one new column with a default on the 0066 settings table; nothing is dropped, renamed or
-- altered, so the step 4 image keeps running on this schema. Settings › Evolution: the Attacker switch, off by default (S5-R7). Written by
-- the admin API (PUT /evolve/settings) and the host runner's mission CLI (`settings-set`, also the invalid-rate brake S5-R5); read by `config`.
alter table evolve_settings add column attacker_enabled boolean not null default false;
