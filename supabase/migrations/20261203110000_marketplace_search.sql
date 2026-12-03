insert into public.storefront_reserved_usernames (username)
values ('marketplace')
on conflict (username) do nothing;

create extension if not exists pg_trgm with schema extensions;

create index if not exists storefront_products_marketplace_recent_idx
  on public.storefront_products ((coalesce(first_listed_at, created_at)) desc, id desc)
  where is_active and deleted_at is null and admin_unpublished_at is null;

create index if not exists storefront_products_marketplace_price_idx
  on public.storefront_products (price_paise, id)
  where is_active and deleted_at is null and admin_unpublished_at is null;

create index if not exists storefront_products_marketplace_name_idx
  on public.storefront_products (lower(name), id)
  where is_active and deleted_at is null and admin_unpublished_at is null;

create index if not exists storefront_products_marketplace_category_idx
  on public.storefront_products (
    lower(coalesce(nullif(btrim(category), ''), 'Other')),
    id
  )
  where is_active and deleted_at is null and admin_unpublished_at is null;

create index if not exists storefront_products_marketplace_search_idx
  on public.storefront_products
  using gin (
    lower(
      name || ' ' || description || ' ' ||
      coalesce(nullif(btrim(category), ''), 'Other') || ' ' ||
      coalesce(nullif(btrim(subcategory), ''), 'Digital Downloads')
    ) extensions.gin_trgm_ops
  )
  where is_active and deleted_at is null and admin_unpublished_at is null;

create index if not exists creator_storefronts_marketplace_search_idx
  on public.creator_storefronts
  using gin (
    lower(coalesce(nullif(btrim(published_snapshot ->> 'store_name'), ''), store_name))
    extensions.gin_trgm_ops
  )
  where status = 'published'
    and deleted_at is null
    and admin_unpublished_at is null
    and published_snapshot is not null;

create or replace function public.search_marketplace_products(
  p_query text default null,
  p_product_type text default 'all',
  p_category text default null,
  p_price_filter text default 'all',
  p_sort text default 'recent',
  p_page integer default 1
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_category text := nullif(btrim(coalesce(p_category, '')), '');
  v_product_type text := coalesce(p_product_type, 'all');
  v_price_filter text := coalesce(p_price_filter, 'all');
  v_sort text := coalesce(p_sort, 'recent');
  v_page integer := coalesce(p_page, 1);
  v_pattern text;
begin
  if v_query is not null and char_length(v_query) > 100 then
    raise exception 'search_query_too_long' using errcode = '22023';
  end if;
  if v_category is not null and char_length(v_category) > 50 then
    raise exception 'invalid_category' using errcode = '22023';
  end if;
  if v_product_type not in ('all', 'paid', 'lead_magnet')
     or v_price_filter not in ('all', 'free', 'paid')
     or v_sort not in ('recent', 'price_low', 'price_high', 'alphabetical')
     or v_page not between 1 and 100000 then
    raise exception 'invalid_filter' using errcode = '22023';
  end if;

  if v_query is not null then
    v_pattern := '%' || replace(replace(replace(lower(v_query), '!', '!!'), '%', '!%'), '_', '!_') || '%';
  end if;

  return (
    with eligible as not materialized (
      select
        product.id,
        product.name,
        product.description,
        coalesce(nullif(btrim(product.category), ''), 'Other') as category,
        coalesce(nullif(btrim(product.subcategory), ''), 'Digital Downloads') as subcategory,
        product.product_type,
        product.is_free,
        product.price_paise,
        product.cover_image_path,
        product.first_listed_at,
        product.created_at,
        coalesce(nullif(btrim(storefront.published_snapshot ->> 'username'), ''), storefront.username) as username,
        coalesce(nullif(btrim(storefront.published_snapshot ->> 'store_name'), ''), storefront.store_name) as store_name,
        storefront.published_snapshot ->> 'profile_image_path' as profile_image_path
      from public.storefront_products product
      join public.creator_storefronts storefront
        on storefront.id = product.storefront_id
       and storefront.user_id = product.user_id
      left join public.platform_account_status account
        on account.user_id = storefront.user_id
      where storefront.status = 'published'
        and storefront.deleted_at is null
        and storefront.admin_unpublished_at is null
        and storefront.published_snapshot is not null
        and coalesce(account.status, 'active') = 'active'
        and product.product_type = 'digital'
        and product.is_active
        and product.deleted_at is null
        and product.admin_unpublished_at is null
    ),
    categories as materialized (
      select distinct eligible.category
      from eligible
    ),
    filtered as materialized (
      select eligible.*
      from eligible
      where
        (v_query is null
          or lower(
            eligible.name || ' ' || eligible.description || ' ' ||
            eligible.category || ' ' || eligible.subcategory
          )
            like v_pattern escape '!'
          or lower(eligible.store_name) like v_pattern escape '!')
        and (v_category is null or lower(eligible.category) = lower(v_category))
        and (
          v_product_type = 'all'
          or (v_product_type = 'paid' and not eligible.is_free)
          or (v_product_type = 'lead_magnet' and eligible.is_free)
        )
        and (
          v_price_filter = 'all'
          or (v_price_filter = 'free' and eligible.is_free)
          or (v_price_filter = 'paid' and not eligible.is_free)
        )
    ),
    counted as (
      select count(*)::integer as total
      from filtered
    ),
    page_rows as (
      select
        filtered.*,
        row_number() over (
          order by
            case when v_sort = 'recent' then coalesce(filtered.first_listed_at, filtered.created_at) end desc nulls last,
            case when v_sort = 'price_low' then filtered.price_paise end asc nulls last,
            case when v_sort = 'price_high' then filtered.price_paise end desc nulls last,
            case when v_sort = 'alphabetical' then lower(filtered.name) end asc nulls last,
            filtered.id
        ) as row_order
      from filtered
      order by
        case when v_sort = 'recent' then coalesce(filtered.first_listed_at, filtered.created_at) end desc nulls last,
        case when v_sort = 'price_low' then filtered.price_paise end asc nulls last,
        case when v_sort = 'price_high' then filtered.price_paise end desc nulls last,
        case when v_sort = 'alphabetical' then lower(filtered.name) end asc nulls last,
        filtered.id
      limit 20
      offset (v_page - 1) * 20
    )
    select jsonb_build_object(
      'total', counted.total,
      'page', v_page,
      'page_size', 20,
      'categories', coalesce(
        (select jsonb_agg(categories.category order by lower(categories.category), categories.category) from categories),
        '[]'::jsonb
      ),
      'items', coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'id', page_rows.id,
              'name', page_rows.name,
              'description', page_rows.description,
              'category', page_rows.category,
              'subcategory', page_rows.subcategory,
              'product_type', page_rows.product_type,
              'is_free', page_rows.is_free,
              'price_paise', page_rows.price_paise,
              'cover_image_path', page_rows.cover_image_path,
              'username', page_rows.username,
              'store_name', page_rows.store_name,
              'profile_image_path', page_rows.profile_image_path
            )
            order by page_rows.row_order
          )
          from page_rows
        ),
        '[]'::jsonb
      )
    )
    from counted
  );
end;
$$;

revoke all on function public.search_marketplace_products(text, text, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.search_marketplace_products(text, text, text, text, text, integer)
  to anon, authenticated;
