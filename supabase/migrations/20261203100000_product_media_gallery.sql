create or replace function public.storefront_product_media_is_valid(requested_media jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when pg_catalog.jsonb_typeof(requested_media) is distinct from 'array' then false
    else
      pg_catalog.jsonb_array_length(requested_media) <= 5
      and (
        select pg_catalog.count(*) filter (where value ->> 'type' = 'image') <= 4
          and pg_catalog.count(*) filter (where value ->> 'type' = 'video') <= 1
          and pg_catalog.count(*) filter (where value ->> 'type' = 'image')
            = pg_catalog.count(distinct value ->> 'path')
            filter (where value ->> 'type' = 'image')
        from pg_catalog.jsonb_array_elements(requested_media) with ordinality as item(value, position)
      )
      and not exists (
        select 1
        from pg_catalog.jsonb_array_elements(requested_media) with ordinality as item(value, position)
        where pg_catalog.jsonb_typeof(value) is distinct from 'object'
          or pg_catalog.jsonb_typeof(value -> 'position') is distinct from 'number'
          or value ->> 'position' is distinct from position::text
          or (value ->> 'type' is distinct from 'image' and value ->> 'type' is distinct from 'video')
          or value ->> 'type' = 'image'
            and (
              pg_catalog.jsonb_typeof(value -> 'path') is distinct from 'string'
              or not coalesce(value ->> 'path' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$', false)
            )
          or value ->> 'type' = 'video'
            and not (
              value ->> 'provider' is not distinct from 'youtube'
              and coalesce(value ->> 'video_id' ~ '^[A-Za-z0-9_-]{11}$', false)
              and value ->> 'original_url' is not distinct from 'https://www.youtube.com/watch?v=' || (value ->> 'video_id')
              or value ->> 'provider' is not distinct from 'instagram'
              and coalesce(value ->> 'video_id' ~ '^[A-Za-z0-9_-]{5,15}$', false)
              and (
                value ->> 'original_url' is not distinct from 'https://www.instagram.com/p/' || (value ->> 'video_id') || '/'
                or value ->> 'original_url' is not distinct from 'https://www.instagram.com/reel/' || (value ->> 'video_id') || '/'
              )
            )
      )
  end;
$$;

revoke all on function public.storefront_product_media_is_valid(jsonb) from public, anon, authenticated;
grant execute on function public.storefront_product_media_is_valid(jsonb) to service_role;

alter table public.storefront_products
  add column media jsonb not null default '[]'::jsonb
  check (public.storefront_product_media_is_valid(media));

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
          where product.deleted_at is null
            and (
              product.cover_image_path = requested_path
              or exists (
                select 1
                from jsonb_array_elements(coalesce(product.media, '[]'::jsonb)) as item(value)
                where item.value ->> 'type' = 'image'
                  and item.value ->> 'path' = requested_path
              )
            )
        )
        or exists (
          select 1 from public.creator_events event
          where event.cover_image_path = requested_path
        )
      )
  );
$$;

create or replace function public.sync_storefront_product_cover_assets()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    update public.storefront_assets asset
    set is_referenced = public.storefront_asset_is_referenced(asset.path)
    where asset.path = old.cover_image_path
      or asset.path in (
        select item.value ->> 'path'
        from jsonb_array_elements(coalesce(old.media, '[]'::jsonb)) as item(value)
        where item.value ->> 'type' = 'image'
      );
  end if;

  update public.storefront_assets asset
  set is_referenced = public.storefront_asset_is_referenced(asset.path)
  where asset.path = new.cover_image_path
    or asset.path in (
      select item.value ->> 'path'
      from jsonb_array_elements(coalesce(new.media, '[]'::jsonb)) as item(value)
      where item.value ->> 'type' = 'image'
    );
  return new;
end;
$$;

drop trigger if exists sync_storefront_product_cover_assets on public.storefront_products;
create trigger sync_storefront_product_cover_assets
  after insert or update of cover_image_path, media, deleted_at on public.storefront_products
  for each row execute function public.sync_storefront_product_cover_assets();

create or replace function public.save_storefront_product_media(
  requested_product_id uuid,
  requested_media jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  product public.storefront_products%rowtype;
  item jsonb;
  first_image_path text;
begin
  if current_user_id is null then
    raise exception 'Authentication required';
  end if;
  if not public.storefront_product_media_is_valid(requested_media) then
    raise exception 'Invalid product media';
  end if;

  select * into product
  from public.storefront_products
  where id = requested_product_id
    and user_id = current_user_id
    and deleted_at is null
  for update;
  if not found then
    raise exception 'Product not found';
  end if;
  if not exists (
    select 1
    from public.creator_storefronts storefront
    where storefront.id = product.storefront_id
      and storefront.user_id = current_user_id
      and storefront.status <> 'deletion_pending'
  ) then
    raise exception 'Storefront not found';
  end if;

  for item in select value from jsonb_array_elements(requested_media) as media(value)
  loop
    if item ->> 'type' = 'image' and not exists (
      select 1
      from public.storefront_assets asset
      where asset.path = item ->> 'path'
        and asset.user_id = current_user_id
        and asset.storefront_id = product.storefront_id
    ) then
      raise exception 'Invalid product image';
    end if;
  end loop;

  select value ->> 'path' into first_image_path
  from jsonb_array_elements(requested_media) with ordinality as item(value, position)
  where value ->> 'type' = 'image'
  order by position
  limit 1;

  update public.storefront_products
  set media = requested_media,
      cover_image_path = first_image_path
  where id = requested_product_id
    and user_id = current_user_id;
end;
$$;

revoke all on function public.save_storefront_product_media(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_storefront_product_media(uuid, jsonb) to authenticated;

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
  end as compare_at_price_paise,
  product.media
from public.storefront_products product
join public.creator_storefronts storefront on storefront.id = product.storefront_id
where storefront.status = 'published'
  and storefront.deleted_at is null
  and product.is_active
  and product.deleted_at is null;

revoke all on public.published_storefront_products from public, authenticated;
grant select on public.published_storefront_products to anon, authenticated;
