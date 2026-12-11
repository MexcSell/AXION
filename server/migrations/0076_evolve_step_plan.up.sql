-- Evolution step 16 (the plan of a step's phases, S16-R1..R3). Expand-only (C3): nullable columns and a unique index on the request table, a
-- nullable draft-rules column, two CHECKs widened by one word each (a drop and a re-add under the same name), one new unique partial index on the
-- events, and one guard function replaced (`create or replace`, no new trigger). Nothing is dropped, renamed or narrowed, so the step 15 image
-- (b321fbc8 and later) keeps running on this schema: it never names the new columns, its inserts leave them null, and it never writes `plan`.
-- No column holds a task id, a task text or a per-task result (S15-R9).

-- The draft's rules (schema 2, no pin field), stored with the draft; the owner's freeze reads them and files F1 with them (S16-R2).
alter table evolve_steps add column draft_rules jsonb check (draft_rules is null or jsonb_typeof(draft_rules) = 'object');

-- A request that belongs to a plan names its phase and attempt (S16-R1): both or neither. One request per (step, phase, attempt) makes the
-- runner's filing, and the owner's Retry, exactly-once.
alter table evolve_step_requests
  add column phase text check (phase in ('build','batchA','batchB','select','report')),
  add column attempt int check (attempt between 1 and 3),
  add constraint evolve_step_requests_phase_attempt_check check ((phase is null) = (attempt is null));
create unique index evolve_step_requests_phase_once on evolve_step_requests(tenant_id, step_number, phase, attempt) where phase is not null;

-- The function names widen: a request may be the plan's (`plan`, a retry of a screening phase) or the owner's `stop`; an event may be a `plan` event.
alter table evolve_step_requests drop constraint evolve_step_requests_fn_check;
alter table evolve_step_requests add constraint evolve_step_requests_fn_check check (fn in ('F1','F2','F3','F4','F5','F6','plan','stop'));
alter table evolve_step_events drop constraint evolve_step_events_fn_check;
alter table evolve_step_events add constraint evolve_step_events_fn_check check (fn in ('F1','F2','F3','F4','F5','F6','note','plan'));

-- Each mark of each attempt of each phase is written once (restarts of the runner cannot double a mark).
create unique index evolve_step_events_plan_once on evolve_step_events(tenant_id, step_number, (summary->>'phase'), (summary->>'attempt'), (summary->>'mark')) where fn = 'plan';

-- The rules insert guard of 0075, extended (S16-R3): the pool pin. The same trigger, a new function body. `frozen_by = 'runner'` marks the pool pin,
-- which only the runner's step-pin command writes; this repeats its checks in SQL on the jsonb, so a CLI bug cannot widen them.
--  - a runner version needs: the previous version is schema 2 with a build pool and no pin field; no runner version yet; the rules without
--    `pool` equal the previous version's; the pool without the three pin fields equals the previous pool; all three pin fields present;
--  - any other version whose build pool carries a pin field is refused (a human cannot write a pin);
--  - after a runner version no version is accepted (the pool is pinned, so the rules are final).
create or replace function evolve_step_rules_insert_guard() returns trigger language plpgsql as $$
declare
  st text;
  top int;
  prev jsonb;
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
  if exists (select 1 from evolve_step_rules r where r.tenant_id = new.tenant_id and r.step_number = new.step_number and r.frozen_by = 'runner') then
    raise exception 'evolve_step_rules: the pool is pinned, no later version is accepted';
  end if;
  if new.frozen_by = 'runner' then
    select rules into prev from evolve_step_rules where tenant_id = new.tenant_id and step_number = new.step_number and version = top;
    if prev is null or prev->>'schema' is distinct from '2' or prev#>>'{pool,source}' is distinct from 'build'
       or (prev->'pool') ?| array['poolSha256','poolCount','poolFileSha256'] then
      raise exception 'evolve_step_rules: a pool pin follows a schema 2 build pool without pins';
    end if;
    if new.rules->>'schema' is distinct from '2' or new.rules#>>'{pool,source}' is distinct from 'build'
       or not ((new.rules->'pool') ?& array['poolSha256','poolCount','poolFileSha256']) then
      raise exception 'evolve_step_rules: a pool pin carries all three pin fields';
    end if;
    if (new.rules - 'pool') is distinct from (prev - 'pool')
       or ((new.rules->'pool') - '{poolSha256,poolCount,poolFileSha256}'::text[]) is distinct from (prev->'pool') then
      raise exception 'evolve_step_rules: a pool pin differs from the previous version in the pin fields only';
    end if;
  elsif new.rules#>>'{pool,source}' = 'build' and (new.rules->'pool') ?| array['poolSha256','poolCount','poolFileSha256'] then
    raise exception 'evolve_step_rules: only the runner writes a pool pin';
  end if;
  return new;
end $$;
