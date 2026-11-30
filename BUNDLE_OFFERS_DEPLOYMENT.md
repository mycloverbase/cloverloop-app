# Bundle offers: deployment guide

Creators set "Buy X products, get Y% off" tiers on their Products page. The best tier a cart
qualifies for is shown in the cart and applied automatically at checkout, as one discount on the
cart subtotal.

Nothing here changes Razorpay OAuth, settlement, commission or plan rules. The order is still one
`razorpay_checkout_orders` row. Commission, the Free-plan sales limit, webhooks and payment
verification already work from `amount_paise`, which is now the discounted total.

## Rules

| Rule | Where it is enforced |
|---|---|
| Up to 5 tiers per storefront; `min_quantity` 2–20, `discount_percent` 1–90 | `save_my_bundle_offers`, table checks, `validateBundleOfferTiers` |
| More products must give a bigger discount; no duplicate quantities | `save_my_bundle_offers` (`duplicate_bundle_quantity`, `bundle_discount_not_increasing`), the editor |
| X counts distinct paid products in one cart (each product has quantity 1) | `create_razorpay_cart_checkout_order` passes the item count |
| Only the best qualifying tier applies; tiers never stack | `bundle_offer_for_cart` (`order by min_quantity desc limit 1`) |
| Discount = `greatest(least(floor(subtotal × pct / 100), subtotal − 100), 0)` | `bundle_offer_for_cart`, the only place the charged discount is calculated |
| The total never drops below 100 paise (Razorpay minimum) | Same formula |
| One on/off switch per creator; switched-off tiers are kept but never shown or applied | `is_active` on every tier; `published_storefront_bundle_offers` and `bundle_offer_for_cart` filter on it |
| Every plan, every paid product; shown as one cart-level line | No plan check; order items keep full prices |
| Refused while the storefront is `deletion_pending` | `save_my_bundle_offers` (`storefront_deletion_pending`) |

The browser mirrors the formula in `src/lib/cart/bundle-offers.ts` (`bundleDiscountPaise`), but
only for display. What Razorpay charges always comes from the database.

## How it works

| Step | Where |
|---|---|
| Creator edits tiers and the switch | Products page → `BundleOfferManager` → `saveBundleOffersAction` → `save_my_bundle_offers` (replaces all tiers) |
| Visitors see active tiers | `published_storefront_bundle_offers` (owner rights, published stores only) → `getPublishedBundleOffers` → `StorefrontBundleBanner` (storefront and product page, only when checkout is enabled) |
| The cart shows the hint, the bundle line and the discounted total | `StorefrontCart` with `cartTotalsWithBundle`; `/api/cart/validate` returns the current `bundleOffers` |
| Checkout prices the cart and applies the tier | `create_razorpay_cart_checkout_order`: subtotal from items, discount from `bundle_offer_for_cart`, `amount_paise = subtotal − discount`, tier stored on the order |
| A retry with the same checkout token after the tier changed | Fails with `cart_items_changed`; the buyer reviews the cart and gets a new token |
| Razorpay order | `/api/checkout/create-order` checks items = subtotal and subtotal − discount = amount, and adds `cloverloop_bundle_discount_paise` to the notes |
| Buyer email and creator order detail | `getOrderEmail` adds "Bundle discount −₹…" before Total paid; the order detail shows "Bundle discount" |

## Database changes (`supabase/migrations/20261203090000_bundle_offers.sql`)

- **New table `storefront_bundle_offers`:** unique `(storefront_id, min_quantity)`. Creators can only `SELECT` their own rows. All writes go through `save_my_bundle_offers`, and the Creator Agreement trigger applies.
- **New view `published_storefront_bundle_offers`:**
  - `security_barrier`, `security_invoker = false`, granted to `anon`, `authenticated`, `service_role`.
  - Keep it owner-rights. Dismiss the Security Advisor "Security Definer View" warning for it; see `20261202120000_restore_public_view_owner_rights.sql`.
- **New function `save_my_bundle_offers(jsonb, boolean)`:** `authenticated`.
- **New function `bundle_offer_for_cart(uuid, integer, integer)`:** `service_role` only.
- **`razorpay_checkout_orders` gains three columns:** `bundle_discount_paise` (default 0), `bundle_min_quantity`, `bundle_discount_percent`.
  - `razorpay_checkout_orders_subtotal_check` is now `amount_paise = subtotal_paise - bundle_discount_paise`.
  - `razorpay_checkout_orders_bundle_check` requires the three columns to be all empty or all set.
- **`create_razorpay_cart_checkout_order` is dropped and recreated** with the same inputs. It returns four more columns: `subtotal_paise`, `bundle_discount_paise`, `bundle_min_quantity`, `bundle_discount_percent`. Order items are unchanged and keep full prices.

