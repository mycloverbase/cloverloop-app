-- Send a Cheer: visitors pay Pro Creators a gift through the creator's own Razorpay account.
--
--   * Gifts are their own records (public.creator_cheers), never product orders or entitlements.
--   * Only active Pro Creators who switched the feature on can receive gifts; this is checked when
--     each checkout starts. Records stay readable by the creator if they later lose Pro.
--   * Payment uses the creator's Razorpay OAuth connection. A gift is marked paid only after the
--     captured payment is verified with Razorpay (verified webhook or server-side confirmation).
--   * Commission follows the existing plan rules: the connection's application must match the
--     creator's plan fee (Pro = ZERO_FEE at 0%), and the rate is snapshotted on the gift.

-- ---------------------------------------------------------------------------
-- 1. Shared helpers for Pro-only monetisation features (also used by Events).
-- ---------------------------------------------------------------------------

create table public.creator_monetisation_settings (
  creator_id uuid primary key references auth.users (id) on delete cascade,
  cheers_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger set_creator_monetisation_settings_updated_at
  before update on public.creator_monetisation_settings
  for each row execute function public.set_creator_storefront_updated_at();

alter table public.creator_monetisation_settings enable row level security;
revoke all on public.creator_monetisation_settings from public, anon, authenticated;
grant all on public.creator_monetisation_settings to service_role;

create or replace function public.creator_is_pro(p_creator_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select e.plan_key = 'pro_creator'
      from public.plan_entitlements e
     where e.creator_id = p_creator_id
  ), false);
$$;

revoke all on function public.creator_is_pro(uuid) from public, anon, authenticated;
grant execute on function public.creator_is_pro(uuid) to service_role;

