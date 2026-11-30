# Send a Cheer and Events: deployment guide

Two monetisation features for **active Pro Creators**:

- **Send a Cheer ✨:** visitors gift a creator ₹50, ₹100, ₹200 or any amount from ₹50 to ₹1,00,000.
- **Events:** online workshops, live shows (online or in person) and one-to-one bookings, with optional Google Calendar availability, calendar invites and Google Meet links.

Both take payment through the **creator's own Razorpay account** (the existing OAuth connection) and are confirmed only after the captured payment is verified with Razorpay.

- **Separate records:** gifts (`creator_cheers`) and bookings (`event_bookings`) are kept apart from product orders, entitlements and products.
- **Commission:** the existing plan-based snapshot is reused. Pro uses the 0% ZERO_FEE app, so commission is 0 and recorded per gift and booking.
- **Prices and plans:** commission, subscription and settlement rules are unchanged.

## How it fits together

| Concern | Send a Cheer | Events |
|---|---|---|
| Pro gate (server) | `creator_is_pro()` in `create_cheer_checkout`; creator setting `creator_monetisation_settings.cheers_enabled` | `creator_is_pro()` in `save_my_event`, `save_my_service`, `hold_event_ticket`, `hold_service_slot`; public reads return nothing for non-Pro creators |
| Start payment | `POST /api/cheers/create-order` → Razorpay order on the creator's account (receipt = gift ID) | `POST /api/events/book` → 15-minute hold, then Razorpay order (receipt = booking ID) |
| Confirm | `POST /api/cheers/confirm` (checkout token + payment fetched from Razorpay) | `POST /api/events/bookings/confirm` (same pattern) |
| Webhook | `processRazorpayPartnerWebhookQueue` → `processCheerWebhookPayment` for captured payments that aren't product orders | then `processBookingWebhookPayment` |
| Idempotency | one gift per checkout token; `record_cheer_payment` is a no-op for an already-paid gift | one booking per checkout token; `record_booking_payment` is a no-op once paid |
| Emails | sender confirmation (only if they gave an email) | customer and creator confirmations, cancellations, reschedules, refund-needed and meeting-failed notices |
| Dashboard | **Gifts** (`/dashboard/gifts`) | **Events** (`/dashboard/events`): Overview, Create event, Manage events, Bookings, Calendar, Analytics |

### Rules enforced in the database

- **Amounts:**
  - Gifts must be between ₹50 and ₹1,00,000. Below ₹50, the storefront and API show exactly "Come on, your favourite creator deserves at least ₹50! 😭".
  - Ticket and session prices must be between ₹1 and ₹1,00,000.
  - The browser never sets a price.
- **Anonymous gifts** store no name. The creator sees "Anonymous" and no email; the sender's email is only used for their own receipt.
- **Capacity:**
  - Seats are counted as confirmed bookings plus unexpired 15-minute holds, under a row lock on the event, so concurrent buyers can't exceed capacity.
  - Expired, unpaid holds are released.
  - Registration closes at the deadline or at the start time, whichever is earlier.
- **Double booking:**
  - The exclusion constraint `event_bookings_no_overlap` (using `btree_gist`) makes overlapping one-to-one sessions or holds, including buffer time, impossible for a creator.
  - The creator's own published events also block one-to-one time.
- **Slots:**
  - Weekly windows in the service's time zone, stepping by session length plus buffer.
  - Minimum notice and the maximum booking window apply.
  - The same rule runs in SQL (`service_slot_is_bookable`) and in TypeScript (`slotsForDate`).
- **Late payments:** a payment that arrives after its hold expired is confirmed only if the place is still free. Otherwise the booking is recorded as cancelled, with a refund due for the creator to issue.
- **Private links:** workshop and stream links, venue details for one-to-one sessions, and Meet links are only returned for confirmed bookings, to the customer (private link) or the creator. Public pages never include them.
- **Losing Pro:** public pages and new checkouts stop, but existing gifts, bookings and history stay visible and confirmed bookings remain valid.

### Google Calendar (one-to-one sessions)

- **Connection:** the creator connects at **Events → Calendar** (`/api/google/calendar/connect`).
  - The OAuth state is single-use, bound to the creator and expires after 10 minutes.
  - Tokens are AES-256-GCM encrypted with `GOOGLE_TOKEN_ENCRYPTION_KEY` and never reach the browser.
  - Tokens refresh automatically. A revoked grant (`invalid_grant`) marks the connection `revoked`. Disconnecting revokes the token at Google.
