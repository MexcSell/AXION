-- Evolution step 15 (a step's parts move into AXION, S15-R1 and S15-R2). Expand-only (C3): four new tables, three nullable columns with their
-- checks and one partial index on a 0067 table, and new triggers; nothing is dropped, renamed or narrowed, so the step 14 image keeps running
-- on this schema (it never names the new columns, and the stamp check fires only on a bench run whose step_number is set, which it never sets).
-- Written by the admin API /evolve/steps (server/src/evolve-loop/steps.ts) and by the host runner's mission CLI (step-*, bench-start's stamp);
-- read by the Steps tab and the runner. Aggregates only (S15-R9): no column here holds a task id, a task text or a per-task result.

-- One row per step and tenant: the design (stored `pending-scrub` until the runner publishes its scrubbed text, S15-R3), its author, the
-- state (forward only) and `golive` (the controller's git-dir and incoming ref, set by the CLI only, S15-R7).
create table evolve_steps (
  tenant_id text not null references tenants(id) on delete cascade,
  number int not null check (number between 1 and 9999),
  title text not null check (length(title) between 1 and 120),
  goal text not null check (length(goal) between 1 and 600),
  design_md text check (length(design_md) <= 100000),
  design_state text not null default 'pending-scrub' check (design_state in ('pending-scrub','published')),
  design_by text,
  state text not null default 'draft' check (state in ('draft','frozen','closed','abandoned')),
  golive jsonb check (golive is null or jsonb_typeof(golive) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, number)
);

-- One immutable row per rules version (1, 2, ...): the StepRules object, the sha256 of its canonical JSON, the code pins (path -> git blob
-- sha) and who froze it. A step's rules are its highest version.
create table evolve_step_rules (
  tenant_id text not null,
  step_number int not null,
  version int not null check (version >= 1),
  rules jsonb not null check (jsonb_typeof(rules) = 'object'),
  rules_sha256 text not null check (rules_sha256 ~ '^[0-9a-f]{64}$'),
  code_pins jsonb not null default '{}' check (jsonb_typeof(code_pins) = 'object'),
  frozen_at timestamptz not null default now(),
  frozen_by text not null check (length(frozen_by) between 1 and 120),
  primary key (tenant_id, step_number, version),
  foreign key (tenant_id, step_number) references evolve_steps(tenant_id, number)
);

-- What the step functions reported: a summary of aggregates (numbers, booleans, short strings, number lists) and a scrubbed text.
create table evolve_step_events (
  id bigserial primary key,
  tenant_id text not null,
  step_number int not null,
  at timestamptz not null default now(),
  fn text not null check (fn in ('F1','F2','F3','F4','F5','F6','note')),
  actor text not null check (actor in ('runner','owner','controller')),
  summary jsonb not null default '{}' check (jsonb_typeof(summary) = 'object'),
  text_md text check (length(text_md) <= 200000),
  foreign key (tenant_id, step_number) references evolve_steps(tenant_id, number)
);
create index evolve_step_events_recent on evolve_step_events(tenant_id, step_number, at desc, id desc);

-- The owner's requests for the runner: a function from the allow-list and its typed parameters (the route validates them, the runner again).
create table evolve_step_requests (
  id text primary key check (length(id) between 1 and 80),
  tenant_id text not null,
  step_number int not null,
  fn text not null check (fn in ('F1','F2','F3','F4','F5','F6')),
  params jsonb not null default '{}' check (jsonb_typeof(params) = 'object'),
  state text not null default 'pending' check (state in ('pending','claimed','done','refused')),
  reason text check (length(reason) <= 300),
  requested_by text not null check (length(requested_by) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (tenant_id, step_number) references evolve_steps(tenant_id, number)
);
create index evolve_step_requests_recent on evolve_step_requests(tenant_id, step_number, created_at desc);

-- A bench run that a step's rules govern carries the step, the rules hash and the batch (S15-R2): all three or none.
alter table evolve_bench_runs
  add column step_number int check (step_number between 1 and 9999),
  add column rules_sha256 text check (rules_sha256 ~ '^[0-9a-f]{64}$'),
  add column step_batch text check (step_batch in ('A','B')),
  add constraint evolve_bench_runs_step_stamp_check check ((step_number is null) = (rules_sha256 is null) and (step_number is null) = (step_batch is null));
create index evolve_bench_runs_step on evolve_bench_runs(tenant_id, step_number) where step_number is not null;

-- ---- The DB rules (S15-R2). Each guard takes the step row's lock, so a freeze and a stamp in two transactions are ordered.

-- The state moves only forward (draft -> frozen -> closed or abandoned; a draft may be abandoned), frozen needs a rules version, there is no
-- unfreeze, and the design is locked once the first rules version exists.
create function evolve_step_state_guard() returns trigger language plpgsql as $$
begin
  if new.tenant_id is distinct from old.tenant_id or new.number is distinct from old.number then
    raise exception 'evolve_steps: a step keeps its tenant and number';
  end if;
  if new.state is distinct from old.state then
    if not ((old.state = 'draft' and new.state in ('frozen','abandoned')) or (old.state = 'frozen' and new.state in ('closed','abandoned'))) then
      raise exception 'evolve_steps: the state moves only forward (draft, frozen, then closed or abandoned)';
    end if;
    if new.state = 'frozen' and not exists (select 1 from evolve_step_rules r where r.tenant_id = new.tenant_id and r.step_number = new.number) then
      raise exception 'evolve_steps: a step is frozen only with a rules version';
    end if;
  end if;
  if new.design_md is distinct from old.design_md and exists (select 1 from evolve_step_rules r where r.tenant_id = old.tenant_id and r.step_number = old.number) then
    raise exception 'evolve_steps: the design is locked once the first rules version exists';
  end if;
  return new;
end $$;
create trigger evolve_step_state_guard before update on evolve_steps for each row execute function evolve_step_state_guard();

-- A new rules version: the step is a draft or frozen, no bench run carries the step yet (after the first stamped run the rules are final), and
-- the version is the next one.
create function evolve_step_rules_insert_guard() returns trigger language plpgsql as $$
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
create trigger evolve_step_rules_insert_guard before insert on evolve_step_rules for each row execute function evolve_step_rules_insert_guard();

-- Rules versions are immutable rows (S15-R2).
create function evolve_step_rules_guard() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only: a rules version is never changed or removed', tg_table_name;
end $$;
create trigger evolve_step_rules_guard before update or delete on evolve_step_rules for each row execute function evolve_step_rules_guard();
create trigger evolve_step_rules_truncate_guard before truncate on evolve_step_rules for each statement execute function evolve_step_rules_guard();

-- Events are append-only (S15-R1).
create function evolve_step_events_guard() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only: an event is never changed or removed', tg_table_name;
end $$;
create trigger evolve_step_events_guard before update or delete on evolve_step_events for each row execute function evolve_step_events_guard();
create trigger evolve_step_events_truncate_guard before truncate on evolve_step_events for each statement execute function evolve_step_events_guard();

-- An event's summary holds aggregates only (S15-R9): at most 40 plain keys, each a number, a boolean, a string of at most 80 characters or a
-- list of at most 500 numbers.
create function evolve_step_events_insert_guard() returns trigger language plpgsql as $$
begin
  if (select count(*) from jsonb_object_keys(new.summary)) > 40 or exists (
    select 1 from jsonb_each(new.summary) e
     where e.key !~ '^[A-Za-z][A-Za-z0-9_]{0,39}$'
        or not (jsonb_typeof(e.value) in ('number','boolean')
          or (jsonb_typeof(e.value) = 'string' and length(e.value #>> '{}') <= 80)
          or (jsonb_typeof(e.value) = 'array' and jsonb_array_length(e.value) <= 500
              and not exists (select 1 from jsonb_array_elements(e.value) as x(v) where jsonb_typeof(x.v) <> 'number')))) then
    raise exception 'evolve_step_events: a summary holds numbers, booleans, short strings or number lists only';
  end if;
  return new;
end $$;
create trigger evolve_step_events_insert_guard before insert on evolve_step_events for each row execute function evolve_step_events_insert_guard();

-- The stamp: a run's step, hash and batch are set once and never changed or removed, and the hash is the step's highest rules version. Fires
-- only for a stamped row, so an unstamped insert or update runs exactly as before.
create function evolve_step_stamp_guard() returns trigger language plpgsql as $$
declare
  top text;
begin
  if tg_op = 'UPDATE' then
    if old.step_number is not null and (new.step_number is distinct from old.step_number
        or new.rules_sha256 is distinct from old.rules_sha256 or new.step_batch is distinct from old.step_batch) then
      raise exception 'evolve_bench_runs: a run''s step stamp is never changed or removed';
    end if;
  end if;
  if new.step_number is null then
    return new;
  end if;
  perform 1 from evolve_steps where tenant_id = new.tenant_id and number = new.step_number for share;
  select rules_sha256 into top from evolve_step_rules where tenant_id = new.tenant_id and step_number = new.step_number order by version desc limit 1;
  if top is null or new.rules_sha256 is distinct from top then
    raise exception 'evolve_bench_runs: a stamp carries the hash of its step''s highest rules version';
  end if;
  return new;
end $$;
create trigger evolve_step_stamp_guard before insert on evolve_bench_runs for each row when (new.step_number is not null) execute function evolve_step_stamp_guard();
create trigger evolve_step_stamp_update_guard before update on evolve_bench_runs for each row when (new.step_number is not null or old.step_number is not null)
  execute function evolve_step_stamp_guard();

-- A stamped run is never deleted: with every stamped run of a step gone, a new rules version would be allowed again, so "after the first
-- stamped run the rules are final" holds against DELETE too. Fires only for a stamped row: an unstamped delete (the e2e fixture's tenant-wide
-- delete, 0073's down) runs exactly as before.
create function evolve_step_stamp_delete_guard() returns trigger language plpgsql as $$
begin
  raise exception 'evolve_bench_runs: a stamped run is never deleted, so its step''s rules stay final';
end $$;
create trigger evolve_step_stamp_delete_guard before delete on evolve_bench_runs for each row when (old.step_number is not null)
  execute function evolve_step_stamp_delete_guard();
