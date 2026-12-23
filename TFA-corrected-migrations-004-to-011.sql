-- ============================================================================
-- TOTAL FITNESS ACADEMY V2 — CORRECTED ADDITIVE MIGRATIONS 004–011
-- Target project: tfdnhmlurpmnywegowtu
-- Run after the existing Foundation, Migration 002 and corrected Migration 003.
-- Does NOT create/alter a Supabase migration-history schema.
-- Does NOT rerun Foundation or migrations 002–003.
-- ============================================================================
-- SECURITY BASELINE: Owner is the only global administrator. Managers,
-- staff and coaches are branch-scoped through admin_users.branch_id.
-- A manager with a NULL branch_id has no branch-wide access.
-- ============================================================================

create or replace function public.is_owner_admin() returns boolean
language sql security definer stable
set search_path = public
as $$
  select exists (
    select 1 from public.admin_users
    where id = auth.uid() and active = true and role = 'owner'
  );
$$;

create or replace function public.my_branch_id() returns uuid
language sql security definer stable
set search_path = public
as $$
  select branch_id from public.admin_users
  where id = auth.uid() and active = true
  limit 1;
$$;

create or replace function public.can_access_branch(b uuid) returns boolean
language sql security definer stable
set search_path = public
as $$
  select public.is_owner_admin() or (b is not null and public.my_branch_id() = b);
$$;



-- ============================================================================
-- migration-004-phase3-expansion.sql (corrected)
-- ============================================================================
-- ============================================================
-- migration-004-phase3-expansion.sql
-- Run once, after migration-003-fitness-platform.sql.
-- ============================================================

