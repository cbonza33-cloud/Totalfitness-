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
  using (is_owner_admin() or (branch_id is not null and can_access_branch(branch_id)) or (branch_id is null and is_admin()));

create index if not exists idx_media_library_category on media_library(category);
create index if not exists idx_media_library_branch on media_library(branch_id);
alter publication supabase_realtime add table media_library;
