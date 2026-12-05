-- Evolution step 13: down (re-runnable). Narrows the purpose CHECK back to 0071's six; runs that use the new purpose (screen) are removed first,
-- since the narrow CHECK could not hold them (their results go with them: on delete cascade).
delete from evolve_bench_runs where purpose = 'screen';
alter table evolve_bench_runs drop constraint if exists evolve_bench_runs_purpose_check;
alter table evolve_bench_runs add constraint evolve_bench_runs_purpose_check check (purpose in ('cycle','manual','aa','seed','repeat','rejudge'));