-- ============================================================
-- SECURITY FIX — found during Phase 3 audit.
-- database.sql's admin_users policies use is_admin(), which is true for
-- ANY active admin (owner, manager, staff, OR coach). That meant any coach
-- could select/update/delete ANY row in admin_users — including
-- reassigning their own role to 'owner', changing another coach's branch,
-- or deactivating the real owner. This restricts write access to owners/
-- managers only, while still letting a coach read their OWN row (needed
-- for the dashboard's role/branch lookup on login).
-- ============================================================
drop policy if exists "admin select admin_users" on admin_users;
drop policy if exists "admin update admin_users" on admin_users;
drop policy if exists "admin delete admin_users" on admin_users;
drop policy if exists "bootstrap or admin insert admin_users" on admin_users;

create policy "select own or owner admin_users" on admin_users
  for select using (is_owner_admin() or id = auth.uid());
create policy "owner update admin_users" on admin_users
  for update using (is_owner_admin()) with check (is_owner_admin());
create policy "owner delete admin_users" on admin_users
  for delete using (is_owner_admin());
create policy "bootstrap or owner insert admin_users" on admin_users
  for insert with check (is_owner_admin() or admin_users_is_empty());

-- Narrow exception to the owner-only UPDATE policy above: a signed-in user
-- may set THEIR OWN pin_hash + full_name (first-login PIN setup) and
-- nothing else — never role, branch_id, or active. security definer lets
-- this bypass the blanket owner-only UPDATE policy for this one safe case.
create or replace function set_own_pin(p_full_name text, p_pin_hash text) returns boolean as $$
begin
  update admin_users set full_name = p_full_name, pin_hash = p_pin_hash
    where id = auth.uid();
  return found;
end;
$$ language plpgsql security definer;
grant execute on function set_own_pin(text, text) to authenticated;

-- ============================================================
-- MEMBERS: email, height, goal weight, generated BMI
-- ============================================================
alter table members add column if not exists email text;
alter table members add column if not exists height_cm numeric(5,1);
alter table members add column if not exists goal_weight numeric(5,2);
alter table members add column if not exists bmi numeric(4,1)
  generated always as (
    case when height_cm is not null and height_cm > 0 and weight_current is not null
      then round((weight_current / ((height_cm/100.0) * (height_cm/100.0)))::numeric, 1)
      else null end
  ) stored;

-- Loyalty redemption (Super Admin only, per spec)
alter table members add column if not exists loyalty_redeemed_at timestamptz;
alter table members add column if not exists loyalty_redeemed_by uuid references admin_users(id);

create or replace function redeem_loyalty(p_member_id uuid) returns boolean as $$
declare
  m members%rowtype;
begin
  if not is_owner_admin() then
    raise exception 'Only the Owner/Super Admin can redeem loyalty rewards';
  end if;
  select * into m from members where id = p_member_id;
  if m is null or m.loyalty_points < 1 then
    return false;
  end if;
  update members set loyalty_points = loyalty_points - 1,
    loyalty_redeemed_at = now(), loyalty_redeemed_by = auth.uid()
    where id = p_member_id;
  return true;
end;
$$ language plpgsql security definer;
grant execute on function redeem_loyalty(uuid) to authenticated;

-- ============================================================
-- ATTENDANCE
-- ============================================================
create table if not exists attendance (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references branches(id),
  member_id uuid not null references members(id) on delete cascade,
  class_id uuid references classes(id) on delete set null,
  attend_date date not null default current_date,
  present boolean not null default true,
  created_at timestamptz not null default now(),
  unique (member_id, attend_date, class_id)
);
alter table attendance enable row level security;
drop policy if exists "coach manage own attendance" on attendance;
create policy "coach manage own attendance" on attendance for all
  using (can_access_branch(branch_id));
create index if not exists idx_attendance_branch on attendance(branch_id);
create index if not exists idx_attendance_member on attendance(member_id);

-- ============================================================
-- ORDERS: tag ticket vs. class-membership vs. product orders, so
-- analytics (ticket sales, nutrition sales, boutique sales) can be
-- computed accurately instead of guessing from item names.
-- ============================================================
alter table orders add column if not exists order_type text not null default 'product'
  check (order_type in ('product','class_membership','event_ticket'));
create index if not exists idx_orders_type on orders(order_type);

-- ============================================================
-- MEDIA STORAGE — for news/events image & video uploads.
-- Creates a public-read bucket; only admins can upload/modify/delete.
-- ============================================================
insert into storage.buckets (id, name, public)
  values ('media', 'media', true)
  on conflict (id) do nothing;

drop policy if exists "public read media" on storage.objects;
drop policy if exists "admin upload media" on storage.objects;
drop policy if exists "admin update media" on storage.objects;
drop policy if exists "admin delete media" on storage.objects;

create policy "public read media" on storage.objects
  for select using (bucket_id = 'media');
create policy "admin upload media" on storage.objects
  for insert with check (bucket_id = 'media' and is_owner_admin());
create policy "admin update media" on storage.objects
  for update using (bucket_id = 'media' and is_owner_admin())
  with check (bucket_id = 'media' and is_owner_admin());
create policy "admin delete media" on storage.objects
  for delete using (bucket_id = 'media' and is_owner_admin());

-- ============================================================
-- MANUAL STEPS after running this file:
-- 1. Coach Supabase Auth accounts are still created in the Supabase
--    dashboard (Authentication > Add user) — this is a Supabase Auth
--    security boundary and cannot be done from client-side code. Once
--    created, the Owner assigns their branch from the new Coaches tab
--    in the admin dashboard (writes branch_id + role='coach' to their
--    admin_users row — now correctly restricted to Owner-only by the
--    RLS fix above).
-- 2. For push notification SENDING (not just subscribing), generate a
--    VAPID keypair (`npx web-push generate-vapid-keys`) and set
--    VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY as Netlify environment
--    variables, plus SUPABASE_SERVICE_ROLE_KEY (Project Settings > API
--    > service_role — server-side only, never in client code). See
--    netlify/functions/send-push.js.
-- ============================================================


-- ============================================================================
-- migration-005-media-library.sql (corrected)
-- ============================================================================
-- ============================================================
-- migration-005-media-library.sql
-- Run once, after migration-004-phase3-expansion.sql.
-- Reuses the 'media' storage bucket + RLS created in migration-004 —
-- this just adds a catalogue row so an uploaded file can be found and
-- reused across multiple posts/products instead of re-uploaded each time.
-- ============================================================

create table if not exists media_library (
  id uuid primary key default uuid_generate_v4(),
  category text not null check (category in
    ('images','videos','news','events','boutique','nutrition','coach_media','world_cup')),
  title text not null,
  url text not null,
  media_type text not null check (media_type in ('image','video')),
  branch_id uuid references branches(id),   -- null = academy-wide
  uploaded_by uuid references admin_users(id),
  created_at timestamptz not null default now()
);
alter table media_library enable row level security;

drop policy if exists "public read media_library" on media_library;
create policy "public read media_library" on media_library for select using (true);

drop policy if exists "admin manage own media_library" on media_library;
create policy "admin manage own media_library" on media_library for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)))
  with check (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

create index if not exists idx_media_library_category on media_library(category);
create index if not exists idx_media_library_branch on media_library(branch_id);


-- ============================================================================
-- migration-006-event-editions-archive.sql (corrected)
-- ============================================================================
-- ============================================================
-- migration-006-event-editions-archive.sql
-- Stage 4 — World of Aerobics archive + future event editions.
--
-- SCHEMA DECISION (per inspection of the existing events table):
-- The existing `events` table already models everything a single event
-- needs (title, date, venue, ticket price, WhatsApp override). Rather than
-- creating a new `competitions` or `event_editions` table, this migration
-- ONLY adds columns to the existing table. Multiple years of the same
-- competition become multiple ROWS sharing a `competition_slug` — e.g.
-- 'world-cup-of-aerobics' with edition_year 2026, 2027, 2028... No new
-- table, no duplication of the website, no schema explosion.
-- ============================================================

-- Status: upcoming / current / past. Nullable — when null, the app computes
-- a sensible default from event_date (future=upcoming, today=current,
-- past=past). The Owner can still set this explicitly to override that
-- default (e.g. keep a multi-day event "current" a little longer, or
-- archive something early).
alter table events add column if not exists status text
  check (status in ('upcoming','current','past'));

-- Groups multiple years of the same recurring competition together.
-- Null for one-off events that aren't part of a recurring series.
alter table events add column if not exists competition_slug text;

-- Which year's edition this row represents (only meaningful alongside
-- competition_slug). Nullable for non-recurring events.
alter table events add column if not exists edition_year int;

