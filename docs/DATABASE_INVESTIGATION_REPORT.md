# Total Fitness Academy V2 — Database Investigation Report

**Supabase Project:** `tfdnhmlurpmnywegowtu` (`https://tfdnhmlurpmnywegowtu.supabase.co`)
**Inspection Method:** Read-only PostgREST `GET` checks and read-only `POST /rpc/has_admin` using the project's public publishable key from `supabase.js`.
**SQL Executed:** **NONE.** No migrations were rerun, no records modified, no policies changed.

---

## 1. Confirmed Accessible via Anon API

| Table / RPC | HTTP Status | Observed Result | Notes |
|---|---:|---|---|
| `public.products` | `200` | `[]` (0 rows) | Public read works. Wear seed items from migration 010 were not returned. |
| `public.has_admin()` RPC | `200` | `false` | Function exists and executes. Indicates no active row exists in `admin_users` (first-time Owner setup not yet completed). |

---

## 2. Exist in Schema Cache, Returning `401 (42501 permission denied)` for `anon`

### Public-facing tables (need `GRANT SELECT` if customer pages should read them)
- `public.branches`
- `public.categories`
- `public.classes`
- `public.events`
- `public.news_posts`
- `public.coupons`
- `public.reviews`

*Impact:* `classes.html`, `world-cup.html` Supabase enrichment, `tfa-live.js`, and category filtering on `nutrition.html` / `wear.html` cannot read these tables as unauthenticated visitors until `GRANT SELECT ... TO anon, authenticated;` is active (note: RLS policies still govern which rows are visible).

### Private / admin tables (`401` is expected for `anon`)
- `public.admin_users`
- `public.members`
- `public.orders`
- `public.order_items`
- `public.bookings`
- `public.class_bookings`
- `public.payments`
- `public.inventory_log`
- `public.notifications`
- `public.loyalty_points`

*Note:* These tables were only tested as `anon`. Authenticated Owner/Manager/Coach access via RLS could not be tested without a signed-in user session.

---

## 3. Returning `404 (PGRST205)` — Missing from PostgREST Schema Cache

Every table defined in migrations 004–011 returned `Could not find the table 'public.<table>' in the schema cache`:

- Migration 004: `attendance`
- Migration 005: `media_library`
- Migration 007: `community_posts`, `community_reports`, `reward_tasks`, `reward_items`, `member_points_ledger`, `reward_redemptions`
- Migration 008: `athletes`, `results`, `rankings`, `enquiries`, `availability`
- Migration 009: `campaigns`
- Migration 011: `pricing_plans`, `reward_rules`, `challenges`, `challenge_submissions`, `app_settings`, `holiday_overrides`

### Recommended Non-Destructive Verification in Supabase SQL Editor (Owner only)
Before running any migration, check directly inside Supabase Studio → SQL Editor:
1. Run a read-only check:
   ```sql
   SELECT table_name
   FROM information_schema.tables
   WHERE table_schema = 'public'
   ORDER BY table_name;
   ```
2. If those tables **do** exist in `information_schema.tables`, reload PostgREST's schema cache:
   ```sql
   NOTIFY pgrst, 'reload schema';
   ```
3. Check grants for `anon` / `authenticated` on public-read tables (`branches`, `categories`, `classes`, `events`, `news_posts`, etc.) via `information_schema.role_table_grants`.
4. Confirm whether the consolidated migrations were run against a different Supabase project/branch or schema if the tables are absent from `information_schema.tables`.

---

## 4. Confirmed Security & Permission Findings

1. **Fixed in `admin.js`:** `isOwner()` previously returned `true` for both `owner` and `manager`. It is now strictly `role === 'owner'`. Managers are scoped strictly to `admin_users.branch_id`; Managers/Coaches/Staff with a `NULL` `branch_id` are blocked from branch operations in the UI.
2. **Backend verification still needed:** Because `admin_users` cannot be queried as `anon`, verify in Postgres that `public.is_owner_admin()` strictly checks `role = 'owner'` (and NOT `role IN ('owner','manager')`) and that RLS policies on `members`, `orders`, `products`, `classes`, `pricing_plans`, `challenges`, and `app_settings` match the Owner vs branch-Manager boundary.
3. **First-time Owner account:** `has_admin()` returned `false`. Claim the Owner account on `/admin` before sharing the URL publicly.
4. **Missing backend endpoints:**
   - `/.netlify/functions/create-coach` is now implemented securely in `server.js` (requires verified Owner Bearer token + server-side `SUPABASE_SERVICE_ROLE_KEY`).
   - `/.netlify/functions/send-push` is secured with Owner verification in `server.js`, returning `501` until `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, the `push_subscriptions` table, and `web-push` package are configured.

---

## 5. Additional Schema Requirements (Not in Migrations 001–011)

The following capabilities require new additive tables proposed separately in `docs/proposed-migration-012-dashboard-extensions.sql` (**do not execute automatically**):

- `public.audit_log` — append-only audit trail for Owner visibility of price, product, staff, role, settings, loyalty, challenge, and reward changes.
- `public.product_variants` — structured sizes/colors/SKUs/stock per product (especially eYomphakathi Wear).
- `public.music_playlists` & `public.music_tracks` — named playlists, cover artwork, track ordering, availability, and target duration limits (25+ min playlists).
- `public.push_subscriptions` — browser Web Push subscription endpoints for `send-push`.
- Hardened RPCs / unique constraints to prevent duplicate loyalty awards, negative point balances, or redeeming unverified challenge entries.
