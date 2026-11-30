-- Auto DM waitlist: open to every creator, on any plan, to register interest. Auto DM itself is
-- still planned as a Pro Creator feature; that is enforced when the feature launches, not here.
-- The admin list now shows each creator's current plan.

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
    select w.*, coalesce(e.plan_key, 'free') as plan_key, e.founder_status
      from public.auto_dm_waitlist w
      left join public.plan_entitlements e on e.creator_id = w.creator_id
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
               'created_at', f.created_at, 'plan_key', f.plan_key, 'founder_status', f.founder_status
             ) order by f.created_at desc)
        from (select * from filtered order by created_at desc
              limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) f
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.join_auto_dm_waitlist(text, text) from public, anon;
grant execute on function public.join_auto_dm_waitlist(text, text) to authenticated;
revoke all on function public.admin_list_auto_dm_waitlist(text, text, integer, integer) from public, anon;
grant execute on function public.admin_list_auto_dm_waitlist(text, text, integer, integer) to authenticated;