## Deploy (migration before app)

1. **Apply the migration** with `supabase db push --remote` (preferred: check `--dry-run` first), or paste it into the Supabase SQL editor.
   - It's safe on the currently deployed app: existing orders all have no discount and satisfy the new checks.
   - The deployed checkout route ignores the extra returned columns.
   - No creator can have tiers until the new app is live.
2. **Run the checks below.**
3. **Deploy the app** by pushing `main`.

## SQL checks after the migration

Run these in the Supabase SQL editor:

```sql
-- 1. The table, view and functions exist, with the expected grants.
select to_regclass('public.storefront_bundle_offers') as tiers_table,
       to_regclass('public.published_storefront_bundle_offers') as public_view;
select has_function_privilege('anon', 'public.bundle_offer_for_cart(uuid, integer, integer)', 'execute') as anon_can_price,      -- false
       has_function_privilege('service_role', 'public.bundle_offer_for_cart(uuid, integer, integer)', 'execute') as service_can_price, -- true
       has_function_privilege('authenticated', 'public.save_my_bundle_offers(jsonb, boolean)', 'execute') as creators_can_save; -- true

-- 2. The view runs with owner rights (expect security_invoker=false).
select relname, reloptions from pg_class where relname = 'published_storefront_bundle_offers';

-- 3. Every existing order satisfies the new checks (expect 0).
select count(*) from public.razorpay_checkout_orders
 where amount_paise <> subtotal_paise - bundle_discount_paise
    or bundle_discount_paise <> 0;

-- 4. The checkout function returns the new columns.
select pg_get_function_result('public.create_razorpay_cart_checkout_order(text, uuid[], text, text, text, text)'::regprocedure);

-- 5. Rounding matches the app (needs a storefront with a 2→10% tier saved, as the service role):
-- select * from public.bundle_offer_for_cart('<storefront id>', 2, 79800);  -- discount_paise 7980
```

## Test-mode checklist

With `RAZORPAY_OAUTH_MODE=test` and a test creator connected:

**Setting up tiers**
- [ ] On Products, add "Buy 2, get 10% off" and "Buy 3, get 20% off", then save.
- [ ] Duplicate quantities, a smaller discount for more products, and values out of range are all refused with a message.
- [ ] A tier above your number of active paid products shows the "can't reach this offer yet" warning.

**Storefront and cart**
- [ ] The storefront shows "Buy more, save more" with both chips, and the product page shows "Bundle and save".
- [ ] One product in the cart shows "Add 1 more product to get 10% off your cart.".
- [ ] Two products show the bundle line, the discounted total and the next-tier hint.
- [ ] Three products apply only 20%.

**Payment and records**
- [ ] Pay for a 2-product cart. The Razorpay amount equals the cart total, and the order notes have `cloverloop_bundle_discount_paise`.
- [ ] The purchase email shows "Bundle discount" before Total paid.
- [ ] The creator's order detail shows Subtotal, Bundle discount and Total paid.
- [ ] The CloverLoop fee is calculated on the discounted total.

**Switching off and changing tiers**
- [ ] Untick "Show offers on my storefront" and save. The banner disappears, the cart charges full price, and the tiers are still in the editor.
- [ ] Change a tier while a buyer is on the checkout step, then retry payment. The buyer is told the cart changed.

## Files

- **Database:** `supabase/migrations/20261203090000_bundle_offers.sql`
- **Pricing logic:** `src/lib/cart/bundle-offers.ts` (shared) and `src/lib/cart/bundle-offers-server.ts` (`getPublishedBundleOffers`)
- **Dashboard:** `src/app/dashboard/products/bundle-offer-actions.ts`, `src/app/dashboard/products/page.tsx`, `src/components/storefront/bundle-offer-manager.tsx` and `src/components/storefront/bundle-offers.css`
- **Storefront:**
  - `src/components/storefront/storefront-bundle-banner.tsx`, `public-storefront.tsx` and `product-detail-view.tsx`
  - `src/app/[slug]/page.tsx` and `src/app/[slug]/product/[productId]/page.tsx`
- **Cart and checkout:** `src/components/cart/storefront-cart.tsx`, `src/components/cart/cart.css`, `src/app/api/cart/validate/route.ts` and `src/app/api/checkout/create-order/route.ts`
- **Email and orders:** `src/lib/razorpay/purchase-email.ts`, `src/components/orders/creator-order-detail.tsx` and `src/components/orders/orders.css`
- **Previews:** `src/app/dev/storefront-themes/page.tsx` (`bundles=1`) and `src/app/dev/dashboard-preview/page.tsx` (`page=products`, `bundles=none|off`)
- **Tests:** `tests/bundle-offers.test.ts` and `tests/razorpay-checkout-api.test.ts`