-- The creator's usable Razorpay connection for a payment, checked against their plan's fee in the
-- same way as product checkout. Returns null when payments can't be taken.
create or replace function public.creator_payment_connection_snapshot(
  p_creator_id uuid,
  p_environment text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_fee numeric;
  v_plan text;
  v_connection public.creator_razorpay_connections%rowtype;
begin
  select e.platform_fee_percentage, e.plan_key into v_fee, v_plan
    from public.plan_entitlements e
   where e.creator_id = p_creator_id;
  if not found then return null; end if;

  select c.* into v_connection
    from public.creator_razorpay_connections c
   where c.creator_id = p_creator_id
     and c.environment = p_environment
     and c.connection_status = 'connected'
     and c.token_expires_at > now()
     and c.public_token is not null
     and c.access_token_encrypted is not null;
  if not found
     or (v_connection.application_key = 'ZERO_FEE' and v_fee <> 0)
     or (v_connection.application_key = 'FOUR_PERCENT' and (v_plan <> 'creator' or v_fee <> 4))
     or v_connection.application_key not in ('ZERO_FEE', 'FOUR_PERCENT') then
    return null;
  end if;
  return jsonb_build_object(
    'application_key', v_connection.application_key,
    'application_id', v_connection.client_id,
    'razorpay_account_id', v_connection.razorpay_account_id,
    'plan_key', v_plan,
    'commission_rate', v_fee
  );
end;
$$;

revoke all on function public.creator_payment_connection_snapshot(uuid, text) from public, anon, authenticated;
grant execute on function public.creator_payment_connection_snapshot(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Gifts.
-- ---------------------------------------------------------------------------

create table public.creator_cheers (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  storefront_id uuid not null references public.creator_storefronts (id) on delete cascade,
  environment text not null check (environment in ('test', 'live')),
  amount_paise integer not null check (amount_paise between 5000 and 10000000),
  currency text not null default 'INR' check (currency = 'INR'),
  sender_name text check (sender_name is null or char_length(sender_name) between 1 and 80),
  sender_email text check (sender_email is null or (char_length(sender_email) <= 254 and sender_email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
  is_anonymous boolean not null default false,
  message text check (message is null or char_length(message) between 1 and 500),
  payment_provider text not null default 'razorpay' check (payment_provider = 'razorpay'),
  checkout_token_hash text not null unique check (checkout_token_hash ~ '^[0-9a-f]{64}$'),
  razorpay_order_id text unique check (razorpay_order_id is null or razorpay_order_id ~ '^order_[A-Za-z0-9]+$'),
  razorpay_payment_id text unique check (razorpay_payment_id is null or razorpay_payment_id ~ '^pay_[A-Za-z0-9]+$'),
  provider_creation_status text not null default 'creating'
    check (provider_creation_status in ('creating', 'created', 'failed')),
  provider_creation_started_at timestamptz not null default now(),
  payment_status text not null default 'created' check (payment_status in ('created', 'paid')),
  application_key text not null check (application_key in ('ZERO_FEE', 'FOUR_PERCENT')),
  application_id text not null,
  razorpay_account_id text not null,
  creator_plan_key text not null,
  platform_commission_rate numeric(5,2) not null check (platform_commission_rate >= 0),
  platform_commission_amount_paise integer not null check (platform_commission_amount_paise >= 0),
  confirmation_email_status text not null default 'not_required'
    check (confirmation_email_status in ('not_required', 'pending', 'processing', 'sent', 'failed')),
  confirmation_email_attempts integer not null default 0,
  confirmation_email_locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz,
  check ((payment_status = 'paid') = (paid_at is not null and razorpay_payment_id is not null)),
  check (not is_anonymous or sender_name is null)
);

create index creator_cheers_creator_idx on public.creator_cheers (creator_id, environment, created_at desc);
create index creator_cheers_email_idx on public.creator_cheers (confirmation_email_status)
  where confirmation_email_status in ('pending', 'failed', 'processing');

create trigger set_creator_cheers_updated_at
  before update on public.creator_cheers
  for each row execute function public.set_creator_storefront_updated_at();

alter table public.creator_cheers enable row level security;
revoke all on public.creator_cheers from public, anon, authenticated;
grant all on public.creator_cheers to service_role;

-- ---------------------------------------------------------------------------
-- 3. Public storefront: is the gift section available?
-- ---------------------------------------------------------------------------

create or replace function public.get_storefront_cheer_settings(p_username text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'enabled', coalesce(settings.cheers_enabled, false) and public.creator_is_pro(storefront.user_id)
  )
    from public.creator_storefronts storefront
    left join public.creator_monetisation_settings settings on settings.creator_id = storefront.user_id
   where storefront.username = lower(btrim(p_username))
     and storefront.status = 'published'
     and storefront.deleted_at is null;
$$;

revoke all on function public.get_storefront_cheer_settings(text) from public;
grant execute on function public.get_storefront_cheer_settings(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Checkout.
-- ---------------------------------------------------------------------------

create or replace function public.create_cheer_checkout(
  p_storefront_username text,
  p_amount_paise integer,
  p_sender_name text,
  p_sender_email text,
  p_is_anonymous boolean,
  p_message text,
  p_checkout_token_hash text,
  p_environment text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store public.creator_storefronts%rowtype;
  v_cheer public.creator_cheers%rowtype;
  v_connection jsonb;
  v_name text := nullif(left(regexp_replace(btrim(coalesce(p_sender_name, '')), '\s+', ' ', 'g'), 80), '');
  v_email text := nullif(lower(btrim(coalesce(p_sender_email, ''))), '');
  v_message text := nullif(btrim(coalesce(p_message, '')), '');
  v_should_create boolean := false;
begin
  if p_environment not in ('test', 'live') or p_checkout_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_cheer_request' using errcode = '22023';
  end if;
  if p_amount_paise is null or p_amount_paise < 5000 then
    raise exception 'cheer_amount_below_minimum' using errcode = 'CHMIN';
  end if;
  if p_amount_paise > 10000000 then
    raise exception 'cheer_amount_above_maximum' using errcode = 'CHMAX';
  end if;
  if v_email is not null and (char_length(v_email) > 254 or v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
    raise exception 'invalid_cheer_email' using errcode = '22023';
  end if;
  if v_message is not null and char_length(v_message) > 500 then
    raise exception 'cheer_message_too_long' using errcode = '22023';
  end if;
  if coalesce(p_is_anonymous, false) then
    v_name := null;
  end if;

  select c.* into v_cheer
    from public.creator_cheers c
   where c.checkout_token_hash = p_checkout_token_hash
   for update;
  if found then
    if v_cheer.environment <> p_environment or v_cheer.amount_paise <> p_amount_paise then
      raise exception 'cheer_checkout_conflict' using errcode = '22023';
    end if;
    if v_cheer.payment_status = 'paid' then
      raise exception 'cheer_already_paid' using errcode = '22023';
    end if;
    if v_cheer.razorpay_order_id is null
       and (v_cheer.provider_creation_status = 'failed'
            or v_cheer.provider_creation_started_at < now() - interval '2 minutes') then
      update public.creator_cheers c
         set provider_creation_status = 'creating', provider_creation_started_at = now()
       where c.id = v_cheer.id
       returning * into v_cheer;
      v_should_create := true;
    end if;
  else
    select s.* into v_store
      from public.creator_storefronts s
     where s.username = lower(btrim(coalesce(p_storefront_username, '')))
       and s.status = 'published'
       and s.deleted_at is null;
    if not found
       or not public.creator_is_pro(v_store.user_id)
       or not exists (
         select 1 from public.creator_monetisation_settings m
          where m.creator_id = v_store.user_id and m.cheers_enabled
       ) then
      raise exception 'cheers_not_available' using errcode = 'P0002';
    end if;
    v_connection := public.creator_payment_connection_snapshot(v_store.user_id, p_environment);
    if v_connection is null then
      raise exception 'razorpay_connection_unavailable' using errcode = 'P0002';
    end if;

    insert into public.creator_cheers (
      creator_id, storefront_id, environment, amount_paise, sender_name, sender_email,
      is_anonymous, message, checkout_token_hash, application_key, application_id,
      razorpay_account_id, creator_plan_key, platform_commission_rate, platform_commission_amount_paise
    )
    values (
      v_store.user_id, v_store.id, p_environment, p_amount_paise, v_name, v_email,
      coalesce(p_is_anonymous, false), v_message, p_checkout_token_hash,
      v_connection ->> 'application_key', v_connection ->> 'application_id',
      v_connection ->> 'razorpay_account_id', v_connection ->> 'plan_key',
      (v_connection ->> 'commission_rate')::numeric,
      round(p_amount_paise * (v_connection ->> 'commission_rate')::numeric / 100)::integer
    )
    returning * into v_cheer;
    v_should_create := true;
  end if;

  return jsonb_build_object(
    'cheer_id', v_cheer.id,
    'creator_id', v_cheer.creator_id,
    'amount_paise', v_cheer.amount_paise,
    'currency', v_cheer.currency,
    'razorpay_order_id', v_cheer.razorpay_order_id,
    'should_create_provider_order', v_should_create,
    'storefront_name', (select s.store_name from public.creator_storefronts s where s.id = v_cheer.storefront_id)
  );
end;
$$;

create or replace function public.attach_cheer_razorpay_order(
  p_cheer_id uuid,
  p_razorpay_order_id text,
  p_failed boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_failed then
    update public.creator_cheers c
       set provider_creation_status = 'failed'
     where c.id = p_cheer_id and c.razorpay_order_id is null;
    return found;
  end if;
  if p_razorpay_order_id !~ '^order_[A-Za-z0-9]+$' then
    raise exception 'invalid_razorpay_order' using errcode = '22023';
  end if;
  update public.creator_cheers c
     set razorpay_order_id = p_razorpay_order_id, provider_creation_status = 'created'
   where c.id = p_cheer_id and c.razorpay_order_id is null;
  return found;
end;
$$;

-- Marks a gift paid. The caller must have verified the captured payment with Razorpay.
create or replace function public.record_cheer_payment(
  p_cheer_id uuid,
  p_environment text,
  p_razorpay_order_id text,
  p_payment_id text,
  p_amount_paise integer,
  p_currency text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cheer public.creator_cheers%rowtype;
begin
  select c.* into v_cheer
    from public.creator_cheers c
   where c.id = p_cheer_id
     and c.environment = p_environment
   for update;
  if not found or v_cheer.razorpay_order_id is distinct from p_razorpay_order_id then
    raise exception 'cheer_not_found' using errcode = 'P0002';
  end if;
  if p_payment_id !~ '^pay_[A-Za-z0-9]+$' or p_amount_paise <> v_cheer.amount_paise or p_currency <> v_cheer.currency then
    raise exception 'cheer_payment_mismatch' using errcode = '22023';
  end if;
  if v_cheer.payment_status = 'paid' then
    if v_cheer.razorpay_payment_id <> p_payment_id then
      raise exception 'cheer_payment_mismatch' using errcode = '22023';
    end if;
    return jsonb_build_object('result', 'already_paid', 'email', v_cheer.confirmation_email_status);
  end if;

  update public.creator_cheers c
     set payment_status = 'paid',
         razorpay_payment_id = p_payment_id,
         paid_at = now(),
         confirmation_email_status = case when c.sender_email is not null then 'pending' else 'not_required' end
   where c.id = v_cheer.id
   returning * into v_cheer;
  return jsonb_build_object('result', 'paid', 'email', v_cheer.confirmation_email_status);
end;
$$;

-- Looks up an unpaid or paid gift by its Razorpay order, for webhook processing.
create or replace function public.find_cheer_by_razorpay_order(
  p_creator_id uuid,
  p_environment text,
  p_razorpay_order_id text
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'cheer_id', c.id,
    'amount_paise', c.amount_paise,
    'currency', c.currency,
    'razorpay_account_id', c.razorpay_account_id,
    'application_key', c.application_key,
    'payment_status', c.payment_status
  )
    from public.creator_cheers c
   where c.creator_id = p_creator_id
     and c.environment = p_environment
     and c.razorpay_order_id = p_razorpay_order_id;
$$;

-- ---------------------------------------------------------------------------
-- 5. Sender confirmation emails (only when the sender gave an email address).
-- ---------------------------------------------------------------------------

create or replace function public.claim_cheer_confirmation_emails(
  p_cheer_id uuid default null,
  p_batch_size integer default 10
)
returns table (
  cheer_id uuid,
  sender_email text,
  sender_name text,
  is_anonymous boolean,
  amount_paise integer,
  currency text,
  message text,
  storefront_name text,
  storefront_username text,
  paid_at timestamptz,
  attempt integer
)
language sql
security definer
set search_path = ''
as $$
  with candidates as (
    select c.id
      from public.creator_cheers c
     where c.payment_status = 'paid'
       and c.sender_email is not null
       and (
         c.confirmation_email_status = 'pending'
         or (c.confirmation_email_status = 'failed' and c.confirmation_email_attempts < 5)
         or (c.confirmation_email_status = 'processing' and c.confirmation_email_locked_until < now())
       )
       and (p_cheer_id is null or c.id = p_cheer_id)
     order by c.paid_at
     for update skip locked
     limit least(greatest(coalesce(p_batch_size, 10), 1), 25)
  ),
  claimed as (
    update public.creator_cheers c
       set confirmation_email_status = 'processing',
           confirmation_email_attempts = c.confirmation_email_attempts + 1,
           confirmation_email_locked_until = now() + interval '60 seconds'
      from candidates
     where c.id = candidates.id
     returning c.*
  )
  select claimed.id, claimed.sender_email, claimed.sender_name, claimed.is_anonymous, claimed.amount_paise,
         claimed.currency, claimed.message, s.store_name, s.username, claimed.paid_at,
         claimed.confirmation_email_attempts
    from claimed
    join public.creator_storefronts s on s.id = claimed.storefront_id;
$$;

create or replace function public.finish_cheer_confirmation_email(p_cheer_id uuid, p_sent boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.creator_cheers c
     set confirmation_email_status = case when p_sent then 'sent' else 'failed' end,
         confirmation_email_locked_until = null
   where c.id = p_cheer_id and c.confirmation_email_status = 'processing';
  return found;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Creator dashboard (signed-in creator, own gifts only; works after losing Pro).
-- ---------------------------------------------------------------------------

create or replace function public.get_my_cheer_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'is_pro', public.creator_is_pro((select auth.uid())),
    'cheers_enabled', coalesce((
      select m.cheers_enabled from public.creator_monetisation_settings m where m.creator_id = (select auth.uid())
    ), false)
  )
  where (select auth.uid()) is not null;
$$;

create or replace function public.set_my_cheers_enabled(p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if coalesce(p_enabled, false) and not public.creator_is_pro(v_user) then
    raise exception 'pro_required' using errcode = 'PRORQ';
  end if;
  insert into public.creator_monetisation_settings (creator_id, cheers_enabled)
  values (v_user, coalesce(p_enabled, false))
  on conflict (creator_id) do update set cheers_enabled = excluded.cheers_enabled;
  return coalesce(p_enabled, false);
end;
$$;

create or replace function public.get_my_cheers(
  p_environment text,
  p_status text default 'paid',
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select c.*
      from public.creator_cheers c
     where c.creator_id = (select auth.uid())
       and c.environment = p_environment
  ),
  filtered as (
    select *
      from mine
     where (p_status is null or p_status = 'all'
            or (p_status = 'paid' and payment_status = 'paid')
            or (p_status = 'unpaid' and payment_status = 'created'))
       and (p_from is null or created_at >= p_from)
       and (p_to is null or created_at < p_to)
  ),
  page as (
    select *
      from filtered
     order by coalesce(paid_at, created_at) desc, id
     limit least(greatest(coalesce(p_limit, 20), 1), 100)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'summary', (
      select jsonb_build_object(
        'paid_count', count(*) filter (where payment_status = 'paid'),
        'gross_paise', coalesce(sum(amount_paise) filter (where payment_status = 'paid'), 0),
        'commission_paise', coalesce(sum(platform_commission_amount_paise) filter (where payment_status = 'paid'), 0),
        'checkout_count', count(*)
      )
        from mine
    ),
    'total', (select count(*) from filtered),
    'gifts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', page.id,
               'created_at', page.created_at,
               'paid_at', page.paid_at,
               'sender', case when page.is_anonymous or page.sender_name is null then null else page.sender_name end,
               'sender_email', case when page.is_anonymous then null else page.sender_email end,
               'is_anonymous', page.is_anonymous,
               'amount_paise', page.amount_paise,
               'currency', page.currency,
               'message', page.message,
               'status', case when page.payment_status = 'paid' then 'paid' else 'unpaid' end,
               'payment_id', page.razorpay_payment_id
             ) order by coalesce(page.paid_at, page.created_at) desc, page.id)
        from page
    ), '[]'::jsonb)
  )
  where (select auth.uid()) is not null and p_environment in ('test', 'live');
$$;

revoke all on function public.create_cheer_checkout(text, integer, text, text, boolean, text, text, text) from public, anon, authenticated;
revoke all on function public.attach_cheer_razorpay_order(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.record_cheer_payment(uuid, text, text, text, integer, text) from public, anon, authenticated;
revoke all on function public.find_cheer_by_razorpay_order(uuid, text, text) from public, anon, authenticated;
revoke all on function public.claim_cheer_confirmation_emails(uuid, integer) from public, anon, authenticated;
revoke all on function public.finish_cheer_confirmation_email(uuid, boolean) from public, anon, authenticated;
grant execute on function public.create_cheer_checkout(text, integer, text, text, boolean, text, text, text) to service_role;
grant execute on function public.attach_cheer_razorpay_order(uuid, text, boolean) to service_role;
grant execute on function public.record_cheer_payment(uuid, text, text, text, integer, text) to service_role;
grant execute on function public.find_cheer_by_razorpay_order(uuid, text, text) to service_role;
grant execute on function public.claim_cheer_confirmation_emails(uuid, integer) to service_role;
grant execute on function public.finish_cheer_confirmation_email(uuid, boolean) to service_role;

revoke all on function public.get_my_cheer_settings() from public, anon;
revoke all on function public.set_my_cheers_enabled(boolean) from public, anon;
revoke all on function public.get_my_cheers(text, text, timestamptz, timestamptz, integer, integer) from public, anon;
grant execute on function public.get_my_cheer_settings() to authenticated;
grant execute on function public.set_my_cheers_enabled(boolean) to authenticated;
grant execute on function public.get_my_cheers(text, text, timestamptz, timestamptz, integer, integer) to authenticated;