- **Scopes:** `openid`, `email`, `calendar.events` (create and update the events CloverLoop books) and `calendar.freebusy` (busy times only, not event details).
- **Availability:**
  - Slots exclude busy times from Google's free/busy API, re-checked immediately before each booking hold and reschedule.
  - If a connected calendar can't be checked, no slots are offered ("We can't check the creator's calendar right now"). It's never assumed free.
- **After payment:**
  - An event is created in the creator's calendar with the customer invited (`sendUpdates=all`).
  - Online sessions request a Google Meet conference. The link is stored only when Google reports it as created and it's a `https://meet.google.com/…` URL.
  - The customer's confirmation email waits up to 10 minutes for it.
  - If the link arrives later, the confirmation is re-sent with it. If it fails, the booking stays confirmed, the creator gets an email, and they can **Retry meeting link** on the booking, or the daily job retries it (up to 5 attempts).
  - Without Google, online sessions use the service's own meeting link.
- **Cancellations and reschedules** update or delete the calendar event.

### Cancellation, rescheduling and refunds

- **Customers** manage bookings from the private link in their email (`/bookings/manage#ref=…&token=…`).
  - The token is an HMAC of the booking's checkout token hash using `BOOKING_LINK_SECRET`; only its hash is stored.
  - They can cancel, or reschedule one-to-one sessions (up to 3 times), until the creator's cut-off.
- **Creators** can cancel any confirmed booking, reschedule sessions, or cancel a whole event, which cancels every ticket.
- **Refunds are not automatic:** CloverLoop has no refund-issuing workflow. A cancelled paid booking is marked **refund due**. The creator refunds it in Razorpay under their published policy, then clicks **I've refunded this** to record it.
- **Completion:** bookings become **completed** after they end (daily job).

## Required configuration

### Environment variables

| Variable | Purpose |
|---|---|
| `BOOKING_LINK_SECRET` | 32+ character secret for customers' manage-booking links. Bookings are disabled without it. |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | Google OAuth client (below). Without them, Calendar shows "Coming soon" and online sessions use the service's meeting link. |
| `GOOGLE_TOKEN_ENCRYPTION_KEY` | Base64 32-byte key (`openssl rand -base64 32`). Don't rotate it once creators have connected. |
| `RESEND_FROM_EMAIL` | Set to an address on your verified sending domain, e.g. `CloverLoop <hello@app.cloverloop.in>`. Verify `app.cloverloop.in` in Resend first. |

The existing variables are reused: checkout flags (`RAZORPAY_CHECKOUT_ENABLED`), creator OAuth apps and partner webhook secrets, `RESEND_API_KEY`, `CRON_SECRET`, and the free-product rate-limit secret used by checkout.

### Google Cloud Console

1. Create (or choose) a project, then **enable the Google Calendar API**.
2. Under **OAuth consent screen**:
   - **App details:** External user type, app name "CloverLoop", your support email and logo.
   - **Authorised domain:** `cloverloop.in`.
   - **Privacy policy and Terms of service:** links to the pages on cloverloop.in.
3. **Scopes:** add `openid`, `.../auth/userinfo.email`, `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.freebusy`.
4. **Credentials:** create an **OAuth client ID** of type Web application.
   - **Authorised redirect URI:** `https://<production-host>/api/google/calendar/callback`.
   - For local development, also add `http://localhost:3000/api/google/calendar/callback`.
5. **Verification:** the calendar scopes are *sensitive*, so Google requires **app verification** before any creator can connect without an "unverified app" warning; until then, only listed test users can connect (up to 100).
   - Plan for this in your launch timeline: verification can take several weeks.
   - You'll need a short demo video of the connect flow and how the data is used.

### Razorpay

No changes. Gifts and bookings use each creator's existing OAuth connection, and the partner application webhooks you already have (`payment.captured`) confirm them. Pro Creators connect through the ZERO_FEE app.

### Cron

`/api/cron/events` runs daily at 04:45 UTC (added to `vercel.json`). It:
- releases expired holds;
- marks past bookings completed;
- retries pending or failed Meet links;
- sends queued booking emails.

The existing `razorpay-webhook-process` cron also retries gift emails. Holds are also released inline whenever someone books.

## Deployment steps

1. **Apply the migrations in order:**
   - `supabase/migrations/20261130120000_send_a_cheer.sql`
   - `supabase/migrations/20261201090000_events_and_bookings.sql`

   The second one enables `btree_gist` (allowed on Supabase) and reserves the `bookings` storefront username.
2. Confirm:
   ```sql
   select count(*) from public.creator_cheers;            -- 0
   select count(*) from public.event_bookings;            -- 0
   select conname from pg_constraint where conname = 'event_bookings_no_overlap';
   select exists (select 1 from public.storefront_reserved_usernames where username = 'bookings');
   ```
   If a storefront already uses the username `bookings`, rename it before deploying: the new `/bookings/manage` route takes precedence.
