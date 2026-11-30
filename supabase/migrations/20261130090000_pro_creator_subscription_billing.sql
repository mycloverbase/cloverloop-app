-- Pro Creator subscription billing through CloverLoop's own Razorpay account (Razorpay
-- Subscriptions). Creators' storefront payments, OAuth connections and commission rules are not
-- changed here.
--
--   * public.creator_subscriptions (already read by plan_entitlements) becomes the synced copy of
--     each Razorpay subscription. Rows are only written by service-role functions, and every
--     sync applies the subscription state fetched from Razorpay's API, so webhook order and
--     duplicates don't matter.
--   * Subscriptions record their Razorpay mode. Test-mode subscriptions only grant Pro to accounts
--     an admin has flagged (auth app metadata billing_test_account = true), so a test card can
--     never unlock Pro (and its 0% platform fee) for real storefront sales.
--   * Pro access: an active subscription grants Pro until its paid period ends (+1 day for a late
--     renewal update); a failed renewal that Razorpay is still retrying keeps Pro for 3 days past
--     the period end; a cancellation keeps Pro until the paid period ends. Afterwards the account
--     returns to its base plan (Creator or Free), and the existing Razorpay application-migration
--     tracking handles any change of OAuth application.

-- ---------------------------------------------------------------------------
-- 1. Subscription records.
-- ---------------------------------------------------------------------------

alter table public.creator_subscriptions
  add column if not exists environment text not null default 'live'
    check (environment in ('test', 'live')),
  add column if not exists provider_plan_id text,
  add column if not exists provider_status text,
  add column if not exists cancel_at_period_end boolean not null default false,
  add column if not exists cancel_requested_at timestamptz,
  add column if not exists paid_count integer not null default 0 check (paid_count >= 0),
  add column if not exists charge_at timestamptz,
  add column if not exists ended_at timestamptz,
  add column if not exists last_synced_at timestamptz;

-- One current subscription per creator and Razorpay mode.
drop index if exists public.creator_subscriptions_one_current_idx;
create unique index creator_subscriptions_one_current_idx
  on public.creator_subscriptions (creator_id, environment)
  where status in ('pending', 'active', 'past_due');

create index if not exists creator_subscriptions_sync_idx
  on public.creator_subscriptions (environment, last_synced_at)
  where status in ('pending', 'active', 'past_due');

