# Pro Creator subscription billing: deployment guide

Creators can subscribe to Pro Creator from **Dashboard → Billing**. Razorpay Subscriptions bill them monthly on **CloverLoop's own Razorpay account**, which is separate from the creator OAuth apps used for storefront payments.

While the subscription is active the creator is on Pro Creator:
- 0% CloverLoop platform fee
- unlimited products
- no cumulative Gross Sales limit

When it ends, the account returns to its base plan, Creator or Free.

Storefront checkout, commission rules, plan prices and the creator OAuth apps are unchanged. The plan still comes from `plan_entitlements`; billing keeps `creator_subscriptions`, which that view already read, accurate.

## How it works

| Step | Where |
|---|---|
| Creator clicks **Subscribe to Pro Creator** | `/dashboard/billing` → `POST /api/billing/pro/subscribe` |
| Server checks sign-in, Creator Agreement and rate limit (10/hour), then creates or resumes a Razorpay subscription for the configured plan. The browser never sends an amount. | `begin_creator_pro_subscription`, Razorpay `POST /v1/subscriptions`, `record_creator_pro_subscription` |
| Razorpay Checkout collects the card or UPI AutoPay mandate and the first payment | `subscription_id` checkout in `src/components/billing/pro-billing-actions.tsx` |
| Server verifies the Checkout signature, fetches the subscription from Razorpay and stores its state | `POST /api/billing/pro/verify` → `sync_creator_subscription` |
| Renewals, failures, cancellations and completions | `POST /api/webhooks/razorpay-billing` (signature checked, then state re-fetched from Razorpay) |
| Daily safety net for missed webhooks | `GET /api/cron/pro-subscriptions` at 04:15 UTC |
| Creator cancels | `cancelProSubscriptionAction`: Razorpay cancel at cycle end; an unpaid checkout is cancelled immediately |

Every webhook and callback re-reads the subscription from Razorpay's API, so delayed, duplicated or out-of-order events can't put a subscription in the wrong state.

### When an account is on Pro

The rules live in `creator_subscription_grants_pro`:

| Subscription state | Pro access |
|---|---|
| Active | Until the paid period ends, plus **1 day** to absorb a late renewal update |
| Renewal failed, Razorpay retrying (`pending`) | Until **3 days** after the paid period ends |
| Cancelled by the creator | Until the paid period ends, with no grace period |
| Halted (all retries failed), cancelled, completed or expired | No Pro. The creator can subscribe again |
| Checkout started but unpaid | No Pro. Reused for 12 hours, then replaced and cancelled on Razorpay |

The grace periods are product choices made for this release. Change them in that one function if you want different rules.

### Test mode can't unlock Pro for real sales

Subscriptions record their Razorpay mode, and billing follows `RAZORPAY_OAUTH_MODE`. Keys must match the mode (`rzp_test_…` or `rzp_live_…`), otherwise billing stays off.

Because test and live share one database, **a test-mode subscription only grants Pro to accounts flagged as billing test accounts**. Without this, a test card could unlock the 0% fee on live sales. To flag your own test account, run this in the SQL editor:

```sql
update auth.users
   set raw_app_meta_data = raw_app_meta_data || '{"billing_test_account": true}'::jsonb
 where email = 'your-test-account@example.com';
```

Remove the flag the same way, using `raw_app_meta_data - 'billing_test_account'`.

### Plan changes and Razorpay apps

Pro uses the 0% (ZERO_FEE) creator OAuth app. When a subscription changes state, the existing `track_razorpay_application_mismatch` trigger records any required Razorpay app migration. Checkout keeps failing closed until the creator reconnects.

- **Free → Pro:** both use ZERO_FEE, so no reconnection is needed.
- **Creator (4%) → Pro:** the creator must reconnect Razorpay. The Billing page warns them before they subscribe, and the dashboard shows "Razorpay needs attention" afterwards.
- **Pro → Creator when Pro ends:** the creator must reconnect for the 4% app and give commission consent again, through the existing flow.

## Razorpay setup (CloverLoop's own account)

Do this in **Test mode** first, then repeat in **Live mode**.

1. **Enable Subscriptions** on the account. Razorpay may need to activate it for you, and Live mode needs approval.
2. **Create the Pro Creator plan** under Subscriptions → Plans:
   - Billing frequency: **monthly, every 1 month**. The app refuses any other plan.
   - Currency **INR**.
   - The amount is **exactly what the creator is charged each month**. The site says "₹2,999/month plus applicable GST", so if you charge GST, set the amount including it (for example ₹3,538.82 at 18%). The Billing page shows the plan's real amount before checkout.
   - Copy the plan ID (`plan_…`).
3. **API keys:** Settings → API Keys, for this account and mode.
4. **Webhook:** Settings → Webhooks:
   - URL: `https://<production-host>/api/webhooks/razorpay-billing`
   - Events: `subscription.authenticated`, `subscription.activated`, `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`, `subscription.paused`, `subscription.resumed`, `subscription.updated`
   - Secret: generate a new one. Use a different secret for test and live, since the matching secret is how the app tells the modes apart.

