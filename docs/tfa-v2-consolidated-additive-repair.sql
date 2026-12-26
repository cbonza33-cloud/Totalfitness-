-- ============================================================================
-- TOTAL FITNESS ACADEMY V2 — CONSOLIDATED ADDITIVE REPAIR MIGRATION
-- Target project: tfdnhmlurpmnywegowtu
-- File: docs/tfa-v2-consolidated-additive-repair.sql
--
-- IMPORTANT — READ BEFORE RUNNING:
-- 1. DO NOT execute automatically from tooling. Review against your live
--    `information_schema.tables` and existing RLS policies in Supabase SQL
--    Editor before running.
-- 2. Strictly ADDITIVE and idempotent: uses CREATE TABLE IF NOT EXISTS,
--    ALTER TABLE ... ADD COLUMN IF NOT EXISTS, CREATE INDEX IF NOT EXISTS,
--    and DROP POLICY IF EXISTS / CREATE POLICY.
-- 3. Does NOT contain DROP TABLE, TRUNCATE, DELETE, or schema resets.
-- 4. Does NOT touch or recreate `public.push_subscriptions` (confirmed
--    present in the live public schema — HTTP 401 42501 for anon).
-- 5. Does NOT insert conflicting product seeds. NOTE FOR OWNER REVIEW:
--      - migration-010-nutrition-wear-seed.sql lists:
--        T-Shirt R149.99, Tracksuit R349.99, Cap R99.99, Half Cap R99.99
--      - TFA-corrected-migrations-004-to-011.sql lists:
--        T-Shirt R180.00, Shorts R200.00, Jacket R300.00, Tracksuit R550.00
--    Verify your real live `products` rows and prices in Supabase before
--    inserting or editing Wear items.
-- 6. Recovers the 20 tables returning HTTP 404 PGRST205 during live check
--    directly from `TFA-corrected-migrations-004-to-011.sql`, plus adds
--    `public.product_variants` for structured Wear sizes, colours, SKUs,
--    optional price overrides, and variant stock.
-- 7. Restores missing `GRANT SELECT` permissions on public-read tables
--    (e.g. `categories` currently returns HTTP 401 42501 for anon).
--    Private member/order/payment/admin tables remain locked down.
-- ============================================================================

-- ── 0. ROLE / BRANCH SCOPING HELPERS (from TFA-corrected-migrations-004-to-011) ──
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

-- ── 1. ATTENDANCE ──
create table if not exists public.attendance (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references public.branches(id),
  member_id uuid not null references public.members(id) on delete cascade,
  class_id uuid references public.classes(id) on delete set null,
  attend_date date not null default current_date,
  present boolean not null default true,
  created_at timestamptz not null default now(),
  unique (member_id, attend_date, class_id)
);
alter table public.attendance enable row level security;
drop policy if exists "coach manage own attendance" on public.attendance;
create policy "coach manage own attendance" on public.attendance for all
  using (public.can_access_branch(branch_id))
  with check (public.can_access_branch(branch_id));
create index if not exists idx_attendance_branch on public.attendance(branch_id);
create index if not exists idx_attendance_member on public.attendance(member_id);

-- ── 2. MEDIA LIBRARY (allows image, video, audio + highlight/audio categories) ──
create table if not exists public.media_library (
  id uuid primary key default uuid_generate_v4(),
  category text not null check (category in
    ('images','videos','news','events','boutique','nutrition','coach_media','world_cup','highlight','audio')),
  title text not null,
  url text not null,
  media_type text not null check (media_type in ('image','video','audio')),
  branch_id uuid references public.branches(id),
  event_id uuid references public.events(id),
  uploaded_by uuid references public.admin_users(id),
  created_at timestamptz not null default now()
);
alter table public.media_library add column if not exists event_id uuid references public.events(id);
alter table public.media_library drop constraint if exists media_library_media_type_check;
alter table public.media_library add constraint media_library_media_type_check
  check (media_type in ('image','video','audio'));
alter table public.media_library drop constraint if exists media_library_category_check;
alter table public.media_library add constraint media_library_category_check
  check (category in ('images','videos','news','events','boutique','nutrition','coach_media','world_cup','highlight','audio'));
alter table public.media_library enable row level security;
drop policy if exists "public read media_library" on public.media_library;
create policy "public read media_library" on public.media_library for select using (true);
drop policy if exists "admin manage own media_library" on public.media_library;
create policy "admin manage own media_library" on public.media_library for all
  using (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)))
  with check (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)));