create index if not exists idx_events_competition on events(competition_slug, edition_year);
create index if not exists idx_events_status on events(status);

-- Lets the Owner attach specific photos/videos from the existing Media
-- Library to a specific event edition (requirement 5: "manage event
-- images/media where the existing media system supports it") — reuses
-- media_library from migration-005 rather than creating a new gallery table.
alter table media_library add column if not exists event_id uuid references events(id);
create index if not exists idx_media_library_event on media_library(event_id);

-- ============================================================
-- DATA RECONCILIATION — CORRECTED.
-- An earlier version of this migration incorrectly changed the seeded
-- ticket_price from R199.99 to R300, based on the static Gemini-built
-- site's hardcoded price. That was wrong: R199.99 is the confirmed
-- correct price and is NOT changed by this migration. Only the
-- edition/archive tagging below is applied; ticket_price is left exactly
-- as migration-003 seeded it.
-- ============================================================
update events
set competition_slug = 'world-cup-of-aerobics',
    edition_year = 2026,
    status = 'past'
where title = 'World Cup of Aerobics'
  and competition_slug is null; -- guard: only touch the original seeded row, never overwrite a later manual edit

-- ============================================================
-- MANUAL STEP: none required — the Owner Dashboard's Events tab (Stage 4
-- admin.js changes) now includes a "Create Next Edition" action that
-- inserts a new row with edition_year+1 and status='upcoming', copying
-- venue/description/ticket_whatsapp_override forward. No SQL needed to
-- create 2027, 2028, etc.
-- ============================================================


-- ============================================================================
-- migration-007-community-rewards-schema.sql (corrected)
-- ============================================================================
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
create policy "owner manage community_posts" on community_posts for all using (is_owner_admin()) with check (is_owner_admin());

create table if not exists community_reports (
  id uuid primary key default uuid_generate_v4(),
  post_id uuid not null references community_posts(id) on delete cascade,
  reason text,
  reported_at timestamptz not null default now(),
  resolved boolean not null default false
);
alter table community_reports enable row level security;
drop policy if exists "public insert community_reports" on community_reports;
create policy "public insert community_reports" on community_reports for insert with check (
  exists (select 1 from community_posts p where p.id = post_id and p.status = 'visible')
  and (reason is null or length(trim(reason)) between 3 and 500)
);
drop policy if exists "admin manage community_reports" on community_reports;
create policy "owner manage community_reports" on community_reports for all using (is_owner_admin()) with check (is_owner_admin());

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


