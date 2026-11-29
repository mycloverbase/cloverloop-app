# Shopping cart, multi-product checkout and order management: deployment guide

Buyers can add several products from one creator to a cart and pay for them in a single Razorpay
payment on that creator's connected account. Each order has an order number, one row per
purchased product, one download entitlement per product, and one consolidated purchase email with
a separate secure link for each product. Creators get an Orders dashboard with search, filters, an
order detail page and a rate-limited **Resend download links** action.

Nothing here changes Razorpay OAuth, settlement, commission or plan rules. The order is still a
`razorpay_checkout_orders` row, so the existing commission snapshot, Free-plan sales-limit trigger,
webhooks, verification and refund handling apply unchanged to the order total.

## How it works

| Step | Where |
|---|---|
| Buyer adds products; the cart lives in `localStorage` (`cloverloop.cart.v1`), one creator per cart, maximum 20 products | `src/lib/cart/store.ts`, `AddToCartButton`, `StorefrontCart` |
| Adding a product from another creator asks the buyer to keep or replace the cart, never merges | `CartConflictDialog` in `src/components/cart/add-to-cart-button.tsx` |
| Opening the cart re-checks prices and availability; changed or removed products are shown to the buyer | `POST /api/cart/validate` (public view `published_storefront_products`, 120 requests/hour per IP) |
| Checkout creates one order and its items, priced from the database | `POST /api/checkout/create-order` (`productIds[]`, or legacy `productId`) → `create_razorpay_cart_checkout_order` |
| One Razorpay order for the total, on the creator's account | Same route, `POST /v1/orders` with the creator's OAuth token; notes carry the order ID and number |
| Payment is confirmed only by the verified webhook | Unchanged: `/api/webhooks/razorpay` → `record_razorpay_checkout_payment` (now creates one entitlement per item) |
| One email lists every product with its own download button | `processRazorpayPurchaseEmailQueue` → `getOrderEmail`; links are `/purchase-download#orderId=…&entitlementId=…&expiresAt=…&signature=…` |
| Buyer downloads a product | `POST /api/purchase-download/email` → `record_paid_product_download_by_entitlement` (60-second signed storage URL) |
| Creator lists, searches and opens orders | `/dashboard/orders` → `get_my_checkout_orders`; `/dashboard/orders/[orderId]` → `get_my_checkout_order` |
| Creator resends download links | Server action `resendOrderDownloadLinksAction` → `request_my_order_download_links_resend`, then an immediate send attempt |
| Admin platform order report | `admin_list_checkout_orders` (guarded by `is_cloverloop_admin()`) |

### Rules enforced on the server

- **Prices:**
  - The browser only sends product IDs.
  - The database prices every item, checks each product is published, active, paid, has a file and belongs to that storefront, and stores price and name snapshots on the order items.
  - The API refuses an order if the items don't add up to the order total.
- **Idempotency:**
  - A checkout token maps to exactly one order.
  - Reusing the token with different products fails (`checkout_key_conflict`).
  - If prices or availability change after checkout started, the request fails with `cart_items_changed`. The buyer is asked to review the cart and gets a new token.
- **Payment:**
  - Orders become `paid` only through the existing verified webhook path.
  - Duplicate webhooks don't create duplicate entitlements, because entitlements are unique on `(order_id, product_id)`.
- **Downloads:**
  - Every product has its own expiry and download limit.
  - A link signs `entitlement.<order>.<entitlement>.<expiry>` with `PURCHASE_DOWNLOAD_LINK_SECRET`, so it can't be reused for another product or order.
  - Storage paths are never exposed.
- **Resend:**
  - Only the order's creator can resend, and only for paid, ready orders with a download still available.
  - Maximum 3 per order in 24 hours. Each resend is audited in `razorpay_order_activity`.
  - A resend reuses the purchase email pipeline under a new delivery generation, which gives it a new Resend idempotency key.
  - It never creates a payment, extends expiry, or resets download counts.
- **Isolation:**
  - Creators can only read their own orders, items and activity (RLS and `auth.uid()` checks in the functions).
  - The order-creation and email functions are `service_role` only.
  - Buyers have no access to order rows.

### Backward compatibility

- Every existing order gets an order number (`CL-100001`…), totals and one order item, backfilled in the migration.
- Existing entitlements are linked to their order item.
- `create_razorpay_checkout_order` (the single-product function used by the currently deployed app) still works. A trigger gives its orders an order item, so payments made during the deploy window are fulfilled normally.
- Single-product orders keep `product_id` on the order and the order's token hash on their entitlement.
- Purchase emails already sent keep working: the order-level link path (`verifyPurchaseDownloadTicket`, `record_paid_product_download_by_order`) is unchanged for single-product orders.
- Review invitations are now created per purchased product. Reviews are unique per `(order_id, product_id)`.

## Required environment variables

