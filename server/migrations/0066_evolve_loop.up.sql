-- Evolution step 3 (autonomous loop). Expand-only (C3): five new tables and one index; no existing object is altered, dropped or renamed,
-- so the old image (66187928) keeps running on this schema. Written by the admin API /evolve/* (server/src/evolve-loop) and by the host
-- runner's mission CLI; read by the Evolution page and by the runner each tick. No triggers: none of these tables is append-only.

-- Settings › Evolution: one row per tenant (absent = the defaults). The numbers get no range checks here: the API validates them and the
-- runner min()s every one with its host ceiling (evolve/runner/config.ts), so the database can only tighten.
create table evolve_settings (
  tenant_id text primary key references tenants(id) on delete cascade,
  changes_per_day int not null default 12,
  wall_minutes int not null default 45,
  engineer_minutes int not null default 30,
  rollbacks_to_pause int not null default 2,
  ideas_enabled boolean not null default false,
  paused boolean not null default false,
  pause_reason text check (length(pause_reason) <= 200),
  updated_by text,
  updated_at timestamptz not null default now()
);

-- The scorecard rows: one per Guard outcome of a change, copied in by the runner's sync.
create table evolve_changes (
  tenant_id text not null references tenants(id) on delete cascade,
  commit text not null check (commit ~ '^[0-9a-f]{40}$'),
  outcome_at timestamptz not null,
  outcome text not null check (outcome in ('live','rejected','rolled_back','needs_owner','reverted')),
  failed_step text,
  mission_id text,
  origin text,
  tests_passed int,
  rollback_seconds int,
  reason text check (length(reason) <= 300),
  primary key (tenant_id, commit, outcome_at)
);
create index evolve_changes_recent on evolve_changes(tenant_id, outcome_at desc);

-- What the host runner last reported (limits in force, pause, quota pause, streak), copied in by the runner's sync.
create table evolve_runner_status (
  tenant_id text primary key references tenants(id) on delete cascade,
  status jsonb not null,
  updated_at timestamptz not null default now()
);

-- One thumb per administrator per change mission; a down vote on a live change asks the runner for a revert.
create table evolve_thumbs (
  tenant_id text not null references tenants(id) on delete cascade,
  mission_id text not null,
  user_id text not null,
  vote text not null check (vote in ('up','down')),
  commit text,
  at timestamptz not null default now(),
  primary key (tenant_id, mission_id, user_id)
);

-- A revert filed for a commit (at most one per commit): the protected CLI records it in the transaction that files the revert mission.
create table evolve_reverts (
  tenant_id text not null references tenants(id) on delete cascade,
  commit text not null,
  of_mission text,
  mission_id text,
  requested_by text,
  created_at timestamptz not null default now(),
  primary key (tenant_id, commit)
);