## Environment variables

| Variable | Purpose |
|---|---|
| `PRO_CREATOR_BILLING_ENABLED` | `true` to open subscriptions. While `false`, Pro shows "coming soon" |
| `RAZORPAY_BILLING_TEST_KEY_ID` / `_KEY_SECRET` | Test API keys for CloverLoop's account (`rzp_test_…`) |
| `RAZORPAY_BILLING_TEST_WEBHOOK_SECRET` | Test webhook secret |
| `RAZORPAY_PRO_CREATOR_TEST_PLAN_ID` | Test plan ID |
| `RAZORPAY_BILLING_LIVE_KEY_ID` / `_KEY_SECRET` | Live API keys (`rzp_live_…`) |
| `RAZORPAY_BILLING_LIVE_WEBHOOK_SECRET` | Live webhook secret |
| `RAZORPAY_PRO_CREATOR_LIVE_PLAN_ID` | Live plan ID |

The existing `RAZORPAY_OAUTH_MODE` selects the mode, and `CRON_SECRET` protects the reconciliation job.

## Deployment steps

1. **Apply `supabase/migrations/20261130090000_pro_creator_subscription_billing.sql`.**
   - It replaces the Pro logic in `plan_entitlements` without changing its columns.
   - No subscription rows exist yet, so nobody's plan changes.
   - It is safe to apply before the app deploy, but the Billing page needs it.
2. Confirm it applied:
   ```sql
   select count(*) from public.creator_subscriptions;   -- 0 unless you've inserted rows by hand
   select plan_key, count(*) from public.plan_entitlements group by 1;   -- same counts as before
   ```
3. Deploy the app with `PRO_CREATOR_BILLING_ENABLED=false`. The Billing page appears and Pro still reads "coming soon".
4. Add the **test** variables and flag your test account. In a test-mode deployment, set `PRO_CREATOR_BILLING_ENABLED=true` and run the checklist below.
5. Before launch, update the Terms and Pricing pages to describe auto-renewal, cancellation and refunds. Razorpay sends the RBI-required pre-debit notifications for card and UPI mandates.
6. Add the **live** variables in production, then set `PRO_CREATOR_BILLING_ENABLED=true`.

## Test checklist (test mode, flagged test account)

- [ ] Billing shows the plan's real monthly amount, and the plan selector's Pro option links to Billing.
- [ ] **Subscribe** opens Razorpay Checkout. Closing it without paying charges nothing, and clicking Subscribe again resumes the same checkout.
- [ ] Paying with a Razorpay test card or UPI makes the account **Pro Creator** at 0%, and Billing history lists the payment.
- [ ] A Creator-plan account sees the reconnect warning. After subscribing, the dashboard asks it to reconnect Razorpay.
- [ ] With an unflagged account in test mode, the subscription activates but the plan stays the same.
- [ ] **Cancel subscription** shows "Pro ends on …". Razorpay shows it cancelling at cycle end and no further charge happens.
- [ ] In the Razorpay dashboard, cancel a test subscription immediately. Within a minute (via webhook) the account returns to its base plan.
- [ ] Resend a webhook from the Razorpay dashboard: nothing changes and nothing is duplicated.
- [ ] Call `GET /api/cron/pro-subscriptions` with `Authorization: Bearer $CRON_SECRET`. It returns `{ checked, synced, failed }`.

## Known limitations

- **One plan, monthly only.** There are no annual plans, coupons, proration or mid-cycle plan switches.
- **A scheduled cancellation can't be undone.** The creator can subscribe again once the period ends.
- **Refunds are manual,** made in the Razorpay dashboard. A refund doesn't end Pro (cancel the subscription for that) and isn't reflected in Billing history, because the webhook only listens to `subscription.*` events.
- **No CloverLoop-branded billing emails.** Razorpay emails receipts and payment failures (`customer_notify: 1`).
- **GST invoices** are whatever your Razorpay account produces for subscription charges. Confirm this with your accountant.
- **Admins can't grant Pro without a subscription.** `admin_change_creator_plan` still only sets Free or Creator.

## Files

- Migration: `supabase/migrations/20261130090000_pro_creator_subscription_billing.sql`
- Server: `src/lib/billing/{config,razorpay-billing,server,subscription-view}.ts`
- Routes: `src/app/api/billing/pro/{subscribe,verify}/route.ts`, `src/app/api/webhooks/razorpay-billing/route.ts`, `src/app/api/cron/pro-subscriptions/route.ts`
- Dashboard: `src/app/dashboard/billing/{page,actions}.ts(x)`, `src/components/billing/*`, the plan selector in `src/components/dashboard/plan-upgrade-controls.tsx`
- Tests: `tests/pro-billing.test.ts`, `tests/pro-billing-api.test.ts`
