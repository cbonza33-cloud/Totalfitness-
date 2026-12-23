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
  for update using (is_owner_admin());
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
alter publication supabase_realtime add table attendance;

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
  for insert with check (bucket_id = 'media' and is_admin());
create policy "admin update media" on storage.objects
  for update using (bucket_id = 'media' and is_admin());
create policy "admin delete media" on storage.objects
  for delete using (bucket_id = 'media' and is_admin());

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
