# Platform enhancements: deployment and test checklist

This release covers six areas:

- login and sign-up with "Continue with Email"
- explicit newsletter consent
- original and selling price with a live discount
- the mobile product page order
- Auto DM, which is coming soon and has a waitlist
- admin management pages, removing Reviews from the creator dashboard, and separate transactional and marketing email

Database changes are in `supabase/migrations/20261202090000_platform_enhancements.sql`.
Signup recovery also uses `supabase/migrations/20261203123000_creator_onboarding_initialize_returns_progress.sql`.
The admin user list's Founding Creator plan and fee display uses `supabase/migrations/20261203130000_admin_users_founder_plan.sql`.

## Deployment order

1. **Apply the migrations before deploying the app.** Apply `20261202090000_platform_enhancements.sql`, `20261203123000_creator_onboarding_initialize_returns_progress.sql` and `20261203130000_admin_users_founder_plan.sql`. The new admin pages, the Auto DM page, unsubscribe, consent changes, signup onboarding and admin user plan filters call functions that they create.
   - Already-deployed code keeps working on the new schema.
   - `save_my_marketing_consent` still accepts the old single-argument call.
2. **Check that no storefront uses the username `unsubscribe`.** The migration reserves it for the new `/unsubscribe` page.
3. **Set the environment variables below** in each Vercel environment.
4. **Deploy.**

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `TRANSACTIONAL_EMAIL_FROM` | Recommended | `CloverLoop <support@app.cloverloop.in>`. Falls back to `RESEND_FROM_EMAIL`, which is already on `app.cloverloop.in`. |
| `MARKETING_EMAIL_FROM` | For marketing | `CloverLoop <hello@mail.cloverloop.in>`. Marketing sends are refused unless this is on `mail.cloverloop.in`. |
| `MARKETING_UNSUBSCRIBE_SECRET` | For marketing | 32+ random characters. Signs unsubscribe links; without it no marketing email is sent. |
| `RESEND_MARKETING_API_KEY` | Optional | Separate Resend key for marketing. Defaults to `RESEND_API_KEY`. |
| `TRANSACTIONAL_EMAIL_DOMAIN`, `MARKETING_EMAIL_DOMAIN` | Optional | Override the defaults `app.cloverloop.in` and `mail.cloverloop.in`. |
| `AUTO_DM_LIVE` | Leave unset | While unset, Auto DM starts no Instagram connection and sends no DMs. |

## Email: two sending domains

All email goes through `src/lib/email/send.ts`:

- **`sendTransactionalEmail()`** sends from `app.cloverloop.in`.
  - Used for purchase delivery, Lead Magnet delivery, gift receipts, booking emails, review invitations, Razorpay commission emails, Founding Creator reminders, the launch checklist, and support/feedback notifications.
  - It never checks marketing consent.
  - It refuses a sender on the marketing domain.
- **`sendMarketingEmail()`** sends from `mail.cloverloop.in`. Before every send it calls `marketing_email_recipient_status`, which allows:
  - a CloverLoop account that opted in and isn't deactivated; or
  - a form sign-up recorded in `email_subscriptions`, such as the launch checklist.

  It refuses unsubscribed, bounced and complained addresses. Every marketing email gets:
  - a footer unsubscribe link to `/unsubscribe`, which confirms before changing anything, so mail scanners can't unsubscribe people;
  - RFC 8058 one-click headers (`List-Unsubscribe`, `List-Unsubscribe-Post`) pointing at `/api/email/unsubscribe`.
- **Delivery log:** every send, failure and suppressed send is written to `email_delivery_log` with:
  - category, template, recipient and sender domain;
  - status, provider message ID and failure reason.

  The Resend webhook updates the status (delivered, bounced, complained). Bounces and complaints also add the address to `marketing_email_suppressions`. Logging never blocks delivery.

No marketing campaign is sent by this release. The module and consent checks are ready for when you send one.

### Supabase Auth emails

Sign-up verification and password reset are sent by Supabase, not the app.

- **To change:** in Supabase → Authentication → SMTP Settings, use:
  - host `smtp.resend.com`
  - port `465`
  - user `resend`
  - password: a Resend API key with sending access
  - sender `support@app.cloverloop.in`, name `CloverLoop`
- **To check:** this couldn't be checked from here. Send a password reset to a test account and look at the sender.

### DNS (Cloudflare) and Resend verification

A public DNS lookup on 30 Nov 2026 found:

| Record | Name | Found |
|---|---|---|
| DKIM | `resend._domainkey.app.cloverloop.in` | TXT with public key ✓ |
| SPF / bounce | `send.app.cloverloop.in` | Resolves to Resend's sending host, with SPF TXT and MX `feedback.forge.rmta.net` ✓ |
| DKIM | `resend._domainkey.mail.cloverloop.in` | TXT with public key ✓ |
| SPF / bounce | `send.mail.cloverloop.in` | Same as above ✓ |
| DMARC | `_dmarc.cloverloop.in` | `v=DMARC1; p=quarantine; adkim=r; aspf=r; …`. It covers both subdomains, since no `sp=` is set. |
| DMARC | `_dmarc.app.cloverloop.in`, `_dmarc.mail.cloverloop.in` | Not present. This is optional; the parent policy applies. |

**Verification:** the records are in place, but **verification has to be confirmed in the Resend dashboard** (Domains). The Resend key in `.env.local` is send-only and can't read domain status.

If a record is missing or Resend shows a different value:

