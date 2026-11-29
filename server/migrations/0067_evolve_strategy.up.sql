-- Evolution step 4 (the improver improves itself). Expand-only: three new tables, their indexes, and four new columns with a default (or
-- nullable) on two 0066 tables; no existing column is dropped, renamed or altered, so the step 3 image keeps running on this schema.
-- Written by the admin API /evolve/* (server/src/evolve-loop) and by the host runner's mission CLI; read by the Evolution page and the runner.
-- No triggers: none of these tables is append-only (a promotion and a rollback move rows between states).

-- The versioned strategy: the guidance slots of the engineer and idea prompts. Exactly one row per tenant is `active` (the partial unique
-- index below). A slot holds at most 4,000 characters (the CLI caps; the runner redacts before it writes).
create table evolve_strategies (
  tenant_id text not null references tenants(id) on delete cascade,
  version int not null check (version >= 1),
  parent_version int,
  engineer_guidance text not null check (length(engineer_guidance) <= 4000),
  idea_guidance text not null check (length(idea_guidance) <= 4000),
  rationale text not null default '' check (length(rationale) <= 4000),
  -- 'seed', 'gm', or the user id of the administrator who wrote it
  proposed_by text not null,
  state text not null check (state in ('candidate','active','refused','retired')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decision_reason text check (length(decision_reason) <= 600),
  -- the aggregate bench scores of the decision (train and holdout solved/total, minutes); never per-task holdout results
  bench jsonb,
  primary key (tenant_id, version)
);
create unique index evolve_strategies_one_active on evolve_strategies(tenant_id) where state = 'active';

-- One bench run: one strategy on one split of the replay benchmark.
create table evolve_bench_runs (
  tenant_id text not null references tenants(id) on delete cascade,
  id text primary key,
  strategy_version int not null,
  split text not null check (split in ('train','holdout')),
  bench_base char(40) not null check (bench_base ~ '^[0-9a-f]{40}$'),
  state text not null check (state in ('running','done','stopped','error')),
  solved int not null default 0 check (solved >= 0),
  total int not null default 0 check (total >= 0),
  engineer_seconds int not null default 0 check (engineer_seconds >= 0),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  purpose text not null check (purpose in ('cycle','manual')),
  foreign key (tenant_id, strategy_version) references evolve_strategies(tenant_id, version) on delete cascade
);
create index evolve_bench_runs_recent on evolve_bench_runs(tenant_id, started_at desc);

-- One task of a bench run.
create table evolve_bench_results (
  tenant_id text not null references tenants(id) on delete cascade,
  run_id text not null references evolve_bench_runs(id) on delete cascade,
  task_id text not null,
  solved boolean not null,
  failed_step text,
  engineer_seconds int not null default 0 check (engineer_seconds >= 0),
  files_changed int not null default 0 check (files_changed >= 0),
  primary key (run_id, task_id)
);

-- Settings › Evolution: the self-improvement switch (off by default, S4-R9), its cycles per UTC day (ceiling 2, S4-R11) and the time of the
-- last rollback (a promotion waits 24 h after it, S4-R7).
alter table evolve_settings add column self_improve_enabled boolean not null default false;
alter table evolve_settings add column bench_cycles_per_day int not null default 1 check (bench_cycles_per_day between 0 and 2);
alter table evolve_settings add column last_rollback_at timestamptz;

-- The strategy version a change was made with (the runner's sync copies it from its claim line).
alter table evolve_changes add column strategy_version int;
