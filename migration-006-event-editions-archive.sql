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
