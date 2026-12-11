-- Evolution step 16: down (re-runnable). Drops exactly what 0076 added, restores 0075's rules insert guard body and the narrower fn checks. A check is
-- re-added `not valid` only when rows with the new names exist (events cannot be deleted, so a down never rewrites them); new rows are checked either way.
drop index if exists evolve_step_events_plan_once;
drop index if exists evolve_step_requests_phase_once;
alter table evolve_step_requests drop constraint if exists evolve_step_requests_phase_attempt_check;
alter table evolve_step_requests drop column if exists attempt;
alter table evolve_step_requests drop column if exists phase;
alter table evolve_steps drop column if exists draft_rules;
alter table evolve_step_events drop constraint if exists evolve_step_events_fn_check;
alter table evolve_step_requests drop constraint if exists evolve_step_requests_fn_check;
do $$
begin
  if exists (select 1 from evolve_step_events where fn = 'plan') then
    alter table evolve_step_events add constraint evolve_step_events_fn_check check (fn in ('F1','F2','F3','F4','F5','F6','note')) not valid;
  else
    alter table evolve_step_events add constraint evolve_step_events_fn_check check (fn in ('F1','F2','F3','F4','F5','F6','note'));
  end if;
  if exists (select 1 from evolve_step_requests where fn in ('plan','stop')) then
    alter table evolve_step_requests add constraint evolve_step_requests_fn_check check (fn in ('F1','F2','F3','F4','F5','F6')) not valid;
  else
    alter table evolve_step_requests add constraint evolve_step_requests_fn_check check (fn in ('F1','F2','F3','F4','F5','F6'));
  end if;
end $$;
create or replace function evolve_step_rules_insert_guard() returns trigger language plpgsql as $$
declare
  st text;
  top int;
begin
  select state into st from evolve_steps where tenant_id = new.tenant_id and number = new.step_number for update;
  if st is null then
    raise exception 'evolve_step_rules: no such step';
  end if;
  if st not in ('draft','frozen') then
    raise exception 'evolve_step_rules: the step is closed or abandoned';
  end if;
  if exists (select 1 from evolve_bench_runs b where b.tenant_id = new.tenant_id and b.step_number = new.step_number) then
    raise exception 'evolve_step_rules: a bench run already carries this step, so its rules are final';
  end if;
  select coalesce(max(version), 0) into top from evolve_step_rules where tenant_id = new.tenant_id and step_number = new.step_number;
  if new.version <> top + 1 then
    raise exception 'evolve_step_rules: the next rules version is %', top + 1;
  end if;
  return new;
end $$;
