-- Evolution step 7 (a population of improvement strategies). Expand-only: three new tables, their index, and a widening of two CHECKs on a
-- 0067 table; nothing is dropped, renamed or narrowed, so the step 6 image keeps running on this schema (it never writes the new values, and
-- its reads filter on state = 'done', so a raced-out, aa or seed row is invisible to it). Written by the host runner's mission CLI
-- (population-set, selection-record, bench-margin, bench-start/-end); read by GET /evolve/population and the runner.
-- No triggers: none of these tables is append-only.

-- The pool and the archive's aggregates, per bench base: who is in the pool, when it joined or left, and the scores the draw used.
-- Behaviour descriptors and per-task results are never stored here (anti-gaming); only aggregates.
create table evolve_population (
  tenant_id text not null references tenants(id) on delete cascade,
  bench_base char(40) not null check (bench_base ~ '^[0-9a-f]{40}$'),
  version int not null,
  in_pool boolean not null,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  left_reason text check (length(left_reason) <= 300),
  fitness double precision check (fitness between 0 and 1),
  novelty double precision check (novelty between 0 and 1),
  train_solved int check (train_solved >= 0),
  train_total int check (train_total >= 0),
  engineer_seconds int not null default 0 check (engineer_seconds >= 0),
  primary key (tenant_id, bench_base, version),
  foreign key (tenant_id, version) references evolve_strategies(tenant_id, version) on delete cascade,
  -- a member that left has a time; one in the pool has none
  check ((in_pool and left_at is null) or (not in_pool and left_at is not null))
);

-- One parent draw per cycle: the weights the draw used, its seed and its pick (so the constants can be tuned from evidence).
create table evolve_selections (
  tenant_id text not null references tenants(id) on delete cascade,
  id text not null,
  at timestamptz not null default now(),
  bench_base char(40) not null check (bench_base ~ '^[0-9a-f]{40}$'),
  cycle_id text not null,
  seed text not null,
  -- [{version, fitness|null, novelty, weight}], at most 5 (the pool size)
  weights jsonb not null check (jsonb_typeof(weights) = 'array' and jsonb_array_length(weights) <= 5),
  chosen_version int not null,
  neighbours int[] not null default '{}' check (cardinality(neighbours) <= 2),
  primary key (tenant_id, id)
);
create index evolve_selections_recent on evolve_selections(tenant_id, at desc);

-- The promotion margin M of a bench base (2..4) and the number of tasks whose result flipped between the two A/A runs. Raise-only (the CLI).
create table evolve_bench_margins (
  tenant_id text not null references tenants(id) on delete cascade,
  bench_base char(40) not null check (bench_base ~ '^[0-9a-f]{40}$'),
  margin int not null check (margin between 2 and 4),
  flips int not null default 0 check (flips >= 0),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, bench_base)
);

-- Bench runs gain the state `raced-out` (a child's train run stopped early, S7-R11) and the purposes `aa` and `seed` (the one-off go-live
-- work). The CHECKs are widened (drop, then re-add the same name on the same table: the c80 lint exception, 0064).
alter table evolve_bench_runs drop constraint evolve_bench_runs_state_check;
alter table evolve_bench_runs add constraint evolve_bench_runs_state_check check (state in ('running','done','stopped','error','raced-out'));
alter table evolve_bench_runs drop constraint evolve_bench_runs_purpose_check;
alter table evolve_bench_runs add constraint evolve_bench_runs_purpose_check check (purpose in ('cycle','manual','aa','seed'));
