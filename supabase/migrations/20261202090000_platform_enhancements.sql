-- Platform enhancements: marketing consent and suppression, email delivery log, Auto DM waitlist,
-- admin management (order book, storefronts, users, account/product/storefront actions) and an
-- admin audit log.
--
--   * Marketing consent is never inferred. Consent and unsubscribe times are kept by a trigger, every
--     change is recorded in marketing_consent_events, and marketing sends also check a suppression
--     list (unsubscribes, bounces, complaints).
--   * Admin actions never delete history. Accounts are deactivated (the app also bans sign-in),
--     products and storefronts are unpublished with an admin lock that creators can't undo.
--   * Every admin action writes an admin_audit_log row in the same transaction.

-- /unsubscribe is an app route (marketing email unsubscribe), so it can't be a storefront username.
insert into public.storefront_reserved_usernames (username)
values ('unsubscribe')
on conflict (username) do nothing;

-- ---------------------------------------------------------------------------
-- 1. Marketing consent, suppression and consent history.
-- ---------------------------------------------------------------------------

alter table public.creator_profiles
  add column if not exists marketing_consent_source text
    check (marketing_consent_source is null or char_length(marketing_consent_source) between 1 and 40),
  add column if not exists marketing_unsubscribed_at timestamptz;

-- Newsletter sign-ups without an account (e.g. the launch checklist form) keep their source.
alter table public.email_subscriptions
  add column if not exists source text check (source is null or char_length(source) between 1 and 40);
update public.email_subscriptions set source = 'launch_checklist' where source is null;

