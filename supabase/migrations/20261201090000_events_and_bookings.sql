-- Events for Pro Creators: online workshops, live shows (online or in person) and one-to-one
-- bookings, paid through the creator's own Razorpay account.
--
--   * Events, services and bookings are their own records; nothing here is a product order,
--     product entitlement or fake product.
--   * Only active Pro Creators can publish or sell. Existing bookings and history stay readable
--     if a creator later loses Pro.
--   * Payment fields live on the booking row, so payment and booking state change together.
--   * Ticketed events: a 15-minute seat hold is taken under a row lock on the event, so concurrent
--     buyers can't exceed capacity. Expired, unpaid holds are released.
--   * One-to-one bookings: an exclusion constraint makes overlapping sessions (including buffer
--     time) impossible for the same creator.
--   * Bookings are confirmed only after the captured payment is verified with Razorpay.
--   * Private meeting links (workshop links, Google Meet) are never exposed by public functions.

create extension if not exists btree_gist with schema extensions;

-- /bookings/manage is an app route, so it can't be a storefront username.
insert into public.storefront_reserved_usernames (username)
values ('bookings')
on conflict (username) do nothing;

-- ---------------------------------------------------------------------------
-- 1. Ticketed events (workshops and live shows).
-- ---------------------------------------------------------------------------

create table public.creator_events (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  storefront_id uuid not null references public.creator_storefronts (id) on delete cascade,
  event_type text not null check (event_type in ('workshop', 'live_show')),
  title text not null check (char_length(btrim(title)) between 3 and 120),
  description text not null default '' check (char_length(description) <= 5000),
  cover_image_path text check (cover_image_path is null or cover_image_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$'),
  starts_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes between 15 and 1440),
  timezone text not null check (char_length(timezone) between 3 and 64),
  format text not null check (format in ('online', 'in_person')),
  venue_name text check (venue_name is null or char_length(venue_name) between 1 and 120),
  venue_address text check (venue_address is null or char_length(venue_address) between 1 and 500),
  online_location text check (online_location is null or (char_length(online_location) <= 500 and online_location ~ '^https://')),
  ticket_price_paise integer not null check (ticket_price_paise between 100 and 10000000),
  capacity integer not null check (capacity between 1 and 10000),
  registration_closes_at timestamptz not null,
  cancellation_policy text not null default '' check (char_length(cancellation_policy) <= 1000),
  cancellation_cutoff_hours integer not null default 24 check (cancellation_cutoff_hours between 0 and 720),
  status text not null default 'draft' check (status in ('draft', 'published', 'cancelled')),
  published_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (event_type <> 'workshop' or format = 'online'),
  check (registration_closes_at <= starts_at),
  check (
    status <> 'published'
    or (format = 'online' and online_location is not null)
    or (format = 'in_person' and venue_name is not null and venue_address is not null)
  )
);

create index creator_events_creator_idx on public.creator_events (creator_id, starts_at desc);
create index creator_events_public_idx on public.creator_events (storefront_id, starts_at) where status = 'published';

-- ---------------------------------------------------------------------------
-- 2. One-to-one services and weekly availability.
-- ---------------------------------------------------------------------------

create table public.creator_services (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  storefront_id uuid not null references public.creator_storefronts (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 3 and 120),
  description text not null default '' check (char_length(description) <= 5000),
  duration_minutes integer not null check (duration_minutes between 15 and 480),
  price_paise integer not null check (price_paise between 100 and 10000000),
  format text not null check (format in ('online', 'in_person')),
  -- In person: where to meet. Online without Google Calendar: the creator's own meeting link.
  -- Both are shared with confirmed customers only.
  location text check (location is null or char_length(location) between 1 and 500),
  online_location text check (online_location is null or (char_length(online_location) <= 500 and online_location ~ '^https://')),
  timezone text not null check (char_length(timezone) between 3 and 64),
  buffer_minutes integer not null default 0 check (buffer_minutes between 0 and 240),
  min_notice_minutes integer not null default 120 check (min_notice_minutes between 0 and 43200),
  max_advance_days integer not null default 60 check (max_advance_days between 1 and 365),
  cancellation_policy text not null default '' check (char_length(cancellation_policy) <= 1000),
  cancellation_cutoff_hours integer not null default 24 check (cancellation_cutoff_hours between 0 and 720),
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'published' or format = 'online' or location is not null)
);

create index creator_services_creator_idx on public.creator_services (creator_id, created_at desc);