create index if not exists idx_media_library_category on public.media_library(category);
create index if not exists idx_media_library_branch on public.media_library(branch_id);
create index if not exists idx_media_library_event on public.media_library(event_id);

-- ── 3. COMMUNITY POSTS & REPORTS ──
create table if not exists public.community_posts (
  id uuid primary key default uuid_generate_v4(),
  event_id uuid references public.events(id),
  phase text check (phase in ('pre_event','post_event')),
  author_display_name text not null,
  body text not null,
  status text not null default 'visible' check (status in ('visible','hidden','removed')),
  created_at timestamptz not null default now()
);
alter table public.community_posts enable row level security;
drop policy if exists "public read visible community_posts" on public.community_posts;
create policy "public read visible community_posts" on public.community_posts
  for select using (status = 'visible');
drop policy if exists "owner manage community_posts" on public.community_posts;
create policy "owner manage community_posts" on public.community_posts
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());
create index if not exists idx_community_posts_event on public.community_posts(event_id);
create index if not exists idx_community_posts_status on public.community_posts(status);

create table if not exists public.community_reports (
  id uuid primary key default uuid_generate_v4(),
  post_id uuid not null references public.community_posts(id) on delete cascade,
  reason text,
  reported_at timestamptz not null default now(),
  resolved boolean not null default false
);
alter table public.community_reports enable row level security;
drop policy if exists "public insert community_reports" on public.community_reports;
create policy "public insert community_reports" on public.community_reports for insert with check (
  exists (select 1 from public.community_posts p where p.id = post_id and p.status = 'visible')
  and (reason is null or length(trim(reason)) between 3 and 500)
);
drop policy if exists "owner manage community_reports" on public.community_reports;
create policy "owner manage community_reports" on public.community_reports
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());

-- ── 4. REWARDS (tasks, items, points ledger, redemptions) ──
create table if not exists public.reward_tasks (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references public.branches(id),
  title text not null,
  description text,
  points_value int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.reward_tasks enable row level security;
drop policy if exists "public read active reward_tasks" on public.reward_tasks;
create policy "public read active reward_tasks" on public.reward_tasks for select using (active = true);
drop policy if exists "owner manage reward_tasks" on public.reward_tasks;
create policy "owner manage reward_tasks" on public.reward_tasks
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());

create table if not exists public.reward_items (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references public.branches(id),
  title text not null,
  description text,
  points_required int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.reward_items enable row level security;
drop policy if exists "public read active reward_items" on public.reward_items;
create policy "public read active reward_items" on public.reward_items for select using (active = true);
drop policy if exists "owner manage reward_items" on public.reward_items;
create policy "owner manage reward_items" on public.reward_items
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());

create table if not exists public.member_points_ledger (
  id uuid primary key default uuid_generate_v4(),
  member_id uuid not null references public.members(id) on delete cascade,
  points_delta int not null,
  reason text,
  related_task_id uuid references public.reward_tasks(id),
  awarded_by uuid references public.admin_users(id),
  created_at timestamptz not null default now()
);
alter table public.member_points_ledger enable row level security;
drop policy if exists "coach manage own branch points_ledger" on public.member_points_ledger;
create policy "coach manage own branch points_ledger" on public.member_points_ledger for all
  using (exists (select 1 from public.members m where m.id = member_points_ledger.member_id and public.can_access_branch(m.branch_id)))
  with check (exists (select 1 from public.members m where m.id = member_points_ledger.member_id and public.can_access_branch(m.branch_id)));
create index if not exists idx_points_ledger_member on public.member_points_ledger(member_id);

create table if not exists public.reward_redemptions (
  id uuid primary key default uuid_generate_v4(),
  member_id uuid not null references public.members(id) on delete cascade,
  reward_item_id uuid not null references public.reward_items(id),
  points_spent int not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','fulfilled')),
  requested_at timestamptz not null default now(),
  resolved_by uuid references public.admin_users(id),
  resolved_at timestamptz
);
alter table public.reward_redemptions enable row level security;
drop policy if exists "coach manage own branch redemptions" on public.reward_redemptions;
create policy "coach manage own branch redemptions" on public.reward_redemptions for all
  using (exists (select 1 from public.members m where m.id = reward_redemptions.member_id and public.can_access_branch(m.branch_id)))
  with check (exists (select 1 from public.members m where m.id = reward_redemptions.member_id and public.can_access_branch(m.branch_id)));
create index if not exists idx_redemptions_member on public.reward_redemptions(member_id);

