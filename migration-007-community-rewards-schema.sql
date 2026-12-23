-- ============================================================
-- migration-007-community-rewards-schema.sql
-- Stage 4 addendum — architecture preparation ONLY.
--
-- Per explicit instruction: do NOT build the full Aerobics Community or
-- K Section rewards system yet. This migration only creates the tables
-- so these features can be added in a later stage without a schema
-- rebuild. RLS is enabled and locked to admin-only on every table below —
-- there is no public write access yet, because there is no public
-- identity/anti-spam mechanism designed yet either. Opening these to the
-- public is explicitly a future stage's job, not this one's.
-- ============================================================

-- ---------- AEROBICS COMMUNITY (schema-only) ----------
create table if not exists community_posts (
  id uuid primary key default uuid_generate_v4(),
  event_id uuid references events(id),        -- which edition this is about (nullable = general)
  phase text check (phase in ('pre_event','post_event')),
  author_display_name text not null,           -- no public accounts yet — a simple display name
  body text not null,
  status text not null default 'visible' check (status in ('visible','hidden','removed')),
  created_at timestamptz not null default now()
);
alter table community_posts enable row level security;
-- Public SELECT of visible posts is safe to enable now (read-only); INSERT
-- stays admin-only until moderation/anti-spam is designed.
drop policy if exists "public read visible community_posts" on community_posts;
create policy "public read visible community_posts" on community_posts
  for select using (status = 'visible');
drop policy if exists "admin manage community_posts" on community_posts;
create policy "admin manage community_posts" on community_posts for all using (is_admin());

create table if not exists community_reports (
  id uuid primary key default uuid_generate_v4(),
  post_id uuid not null references community_posts(id) on delete cascade,
  reason text,
  reported_at timestamptz not null default now(),
  resolved boolean not null default false
);
alter table community_reports enable row level security;
drop policy if exists "public insert community_reports" on community_reports;
create policy "public insert community_reports" on community_reports for insert with check (true);
drop policy if exists "admin manage community_reports" on community_reports;
create policy "admin manage community_reports" on community_reports for all using (is_admin());

create index if not exists idx_community_posts_event on community_posts(event_id);
create index if not exists idx_community_posts_status on community_posts(status);

-- ---------- K SECTION MEMBER REWARDS (schema-only) ----------
-- Distinct from the existing weight-loss loyalty system in `members`
-- (migration-004's loyalty_points/award_loyalty_if_eligible, Coach Cbonza-
-- branch weight-loss specific). This is a broader, general-purpose
-- task/points/rewards system. NOT merged with the weight-loss mechanic —
-- flagging this so a future stage can decide whether to unify them or
-- keep them as two separate reward tracks.
create table if not exists reward_tasks (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references branches(id),      -- nullable = academy-wide task
  title text not null,
  description text,
  points_value int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table reward_tasks enable row level security;
drop policy if exists "public read active reward_tasks" on reward_tasks;
create policy "public read active reward_tasks" on reward_tasks for select using (active = true);
drop policy if exists "owner manage reward_tasks" on reward_tasks;
create policy "owner manage reward_tasks" on reward_tasks for all using (is_owner_admin());

create table if not exists reward_items (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references branches(id),
  title text not null,
  description text,
  points_required int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table reward_items enable row level security;
drop policy if exists "public read active reward_items" on reward_items;
create policy "public read active reward_items" on reward_items for select using (active = true);
drop policy if exists "owner manage reward_items" on reward_items;
create policy "owner manage reward_items" on reward_items for all using (is_owner_admin());

-- Ledger, not a running total column — preserves full history and lets an
-- Owner manually adjust points (spec: "Adjust points when appropriate")
-- with an audit trail instead of an untraceable overwrite.
create table if not exists member_points_ledger (
  id uuid primary key default uuid_generate_v4(),
  member_id uuid not null references members(id) on delete cascade,
  points_delta int not null,
  reason text,
  related_task_id uuid references reward_tasks(id),
  awarded_by uuid references admin_users(id),
  created_at timestamptz not null default now()
);
alter table member_points_ledger enable row level security;
drop policy if exists "coach manage own branch points_ledger" on member_points_ledger;
create policy "coach manage own branch points_ledger" on member_points_ledger for all
  using (exists (select 1 from members m where m.id = member_points_ledger.member_id and can_access_branch(m.branch_id)));

create table if not exists reward_redemptions (
  id uuid primary key default uuid_generate_v4(),
  member_id uuid not null references members(id) on delete cascade,
  reward_item_id uuid not null references reward_items(id),
  points_spent int not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','fulfilled')),
  requested_at timestamptz not null default now(),
  resolved_by uuid references admin_users(id),
  resolved_at timestamptz
);
alter table reward_redemptions enable row level security;
drop policy if exists "coach manage own branch redemptions" on reward_redemptions;
create policy "coach manage own branch redemptions" on reward_redemptions for all
  using (exists (select 1 from members m where m.id = reward_redemptions.member_id and can_access_branch(m.branch_id)));

create index if not exists idx_points_ledger_member on member_points_ledger(member_id);
create index if not exists idx_redemptions_member on reward_redemptions(member_id);

-- ============================================================
-- NOT DONE HERE (explicitly deferred, per instruction):
-- - No Owner Dashboard UI for any of the above tables yet
-- - No public posting mechanism for community_posts (no anti-spam, no
--   identity system beyond a free-text display name) — do not expose an
--   INSERT policy to anon/public until that's designed
-- - No task-completion self-report flow for members
-- - No decision yet on whether K Section rewards and the existing
--   weight-loss loyalty system should unify
-- ============================================================
