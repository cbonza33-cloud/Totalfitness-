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
alter publication supabase_realtime add table campaigns;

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

-- ============================================================
-- SEED: Coach Cbonza's Women's Day Morning Workout as the current active
-- campaign — data only, no code change needed for the hero to show this.
-- ============================================================
insert into campaigns (title, subtitle, description, button_text, button_url, branch_id, campaign_type, active, priority)
select
  'TOTAL FITNESS ACADEMY — K SECTION',
  'Coach Cbonza''s Women''s Day Morning Workout',
  'Join Coach Cbonza for a special Women''s Day morning workout at the K Section branch.',
  'CONTACT COACH CBONZA',
  'https://wa.me/27679818629',
  b.id,
  'holiday',
  true,
  10
from branches b
where b.slug = 'cbonza'
  and not exists (
    select 1 from campaigns where title = 'TOTAL FITNESS ACADEMY — K SECTION'
  );

-- ============================================================
-- NOT DONE HERE (explicitly deferred, per instruction):
-- - Branch-specific push notification targeting (needs a subscription-to-
--   member identity decision first)
-- - Thursday recurring-content system
-- - Visual campaign calendar UI
-- ============================================================
