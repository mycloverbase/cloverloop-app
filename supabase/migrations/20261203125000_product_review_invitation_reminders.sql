alter table public.product_review_invitations
  add column reminder_eligible_at timestamptz,
  add column reminder_status text not null default 'not_scheduled'
    check (reminder_status in ('not_scheduled', 'scheduled', 'processing', 'accepted', 'delivered', 'failed', 'skipped', 'suppressed')),
  add column reminder_skip_reason text
    check (
      reminder_skip_reason is null
      or reminder_skip_reason in ('order_not_paid', 'refunded', 'product_unavailable', 'already_reviewed', 'delivery_failed')
    ),
  add column reminder_generation integer not null default 0 check (reminder_generation >= 0),
  add column reminder_attempt_count integer not null default 0 check (reminder_attempt_count >= 0),
  add column reminder_provider_email_id text unique
    check (reminder_provider_email_id is null or char_length(reminder_provider_email_id) <= 200),
  add column reminder_accepted_at timestamptz,
  add column reminder_delivered_at timestamptz,
  add column reminder_next_attempt_at timestamptz,
  add column reminder_locked_until timestamptz,
  add column reminder_last_error_code text
    check (reminder_last_error_code is null or char_length(reminder_last_error_code) <= 80),
  add constraint product_review_reminders_schedule_check
    check (
      (reminder_status = 'not_scheduled'
        and reminder_eligible_at is null
        and reminder_next_attempt_at is null)
      or
      (reminder_status <> 'not_scheduled'
        and reminder_eligible_at is not null
        and reminder_next_attempt_at is not null)
    ),
  add constraint product_review_reminders_lock_check
    check ((reminder_status = 'processing') = (reminder_locked_until is not null)),
  add constraint product_review_reminders_skip_check
    check ((reminder_status = 'skipped') = (reminder_skip_reason is not null)),
  add constraint product_review_reminders_delivery_check
    check ((reminder_status = 'delivered') = (reminder_delivered_at is not null)),
  add constraint product_review_reminders_provider_check
    check (reminder_status not in ('accepted', 'delivered', 'suppressed') or reminder_provider_email_id is not null);

create index product_review_reminders_due_idx
  on public.product_review_invitations (environment, reminder_next_attempt_at)
  where reminder_status in ('scheduled', 'failed', 'processing');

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
      customer_email, paid_at, eligible_at, next_attempt_at,
      reminder_eligible_at, reminder_status, reminder_next_attempt_at
    )
    select
      new.id, i.id, new.environment, i.creator_id, i.storefront_id, i.product_id,
      new.customer_email, new.paid_at,
      new.paid_at + interval '3 days', new.paid_at + interval '3 days',
      new.paid_at + interval '5 days', 'scheduled', new.paid_at + interval '5 days'
    from public.razorpay_checkout_order_items i
    where i.order_id = new.id
    on conflict on constraint product_review_invitations_order_product_key do nothing;
  end if;
  return new;
end;
$$;

revoke all on function public.enqueue_product_review_invitation() from public, anon, authenticated;

