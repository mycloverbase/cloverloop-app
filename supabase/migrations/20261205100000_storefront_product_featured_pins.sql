alter table public.storefront_products
  add column is_featured boolean not null default false;

create index storefront_products_featured_idx
  on public.storefront_products (storefront_id)
  where is_featured and deleted_at is null;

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
  product.media,
  product.is_featured
from public.storefront_products product
join public.creator_storefronts storefront on storefront.id = product.storefront_id
where storefront.status = 'published'
  and storefront.deleted_at is null
  and product.is_active
  and product.deleted_at is null;

alter view public.published_storefront_products set (security_invoker = false);
revoke all on public.published_storefront_products from public, authenticated;
grant select on public.published_storefront_products to anon, authenticated;

create or replace function public.set_storefront_product_featured(
  requested_product_id uuid,
  requested_is_featured boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  requested_storefront_id uuid;
  featured_count integer;
begin
  if current_user_id is null then
    raise exception 'Authentication required';
  end if;
  if requested_product_id is null or requested_is_featured is null then
    raise exception 'Invalid featured product request';
  end if;

  select product.storefront_id into requested_storefront_id
  from public.storefront_products product
  where product.id = requested_product_id
    and product.user_id = current_user_id
    and product.deleted_at is null
  for update;
  if not found then
    raise exception 'Product not found';
  end if;

  perform 1
  from public.creator_storefronts storefront
  where storefront.id = requested_storefront_id
    and storefront.user_id = current_user_id
    and storefront.deleted_at is null
    and storefront.status <> 'deletion_pending'
  for update;
  if not found then
    raise exception 'Storefront not found';
  end if;

  if requested_is_featured then
    select count(*) into featured_count
    from public.storefront_products product
    where product.storefront_id = requested_storefront_id
      and product.is_featured
      and product.deleted_at is null
      and product.id <> requested_product_id;
    if featured_count >= 2 then
      raise exception 'Featured product limit reached';
    end if;
  end if;

  update public.storefront_products
  set is_featured = requested_is_featured
  where id = requested_product_id
    and user_id = current_user_id
    and deleted_at is null;

  return requested_storefront_id;
end;
$$;

revoke all on function public.set_storefront_product_featured(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.set_storefront_product_featured(uuid, boolean)
  to authenticated;
