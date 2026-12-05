# CloverLoop — CLAUDE.md

## Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16.4.6 — App Router, Server Actions |
| Language | TypeScript |
| Styling | Tailwind CSS v4 |
| Database / Auth / Storage | Supabase (Postgres, Row-Level Security, Storage buckets) |
| Edge Functions | Supabase Edge Functions (`supabase/functions/`) |
| Payments | Razorpay (checkout, webhooks, OAuth for creator accounts) |
| Email | Resend (transactional; via `src/lib/resend/`) |
| Icons | Lucide React |
| Analytics | Vercel Analytics + Google Tag Manager |
| Testing | Vitest (`tests/**/*.test.ts`) |
| Deployment | Vercel (`vercel.json`) |
| Image optimisation | Sharp + Next.js AVIF/WebP pipeline |

## Key folders

```
src/
  app/
    (auth)/            # Login / signup pages
    [slug]/            # Creator storefront public pages (cloverloop.in/:username)
    api/               # Next.js route handlers
      checkout/        # Razorpay checkout initiation (single product or cart)
      cart/            # Cart price/availability validation
      reviews/         # Buyer review token lookup and submission
      razorpay/        # OAuth & webhook endpoints
      webhooks/        # Supabase / Resend webhooks
      cron/            # Scheduled jobs
    dashboard/         # Creator dashboard (requires auth)
      admin/           # Admin-only: overview, order book, storefronts, users (manage accounts), Auto DM waitlist
      storefront/      # Publish / manage storefront
      products/        # Product CRUD
      orders/          # Creator order list, order detail, resend download links
      billing/         # Plan & Pro Creator subscription (Razorpay Subscriptions)
      gifts/           # Send a Cheer: gifts received (Pro)
      events/          # Events (Pro): workshops, live shows, one-to-one services, bookings, Google Calendar
      auto-dm/         # Auto DM (coming soon; Pro at launch): waitlist open to all creators
      razorpay/        # Connect Razorpay account
    storefront-preview/  # Unauthenticated storefront preview
    blog/ guides/ resources/ compare/  # SEO content pages
  components/
    dashboard/         # Dashboard UI components
    storefront/        # Public storefront UI
    onboarding/        # Onboarding flow components
  lib/
    supabase/          # Supabase client helpers (client|server|admin|public).ts
    razorpay/          # Checkout, OAuth, webhook fulfilment, emails
    storefront/        # Storefront business logic + product uploads
    dashboard/         # Admin & sales overview queries
    resend/            # Email webhook signature
    account/           # Account-level utilities
    site.ts            # Shared site constants, page copy, FAQ data
supabase/
  migrations/          # Postgres migrations (run via Supabase CLI)
  functions/           # Edge Functions (Deno)
tests/                 # Vitest unit + integration tests
content/               # Markdown blog / guide source files
tools/                 # Node scripts (asset optimiser)
public/                # Static assets (images, downloads)
```

## Environment variables

Required in `.env.local`:

```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
NEXT_PUBLIC_SITE_URL=http://localhost:3000
```

Razorpay, Resend, and other secrets are added as needed for the features under test.

## Commands

```bash
npm run dev          # Start local dev server (Next.js fast refresh)
npm run build        # Production build
npm start            # Serve production build
npm run lint         # ESLint
npm run typecheck    # tsc --noEmit (no emit, type-check only)
npm test             # Vitest unit + integration tests
npm run optimize:assets  # Compress/convert images in public/
```

## Routing conventions

- **`src/app/[slug]/`** — public creator storefront; `:slug` is the creator's chosen username.
- **`src/app/dashboard/`** — authenticated area; protected by Supabase session middleware (`src/proxy.ts`).
- **Server Actions** live in `actions.ts` files co-located with their route segment.
- **API routes** (`route.ts`) are used for Razorpay webhooks, OAuth callbacks, and cron handlers that must run outside the React render cycle.

## Supabase clients

Four helpers in `src/lib/supabase/`:

| File | Use |
|---|---|
| `client.ts` | Browser-side (React components) |
| `server.ts` | Server Components, Server Actions |
| `admin.ts` | Service-role operations (admin routes, cron) |
| `public.ts` | Unauthenticated reads (storefronts, public pages) |

