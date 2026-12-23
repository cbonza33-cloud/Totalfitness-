-- ============================================================
-- database-tfa-foundation.sql
-- Total Fitness Academy — foundational schema.
-- This file is specific to the TFA Supabase project. It is NOT a copy of
-- Hair-Herb Saloon's database.sql (that file was never read or reused —
-- this was reconstructed strictly from what migration-002 through
-- migration-010 and the TFA application code (admin.js/auth.js) actually
-- reference). Run this FIRST, before migration-002.
--
-- SCOPE: only what migration-002 and migration-003 require to run
-- without error. Tables not needed until later (branches, classes,
-- events, etc.) are intentionally left to migration-003+ — they already
-- create those themselves.
-- ============================================================

create extension if not exists "uuid-ossp";

-- ============================================================
-- ADMIN_USERS — required by: migration-003 (ALTER + policy replacement),
-- auth.js (login/PIN), admin.js (role/branch lookup on every page load)
-- ============================================================
create table if not exists admin_users (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  role text not null default 'owner' check (role in ('owner','manager','staff')),
  pin_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table admin_users enable row level security;

-- security definer: sees the real row count regardless of the caller's
-- own RLS-filtered view of admin_users (needed so first-admin bootstrap
-- can tell an empty table apart from "no permission to see any rows")
create or replace function admin_users_is_empty() returns boolean as $$
  select not exists(select 1 from admin_users);
$$ language sql security definer stable;

create or replace function is_admin() returns boolean as $$
  select exists (
    select 1 from admin_users
    where id = auth.uid() and active = true
  );
$$ language sql security definer stable;

create or replace function has_admin() returns boolean as $$
  select exists(select 1 from admin_users where active = true);
$$ language sql security definer stable;
grant execute on function has_admin() to anon, authenticated;

-- Exact names below are required — migration-004 later runs
-- `drop policy if exists "<name>"` against these specific names to
-- replace them with the owner-only-write security fix. Different names
-- here would make that fix silently fail to remove the original
-- (broader) policy, leaving both active side by side.
create policy "admin select admin_users" on admin_users for select using (is_admin());
create policy "admin update admin_users" on admin_users for update using (is_admin());
create policy "admin delete admin_users" on admin_users for delete using (is_admin());
create policy "bootstrap or admin insert admin_users" on admin_users
  for insert with check (is_admin() or admin_users_is_empty());

-- ============================================================
-- CATEGORIES — required by: admin.js (Products tab category grouping)
-- ============================================================
create table if not exists categories (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  slug text not null unique,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table categories enable row level security;
create policy "public read active categories" on categories for select using (active = true);
create policy "admin all categories" on categories for all using (is_admin());

-- ============================================================
-- PRODUCTS — required by: migration-003 (ALTER adds brand/branch_id),
-- migration-010 (seeds Wear), tfa-shop.js (Wear/Nutrition storefront),
-- admin.js (Products tab, Add Product form)
-- ============================================================
create table if not exists products (
  id uuid primary key default uuid_generate_v4(),
  category_id uuid references categories(id) on delete set null,
  name text not null,
  unit text,
  price numeric(10,2) not null default 0,
  image_url text,
  description text,
  stock_qty int not null default 0,
  in_stock boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table products enable row level security;
create policy "public read active products" on products for select using (active = true);
-- Exact name required — migration-003 replaces this with a brand/branch
-- aware version via `drop policy if exists "admin all products"`.
create policy "admin all products" on products for all using (is_admin());

-- ============================================================
-- ORDERS + ORDER_ITEMS — required by: migration-002 (ALTER adds
-- collection_time), migration-003 (ALTER adds brand/branch_id),
-- migration-006 (ALTER adds order_type), tfa-shop.js (checkout),
-- admin.js (Orders tab)
-- ============================================================
create table if not exists orders (
  id uuid primary key default uuid_generate_v4(),
  customer_name text not null,
  customer_phone text not null,
  status text not null default 'pending'
    check (status in ('pending','confirmed','preparing','ready','completed','cancelled')),
  subtotal numeric(10,2) not null default 0,
  discount numeric(10,2) not null default 0,
  total numeric(10,2) not null default 0,
  payment_method text not null default 'whatsapp'
    check (payment_method in ('whatsapp','cash')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid','paid','failed','refunded')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table orders enable row level security;
create policy "public insert orders" on orders for insert with check (true);
-- Exact name required — migration-003 replaces this with a branch-aware
-- version via `drop policy if exists "admin all orders"`.
create policy "admin all orders" on orders for all using (is_admin());

create table if not exists order_items (
  id uuid primary key default uuid_generate_v4(),
  order_id uuid not null references orders(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  product_name text not null,
  qty int not null default 1,
  unit_price numeric(10,2) not null,
  line_total numeric(10,2) not null
);
alter table order_items enable row level security;
create policy "public insert order_items" on order_items for insert with check (true);
create policy "admin all order_items" on order_items for all using (is_admin());

-- ============================================================
-- BOOKINGS — required by: admin.js (Bookings tab exists in the shared
-- dashboard code; TFA's own class scheduling uses class_bookings from
-- migration-003 instead, but the Bookings tab's underlying table is
-- still queried by the shared admin.js, so it must exist)
-- ============================================================
create table if not exists bookings (
  id uuid primary key default uuid_generate_v4(),
  customer_name text not null,
  customer_phone text not null,
  service text not null,
  booking_date date not null,
  booking_time time not null,
  status text not null default 'pending'
    check (status in ('pending','confirmed','completed','cancelled','no_show')),
  notes text,
  created_at timestamptz not null default now()
);
alter table bookings enable row level security;
create policy "public insert bookings" on bookings for insert with check (true);
create policy "admin all bookings" on bookings for all using (is_admin());

-- ============================================================
-- PAYMENTS, INVENTORY_LOG, NOTIFICATIONS, REVIEWS, COUPONS,
-- LOYALTY_POINTS — required by: admin.js references these tables in the
-- shared dashboard code paths (Alerts tab, stock adjustment logging)
-- ============================================================
create table if not exists payments (
  id uuid primary key default uuid_generate_v4(),
  order_id uuid references orders(id) on delete cascade,
  provider text not null check (provider in ('cash','whatsapp_manual')),
  amount numeric(10,2) not null,
  status text not null default 'pending'
    check (status in ('pending','success','failed','refunded')),
  reference text,
  raw_response jsonb,
  created_at timestamptz not null default now()
);
alter table payments enable row level security;
create policy "admin all payments" on payments for all using (is_admin());

create table if not exists inventory_log (
  id uuid primary key default uuid_generate_v4(),
  product_id uuid not null references products(id) on delete cascade,
  change_qty int not null,
  reason text not null,
  changed_by uuid references admin_users(id),
  created_at timestamptz not null default now()
);
alter table inventory_log enable row level security;
create policy "admin all inventory_log" on inventory_log for all using (is_admin());

create table if not exists notifications (
  id uuid primary key default uuid_generate_v4(),
  type text not null check (type in ('new_order','new_booking','low_stock','system')),
  title text not null,
  message text,
  read boolean not null default false,
  related_id uuid,
  created_at timestamptz not null default now()
);
alter table notifications enable row level security;
create policy "admin all notifications" on notifications for all using (is_admin());

create table if not exists reviews (
  id uuid primary key default uuid_generate_v4(),
  product_id uuid references products(id) on delete cascade,
  customer_name text not null,
  rating int not null check (rating between 1 and 5),
  comment text,
  approved boolean not null default false,
  created_at timestamptz not null default now()
);
alter table reviews enable row level security;
create policy "public insert reviews" on reviews for insert with check (true);
create policy "public read approved reviews" on reviews for select using (approved = true);
create policy "admin all reviews" on reviews for all using (is_admin());

create table if not exists coupons (
  id uuid primary key default uuid_generate_v4(),
  code text not null unique,
  discount_type text not null check (discount_type in ('percent','fixed')),
  discount_value numeric(10,2) not null,
  min_order numeric(10,2) default 0,
  usage_limit int,
  times_used int not null default 0,
  active boolean not null default true,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
alter table coupons enable row level security;
create policy "public read active coupons" on coupons for select using (active = true);
create policy "admin all coupons" on coupons for all using (is_admin());

create table if not exists loyalty_points (
  id uuid primary key default uuid_generate_v4(),
  customer_phone text not null unique,
  points int not null default 0,
  updated_at timestamptz not null default now()
);
alter table loyalty_points enable row level security;
create policy "admin all loyalty_points" on loyalty_points for all using (is_admin());

-- ============================================================
-- INDEXES
-- ============================================================
create index if not exists idx_products_category on products(category_id);
create index if not exists idx_order_items_order on order_items(order_id);
create index if not exists idx_orders_status on orders(status);
create index if not exists idx_bookings_date on bookings(booking_date);
create index if not exists idx_inventory_product on inventory_log(product_id);

-- ============================================================
-- MANUAL STEP after running this file: create the first Owner account.
-- The admin.html "Create Owner Account" first-run screen does this for
-- you automatically — no manual SQL insert needed.
-- ============================================================
