-- M8-B09 — a payment recorded against a recurring rule.
--
-- An ordinary transaction, written only while the rule is still the one the
-- action checked. The dedupe matches a payment to its bill by the rule's
-- period, which comes from start_on and frequency, and those are locked only
-- once a payment exists (recurring_schedule_locked_when_paid). So a change
-- committed between the action's check and its insert would leave a payment
-- that settles a different bill. The function holds the rule from the
-- comparison until the payment exists: a change either comes first and is seen
-- here, or waits and is refused by the lock.
--
-- `for no key update`, not `for share`: two payments must exclude each other
-- too, so that the second of a double tap sees the first and is refused
-- (23505) unless p_allow_duplicate. No constraint can do this, because a bill
-- paid in two parts is legitimate.
--
-- security INVOKER: the caller's policies on transactions, and the triggers,
-- decide the insert as they do any other. A rule that is missing, another
-- user's, or changed raises P0002 alike.

create function public.record_recurring_payment(
  p_rule_id uuid,
  p_occurrence_on date,
  p_start_on date,
  p_frequency public.recurrence_frequency,
  p_type public.transaction_type,
  p_account_id uuid,
  p_amount_minor bigint,
  p_currency text,
  p_occurred_on date,
  p_allow_duplicate boolean,
  p_category_id uuid default null,
  p_description text default null
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
begin
  if v_user is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  perform 1
    from public.recurring_transactions r
   where r.id = p_rule_id
     and r.user_id = v_user
     and r.type = p_type
     and r.start_on = p_start_on
     and r.frequency = p_frequency
     for no key update;
  if not found then
    raise exception 'recurring rule missing or changed' using errcode = 'P0002';
  end if;

  if not p_allow_duplicate and exists (
    select 1 from public.transactions t
     where t.recurring_transaction_id = p_rule_id
       and t.recurring_occurrence_on = p_occurrence_on
  ) then
    raise exception 'occurrence already recorded' using errcode = '23505';
  end if;

  insert into public.transactions (
    user_id, account_id, category_id, type, amount_minor, currency,
    occurred_on, description, recurring_transaction_id, recurring_occurrence_on
  )
  values (
    v_user, p_account_id, p_category_id, p_type, p_amount_minor, p_currency,
    p_occurred_on, p_description, p_rule_id, p_occurrence_on
  )
  returning id into v_id;
  return v_id;
end;
$$;

comment on function public.record_recurring_payment(uuid, date, date, public.recurrence_frequency, public.transaction_type, uuid, bigint, text, date, boolean, uuid, text) is
  'A payment that settles one occurrence of a recurring rule, refused (P0002) unless the rule still has the type, start date and frequency given, and (23505) if the occurrence is already paid and no duplicate is allowed. Security invoker. M8-B09.';

revoke execute on function public.record_recurring_payment(uuid, date, date, public.recurrence_frequency, public.transaction_type, uuid, bigint, text, date, boolean, uuid, text)
  from public, anon;
grant execute on function public.record_recurring_payment(uuid, date, date, public.recurrence_frequency, public.transaction_type, uuid, bigint, text, date, boolean, uuid, text)
  to authenticated;
