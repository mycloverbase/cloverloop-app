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
           case
             when e.plan_key = 'creator' and e.founder_status = 'active' then 'founding_creator'
             else coalesce(e.plan_key, 'free')
           end as plan_key,
           e.founder_status,
           coalesce(e.platform_fee_percentage, 0)::numeric as platform_fee_percentage,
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
               'created_at', pg.created_at, 'plan_key', pg.plan_key, 'founder_status', pg.founder_status,
               'platform_fee_percentage', pg.platform_fee_percentage, 'storefront_status', pg.storefront_status,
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
    'plan_key', case
      when e.plan_key = 'creator' and e.founder_status = 'active' then 'founding_creator'
      else coalesce(e.plan_key, 'free')
    end,
    'founder_status', e.founder_status,
    'platform_fee_percentage', coalesce(e.platform_fee_percentage, 0),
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