## Styling

- `src/app/globals.css` is the large legacy stylesheet. `src/app/platform-polish.css` (imported right after it in the root layout) is the consistency layer for dashboard, auth and buyer pages.
- `src/app/home.css` styles the homepage only (scoped under `.home`).
- `src/components/storefront/storefront-themes.css` holds the public storefront themes (minimal, editorial, bold). Selectors start with `main.storefront-shell` / `main.storefront-theme-*` so they win over legacy rules. Editor previews render the real `PublicStorefront` in an iframe with copied styles, so previews always match.
- Stores without a banner use `DEFAULT_STOREFRONT_BANNER_URL` (`public/images/storefront/default-banner.webp`), tinted to the store's accent colour.

## Development previews

Dev-only pages (404 outside `next dev`) render real components with sample data — useful because the dashboard needs auth against a remote Supabase project:

- `/dev/storefront-themes?theme=minimal|editorial|bold&palette=default|plum|clay|ink|mono&view=product&gallery=1&banner=custom&avatar=none&products=none&reviews=none` (`gallery=1` previews mixed images and a lazy YouTube slide)
- `/dev/storefront-themes` also renders the cart (Add to cart, drawer, conflict dialog); add `cart=off` to hide it. The drawer calls `/api/cart/validate`, which won't find the sample products, so mock that route when testing the drawer.
- `/dev/dashboard-preview?page=overview|storefront|products|orders|billing|reviews|profile|settings|help|auto-dm&state=empty` (`page=auto-dm&pro=0` or `&joined=1` shows the Auto DM states) (`page=storefront&published=1&social=1` shows a published store with sample social links) (`page=products&bundles=none|off` shows the bundle offer editor empty or switched off) (`page=billing&billing=none|pending|active|cancelling|failed|ended&mode=test&reconnect=1` shows billing states; `page=gifts`, `page=events` and `page=events-form&type=workshop|live_show|service` show the Pro features). `/dev/storefront-themes` also takes `cheer=1`, `events=1`, `bundles=1` (sample bundle tiers) and `view=event|session` (`page=orders&order=1&resend=sent|limited|…` shows the order detail)

## Product reviews

Verified-buyer reviews with automated invitations 5 days after payment. Schema, RLS and all eligibility rules live in `supabase/migrations/20261128120000_product_reviews.sql`; app code is in `src/lib/reviews/`, `src/components/reviews/` and `/api/reviews/*`. Deployment, env vars (`REVIEW_TOKEN_SECRET`, `REVIEW_INVITATIONS_ENABLED`, `REVIEW_INVITATION_BATCH_SIZE`) and the test checklist are in `PRODUCT_REVIEWS_DEPLOYMENT.md`.

## Cart, checkout and orders

Buyers can check out several products from one creator in one Razorpay payment. The parent order is still a `razorpay_checkout_orders` row (commission, plan limits and webhooks are unchanged); products are rows in `razorpay_checkout_order_items` with one `product_purchase_entitlements` row each, and one consolidated purchase email has a signed link per entitlement. The cart is guest-only (`localStorage`, one creator, max 20). Schema and functions: `supabase/migrations/20261129120000_cart_checkout_orders.sql`; deployment order (migration before app), behaviour and the test checklist: `CART_CHECKOUT_DEPLOYMENT.md`.

## Bundle offers

- **What creators set:** "Buy X products, get Y% off" tiers, on the Products page.
  - Up to 5 tiers per storefront.
  - More products must give a bigger discount.
  - One on/off switch per creator.
  - Available on every plan.
- **How it's applied:** only the best qualifying tier, as one cart-level discount off the subtotal. Order items keep full prices; the parent order stores `bundle_discount_paise` and the tier, and `amount_paise = subtotal_paise - bundle_discount_paise`.
- **Keep the rounding in sync:** the charged discount is calculated only in `bundle_offer_for_cart` (SQL). `src/lib/cart/bundle-offers.ts` (`bundleDiscountPaise`) must keep exactly the same rounding: `greatest(least(floor(subtotal * pct / 100), subtotal - 100), 0)`.
- **References:** schema in `supabase/migrations/20261203090000_bundle_offers.sql`; deploy steps, SQL checks and test checklist in `BUNDLE_OFFERS_DEPLOYMENT.md`.