3. Set `BOOKING_LINK_SECRET` and the Google variables, and point `RESEND_FROM_EMAIL` at the verified domain. Then deploy.
4. Pro Creator must be live (see `PRO_CREATOR_BILLING_DEPLOYMENT.md`). Only Pro accounts can use either feature.

## Test checklist (test mode)

Use a Pro test account: a billing test account with a test subscription, and a ZERO_FEE test Razorpay connection.

**Send a Cheer**
- [ ] A non-Pro creator sees "Send a Cheer is part of Pro Creator", and the setting can't be switched on.
- [ ] A Pro creator switches it on: the storefront shows **Send a Cheer ✨** with the tagline.
- [ ] ₹50, ₹100, ₹200 and a custom ₹150.50 open Razorpay Checkout with that amount.
- [ ] Entering ₹30 shows exactly "Come on, your favourite creator deserves at least ₹50! 😭". `0`, `-5`, `50.555` and `abc` are rejected. The API rejects `amountPaise: 4900` with the same message.
- [ ] After a test payment, the gift appears under **Gifts** with its message, and the sender gets a receipt email.
- [ ] An anonymous gift shows "Anonymous" with no email.
- [ ] A failed or closed checkout records no successful gift. Replaying the Razorpay webhook doesn't duplicate it.
- [ ] The gift doesn't appear under **Orders**.

**Events**
- [ ] Create and publish an online workshop with capacity 2. Its page shows seats left and no meeting link.
- [ ] Two buyers book. A third sees "sold out". While someone is mid-checkout their seat is held, and it's released after 15 minutes.
- [ ] Confirmation emails reach the customer (with the link) and the creator.
- [ ] Publish an in-person live show: the venue is shown publicly.
- [ ] Create a one-to-one service with availability, a buffer and minimum notice.
- [ ] Without Google connected, slots respect the availability, buffer and notice.
- [ ] Connect Google Calendar; a busy event in Google hides that slot.
- [ ] Book a session: a calendar event with a Meet link is created and the customer is invited.
- [ ] Try to book the same slot from two browsers at once: only one succeeds.
- [ ] From the customer's email link, reschedule (calendar updated, both emailed), then cancel (refund due shown). After the cut-off, online changes are refused.
- [ ] As the creator, cancel a booking, mark it refunded, and cancel an event with attendees.
- [ ] Analytics shows bookings, revenue and refunds; product orders and gifts aren't counted there.

**Regression:** product checkout, the cart, download links and Pro billing still work, and existing orders are unchanged.

## Known limitations and external dependencies

- **Google verification** is required before general availability of Calendar connections (see above).
- **No automatic refunds:** refunds are issued by the creator in Razorpay, then recorded in CloverLoop.
- **One ticket per checkout;** buyers can't buy several seats at once.
- **Workshops and live shows** don't create Google Calendar events or Meet links. They use the link or venue the creator provides. Calendar sync and Meet are for one-to-one sessions.
- **Background jobs run daily** (Vercel cron). Meet retries also happen at booking time and on demand from the booking page; holds are released inline.
- **Legacy webhook path:** only the partner application webhook path routes gift and booking payments. The legacy test-mode account webhook path doesn't, but every checkout is also confirmed through the server-side confirm endpoint.
- **Admin recovery** for a failed meeting is the creator's **Retry meeting link** button, or `select public.set_booking_meeting(<booking id>, 'ready', null, '<meet url>', null);` run by an admin after creating the link manually.

## Files

- Migrations: `supabase/migrations/20261130120000_send_a_cheer.sql`, `supabase/migrations/20261201090000_events_and_bookings.sql`
- Send a Cheer:
  - Libraries: `src/lib/cheers/*`
  - API routes: `src/app/api/cheers/*`
  - UI: `src/components/cheers/*`, `src/app/dashboard/gifts/*`
- Events:
  - Libraries: `src/lib/events/*`, `src/lib/google/calendar.ts`, `src/lib/payments/creator-payments.ts`
  - API routes: `src/app/api/events/**`, `src/app/api/google/calendar/*`, `src/app/api/cron/events`
  - Dashboard: `src/app/dashboard/events/**`
  - Public pages: `src/app/[slug]/events/[eventId]`, `src/app/[slug]/sessions/[serviceId]`, `src/app/bookings/manage`
  - Components: `src/components/events/*`
- Tests:
  - Gifts: `tests/cheers*.test.ts`
  - Events: `tests/events-*.test.ts`
  - Google Calendar: `tests/google-calendar.test.ts`