create table public.creator_subscription_payments (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.creator_subscriptions (id) on delete cascade,
  creator_id uuid not null references auth.users (id) on delete cascade,
  environment text not null check (environment in ('test', 'live')),
  provider_payment_id text not null unique check (provider_payment_id ~ '^pay_[A-Za-z0-9]+$'),
  provider_invoice_id text check (provider_invoice_id is null or provider_invoice_id ~ '^inv_[A-Za-z0-9]+$'),
  amount_paise integer not null check (amount_paise > 0),
  currency text not null check (currency = 'INR'),
  status text not null check (status in ('authorized', 'captured', 'failed', 'refunded')),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index creator_subscription_payments_creator_idx
  on public.creator_subscription_payments (creator_id, created_at desc);

create trigger set_creator_subscription_payments_updated_at
  before update on public.creator_subscription_payments
  for each row execute function public.set_creator_storefront_updated_at();

alter table public.creator_subscription_payments enable row level security;
revoke all on public.creator_subscription_payments from public, anon, authenticated;
grant all on public.creator_subscription_payments to service_role;

-- ---------------------------------------------------------------------------
-- 2. Entitlements: which subscription counts, and when it grants Pro.
-- ---------------------------------------------------------------------------

create or replace function public.creator_subscription_grants_pro(
  p_status text,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_cancel_at_period_end boolean,
  p_at timestamptz default now()
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    p_period_start is not null
    and p_period_end is not null
    and p_period_start <= p_at
    and case
      when p_status = 'active' and p_cancel_at_period_end then p_period_end > p_at
      when p_status = 'active' then p_period_end + interval '1 day' > p_at
      when p_status = 'past_due' then p_period_end + interval '3 days' > p_at
      else false
    end,
    false
  );
$$;

create or replace view public.plan_entitlements as
select
  account.id as creator_id,
  case
    when pro.active then 'pro_creator'
    when coalesce(account.raw_app_meta_data ->> 'plan', 'free') = 'creator' then 'creator'
    else 'free'
  end as plan_key,
  case when pro.active then 299900 else 0 end::bigint as monthly_price_paise,
  case
    when pro.active then 0::numeric
    when programme.id is not null and programme.status = 'active' and programme.expires_at > now()
      then 0::numeric
    when coalesce(account.raw_app_meta_data ->> 'plan', 'free') = 'creator' then 4::numeric
    else 0::numeric
  end as platform_fee_percentage,
  case
    when pro.active or coalesce(account.raw_app_meta_data ->> 'plan', 'free') = 'creator' then null::integer
    else 1
  end as paid_product_limit,
  case
    when pro.active or coalesce(account.raw_app_meta_data ->> 'plan', 'free') = 'creator' then null::integer
    else 5
  end as free_product_limit,
  null::bigint as monthly_gross_sales_limit_paise,
  programme.allocation_number as founder_allocation_number,
  programme.activated_at as founder_activated_at,
  programme.expires_at as founder_expires_at,
  case
    when programme.id is null then null
    when programme.status = 'active' and programme.expires_at > now() then 'active'
    else 'expired'
  end as founder_status,
  subscription.status as subscription_status,
  subscription.current_period_end as next_billing_at,
  case
    when pro.active or coalesce(account.raw_app_meta_data ->> 'plan', 'free') = 'creator' then null::bigint
    else 1000000::bigint
  end as cumulative_gross_sales_limit_paise
from auth.users account
left join lateral (
  select current_subscription.*
  from public.creator_subscriptions current_subscription
  where current_subscription.creator_id = account.id
    and (
      current_subscription.environment = 'live'
      or coalesce(account.raw_app_meta_data ->> 'billing_test_account', 'false') = 'true'
    )
  order by
    (current_subscription.status in ('active', 'past_due')) desc,
    current_subscription.updated_at desc,
    current_subscription.created_at desc
  limit 1
) subscription on true
left join public.creator_programmes programme on programme.creator_id = account.id
cross join lateral (
  select public.creator_subscription_grants_pro(
    subscription.status,
    subscription.current_period_start,
    subscription.current_period_end,
    coalesce(subscription.cancel_at_period_end, false)
  ) as active
) pro;

-- ---------------------------------------------------------------------------
-- 3. Service-role functions used by the billing API, webhook and reconciliation job.
-- ---------------------------------------------------------------------------

create or replace function public.creator_subscription_status_from_provider(p_provider_status text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_provider_status
    when 'created' then 'pending'
    when 'authenticated' then 'pending'
    when 'active' then 'active'
    when 'pending' then 'past_due'
    when 'paused' then 'past_due'
    when 'halted' then 'failed'
    when 'cancelled' then 'cancelled'
    when 'completed' then 'expired'
    when 'expired' then 'expired'
    else null
  end;
$$;

-- Decides whether a new Razorpay subscription is needed. Serialised per creator and mode.
create or replace function public.begin_creator_pro_subscription(
  p_creator_id uuid,
  p_environment text,
  p_plan_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current public.creator_subscriptions%rowtype;
begin
  if p_creator_id is null or p_environment not in ('test', 'live')
     or p_plan_id is null or p_plan_id !~ '^plan_[A-Za-z0-9]+$' then
    raise exception 'invalid_subscription_request' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('creator-subscription:' || p_creator_id::text || ':' || p_environment, 0));

  select s.* into v_current
    from public.creator_subscriptions s
   where s.creator_id = p_creator_id
     and s.environment = p_environment
     and s.status in ('pending', 'active', 'past_due')
   order by s.created_at desc
   limit 1;

  if not found then
    return jsonb_build_object('action', 'create');
  end if;
  if v_current.status in ('active', 'past_due') then
    return jsonb_build_object('action', 'already_subscribed', 'provider_subscription_id', v_current.provider_subscription_id);
  end if;
  -- An unpaid checkout from the last 12 hours for the same plan is reused.
  if v_current.provider_plan_id = p_plan_id and v_current.created_at > now() - interval '12 hours' then
    return jsonb_build_object('action', 'reuse', 'provider_subscription_id', v_current.provider_subscription_id);
  end if;
  update public.creator_subscriptions s
     set status = 'cancelled', cancelled_at = now(), provider_status = coalesce(s.provider_status, 'created')
   where s.id = v_current.id;
  return jsonb_build_object('action', 'create', 'stale_provider_subscription_id', v_current.provider_subscription_id);
end;
$$;

create or replace function public.record_creator_pro_subscription(
  p_creator_id uuid,
  p_environment text,
  p_provider_subscription_id text,
  p_plan_id text,
  p_provider_status text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_creator_id is null or p_environment not in ('test', 'live')
     or p_provider_subscription_id !~ '^sub_[A-Za-z0-9]+$'
     or p_plan_id !~ '^plan_[A-Za-z0-9]+$'
     or public.creator_subscription_status_from_provider(p_provider_status) <> 'pending' then
    raise exception 'invalid_subscription_record' using errcode = '22023';
  end if;
  begin
    insert into public.creator_subscriptions (
      creator_id, provider, provider_subscription_id, status, environment,
      provider_plan_id, provider_status, last_synced_at
    )
    values (
      p_creator_id, 'razorpay', p_provider_subscription_id, 'pending', p_environment,
      p_plan_id, p_provider_status, now()
    )
    returning id into v_id;
  exception when unique_violation then
    raise exception 'subscription_in_progress' using errcode = 'SBDUP';
  end;
  return jsonb_build_object('subscription_id', v_id);
end;
$$;

-- Applies Razorpay's current view of a subscription. Called with data fetched from the API.
create or replace function public.sync_creator_subscription(
  p_environment text,
  p_provider_subscription_id text,
  p_plan_id text,
  p_provider_status text,
  p_current_start timestamptz,
  p_current_end timestamptz,
  p_charge_at timestamptz,
  p_ended_at timestamptz,
  p_paid_count integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.creator_subscriptions%rowtype;
  v_status text := public.creator_subscription_status_from_provider(p_provider_status);
  v_previous_plan text;
  v_new_plan text;
  v_start timestamptz := p_current_start;
  v_end timestamptz := p_current_end;
begin
  if p_environment not in ('test', 'live') or v_status is null
     or p_provider_subscription_id !~ '^sub_[A-Za-z0-9]+$' then
    raise exception 'invalid_subscription_sync' using errcode = '22023';
  end if;

  select s.* into v_row
    from public.creator_subscriptions s
   where s.provider = 'razorpay'
     and s.provider_subscription_id = p_provider_subscription_id
     and s.environment = p_environment
   for update;
  if not found then
    return jsonb_build_object('result', 'unknown_subscription');
  end if;
  if v_row.provider_plan_id is not null and p_plan_id is distinct from v_row.provider_plan_id then
    raise exception 'subscription_plan_mismatch' using errcode = '22023';
  end if;

  -- Cancelled and ended subscriptions never come back.
  if v_row.status in ('cancelled', 'expired') then
    v_status := v_row.status;
  end if;
  -- Keep the last known paid period if Razorpay returns none (e.g. after cancellation).
  if v_start is null or v_end is null or v_end <= v_start then
    v_start := v_row.current_period_start;
    v_end := v_row.current_period_end;
  end if;

  select e.plan_key into v_previous_plan
    from public.plan_entitlements e
   where e.creator_id = v_row.creator_id;

  begin
    update public.creator_subscriptions s
       set status = v_status,
           provider_status = p_provider_status,
           provider_plan_id = coalesce(s.provider_plan_id, p_plan_id),
           current_period_start = v_start,
           current_period_end = v_end,
           charge_at = p_charge_at,
           ended_at = coalesce(p_ended_at, s.ended_at),
           paid_count = greatest(s.paid_count, coalesce(p_paid_count, 0)),
           cancelled_at = case when v_status = 'cancelled' then coalesce(s.cancelled_at, p_ended_at, now()) else s.cancelled_at end,
           last_synced_at = now()
     where s.id = v_row.id;
  exception when unique_violation then
    -- A halted subscription was revived after the creator had already started a new one.
    update public.creator_subscriptions s
       set provider_status = p_provider_status, last_synced_at = now()
     where s.id = v_row.id;
    return jsonb_build_object('result', 'conflict', 'status', v_row.status);
  end;

  select e.plan_key into v_new_plan
    from public.plan_entitlements e
   where e.creator_id = v_row.creator_id;
  if v_previous_plan is distinct from v_new_plan
     and v_previous_plan in ('free', 'creator', 'pro_creator')
     and v_new_plan in ('free', 'creator', 'pro_creator') then
    insert into public.creator_plan_changes (creator_id, previous_plan, new_plan, change_source, subscription_id)
    values (v_row.creator_id, v_previous_plan, v_new_plan, 'subscription', v_row.id);
  end if;

  return jsonb_build_object(
    'result', 'synced',
    'creator_id', v_row.creator_id,
    'status', v_status,
    'plan', v_new_plan
  );
end;
$$;

create or replace function public.record_creator_subscription_payment(
  p_environment text,
  p_provider_subscription_id text,
  p_payment_id text,
  p_invoice_id text,
  p_amount_paise integer,
  p_currency text,
  p_status text,
  p_paid_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.creator_subscriptions%rowtype;
begin
  if p_payment_id !~ '^pay_[A-Za-z0-9]+$'
     or p_status not in ('authorized', 'captured', 'failed', 'refunded')
     or p_amount_paise is null or p_amount_paise <= 0
     or p_currency <> 'INR' then
    raise exception 'invalid_subscription_payment' using errcode = '22023';
  end if;
  select s.* into v_row
    from public.creator_subscriptions s
   where s.provider_subscription_id = p_provider_subscription_id
     and s.environment = p_environment;
  if not found then
    return false;
  end if;

  insert into public.creator_subscription_payments (
    subscription_id, creator_id, environment, provider_payment_id, provider_invoice_id,
    amount_paise, currency, status, paid_at
  )
  values (
    v_row.id, v_row.creator_id, p_environment, p_payment_id, p_invoice_id,
    p_amount_paise, p_currency, p_status, p_paid_at
  )
  on conflict (provider_payment_id) do update
    set status = case
          when public.creator_subscription_payments.status in ('captured', 'refunded')
               and excluded.status in ('authorized', 'failed')
            then public.creator_subscription_payments.status
          else excluded.status
        end,
        provider_invoice_id = coalesce(excluded.provider_invoice_id, public.creator_subscription_payments.provider_invoice_id),
        paid_at = coalesce(public.creator_subscription_payments.paid_at, excluded.paid_at)
    where public.creator_subscription_payments.subscription_id = excluded.subscription_id;
  return true;
end;
$$;

create or replace function public.get_creator_subscription_for_billing(
  p_creator_id uuid,
  p_environment text
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select to_jsonb(s) - 'creator_id'
    from public.creator_subscriptions s
   where s.creator_id = p_creator_id
     and s.environment = p_environment
   order by (s.status in ('pending', 'active', 'past_due')) desc, s.created_at desc
   limit 1;
$$;

create or replace function public.mark_creator_subscription_cancel_requested(
  p_creator_id uuid,
  p_environment text,
  p_provider_subscription_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.creator_subscriptions s
     set cancel_at_period_end = true,
         cancel_requested_at = coalesce(s.cancel_requested_at, now())
   where s.creator_id = p_creator_id
     and s.environment = p_environment
     and s.provider_subscription_id = p_provider_subscription_id
     and s.status in ('active', 'past_due');
  return found;
end;
$$;

create or replace function public.list_creator_subscriptions_to_sync(
  p_environment text,
  p_limit integer default 50
)
returns table (provider_subscription_id text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.provider_subscription_id
    from public.creator_subscriptions s
   where s.environment = p_environment
     and s.status in ('pending', 'active', 'past_due')
     and (
       s.last_synced_at is null
       or s.last_synced_at < now() - interval '12 hours'
       or (s.current_period_end is not null and s.current_period_end < now() and s.last_synced_at < s.current_period_end)
     )
   order by s.last_synced_at nulls first
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

revoke all on function public.creator_subscription_status_from_provider(text) from public, anon, authenticated;
revoke all on function public.begin_creator_pro_subscription(uuid, text, text) from public, anon, authenticated;
revoke all on function public.record_creator_pro_subscription(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.sync_creator_subscription(text, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz, integer) from public, anon, authenticated;
revoke all on function public.record_creator_subscription_payment(text, text, text, text, integer, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.get_creator_subscription_for_billing(uuid, text) from public, anon, authenticated;
revoke all on function public.mark_creator_subscription_cancel_requested(uuid, text, text) from public, anon, authenticated;
revoke all on function public.list_creator_subscriptions_to_sync(text, integer) from public, anon, authenticated;
grant execute on function public.creator_subscription_status_from_provider(text) to service_role;
grant execute on function public.begin_creator_pro_subscription(uuid, text, text) to service_role;
grant execute on function public.record_creator_pro_subscription(uuid, text, text, text, text) to service_role;
grant execute on function public.sync_creator_subscription(text, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz, integer) to service_role;
grant execute on function public.record_creator_subscription_payment(text, text, text, text, integer, text, text, timestamptz) to service_role;
grant execute on function public.get_creator_subscription_for_billing(uuid, text) to service_role;
grant execute on function public.mark_creator_subscription_cancel_requested(uuid, text, text) to service_role;
grant execute on function public.list_creator_subscriptions_to_sync(text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Creator-facing read access (signed-in creator, own data only).
-- ---------------------------------------------------------------------------

create or replace function public.get_my_pro_subscription(p_environment text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'subscription', (
      select jsonb_build_object(
        'status', s.status,
        'provider_status', s.provider_status,
        'environment', s.environment,
        'current_period_start', s.current_period_start,
        'current_period_end', s.current_period_end,
        'cancel_at_period_end', s.cancel_at_period_end,
        'cancelled_at', s.cancelled_at,
        'charge_at', s.charge_at,
        'paid_count', s.paid_count,
        'created_at', s.created_at,
        'grants_pro', public.creator_subscription_grants_pro(
          s.status, s.current_period_start, s.current_period_end, s.cancel_at_period_end
        )
      )
        from public.creator_subscriptions s
       where s.creator_id = (select auth.uid())
         and s.environment = p_environment
       order by (s.status in ('pending', 'active', 'past_due')) desc, s.created_at desc
       limit 1
    ),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'payment_id', p.provider_payment_id,
               'amount_paise', p.amount_paise,
               'currency', p.currency,
               'status', p.status,
               'paid_at', p.paid_at,
               'created_at', p.created_at
             ) order by p.created_at desc)
        from (
          select * from public.creator_subscription_payments payment
           where payment.creator_id = (select auth.uid())
             and payment.environment = p_environment
           order by payment.created_at desc
           limit 24
        ) p
    ), '[]'::jsonb),
    'base_plan', (
      select case when coalesce(u.raw_app_meta_data ->> 'plan', 'free') = 'creator' then 'creator' else 'free' end
        from auth.users u
       where u.id = (select auth.uid())
    ),
    'billing_test_account', (
      select coalesce(u.raw_app_meta_data ->> 'billing_test_account', 'false') = 'true'
        from auth.users u
       where u.id = (select auth.uid())
    )
  )
  where (select auth.uid()) is not null
    and p_environment in ('test', 'live');
$$;

revoke all on function public.get_my_pro_subscription(text) from public, anon;
grant execute on function public.get_my_pro_subscription(text) to authenticated;