No new variables. The feature uses the existing checkout settings:
`RAZORPAY_CHECKOUT_ENABLED`, `RAZORPAY_OAUTH_MODE`, the Razorpay OAuth app credentials,
`RAZORPAY_PARTNER_WEBHOOK_SECRET`, `PURCHASE_DOWNLOAD_LINK_SECRET`, `RESEND_API_KEY` and
`RESEND_FROM_EMAIL`. Add to Cart only appears when checkout is enabled and the creator's Razorpay
account is connected for the active mode.

## Deployment steps

1. **Apply the migration before deploying the app.** New code reads `compare_at_price_paise` and calls the new functions.
   - Until the migration runs, any app build containing this code fails to load storefront products. That includes `npm run dev` pointed at the remote project: `/dashboard/storefront` shows "Your products could not be loaded".
   - Paste `supabase/migrations/20261129120000_cart_checkout_orders.sql` into the Supabase SQL editor, or run `supabase db push`.
   - The migration runs in one transaction. It is additive and keeps all existing columns.
2. Confirm it applied:
   ```sql
   select count(*) filter (where order_number is null) as missing_numbers,
          count(*) as orders
     from public.razorpay_checkout_orders;
   select count(*) from public.razorpay_checkout_order_items;
   ```
   `missing_numbers` must be 0, and the item count must equal the number of orders.
3. Deploy the app (push to `main`; Vercel builds it).
4. Run the test checklist below in **Test mode** (`RAZORPAY_OAUTH_MODE=test`) before relying on it in Live mode.

### If the migration fails on the remote database

The remote project has drifted from the migration history before (the missing
`storefront_products` unique constraint fixed in the reviews migration). If
`create or replace view public.published_storefront_products` fails with
"cannot change name of view column", that view's remote column list differs. Send the error, and
the output of `select pg_get_viewdef('public.published_storefront_products'::regclass)`, before
changing anything.

## Test checklist

Test mode, with a creator whose Razorpay test account is connected and at least three paid products:

- [ ] Product cards and the product page show **Add to cart**. An original price shows struck through with "% off".
- [ ] Adding two products updates the floating cart count. The drawer shows thumbnails, prices, savings and the total.
- [ ] Reloading the page or opening a second tab keeps the cart.
- [ ] Adding a product from a second creator shows **Start a new cart?**. **Keep current cart** changes nothing.
- [ ] Change a product's price in the dashboard, then reopen the cart: a notice shows the price change and the total updates.
- [ ] Unpublish a product in the cart: it is removed with a notice.
- [ ] **Proceed to checkout** → name and email → one Razorpay payment for the total → the confirmation shows the order number and every product.
- [ ] Exactly one email arrives, with the order number, each product and price, the total and one **Download** button per product.
- [ ] Each button downloads only its own product. Repeating past the limit shows "expired or has reached its limit".
- [ ] **Buy now** on a single product still works, and its email has one **Download Product** button.
- [ ] `/dashboard/orders` lists the order. Search by order number, buyer email and product name; filter by status and dates; page through results.
- [ ] Order detail shows the items, download usage, email status, payment IDs and the CloverLoop fee.
- [ ] **Resend download links** sends the same links. The fourth resend within 24 hours is refused. History lists each resend.
- [ ] Signed in as a different creator, `/dashboard/orders/<first creator's order id>` returns 404.
- [ ] Admin dashboard revenue figures still match the order totals.

## Known limitations

- **Guest carts only.** Buyers have no accounts, so carts live in the browser and don't follow a buyer across devices.
- **Quantity is always 1.** Each product can be bought once per order; the schema stores `quantity` for later use.
- **Partial refunds aren't mapped to products.** A refund applies to the order. Only a refund covering the full order total marks it Refunded or excludes it from reviews. Download access isn't revoked automatically, which matches existing behaviour.
- **Order item names for historical orders** are snapshots of the product names at migration time, because older orders didn't store them.
- **Old emails for multi-product orders.** An order-level email link can't identify a product when an order has several. This can't happen with emails sent before this release, because all of those orders contain one product.

## Files

- Migration: `supabase/migrations/20261129120000_cart_checkout_orders.sql`
- Cart: `src/lib/cart/{cart,store,server}.ts`, `src/components/cart/*`, `src/app/api/cart/validate/route.ts`
- Checkout: `src/app/api/checkout/create-order/route.ts`, `src/components/storefront/paid-product-checkout.tsx` (`CheckoutFlow`)
- Email and downloads: `src/lib/razorpay/purchase-email.ts`, `src/app/api/purchase-download/**`, `src/components/purchase-download.tsx`
- Orders dashboard: `src/app/dashboard/orders/**`, `src/components/orders/*`, `src/lib/orders/creator-orders.ts`
- Original price field: `src/components/storefront/product-manager.tsx`, `setProductCompareAtPriceAction`
- Tests: `tests/cart*.test.ts`, `tests/creator-orders.test.ts`, `tests/purchase-email-cart.test.ts`, `tests/purchase-email-download-entitlement.test.ts`, `tests/razorpay-checkout-api.test.ts`
