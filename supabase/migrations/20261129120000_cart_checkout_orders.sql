-- Shopping cart checkout: multi-product parent orders, order items with price snapshots,
-- per-item entitlements, consolidated delivery emails and creator order management.
--
-- Architecture
--   * public.razorpay_checkout_orders stays the parent order (one Razorpay order per checkout,
--     one creator per order). It gains order_number, subtotal_paise and item_count, and
--     product_id becomes nullable because multi-product orders have no single product.
--   * public.razorpay_checkout_order_items is the child table. Every legacy single-product
--     order is backfilled as one item, so legacy and new orders are read the same way.
--   * Entitlements, review invitations and reviews become per (order, product).
--   * Payment verification, webhooks, commission snapshots and Free-plan limits are unchanged:
--     they already operate on the order total.
--   * The legacy single-product create function keeps working for browsers that loaded the
--     previous release; an after-insert trigger gives its orders an item row.

-- ---------------------------------------------------------------------------
-- 1. Optional original ("compare-at") price for displaying discounts.
-- ---------------------------------------------------------------------------

alter table public.storefront_products
  add column if not exists compare_at_price_paise bigint
    check (compare_at_price_paise is null or compare_at_price_paise between 1 and 9007199254740991);

create or replace view public.published_storefront_products
with (security_barrier = true)
as
select
  storefront.username,
  product.storefront_id,
  product.id,
  product.name,
  product.description,
  product.category,
  product.product_type,
  product.is_free,
  product.price_paise,
  product.cover_image_path,
  product.file_name,
  product.file_size,
  product.file_mime_type,
  product.subcategory,
  case
    when not product.is_free and product.compare_at_price_paise > product.price_paise
      then product.compare_at_price_paise
  end as compare_at_price_paise
from public.storefront_products product
join public.creator_storefronts storefront on storefront.id = product.storefront_id
where storefront.status = 'published'
  and storefront.deleted_at is null
  and product.is_active
  and product.deleted_at is null;

revoke all on public.published_storefront_products from public, authenticated;
grant select on public.published_storefront_products to anon, authenticated;

