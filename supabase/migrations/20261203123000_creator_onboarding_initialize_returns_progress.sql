drop function if exists public.initialize_my_creator_onboarding();

create function public.initialize_my_creator_onboarding()
returns public.creator_onboarding_progress
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  onboarding_progress public.creator_onboarding_progress;
begin
  if current_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  insert into public.creator_onboarding_progress (user_id)
  values (current_user_id)
  on conflict (user_id) do nothing;

  select *
    into onboarding_progress
  from public.creator_onboarding_progress
  where user_id = current_user_id;

  if not found then
    raise exception 'Creator onboarding progress could not be initialized'
      using errcode = 'P0002';
  end if;

  return onboarding_progress;
end;
$$;

revoke all on function public.initialize_my_creator_onboarding() from public, anon, service_role;
grant execute on function public.initialize_my_creator_onboarding() to authenticated;