## Marketplace

The public `/marketplace` page searches published digital products through `public.search_marketplace_products`, which returns only public card fields and enforces storefront, product, account-status and admin-lock eligibility. Apply `20261203110000_marketplace_search.sql`, `20261203120000_marketplace_product_type_filter.sql`, then `20261205080000_marketplace_creator_exclusion.sql` before deploying the app. Product-page discovery links pass an excluded creator username; the database applies that exclusion before counting and paginating. “Courses” maps to the existing `Education & Learning` / `Courses` subcategory; “Digital Product” excludes that subcategory. Cards link to the original `/{username}/product/{productId}` route, so checkout and product delivery stay creator-specific.

## Pro Creator billing

Pro Creator is a Razorpay subscription on CloverLoop's own Razorpay account (`RAZORPAY_BILLING_*` keys and a Pro plan ID per mode, not the creator OAuth apps). `creator_subscriptions` is synced from Razorpay's API on every webhook, checkout callback and a daily cron; `plan_entitlements` grants Pro through `creator_subscription_grants_pro`. Test-mode subscriptions only grant Pro to accounts with `billing_test_account` in auth app metadata. Setup, access rules and the test checklist: `PRO_CREATOR_BILLING_DEPLOYMENT.md`.

## Send a Cheer and Events (Pro Creator)

Gifts (`creator_cheers`) and bookings (`event_bookings`) are their own records, paid through the creator's Razorpay OAuth connection and confirmed only after the captured payment is verified (server-side confirm endpoint or the partner webhook queue, which falls through product orders → gifts → bookings). Both are gated by `creator_is_pro()` in the database. Ticket capacity uses 15-minute holds under an event row lock; one-to-one double booking is prevented by the `event_bookings_no_overlap` exclusion constraint; slot rules exist in SQL (`service_slot_is_bookable`) and TS (`src/lib/events/slots.ts`) and must stay in sync. Google Calendar tokens are AES-GCM encrypted (`src/lib/google/calendar.ts`). Configuration, Google Cloud setup and the test checklist: `PRO_MONETISATION_DEPLOYMENT.md`.

## Email, consent and admin management

- **Email:** all email goes through `src/lib/email/send.ts`; never call Resend directly.
  - `sendTransactionalEmail` sends from `app.cloverloop.in` and never checks consent.
  - `sendMarketingEmail` sends only from `mail.cloverloop.in`. It sends only to recipients that `marketing_email_recipient_status` allows (explicit consent, not unsubscribed or suppressed), and adds signed unsubscribe links.
  - Every send is logged in `email_delivery_log`.
- **Admin:** pages under `/dashboard/admin/*` use `requireAdminContext()`, and every admin database function checks `is_cloverloop_admin()`.
  - Removing an account is a deactivation: a sign-in ban plus a storefront lock. Nothing is deleted.
  - Unpublishing a product or storefront sets an admin lock that the creator can't undo.
  - Every admin action writes `admin_audit_log`.
- **Auto DM:** stays inactive until `AUTO_DM_LIVE=true`. Any creator can join the waitlist (`20261202130000_auto_dm_waitlist_all_creators.sql`); the feature itself is planned for Pro Creator at launch.
- **References:** the schema is in `supabase/migrations/20261202090000_platform_enhancements.sql`. DNS, Resend and Supabase SMTP setup, plus the test checklist, are in `PLATFORM_ENHANCEMENTS_DEPLOYMENT.md`.

## Notes

- **Next.js version** — this project runs Next.js **16**, which has breaking changes from earlier versions. Read `node_modules/next/dist/docs/` before modifying framework-level config (see `AGENTS.md`).
- **Server Actions body limit** — set to `11 MB` in `next.config.ts` to support product file uploads.
- **Razorpay OAuth** — creators connect their own Razorpay account; payments flow directly to them. See `src/lib/razorpay/oauth.ts`.
- **Reserved usernames** — `src/lib/storefront/reserved-usernames.ts` blocks slug conflicts with app routes.
- **Tests** — integration tests that touch Supabase are in `*.integration.test.ts`; they expect a local Supabase stack or suitable test credentials.