create table public.marketing_email_suppressions (
  email text primary key check (email = lower(email) and char_length(email) between 3 and 254),
  reason text not null check (reason in ('unsubscribed', 'bounced', 'complained', 'admin')),
  source text check (source is null or char_length(source) <= 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.marketing_consent_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  consented boolean not null,
  source text not null check (char_length(source) between 1 and 40),
  created_at timestamptz not null default now()
);

create index marketing_consent_events_user_idx on public.marketing_consent_events (user_id, created_at desc);

alter table public.marketing_email_suppressions enable row level security;
alter table public.marketing_consent_events enable row level security;
revoke all on public.marketing_email_suppressions, public.marketing_consent_events from public, anon, authenticated;
grant all on public.marketing_email_suppressions, public.marketing_consent_events to service_role;

-- Existing opted-in profiles keep their consent; record where it is unknown. This runs without a
-- signed-in user, so the Creator Agreement guard is paused for this one backfill (as in earlier
-- migrations) and switched back on straight after.
alter table public.creator_profiles disable trigger require_creator_agreement_on_profile_changes;
update public.creator_profiles
   set marketing_consent_source = 'legacy'
 where marketing_emails and marketing_consent_source is null;
alter table public.creator_profiles enable trigger require_creator_agreement_on_profile_changes;

-- Consent timestamps are owned by the database: they change only when the consent flag changes.
create or replace function public.track_marketing_consent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.marketing_emails then
      new.marketing_consent_at := now();
      new.marketing_consent_source := coalesce(new.marketing_consent_source, 'unspecified');
      new.marketing_unsubscribed_at := null;
    else
      new.marketing_consent_at := null;
      new.marketing_consent_source := null;
    end if;
    return new;
  end if;

  if new.marketing_emails and not old.marketing_emails then
    new.marketing_consent_at := now();
    new.marketing_consent_source := coalesce(new.marketing_consent_source, 'unspecified');
    new.marketing_unsubscribed_at := null;
  elsif old.marketing_emails and not new.marketing_emails then
    new.marketing_consent_at := old.marketing_consent_at;
    new.marketing_consent_source := old.marketing_consent_source;
    new.marketing_unsubscribed_at := now();
  else
    new.marketing_consent_at := old.marketing_consent_at;
    new.marketing_consent_source := old.marketing_consent_source;
    new.marketing_unsubscribed_at := old.marketing_unsubscribed_at;
  end if;
  return new;
end;
$$;

create or replace function public.log_marketing_consent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (tg_op = 'INSERT' and new.marketing_emails)
     or (tg_op = 'UPDATE' and new.marketing_emails is distinct from old.marketing_emails) then
    insert into public.marketing_consent_events (user_id, consented, source)
    values (
      new.user_id,
      new.marketing_emails,
      case
        when new.marketing_emails then new.marketing_consent_source
        else coalesce(nullif(current_setting('cloverloop.consent_source', true), ''), 'account_settings')
      end
    );
    -- Opting in again lifts an earlier unsubscribe (never a bounce or complaint).
    if new.marketing_emails then
      delete from public.marketing_email_suppressions s
       using auth.users u
       where u.id = new.user_id and s.email = lower(u.email) and s.reason = 'unsubscribed';
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists track_marketing_consent on public.creator_profiles;
create trigger track_marketing_consent
  before insert or update on public.creator_profiles
  for each row execute function public.track_marketing_consent();

drop trigger if exists log_marketing_consent on public.creator_profiles;
create trigger log_marketing_consent
  after insert or update of marketing_emails on public.creator_profiles
  for each row execute function public.log_marketing_consent();

-- Adds the consent source. The one-argument call used by older clients still works.
drop function if exists public.save_my_marketing_consent(boolean);
create or replace function public.save_my_marketing_consent(requested_consent boolean, consent_source text default 'signup')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  v_source text := coalesce(nullif(left(btrim(coalesce(consent_source, '')), 40), ''), 'signup');
begin
  if current_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if v_source !~ '^[a-z_]{1,40}$' then
    raise exception 'invalid_consent_source' using errcode = '22023';
  end if;
  perform set_config('cloverloop.consent_source', v_source, true);

  insert into public.creator_profiles (user_id, display_name, marketing_emails, marketing_consent_source)
  select
    current_user_id,
    left(coalesce(
      nullif(btrim(user_row.raw_user_meta_data->>'display_name'), ''),
      nullif(btrim(user_row.raw_user_meta_data->>'full_name'), ''),
      nullif(btrim(user_row.raw_user_meta_data->>'name'), ''),
      nullif(split_part(user_row.email, '@', 1), ''),
      'Creator'
    ), 80),
    requested_consent,
    case when requested_consent then v_source end
  from auth.users user_row
  where user_row.id = current_user_id
  on conflict (user_id) do update
    set marketing_emails = excluded.marketing_emails,
        marketing_consent_source = case
          when excluded.marketing_emails then v_source
          else public.creator_profiles.marketing_consent_source
        end;
end;
$$;

revoke all on function public.save_my_marketing_consent(boolean, text) from public, anon;
grant execute on function public.save_my_marketing_consent(boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Account status (deactivation never deletes data).
-- ---------------------------------------------------------------------------

create table public.platform_account_status (
  user_id uuid primary key references auth.users (id) on delete cascade,
  status text not null check (status in ('active', 'deactivated')),
  reason text check (reason is null or char_length(reason) <= 500),
  changed_by uuid references auth.users (id) on delete set null,
  changed_at timestamptz not null default now()
);

alter table public.platform_account_status enable row level security;
revoke all on public.platform_account_status from public, anon, authenticated;
grant all on public.platform_account_status to service_role;

-- Marketing eligibility: explicit consent, an active account and no suppression. Service role only.
create or replace function public.marketing_email_recipient_status(p_email text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_suppression public.marketing_email_suppressions%rowtype;
  v_user_id uuid;
  v_consent boolean;
  v_name text;
begin
  if v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    return jsonb_build_object('allowed', false, 'reason', 'invalid_email');
  end if;
  select s.* into v_suppression from public.marketing_email_suppressions s where s.email = v_email;
  if found then
    return jsonb_build_object('allowed', false, 'reason', v_suppression.reason);
  end if;
  select u.id, coalesce(p.marketing_emails, false), p.display_name
    into v_user_id, v_consent, v_name
    from auth.users u
    left join public.creator_profiles p on p.user_id = u.id
   where lower(u.email) = v_email
   order by u.created_at
   limit 1;
  if v_user_id is null then
    -- Sign-ups without an account consented through a form such as the launch checklist.
    if exists (select 1 from public.email_subscriptions es where es.email = v_email) then
      return jsonb_build_object('allowed', true, 'reason', null, 'user_id', null, 'name', null);
    end if;
    return jsonb_build_object('allowed', false, 'reason', 'no_account');
  end if;
  if exists (select 1 from public.platform_account_status a where a.user_id = v_user_id and a.status = 'deactivated') then
    return jsonb_build_object('allowed', false, 'reason', 'account_deactivated');
  end if;
  if not v_consent then
    return jsonb_build_object('allowed', false, 'reason', 'no_consent');
  end if;
  return jsonb_build_object('allowed', true, 'reason', null, 'user_id', v_user_id, 'name', v_name);
end;
$$;

-- Unsubscribe (link or one-click) and provider suppressions. Service role only.
create or replace function public.suppress_marketing_email(p_email text, p_reason text, p_source text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or char_length(v_email) > 254
     or p_reason not in ('unsubscribed', 'bounced', 'complained', 'admin') then
    raise exception 'invalid_suppression' using errcode = '22023';
  end if;
  insert into public.marketing_email_suppressions (email, reason, source)
  values (v_email, p_reason, left(p_source, 40))
  on conflict (email) do update
    set reason = case
          -- A bounce or complaint outranks an unsubscribe.
          when public.marketing_email_suppressions.reason in ('bounced', 'complained') then public.marketing_email_suppressions.reason
          else excluded.reason
        end,
        source = excluded.source,
        updated_at = now();
  perform set_config('cloverloop.consent_source', coalesce(nullif(left(p_source, 40), ''), p_reason), true);
  update public.creator_profiles p
     set marketing_emails = false
    from auth.users u
   where u.id = p.user_id and lower(u.email) = v_email and p.marketing_emails;
  return true;
end;
$$;

-- Records an explicit newsletter opt-in from a form without an account. A fresh opt-in lifts an
-- earlier unsubscribe (never a bounce or complaint). Service role only.
create or replace function public.record_email_subscription(p_email text, p_source text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_source text := coalesce(nullif(left(btrim(coalesce(p_source, '')), 40), ''), 'unspecified');
begin
  if v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or char_length(v_email) > 254 then
    raise exception 'invalid_email' using errcode = '22023';
  end if;
  insert into public.email_subscriptions (email, consented_at, source)
  values (v_email, now(), v_source)
  on conflict (email) do update set consented_at = now(), source = excluded.source;
  delete from public.marketing_email_suppressions s where s.email = v_email and s.reason = 'unsubscribed';
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Email delivery log (both categories). Written by the server with the service role.
-- ---------------------------------------------------------------------------

create table public.email_delivery_log (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('transactional', 'marketing')),
  template text not null check (char_length(template) between 1 and 80),
  recipient text not null check (char_length(recipient) between 1 and 254),
  sender_domain text not null check (char_length(sender_domain) between 1 and 253),
  status text not null check (status in ('sent', 'failed', 'suppressed', 'delivered', 'bounced', 'complained')),
  provider_message_id text unique check (provider_message_id is null or char_length(provider_message_id) <= 200),
  failure_reason text check (failure_reason is null or char_length(failure_reason) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index email_delivery_log_created_idx on public.email_delivery_log (created_at desc);
create index email_delivery_log_recipient_idx on public.email_delivery_log (recipient, created_at desc);

alter table public.email_delivery_log enable row level security;
revoke all on public.email_delivery_log from public, anon, authenticated;
grant all on public.email_delivery_log to service_role;

-- Provider events (Resend webhook): update the log and suppress marketing to bad addresses.
create or replace function public.record_email_delivery_event(p_provider_message_id text, p_event_type text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text := case p_event_type
    when 'email.delivered' then 'delivered'
    when 'email.bounced' then 'bounced'
    when 'email.complained' then 'complained'
    when 'email.failed' then 'failed'
  end;
  v_recipient text;
begin
  if v_status is null or p_provider_message_id is null then return false; end if;
  update public.email_delivery_log l
     set status = case
           -- Delivery never overwrites a later bounce or complaint.
           when v_status = 'delivered' and l.status in ('bounced', 'complained') then l.status
           else v_status
         end,
         updated_at = now()
   where l.provider_message_id = p_provider_message_id
   returning l.recipient into v_recipient;
  if not found then return false; end if;
  if v_status in ('bounced', 'complained') then
    perform public.suppress_marketing_email(v_recipient, v_status, 'resend_webhook');
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Auto DM waitlist (Pro Creators).
-- ---------------------------------------------------------------------------

create table public.auto_dm_waitlist (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null unique references auth.users (id) on delete cascade,
  creator_name text not null check (char_length(creator_name) between 1 and 120),
  email text not null check (char_length(email) between 3 and 254),
  instagram_username text not null check (instagram_username ~ '^[a-z0-9._]{1,30}$'),
  use_case text check (use_case is null or char_length(use_case) <= 1000),
  status text not null default 'waiting' check (status in ('waiting', 'invited', 'declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index auto_dm_waitlist_created_idx on public.auto_dm_waitlist (created_at desc);

create trigger set_auto_dm_waitlist_updated_at before update on public.auto_dm_waitlist
  for each row execute function public.set_creator_storefront_updated_at();

alter table public.auto_dm_waitlist enable row level security;
revoke all on public.auto_dm_waitlist from public, anon, authenticated;
grant all on public.auto_dm_waitlist to service_role;

create or replace function public.get_my_auto_dm_waitlist()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'is_pro', public.creator_is_pro((select auth.uid())),
    'entry', (
      select jsonb_build_object('instagram_username', w.instagram_username, 'use_case', w.use_case,
                                'status', w.status, 'created_at', w.created_at)
        from public.auto_dm_waitlist w where w.creator_id = (select auth.uid())
    )
  )
  where (select auth.uid()) is not null;
$$;

create or replace function public.join_auto_dm_waitlist(p_instagram_username text, p_use_case text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_handle text := lower(regexp_replace(btrim(coalesce(p_instagram_username, '')), '^@', ''));
  v_use_case text := nullif(btrim(coalesce(p_use_case, '')), '');
  v_name text;
  v_email text;
  v_entry public.auto_dm_waitlist%rowtype;
begin
  if v_user is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if not public.creator_is_pro(v_user) then raise exception 'pro_required' using errcode = 'PRORQ'; end if;
  if v_handle !~ '^[a-z0-9._]{1,30}$' then
    raise exception 'invalid_instagram_username' using errcode = '22023';
  end if;
  if v_use_case is not null and char_length(v_use_case) > 1000 then
    raise exception 'use_case_too_long' using errcode = '22023';
  end if;
  select u.email,
         left(coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(s.store_name), ''), split_part(u.email, '@', 1)), 120)
    into v_email, v_name
    from auth.users u
    left join public.creator_profiles p on p.user_id = u.id
    left join public.creator_storefronts s on s.user_id = u.id and s.deleted_at is null
   where u.id = v_user;
  if v_email is null then raise exception 'not_authenticated' using errcode = '42501'; end if;

  insert into public.auto_dm_waitlist (creator_id, creator_name, email, instagram_username, use_case)
  values (v_user, v_name, lower(v_email), v_handle, v_use_case)
  on conflict on constraint auto_dm_waitlist_creator_id_key do nothing
  returning * into v_entry;
  if not found then
    raise exception 'already_joined' using errcode = 'AWDUP';
  end if;
  return jsonb_build_object('instagram_username', v_entry.instagram_username, 'status', v_entry.status,
                            'created_at', v_entry.created_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Admin audit log and admin locks on products and storefronts.
-- ---------------------------------------------------------------------------

create table public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references auth.users (id) on delete set null,
  -- No foreign key: the record outlives the target account.
  target_user_id uuid,
  action text not null check (char_length(action) between 1 and 60),
  target_type text check (target_type is null or char_length(target_type) <= 40),
  target_id text check (target_id is null or char_length(target_id) <= 100),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index admin_audit_log_target_idx on public.admin_audit_log (target_user_id, created_at desc);
create index admin_audit_log_created_idx on public.admin_audit_log (created_at desc);

alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from public, anon, authenticated;
grant select, insert on public.admin_audit_log to service_role;

create or replace function public.write_admin_audit(
  p_action text,
  p_target_user_id uuid,
  p_target_type text,
  p_target_id text,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.admin_audit_log (admin_id, target_user_id, action, target_type, target_id, metadata)
  values ((select auth.uid()), p_target_user_id, p_action, p_target_type, p_target_id, coalesce(p_metadata, '{}'::jsonb));
$$;

alter table public.storefront_products
  add column if not exists admin_unpublished_at timestamptz,
  add column if not exists admin_unpublished_reason text
    check (admin_unpublished_reason is null or char_length(admin_unpublished_reason) <= 500);

alter table public.creator_storefronts
  add column if not exists admin_unpublished_at timestamptz,
  add column if not exists admin_unpublished_reason text
    check (admin_unpublished_reason is null or char_length(admin_unpublished_reason) <= 500);

-- A signed-in creator can't re-activate what an admin unpublished, or clear the lock.
-- Service-role jobs and SQL run without a user are unaffected.
create or replace function public.enforce_admin_product_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or public.is_cloverloop_admin() then
    return new;
  end if;
  if new.admin_unpublished_at is distinct from old.admin_unpublished_at
     or new.admin_unpublished_reason is distinct from old.admin_unpublished_reason then
    raise exception 'admin_lock_protected' using errcode = '42501';
  end if;
  if new.admin_unpublished_at is not null and new.is_active and not old.is_active then
    raise exception 'product_unpublished_by_admin' using errcode = 'ADMUP';
  end if;
  return new;
end;
$$;

create or replace function public.enforce_admin_storefront_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or public.is_cloverloop_admin() then
    return new;
  end if;
  if new.admin_unpublished_at is distinct from old.admin_unpublished_at
     or new.admin_unpublished_reason is distinct from old.admin_unpublished_reason then
    raise exception 'admin_lock_protected' using errcode = '42501';
  end if;
  if new.admin_unpublished_at is not null and new.status = 'published' and old.status <> 'published' then
    raise exception 'storefront_unpublished_by_admin' using errcode = 'ADMUP';
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_admin_product_lock on public.storefront_products;
create trigger enforce_admin_product_lock
  before update on public.storefront_products
  for each row execute function public.enforce_admin_product_lock();

drop trigger if exists enforce_admin_storefront_lock on public.creator_storefronts;
create trigger enforce_admin_storefront_lock
  before update on public.creator_storefronts
  for each row execute function public.enforce_admin_storefront_lock();

-- Escapes LIKE wildcards in admin search input.
create or replace function public.admin_search_pattern(p_search text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when nullif(btrim(coalesce(p_search, '')), '') is null then null
    else '%' || replace(replace(replace(lower(btrim(left(p_search, 120))), '\', '\\'), '%', '\%'), '_', '\_') || '%'
  end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Admin reads.
-- ---------------------------------------------------------------------------

create or replace function public.admin_list_orders(
  p_search text default null,
  p_status text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_date_field text default 'created',
  p_environment text default 'live',
  p_sort text default 'newest',
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_pattern text := public.admin_search_pattern(p_search);
  v_exact text := nullif(btrim(coalesce(p_search, '')), '');
  v_result jsonb;
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_environment not in ('test', 'live') or p_date_field not in ('created', 'paid')
     or (p_status is not null and p_status not in ('paid', 'pending', 'failed'))
     or p_sort not in ('newest', 'oldest', 'amount_desc', 'amount_asc') then
    raise exception 'invalid_filter' using errcode = '22023';
  end if;

  with filtered as (
    select o.id, o.order_number, o.creator_id, o.customer_name, o.customer_email, o.amount_paise,
           o.order_status, o.payment_status, o.razorpay_payment_id, o.razorpay_order_id,
           o.platform_commission_amount_paise, o.created_at, o.paid_at, o.item_count,
           coalesce(nullif(btrim(p.display_name), ''), s.store_name) as creator_name,
           s.username as storefront_username
      from public.razorpay_checkout_orders o
      left join public.creator_profiles p on p.user_id = o.creator_id
      left join public.creator_storefronts s on s.id = o.storefront_id
     where o.environment = p_environment
       and (p_status is null or o.order_status = p_status)
       and (p_from is null or (case when p_date_field = 'paid' then o.paid_at else o.created_at end) >= p_from)
       and (p_to is null or (case when p_date_field = 'paid' then o.paid_at else o.created_at end) < p_to)
       and (
         v_pattern is null
         or lower(o.customer_email) like v_pattern
         or lower(coalesce(o.customer_name, '')) like v_pattern
         or lower(coalesce(o.order_number, '')) like v_pattern
         or lower(coalesce(p.display_name, '')) like v_pattern
         or lower(coalesce(s.username, '')) like v_pattern
         or lower(coalesce(s.store_name, '')) like v_pattern
         or o.razorpay_payment_id = v_exact
         or o.razorpay_order_id = v_exact
         or exists (
           select 1 from public.razorpay_checkout_order_items i
            where i.order_id = o.id and lower(i.product_name_snapshot) like v_pattern
         )
       )
  ),
  page as (
    select f.* from filtered f
     order by
       case when p_sort = 'newest' then f.created_at end desc,
       case when p_sort = 'oldest' then f.created_at end asc,
       case when p_sort = 'amount_desc' then f.amount_paise end desc,
       case when p_sort = 'amount_asc' then f.amount_paise end asc,
       f.created_at desc
     limit least(greatest(coalesce(p_limit, 25), 1), 100)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'summary', (
      select jsonb_build_object(
        'paid_orders', count(*) filter (where f.order_status = 'paid'),
        'pending_orders', count(*) filter (where f.order_status = 'pending'),
        'failed_orders', count(*) filter (where f.order_status = 'failed'),
        -- Gross sales: paid and captured only, counted once per parent order.
        'gross_sales_paise', coalesce(sum(f.amount_paise) filter (where f.order_status = 'paid' and f.payment_status = 'captured'), 0),
        'platform_commission_paise', coalesce(sum(f.platform_commission_amount_paise) filter (where f.order_status = 'paid' and f.payment_status = 'captured'), 0)
      )
        from filtered f
    ),
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pg.id, 'order_number', pg.order_number, 'creator_id', pg.creator_id,
               'creator_name', pg.creator_name, 'storefront_username', pg.storefront_username,
               'customer_name', pg.customer_name, 'customer_email', pg.customer_email,
               'amount_paise', pg.amount_paise, 'order_status', pg.order_status, 'payment_status', pg.payment_status,
               'razorpay_payment_id', pg.razorpay_payment_id, 'created_at', pg.created_at, 'paid_at', pg.paid_at,
               'products', coalesce((
                 select jsonb_agg(i.product_name_snapshot order by i.position)
                   from public.razorpay_checkout_order_items i where i.order_id = pg.id
               ), '[]'::jsonb)
             ) order by
               case when p_sort = 'newest' then pg.created_at end desc,
               case when p_sort = 'oldest' then pg.created_at end asc,
               case when p_sort = 'amount_desc' then pg.amount_paise end desc,
               case when p_sort = 'amount_asc' then pg.amount_paise end asc,
               pg.created_at desc)
        from page pg
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.admin_get_order(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'id', o.id, 'order_number', o.order_number, 'environment', o.environment,
    'creator_id', o.creator_id, 'creator_name', coalesce(nullif(btrim(p.display_name), ''), s.store_name),
    'creator_email', u.email, 'storefront_username', s.username,
    'customer_name', o.customer_name, 'customer_email', o.customer_email,
    'amount_paise', o.amount_paise, 'subtotal_paise', o.subtotal_paise, 'currency', o.currency,
    'order_status', o.order_status, 'payment_status', o.payment_status, 'fulfillment_status', o.fulfillment_status,
    'razorpay_order_id', o.razorpay_order_id, 'razorpay_payment_id', o.razorpay_payment_id,
    'razorpay_account_id', o.razorpay_account_id, 'creator_plan_key', o.creator_plan_key,
    'platform_commission_rate', o.platform_commission_rate,
    'platform_commission_amount_paise', o.platform_commission_amount_paise,
    'created_at', o.created_at, 'paid_at', o.paid_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'product_id', i.product_id, 'name', i.product_name_snapshot, 'type', i.product_type_snapshot,
               'unit_price_paise', i.unit_price_paise, 'original_price_paise', i.original_price_paise_snapshot,
               'quantity', i.quantity, 'line_total_paise', i.line_total_paise, 'delivery_status', i.delivery_status,
               'entitlement_status', e.status, 'download_count', e.download_count, 'max_downloads', e.max_downloads,
               'expires_at', e.expires_at
             ) order by i.position)
        from public.razorpay_checkout_order_items i
        left join public.product_purchase_entitlements e on e.order_item_id = i.id
       where i.order_id = o.id
    ), '[]'::jsonb)
  )
    into v_result
    from public.razorpay_checkout_orders o
    left join public.creator_profiles p on p.user_id = o.creator_id
    left join public.creator_storefronts s on s.id = o.storefront_id
    left join auth.users u on u.id = o.creator_id
   where o.id = p_order_id;
  return v_result;
end;
$$;

create or replace function public.admin_list_storefronts(
  p_search text default null,
  p_status text default 'published',
  p_sort text default 'published_desc',
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_pattern text := public.admin_search_pattern(p_search);
  v_result jsonb;
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if (p_status is not null and p_status not in ('draft', 'published', 'unpublished', 'deletion_pending'))
     or p_sort not in ('published_desc', 'published_asc', 'signup_desc', 'name_asc', 'products_desc') then
    raise exception 'invalid_filter' using errcode = '22023';
  end if;
  with filtered as (
    select s.id, s.user_id, s.username, s.store_name, s.status, s.published_at, s.first_published_at,
           s.admin_unpublished_at, s.admin_unpublished_reason, u.created_at as signup_at, u.email,
           coalesce(nullif(btrim(p.display_name), ''), s.store_name) as creator_name,
           (select count(*) from public.storefront_products sp
             where sp.storefront_id = s.id and sp.deleted_at is null and sp.is_active) as product_count
      from public.creator_storefronts s
      join auth.users u on u.id = s.user_id
      left join public.creator_profiles p on p.user_id = s.user_id
     where (p_status is null or s.status = p_status)
       and (v_pattern is null or lower(s.username) like v_pattern or lower(s.store_name) like v_pattern
            or lower(coalesce(p.display_name, '')) like v_pattern or lower(coalesce(u.email, '')) like v_pattern)
  ),
  page as (
    select f.* from filtered f
     order by
       case when p_sort = 'published_desc' then coalesce(f.published_at, f.first_published_at) end desc nulls last,
       case when p_sort = 'published_asc' then coalesce(f.published_at, f.first_published_at) end asc nulls last,
       case when p_sort = 'signup_desc' then f.signup_at end desc,
       case when p_sort = 'name_asc' then lower(f.creator_name) end asc,
       case when p_sort = 'products_desc' then f.product_count end desc,
       f.signup_at desc
     limit least(greatest(coalesce(p_limit, 25), 1), 100)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'storefronts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pg.id, 'user_id', pg.user_id, 'username', pg.username, 'store_name', pg.store_name,
               'creator_name', pg.creator_name, 'status', pg.status, 'published_at', pg.published_at,
               'first_published_at', pg.first_published_at, 'signup_at', pg.signup_at,
               'product_count', pg.product_count, 'admin_unpublished_at', pg.admin_unpublished_at
             ) order by
               case when p_sort = 'published_desc' then coalesce(pg.published_at, pg.first_published_at) end desc nulls last,
               case when p_sort = 'published_asc' then coalesce(pg.published_at, pg.first_published_at) end asc nulls last,
               case when p_sort = 'signup_desc' then pg.signup_at end desc,
               case when p_sort = 'name_asc' then lower(pg.creator_name) end asc,
               case when p_sort = 'products_desc' then pg.product_count end desc,
               pg.signup_at desc)
        from page pg
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.admin_list_users(
  p_search text default null,
  p_plan text default null,
  p_storefront_status text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_sort text default 'newest',
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_pattern text := public.admin_search_pattern(p_search);
  v_result jsonb;
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if (p_storefront_status is not null and p_storefront_status not in ('none', 'draft', 'published', 'unpublished', 'deletion_pending'))
     or (p_plan is not null and char_length(p_plan) > 40)
     or p_sort not in ('newest', 'oldest', 'name_asc', 'email_asc') then
    raise exception 'invalid_filter' using errcode = '22023';
  end if;
  with base as (
    select u.id, u.email, u.created_at,
           left(coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
                         nullif(btrim(u.raw_user_meta_data ->> 'name'), ''), s.store_name, ''), 120) as name,
           coalesce(s.username, p.username) as username,
           coalesce(s.status, 'none') as storefront_status,
           coalesce(e.plan_key, 'free') as plan_key,
           coalesce(a.status, 'active') as account_status,
           coalesce(u.raw_app_meta_data ->> 'role', '') = 'admin' as is_admin,
           (select count(*) from public.storefront_products sp
             where sp.user_id = u.id and sp.deleted_at is null) as product_count
      from auth.users u
      left join public.creator_profiles p on p.user_id = u.id
      left join public.creator_storefronts s on s.user_id = u.id
      left join public.plan_entitlements e on e.creator_id = u.id
      left join public.platform_account_status a on a.user_id = u.id
  ),
  filtered as (
    select b.* from base b
     where (v_pattern is null or lower(coalesce(b.email, '')) like v_pattern or lower(b.name) like v_pattern
            or lower(coalesce(b.username, '')) like v_pattern)
       and (p_plan is null or b.plan_key = p_plan)
       and (p_storefront_status is null or b.storefront_status = p_storefront_status)
       and (p_from is null or b.created_at >= p_from)
       and (p_to is null or b.created_at < p_to)
  ),
  page as (
    select f.* from filtered f
     order by
       case when p_sort = 'newest' then f.created_at end desc,
       case when p_sort = 'oldest' then f.created_at end asc,
       case when p_sort = 'name_asc' then lower(f.name) end asc,
       case when p_sort = 'email_asc' then lower(f.email) end asc,
       f.created_at desc
     limit least(greatest(coalesce(p_limit, 25), 1), 100)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'plans', coalesce((select jsonb_agg(distinct b.plan_key) from base b), '[]'::jsonb),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pg.id, 'email', pg.email, 'name', pg.name, 'username', pg.username,
               'created_at', pg.created_at, 'plan_key', pg.plan_key, 'storefront_status', pg.storefront_status,
               'product_count', pg.product_count, 'account_status', pg.account_status, 'is_admin', pg.is_admin
             ) order by
               case when p_sort = 'newest' then pg.created_at end desc,
               case when p_sort = 'oldest' then pg.created_at end asc,
               case when p_sort = 'name_asc' then lower(pg.name) end asc,
               case when p_sort = 'email_asc' then lower(pg.email) end asc,
               pg.created_at desc)
        from page pg
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.admin_get_user(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'id', u.id, 'email', u.email, 'created_at', u.created_at,
    'name', left(coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''), s.store_name, ''), 120),
    'is_admin', coalesce(u.raw_app_meta_data ->> 'role', '') = 'admin',
    'plan_key', coalesce(e.plan_key, 'free'),
    'account_status', coalesce(a.status, 'active'), 'account_status_reason', a.reason, 'account_status_changed_at', a.changed_at,
    'marketing_emails', coalesce(p.marketing_emails, false),
    'storefront', case when s.id is null then null else jsonb_build_object(
      'id', s.id, 'username', s.username, 'store_name', s.store_name, 'status', s.status,
      'published_at', s.published_at, 'first_published_at', s.first_published_at,
      'admin_unpublished_at', s.admin_unpublished_at, 'admin_unpublished_reason', s.admin_unpublished_reason
    ) end,
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', sp.id, 'name', sp.name, 'product_type', sp.product_type, 'is_free', sp.is_free,
               'price_paise', sp.price_paise, 'is_active', sp.is_active, 'created_at', sp.created_at,
               'admin_unpublished_at', sp.admin_unpublished_at, 'admin_unpublished_reason', sp.admin_unpublished_reason,
               'paid_orders', (select count(distinct i.order_id) from public.razorpay_checkout_order_items i
                                 join public.razorpay_checkout_orders o on o.id = i.order_id
                                where i.product_id = sp.id and o.order_status = 'paid')
             ) order by sp.created_at desc)
        from public.storefront_products sp where sp.user_id = u.id and sp.deleted_at is null
    ), '[]'::jsonb),
    'audit', coalesce((
      select jsonb_agg(jsonb_build_object(
               'action', l.action, 'target_type', l.target_type, 'target_id', l.target_id, 'metadata', l.metadata,
               'created_at', l.created_at, 'admin_email', admin_user.email
             ) order by l.created_at desc)
        from (select * from public.admin_audit_log l0 where l0.target_user_id = u.id order by l0.created_at desc limit 50) l
        left join auth.users admin_user on admin_user.id = l.admin_id
    ), '[]'::jsonb)
  )
    into v_result
    from auth.users u
    left join public.creator_profiles p on p.user_id = u.id
    left join public.creator_storefronts s on s.user_id = u.id
    left join public.plan_entitlements e on e.creator_id = u.id
    left join public.platform_account_status a on a.user_id = u.id
   where u.id = p_user_id;
  return v_result;
end;
$$;

create or replace function public.admin_list_auto_dm_waitlist(
  p_search text default null,
  p_status text default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_pattern text := public.admin_search_pattern(p_search);
  v_result jsonb;
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_status is not null and p_status not in ('waiting', 'invited', 'declined') then
    raise exception 'invalid_filter' using errcode = '22023';
  end if;
  with filtered as (
    select w.* from public.auto_dm_waitlist w
     where (p_status is null or w.status = p_status)
       and (v_pattern is null or lower(w.creator_name) like v_pattern or lower(w.email) like v_pattern
            or w.instagram_username like v_pattern)
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'entries', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', f.id, 'creator_id', f.creator_id, 'creator_name', f.creator_name, 'email', f.email,
               'instagram_username', f.instagram_username, 'use_case', f.use_case, 'status', f.status,
               'created_at', f.created_at
             ) order by f.created_at desc)
        from (select * from filtered order by created_at desc
              limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) f
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Admin actions (each is audited).
-- ---------------------------------------------------------------------------

create or replace function public.admin_set_auto_dm_waitlist_status(p_entry_id uuid, p_status text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator uuid;
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_status not in ('waiting', 'invited', 'declined') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  update public.auto_dm_waitlist w set status = p_status where w.id = p_entry_id returning w.creator_id into v_creator;
  if not found then return false; end if;
  perform public.write_admin_audit('auto_dm_waitlist_status', v_creator, 'auto_dm_waitlist', p_entry_id::text,
    jsonb_build_object('status', p_status));
  return true;
end;
$$;

create or replace function public.admin_set_product_published(p_product_id uuid, p_published boolean, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product public.storefront_products%rowtype;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
  v_username text;
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  select sp.* into v_product from public.storefront_products sp
   where sp.id = p_product_id and sp.deleted_at is null for update;
  if not found then raise exception 'product_not_found' using errcode = 'P0002'; end if;

  if not p_published then
    if v_reason is null then raise exception 'reason_required' using errcode = '22023'; end if;
    -- Purchases stop immediately; existing orders and download entitlements are untouched.
    update public.storefront_products sp
       set is_active = false, admin_unpublished_at = now(), admin_unpublished_reason = v_reason
     where sp.id = v_product.id;
  else
    -- Lifts the lock only. The creator decides whether to make the product live again.
    update public.storefront_products sp
       set admin_unpublished_at = null, admin_unpublished_reason = null
     where sp.id = v_product.id;
  end if;
  perform public.write_admin_audit(
    case when p_published then 'product_lock_lifted' else 'product_unpublished' end,
    v_product.user_id, 'product', v_product.id::text,
    jsonb_build_object('reason', v_reason, 'product_name', v_product.name, 'was_active', v_product.is_active)
  );
  select s.username into v_username from public.creator_storefronts s where s.id = v_product.storefront_id;
  return jsonb_build_object('product_id', v_product.id, 'storefront_username', v_username);
end;
$$;

create or replace function public.admin_set_storefront_published(p_storefront_id uuid, p_published boolean, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_storefront public.creator_storefronts%rowtype;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  select s.* into v_storefront from public.creator_storefronts s where s.id = p_storefront_id for update;
  if not found then raise exception 'storefront_not_found' using errcode = 'P0002'; end if;

  if not p_published then
    if v_reason is null then raise exception 'reason_required' using errcode = '22023'; end if;
    update public.creator_storefronts s
       set status = case when s.status = 'published' then 'unpublished' else s.status end,
           unpublished_at = case when s.status = 'published' then now() else s.unpublished_at end,
           published_at = case when s.status = 'published' then null else s.published_at end,
           admin_unpublished_at = now(),
           admin_unpublished_reason = v_reason
     where s.id = v_storefront.id;
  else
    update public.creator_storefronts s
       set admin_unpublished_at = null, admin_unpublished_reason = null
     where s.id = v_storefront.id;
  end if;
  perform public.write_admin_audit(
    case when p_published then 'storefront_lock_lifted' else 'storefront_unpublished' end,
    v_storefront.user_id, 'storefront', v_storefront.id::text,
    jsonb_build_object('reason', v_reason, 'username', v_storefront.username, 'previous_status', v_storefront.status)
  );
  return jsonb_build_object('storefront_id', v_storefront.id, 'username', v_storefront.username);
end;
$$;

-- Deactivation keeps every record (orders, payments, entitlements, reviews). The app also bans
-- sign-in through the Supabase Auth admin API after this succeeds.
create or replace function public.admin_set_account_status(p_user_id uuid, p_status text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user auth.users%rowtype;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
  v_previous text;
  v_username text;
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_status not in ('active', 'deactivated') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  if p_user_id = (select auth.uid()) then
    raise exception 'cannot_change_own_account' using errcode = '42501';
  end if;
  select u.* into v_user from auth.users u where u.id = p_user_id;
  if not found then raise exception 'user_not_found' using errcode = 'P0002'; end if;
  if coalesce(v_user.raw_app_meta_data ->> 'role', '') = 'admin' then
    raise exception 'cannot_change_admin_account' using errcode = '42501';
  end if;
  if p_status = 'deactivated' and v_reason is null then
    raise exception 'reason_required' using errcode = '22023';
  end if;

  select a.status into v_previous from public.platform_account_status a where a.user_id = p_user_id for update;
  insert into public.platform_account_status (user_id, status, reason, changed_by, changed_at)
  values (p_user_id, p_status, v_reason, (select auth.uid()), now())
  on conflict (user_id) do update
    set status = excluded.status, reason = excluded.reason, changed_by = excluded.changed_by, changed_at = now();

  if p_status = 'deactivated' then
    update public.creator_storefronts s
       set status = case when s.status = 'published' then 'unpublished' else s.status end,
           unpublished_at = case when s.status = 'published' then now() else s.unpublished_at end,
           published_at = case when s.status = 'published' then null else s.published_at end,
           admin_unpublished_at = coalesce(s.admin_unpublished_at, now()),
           admin_unpublished_reason = coalesce(s.admin_unpublished_reason, 'account_deactivated')
     where s.user_id = p_user_id
     returning s.username into v_username;
  else
    -- Only the lock set by deactivation is lifted; a separate storefront lock stays.
    update public.creator_storefronts s
       set admin_unpublished_at = null, admin_unpublished_reason = null
     where s.user_id = p_user_id and s.admin_unpublished_reason = 'account_deactivated'
     returning s.username into v_username;
    if v_username is null then
      select s.username into v_username from public.creator_storefronts s where s.user_id = p_user_id;
    end if;
  end if;

  perform public.write_admin_audit(
    case when p_status = 'deactivated' then 'account_deactivated' else 'account_reactivated' end,
    p_user_id, 'account', p_user_id::text,
    jsonb_build_object('reason', v_reason, 'previous_status', coalesce(v_previous, 'active'))
  );
  return jsonb_build_object('user_id', p_user_id, 'status', p_status, 'storefront_username', v_username);
end;
$$;

-- Records an admin step that happens outside the database (for example the sign-in ban).
create or replace function public.admin_record_audit(
  p_action text,
  p_target_user_id uuid,
  p_target_type text,
  p_target_id text,
  p_metadata jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_cloverloop_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_action !~ '^[a-z_]{1,60}$' then
    raise exception 'invalid_action' using errcode = '22023';
  end if;
  perform public.write_admin_audit(p_action, p_target_user_id, p_target_type, p_target_id, p_metadata);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Grants.
-- ---------------------------------------------------------------------------

do $$
declare
  v_name text;
begin
  foreach v_name in array array[
    'public.track_marketing_consent()',
    'public.log_marketing_consent()',
    'public.enforce_admin_product_lock()',
    'public.enforce_admin_storefront_lock()',
    'public.write_admin_audit(text, uuid, text, text, jsonb)'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_name);
  end loop;

  foreach v_name in array array[
    'public.marketing_email_recipient_status(text)',
    'public.suppress_marketing_email(text, text, text)',
    'public.record_email_subscription(text, text)',
    'public.record_email_delivery_event(text, text)'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_name);
    execute format('grant execute on function %s to service_role', v_name);
  end loop;

  foreach v_name in array array[
    'public.get_my_auto_dm_waitlist()',
    'public.join_auto_dm_waitlist(text, text)',
    'public.admin_list_orders(text, text, timestamptz, timestamptz, text, text, text, integer, integer)',
    'public.admin_get_order(uuid)',
    'public.admin_list_storefronts(text, text, text, integer, integer)',
    'public.admin_list_users(text, text, text, timestamptz, timestamptz, text, integer, integer)',
    'public.admin_get_user(uuid)',
    'public.admin_list_auto_dm_waitlist(text, text, integer, integer)',
    'public.admin_set_auto_dm_waitlist_status(uuid, text)',
    'public.admin_set_product_published(uuid, boolean, text)',
    'public.admin_set_storefront_published(uuid, boolean, text)',
    'public.admin_set_account_status(uuid, text, text)',
    'public.admin_record_audit(text, uuid, text, text, jsonb)'
  ]
  loop
    execute format('revoke all on function %s from public, anon', v_name);
    execute format('grant execute on function %s to authenticated', v_name);
  end loop;
end;
$$;

revoke all on function public.admin_search_pattern(text) from public;
grant execute on function public.admin_search_pattern(text) to authenticated, service_role;
