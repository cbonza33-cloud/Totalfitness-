-- ============================================================
-- migration-010-nutrition-wear-seed.sql
-- Restores eYomphakathi Wear's real product data from the original client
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
  ('T-Shirt',   'Each', 149.99),
  ('Tracksuit', 'Each', 349.99),
  ('Cap',       'Each', 99.99),
  ('Half Cap',  'Each', 99.99)
) as v(name, unit, price)
where not exists (
  select 1 from products p where p.name = v.name and p.brand = 'wear'
);
