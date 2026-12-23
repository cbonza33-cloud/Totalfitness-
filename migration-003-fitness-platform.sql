-- ============================================================
-- migration-003-fitness-platform.sql
-- Total Fitness Academy — rebrand + expansion of Hair-Herb Saloon backend.
-- Run once in Supabase SQL Editor AFTER database.sql and migration-002.
-- Adds: branches, coach-scoped RLS, classes/timetable, class bookings,
-- events/ticketing, news & announcements, loyalty (weight-loss), and
-- brand-tagging for the shared products/orders tables (fitness /
-- nutrition / wear all live in the same tables you already have).
-- Nothing below drops or rewrites existing tables — it only extends them.
-- ============================================================

-- ---------- BRANCHES ----------
create table if not exists branches (
  id uuid primary key default uuid_generate_v4(),
  slug text not null unique,              -- 'cbonza' | 'lungisa' | 'linda'
  coach_name text not null,
  area text not null,
  branch_name text not null,              -- e.g. 'KwaMashu K Section Branch'
  whatsapp text not null,                 -- digits only, e.g. '0678818629'
  active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into branches (slug, coach_name, area, branch_name, whatsapp)
values
  ('cbonza',  'Coach Cbonza',  'KwaMashu K Section', 'KwaMashu K Section Branch',        '0679818629'),
  ('lungisa', 'Coach Lungisa', 'KwaMashu E Section', 'KwaMashu E Section – Scout Hall',  '0620296345'),
  ('linda',   'Coach Linda',   'Newlands West',      'Newlands West – Castle Hill',      '0625600946')
on conflict (slug) do nothing;

-- ---------- ADMIN_USERS: add branch scoping ----------
-- role stays owner/manager/staff (existing). We add role 'coach' and a
-- nullable branch_id. Owner/manager keep branch_id = null = "all branches".
alter table admin_users drop constraint if exists admin_users_role_check;
alter table admin_users add constraint admin_users_role_check
  check (role in ('owner','manager','staff','coach'));
alter table admin_users add column if not exists branch_id uuid references branches(id);

-- Helper: is the current user a global admin (owner/manager), branch-unscoped?
create or replace function is_owner_admin() returns boolean as $$
  select exists (
    select 1 from admin_users
    where id = auth.uid() and active = true and role in ('owner','manager')
  );
$$ language sql security definer stable;

-- Helper: the branch_id the current coach is scoped to (null if owner/manager/none)
create or replace function my_branch_id() returns uuid as $$
  select branch_id from admin_users where id = auth.uid() and active = true;
$$ language sql security definer stable;

-- Helper: can current user act on this specific branch?
create or replace function can_access_branch(b uuid) returns boolean as $$
  select is_owner_admin() or my_branch_id() = b;
$$ language sql security definer stable;

alter table branches enable row level security;
drop policy if exists "public read active branches" on branches;
create policy "public read active branches" on branches for select using (active = true);
drop policy if exists "owner all branches" on branches;
create policy "owner all branches" on branches for all using (is_owner_admin());

-- ---------- BRAND TAGGING on shared tables ----------
-- products/orders/bookings already exist from Hair-Herb Saloon. We tag them
-- so one Supabase backend serves three storefronts (fitness / nutrition /
-- wear) without duplicating tables.
alter table products add column if not exists brand text not null default 'fitness'
  check (brand in ('fitness','nutrition','wear'));
alter table products add column if not exists branch_id uuid references branches(id);
alter table orders add column if not exists brand text not null default 'fitness'
  check (brand in ('fitness','nutrition','wear'));
alter table orders add column if not exists branch_id uuid references branches(id);

-- Coaches manage only their own branch's products; owner manages all.
drop policy if exists "admin all products" on products;
create policy "admin all products" on products for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

drop policy if exists "admin all orders" on orders;
create policy "admin all orders" on orders for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

-- ---------- MEMBERS ----------
create table if not exists members (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references branches(id),
  full_name text not null,
  phone text not null,
  membership_type text not null default 'classes'
    check (membership_type in ('classes','personal_training','online')),
  joined_at date not null default current_date,
  weight_start numeric(5,2),
  weight_current numeric(5,2),
  weight_updated_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table members enable row level security;
drop policy if exists "coach manage own members" on members;
create policy "coach manage own members" on members for all
  using (can_access_branch(branch_id));

-- ---------- CLASS TIMETABLE ----------
create table if not exists classes (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references branches(id),
  class_type text not null default 'in_person'
    check (class_type in ('in_person','online','personal_training')),
  week_label text,                 -- 'Week 1', 'Week 2' (Cbonza's rotating cycle)
  days text not null,              -- 'Monday-Thursday', 'Saturday'
  time_start time not null,
  time_end time not null,
  price numeric(10,2) not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table classes enable row level security;
drop policy if exists "public read active classes" on classes;
create policy "public read active classes" on classes for select using (active = true);
drop policy if exists "coach manage own classes" on classes;
create policy "coach manage own classes" on classes for all
  using (can_access_branch(branch_id));

-- Class/membership bookings (separate from Hair-Herb's service `bookings`
-- table, which stays as-is for its original booking_date/time shape).
create table if not exists class_bookings (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid not null references branches(id),
  class_id uuid references classes(id) on delete set null,
  member_name text not null,
  member_phone text not null,
  status text not null default 'pending'
    check (status in ('pending','confirmed','cancelled')),
  created_at timestamptz not null default now()
);
alter table class_bookings enable row level security;
drop policy if exists "public insert class_bookings" on class_bookings;
create policy "public insert class_bookings" on class_bookings for insert with check (true);
drop policy if exists "coach manage own class_bookings" on class_bookings;
create policy "coach manage own class_bookings" on class_bookings for all
  using (can_access_branch(branch_id));

-- ---------- LOYALTY (Coach Cbonza branch only, weight-loss based) ----------
alter table members add column if not exists loyalty_points int not null default 0;
alter table members add column if not exists loyalty_awarded_at timestamptz;

-- Coach-triggered RPC (not automatic): coach confirms a >5kg loss within 31
-- days and awards points manually — avoids false triggers from bad data entry.
create or replace function award_loyalty_if_eligible(p_member_id uuid) returns boolean as $$
declare
  m members%rowtype;
  days_elapsed int;
  kg_lost numeric;
begin
  select * into m from members where id = p_member_id;
  if m is null or m.weight_start is null or m.weight_current is null then
    return false;
  end if;
  days_elapsed := current_date - m.weight_updated_at::date;
  kg_lost := m.weight_start - m.weight_current;
  if kg_lost > 5 and days_elapsed <= 31 then
    update members set loyalty_points = loyalty_points + 1, loyalty_awarded_at = now()
      where id = p_member_id;
    return true;
  end if;
  return false;
end;
$$ language plpgsql security definer;
grant execute on function award_loyalty_if_eligible(uuid) to authenticated;

-- ---------- EVENTS (e.g. World Cup of Aerobics) ----------
create table if not exists events (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references branches(id),   -- null = academy-wide event
  title text not null,
  description text,
  event_date date not null,
  time_start time,
  time_end time,
  venue text,
  ticket_price numeric(10,2),
  ticket_whatsapp_override text,             -- e.g. always routes to Lungisa
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table events enable row level security;
drop policy if exists "public read active events" on events;
create policy "public read active events" on events for select using (active = true);
drop policy if exists "owner manage events" on events;
create policy "owner manage events" on events for all using (is_owner_admin());

insert into events (title, description, event_date, time_start, time_end, venue, ticket_price, ticket_whatsapp_override)
select 'World Cup of Aerobics', 'Annual academy-wide aerobics event.', '2026-07-25', '08:00', '20:00',
       'KwaMashu L Community Hall', 199.99, '0620296345'
where not exists (select 1 from events where title = 'World Cup of Aerobics');

-- ---------- NEWS & ANNOUNCEMENTS ----------
create table if not exists news_posts (
  id uuid primary key default uuid_generate_v4(),
  branch_id uuid references branches(id),   -- null = academy-wide
  category text not null default 'announcement'
    check (category in ('announcement','upcoming_event','past_event','highlight','collab')),
  title text not null,
  body text,
  media_url text,
  media_type text check (media_type in ('image','video')),
  published boolean not null default true,
  created_at timestamptz not null default now()
);
alter table news_posts enable row level security;
drop policy if exists "public read published news" on news_posts;
create policy "public read published news" on news_posts for select using (published = true);
drop policy if exists "coach manage own news" on news_posts;
create policy "coach manage own news" on news_posts for all
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)));

-- ---------- INDEXES ----------
create index if not exists idx_members_branch on members(branch_id);
create index if not exists idx_classes_branch on classes(branch_id);
create index if not exists idx_class_bookings_branch on class_bookings(branch_id);
create index if not exists idx_products_brand on products(brand);
create index if not exists idx_products_branch on products(branch_id);
create index if not exists idx_orders_brand on orders(brand);
create index if not exists idx_news_branch on news_posts(branch_id);

-- ---------- REALTIME ----------
alter publication supabase_realtime add table members;
alter publication supabase_realtime add table classes;
alter publication supabase_realtime add table class_bookings;
alter publication supabase_realtime add table news_posts;

-- ============================================================
-- MANUAL STEP after running this file:
-- Assign each coach's admin_users row to their branch, e.g.:
--   update admin_users set role='coach',
--     branch_id=(select id from branches where slug='lungisa')
--     where id='<LUNGISA-AUTH-UID>';
-- Keep the existing owner account's role as 'owner' (branch_id stays null
-- so it continues to see/manage every branch, exactly as it does today).
-- ============================================================