-- ── 5. ATHLETES, RESULTS, RANKINGS ──
create table if not exists public.athletes (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references public.branches(id),
  event_id uuid references public.events(id),
  full_name text not null,
  category text check (category in ('hilo','functional','box','step')),
  bio text,
  media_library_id uuid references public.media_library(id),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.athletes enable row level security;
drop policy if exists "public read active athletes" on public.athletes;
create policy "public read active athletes" on public.athletes for select using (active = true);
drop policy if exists "owner or own branch manage athletes" on public.athletes;
create policy "owner or own branch manage athletes" on public.athletes for all
  using (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)))
  with check (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)));
create index if not exists idx_athletes_event on public.athletes(event_id);
create index if not exists idx_athletes_branch on public.athletes(branch_id);

create table if not exists public.results (
  id uuid primary key default uuid_generate_v4(),
  event_id uuid not null references public.events(id),
  athlete_id uuid not null references public.athletes(id) on delete cascade,
  category text,
  placement int,
  score numeric(6,2),
  notes text,
  created_at timestamptz not null default now()
);
alter table public.results enable row level security;
drop policy if exists "public read results" on public.results;
create policy "public read results" on public.results for select using (true);
drop policy if exists "owner manage results" on public.results;
create policy "owner manage results" on public.results
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());
create index if not exists idx_results_event on public.results(event_id);
create index if not exists idx_results_athlete on public.results(athlete_id);

create table if not exists public.rankings (
  id uuid primary key default uuid_generate_v4(),
  event_id uuid references public.events(id),
  athlete_id uuid not null references public.athletes(id) on delete cascade,
  category text,
  rank_position int not null,
  notes text,
  updated_at timestamptz not null default now()
);
alter table public.rankings enable row level security;
drop policy if exists "public read rankings" on public.rankings;
create policy "public read rankings" on public.rankings for select using (true);
drop policy if exists "owner manage rankings" on public.rankings;
create policy "owner manage rankings" on public.rankings
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());
create index if not exists idx_rankings_event on public.rankings(event_id);

-- ── 6. ENQUIRIES & AVAILABILITY ──
create table if not exists public.enquiries (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references public.branches(id),
  name text not null,
  phone text,
  email text,
  message text,
  source text default 'upcoming_page',
  status text not null default 'new' check (status in ('new','contacted','closed')),
  created_at timestamptz not null default now()
);
alter table public.enquiries enable row level security;
drop policy if exists "public insert enquiries" on public.enquiries;
create policy "public insert enquiries" on public.enquiries for insert with check (
  length(trim(name)) between 2 and 120
  and (phone is null or length(trim(phone)) between 7 and 30)
  and (email is null or length(trim(email)) <= 254)
  and (message is null or length(message) <= 3000)
  and status = 'new'
);
drop policy if exists "owner or own branch manage enquiries" on public.enquiries;
create policy "owner or own branch manage enquiries" on public.enquiries for all
  using (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)))
  with check (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)));
create index if not exists idx_enquiries_branch on public.enquiries(branch_id);
create index if not exists idx_enquiries_status on public.enquiries(status);

create table if not exists public.availability (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references public.branches(id),
  day_of_week int not null check (day_of_week between 0 and 6),
  time_start time not null,
  time_end time not null,
  slot_type text default 'general' check (slot_type in ('classes','personal_training','online','general')),
  notes text,
  active boolean not null default true
);
alter table public.availability enable row level security;
drop policy if exists "public read active availability" on public.availability;
create policy "public read active availability" on public.availability for select using (active = true);
drop policy if exists "coach manage own availability" on public.availability;
create policy "coach manage own availability" on public.availability
  for all using (public.can_access_branch(branch_id)) with check (public.can_access_branch(branch_id));
create index if not exists idx_availability_branch on public.availability(branch_id);

-- ── 7. CAMPAIGNS ──
create table if not exists public.campaigns (
  id uuid primary key default uuid_generate_v4(),
  title text not null,
  subtitle text,
  description text,
  button_text text,
  button_url text,
  media_library_id uuid references public.media_library(id),
  branch_id uuid references public.branches(id),
  campaign_type text default 'announcement' check (campaign_type in
    ('event_promo','memory','holiday','announcement','emergency','coach_birthday','branch_anniversary')),
  start_date date,
  end_date date,
  priority int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.campaigns enable row level security;
drop policy if exists "public read active campaigns" on public.campaigns;
create policy "public read active campaigns" on public.campaigns for select using (active = true);
drop policy if exists "owner or own branch manage campaigns" on public.campaigns;
create policy "owner or own branch manage campaigns" on public.campaigns for all
  using (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)))
  with check (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)));
