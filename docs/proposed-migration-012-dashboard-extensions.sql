-- ============================================================================
-- PROPOSED MIGRATION 012 — DASHBOARD EXTENSIONS (FOR APPROVAL ONLY)
-- DO NOT EXECUTE AUTOMATICALLY.
-- Review against live schema via information_schema.tables BEFORE applying.
-- Strictly additive: does not drop, truncate, or modify existing tables/data.
-- Target project: tfdnhmlurpmnywegowtu
-- ============================================================================

-- 1. APPEND-ONLY AUDIT LOG (Owner read-only)
create table if not exists public.audit_log (
  id uuid primary key default uuid_generate_v4(),
  actor_id uuid references public.admin_users(id) on delete set null,
  actor_role text,
  branch_id uuid references public.branches(id) on delete set null,
  action text not null,          -- e.g. 'product.update_price', 'staff.change_role'
  entity_type text not null,     -- e.g. 'products', 'members', 'admin_users'
  entity_id text,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz not null default now()
);
alter table public.audit_log enable row level security;
drop policy if exists "owner read audit_log" on public.audit_log;
create policy "owner read audit_log" on public.audit_log
  for select using (public.is_owner_admin());
-- Inserts should occur only via SECURITY DEFINER triggers or server-side service role.
create index if not exists idx_audit_log_created on public.audit_log(created_at desc);
create index if not exists idx_audit_log_entity on public.audit_log(entity_type, entity_id);

-- 2. PRODUCT VARIANTS (Structured sizes/colours/stock for eYomphakathi Wear)
create table if not exists public.product_variants (
  id uuid primary key default uuid_generate_v4(),
  product_id uuid not null references public.products(id) on delete cascade,
  label text not null,           -- e.g. 'S', 'M', 'L', 'XL'
  sku text unique,
  price_override numeric(10,2),
  stock_qty int not null default 0 check (stock_qty >= 0),
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
alter table public.product_variants enable row level security;
drop policy if exists "public read active product_variants" on public.product_variants;
create policy "public read active product_variants" on public.product_variants
  for select using (active = true);
drop policy if exists "admin manage product_variants" on public.product_variants;
create policy "admin manage product_variants" on public.product_variants
  for all using (
    exists (
      select 1 from public.products p
      where p.id = product_variants.product_id
        and (public.is_owner_admin() or (p.branch_id is not null and public.can_access_branch(p.branch_id)))
    )
  );
create index if not exists idx_product_variants_product on public.product_variants(product_id);

-- 3. MUSIC PLAYLISTS & TRACKS (Direct audio ordering & duration target)
create table if not exists public.music_playlists (
  id uuid primary key default uuid_generate_v4(),
  title text not null,
  category text,
  description text,
  artwork_url text,
  target_duration_minutes int not null default 25 check (target_duration_minutes > 0),
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.music_playlists enable row level security;
drop policy if exists "public read active music_playlists" on public.music_playlists;
create policy "public read active music_playlists" on public.music_playlists
  for select using (active = true);
drop policy if exists "owner manage music_playlists" on public.music_playlists;
create policy "owner manage music_playlists" on public.music_playlists
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());

create table if not exists public.music_tracks (
  id uuid primary key default uuid_generate_v4(),
  playlist_id uuid not null references public.music_playlists(id) on delete cascade,
  media_library_id uuid references public.media_library(id) on delete set null,
  title text not null,
  audio_url text not null,
  duration_seconds int check (duration_seconds is null or duration_seconds >= 0),
  track_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.music_tracks enable row level security;
drop policy if exists "public read active music_tracks" on public.music_tracks;
create policy "public read active music_tracks" on public.music_tracks
  for select using (active = true);
drop policy if exists "owner manage music_tracks" on public.music_tracks;
create policy "owner manage music_tracks" on public.music_tracks
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());
create index if not exists idx_music_tracks_playlist on public.music_tracks(playlist_id, track_order);

-- 4. WEB PUSH SUBSCRIPTIONS (Required for real send-push delivery)
create table if not exists public.push_subscriptions (
  id uuid primary key default uuid_generate_v4(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  branch_id uuid references public.branches(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "owner manage push_subscriptions" on public.push_subscriptions;
create policy "owner manage push_subscriptions" on public.push_subscriptions
  for all using (public.is_owner_admin()) with check (public.is_owner_admin());

-- 5. OPTIONAL GRANTS (Review before enabling)
grant select on table public.product_variants, public.music_playlists, public.music_tracks
  to anon, authenticated;
grant select on table public.audit_log to authenticated;