- **Copy values exactly.** Copy each value from Resend → Domains → the domain → DNS records into Cloudflare. All records are **DNS only (grey cloud)**; MX and TXT can't be proxied.
- **One SPF record per hostname.** SPF lives on `send.<subdomain>`, never on `cloverloop.in` itself. Don't add a second SPF TXT where one already exists.
- **Optional per-subdomain DMARC.** For a policy on a single subdomain, add TXT `_dmarc.mail` with value `v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:<your report address>`. Leave the existing `_dmarc` record alone.
- **Leave other records alone.** Don't change the website, Vercel or Google verification records.

## Admin management

These pages are admin-only, in two layers:

- every page calls `requireAdminContext()`;
- every database function checks `is_cloverloop_admin()`, so the API is closed even without the UI.

**Clickable overview cards**

| Card | Opens |
|---|---|
| Total orders | Order book: paid orders in the same rolling 28 days the card counts |
| Total gross sales | The same order book in sales view: paid and captured, by payment date. It matches the card and shows gross sales, platform revenue and creator earnings separately. |
| Published storefronts | Every published storefront, with clickable public URLs |
| Total users | Users who signed up in the last 28 days. "Show everyone" lists every account, newest first. |

**Search, filters and pagination**

- **Order book:** search, payment status, dates, sort, live/test mode. Order detail shows items, download entitlements, commission and Razorpay IDs.
- **Users:** search by name, email or username; filter by plan, storefront status and sign-up date.

**Managing an account** (`/dashboard/admin/users/[id]`)

- **Remove user = deactivate.** The admin must give a reason and type `DEACTIVATE`.
  - The account's storefront is locked offline.
  - Sign-in is banned through Supabase Auth (`ban_duration`).
  - Nothing is deleted: orders, payments, entitlements, reviews and the audit trail stay.
  - It can be reactivated from the same page.
  - Admin accounts and your own account can't be deactivated.
- **Unpublish product.** Needs a reason.
  - Purchases stop at once.
  - Past orders and buyers' download links are kept.
  - The creator can't re-activate the product until the lock is lifted.
- **Unpublish storefront.** Needs a reason and `UNPUBLISH`.
  - The public page returns 404.
  - The creator can't republish until the lock is lifted.

Every action writes `admin_audit_log` (admin, target user, action, target ID, metadata, time). Each account page shows its history. The Auto DM waitlist is at `/dashboard/admin/auto-dm`.

**Product refunds:** product orders have no refund record on CloverLoop, because creators refund in their own Razorpay dashboards. The order book therefore shows gross sales before refunds and says so.

## Auto DM

- **Renamed:** "Instagram Automations" is now **Auto DM** at `/dashboard/auto-dm`; the old URL redirects there.
- **BETA badges:** the sidebar shows BETA next to Gifts, Events and Auto DM.
- **Open waitlist:** any creator on any plan can join to register interest; each creator can join once. Auto DM itself is planned as a Pro Creator feature at launch. The admin list shows each sign-up's plan and Founding Creator status (`20261202130000_auto_dm_waitlist_all_creators.sql`).
- **Inactive:** while `AUTO_DM_LIVE` is unset, the Instagram connect route redirects to the Auto DM page and the Instagram automation cron does nothing. The existing Instagram code is kept for launch.
- **Instagram tables aren't in production:** migration `20261112100000` is marked applied in the remote history but was never run. Before setting `AUTO_DM_LIVE=true`, add a new migration that creates those tables and push it with `supabase db push --remote`.

## Other changes

- **Reviews:** removed from the creator sidebar and overview. `/dashboard/reviews` redirects to the overview. Review data, product-page reviews and admin moderation are unchanged.
- **Newsletter consent:**
  - The box is unticked by default and optional.
  - Signing up records consent time and source (`signup_email` or `signup_google`).
  - An unticked box never turns off an existing preference.
  - The database keeps consent and unsubscribe times itself, and logs every change in `marketing_consent_events`.
  - The launch checklist form records its source too.

## Test checklist

**Authentication**
- [ ] Log in and sign up with Google and with email.
- [ ] Delete a test account from Account settings, then sign up again with the same email; the new account starts onboarding at step 1.
- [ ] "Continue with Email" opens and closes the form.
- [ ] Field errors appear next to the fields.
- [ ] The newsletter box starts unticked.

**Consent**
- [ ] Sign up without ticking the newsletter box: `creator_profiles.marketing_emails` is false.
- [ ] Sign up with it ticked: true, with `marketing_consent_source` set.

**Pricing**
- [ ] Edit a product, set original ₹999 and selling ₹549: the form shows 45% OFF.
- [ ] Remove the discount.
- [ ] Original ≤ selling is refused.

**Mobile product page**
- [ ] At 390px the order is image, purchase card, then About.
- [ ] Desktop is unchanged.

**Auto DM**
- [ ] Free, Creator and Pro accounts can all join once; a second attempt is refused.
- [ ] The admin waitlist shows the entry.

**Admin**
- [ ] Each card opens its page.
- [ ] Gross sales in the sales view equal the card.
- [ ] Deactivate a test account: it can't log in and its storefront is 404. Reactivate it.
- [ ] Unpublish and restore a product, then a storefront. Check each shows in the audit history.
- [ ] A non-admin gets redirected from `/dashboard/admin/*`.

**Email**
- [ ] A purchase, a gift and a booking email arrive from `app.cloverloop.in`.
- [ ] A password reset arrives once Supabase SMTP is set.
- [ ] Rows appear in `email_delivery_log`.