create or replace function public.claim_product_review_reminders(
  p_environment text,
  p_batch_size integer default 10
)
returns table (
  invitation_id uuid,
  delivery_generation integer,
  reminder_generation integer,
  token_hash text,
  customer_email text,
  customer_name text,
  product_name text,
  creator_name text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit integer := least(greatest(coalesce(p_batch_size, 10), 1), 100);
begin
  if p_environment is null or p_environment not in ('test', 'live') then
    raise exception 'invalid_review_invitation_environment' using errcode = '22023';
  end if;

  with due as (
    select reminder.id,
           case
             when order_row.order_status <> 'paid' then 'order_not_paid'
             when public.product_review_order_fully_refunded(order_row.id) then 'refunded'
             when product.deleted_at is not null then 'product_unavailable'
             when invitation.token_used_at is not null
               or exists (
                 select 1
                   from public.product_reviews review
                  where review.product_id = invitation.product_id
                    and review.buyer_key = public.product_review_buyer_key(invitation.customer_email)
               ) then 'already_reviewed'
             when invitation.status = 'skipped' then coalesce(invitation.skip_reason, 'delivery_failed')
             when invitation.status = 'suppressed' then 'delivery_failed'
             when invitation.status in ('accepted', 'delivered')
               and (
                 invitation.token_hash is null
                 or invitation.token_expires_at is null
                 or invitation.token_expires_at <= now()
               ) then 'delivery_failed'
           end as reason
      from public.product_review_invitations invitation
      join public.razorpay_checkout_orders order_row on order_row.id = invitation.order_id
      join public.storefront_products product on product.id = invitation.product_id
     where invitation.environment = p_environment
       and invitation.reminder_status in ('scheduled', 'failed', 'processing')
       and invitation.reminder_eligible_at <= now()
       and (
         (invitation.reminder_status in ('scheduled', 'failed') and invitation.reminder_next_attempt_at <= now())
         or (invitation.reminder_status = 'processing' and invitation.reminder_locked_until <= now())
       )
  )
  update public.product_review_invitations reminder
     set reminder_status = 'skipped',
         reminder_skip_reason = due.reason,
         reminder_locked_until = null,
         reminder_last_error_code = due.reason,
         updated_at = now()
    from due
   where reminder.id = due.id
     and due.reason is not null;

  update public.product_review_invitations reminder
     set reminder_status = 'skipped',
         reminder_skip_reason = 'product_unavailable',
         reminder_locked_until = null,
         reminder_last_error_code = 'product_unavailable',
         updated_at = now()
    from public.storefront_products product, public.creator_storefronts storefront
   where product.id = reminder.product_id
     and storefront.id = reminder.storefront_id
     and reminder.environment = p_environment
     and reminder.reminder_status in ('scheduled', 'failed', 'processing')
     and reminder.reminder_eligible_at <= now()
     and (
       (reminder.reminder_status in ('scheduled', 'failed') and reminder.reminder_next_attempt_at <= now())
       or (reminder.reminder_status = 'processing' and reminder.reminder_locked_until <= now())
     )
     and (not product.is_active or storefront.status <> 'published' or storefront.deleted_at is not null)
     and reminder.reminder_eligible_at < now() - interval '30 days';

  update public.product_review_invitations reminder
     set reminder_status = case when reminder.reminder_status = 'processing' then 'failed' else reminder.reminder_status end,
         reminder_locked_until = null,
         reminder_next_attempt_at = now() + interval '1 day',
         reminder_last_error_code = 'product_temporarily_unavailable',
         updated_at = now()
    from public.storefront_products product, public.creator_storefronts storefront
   where product.id = reminder.product_id
     and storefront.id = reminder.storefront_id
     and reminder.environment = p_environment
     and reminder.reminder_status in ('scheduled', 'failed', 'processing')
     and reminder.reminder_eligible_at <= now()
     and (
       (reminder.reminder_status in ('scheduled', 'failed') and reminder.reminder_next_attempt_at <= now())
       or (reminder.reminder_status = 'processing' and reminder.reminder_locked_until <= now())
     )
     and (not product.is_active or storefront.status <> 'published' or storefront.deleted_at is not null);

  update public.product_review_invitations reminder
     set reminder_status = 'skipped',
         reminder_skip_reason = 'delivery_failed',
         reminder_locked_until = null,
         reminder_last_error_code = 'invitation_not_delivered',
         updated_at = now()
    from public.product_review_invitations invitation
   where invitation.id = reminder.id
     and reminder.environment = p_environment
     and reminder.reminder_status in ('scheduled', 'failed', 'processing')
     and reminder.reminder_eligible_at <= now()
     and (
       (reminder.reminder_status in ('scheduled', 'failed') and reminder.reminder_next_attempt_at <= now())
       or (reminder.reminder_status = 'processing' and reminder.reminder_locked_until <= now())
     )
     and invitation.status not in ('accepted', 'delivered', 'skipped', 'suppressed')
     and reminder.reminder_eligible_at < now() - interval '30 days';

  update public.product_review_invitations reminder
     set reminder_status = case when reminder.reminder_status = 'processing' then 'failed' else reminder.reminder_status end,
         reminder_locked_until = null,
         reminder_next_attempt_at = now() + interval '1 day',
         reminder_last_error_code = 'invitation_not_delivered',
         updated_at = now()
    from public.product_review_invitations invitation
   where invitation.id = reminder.id
     and reminder.environment = p_environment
     and reminder.reminder_status in ('scheduled', 'failed', 'processing')
     and reminder.reminder_eligible_at <= now()
     and (
       (reminder.reminder_status in ('scheduled', 'failed') and reminder.reminder_next_attempt_at <= now())
       or (reminder.reminder_status = 'processing' and reminder.reminder_locked_until <= now())
     )
     and invitation.status not in ('accepted', 'delivered', 'skipped', 'suppressed');

  return query
  with candidates as (
    select reminder.id
      from public.product_review_invitations reminder
      join public.razorpay_checkout_orders order_row on order_row.id = reminder.order_id
      join public.storefront_products product on product.id = reminder.product_id
      join public.creator_storefronts storefront on storefront.id = reminder.storefront_id
     where reminder.environment = p_environment
       and reminder.reminder_status in ('scheduled', 'failed', 'processing')
       and reminder.reminder_eligible_at <= now()
       and (
         (reminder.reminder_status in ('scheduled', 'failed') and reminder.reminder_next_attempt_at <= now())
         or (reminder.reminder_status = 'processing' and reminder.reminder_locked_until <= now())
       )
       and reminder.status in ('accepted', 'delivered')
       and reminder.token_hash is not null
       and reminder.token_expires_at > now()
       and reminder.token_used_at is null
       and order_row.order_status = 'paid'
       and not public.product_review_order_fully_refunded(order_row.id)
       and product.is_active
       and product.deleted_at is null
       and storefront.status = 'published'
       and storefront.deleted_at is null
       and not exists (
         select 1
           from public.product_reviews review
          where review.product_id = reminder.product_id
            and review.buyer_key = public.product_review_buyer_key(reminder.customer_email)
       )
     order by reminder.reminder_next_attempt_at, reminder.created_at
     for update of reminder skip locked
     limit v_limit
  ),
  claimed as (
    update public.product_review_invitations reminder
       set reminder_status = 'processing',
           reminder_attempt_count = reminder.reminder_attempt_count + 1,
           reminder_locked_until = now() + interval '5 minutes',
           reminder_last_error_code = null,
           updated_at = now()
      from candidates candidate
     where reminder.id = candidate.id
     returning reminder.id, reminder.reminder_generation
  )
  select invitation.id,
         invitation.delivery_generation,
         claimed.reminder_generation,
         invitation.token_hash,
         order_row.customer_email,
         order_row.customer_name,
         product.name,
         storefront.store_name
    from claimed
    join public.product_review_invitations invitation on invitation.id = claimed.id
    join public.razorpay_checkout_orders order_row on order_row.id = invitation.order_id
    join public.storefront_products product on product.id = invitation.product_id
    join public.creator_storefronts storefront on storefront.id = invitation.storefront_id;
end;
$$;

revoke all on function public.claim_product_review_reminders(text, integer) from public, anon, authenticated;
grant execute on function public.claim_product_review_reminders(text, integer) to service_role;

create or replace function public.finish_product_review_reminder_delivery(
  p_invitation_id uuid,
  p_reminder_generation integer,
  p_status text,
  p_provider_email_id text default null,
  p_error_code text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_event_type text;
begin
  if p_status not in ('accepted', 'failed')
     or (p_status = 'accepted' and (p_provider_email_id is null or char_length(p_provider_email_id) > 200)) then
    raise exception 'invalid_product_review_reminder_delivery_state' using errcode = '22023';
  end if;

  if p_status = 'accepted' then
    update public.product_review_invitations reminder
       set reminder_status = 'accepted',
           reminder_provider_email_id = p_provider_email_id,
           reminder_accepted_at = now(),
           reminder_locked_until = null,
           reminder_last_error_code = null,
           updated_at = now()
     where reminder.id = p_invitation_id
       and reminder.reminder_generation = p_reminder_generation
       and reminder.reminder_status = 'processing';
    if not found then return false; end if;

    update public.resend_review_invitation_events event
       set invitation_id = p_invitation_id
     where event.provider_email_id = p_provider_email_id
       and event.invitation_id is null;

    select event.event_type
      into v_event_type
      from public.resend_review_invitation_events event
     where event.invitation_id = p_invitation_id
       and event.provider_email_id = p_provider_email_id
     order by event.created_at desc
     limit 1;

    if v_event_type = 'email.delivered' then
      update public.product_review_invitations
         set reminder_status = 'delivered', reminder_delivered_at = now(), updated_at = now()
       where id = p_invitation_id and reminder_status = 'accepted';
    elsif v_event_type = 'email.complained' then
      update public.product_review_invitations
         set reminder_status = 'suppressed', reminder_last_error_code = 'resend_complaint', updated_at = now()
       where id = p_invitation_id and reminder_status = 'accepted';
    elsif v_event_type = 'email.bounced' then
      update public.product_review_invitations
         set reminder_status = 'skipped',
             reminder_skip_reason = 'delivery_failed',
             reminder_last_error_code = 'resend_bounced',
             updated_at = now()
       where id = p_invitation_id and reminder_status = 'accepted';
    elsif v_event_type = 'email.failed' then
      update public.product_review_invitations
         set reminder_status = case when reminder_attempt_count >= 6 then 'skipped' else 'failed' end,
             reminder_skip_reason = case when reminder_attempt_count >= 6 then 'delivery_failed' else null end,
             reminder_generation = reminder_generation + 1,
             reminder_provider_email_id = null,
             reminder_accepted_at = null,
             reminder_locked_until = null,
             reminder_next_attempt_at = now() + interval '1 hour',
             reminder_last_error_code = 'resend_delivery_failed',
             updated_at = now()
       where id = p_invitation_id and reminder_status = 'accepted';
    end if;
    return true;
  end if;

  update public.product_review_invitations reminder
     set reminder_status = case when reminder_attempt_count >= 6 then 'skipped' else 'failed' end,
         reminder_skip_reason = case when reminder_attempt_count >= 6 then 'delivery_failed' else null end,
         reminder_next_attempt_at = now() + make_interval(secs => least(
           86400,
           (900 * power(2, least(greatest(reminder_attempt_count - 1, 0), 7)))::integer
         )),
         reminder_locked_until = null,
         reminder_last_error_code = left(coalesce(nullif(p_error_code, ''), 'resend_request_failed'), 80),
         updated_at = now()
   where reminder.id = p_invitation_id
     and reminder.reminder_generation = p_reminder_generation
     and reminder.reminder_status = 'processing';
  return found;
end;
$$;

revoke all on function public.finish_product_review_reminder_delivery(uuid, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.finish_product_review_reminder_delivery(uuid, integer, text, text, text)
  to service_role;

create or replace function public.record_resend_review_invitation_event(
  p_event_id text,
  p_event_type text,
  p_invitation_id uuid,
  p_provider_email_id text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invitation_id uuid;
begin
  if p_event_id is null
     or char_length(p_event_id) not between 1 and 200
     or p_event_type not in ('email.delivered', 'email.bounced', 'email.failed', 'email.complained')
     or (p_provider_email_id is not null and char_length(p_provider_email_id) > 200) then
    raise exception 'invalid_resend_review_invitation_event' using errcode = '22023';
  end if;

  insert into public.resend_review_invitation_events (event_id, event_type, invitation_id, provider_email_id)
  values (p_event_id, p_event_type, null, p_provider_email_id)
  on conflict (event_id) do nothing;
  if not found then return true; end if;

  select invitation.id
    into v_invitation_id
    from public.product_review_invitations invitation
   where p_provider_email_id is not null
     and invitation.provider_email_id = p_provider_email_id
     and (p_invitation_id is null or invitation.id = p_invitation_id)
   for update;
  if found then
    update public.resend_review_invitation_events
       set invitation_id = v_invitation_id
     where event_id = p_event_id;

    if p_event_type = 'email.delivered' then
      update public.product_review_invitations
         set status = 'delivered', delivered_at = now(), locked_until = null, updated_at = now()
       where id = v_invitation_id and status = 'accepted';
    elsif p_event_type = 'email.complained' then
      update public.product_review_invitations
         set status = 'suppressed', delivered_at = null, locked_until = null,
             last_error_code = 'resend_complaint', updated_at = now()
       where id = v_invitation_id and status in ('accepted', 'delivered');
    elsif p_event_type = 'email.bounced' then
      update public.product_review_invitations
         set status = 'skipped', skip_reason = 'delivery_failed', delivered_at = null, locked_until = null,
             last_error_code = 'resend_bounced', updated_at = now()
       where id = v_invitation_id and status in ('accepted', 'delivered');
    else
      update public.product_review_invitations
         set status = case when attempt_count >= 6 then 'skipped' else 'failed' end,
             skip_reason = case when attempt_count >= 6 then 'delivery_failed' else null end,
             delivery_generation = delivery_generation + 1,
             provider_email_id = null,
             token_hash = null,
             token_expires_at = null,
             accepted_at = null,
             delivered_at = null,
             locked_until = null,
             next_attempt_at = now() + interval '1 hour',
             last_error_code = 'resend_delivery_failed',
             updated_at = now()
       where id = v_invitation_id
         and status = 'accepted'
         and token_used_at is null;
    end if;
    return true;
  end if;

  select reminder.id
    into v_invitation_id
    from public.product_review_invitations reminder
   where p_provider_email_id is not null
     and reminder.reminder_provider_email_id = p_provider_email_id
     and (p_invitation_id is null or reminder.id = p_invitation_id)
   for update;
  if not found then return true; end if;

  update public.resend_review_invitation_events
     set invitation_id = v_invitation_id
   where event_id = p_event_id;

  if p_event_type = 'email.delivered' then
    update public.product_review_invitations
       set reminder_status = 'delivered',
           reminder_delivered_at = now(),
           reminder_locked_until = null,
           updated_at = now()
     where id = v_invitation_id and reminder_status = 'accepted';
  elsif p_event_type = 'email.complained' then
    update public.product_review_invitations
       set reminder_status = 'suppressed',
           reminder_delivered_at = null,
           reminder_locked_until = null,
           reminder_last_error_code = 'resend_complaint',
           updated_at = now()
     where id = v_invitation_id and reminder_status in ('accepted', 'delivered');
  elsif p_event_type = 'email.bounced' then
    update public.product_review_invitations
       set reminder_status = 'skipped',
           reminder_skip_reason = 'delivery_failed',
           reminder_delivered_at = null,
           reminder_locked_until = null,
           reminder_last_error_code = 'resend_bounced',
           updated_at = now()
     where id = v_invitation_id and reminder_status in ('accepted', 'delivered');
  else
    update public.product_review_invitations
       set reminder_status = case when reminder_attempt_count >= 6 then 'skipped' else 'failed' end,
           reminder_skip_reason = case when reminder_attempt_count >= 6 then 'delivery_failed' else null end,
           reminder_generation = reminder_generation + 1,
           reminder_provider_email_id = null,
           reminder_accepted_at = null,
           reminder_delivered_at = null,
           reminder_locked_until = null,
           reminder_next_attempt_at = now() + interval '1 hour',
           reminder_last_error_code = 'resend_delivery_failed',
           updated_at = now()
     where id = v_invitation_id
       and reminder_status = 'accepted';
  end if;
  return true;
end;
$$;

revoke all on function public.record_resend_review_invitation_event(text, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.record_resend_review_invitation_event(text, text, uuid, text)
  to service_role;
