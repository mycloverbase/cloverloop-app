-- Bundle offers: "Buy X products, get Y% off" tiers per storefront, applied automatically at
-- checkout.
--
--   * Up to 5 tiers per storefront; min_quantity 2–20, discount_percent 1–90. Tiers that need
--     more products must give a bigger discount. One on/off switch per creator (is_active on
--     every tier); switched-off tiers are kept but never shown or applied.
--   * X counts distinct paid products in one cart (the cart allows quantity 1 per product).
--   * Only the best qualifying tier applies; tiers never stack.
--   * The discount comes off the cart subtotal, rounded down to the paisa, and the total never
--     drops below 100 paise (Razorpay's minimum). bundle_offer_for_cart is the only place the
--     discount is calculated; src/lib/cart/bundle-offers.ts mirrors it for display.
--   * Order items keep full prices. The parent order stores the subtotal, the discount and the
--     tier, and amount_paise (what Razorpay charges) = subtotal_paise - bundle_discount_paise.
--     Commission, the Free-plan limit and webhooks already work from amount_paise.

-- ---------------------------------------------------------------------------
-- 1. Tiers.
-- ---------------------------------------------------------------------------

create table public.storefront_bundle_offers (
  id uuid primary key default gen_random_uuid(),
  storefront_id uuid not null references public.creator_storefronts (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  min_quantity smallint not null check (min_quantity between 2 and 20),
  discount_percent smallint not null check (discount_percent between 1 and 90),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint storefront_bundle_offers_storefront_quantity_key unique (storefront_id, min_quantity)
);

create index storefront_bundle_offers_user_idx on public.storefront_bundle_offers (user_id);

create trigger set_storefront_bundle_offers_updated_at before update on public.storefront_bundle_offers
  for each row execute function public.set_creator_storefront_updated_at();

-- Same guard as products: creators must have accepted the Creator Agreement to change tiers.
create trigger require_creator_agreement_on_bundle_offer_changes
  before insert or update or delete on public.storefront_bundle_offers
  for each row execute function public.enforce_creator_agreement_before_creator_changes();

alter table public.storefront_bundle_offers enable row level security;

-- Creators can read their own tiers; every write goes through save_my_bundle_offers.
create policy "Creators can read their own bundle offers"
  on public.storefront_bundle_offers for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.storefront_bundle_offers from public, anon, authenticated;
grant select on public.storefront_bundle_offers to authenticated;
grant all on public.storefront_bundle_offers to service_role;

-- ---------------------------------------------------------------------------
-- 2. Public read: active tiers of published storefronts. Owner rights, like the other
--    published_* views (anon has no access to the underlying tables).
-- ---------------------------------------------------------------------------

create view public.published_storefront_bundle_offers
with (security_barrier = true, security_invoker = false) as
select
  storefront.username,
  offer.min_quantity,
  offer.discount_percent
from public.storefront_bundle_offers offer
join public.creator_storefronts storefront on storefront.id = offer.storefront_id
where offer.is_active
  and storefront.status = 'published'
  and storefront.deleted_at is null;

grant select on public.published_storefront_bundle_offers to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Save (replace) the signed-in creator's tiers.
-- ---------------------------------------------------------------------------

create or replace function public.save_my_bundle_offers(p_tiers jsonb, p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_store public.creator_storefronts%rowtype;
  v_tier jsonb;
  v_quantities smallint[] := '{}';
  v_discounts smallint[] := '{}';
  v_quantity integer;
  v_discount integer;
  v_previous_discount integer := 0;
  v_count integer;
  i integer;
begin
  if v_user is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_tiers is null or jsonb_typeof(p_tiers) <> 'array' or p_enabled is null then
    raise exception 'invalid_bundle_offers' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_tiers);
  if v_count > 5 then
    raise exception 'too_many_bundle_offers' using errcode = '22023';
  end if;

  select s.* into v_store
    from public.creator_storefronts s
   where s.user_id = v_user
   for update;
  if not found then
    raise exception 'storefront_required' using errcode = 'P0002';
  end if;
  if v_store.status = 'deletion_pending' then
    raise exception 'storefront_deletion_pending' using errcode = '22023';
  end if;

  for v_tier in select value from jsonb_array_elements(p_tiers)
  loop
    if jsonb_typeof(v_tier) <> 'object'
       or jsonb_typeof(v_tier -> 'min_quantity') <> 'number'
       or jsonb_typeof(v_tier -> 'discount_percent') <> 'number'
       or (v_tier ->> 'min_quantity') !~ '^\d+$'
       or (v_tier ->> 'discount_percent') !~ '^\d+$' then
      raise exception 'invalid_bundle_offers' using errcode = '22023';
    end if;
    v_quantity := (v_tier ->> 'min_quantity')::integer;
    v_discount := (v_tier ->> 'discount_percent')::integer;
    if v_quantity not between 2 and 20 or v_discount not between 1 and 90 then
      raise exception 'invalid_bundle_offers' using errcode = '22023';
    end if;
    if v_quantity = any(v_quantities) then
      raise exception 'duplicate_bundle_quantity' using errcode = '22023';
    end if;
    v_quantities := v_quantities || v_quantity::smallint;
    v_discounts := v_discounts || v_discount::smallint;
  end loop;

  -- In order of quantity, every tier must give a bigger discount than the one before.
  for i in
    select ordinality::integer
      from unnest(v_quantities) with ordinality
     order by unnest
  loop
    if v_discounts[i] <= v_previous_discount then
      raise exception 'bundle_discount_not_increasing' using errcode = '22023';
    end if;
    v_previous_discount := v_discounts[i];
  end loop;

  delete from public.storefront_bundle_offers b where b.storefront_id = v_store.id;
  insert into public.storefront_bundle_offers (storefront_id, user_id, min_quantity, discount_percent, is_active)
  select v_store.id, v_user, v_quantities[n], v_discounts[n], p_enabled
    from generate_series(1, coalesce(array_length(v_quantities, 1), 0)) as n;

  return jsonb_build_object('count', coalesce(array_length(v_quantities, 1), 0), 'enabled', p_enabled,
                            'username', v_store.username);
end;
$$;

revoke all on function public.save_my_bundle_offers(jsonb, boolean) from public, anon;
grant execute on function public.save_my_bundle_offers(jsonb, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. The one place the discount is calculated. Service role only.
--    discount_paise = greatest(least(floor(subtotal * pct / 100), subtotal - 100), 0)
-- ---------------------------------------------------------------------------

create or replace function public.bundle_offer_for_cart(
  p_storefront_id uuid,
  p_item_count integer,
  p_subtotal_paise integer
)
returns table (min_quantity smallint, discount_percent smallint, discount_paise integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    offer.min_quantity,
    offer.discount_percent,
    greatest(
      least(
        ((p_subtotal_paise::bigint * offer.discount_percent) / 100)::integer,
        p_subtotal_paise - 100
      ),
      0
    ) as discount_paise
  from public.storefront_bundle_offers offer
  where offer.storefront_id = p_storefront_id
    and offer.is_active
    and offer.min_quantity <= p_item_count
    and p_subtotal_paise > 0
  order by offer.min_quantity desc
  limit 1;
$$;

revoke all on function public.bundle_offer_for_cart(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.bundle_offer_for_cart(uuid, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Orders record the discount and the tier.
-- ---------------------------------------------------------------------------

alter table public.razorpay_checkout_orders
  add column if not exists bundle_discount_paise integer not null default 0
    check (bundle_discount_paise >= 0),
  add column if not exists bundle_min_quantity smallint
    check (bundle_min_quantity is null or bundle_min_quantity between 2 and 20),
  add column if not exists bundle_discount_percent smallint
    check (bundle_discount_percent is null or bundle_discount_percent between 1 and 90);

alter table public.razorpay_checkout_orders
  drop constraint if exists razorpay_checkout_orders_subtotal_check,
  add constraint razorpay_checkout_orders_subtotal_check
    check (subtotal_paise > 0 and amount_paise = subtotal_paise - bundle_discount_paise),
  add constraint razorpay_checkout_orders_bundle_check
    check (
      (bundle_min_quantity is null and bundle_discount_percent is null and bundle_discount_paise = 0)
      or (bundle_min_quantity is not null and bundle_discount_percent is not null and bundle_discount_paise > 0)
    );

-- ---------------------------------------------------------------------------
-- 6. Cart checkout applies the best tier. Same inputs; the result gains the subtotal,
--    discount and tier, so the function is dropped and recreated.
-- ---------------------------------------------------------------------------

drop function if exists public.create_razorpay_cart_checkout_order(text, uuid[], text, text, text, text);

create function public.create_razorpay_cart_checkout_order(
  p_storefront_username text,
  p_product_ids uuid[],
  p_customer_email text,
  p_customer_name text,
  p_checkout_token_hash text,
  p_environment text
)
returns table (
  order_id uuid,
  order_number text,
  creator_id uuid,
  storefront_id uuid,
  storefront_name text,
  storefront_username text,
  amount_paise integer,
  currency text,
  razorpay_order_id text,
  should_create_provider_order boolean,
  item_count integer,
  items jsonb,
  subtotal_paise integer,
  bundle_discount_paise integer,
  bundle_min_quantity smallint,
  bundle_discount_percent smallint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_store public.creator_storefronts%rowtype;
  v_order public.razorpay_checkout_orders%rowtype;
  v_should_create boolean := false;
  v_count integer := coalesce(array_length(p_product_ids, 1), 0);
  v_available integer;
  v_total bigint;
  v_unavailable text;
  v_email text := lower(btrim(coalesce(p_customer_email, '')));
  v_username text := lower(btrim(coalesce(p_storefront_username, '')));
  v_name text := nullif(btrim(coalesce(p_customer_name, '')), '');
  v_offer_quantity smallint;
  v_offer_percent smallint;
  v_offer_discount integer;
begin
  if p_environment not in ('test', 'live')
     or p_checkout_token_hash !~ '^[0-9a-f]{64}$'
     or v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or char_length(v_email) > 254
     or char_length(v_username) not between 1 and 80
     or v_name is null
     or char_length(v_name) > 120 then
    raise exception 'invalid_checkout_input' using errcode = '22023';
  end if;
  if v_count < 1 or v_count > 20 or array_position(p_product_ids, null) is not null then
    raise exception 'invalid_cart' using errcode = '22023';
  end if;
  if (select count(distinct cart.product_id) from unnest(p_product_ids) as cart(product_id)) <> v_count then
    raise exception 'cart_duplicate_products' using errcode = '22023';
  end if;

  -- Retrying or reopening the same checkout (same browser checkout token).
  select o.*
    into v_order
    from public.razorpay_checkout_orders o
   where o.checkout_token_hash = p_checkout_token_hash
   for update;

  if found then
    if v_order.environment <> p_environment then
      raise exception 'checkout_environment_mismatch' using errcode = '22023';
    end if;
    if v_order.storefront_username <> v_username
       or v_order.customer_email <> v_email
       or (
         select array_agg(i.product_id order by i.product_id)
           from public.razorpay_checkout_order_items i
          where i.order_id = v_order.id
       ) is distinct from (
         select array_agg(cart.product_id order by cart.product_id)
           from unnest(p_product_ids) as cart(product_id)
       ) then
      raise exception 'checkout_key_conflict' using errcode = '22023';
    end if;
    if v_order.order_status = 'paid' then
      raise exception 'checkout_already_paid' using errcode = '22023';
    end if;
    if v_order.order_status = 'failed' then
      raise exception 'checkout_order_failed' using errcode = '22023';
    end if;
    if exists (
      select 1
        from public.razorpay_checkout_order_items i
        left join public.storefront_products p
          on p.id = i.product_id
         and p.storefront_id = i.storefront_id
         and p.user_id = i.creator_id
         and p.is_active
         and p.deleted_at is null
         and not p.is_free
         and nullif(trim(p.file_path), '') is not null
       where i.order_id = v_order.id
         and (p.id is null or p.price_paise <> i.unit_price_paise)
    ) then
      raise exception 'cart_items_changed' using errcode = 'P0002';
    end if;
    -- The bundle offer may have changed since checkout started (edited or switched off).
    select offer.discount_paise
      into v_offer_discount
      from public.bundle_offer_for_cart(v_order.storefront_id, v_order.item_count, v_order.subtotal_paise) offer;
    if coalesce(nullif(v_offer_discount, 0), 0) <> v_order.bundle_discount_paise then
      raise exception 'cart_items_changed' using errcode = 'P0002';
    end if;
    if not exists (
      select 1
        from public.creator_razorpay_connections connection
       where connection.creator_id = v_order.creator_id
         and connection.environment = p_environment
         and connection.connection_status = 'connected'
         and connection.token_expires_at > now()
         and connection.public_token is not null
         and connection.access_token_encrypted is not null
    ) then
      raise exception 'razorpay_connection_unavailable' using errcode = 'P0002';
    end if;

    if v_order.razorpay_order_id is null and v_order.provider_creation_status = 'failed' then
      update public.razorpay_checkout_orders o
         set provider_creation_status = 'creating',
             provider_creation_started_at = now(),
             updated_at = now()
       where o.id = v_order.id
       returning * into v_order;
      v_should_create := true;
    end if;

    return query
      select v_order.id, v_order.order_number, v_order.creator_id, v_order.storefront_id,
             s.store_name, v_order.storefront_username, v_order.amount_paise, v_order.currency,
             v_order.razorpay_order_id, v_should_create, v_order.item_count,
             public.checkout_order_items_json(v_order.id),
             v_order.subtotal_paise, v_order.bundle_discount_paise,
             v_order.bundle_min_quantity, v_order.bundle_discount_percent
        from public.creator_storefronts s
       where s.id = v_order.storefront_id
         and s.status = 'published'
         and s.deleted_at is null;
    if not found then
      raise exception 'product_not_available' using errcode = 'P0002';
    end if;
    return;
  end if;

  select s.*
    into v_store
    from public.creator_storefronts s
   where s.username = v_username
     and s.status = 'published'
     and s.deleted_at is null;
  if not found then
    raise exception 'product_not_available' using errcode = 'P0002';
  end if;

  select count(*), coalesce(sum(p.price_paise), 0)
    into v_available, v_total
    from public.storefront_products p
   where p.id = any(p_product_ids)
     and p.storefront_id = v_store.id
     and p.user_id = v_store.user_id
     and p.is_active
     and p.deleted_at is null
     and not p.is_free
     and p.price_paise >= 100
     and nullif(trim(p.file_path), '') is not null;

  if v_available <> v_count then
    select string_agg(cart.product_id::text, ',')
      into v_unavailable
      from unnest(p_product_ids) as cart(product_id)
     where not exists (
       select 1
         from public.storefront_products p
        where p.id = cart.product_id
          and p.storefront_id = v_store.id
          and p.user_id = v_store.user_id
          and p.is_active
          and p.deleted_at is null
          and not p.is_free
          and p.price_paise >= 100
          and nullif(trim(p.file_path), '') is not null
     );
    raise exception 'product_not_available' using errcode = 'P0002', detail = coalesce(v_unavailable, '');
  end if;
  if v_total > 2147483647 then
    raise exception 'cart_total_too_large' using errcode = '22023';
  end if;

  if not exists (
    select 1
      from public.creator_razorpay_connections connection
     where connection.creator_id = v_store.user_id
       and connection.environment = p_environment
       and connection.connection_status = 'connected'
       and connection.token_expires_at > now()
       and connection.public_token is not null
       and connection.access_token_encrypted is not null
  ) then
    raise exception 'razorpay_connection_unavailable' using errcode = 'P0002';
  end if;

  -- Best bundle tier for this cart, if any. A tier that rounds to no discount isn't recorded.
  select offer.min_quantity, offer.discount_percent, offer.discount_paise
    into v_offer_quantity, v_offer_percent, v_offer_discount
    from public.bundle_offer_for_cart(v_store.id, v_count, v_total::integer) offer;
  if coalesce(v_offer_discount, 0) <= 0 then
    v_offer_quantity := null;
    v_offer_percent := null;
    v_offer_discount := 0;
  end if;

  insert into public.razorpay_checkout_orders (
    creator_id, storefront_id, product_id, storefront_username,
    customer_email, customer_name, customer_phone, amount_paise,
    subtotal_paise, item_count, checkout_token_hash, environment,
    bundle_discount_paise, bundle_min_quantity, bundle_discount_percent
  )
  values (
    v_store.user_id, v_store.id, case when v_count = 1 then p_product_ids[1] end, v_store.username,
    v_email, v_name, null, v_total::integer - v_offer_discount,
    v_total::integer, v_count, p_checkout_token_hash, p_environment,
    v_offer_discount, v_offer_quantity, v_offer_percent
  )
  returning * into v_order;

  -- Items keep their full prices; the discount is recorded on the parent order only.
  insert into public.razorpay_checkout_order_items (
    order_id, creator_id, storefront_id, product_id, position,
    product_name_snapshot, product_type_snapshot, product_category_snapshot,
    original_price_paise_snapshot, unit_price_paise, quantity, line_total_paise
  )
  select
    v_order.id, v_order.creator_id, v_order.storefront_id, p.id, cart.position::smallint,
    left(p.name, 200), p.product_type, p.category,
    case when p.compare_at_price_paise > p.price_paise then p.compare_at_price_paise end,
    p.price_paise::integer, 1, p.price_paise::integer
  from unnest(p_product_ids) with ordinality as cart(product_id, position)
  join public.storefront_products p on p.id = cart.product_id
  on conflict on constraint razorpay_checkout_order_items_order_product_key do nothing;

  return query
    select v_order.id, v_order.order_number, v_order.creator_id, v_order.storefront_id,
           v_store.store_name, v_store.username, v_order.amount_paise, v_order.currency,
           v_order.razorpay_order_id, true, v_order.item_count,
           public.checkout_order_items_json(v_order.id),
           v_order.subtotal_paise, v_order.bundle_discount_paise,
           v_order.bundle_min_quantity, v_order.bundle_discount_percent;
end;
$$;

revoke all on function public.create_razorpay_cart_checkout_order(text, uuid[], text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_razorpay_cart_checkout_order(text, uuid[], text, text, text, text)
  to service_role;