create table public.creator_service_availability (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references public.creator_services (id) on delete cascade,
  creator_id uuid not null references auth.users (id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  start_minute smallint not null check (start_minute between 0 and 1439),
  end_minute smallint not null check (end_minute between 1 and 1440),
  check (end_minute > start_minute),
  unique (service_id, weekday, start_minute)
);

-- ---------------------------------------------------------------------------
-- 3. Bookings (tickets and sessions) with their payment.
-- ---------------------------------------------------------------------------

create table public.event_bookings (
  id uuid primary key default gen_random_uuid(),
  booking_reference text not null unique
    default ('BK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
  creator_id uuid not null references auth.users (id) on delete cascade,
  storefront_id uuid not null references public.creator_storefronts (id) on delete cascade,
  booking_type text not null check (booking_type in ('event', 'service')),
  event_id uuid references public.creator_events (id) on delete restrict,
  service_id uuid references public.creator_services (id) on delete restrict,
  environment text not null check (environment in ('test', 'live')),
  customer_name text not null check (char_length(customer_name) between 1 and 120),
  customer_email text not null check (char_length(customer_email) <= 254 and customer_email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  blocked_until timestamptz not null,
  timezone text not null,
  booking_status text not null default 'pending_payment'
    check (booking_status in ('pending_payment', 'confirmed', 'cancelled', 'completed', 'refunded', 'expired')),
  hold_expires_at timestamptz,
  amount_paise integer not null check (amount_paise between 100 and 10000000),
  currency text not null default 'INR' check (currency = 'INR'),
  payment_provider text not null default 'razorpay' check (payment_provider = 'razorpay'),
  checkout_token_hash text not null unique check (checkout_token_hash ~ '^[0-9a-f]{64}$'),
  access_token_hash text not null unique check (access_token_hash ~ '^[0-9a-f]{64}$'),
  razorpay_order_id text unique check (razorpay_order_id is null or razorpay_order_id ~ '^order_[A-Za-z0-9]+$'),
  razorpay_payment_id text unique check (razorpay_payment_id is null or razorpay_payment_id ~ '^pay_[A-Za-z0-9]+$'),
  provider_creation_status text not null default 'creating' check (provider_creation_status in ('creating', 'created', 'failed')),
  provider_creation_started_at timestamptz not null default now(),
  payment_status text not null default 'created' check (payment_status in ('created', 'paid')),
  paid_at timestamptz,
  application_key text not null,
  application_id text not null,
  razorpay_account_id text not null,
  creator_plan_key text not null,
  platform_commission_rate numeric(5,2) not null check (platform_commission_rate >= 0),
  platform_commission_amount_paise integer not null check (platform_commission_amount_paise >= 0),
  refund_status text not null default 'none' check (refund_status in ('none', 'required', 'refunded')),
  cancelled_at timestamptz,
  cancelled_by text check (cancelled_by is null or cancelled_by in ('customer', 'creator', 'system')),
  cancellation_reason text check (cancellation_reason is null or char_length(cancellation_reason) <= 500),
  reschedule_count integer not null default 0 check (reschedule_count between 0 and 20),
  google_calendar_event_id text check (google_calendar_event_id is null or char_length(google_calendar_event_id) <= 1024),
  google_meet_url text check (google_meet_url is null or google_meet_url ~ '^https://meet\.google\.com/'),
  meeting_setup_status text not null default 'not_required'
    check (meeting_setup_status in ('not_required', 'pending', 'ready', 'failed')),
  meeting_setup_attempts integer not null default 0,
  meeting_setup_error text check (meeting_setup_error is null or char_length(meeting_setup_error) <= 200),
  confirmed_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((booking_type = 'event') = (event_id is not null)),
  check ((booking_type = 'service') = (service_id is not null)),
  check (ends_at > starts_at and blocked_until >= ends_at),
  check ((payment_status = 'paid') = (paid_at is not null and razorpay_payment_id is not null)),
  check (booking_status not in ('confirmed', 'completed', 'refunded') or payment_status = 'paid'),
  -- No two live one-to-one sessions (or holds) may overlap for a creator, buffer included.
  constraint event_bookings_no_overlap exclude using gist (
    creator_id with =,
    tstzrange(starts_at, blocked_until, '[)') with &&
  ) where (booking_type = 'service' and booking_status in ('pending_payment', 'confirmed'))
);

create index event_bookings_creator_idx on public.event_bookings (creator_id, environment, starts_at desc);
create index event_bookings_event_idx on public.event_bookings (event_id, booking_status) where event_id is not null;
create index event_bookings_hold_idx on public.event_bookings (hold_expires_at) where booking_status = 'pending_payment';
create index event_bookings_meeting_idx on public.event_bookings (meeting_setup_status) where meeting_setup_status in ('pending', 'failed');

create table public.event_booking_activity (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.event_bookings (id) on delete cascade,
  creator_id uuid not null references auth.users (id) on delete cascade,
  actor text not null check (actor in ('customer', 'creator', 'system')),
  activity_type text not null check (activity_type in (
    'held', 'confirmed', 'payment_after_hold_refund_required', 'cancelled', 'rescheduled', 'refunded',
    'completed', 'meeting_ready', 'meeting_failed', 'expired'
  )),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index event_booking_activity_booking_idx on public.event_booking_activity (booking_id, created_at desc);

create table public.event_booking_notifications (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.event_bookings (id) on delete cascade,
  kind text not null check (kind in (
    'confirmation_customer', 'confirmation_creator', 'cancellation_customer', 'cancellation_creator',
    'reschedule_customer', 'reschedule_creator', 'refund_required_creator', 'meeting_failed_creator'
  )),
  generation integer not null default 0,
  status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed')),
  attempts integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (booking_id, kind, generation)
);

create index event_booking_notifications_pending_idx on public.event_booking_notifications (created_at)
  where status in ('pending', 'failed', 'processing');

-- ---------------------------------------------------------------------------
-- 4. Google Calendar connections (tokens are encrypted by the app; never readable by clients).
-- ---------------------------------------------------------------------------

create table public.creator_google_calendar_connections (
  creator_id uuid primary key references auth.users (id) on delete cascade,
  google_email text check (google_email is null or char_length(google_email) <= 254),
  calendar_id text not null default 'primary' check (char_length(calendar_id) <= 255),
  access_token_encrypted text,
  refresh_token_encrypted text not null,
  token_expires_at timestamptz,
  granted_scopes text not null,
  status text not null default 'connected' check (status in ('connected', 'revoked', 'error')),
  last_error_code text check (last_error_code is null or char_length(last_error_code) <= 80),
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.google_oauth_states (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  creator_id uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create trigger set_creator_events_updated_at before update on public.creator_events
  for each row execute function public.set_creator_storefront_updated_at();
create trigger set_creator_services_updated_at before update on public.creator_services
  for each row execute function public.set_creator_storefront_updated_at();
create trigger set_event_bookings_updated_at before update on public.event_bookings
  for each row execute function public.set_creator_storefront_updated_at();
create trigger set_google_calendar_connections_updated_at before update on public.creator_google_calendar_connections
  for each row execute function public.set_creator_storefront_updated_at();

alter table public.creator_events enable row level security;
alter table public.creator_services enable row level security;
alter table public.creator_service_availability enable row level security;
alter table public.event_bookings enable row level security;
alter table public.event_booking_activity enable row level security;
alter table public.event_booking_notifications enable row level security;
alter table public.creator_google_calendar_connections enable row level security;
alter table public.google_oauth_states enable row level security;

revoke all on public.creator_events, public.creator_services, public.creator_service_availability,
  public.event_bookings, public.event_booking_activity, public.event_booking_notifications,
  public.creator_google_calendar_connections, public.google_oauth_states
  from public, anon, authenticated;
grant all on public.creator_events, public.creator_services, public.creator_service_availability,
  public.event_bookings, public.event_booking_activity, public.event_booking_notifications,
  public.creator_google_calendar_connections, public.google_oauth_states
  to service_role;

-- Event covers are storefront assets; keep them from being cleaned up while an event uses them.
create or replace function public.storefront_asset_is_referenced(requested_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.storefront_assets asset
    join public.creator_storefronts storefront on storefront.id = asset.storefront_id
    where asset.path = requested_path
      and (
        storefront.profile_image_path = requested_path
        or storefront.banner_image_path = requested_path
        or exists (
          select 1
          from jsonb_array_elements(coalesce(storefront.customization -> 'products', '[]'::jsonb)) as card(value)
          where card.value ->> 'coverImagePath' = requested_path
        )
        or storefront.published_snapshot ->> 'profile_image_path' = requested_path
        or storefront.published_snapshot ->> 'banner_image_path' = requested_path
        or exists (
          select 1
          from jsonb_array_elements(
            coalesce(storefront.published_snapshot -> 'customization' -> 'products', '[]'::jsonb)
          ) as card(value)
          where card.value ->> 'coverImagePath' = requested_path
        )
        or exists (
          select 1
          from public.storefront_products product
          where product.cover_image_path = requested_path
            and product.deleted_at is null
        )
        or exists (
          select 1
          from public.creator_events event
          where event.cover_image_path = requested_path
        )
      )
  );
$$;

-- ---------------------------------------------------------------------------
-- 5. Shared helpers.
-- ---------------------------------------------------------------------------

create or replace function public.is_valid_timezone(p_timezone text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from pg_catalog.pg_timezone_names tz where tz.name = p_timezone);
$$;

create or replace function public.log_booking_activity(
  p_booking_id uuid,
  p_actor text,
  p_type text,
  p_details jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.event_booking_activity (booking_id, creator_id, actor, activity_type, details)
  select b.id, b.creator_id, p_actor, p_type, coalesce(p_details, '{}'::jsonb)
    from public.event_bookings b
   where b.id = p_booking_id;
$$;

create or replace function public.queue_booking_notification(p_booking_id uuid, p_kind text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.event_booking_notifications (booking_id, kind, generation)
  values (
    p_booking_id,
    p_kind,
    coalesce((
      select max(n.generation) + 1 from public.event_booking_notifications n
       where n.booking_id = p_booking_id and n.kind = p_kind
    ), 0)
  );
$$;

-- Releases expired, unpaid holds so their seats and slots become available again.
create or replace function public.expire_stale_booking_holds(p_creator_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  with expired as (
    update public.event_bookings b
       set booking_status = 'expired'
     where b.booking_status = 'pending_payment'
       and b.payment_status = 'created'
       and b.hold_expires_at < now()
       and (p_creator_id is null or b.creator_id = p_creator_id)
     returning b.id
  )
  select count(*) into v_count from expired;
  return v_count;
end;
$$;

-- Is a one-to-one start time one of the service's bookable slots?
create or replace function public.service_slot_is_bookable(
  p_service public.creator_services,
  p_starts_at timestamptz,
  p_at timestamptz default now()
)
returns boolean
language sql
stable
set search_path = ''
as $$
  with local_start as (
    select (p_starts_at at time zone p_service.timezone) as value
  )
  select p_starts_at >= p_at + make_interval(mins => p_service.min_notice_minutes)
     and p_starts_at <= p_at + make_interval(days => p_service.max_advance_days)
     and extract(second from p_starts_at) = 0
     and exists (
       select 1
         from public.creator_service_availability rule, local_start
        where rule.service_id = p_service.id
          and rule.weekday = extract(dow from local_start.value)::smallint
          and (extract(hour from local_start.value) * 60 + extract(minute from local_start.value))::integer >= rule.start_minute
          and (extract(hour from local_start.value) * 60 + extract(minute from local_start.value))::integer + p_service.duration_minutes <= rule.end_minute
          and (((extract(hour from local_start.value) * 60 + extract(minute from local_start.value))::integer - rule.start_minute)
               % (p_service.duration_minutes + p_service.buffer_minutes)) = 0
     );
$$;

-- ---------------------------------------------------------------------------
-- 6. Holds (start of checkout). Service role only.
-- ---------------------------------------------------------------------------

create or replace function public.hold_event_ticket(
  p_event_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_checkout_token_hash text,
  p_access_token_hash text,
  p_environment text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.creator_events%rowtype;
  v_booking public.event_bookings%rowtype;
  v_connection jsonb;
  v_taken integer;
  v_name text := nullif(left(regexp_replace(btrim(coalesce(p_customer_name, '')), '\s+', ' ', 'g'), 120), '');
  v_email text := lower(btrim(coalesce(p_customer_email, '')));
  v_should_create boolean := false;
begin
  if p_environment not in ('test', 'live') or p_checkout_token_hash !~ '^[0-9a-f]{64}$'
     or p_access_token_hash !~ '^[0-9a-f]{64}$' or v_name is null
     or v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or char_length(v_email) > 254 then
    raise exception 'invalid_booking_request' using errcode = '22023';
  end if;

  select b.* into v_booking from public.event_bookings b where b.checkout_token_hash = p_checkout_token_hash for update;
  if found then
    if v_booking.event_id is distinct from p_event_id then
      raise exception 'booking_checkout_conflict' using errcode = '22023';
    end if;
    if v_booking.payment_status = 'paid' then
      raise exception 'booking_already_paid' using errcode = '22023';
    end if;
    if v_booking.booking_status <> 'pending_payment' or v_booking.hold_expires_at < now() then
      raise exception 'booking_hold_expired' using errcode = 'BKEXP';
    end if;
    if v_booking.razorpay_order_id is null
       and (v_booking.provider_creation_status = 'failed' or v_booking.provider_creation_started_at < now() - interval '2 minutes') then
      update public.event_bookings b set provider_creation_status = 'creating', provider_creation_started_at = now()
       where b.id = v_booking.id returning * into v_booking;
      v_should_create := true;
    end if;
  else
    -- The row lock serialises concurrent buyers for this event.
    select e.* into v_event from public.creator_events e where e.id = p_event_id for update;
    if not found or v_event.status <> 'published' or not public.creator_is_pro(v_event.creator_id)
       or not exists (
         select 1 from public.creator_storefronts s
          where s.id = v_event.storefront_id and s.status = 'published' and s.deleted_at is null
       ) then
      raise exception 'event_not_available' using errcode = 'P0002';
    end if;
    if now() >= v_event.registration_closes_at or now() >= v_event.starts_at then
      raise exception 'registration_closed' using errcode = 'BKCLS';
    end if;
    perform public.expire_stale_booking_holds(v_event.creator_id);
    if exists (
      select 1 from public.event_bookings b
       where b.event_id = v_event.id and b.customer_email = v_email
         and b.booking_status in ('confirmed', 'completed')
    ) then
      raise exception 'already_booked' using errcode = 'BKDUP';
    end if;
    select count(*) into v_taken
      from public.event_bookings b
     where b.event_id = v_event.id
       and (b.booking_status in ('confirmed', 'completed')
            or (b.booking_status = 'pending_payment' and b.hold_expires_at > now()));
    if v_taken >= v_event.capacity then
      raise exception 'event_sold_out' using errcode = 'BKFUL';
    end if;
    v_connection := public.creator_payment_connection_snapshot(v_event.creator_id, p_environment);
    if v_connection is null then
      raise exception 'razorpay_connection_unavailable' using errcode = 'P0002';
    end if;

    insert into public.event_bookings (
      creator_id, storefront_id, booking_type, event_id, environment, customer_name, customer_email,
      starts_at, ends_at, blocked_until, timezone, hold_expires_at, amount_paise,
      checkout_token_hash, access_token_hash, application_key, application_id, razorpay_account_id,
      creator_plan_key, platform_commission_rate, platform_commission_amount_paise
    )
    values (
      v_event.creator_id, v_event.storefront_id, 'event', v_event.id, p_environment, v_name, v_email,
      v_event.starts_at, v_event.starts_at + make_interval(mins => v_event.duration_minutes),
      v_event.starts_at + make_interval(mins => v_event.duration_minutes), v_event.timezone,
      now() + interval '15 minutes', v_event.ticket_price_paise,
      p_checkout_token_hash, p_access_token_hash,
      v_connection ->> 'application_key', v_connection ->> 'application_id', v_connection ->> 'razorpay_account_id',
      v_connection ->> 'plan_key', (v_connection ->> 'commission_rate')::numeric,
      round(v_event.ticket_price_paise * (v_connection ->> 'commission_rate')::numeric / 100)::integer
    )
    returning * into v_booking;
    perform public.log_booking_activity(v_booking.id, 'customer', 'held');
    v_should_create := true;
  end if;

  return jsonb_build_object(
    'booking_id', v_booking.id,
    'booking_reference', v_booking.booking_reference,
    'creator_id', v_booking.creator_id,
    'amount_paise', v_booking.amount_paise,
    'currency', v_booking.currency,
    'razorpay_order_id', v_booking.razorpay_order_id,
    'should_create_provider_order', v_should_create,
    'hold_expires_at', v_booking.hold_expires_at,
    'title', (select e.title from public.creator_events e where e.id = v_booking.event_id),
    'storefront_name', (select s.store_name from public.creator_storefronts s where s.id = v_booking.storefront_id)
  );
end;
$$;

create or replace function public.hold_service_slot(
  p_service_id uuid,
  p_starts_at timestamptz,
  p_customer_name text,
  p_customer_email text,
  p_checkout_token_hash text,
  p_access_token_hash text,
  p_environment text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_service public.creator_services%rowtype;
  v_booking public.event_bookings%rowtype;
  v_connection jsonb;
  v_name text := nullif(left(regexp_replace(btrim(coalesce(p_customer_name, '')), '\s+', ' ', 'g'), 120), '');
  v_email text := lower(btrim(coalesce(p_customer_email, '')));
  v_should_create boolean := false;
begin
  if p_environment not in ('test', 'live') or p_checkout_token_hash !~ '^[0-9a-f]{64}$'
     or p_access_token_hash !~ '^[0-9a-f]{64}$' or v_name is null or p_starts_at is null
     or v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or char_length(v_email) > 254 then
    raise exception 'invalid_booking_request' using errcode = '22023';
  end if;

  select b.* into v_booking from public.event_bookings b where b.checkout_token_hash = p_checkout_token_hash for update;
  if found then
    if v_booking.service_id is distinct from p_service_id or v_booking.starts_at <> p_starts_at then
      raise exception 'booking_checkout_conflict' using errcode = '22023';
    end if;
    if v_booking.payment_status = 'paid' then
      raise exception 'booking_already_paid' using errcode = '22023';
    end if;
    if v_booking.booking_status <> 'pending_payment' or v_booking.hold_expires_at < now() then
      raise exception 'booking_hold_expired' using errcode = 'BKEXP';
    end if;
    if v_booking.razorpay_order_id is null
       and (v_booking.provider_creation_status = 'failed' or v_booking.provider_creation_started_at < now() - interval '2 minutes') then
      update public.event_bookings b set provider_creation_status = 'creating', provider_creation_started_at = now()
       where b.id = v_booking.id returning * into v_booking;
      v_should_create := true;
    end if;
  else
    select s.* into v_service from public.creator_services s where s.id = p_service_id;
    if not found or v_service.status <> 'published' or not public.creator_is_pro(v_service.creator_id)
       or not exists (
         select 1 from public.creator_storefronts st
          where st.id = v_service.storefront_id and st.status = 'published' and st.deleted_at is null
       ) then
      raise exception 'service_not_available' using errcode = 'P0002';
    end if;
    if not public.service_slot_is_bookable(v_service, p_starts_at) then
      raise exception 'slot_unavailable' using errcode = 'BKSLT';
    end if;
    -- The creator's own published events also block one-to-one time.
    if exists (
      select 1 from public.creator_events e
       where e.creator_id = v_service.creator_id and e.status = 'published'
         and tstzrange(e.starts_at, e.starts_at + make_interval(mins => e.duration_minutes), '[)')
             && tstzrange(p_starts_at, p_starts_at + make_interval(mins => v_service.duration_minutes + v_service.buffer_minutes), '[)')
    ) then
      raise exception 'slot_unavailable' using errcode = 'BKSLT';
    end if;
    v_connection := public.creator_payment_connection_snapshot(v_service.creator_id, p_environment);
    if v_connection is null then
      raise exception 'razorpay_connection_unavailable' using errcode = 'P0002';
    end if;
    perform public.expire_stale_booking_holds(v_service.creator_id);

    begin
      insert into public.event_bookings (
        creator_id, storefront_id, booking_type, service_id, environment, customer_name, customer_email,
        starts_at, ends_at, blocked_until, timezone, hold_expires_at, amount_paise,
        checkout_token_hash, access_token_hash, application_key, application_id, razorpay_account_id,
        creator_plan_key, platform_commission_rate, platform_commission_amount_paise
      )
      values (
        v_service.creator_id, v_service.storefront_id, 'service', v_service.id, p_environment, v_name, v_email,
        p_starts_at, p_starts_at + make_interval(mins => v_service.duration_minutes),
        p_starts_at + make_interval(mins => v_service.duration_minutes + v_service.buffer_minutes),
        v_service.timezone, now() + interval '15 minutes', v_service.price_paise,
        p_checkout_token_hash, p_access_token_hash,
        v_connection ->> 'application_key', v_connection ->> 'application_id', v_connection ->> 'razorpay_account_id',
        v_connection ->> 'plan_key', (v_connection ->> 'commission_rate')::numeric,
        round(v_service.price_paise * (v_connection ->> 'commission_rate')::numeric / 100)::integer
      )
      returning * into v_booking;
    exception when exclusion_violation then
      raise exception 'slot_unavailable' using errcode = 'BKSLT';
    end;
    perform public.log_booking_activity(v_booking.id, 'customer', 'held');
    v_should_create := true;
  end if;

  return jsonb_build_object(
    'booking_id', v_booking.id,
    'booking_reference', v_booking.booking_reference,
    'creator_id', v_booking.creator_id,
    'amount_paise', v_booking.amount_paise,
    'currency', v_booking.currency,
    'razorpay_order_id', v_booking.razorpay_order_id,
    'should_create_provider_order', v_should_create,
    'hold_expires_at', v_booking.hold_expires_at,
    'title', (select s.name from public.creator_services s where s.id = v_booking.service_id),
    'storefront_name', (select st.store_name from public.creator_storefronts st where st.id = v_booking.storefront_id)
  );
end;
$$;

create or replace function public.attach_booking_razorpay_order(
  p_booking_id uuid,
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
    update public.event_bookings b set provider_creation_status = 'failed'
     where b.id = p_booking_id and b.razorpay_order_id is null;
    return found;
  end if;
  if p_razorpay_order_id !~ '^order_[A-Za-z0-9]+$' then
    raise exception 'invalid_razorpay_order' using errcode = '22023';
  end if;
  update public.event_bookings b
     set razorpay_order_id = p_razorpay_order_id, provider_creation_status = 'created'
   where b.id = p_booking_id and b.razorpay_order_id is null;
  return found;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Verified payment → confirmed booking. The caller verified the capture with Razorpay.
-- ---------------------------------------------------------------------------

create or replace function public.record_booking_payment(
  p_booking_id uuid,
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
  v_booking public.event_bookings%rowtype;
  v_event public.creator_events%rowtype;
  v_service public.creator_services%rowtype;
  v_taken integer;
  v_can_confirm boolean := true;
  v_reason text;
begin
  select b.* into v_booking from public.event_bookings b
   where b.id = p_booking_id and b.environment = p_environment for update;
  if not found or v_booking.razorpay_order_id is distinct from p_razorpay_order_id then
    raise exception 'booking_not_found' using errcode = 'P0002';
  end if;
  if p_payment_id !~ '^pay_[A-Za-z0-9]+$' or p_amount_paise <> v_booking.amount_paise or p_currency <> v_booking.currency then
    raise exception 'booking_payment_mismatch' using errcode = '22023';
  end if;
  if v_booking.payment_status = 'paid' then
    if v_booking.razorpay_payment_id <> p_payment_id then
      raise exception 'booking_payment_mismatch' using errcode = '22023';
    end if;
    return jsonb_build_object('result', 'already_recorded', 'status', v_booking.booking_status,
      'meeting_setup_status', v_booking.meeting_setup_status);
  end if;

  -- A payment that arrives after its hold expired is only confirmed if the place is still free.
  if v_booking.booking_status = 'expired' or v_booking.hold_expires_at < now() then
    if v_booking.booking_type = 'event' then
      select e.* into v_event from public.creator_events e where e.id = v_booking.event_id for update;
      select count(*) into v_taken from public.event_bookings b
       where b.event_id = v_booking.event_id and b.id <> v_booking.id
         and (b.booking_status in ('confirmed', 'completed')
              or (b.booking_status = 'pending_payment' and b.hold_expires_at > now()));
      if v_event.status <> 'published' or v_taken >= v_event.capacity or now() >= v_event.starts_at then
        v_can_confirm := false;
        v_reason := 'The event was full or no longer open when the payment arrived.';
      end if;
    end if;
  end if;
  if v_booking.booking_status = 'cancelled' then
    v_can_confirm := false;
    v_reason := coalesce(v_booking.cancellation_reason, 'The booking was cancelled before the payment arrived.');
  end if;

  if v_can_confirm then
    if v_booking.booking_type = 'service' then
      select s.* into v_service from public.creator_services s where s.id = v_booking.service_id;
    end if;
    begin
      update public.event_bookings b
         set payment_status = 'paid',
             razorpay_payment_id = p_payment_id,
             paid_at = now(),
             booking_status = 'confirmed',
             confirmed_at = now(),
             hold_expires_at = null,
             meeting_setup_status = case
               when b.booking_type = 'service' and v_service.format = 'online' then 'pending'
               else 'not_required'
             end
       where b.id = v_booking.id
       returning * into v_booking;
    exception when exclusion_violation then
      v_can_confirm := false;
      v_reason := 'The time slot was booked by someone else before the payment arrived.';
    end;
  end if;

  if not v_can_confirm then
    update public.event_bookings b
       set payment_status = 'paid', razorpay_payment_id = p_payment_id, paid_at = now(),
           booking_status = 'cancelled', cancelled_at = now(), cancelled_by = 'system',
           cancellation_reason = v_reason, refund_status = 'required', hold_expires_at = null
     where b.id = v_booking.id
     returning * into v_booking;
    perform public.log_booking_activity(v_booking.id, 'system', 'payment_after_hold_refund_required', jsonb_build_object('reason', v_reason));
    perform public.queue_booking_notification(v_booking.id, 'cancellation_customer');
    perform public.queue_booking_notification(v_booking.id, 'refund_required_creator');
    return jsonb_build_object('result', 'refund_required', 'status', 'cancelled', 'meeting_setup_status', 'not_required');
  end if;

  perform public.log_booking_activity(v_booking.id, 'system', 'confirmed', jsonb_build_object('payment_id', p_payment_id));
  perform public.queue_booking_notification(v_booking.id, 'confirmation_customer');
  perform public.queue_booking_notification(v_booking.id, 'confirmation_creator');
  return jsonb_build_object('result', 'confirmed', 'status', 'confirmed', 'meeting_setup_status', v_booking.meeting_setup_status);
end;
$$;

create or replace function public.find_booking_by_razorpay_order(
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
    'booking_id', b.id,
    'amount_paise', b.amount_paise,
    'currency', b.currency,
    'razorpay_account_id', b.razorpay_account_id,
    'payment_status', b.payment_status
  )
    from public.event_bookings b
   where b.creator_id = p_creator_id and b.environment = p_environment and b.razorpay_order_id = p_razorpay_order_id;
$$;

-- Meeting setup (Google Meet) results, written by the app after calling Google.
create or replace function public.set_booking_meeting(
  p_booking_id uuid,
  p_status text,
  p_google_event_id text,
  p_meet_url text,
  p_error text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous text;
begin
  if p_status not in ('pending', 'ready', 'failed', 'not_required') then
    raise exception 'invalid_meeting_status' using errcode = '22023';
  end if;
  select b.meeting_setup_status into v_previous from public.event_bookings b where b.id = p_booking_id for update;
  if not found then return false; end if;
  update public.event_bookings b
     set meeting_setup_status = p_status,
         google_calendar_event_id = coalesce(p_google_event_id, b.google_calendar_event_id),
         google_meet_url = case when p_status = 'ready' then coalesce(p_meet_url, b.google_meet_url) else b.google_meet_url end,
         meeting_setup_error = case when p_status = 'failed' then left(p_error, 200) else null end,
         meeting_setup_attempts = case when p_status in ('ready', 'failed') then b.meeting_setup_attempts + 1 else b.meeting_setup_attempts end
   where b.id = p_booking_id;
  if p_status = 'ready' and v_previous is distinct from 'ready' then
    perform public.log_booking_activity(p_booking_id, 'system', 'meeting_ready');
    -- The customer already received a confirmation without the link: send it again with the link.
    if exists (
      select 1 from public.event_booking_notifications n
       where n.booking_id = p_booking_id and n.kind = 'confirmation_customer' and n.status = 'sent'
    ) then
      perform public.queue_booking_notification(p_booking_id, 'confirmation_customer');
    end if;
  elsif p_status = 'failed' and v_previous is distinct from 'failed' then
    perform public.log_booking_activity(p_booking_id, 'system', 'meeting_failed', jsonb_build_object('error', left(p_error, 200)));
    perform public.queue_booking_notification(p_booking_id, 'meeting_failed_creator');
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Cancellation, rescheduling, completion.
-- ---------------------------------------------------------------------------

create or replace function public.cancel_event_booking(
  p_booking_id uuid,
  p_actor text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking public.event_bookings%rowtype;
  v_cutoff integer;
begin
  if p_actor not in ('customer', 'creator') then
    raise exception 'invalid_actor' using errcode = '22023';
  end if;
  select b.* into v_booking from public.event_bookings b where b.id = p_booking_id for update;
  if not found then raise exception 'booking_not_found' using errcode = 'P0002'; end if;
  if v_booking.booking_status <> 'confirmed' then
    raise exception 'booking_not_cancellable' using errcode = 'BKNCN';
  end if;
  if p_actor = 'customer' then
    select coalesce(e.cancellation_cutoff_hours, s.cancellation_cutoff_hours) into v_cutoff
      from public.event_bookings b
      left join public.creator_events e on e.id = b.event_id
      left join public.creator_services s on s.id = b.service_id
     where b.id = v_booking.id;
    if now() > v_booking.starts_at - make_interval(hours => v_cutoff) then
      raise exception 'cancellation_window_closed' using errcode = 'BKCUT';
    end if;
  end if;

  update public.event_bookings b
     set booking_status = 'cancelled', cancelled_at = now(), cancelled_by = p_actor,
         cancellation_reason = nullif(left(btrim(coalesce(p_reason, '')), 500), ''),
         -- Refunds follow the published policy and are issued by the creator in Razorpay.
         refund_status = case when b.payment_status = 'paid' then 'required' else 'none' end
   where b.id = v_booking.id
   returning * into v_booking;
  perform public.log_booking_activity(v_booking.id, p_actor, 'cancelled', jsonb_build_object('reason', v_booking.cancellation_reason));
  perform public.queue_booking_notification(v_booking.id, 'cancellation_customer');
  perform public.queue_booking_notification(v_booking.id, 'cancellation_creator');
  return jsonb_build_object(
    'status', 'cancelled',
    'google_calendar_event_id', v_booking.google_calendar_event_id,
    'creator_id', v_booking.creator_id
  );
end;
$$;

create or replace function public.reschedule_service_booking(
  p_booking_id uuid,
  p_actor text,
  p_new_starts_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking public.event_bookings%rowtype;
  v_service public.creator_services%rowtype;
  v_previous timestamptz;
begin
  if p_actor not in ('customer', 'creator') then
    raise exception 'invalid_actor' using errcode = '22023';
  end if;
  select b.* into v_booking from public.event_bookings b where b.id = p_booking_id for update;
  if not found or v_booking.booking_type <> 'service' then raise exception 'booking_not_found' using errcode = 'P0002'; end if;
  if v_booking.booking_status <> 'confirmed' then
    raise exception 'booking_not_reschedulable' using errcode = 'BKNCN';
  end if;
  select s.* into v_service from public.creator_services s where s.id = v_booking.service_id;
  if p_actor = 'customer' then
    if now() > v_booking.starts_at - make_interval(hours => v_service.cancellation_cutoff_hours) then
      raise exception 'cancellation_window_closed' using errcode = 'BKCUT';
    end if;
    if v_booking.reschedule_count >= 3 then
      raise exception 'reschedule_limit' using errcode = 'BKLIM';
    end if;
  end if;
  if not public.service_slot_is_bookable(v_service, p_new_starts_at) or exists (
    select 1 from public.creator_events e
     where e.creator_id = v_service.creator_id and e.status = 'published'
       and tstzrange(e.starts_at, e.starts_at + make_interval(mins => e.duration_minutes), '[)')
           && tstzrange(p_new_starts_at, p_new_starts_at + make_interval(mins => v_service.duration_minutes + v_service.buffer_minutes), '[)')
  ) then
    raise exception 'slot_unavailable' using errcode = 'BKSLT';
  end if;
  perform public.expire_stale_booking_holds(v_booking.creator_id);
  v_previous := v_booking.starts_at;
  begin
    update public.event_bookings b
       set starts_at = p_new_starts_at,
           ends_at = p_new_starts_at + make_interval(mins => v_service.duration_minutes),
           blocked_until = p_new_starts_at + make_interval(mins => v_service.duration_minutes + v_service.buffer_minutes),
           reschedule_count = b.reschedule_count + 1
     where b.id = v_booking.id
     returning * into v_booking;
  exception when exclusion_violation then
    raise exception 'slot_unavailable' using errcode = 'BKSLT';
  end;
  perform public.log_booking_activity(v_booking.id, p_actor, 'rescheduled',
    jsonb_build_object('from', v_previous, 'to', p_new_starts_at));
  perform public.queue_booking_notification(v_booking.id, 'reschedule_customer');
  perform public.queue_booking_notification(v_booking.id, 'reschedule_creator');
  return jsonb_build_object(
    'status', 'confirmed',
    'starts_at', v_booking.starts_at,
    'ends_at', v_booking.ends_at,
    'google_calendar_event_id', v_booking.google_calendar_event_id,
    'creator_id', v_booking.creator_id
  );
end;
$$;

create or replace function public.complete_past_bookings()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  with done as (
    update public.event_bookings b
       set booking_status = 'completed', completed_at = now()
     where b.booking_status = 'confirmed' and b.ends_at < now()
     returning b.id
  ), logged as (
    insert into public.event_booking_activity (booking_id, creator_id, actor, activity_type)
    select d.id, b.creator_id, 'system', 'completed' from done d join public.event_bookings b on b.id = d.id
    returning 1
  )
  select count(*) into v_count from logged;
  return v_count;
end;
$$;

-- Customer self-service: lookup by booking reference and the private token from their email.
create or replace function public.get_booking_for_customer(p_reference text, p_access_token_hash text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'booking_id', b.id,
    'booking_reference', b.booking_reference,
    'booking_type', b.booking_type,
    'booking_status', b.booking_status,
    'refund_status', b.refund_status,
    'customer_name', b.customer_name,
    'starts_at', b.starts_at,
    'ends_at', b.ends_at,
    'timezone', b.timezone,
    'amount_paise', b.amount_paise,
    'title', coalesce(e.title, s.name),
    'format', coalesce(e.format, s.format),
    'venue', case when coalesce(e.format, s.format) = 'in_person' then coalesce(nullif(concat_ws(', ', e.venue_name, e.venue_address), ''), s.location) end,
    'meeting_url', case when b.booking_status = 'confirmed' then coalesce(b.google_meet_url, e.online_location, s.online_location) end,
    'meeting_setup_status', b.meeting_setup_status,
    'cancellation_policy', coalesce(e.cancellation_policy, s.cancellation_policy),
    'cancellation_cutoff_hours', coalesce(e.cancellation_cutoff_hours, s.cancellation_cutoff_hours),
    'service_id', b.service_id,
    'reschedule_count', b.reschedule_count,
    'storefront_name', st.store_name,
    'storefront_username', st.username
  )
    from public.event_bookings b
    join public.creator_storefronts st on st.id = b.storefront_id
    left join public.creator_events e on e.id = b.event_id
    left join public.creator_services s on s.id = b.service_id
   where b.booking_reference = upper(btrim(p_reference))
     and b.access_token_hash = p_access_token_hash;
$$;

-- ---------------------------------------------------------------------------
-- 9. Notifications outbox.
-- ---------------------------------------------------------------------------

create or replace function public.claim_booking_notifications(p_batch_size integer default 10)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  with candidates as (
    select n.id
      from public.event_booking_notifications n
      join public.event_bookings b on b.id = n.booking_id
     where (n.status = 'pending'
            or (n.status = 'failed' and n.attempts < 5)
            or (n.status = 'processing' and n.locked_until < now()))
       -- Customer confirmations wait (up to 10 minutes) for the Meet link to be ready.
       and (n.kind <> 'confirmation_customer' or b.meeting_setup_status <> 'pending' or n.created_at < now() - interval '10 minutes')
     order by n.created_at
     for update of n skip locked
     limit least(greatest(coalesce(p_batch_size, 10), 1), 25)
  ),
  claimed as (
    update public.event_booking_notifications n
       set status = 'processing', attempts = n.attempts + 1, locked_until = now() + interval '60 seconds'
      from candidates c
     where n.id = c.id
     returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'notification_id', c.id,
    'kind', c.kind,
    'generation', c.generation,
    'booking_id', b.id,
    'booking_reference', b.booking_reference,
    'checkout_token_hash', b.checkout_token_hash,
    'booking_type', b.booking_type,
    'booking_status', b.booking_status,
    'refund_status', b.refund_status,
    'customer_name', b.customer_name,
    'customer_email', b.customer_email,
    'creator_email', creator.email,
    'starts_at', b.starts_at,
    'ends_at', b.ends_at,
    'timezone', b.timezone,
    'amount_paise', b.amount_paise,
    'title', coalesce(e.title, s.name),
    'format', coalesce(e.format, s.format),
    'venue', case when coalesce(e.format, s.format) = 'in_person' then coalesce(nullif(concat_ws(', ', e.venue_name, e.venue_address), ''), s.location) end,
    'meeting_url', case when b.booking_status = 'confirmed' then coalesce(b.google_meet_url, e.online_location, s.online_location) end,
    'meeting_setup_status', b.meeting_setup_status,
    'cancellation_policy', coalesce(e.cancellation_policy, s.cancellation_policy),
    'cancellation_reason', b.cancellation_reason,
    'storefront_name', st.store_name,
    'storefront_username', st.username,
    'contact_email', nullif(st.customization ->> 'publicEmail', '')
  )), '[]'::jsonb)
    from claimed c
    join public.event_bookings b on b.id = c.booking_id
    join public.creator_storefronts st on st.id = b.storefront_id
    join auth.users creator on creator.id = b.creator_id
    left join public.creator_events e on e.id = b.event_id
    left join public.creator_services s on s.id = b.service_id;
$$;

create or replace function public.finish_booking_notification(p_notification_id uuid, p_sent boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.event_booking_notifications n
     set status = case when p_sent then 'sent' else 'failed' end,
         sent_at = case when p_sent then now() else null end,
         locked_until = null
   where n.id = p_notification_id and n.status = 'processing';
  return found;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Public storefront reads (no private links, no customer data).
-- ---------------------------------------------------------------------------

create or replace function public.get_storefront_events(p_username text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with store as (
    select s.* from public.creator_storefronts s
     where s.username = lower(btrim(p_username)) and s.status = 'published' and s.deleted_at is null
       and public.creator_is_pro(s.user_id)
  )
  select jsonb_build_object(
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id, 'event_type', e.event_type, 'title', e.title, 'cover_image_path', e.cover_image_path,
               'starts_at', e.starts_at, 'duration_minutes', e.duration_minutes, 'timezone', e.timezone,
               'format', e.format, 'venue_name', case when e.format = 'in_person' then e.venue_name end,
               'ticket_price_paise', e.ticket_price_paise,
               'sold_out', (
                 select count(*) from public.event_bookings b
                  where b.event_id = e.id and (b.booking_status in ('confirmed', 'completed')
                        or (b.booking_status = 'pending_payment' and b.hold_expires_at > now()))
               ) >= e.capacity
             ) order by e.starts_at)
        from public.creator_events e, store
       where e.storefront_id = store.id and e.status = 'published' and e.starts_at > now()
    ), '[]'::jsonb),
    'services', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id, 'name', s.name, 'description', left(s.description, 300),
               'duration_minutes', s.duration_minutes, 'price_paise', s.price_paise, 'format', s.format
             ) order by s.created_at)
        from public.creator_services s, store
       where s.storefront_id = store.id and s.status = 'published'
    ), '[]'::jsonb)
  )
    from store;
$$;

create or replace function public.get_public_event(p_username text, p_event_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', e.id, 'event_type', e.event_type, 'title', e.title, 'description', e.description,
    'cover_image_path', e.cover_image_path, 'starts_at', e.starts_at, 'duration_minutes', e.duration_minutes,
    'timezone', e.timezone, 'format', e.format,
    'venue_name', case when e.format = 'in_person' then e.venue_name end,
    'venue_address', case when e.format = 'in_person' then e.venue_address end,
    'ticket_price_paise', e.ticket_price_paise, 'capacity', e.capacity,
    'seats_left', greatest(e.capacity - (
      select count(*) from public.event_bookings b
       where b.event_id = e.id and (b.booking_status in ('confirmed', 'completed')
             or (b.booking_status = 'pending_payment' and b.hold_expires_at > now()))
    ), 0),
    'registration_closes_at', e.registration_closes_at,
    'registration_open', now() < e.registration_closes_at and now() < e.starts_at,
    'cancellation_policy', e.cancellation_policy, 'cancellation_cutoff_hours', e.cancellation_cutoff_hours,
    'storefront_name', s.store_name, 'storefront_username', s.username
  )
    from public.creator_events e
    join public.creator_storefronts s on s.id = e.storefront_id
   where e.id = p_event_id and s.username = lower(btrim(p_username))
     and e.status = 'published' and s.status = 'published' and s.deleted_at is null
     and public.creator_is_pro(e.creator_id);
$$;

create or replace function public.get_public_service(p_username text, p_service_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', sv.id, 'name', sv.name, 'description', sv.description, 'duration_minutes', sv.duration_minutes,
    'price_paise', sv.price_paise, 'format', sv.format, 'timezone', sv.timezone,
    'min_notice_minutes', sv.min_notice_minutes, 'max_advance_days', sv.max_advance_days,
    'cancellation_policy', sv.cancellation_policy, 'cancellation_cutoff_hours', sv.cancellation_cutoff_hours,
    'storefront_name', st.store_name, 'storefront_username', st.username
  )
    from public.creator_services sv
    join public.creator_storefronts st on st.id = sv.storefront_id
   where sv.id = p_service_id and st.username = lower(btrim(p_username))
     and sv.status = 'published' and st.status = 'published' and st.deleted_at is null
     and public.creator_is_pro(sv.creator_id);
$$;

-- Inputs for slot calculation (rules + internally busy time). Service role only: the app merges in
-- Google Calendar busy times before showing slots.
create or replace function public.get_service_availability_inputs(
  p_service_id uuid,
  p_from timestamptz,
  p_to timestamptz
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'service', jsonb_build_object(
      'id', sv.id, 'creator_id', sv.creator_id, 'duration_minutes', sv.duration_minutes,
      'buffer_minutes', sv.buffer_minutes, 'timezone', sv.timezone,
      'min_notice_minutes', sv.min_notice_minutes, 'max_advance_days', sv.max_advance_days,
      'status', sv.status, 'creator_is_pro', public.creator_is_pro(sv.creator_id)
    ),
    'rules', coalesce((
      select jsonb_agg(jsonb_build_object('weekday', r.weekday, 'start_minute', r.start_minute, 'end_minute', r.end_minute)
                       order by r.weekday, r.start_minute)
        from public.creator_service_availability r where r.service_id = sv.id
    ), '[]'::jsonb),
    'busy', coalesce((
      select jsonb_agg(jsonb_build_object('start', busy.starts_at, 'end', busy.ends_at))
        from (
          select b.starts_at, b.blocked_until as ends_at
            from public.event_bookings b
           where b.creator_id = sv.creator_id and b.booking_type = 'service'
             and (b.booking_status = 'confirmed' or (b.booking_status = 'pending_payment' and b.hold_expires_at > now()))
             and b.blocked_until > p_from and b.starts_at < p_to
          union all
          select e.starts_at, e.starts_at + make_interval(mins => e.duration_minutes)
            from public.creator_events e
           where e.creator_id = sv.creator_id and e.status = 'published'
             and e.starts_at + make_interval(mins => e.duration_minutes) > p_from and e.starts_at < p_to
        ) busy
    ), '[]'::jsonb)
  )
    from public.creator_services sv
   where sv.id = p_service_id;
$$;

-- ---------------------------------------------------------------------------
-- 11. Creator dashboard (signed-in creator, own data only).
-- ---------------------------------------------------------------------------

create or replace function public.save_my_event(p_event jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_store public.creator_storefronts%rowtype;
  v_id uuid := nullif(p_event ->> 'id', '')::uuid;
  v_existing public.creator_events%rowtype;
  v_status text := coalesce(p_event ->> 'status', 'draft');
  v_format text := p_event ->> 'format';
  v_cover text := nullif(p_event ->> 'cover_image_path', '');
begin
  if v_user is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if not public.creator_is_pro(v_user) then raise exception 'pro_required' using errcode = 'PRORQ'; end if;
  select s.* into v_store from public.creator_storefronts s where s.user_id = v_user and s.deleted_at is null;
  if not found then raise exception 'storefront_required' using errcode = 'P0002'; end if;
  if v_status not in ('draft', 'published') or not public.is_valid_timezone(p_event ->> 'timezone') then
    raise exception 'invalid_event' using errcode = '22023';
  end if;
  if v_cover is not null and not exists (
    select 1 from public.storefront_assets a where a.path = v_cover and a.storefront_id = v_store.id
  ) then
    raise exception 'invalid_event_cover' using errcode = '22023';
  end if;
  if v_status = 'published' and (p_event ->> 'starts_at')::timestamptz <= now() then
    raise exception 'event_in_past' using errcode = '22023';
  end if;

  if v_id is not null then
    select e.* into v_existing from public.creator_events e where e.id = v_id and e.creator_id = v_user for update;
    if not found then raise exception 'event_not_found' using errcode = 'P0002'; end if;
    if v_existing.status = 'cancelled' then raise exception 'event_cancelled' using errcode = '22023'; end if;
    -- Paid attendees keep the time and price they bought.
    if exists (select 1 from public.event_bookings b where b.event_id = v_id and b.payment_status = 'paid')
       and ((p_event ->> 'starts_at')::timestamptz <> v_existing.starts_at
            or (p_event ->> 'ticket_price_paise')::integer <> v_existing.ticket_price_paise
            or (p_event ->> 'capacity')::integer < (select count(*) from public.event_bookings b
                 where b.event_id = v_id and b.booking_status in ('confirmed', 'completed'))) then
      raise exception 'event_has_bookings' using errcode = 'EVBKD';
    end if;
    update public.creator_events e
       set event_type = p_event ->> 'event_type',
           title = btrim(p_event ->> 'title'),
           description = coalesce(p_event ->> 'description', ''),
           cover_image_path = v_cover,
           starts_at = (p_event ->> 'starts_at')::timestamptz,
           duration_minutes = (p_event ->> 'duration_minutes')::integer,
           timezone = p_event ->> 'timezone',
           format = v_format,
           venue_name = nullif(btrim(coalesce(p_event ->> 'venue_name', '')), ''),
           venue_address = nullif(btrim(coalesce(p_event ->> 'venue_address', '')), ''),
           online_location = nullif(btrim(coalesce(p_event ->> 'online_location', '')), ''),
           ticket_price_paise = (p_event ->> 'ticket_price_paise')::integer,
           capacity = (p_event ->> 'capacity')::integer,
           registration_closes_at = (p_event ->> 'registration_closes_at')::timestamptz,
           cancellation_policy = coalesce(p_event ->> 'cancellation_policy', ''),
           cancellation_cutoff_hours = coalesce((p_event ->> 'cancellation_cutoff_hours')::integer, 24),
           status = v_status,
           published_at = case when v_status = 'published' then coalesce(e.published_at, now()) else e.published_at end
     where e.id = v_id;
  else
    insert into public.creator_events (
      creator_id, storefront_id, event_type, title, description, cover_image_path, starts_at, duration_minutes,
      timezone, format, venue_name, venue_address, online_location, ticket_price_paise, capacity,
      registration_closes_at, cancellation_policy, cancellation_cutoff_hours, status, published_at
    )
    values (
      v_user, v_store.id, p_event ->> 'event_type', btrim(p_event ->> 'title'), coalesce(p_event ->> 'description', ''),
      v_cover, (p_event ->> 'starts_at')::timestamptz, (p_event ->> 'duration_minutes')::integer,
      p_event ->> 'timezone', v_format,
      nullif(btrim(coalesce(p_event ->> 'venue_name', '')), ''), nullif(btrim(coalesce(p_event ->> 'venue_address', '')), ''),
      nullif(btrim(coalesce(p_event ->> 'online_location', '')), ''),
      (p_event ->> 'ticket_price_paise')::integer, (p_event ->> 'capacity')::integer,
      (p_event ->> 'registration_closes_at')::timestamptz, coalesce(p_event ->> 'cancellation_policy', ''),
      coalesce((p_event ->> 'cancellation_cutoff_hours')::integer, 24), v_status,
      case when v_status = 'published' then now() end
    )
    returning id into v_id;
  end if;
  if v_cover is not null then
    update public.storefront_assets a set is_referenced = true where a.path = v_cover;
  end if;
  return v_id;
end;
$$;

create or replace function public.cancel_my_event(p_event_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_booking record;
  v_count integer := 0;
begin
  if v_user is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  update public.creator_events e set status = 'cancelled', cancelled_at = now()
   where e.id = p_event_id and e.creator_id = v_user and e.status <> 'cancelled';
  if not found then raise exception 'event_not_found' using errcode = 'P0002'; end if;
  for v_booking in
    select b.id from public.event_bookings b where b.event_id = p_event_id and b.booking_status = 'confirmed'
  loop
    perform public.cancel_event_booking(v_booking.id, 'creator', coalesce(nullif(btrim(p_reason), ''), 'The event was cancelled by the creator.'));
    v_count := v_count + 1;
  end loop;
  update public.event_bookings b set booking_status = 'expired'
   where b.event_id = p_event_id and b.booking_status = 'pending_payment' and b.payment_status = 'created';
  return v_count;
end;
$$;

create or replace function public.save_my_service(p_service jsonb, p_availability jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_store public.creator_storefronts%rowtype;
  v_id uuid := nullif(p_service ->> 'id', '')::uuid;
  v_status text := coalesce(p_service ->> 'status', 'draft');
  v_rule jsonb;
begin
  if v_user is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if not public.creator_is_pro(v_user) then raise exception 'pro_required' using errcode = 'PRORQ'; end if;
  select s.* into v_store from public.creator_storefronts s where s.user_id = v_user and s.deleted_at is null;
  if not found then raise exception 'storefront_required' using errcode = 'P0002'; end if;
  if v_status not in ('draft', 'published', 'archived') or not public.is_valid_timezone(p_service ->> 'timezone')
     or jsonb_typeof(coalesce(p_availability, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_availability, '[]'::jsonb)) > 28 then
    raise exception 'invalid_service' using errcode = '22023';
  end if;
  if v_status = 'published' and jsonb_array_length(coalesce(p_availability, '[]'::jsonb)) = 0 then
    raise exception 'availability_required' using errcode = '22023';
  end if;

  if v_id is not null then
    update public.creator_services s
       set name = btrim(p_service ->> 'name'),
           description = coalesce(p_service ->> 'description', ''),
           duration_minutes = (p_service ->> 'duration_minutes')::integer,
           price_paise = (p_service ->> 'price_paise')::integer,
           format = p_service ->> 'format',
           location = nullif(btrim(coalesce(p_service ->> 'location', '')), ''),
           online_location = nullif(btrim(coalesce(p_service ->> 'online_location', '')), ''),
           timezone = p_service ->> 'timezone',
           buffer_minutes = coalesce((p_service ->> 'buffer_minutes')::integer, 0),
           min_notice_minutes = coalesce((p_service ->> 'min_notice_minutes')::integer, 120),
           max_advance_days = coalesce((p_service ->> 'max_advance_days')::integer, 60),
           cancellation_policy = coalesce(p_service ->> 'cancellation_policy', ''),
           cancellation_cutoff_hours = coalesce((p_service ->> 'cancellation_cutoff_hours')::integer, 24),
           status = v_status
     where s.id = v_id and s.creator_id = v_user;
    if not found then raise exception 'service_not_found' using errcode = 'P0002'; end if;
  else
    insert into public.creator_services (
      creator_id, storefront_id, name, description, duration_minutes, price_paise, format, location,
      online_location, timezone, buffer_minutes, min_notice_minutes, max_advance_days, cancellation_policy,
      cancellation_cutoff_hours, status
    )
    values (
      v_user, v_store.id, btrim(p_service ->> 'name'), coalesce(p_service ->> 'description', ''),
      (p_service ->> 'duration_minutes')::integer, (p_service ->> 'price_paise')::integer, p_service ->> 'format',
      nullif(btrim(coalesce(p_service ->> 'location', '')), ''), nullif(btrim(coalesce(p_service ->> 'online_location', '')), ''),
      p_service ->> 'timezone', coalesce((p_service ->> 'buffer_minutes')::integer, 0),
      coalesce((p_service ->> 'min_notice_minutes')::integer, 120), coalesce((p_service ->> 'max_advance_days')::integer, 60),
      coalesce(p_service ->> 'cancellation_policy', ''), coalesce((p_service ->> 'cancellation_cutoff_hours')::integer, 24), v_status
    )
    returning id into v_id;
  end if;

  -- Changing availability never affects existing bookings.
  delete from public.creator_service_availability r where r.service_id = v_id;
  for v_rule in select value from jsonb_array_elements(coalesce(p_availability, '[]'::jsonb))
  loop
    insert into public.creator_service_availability (service_id, creator_id, weekday, start_minute, end_minute)
    values (v_id, v_user, (v_rule ->> 'weekday')::smallint, (v_rule ->> 'start_minute')::smallint, (v_rule ->> 'end_minute')::smallint);
  end loop;
  return v_id;
end;
$$;

create or replace function public.get_my_events_workspace(p_environment text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'is_pro', public.creator_is_pro((select auth.uid())),
    'events', coalesce((
      select jsonb_agg(to_jsonb(e) || jsonb_build_object(
               'confirmed_count', (select count(*) from public.event_bookings b where b.event_id = e.id and b.environment = p_environment and b.booking_status in ('confirmed', 'completed')),
               'revenue_paise', (select coalesce(sum(b.amount_paise), 0) from public.event_bookings b where b.event_id = e.id and b.environment = p_environment and b.payment_status = 'paid' and b.refund_status <> 'refunded')
             ) order by e.starts_at desc)
        from public.creator_events e where e.creator_id = (select auth.uid())
    ), '[]'::jsonb),
    'services', coalesce((
      select jsonb_agg(to_jsonb(s) || jsonb_build_object(
               'availability', coalesce((select jsonb_agg(jsonb_build_object('weekday', r.weekday, 'start_minute', r.start_minute, 'end_minute', r.end_minute) order by r.weekday, r.start_minute)
                                           from public.creator_service_availability r where r.service_id = s.id), '[]'::jsonb),
               'confirmed_count', (select count(*) from public.event_bookings b where b.service_id = s.id and b.environment = p_environment and b.booking_status in ('confirmed', 'completed'))
             ) order by s.created_at desc)
        from public.creator_services s where s.creator_id = (select auth.uid())
    ), '[]'::jsonb),
    'analytics', (
      select jsonb_build_object(
        'total_bookings', count(*) filter (where b.payment_status = 'paid'),
        'successful_bookings', count(*) filter (where b.booking_status in ('confirmed', 'completed')),
        'completed_bookings', count(*) filter (where b.booking_status = 'completed'),
        'cancelled_bookings', count(*) filter (where b.booking_status = 'cancelled' and b.payment_status = 'paid'),
        'upcoming_bookings', count(*) filter (where b.booking_status = 'confirmed' and b.starts_at > now()),
        'gross_revenue_paise', coalesce(sum(b.amount_paise) filter (where b.payment_status = 'paid'), 0),
        'refunds_due_paise', coalesce(sum(b.amount_paise) filter (where b.refund_status = 'required'), 0),
        'refunded_paise', coalesce(sum(b.amount_paise) filter (where b.refund_status = 'refunded'), 0),
        'commission_paise', coalesce(sum(b.platform_commission_amount_paise) filter (where b.payment_status = 'paid'), 0),
        'upcoming_events', (select count(*) from public.creator_events e where e.creator_id = (select auth.uid()) and e.status = 'published' and e.starts_at > now())
      )
        from public.event_bookings b
       where b.creator_id = (select auth.uid()) and b.environment = p_environment
    )
  )
  where (select auth.uid()) is not null and p_environment in ('test', 'live');
$$;

create or replace function public.get_my_event_bookings(
  p_environment text,
  p_status text default null,
  p_event_id uuid default null,
  p_service_id uuid default null,
  p_upcoming boolean default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with filtered as (
    select b.*, coalesce(e.title, s.name) as title, coalesce(e.format, s.format) as format
      from public.event_bookings b
      left join public.creator_events e on e.id = b.event_id
      left join public.creator_services s on s.id = b.service_id
     where b.creator_id = (select auth.uid())
       and b.environment = p_environment
       and b.payment_status = 'paid'
       and (p_status is null or b.booking_status = p_status or (p_status = 'refund_due' and b.refund_status = 'required'))
       and (p_event_id is null or b.event_id = p_event_id)
       and (p_service_id is null or b.service_id = p_service_id)
       and (p_upcoming is null or (p_upcoming and b.starts_at > now()) or (not p_upcoming and b.starts_at <= now()))
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'bookings', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', f.id, 'booking_reference', f.booking_reference, 'booking_type', f.booking_type,
               'title', f.title, 'format', f.format, 'customer_name', f.customer_name, 'customer_email', f.customer_email,
               'starts_at', f.starts_at, 'ends_at', f.ends_at, 'timezone', f.timezone,
               'booking_status', f.booking_status, 'refund_status', f.refund_status, 'amount_paise', f.amount_paise,
               'meeting_setup_status', f.meeting_setup_status
             ) order by f.starts_at desc)
        from (select * from filtered order by starts_at desc
              limit least(greatest(coalesce(p_limit, 20), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) f
    ), '[]'::jsonb)
  )
  where (select auth.uid()) is not null;
$$;

create or replace function public.get_my_event_booking(p_booking_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select to_jsonb(b) - 'checkout_token_hash' - 'access_token_hash'
         || jsonb_build_object(
              'title', coalesce(e.title, s.name), 'format', coalesce(e.format, s.format),
              'meeting_url', coalesce(b.google_meet_url, e.online_location, s.online_location),
              'venue', case when coalesce(e.format, s.format) = 'in_person' then coalesce(nullif(concat_ws(', ', e.venue_name, e.venue_address), ''), s.location) end,
              'activity', coalesce((select jsonb_agg(jsonb_build_object('actor', a.actor, 'type', a.activity_type, 'details', a.details, 'created_at', a.created_at) order by a.created_at desc)
                                      from public.event_booking_activity a where a.booking_id = b.id), '[]'::jsonb)
            )
    from public.event_bookings b
    left join public.creator_events e on e.id = b.event_id
    left join public.creator_services s on s.id = b.service_id
   where b.id = p_booking_id and b.creator_id = (select auth.uid());
$$;

create or replace function public.mark_my_booking_refunded(p_booking_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.event_bookings b
     set refund_status = 'refunded',
         booking_status = case when b.booking_status = 'cancelled' then 'refunded' else b.booking_status end
   where b.id = p_booking_id and b.creator_id = (select auth.uid()) and b.refund_status = 'required';
  if not found then return false; end if;
  perform public.log_booking_activity(p_booking_id, 'creator', 'refunded');
  return true;
end;
$$;

-- Creator-owned booking ids only (used before service-role cancel/reschedule calls).
create or replace function public.my_booking_exists(p_booking_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.event_bookings b where b.id = p_booking_id and b.creator_id = (select auth.uid()));
$$;

-- ---------------------------------------------------------------------------
-- 12. Grants.
-- ---------------------------------------------------------------------------

revoke all on function public.is_valid_timezone(text) from public;
grant execute on function public.is_valid_timezone(text) to anon, authenticated, service_role;

do $$
declare
  v_name text;
begin
  foreach v_name in array array[
    'public.log_booking_activity(uuid, text, text, jsonb)',
    'public.queue_booking_notification(uuid, text)',
    'public.expire_stale_booking_holds(uuid)',
    'public.service_slot_is_bookable(public.creator_services, timestamptz, timestamptz)',
    'public.hold_event_ticket(uuid, text, text, text, text, text)',
    'public.hold_service_slot(uuid, timestamptz, text, text, text, text, text)',
    'public.attach_booking_razorpay_order(uuid, text, boolean)',
    'public.record_booking_payment(uuid, text, text, text, integer, text)',
    'public.find_booking_by_razorpay_order(uuid, text, text)',
    'public.set_booking_meeting(uuid, text, text, text, text)',
    'public.cancel_event_booking(uuid, text, text)',
    'public.reschedule_service_booking(uuid, text, timestamptz)',
    'public.complete_past_bookings()',
    'public.get_booking_for_customer(text, text)',
    'public.claim_booking_notifications(integer)',
    'public.finish_booking_notification(uuid, boolean)',
    'public.get_service_availability_inputs(uuid, timestamptz, timestamptz)'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_name);
    execute format('grant execute on function %s to service_role', v_name);
  end loop;

  foreach v_name in array array[
    'public.get_storefront_events(text)',
    'public.get_public_event(text, uuid)',
    'public.get_public_service(text, uuid)'
  ]
  loop
    execute format('revoke all on function %s from public', v_name);
    execute format('grant execute on function %s to anon, authenticated, service_role', v_name);
  end loop;

  foreach v_name in array array[
    'public.save_my_event(jsonb)',
    'public.cancel_my_event(uuid, text)',
    'public.save_my_service(jsonb, jsonb)',
    'public.get_my_events_workspace(text)',
    'public.get_my_event_bookings(text, text, uuid, uuid, boolean, integer, integer)',
    'public.get_my_event_booking(uuid)',
    'public.mark_my_booking_refunded(uuid)',
    'public.my_booking_exists(uuid)'
  ]
  loop
    execute format('revoke all on function %s from public, anon', v_name);
    execute format('grant execute on function %s to authenticated', v_name);
  end loop;
end;
$$;