create index if not exists idx_campaigns_active_dates on public.campaigns(active, start_date, end_date);
create index if not exists idx_campaigns_branch on public.campaigns(branch_id);

-- ── 8. PRICING PLANS, REWARD RULES, CHALLENGES & SUBMISSIONS ──
create table if not exists public.pricing_plans (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references public.branches(id) on delete cascade,
  plan_key text not null,
  label text not null,
  price numeric(10,2) not null,
  period_note text,
  description text,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (branch_id, plan_key)
);
alter table public.pricing_plans enable row level security;
drop policy if exists "public read active pricing_plans" on public.pricing_plans;
create policy "public read active pricing_plans" on public.pricing_plans for select using (active = true);
drop policy if exists "manager manage own pricing_plans" on public.pricing_plans;
create policy "manager manage own pricing_plans" on public.pricing_plans
  for all using (public.can_access_branch(branch_id)) with check (public.can_access_branch(branch_id));

create table if not exists public.reward_rules (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references public.branches(id) on delete cascade,
  rule_key text not null,
  title text not null,
  description text,
  required_count int,
  reward_text text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (branch_id, rule_key)
);
alter table public.reward_rules enable row level security;
drop policy if exists "public read active reward_rules" on public.reward_rules;
create policy "public read active reward_rules" on public.reward_rules for select using (active = true);
drop policy if exists "manager manage own reward_rules" on public.reward_rules;
create policy "manager manage own reward_rules" on public.reward_rules
  for all using (public.can_access_branch(branch_id)) with check (public.can_access_branch(branch_id));

create table if not exists public.challenges (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references public.branches(id) on delete cascade,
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
alter table public.challenges enable row level security;
drop policy if exists "public read active challenges" on public.challenges;
create policy "public read active challenges" on public.challenges for select using (active = true);
drop policy if exists "manager manage challenges" on public.challenges;
create policy "manager manage challenges" on public.challenges for all
  using (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)))
  with check (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)));

create table if not exists public.challenge_submissions (
  id uuid primary key default uuid_generate_v4(),
  challenge_id uuid references public.challenges(id) on delete set null,
  branch_id uuid references public.branches(id),
  member_name text not null,
  member_phone text,
  period_month date not null default (date_trunc('month', current_date)::date),
  value_achieved numeric,
  note text,
  status text not null default 'pending' check (status in ('pending','verified','rejected')),
  verified_by uuid references public.admin_users(id),
  verified_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.challenge_submissions enable row level security;
drop policy if exists "public insert pending challenge_submissions" on public.challenge_submissions;
create policy "public insert pending challenge_submissions" on public.challenge_submissions
  for insert with check (
    status = 'pending'
    and length(trim(member_name)) between 2 and 120
    and (member_phone is null or length(trim(member_phone)) between 7 and 30)
    and (value_achieved is null or value_achieved >= 0)
    and (
      challenge_id is null
      or exists (
        select 1 from public.challenges c
        where c.id = challenge_id and c.active = true
          and (c.branch_id is null or c.branch_id = challenge_submissions.branch_id)
      )
    )
  );
drop policy if exists "manager manage challenge_submissions" on public.challenge_submissions;
create policy "manager manage challenge_submissions" on public.challenge_submissions for all
  using (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)))
  with check (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)));
create index if not exists idx_challenge_submissions_branch on public.challenge_submissions(branch_id, period_month);

-- ── 9. APP SETTINGS & HOLIDAY OVERRIDES ──
create table if not exists public.app_settings (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references public.branches(id) on delete cascade,
  setting_key text not null,
  setting_value text,
  label text,
  is_public boolean not null default true,
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_app_settings_unique
  on public.app_settings (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), setting_key);
alter table public.app_settings enable row level security;
drop policy if exists "public read public app_settings" on public.app_settings;
create policy "public read public app_settings" on public.app_settings for select using (is_public = true);
drop policy if exists "manager manage app_settings" on public.app_settings;
create policy "manager manage app_settings" on public.app_settings for all
  using (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)))
  with check (public.is_owner_admin() or (branch_id is not null and public.can_access_branch(branch_id)));