-- ============================================================================
-- migration-008-athletes-results-rankings-enquiries-availability.sql (corrected)
-- ============================================================================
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
create policy "public insert enquiries" on enquiries for insert with check (
  length(trim(name)) between 2 and 120
  and (phone is null or length(trim(phone)) between 7 and 30)
  and (email is null or length(trim(email)) <= 254)
  and (message is null or length(message) <= 3000)
  and status = 'new'
);
drop policy if exists "owner or own branch manage enquiries" on enquiries;
create policy "owner or own branch manage enquiries" on enquiries for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)))
  with check (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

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





-- ============================================================================
-- migration-009-campaigns.sql (corrected)
-- ============================================================================
-- ============================================================
-- migration-009-campaigns.sql
-- Stage 5 (rebased) — the customizable Hero/Campaign system.
-- One new table. Reuses media_library (Stage 3) for hero images/videos
-- and branches for optional branch targeting — no duplicate structures.
-- ============================================================

create table if not exists campaigns (
  id uuid primary key default uuid_generate_v4(),
  title text not null,
  subtitle text,
  description text,
  button_text text,
  button_url text,
  media_library_id uuid references media_library(id),  -- hero image/video, reused from the library
  branch_id uuid references branches(id),               -- null = academy-wide
  campaign_type text default 'announcement' check (campaign_type in
    ('event_promo','memory','holiday','announcement','emergency','coach_birthday','branch_anniversary')),
  start_date date,
  end_date date,
  priority int not null default 0,   -- higher number wins when multiple campaigns are active at once
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table campaigns enable row level security;

drop policy if exists "public read active campaigns" on campaigns;
create policy "public read active campaigns" on campaigns for select using (active = true);

drop policy if exists "owner or own branch manage campaigns" on campaigns;
create policy "owner or own branch manage campaigns" on campaigns for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

create index if not exists idx_campaigns_active_dates on campaigns(active, start_date, end_date);
create index if not exists idx_campaigns_branch on campaigns(branch_id);

-- ============================================================
-- POST-EVENT MEMORIES — extend media_library's category enum with
-- 'highlight' so a highlight reel/photo can be distinguished from a
-- routine upload in the admin UI. Existing rows/categories untouched.
-- ============================================================
alter table media_library drop constraint if exists media_library_category_check;
alter table media_library add constraint media_library_category_check
  check (category in ('images','videos','news','events','boutique','nutrition','coach_media','world_cup','highlight'));

-- ============================================================
-- MEMBER REGISTRATION — extend the EXISTING members table only, per
-- instruction. No new members table.
-- ============================================================
alter table members add column if not exists whatsapp_number text;
alter table members add column if not exists emergency_contact text;
alter table members add column if not exists notes text;
alter table members add column if not exists profile_photo_id uuid references media_library(id);

-- Obsolete Women's Day seed intentionally omitted.

-- ============================================================
-- NOT DONE HERE (explicitly deferred, per instruction):
-- - Branch-specific push notification targeting (needs a subscription-to-
--   member identity decision first)
-- - Thursday recurring-content system
-- - Visual campaign calendar UI
-- ============================================================


-- ============================================================================
-- migration-010-nutrition-wear-seed.sql (corrected)
-- ============================================================================
-- ============================================================
-- migration-010-nutrition-wear-seed.sql
-- Restores the Owner-approved eYomphakathi Wear product data from the original client
-- specification (confirmed genuine — these exact items/prices appeared in
-- the project's original spec document). Uses the EXISTING products
-- table (brand column already supports 'wear'/'nutrition' since
-- migration-003) — no new table created.
--
-- IMPORTANT: Nutrition products are NOT seeded here. The earlier build's
-- Nutrition catalogue was an admitted placeholder I invented, not real
-- client data — seeding fake products would violate "do not invent
-- products, prices, or product information." The Owner adds real
-- Nutrition products via the new Products tab form (Stage addendum).
-- ============================================================

insert into products (name, unit, price, brand, branch_id, in_stock, active)
select v.name, v.unit, v.price, 'wear', null, true, true
from (values
  ('T-Shirt',   'Each', 180.00),
  ('Shorts',    'Each', 200.00),
  ('Jacket',    'Each', 300.00),
  ('Tracksuit', 'Each', 550.00)
) as v(name, unit, price)
where not exists (
  select 1 from products p where p.name = v.name and p.brand = 'wear'
);


-- ============================================================================
-- migration-011-customizable-backend.sql (corrected)
-- ============================================================================
-- ============================================================
-- migration-011-customizable-backend.sql
-- Run AFTER migration-010. Additive only: nothing existing is dropped
-- or rewritten except two CHECK constraints that are widened (orders.
-- payment_method, media_library.media_type/category).
-- Purpose: everything the app shows that used to be hard-coded
-- (prices, challenges, rewards, receipt details, holiday notes, coach
-- birthdays, calendar entries) becomes editable from the dashboard.
-- ============================================================

-- ---------- BRANCHES: coach birthday + display order ----------
alter table branches add column if not exists coach_birthday date;   -- month/day used; year optional
alter table branches add column if not exists sort_order int not null default 0;

-- ---------- EVENTS -> also the calendar ----------
-- event_type lets one table drive the whole calendar. branch_id NULL = all
-- branches (events, runs, hikes); branch_id set = that branch only (workouts).
alter table events add column if not exists event_type text not null default 'event';
alter table events drop constraint if exists events_event_type_check;
alter table events add constraint events_event_type_check
  check (event_type in ('event','challenge','run','hike','workout','other'));
alter table events add column if not exists end_date date;

drop policy if exists "branch manager manage own events" on events;
create policy "branch manager manage own events" on events for all
  using (branch_id is not null and can_access_branch(branch_id))
  with check (branch_id is not null and can_access_branch(branch_id));

-- ---------- PRICING PLANS (per branch, editable) ----------
create table if not exists pricing_plans (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references branches(id) on delete cascade,
  plan_key text not null,
  label text not null,
  price numeric(10,2) not null,
  period_note text,                -- e.g. 'per month' — blank when not yet confirmed
  description text,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (branch_id, plan_key)
);
alter table pricing_plans enable row level security;
drop policy if exists "public read active pricing_plans" on pricing_plans;
create policy "public read active pricing_plans" on pricing_plans for select using (active = true);
drop policy if exists "manager manage own pricing_plans" on pricing_plans;
create policy "manager manage own pricing_plans" on pricing_plans for all using (can_access_branch(branch_id)) with check (can_access_branch(branch_id));

-- ---------- REWARD RULES (e.g. referral free month) ----------
create table if not exists reward_rules (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references branches(id) on delete cascade,
  rule_key text not null,
  title text not null,
  description text,
  required_count int,
  reward_text text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (branch_id, rule_key)
);
alter table reward_rules enable row level security;
drop policy if exists "public read active reward_rules" on reward_rules;
create policy "public read active reward_rules" on reward_rules for select using (active = true);
drop policy if exists "manager manage own reward_rules" on reward_rules;
create policy "manager manage own reward_rules" on reward_rules for all using (can_access_branch(branch_id)) with check (can_access_branch(branch_id));

-- ---------- CHALLENGES ----------
create table if not exists challenges (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references branches(id) on delete cascade,   -- NULL = all branches
  title text not null,
  description text,
  challenge_type text not null default 'other' check (challenge_type in ('run','steps','hike','other')),
  target_value numeric,
  target_unit text,
  period text not null default 'monthly' check (period in ('monthly','once')),
  start_date date,
  end_date date,
  required_for_discount boolean not null default false,
  reward_text text,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table challenges enable row level security;
drop policy if exists "public read active challenges" on challenges;
create policy "public read active challenges" on challenges for select using (active = true);
drop policy if exists "manager manage challenges" on challenges;
create policy "manager manage challenges" on challenges for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)))
  with check (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

create table if not exists challenge_submissions (
  id uuid primary key default uuid_generate_v4(),
  challenge_id uuid references challenges(id) on delete set null,
  branch_id uuid references branches(id),
  member_name text not null,
  member_phone text,
  period_month date not null default (date_trunc('month', current_date)::date),
  value_achieved numeric,
  note text,
  status text not null default 'pending' check (status in ('pending','verified','rejected')),
  verified_by uuid references admin_users(id),
  verified_at timestamptz,
  created_at timestamptz not null default now()
);
alter table challenge_submissions enable row level security;
drop policy if exists "public insert pending challenge_submissions" on challenge_submissions;
create policy "public insert pending challenge_submissions" on challenge_submissions
  for insert with check (
    status = 'pending'
    and length(trim(member_name)) between 2 and 120
    and (member_phone is null or length(trim(member_phone)) between 7 and 30)
    and (value_achieved is null or value_achieved >= 0)
    and (
      challenge_id is null
      or exists (
        select 1 from challenges c
        where c.id = challenge_id and c.active = true
          and (c.branch_id is null or c.branch_id = challenge_submissions.branch_id)
      )
    )
  );
drop policy if exists "manager manage challenge_submissions" on challenge_submissions;
create policy "manager manage challenge_submissions" on challenge_submissions for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)))
  with check (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));
