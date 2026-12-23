-- ============================================================
-- migration-008-athletes-results-rankings-enquiries-availability.sql
-- Stage 5. No existing table covers any of these five concepts, so all
-- five are new — but each reuses the existing branches/events/admin_users
-- patterns rather than inventing a parallel structure.
-- ============================================================

-- ---------- ATHLETES ----------
-- branch_id is nullable by design (decision #2: flexible for future
-- branches/teams, simple first implementation) — an athlete may belong to
-- a TFA branch, or be an unaffiliated/guest competitor (e.g. from a
-- partner org like the KZN Aerobics Federation shown on kzn-cup.html).
create table if not exists athletes (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references branches(id),
  event_id uuid references events(id),          -- which edition they're registered for
  full_name text not null,
  category text check (category in ('hilo','functional','box','step')),
  bio text,
  media_library_id uuid references media_library(id),  -- photo, reused from the existing library
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table athletes enable row level security;
drop policy if exists "public read active athletes" on athletes;
create policy "public read active athletes" on athletes for select using (active = true);
drop policy if exists "owner or own branch manage athletes" on athletes;
create policy "owner or own branch manage athletes" on athletes for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

create index if not exists idx_athletes_event on athletes(event_id);
create index if not exists idx_athletes_branch on athletes(branch_id);

-- ---------- RESULTS ----------
-- Historical record, per edition. Owner-managed (not per-coach) since
-- results represent official, judged competition outcomes — kept simple
-- for this first implementation per decision #2.
create table if not exists results (
  id uuid primary key default uuid_generate_v4(),
  event_id uuid not null references events(id),
  athlete_id uuid not null references athletes(id) on delete cascade,
  category text,
  placement int,
  score numeric(6,2),
  notes text,
  created_at timestamptz not null default now()
);
alter table results enable row level security;
drop policy if exists "public read results" on results;
create policy "public read results" on results for select using (true);
drop policy if exists "owner manage results" on results;
create policy "owner manage results" on results for all using (is_owner_admin());

create index if not exists idx_results_event on results(event_id);
create index if not exists idx_results_athlete on results(athlete_id);

-- ---------- RANKINGS ----------
-- Owner-curated leaderboard, separate from raw `results` — lets the Owner
-- control what's shown publicly (e.g. while results are still being
-- finalized) and supports a general all-time ranking (event_id null) as
-- well as a per-edition one.
create table if not exists rankings (
  id uuid primary key default uuid_generate_v4(),
  event_id uuid references events(id),          -- null = general/all-time ranking
  athlete_id uuid not null references athletes(id) on delete cascade,
  category text,
  rank_position int not null,
  notes text,
  updated_at timestamptz not null default now()
);
alter table rankings enable row level security;
drop policy if exists "public read rankings" on rankings;
create policy "public read rankings" on rankings for select using (true);
drop policy if exists "owner manage rankings" on rankings;
create policy "owner manage rankings" on rankings for all using (is_owner_admin());

create index if not exists idx_rankings_event on rankings(event_id);

-- ---------- ENQUIRIES ----------
-- General contact/enquiry capture — distinct from `class_bookings` (which
-- stays specific to joining a named class). Feeds from upcoming.html's
-- existing registration form as a first source.
create table if not exists enquiries (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references branches(id),        -- nullable = general enquiry, not branch-specific
  name text not null,
  phone text,
  email text,
  message text,
  source text default 'upcoming_page',
  status text not null default 'new' check (status in ('new','contacted','closed')),
  created_at timestamptz not null default now()
);
alter table enquiries enable row level security;
drop policy if exists "public insert enquiries" on enquiries;
create policy "public insert enquiries" on enquiries for insert with check (true);
drop policy if exists "owner or own branch manage enquiries" on enquiries;
create policy "owner or own branch manage enquiries" on enquiries for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

create index if not exists idx_enquiries_branch on enquiries(branch_id);
create index if not exists idx_enquiries_status on enquiries(status);

-- ---------- AVAILABILITY ----------
-- Per-branch weekly time slots, same can_access_branch scoping as classes.
create table if not exists availability (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references branches(id),
  day_of_week int not null check (day_of_week between 0 and 6), -- 0=Sunday
  time_start time not null,
  time_end time not null,
  slot_type text default 'general' check (slot_type in ('classes','personal_training','online','general')),
  notes text,
  active boolean not null default true
);
alter table availability enable row level security;
drop policy if exists "public read active availability" on availability;
create policy "public read active availability" on availability for select using (active = true);
drop policy if exists "coach manage own availability" on availability;
create policy "coach manage own availability" on availability for all using (can_access_branch(branch_id));

create index if not exists idx_availability_branch on availability(branch_id);

alter publication supabase_realtime add table athletes;
alter publication supabase_realtime add table results;
alter publication supabase_realtime add table rankings;
alter publication supabase_realtime add table enquiries;