create table if not exists public.holiday_overrides (
  id uuid primary key default uuid_generate_v4(),
  holiday_date date not null,
  name text not null,
  kind text not null default 'add' check (kind in ('add','remove','adjust')),
  morning_class boolean not null default true,
  note text,
  created_at timestamptz not null default now()
);
alter table public.holiday_overrides enable row level security;
drop policy if exists "public read holiday_overrides" on public.holiday_overrides;
create policy "public read holiday_overrides" on public.holiday_overrides for select using (true);
drop policy if exists "owner manage holiday_overrides" on public.holiday_overrides;
create policy "owner manage holiday_overrides" on public.holiday_overrides
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());

-- ── 10. ADDITIVE PRODUCT VARIANTS (for structured eYomphakathi Wear options) ──
-- Stores real sizes, colours, optional hex swatches, SKU, price overrides,
-- and per-variant stock linked to existing public.products rows.
create table if not exists public.product_variants (
  id uuid primary key default uuid_generate_v4(),
  product_id uuid not null references public.products(id) on delete cascade,
  size_label text,
  colour text,
  colour_hex text check (colour_hex is null or colour_hex ~ '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$'),
  sku text unique,
  price_override numeric(10,2) check (price_override is null or price_override >= 0),
  stock_qty int not null default 0 check (stock_qty >= 0),
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  constraint product_variants_requires_option check (
    (size_label is not null and length(trim(size_label)) > 0)
    or (colour is not null and length(trim(colour)) > 0)
  )
);
alter table public.product_variants enable row level security;
drop policy if exists "public read active product_variants" on public.product_variants;
create policy "public read active product_variants" on public.product_variants
  for select using (
    active = true
    and exists (select 1 from public.products p where p.id = product_variants.product_id and p.active = true)
  );
drop policy if exists "admin manage product_variants" on public.product_variants;
create policy "admin manage product_variants" on public.product_variants
  for all using (
    exists (
      select 1 from public.products p
      where p.id = product_variants.product_id
        and (public.is_owner_admin() or (p.branch_id is not null and public.can_access_branch(p.branch_id)))
    )
  )
  with check (
    exists (
      select 1 from public.products p
      where p.id = product_variants.product_id
        and (public.is_owner_admin() or (p.branch_id is not null and public.can_access_branch(p.branch_id)))
    )
  );
create index if not exists idx_product_variants_product on public.product_variants(product_id);

-- ── 11. SAFE API GRANTS (RLS continues to enforce row-level security) ──
-- Restores read access for public catalogue/content tables (including
-- `categories`, currently returning HTTP 401 42501 for anon) while keeping
-- private tables (`admin_users`, `members`, `orders`, `order_items`,
-- `payments`, `bookings`, `class_bookings`, `inventory_log`, `notifications`,
-- `loyalty_points`, `push_subscriptions`) strictly restricted.
grant usage on schema public to anon, authenticated;

grant select on table
  public.branches,
  public.categories,
  public.products,
  public.product_variants,
  public.classes,
  public.events,
  public.news_posts,
  public.coupons,
  public.reviews,
  public.media_library,
  public.campaigns,
  public.athletes,
  public.results,
  public.rankings,
  public.availability,
  public.pricing_plans,
  public.reward_rules,
  public.challenges,
  public.reward_tasks,
  public.reward_items,
  public.community_posts,
  public.holiday_overrides,
  public.app_settings
  to anon, authenticated;

grant insert on table
  public.enquiries,
  public.community_reports,
  public.challenge_submissions
  to anon, authenticated;

grant select, insert, update, delete on table
  public.attendance,
  public.member_points_ledger,
  public.reward_redemptions,
  public.enquiries,
  public.community_reports,
  public.challenge_submissions,
  public.product_variants
  to authenticated;

-- Categories remain Owner-only for writes.
drop policy if exists "admin all categories" on public.categories;
drop policy if exists "owner manage categories" on public.categories;
create policy "owner manage categories" on public.categories
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());

-- ============================================================================
-- NOTE ON CHECKOUT (`orders` / `order_items`):
-- No `anon` SELECT policy is granted on `orders` or `order_items`, so private
-- customer order records remain protected. Note that if the browser submits
-- an anonymous order via `.insert(...).select().single()`, PostgREST returns
-- HTTP 401/42501 unless an authenticated session or server-side order endpoint
-- handles returning the receipt reference. `tfa-shop.js` handles this honestly
-- by displaying "Online Save Not Confirmed" and handing the exact summary to
-- WhatsApp whenever Supabase does not confirm the saved order row.
--
-- After applying, reload PostgREST schema cache if needed:
notify pgrst, 'reload schema';
-- ============================================================================
