alter table public.storefront_products
  add column slug text;

do $$
declare
  product_row record;
  base_slug text;
  candidate_slug text;
  suffix integer;
begin
  for product_row in
    select id, storefront_id, name
    from public.storefront_products
    order by storefront_id, created_at, id
  loop
    base_slug := trim(both '-' from regexp_replace(lower(btrim(product_row.name)), '[^a-z0-9]+', '-', 'g'));
    if base_slug = '' then
      base_slug := 'product';
    end if;

    candidate_slug := base_slug;
    suffix := 2;
    while exists (
      select 1
      from public.storefront_products existing
      where existing.storefront_id = product_row.storefront_id
        and existing.slug = candidate_slug
    ) loop
      candidate_slug := base_slug || '-' || suffix::text;
      suffix := suffix + 1;
    end loop;

    update public.storefront_products
    set slug = candidate_slug
    where id = product_row.id;
  end loop;
end;
$$;

alter table public.storefront_products
  alter column slug set not null;

create unique index storefront_products_storefront_slug_uidx
  on public.storefront_products (storefront_id, slug);

create or replace function public.set_storefront_product_slug()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_slug text;
  candidate_slug text;
  suffix integer := 2;
begin
  if tg_op = 'UPDATE' then
    if old.first_listed_at is not null then
      new.slug := old.slug;
      return new;
    end if;
  end if;

  perform 1
  from public.creator_storefronts storefront
  where storefront.id = new.storefront_id
  for update;
  if not found then
    raise exception 'Storefront not found';
  end if;

  base_slug := trim(both '-' from regexp_replace(lower(btrim(new.name)), '[^a-z0-9]+', '-', 'g'));
  if base_slug = '' then
    base_slug := 'product';
  end if;

  candidate_slug := base_slug;
  while exists (
    select 1
    from public.storefront_products existing
    where existing.storefront_id = new.storefront_id
      and existing.slug = candidate_slug
      and existing.id <> new.id
  ) loop
    candidate_slug := base_slug || '-' || suffix::text;
    suffix := suffix + 1;
  end loop;

  new.slug := candidate_slug;
  return new;
end;
$$;

create trigger set_storefront_product_slug
  before insert or update of name on public.storefront_products
  for each row execute function public.set_storefront_product_slug();

revoke all on function public.set_storefront_product_slug() from public, anon, authenticated;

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
  product.is_featured,
  product.slug
from public.storefront_products product
join public.creator_storefronts storefront on storefront.id = product.storefront_id
where storefront.status = 'published'
  and storefront.deleted_at is null
  and product.is_active
  and product.deleted_at is null;

alter view public.published_storefront_products set (security_invoker = false);
revoke all on public.published_storefront_products from public, authenticated;
grant select on public.published_storefront_products to anon, authenticated;