create or replace function public.set_storefront_product_compare_at_price(
  requested_product_id uuid,
  requested_compare_at_price_paise bigint
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if requested_compare_at_price_paise is not null
     and requested_compare_at_price_paise not between 1 and 9007199254740991 then
    raise exception 'Invalid original price' using errcode = '22023';
  end if;

  update public.storefront_products product
     set compare_at_price_paise = case
       when requested_compare_at_price_paise is not null
        and not product.is_free
        and requested_compare_at_price_paise > product.price_paise
         then requested_compare_at_price_paise
     end
   where product.id = requested_product_id
     and product.user_id = auth.uid()
     and product.deleted_at is null;
  if not found then
    raise exception 'Product not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.set_storefront_product_compare_at_price(uuid, bigint) from public, anon;
grant execute on function public.set_storefront_product_compare_at_price(uuid, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Parent order fields.
-- ---------------------------------------------------------------------------

create sequence if not exists public.razorpay_checkout_order_number_seq start with 100001;

alter table public.razorpay_checkout_orders
  add column if not exists order_number text,
  add column if not exists subtotal_paise integer,
  add column if not exists item_count integer;

with numbered as (
  select o.id, row_number() over (order by o.created_at, o.id) as position
    from public.razorpay_checkout_orders o
   where o.order_number is null
)
update public.razorpay_checkout_orders o
   set order_number = 'CL-' || (100000 + numbered.position)::text
  from numbered
 where o.id = numbered.id;

select setval(
  'public.razorpay_checkout_order_number_seq',
  greatest(
    100000,
    coalesce((
      select max(substring(o.order_number from 4)::bigint)
        from public.razorpay_checkout_orders o
       where o.order_number ~ '^CL-[0-9]+$'
    ), 100000)
  )
);

update public.razorpay_checkout_orders
   set subtotal_paise = coalesce(subtotal_paise, amount_paise),
       item_count = coalesce(item_count, 1)
 where subtotal_paise is null or item_count is null;

alter table public.razorpay_checkout_orders
  alter column order_number set default ('CL-' || nextval('public.razorpay_checkout_order_number_seq')::text),
  alter column order_number set not null,
  alter column subtotal_paise set not null,
  alter column item_count set not null,
  alter column product_id drop not null,
  add constraint razorpay_checkout_orders_order_number_key unique (order_number),
  add constraint razorpay_checkout_orders_subtotal_check check (subtotal_paise > 0 and subtotal_paise = amount_paise),
  add constraint razorpay_checkout_orders_item_count_check check (item_count between 1 and 20);

create or replace function public.default_razorpay_checkout_order_totals()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.subtotal_paise := coalesce(new.subtotal_paise, new.amount_paise);
  new.item_count := coalesce(new.item_count, 1);
  return new;
end;
$$;

create trigger default_razorpay_checkout_order_totals_before_insert
  before insert on public.razorpay_checkout_orders
  for each row execute function public.default_razorpay_checkout_order_totals();

-- ---------------------------------------------------------------------------
-- 3. Order items with immutable product snapshots.
-- ---------------------------------------------------------------------------

create table public.razorpay_checkout_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.razorpay_checkout_orders(id) on delete cascade,
  creator_id uuid not null references auth.users(id) on delete cascade,
  storefront_id uuid not null,
  product_id uuid not null,
  position smallint not null default 1 check (position between 1 and 20),
  product_name_snapshot text not null check (char_length(product_name_snapshot) between 1 and 200),
  product_type_snapshot text not null default 'digital',
  product_category_snapshot text,
  original_price_paise_snapshot bigint check (original_price_paise_snapshot is null or original_price_paise_snapshot > 0),
  unit_price_paise integer not null check (unit_price_paise > 0),
  quantity integer not null default 1 check (quantity = 1),
  line_total_paise integer not null,
  delivery_status text not null default 'pending' check (delivery_status in ('pending', 'ready', 'blocked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint razorpay_checkout_order_items_product_owner_fk
    foreign key (product_id, storefront_id, creator_id)
    references public.storefront_products (id, storefront_id, user_id)
    on delete restrict,
  constraint razorpay_checkout_order_items_order_product_key unique (order_id, product_id),
  constraint razorpay_checkout_order_items_order_position_key unique (order_id, position),
  constraint razorpay_checkout_order_items_line_total_check check (line_total_paise = unit_price_paise * quantity)
);

create index razorpay_checkout_order_items_creator_idx
  on public.razorpay_checkout_order_items (creator_id, created_at desc);
create index razorpay_checkout_order_items_product_idx
  on public.razorpay_checkout_order_items (product_id);

alter table public.razorpay_checkout_order_items enable row level security;
revoke all on public.razorpay_checkout_order_items from public, anon, authenticated;
grant select on public.razorpay_checkout_order_items to authenticated;
grant all on public.razorpay_checkout_order_items to service_role;

create policy "Creators can read their order items"
  on public.razorpay_checkout_order_items
  for select to authenticated
  using (creator_id = (select auth.uid()));

-- Backfill: every legacy order becomes a one-item order. The product name is the best
-- available snapshot (product names were not recorded on legacy orders).
insert into public.razorpay_checkout_order_items (
  order_id, creator_id, storefront_id, product_id, position,
  product_name_snapshot, product_type_snapshot, product_category_snapshot,
  unit_price_paise, quantity, line_total_paise, delivery_status, created_at, updated_at
)
select
  o.id, o.creator_id, o.storefront_id, o.product_id, 1,
  left(p.name, 200), p.product_type, p.category,
  o.amount_paise, 1, o.amount_paise,
  case o.fulfillment_status when 'ready' then 'ready' when 'blocked' then 'blocked' else 'pending' end,
  o.created_at, o.updated_at
from public.razorpay_checkout_orders o
join public.storefront_products p on p.id = o.product_id
where o.product_id is not null
on conflict (order_id, product_id) do nothing;

-- Orders created by the legacy single-product function get their item automatically.
create or replace function public.create_razorpay_checkout_order_item_for_single_product()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.product_id is not null then
    insert into public.razorpay_checkout_order_items (
      order_id, creator_id, storefront_id, product_id, position,
      product_name_snapshot, product_type_snapshot, product_category_snapshot,
      original_price_paise_snapshot, unit_price_paise, quantity, line_total_paise
    )
    select
      new.id, new.creator_id, new.storefront_id, p.id, 1,
      left(p.name, 200), p.product_type, p.category,
      case when p.compare_at_price_paise > new.amount_paise then p.compare_at_price_paise end,
      new.amount_paise, 1, new.amount_paise
    from public.storefront_products p
    where p.id = new.product_id
    on conflict on constraint razorpay_checkout_order_items_order_product_key do nothing;
  end if;
  return new;
end;
$$;

revoke all on function public.create_razorpay_checkout_order_item_for_single_product() from public, anon, authenticated;

create trigger create_razorpay_checkout_order_item_after_insert
  after insert on public.razorpay_checkout_orders
  for each row execute function public.create_razorpay_checkout_order_item_for_single_product();

-- Helper for dropping single-column unique constraints by column (constraint names can vary).
create or replace function pg_temp.drop_single_column_unique(p_table regclass, p_column text)
returns void
language plpgsql
as $$
declare
  v_constraint record;
begin
  for v_constraint in
    select c.conname
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.conrelid = p_table
       and c.contype = 'u'
       and array_length(c.conkey, 1) = 1
       and a.attname = p_column
  loop
    execute format('alter table %s drop constraint %I', p_table, v_constraint.conname);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Entitlements: one per purchased product.
-- ---------------------------------------------------------------------------

alter table public.product_purchase_entitlements
  add column if not exists order_item_id uuid references public.razorpay_checkout_order_items(id) on delete cascade;

update public.product_purchase_entitlements e
   set order_item_id = i.id
  from public.razorpay_checkout_order_items i
 where i.order_id = e.order_id
   and i.product_id = e.product_id
   and e.order_item_id is null;

select pg_temp.drop_single_column_unique('public.product_purchase_entitlements', 'order_id');

alter table public.product_purchase_entitlements
  add constraint product_purchase_entitlements_order_product_key unique (order_id, product_id),
  add constraint product_purchase_entitlements_order_item_key unique (order_item_id);

create index if not exists product_purchase_entitlements_order_idx
  on public.product_purchase_entitlements (order_id);

-- ---------------------------------------------------------------------------
-- 5. Cart checkout: validate every product server-side and create one parent order.
-- ---------------------------------------------------------------------------

create or replace function public.checkout_order_items_json(p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'order_item_id', i.id,
           'product_id', i.product_id,
           'name', i.product_name_snapshot,
           'unit_price_paise', i.unit_price_paise,
           'original_price_paise', i.original_price_paise_snapshot,
           'line_total_paise', i.line_total_paise
         ) order by i.position), '[]'::jsonb)
    from public.razorpay_checkout_order_items i
   where i.order_id = p_order_id;
$$;

revoke all on function public.checkout_order_items_json(uuid) from public, anon, authenticated;
grant execute on function public.checkout_order_items_json(uuid) to service_role;

create or replace function public.create_razorpay_cart_checkout_order(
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
  items jsonb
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
  if (select count(distinct product_id) from unnest(p_product_ids) as cart(product_id)) <> v_count then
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
             public.checkout_order_items_json(v_order.id)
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

  insert into public.razorpay_checkout_orders (
    creator_id, storefront_id, product_id, storefront_username,
    customer_email, customer_name, customer_phone, amount_paise,
    subtotal_paise, item_count, checkout_token_hash, environment
  )
  values (
    v_store.user_id, v_store.id, case when v_count = 1 then p_product_ids[1] end, v_store.username,
    v_email, v_name, null, v_total::integer,
    v_total::integer, v_count, p_checkout_token_hash, p_environment
  )
  returning * into v_order;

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
           public.checkout_order_items_json(v_order.id);
end;
$$;

revoke all on function public.create_razorpay_cart_checkout_order(text, uuid[], text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_razorpay_cart_checkout_order(text, uuid[], text, text, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 6. Verified payment → one entitlement per purchased product (same signature as before).
-- ---------------------------------------------------------------------------

create or replace function public.record_razorpay_checkout_payment(
  p_order_id uuid,
  p_environment text,
  p_payment_id text,
  p_amount_paise integer,
  p_currency text,
  p_payment_status text,
  p_captured boolean,
  p_max_downloads integer,
  p_expiry_hours integer
)
returns table (order_status text, fulfillment_status text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.razorpay_checkout_orders%rowtype;
  v_item record;
  v_attempt_order_id uuid;
  v_ready integer := 0;
begin
  if p_environment not in ('test', 'live') then
    raise exception 'unsupported_razorpay_environment' using errcode = '22023';
  end if;

  select o.*
    into v_order
    from public.razorpay_checkout_orders o
   where o.id = p_order_id
     and o.environment = p_environment
     and o.razorpay_order_id is not null
   for update;

  if not found then
    raise exception 'checkout_order_not_found' using errcode = 'P0002';
  end if;

  if p_payment_id is null
     or p_amount_paise is null
     or p_currency is null
     or p_payment_status is null
     or p_captured is null
     or p_payment_id !~ '^pay_[A-Za-z0-9]+$'
     or p_amount_paise <> v_order.amount_paise
     or p_currency <> v_order.currency
     or p_payment_status not in ('authorized', 'captured', 'failed')
     or p_captured <> (p_payment_status = 'captured')
     or p_max_downloads < 1 or p_max_downloads > 20
     or p_expiry_hours < 1 or p_expiry_hours > 168
     or (v_order.razorpay_payment_id is not null
         and v_order.razorpay_payment_id <> p_payment_id) then
    raise exception 'checkout_payment_mismatch' using errcode = '22023';
  end if;

  insert into public.razorpay_payment_attempts (
    order_id, environment, razorpay_payment_id, payment_status,
    amount_paise, currency
  )
  values (
    p_order_id, p_environment, p_payment_id, p_payment_status,
    p_amount_paise, p_currency
  )
  on conflict (razorpay_payment_id) do update
    set payment_status = case
      when public.razorpay_payment_attempts.payment_status = 'captured'
        then 'captured'
      else excluded.payment_status
    end,
    verified_at = now()
    where public.razorpay_payment_attempts.order_id = excluded.order_id
      and public.razorpay_payment_attempts.environment = excluded.environment
  returning order_id into v_attempt_order_id;

  if not found or v_attempt_order_id <> p_order_id then
    raise exception 'checkout_payment_conflict' using errcode = '22023';
  end if;

  if p_captured and p_payment_status = 'captured' then
    update public.razorpay_checkout_orders o
       set order_status = 'paid',
           payment_status = 'captured',
           razorpay_payment_id = coalesce(o.razorpay_payment_id, p_payment_id),
           paid_at = coalesce(o.paid_at, now()),
           updated_at = now()
     where o.id = p_order_id
       and o.environment = p_environment
       and o.order_status <> 'paid';

    for v_item in
      select i.id,
             i.product_id,
             i.storefront_id,
             i.creator_id,
             exists (
               select 1 from public.product_purchase_entitlements e
                where e.order_id = i.order_id and e.product_id = i.product_id
             ) as has_entitlement,
             exists (
               select 1
                 from public.storefront_products p
                 join public.creator_storefronts s on s.id = p.storefront_id
                where p.id = i.product_id
                  and p.storefront_id = i.storefront_id
                  and p.user_id = i.creator_id
                  and p.is_active
                  and p.deleted_at is null
                  and nullif(trim(p.file_path), '') is not null
                  and s.username = v_order.storefront_username
                  and s.status = 'published'
                  and s.deleted_at is null
             ) as available
        from public.razorpay_checkout_order_items i
       where i.order_id = v_order.id
       order by i.position
    loop
      if v_item.has_entitlement then
        v_ready := v_ready + 1;
        update public.razorpay_checkout_order_items
           set delivery_status = 'ready', updated_at = now()
         where id = v_item.id and delivery_status <> 'ready';
      elsif v_item.available then
        insert into public.product_purchase_entitlements (
          order_id, order_item_id, creator_id, storefront_id, product_id, customer_email,
          token_hash, expires_at, max_downloads
        )
        values (
          v_order.id, v_item.id, v_item.creator_id, v_item.storefront_id, v_item.product_id,
          v_order.customer_email,
          case
            when v_order.item_count = 1 then v_order.checkout_token_hash
            else encode(sha256(convert_to(v_order.checkout_token_hash || ':' || v_item.product_id::text, 'UTF8')), 'hex')
          end,
          now() + make_interval(hours => p_expiry_hours),
          p_max_downloads
        )
        on conflict on constraint product_purchase_entitlements_order_product_key do nothing;
        update public.razorpay_checkout_order_items
           set delivery_status = 'ready', updated_at = now()
         where id = v_item.id;
        v_ready := v_ready + 1;
      else
        update public.razorpay_checkout_order_items
           set delivery_status = 'blocked', updated_at = now()
         where id = v_item.id and delivery_status = 'pending';
      end if;
    end loop;

    update public.razorpay_checkout_orders o
       set fulfillment_status = case
         when o.fulfillment_status = 'ready' then 'ready'
         when v_ready > 0 then 'ready'
         else 'blocked'
       end,
       updated_at = now()
     where o.id = p_order_id
       and o.environment = p_environment;
  elsif p_payment_status = 'failed' then
    update public.razorpay_checkout_orders o
       set payment_status = case
         when o.payment_status = 'captured' then 'captured'
         else 'failed'
       end,
       updated_at = now()
     where o.id = p_order_id
       and o.environment = p_environment;
  else
    update public.razorpay_checkout_orders o
       set payment_status = case
         when o.payment_status = 'captured' then 'captured'
         else 'authorized'
       end,
       updated_at = now()
     where o.id = p_order_id
       and o.environment = p_environment;
  end if;

  return query
    select o.order_status, o.fulfillment_status
      from public.razorpay_checkout_orders o
     where o.id = p_order_id
       and o.environment = p_environment;
end;
$$;

revoke all on function public.record_razorpay_checkout_payment(uuid, text, text, integer, text, text, boolean, integer, integer)
  from public, anon, authenticated;
grant execute on function public.record_razorpay_checkout_payment(uuid, text, text, integer, text, text, boolean, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- 7. Consolidated purchase email: one email per order listing every purchased product.
-- ---------------------------------------------------------------------------

drop function if exists public.claim_razorpay_purchase_email_deliveries(uuid, integer);
create function public.claim_razorpay_purchase_email_deliveries(
  p_order_id uuid default null,
  p_batch_size integer default 1
)
returns table (
  order_id uuid,
  delivery_generation integer,
  customer_email text,
  customer_name text,
  product_name text,
  storefront_name text,
  amount_paise integer,
  currency text,
  razorpay_order_id text,
  expires_at timestamptz,
  max_downloads integer,
  order_number text,
  items jsonb
)
language sql
security definer
set search_path = public, pg_temp
as $$
  with candidates as (
    select e.order_id
      from public.razorpay_purchase_emails e
     where (
         e.status in ('pending', 'failed')
         or (e.status = 'processing' and e.locked_until <= now())
       )
       and e.next_attempt_at <= now()
       and e.status <> 'suppressed'
       and (p_order_id is null or e.order_id = p_order_id)
       and exists (
         select 1
           from public.razorpay_checkout_orders o
           join public.product_purchase_entitlements entitlement
             on entitlement.order_id = o.id
          where o.id = e.order_id
            and o.order_status = 'paid'
            and o.fulfillment_status = 'ready'
            and entitlement.status = 'active'
            and entitlement.expires_at > now()
       )
     order by e.next_attempt_at, e.created_at
     for update skip locked
     limit least(greatest(coalesce(p_batch_size, 1), 1), 10)
  ),
  claimed as (
    update public.razorpay_purchase_emails e
       set status = 'processing',
           attempt_count = e.attempt_count + 1,
           locked_until = now() + interval '60 seconds',
           last_error_code = null,
           updated_at = now()
      from candidates c
     where e.order_id = c.order_id
     returning e.order_id, e.delivery_generation
  )
  select c.order_id,
         c.delivery_generation,
         o.customer_email,
         o.customer_name,
         case
           when o.item_count = 1 then (
             select i.product_name_snapshot from public.razorpay_checkout_order_items i
              where i.order_id = o.id order by i.position limit 1
           )
           else o.item_count::text || ' products'
         end,
         storefront.store_name,
         o.amount_paise,
         o.currency,
         o.razorpay_order_id,
         summary.expires_at,
         summary.max_downloads,
         o.order_number,
         (
           select coalesce(jsonb_agg(jsonb_build_object(
                    'order_item_id', i.id,
                    'product_id', i.product_id,
                    'name', i.product_name_snapshot,
                    'unit_price_paise', i.unit_price_paise,
                    'original_price_paise', i.original_price_paise_snapshot,
                    'entitlement_id', entitlement.id,
                    'expires_at', entitlement.expires_at,
                    'max_downloads', entitlement.max_downloads,
                    'download_count', entitlement.download_count,
                    'available', entitlement.id is not null
                      and entitlement.status = 'active'
                      and entitlement.expires_at > now()
                      and entitlement.download_count < entitlement.max_downloads
                  ) order by i.position), '[]'::jsonb)
             from public.razorpay_checkout_order_items i
             left join public.product_purchase_entitlements entitlement
               on entitlement.order_id = i.order_id
              and entitlement.product_id = i.product_id
            where i.order_id = o.id
         )
    from claimed c
    join public.razorpay_checkout_orders o on o.id = c.order_id
    join public.creator_storefronts storefront
      on storefront.id = o.storefront_id
     and storefront.user_id = o.creator_id
    cross join lateral (
      select min(entitlement.expires_at) as expires_at,
             min(entitlement.max_downloads) as max_downloads
        from public.product_purchase_entitlements entitlement
       where entitlement.order_id = o.id
         and entitlement.status = 'active'
         and entitlement.expires_at > now()
    ) summary
   where o.order_status = 'paid'
     and o.fulfillment_status = 'ready'
     and summary.expires_at is not null;
$$;

revoke all on function public.claim_razorpay_purchase_email_deliveries(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_razorpay_purchase_email_deliveries(uuid, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- 8. Per-product downloads from email links.
-- ---------------------------------------------------------------------------

create or replace function public.record_paid_product_download_by_entitlement(
  p_order_id uuid,
  p_entitlement_id uuid
)
returns table (download_count integer, max_downloads integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_entitlement public.product_purchase_entitlements%rowtype;
begin
  select e.*
    into v_entitlement
    from public.product_purchase_entitlements e
    join public.razorpay_checkout_orders o
      on o.id = e.order_id
     and o.creator_id = e.creator_id
     and o.storefront_id = e.storefront_id
    join public.storefront_products p
      on p.id = e.product_id
     and p.storefront_id = e.storefront_id
     and p.user_id = e.creator_id
    join public.creator_storefronts s
      on s.id = e.storefront_id
     and s.user_id = e.creator_id
   where e.id = p_entitlement_id
     and e.order_id = p_order_id
     and e.status = 'active'
     and e.expires_at > now()
     and e.download_count < e.max_downloads
     and o.order_status = 'paid'
     and o.fulfillment_status = 'ready'
     and p.is_active
     and p.deleted_at is null
     and nullif(trim(p.file_path), '') is not null
     and s.status = 'published'
     and s.deleted_at is null
   for update of e;

  if not found then
    raise exception 'purchase_download_not_available' using errcode = 'P0002';
  end if;

  update public.product_purchase_entitlements e
     set download_count = e.download_count + 1,
         updated_at = now()
   where e.id = v_entitlement.id
   returning e.download_count, e.max_downloads
        into download_count, max_downloads;

  return next;
end;
$$;

revoke all on function public.record_paid_product_download_by_entitlement(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.record_paid_product_download_by_entitlement(uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- 9. Reviews: one invitation and one review per purchased product.
-- ---------------------------------------------------------------------------

alter table public.product_review_invitations
  add column if not exists order_item_id uuid references public.razorpay_checkout_order_items(id) on delete cascade;

update public.product_review_invitations invitation
   set order_item_id = i.id
  from public.razorpay_checkout_order_items i
 where i.order_id = invitation.order_id
   and i.product_id = invitation.product_id
   and invitation.order_item_id is null;

select pg_temp.drop_single_column_unique('public.product_review_invitations', 'order_id');
select pg_temp.drop_single_column_unique('public.product_reviews', 'order_id');

alter table public.product_review_invitations
  add constraint product_review_invitations_order_product_key unique (order_id, product_id),
  add constraint product_review_invitations_order_item_key unique (order_item_id);

alter table public.product_reviews
  add constraint product_reviews_order_product_key unique (order_id, product_id);

create index if not exists product_review_invitations_order_idx
  on public.product_review_invitations (order_id);

create or replace function public.enqueue_product_review_invitation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.order_status = 'paid'
     and new.paid_at is not null
     and (tg_op = 'INSERT' or old.order_status is distinct from 'paid' or old.paid_at is null) then
    insert into public.product_review_invitations (
      order_id, order_item_id, environment, creator_id, storefront_id, product_id,
      customer_email, paid_at, eligible_at, next_attempt_at
    )
    select
      new.id, i.id, new.environment, i.creator_id, i.storefront_id, i.product_id,
      new.customer_email, new.paid_at, new.paid_at + interval '5 days', new.paid_at + interval '5 days'
    from public.razorpay_checkout_order_items i
    where i.order_id = new.id
    on conflict on constraint product_review_invitations_order_product_key do nothing;
  end if;
  return new;
end;
$$;

revoke all on function public.enqueue_product_review_invitation() from public, anon, authenticated;

create or replace function public.submit_product_review(
  p_token_hash text,
  p_rating integer,
  p_body text,
  p_reviewer_name text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invitation public.product_review_invitations%rowtype;
  v_order public.razorpay_checkout_orders%rowtype;
  v_body text := btrim(coalesce(p_body, ''));
  v_name text := regexp_replace(btrim(coalesce(p_reviewer_name, '')), '\s+', ' ', 'g');
  v_buyer_key text;
  v_review_id uuid;
begin
  if p_rating is null or p_rating not between 1 and 5
     or char_length(v_body) > 2000
     or char_length(v_name) not between 1 and 60 then
    raise exception 'invalid_product_review' using errcode = '22023';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'review_token_invalid' using errcode = 'RVINV';
  end if;

  select i.*
    into v_invitation
    from public.product_review_invitations i
   where i.token_hash = p_token_hash
   for update;
  if not found then
    raise exception 'review_token_invalid' using errcode = 'RVINV';
  end if;
  if v_invitation.token_used_at is not null
     or exists (select 1 from public.product_reviews r where r.invitation_id = v_invitation.id) then
    raise exception 'review_token_used' using errcode = 'RVUSE';
  end if;
  if v_invitation.token_expires_at <= now() then
    raise exception 'review_token_expired' using errcode = 'RVEXP';
  end if;

  select o.*
    into v_order
    from public.razorpay_checkout_orders o
   where o.id = v_invitation.order_id;
  if not found
     or v_order.order_status <> 'paid'
     or not exists (
       select 1 from public.razorpay_checkout_order_items item
        where item.order_id = v_order.id and item.product_id = v_invitation.product_id
     )
     or public.product_review_order_fully_refunded(v_order.id)
     or exists (
       select 1 from public.storefront_products p
        where p.id = v_invitation.product_id and p.deleted_at is not null
     ) then
    raise exception 'review_not_eligible' using errcode = 'RVINE';
  end if;

  v_buyer_key := public.product_review_buyer_key(v_order.customer_email);
  if exists (
    select 1 from public.product_reviews r
     where r.product_id = v_invitation.product_id and r.buyer_key = v_buyer_key
  ) then
    raise exception 'review_already_submitted' using errcode = 'RVUSE';
  end if;

  begin
    insert into public.product_reviews (
      invitation_id, order_id, creator_id, storefront_id, product_id,
      buyer_key, reviewer_name, rating, body
    )
    values (
      v_invitation.id, v_order.id, v_invitation.creator_id, v_invitation.storefront_id, v_invitation.product_id,
      v_buyer_key, v_name, p_rating, v_body
    )
    returning id into v_review_id;
  exception when unique_violation then
    raise exception 'review_already_submitted' using errcode = 'RVUSE';
  end;

  update public.product_review_invitations
     set token_used_at = now(),
         updated_at = now()
   where id = v_invitation.id;

  return v_review_id;
end;
$$;

revoke all on function public.submit_product_review(text, integer, text, text) from public, anon, authenticated;
grant execute on function public.submit_product_review(text, integer, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 10. Creator order management.
-- ---------------------------------------------------------------------------

create table public.razorpay_order_activity (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.razorpay_checkout_orders(id) on delete cascade,
  creator_id uuid not null references auth.users(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  activity_type text not null check (activity_type in ('download_links_resent')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index razorpay_order_activity_order_idx
  on public.razorpay_order_activity (order_id, created_at desc);

alter table public.razorpay_order_activity enable row level security;
revoke all on public.razorpay_order_activity from public, anon, authenticated;
grant select on public.razorpay_order_activity to authenticated;
grant all on public.razorpay_order_activity to service_role;

create policy "Creators can read activity on their orders"
  on public.razorpay_order_activity
  for select to authenticated
  using (creator_id = (select auth.uid()));

create or replace function public.checkout_order_display_status(
  p_order_status text,
  p_payment_status text,
  p_refunded boolean
)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_refunded then 'refunded'
    when p_order_status = 'paid' then 'paid'
    when p_order_status = 'failed' or p_payment_status = 'failed' then 'failed'
    else 'pending'
  end;
$$;

create or replace function public.get_my_checkout_orders(
  p_environment text,
  p_search text default null,
  p_status text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  order_id uuid,
  order_number text,
  created_at timestamptz,
  paid_at timestamptz,
  customer_name text,
  customer_email text,
  amount_paise integer,
  currency text,
  display_status text,
  fulfillment_status text,
  item_count integer,
  products jsonb,
  total_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with params as (
    select nullif(btrim(coalesce(p_search, '')), '') as search,
           replace(replace(replace(nullif(btrim(coalesce(p_search, '')), ''), '\', '\\'), '%', '\%'), '_', '\_') as pattern
  ),
  base as (
    select o.*,
           public.checkout_order_display_status(
             o.order_status,
             o.payment_status,
             public.product_review_order_fully_refunded(o.id)
           ) as status_label
      from public.razorpay_checkout_orders o, params
     where o.creator_id = (select auth.uid())
       and o.environment = p_environment
       and (p_from is null or o.created_at >= p_from)
       and (p_to is null or o.created_at < p_to)
       and (
         params.search is null
         or o.order_number ilike '%' || params.pattern || '%'
         or o.customer_email ilike '%' || params.pattern || '%'
         or coalesce(o.customer_name, '') ilike '%' || params.pattern || '%'
         or o.razorpay_order_id = params.search
         or o.razorpay_payment_id = params.search
         or exists (
           select 1 from public.razorpay_checkout_order_items i
            where i.order_id = o.id
              and i.product_name_snapshot ilike '%' || params.pattern || '%'
         )
       )
  ),
  filtered as (
    select * from base where p_status is null or base.status_label = p_status
  )
  select f.id,
         f.order_number,
         f.created_at,
         f.paid_at,
         f.customer_name,
         f.customer_email,
         f.amount_paise,
         f.currency,
         f.status_label,
         f.fulfillment_status,
         f.item_count,
         (
           select coalesce(jsonb_agg(jsonb_build_object(
                    'product_id', i.product_id,
                    'name', i.product_name_snapshot,
                    'line_total_paise', i.line_total_paise
                  ) order by i.position), '[]'::jsonb)
             from public.razorpay_checkout_order_items i
            where i.order_id = f.id
         ),
         count(*) over ()
    from filtered f
   order by f.created_at desc, f.id
   limit least(greatest(coalesce(p_limit, 20), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.get_my_checkout_orders(text, text, text, timestamptz, timestamptz, integer, integer) from public, anon;
grant execute on function public.get_my_checkout_orders(text, text, text, timestamptz, timestamptz, integer, integer) to authenticated;

create or replace function public.get_my_checkout_order(p_order_id uuid)
returns table (
  order_id uuid,
  order_number text,
  environment text,
  created_at timestamptz,
  paid_at timestamptz,
  customer_name text,
  customer_email text,
  subtotal_paise integer,
  amount_paise integer,
  currency text,
  display_status text,
  order_status text,
  payment_status text,
  fulfillment_status text,
  razorpay_order_id text,
  razorpay_payment_id text,
  refund_amount_paise integer,
  platform_commission_amount_paise integer,
  email_status text,
  email_delivered_at timestamptz,
  items jsonb,
  activity jsonb
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select o.id,
         o.order_number,
         o.environment,
         o.created_at,
         o.paid_at,
         o.customer_name,
         o.customer_email,
         o.subtotal_paise,
         o.amount_paise,
         o.currency,
         public.checkout_order_display_status(o.order_status, o.payment_status, public.product_review_order_fully_refunded(o.id)),
         o.order_status,
         o.payment_status,
         o.fulfillment_status,
         o.razorpay_order_id,
         o.razorpay_payment_id,
         (
           select max(attempt.refund_amount_paise)
             from public.razorpay_payment_attempts attempt
            where attempt.order_id = o.id and attempt.refund_status = 'processed'
         ),
         o.platform_commission_amount_paise,
         email.status,
         email.delivered_at,
         (
           select coalesce(jsonb_agg(jsonb_build_object(
                    'order_item_id', i.id,
                    'product_id', i.product_id,
                    'name', i.product_name_snapshot,
                    'category', i.product_category_snapshot,
                    'original_price_paise', i.original_price_paise_snapshot,
                    'unit_price_paise', i.unit_price_paise,
                    'quantity', i.quantity,
                    'line_total_paise', i.line_total_paise,
                    'delivery_status', i.delivery_status,
                    'download_count', entitlement.download_count,
                    'max_downloads', entitlement.max_downloads,
                    'expires_at', entitlement.expires_at,
                    'entitlement_status', entitlement.status
                  ) order by i.position), '[]'::jsonb)
             from public.razorpay_checkout_order_items i
             left join public.product_purchase_entitlements entitlement
               on entitlement.order_id = i.order_id
              and entitlement.product_id = i.product_id
            where i.order_id = o.id
         ),
         (
           select coalesce(jsonb_agg(jsonb_build_object(
                    'type', activity.activity_type,
                    'created_at', activity.created_at
                  ) order by activity.created_at desc), '[]'::jsonb)
             from public.razorpay_order_activity activity
            where activity.order_id = o.id
         )
    from public.razorpay_checkout_orders o
    left join public.razorpay_purchase_emails email on email.order_id = o.id
   where o.id = p_order_id
     and o.creator_id = (select auth.uid());
$$;

revoke all on function public.get_my_checkout_order(uuid) from public, anon;
grant execute on function public.get_my_checkout_order(uuid) to authenticated;

-- Queue a fresh consolidated delivery email for a paid order. It reuses the existing
-- purchase email pipeline (new delivery generation = new Resend idempotency key) and never
-- extends expiry or download limits.
create or replace function public.request_my_order_download_links_resend(p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_order public.razorpay_checkout_orders%rowtype;
  v_email public.razorpay_purchase_emails%rowtype;
  v_available integer;
begin
  if v_user_id is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  select o.*
    into v_order
    from public.razorpay_checkout_orders o
   where o.id = p_order_id
     and o.creator_id = v_user_id
   for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'ORNFD';
  end if;
  if v_order.order_status <> 'paid' or v_order.fulfillment_status <> 'ready' then
    raise exception 'order_not_paid' using errcode = 'ORNPD';
  end if;
  if (
    select count(*)
      from public.razorpay_order_activity activity
     where activity.order_id = v_order.id
       and activity.activity_type = 'download_links_resent'
       and activity.created_at > now() - interval '24 hours'
  ) >= 3 then
    raise exception 'resend_rate_limited' using errcode = 'ORLIM';
  end if;

  select count(*)
    into v_available
    from public.product_purchase_entitlements entitlement
   where entitlement.order_id = v_order.id
     and entitlement.status = 'active'
     and entitlement.expires_at > now()
     and entitlement.download_count < entitlement.max_downloads;
  if v_available = 0 then
    raise exception 'no_downloads_available' using errcode = 'ORNDL';
  end if;

  select e.*
    into v_email
    from public.razorpay_purchase_emails e
   where e.order_id = v_order.id
   for update;

  if found then
    if v_email.status = 'suppressed' then
      raise exception 'email_suppressed' using errcode = 'ORSUP';
    end if;
    if v_email.status = 'processing' and v_email.locked_until > now() then
      raise exception 'email_sending' using errcode = 'ORBSY';
    end if;
    update public.razorpay_purchase_emails e
       set status = 'pending',
           delivery_generation = e.delivery_generation + 1,
           attempt_count = 0,
           provider_email_id = null,
           accepted_at = null,
           delivered_at = null,
           locked_until = null,
           next_attempt_at = now(),
           last_error_code = null,
           updated_at = now()
     where e.order_id = v_order.id;
  else
    insert into public.razorpay_purchase_emails (order_id) values (v_order.id);
  end if;

  insert into public.razorpay_order_activity (order_id, creator_id, actor_id, activity_type, details)
  values (v_order.id, v_order.creator_id, v_user_id, 'download_links_resent',
          jsonb_build_object('available_downloads', v_available));

  return 'queued';
end;
$$;

revoke all on function public.request_my_order_download_links_resend(uuid) from public, anon;
grant execute on function public.request_my_order_download_links_resend(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 11. Platform-wide order reporting (admin only).
-- ---------------------------------------------------------------------------

create or replace function public.admin_list_checkout_orders(
  p_environment text,
  p_status text default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  order_id uuid,
  order_number text,
  created_at timestamptz,
  paid_at timestamptz,
  creator_id uuid,
  storefront_name text,
  storefront_username text,
  customer_name text,
  customer_email text,
  amount_paise integer,
  currency text,
  display_status text,
  platform_commission_amount_paise integer,
  item_count integer,
  items jsonb,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_cloverloop_admin() then
    raise exception 'admin_required' using errcode = '42501';
  end if;
  return query
  with base as (
    select o.*,
           public.checkout_order_display_status(o.order_status, o.payment_status, public.product_review_order_fully_refunded(o.id)) as status_label
      from public.razorpay_checkout_orders o
     where o.environment = p_environment
  )
  select b.id, b.order_number, b.created_at, b.paid_at, b.creator_id,
         s.store_name, s.username, b.customer_name, b.customer_email,
         b.amount_paise, b.currency, b.status_label, b.platform_commission_amount_paise,
         b.item_count, public.checkout_order_items_json(b.id),
         count(*) over ()
    from base b
    join public.creator_storefronts s on s.id = b.storefront_id
   where p_status is null or b.status_label = p_status
   order by b.created_at desc, b.id
   limit least(greatest(coalesce(p_limit, 50), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke all on function public.admin_list_checkout_orders(text, text, integer, integer) from public, anon;
grant execute on function public.admin_list_checkout_orders(text, text, integer, integer) to authenticated;