create index if not exists idx_challenge_submissions_branch on challenge_submissions(branch_id, period_month);

-- ---------- APP SETTINGS (receipt details, notes, etc.) ----------
create table if not exists app_settings (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references branches(id) on delete cascade,   -- NULL = applies everywhere
  setting_key text not null,
  setting_value text,
  label text,
  is_public boolean not null default true,
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_app_settings_unique
  on app_settings (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), setting_key);
alter table app_settings enable row level security;
drop policy if exists "public read public app_settings" on app_settings;
create policy "public read public app_settings" on app_settings for select using (is_public = true);
drop policy if exists "manager manage app_settings" on app_settings;
create policy "manager manage app_settings" on app_settings for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)))
  with check (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

-- ---------- HOLIDAY OVERRIDES ----------
-- South African public holidays are computed in the app (fixed dates, Easter-
-- based dates, and the Sunday -> Monday rule). This table lets the Owner add a
-- declared one-off holiday, hide one, or change its morning-class note.
create table if not exists holiday_overrides (
  id uuid primary key default uuid_generate_v4(),
  holiday_date date not null,
  name text not null,
  kind text not null default 'add' check (kind in ('add','remove','adjust')),
  morning_class boolean not null default true,
  note text,
  created_at timestamptz not null default now()
);
alter table holiday_overrides enable row level security;
drop policy if exists "public read holiday_overrides" on holiday_overrides;
create policy "public read holiday_overrides" on holiday_overrides for select using (true);
drop policy if exists "owner manage holiday_overrides" on holiday_overrides;
create policy "owner manage holiday_overrides" on holiday_overrides for all using (is_owner_admin());

-- ---------- MEMBERS: referrals + status ----------
alter table members add column if not exists referred_by uuid references members(id) on delete set null;
alter table members add column if not exists membership_status text not null default 'active';
alter table members drop constraint if exists members_membership_status_check;
alter table members add constraint members_membership_status_check
  check (membership_status in ('active','paused','expired'));
create index if not exists idx_members_referred_by on members(referred_by);

-- ---------- ORDERS: receipts ----------
create sequence if not exists receipt_seq;
alter table orders add column if not exists receipt_no text;
alter table orders alter column receipt_no set default
  ('TFA-' || to_char(now(), 'YYMMDD') || '-' || lpad(nextval('receipt_seq')::text, 4, '0'));
create unique index if not exists idx_orders_receipt_no on orders(receipt_no) where receipt_no is not null;
alter table orders add column if not exists paid_at timestamptz;
alter table orders drop constraint if exists orders_payment_method_check;
alter table orders add constraint orders_payment_method_check
  check (payment_method in ('whatsapp','cash','eft','card')) not valid;

-- ---------- MEDIA: allow audio ----------
alter table media_library drop constraint if exists media_library_media_type_check;
alter table media_library add constraint media_library_media_type_check
  check (media_type in ('image','video','audio'));
alter table media_library drop constraint if exists media_library_category_check;
alter table media_library add constraint media_library_category_check
  check (category in ('images','videos','news','events','boutique','nutrition','coach_media','world_cup','highlight','audio'));

-- ---------- REALTIME ----------



-- ============================================================
-- SEED: values supplied by the owner for the K Section branch (Coach Cbonza).
-- All of these are editable in Dashboard > Pricing. Nothing is invented:
-- the steps target and the R250 billing period are intentionally left for
-- the owner to set.
-- ============================================================
insert into pricing_plans (branch_id, plan_key, label, price, period_note, description, sort_order)
select b.id, v.plan_key, v.label, v.price, v.period_note, v.description, v.sort_order
from branches b,
(values
  ('membership_fee', 'Membership',     250.00, null::text,   'Become a Total Fitness Academy member.', 1),
  ('non_member',     'Non-member rate', 200.00, 'per month', null::text, 2),
  ('member',         'Member rate',     180.00, 'per month', null::text, 3),
  ('challenge_rate', 'Challenge rate',  170.00, 'per month', 'Complete this month''s required challenges (steps and your 5 km run) to pay this rate.', 4)
) as v(plan_key, label, price, period_note, description, sort_order)
where b.slug = 'cbonza'
on conflict (branch_id, plan_key) do nothing;

insert into reward_rules (branch_id, rule_key, title, description, required_count, reward_text)
select b.id, 'referral_free_month', 'Refer 2 members, get a month free',
       'Recruit 2 new members within the same month and you qualify for a free month of gym.', 2, 'One month of gym free'
from branches b where b.slug = 'cbonza'
on conflict (branch_id, rule_key) do nothing;

insert into challenges (branch_id, title, description, challenge_type, target_value, target_unit, period, required_for_discount, reward_text, sort_order)
select b.id, '5 km run', 'Run at least 5 km in one go, once this month.', 'run', 5, 'km', 'monthly', true,
       'Counts toward the R170 monthly challenge rate', 1
from branches b where b.slug = 'cbonza'
  and not exists (select 1 from challenges c where c.branch_id = b.id and c.title = '5 km run');

insert into app_settings (branch_id, setting_key, setting_value, label) values
  (null, 'business_name', 'Total Fitness Academy', 'Business name on receipts'),
  (null, 'receipt_footer', 'Thank you for training with Total Fitness Academy.', 'Receipt footer message'),
  (null, 'holiday_morning_note', 'Morning classes run on public holidays.', 'Public holiday morning class note')
on conflict do nothing;

-- ============================================================================
-- SAFE REALTIME REGISTRATION: add only tables not already in supabase_realtime.
-- This avoids the duplicate-publication error from the earlier attempt.
-- ============================================================================
do $$
declare
  t text;
  tables_to_add text[] := array[
    'attendance','media_library','campaigns','athletes','results','rankings',
    'enquiries','pricing_plans','challenges','challenge_submissions'
  ];
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array tables_to_add loop
      if to_regclass('public.' || t) is not null
         and not exists (
           select 1 from pg_publication_tables
           where pubname = 'supabase_realtime'
             and schemaname = 'public' and tablename = t
         ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

-- ============================================================================
-- API GRANTS: RLS still controls which rows are visible. These grants only
-- allow the browser's anon/authenticated roles to issue the permitted reads.
-- Private member/order/payment/admin tables are deliberately excluded.
-- ============================================================================
grant usage on schema public to anon, authenticated;
grant select on table
  public.branches, public.categories, public.products, public.classes,
  public.events, public.news_posts, public.media_library, public.campaigns,
  public.athletes, public.results, public.rankings, public.availability,
  public.pricing_plans, public.reward_rules, public.challenges,
  public.reward_tasks, public.reward_items, public.community_posts,
  public.holiday_overrides, public.app_settings
  to anon, authenticated;
grant insert on table public.enquiries, public.community_reports,
  public.challenge_submissions to anon, authenticated;
grant select on table public.enquiries, public.community_reports,
  public.challenge_submissions, public.attendance, public.member_points_ledger,
  public.reward_redemptions to authenticated;
grant select on table public.app_settings to anon, authenticated;

-- Explicitly retain the already-approved products read grant.
grant select on table public.products to anon, authenticated;

-- Categories are academy-wide configuration: only the Owner manages them.
drop policy if exists "admin all categories" on public.categories;
drop policy if exists "owner manage categories" on public.categories;
create policy "owner manage categories" on public.categories
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());

-- The media-library table is public-read, but only Owner / assigned branch
-- admins may write; null-branch academy-wide assets remain Owner-only.
