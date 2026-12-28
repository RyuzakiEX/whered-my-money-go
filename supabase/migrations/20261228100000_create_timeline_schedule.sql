-- M8-B06 — what the Money Timeline is built from, in one call.
--
-- 1. scheduled_movements: which future-dated transactions move the spendable
--    accounts, and which way. It was the `items` query inside
--    safe_to_spend_schedule (20261215090000 explains each rule). Safe to Spend
--    and the Timeline now both read it, so they cannot disagree about a
--    transfer or a card.
-- 2. safe_to_spend_schedule: reads it. Nothing it returns changes.
-- 3. timeline_schedule: the scheduled rows, the recurring rules that can fire
--    in the horizon, and the payments that already settle one of them.
--
-- All security invoker (the default): the caller's RLS applies.
create function public.scheduled_movements(p_today date, p_until date)
returns table (
  id uuid,
  occurred_on date,
  amount_minor bigint,
  currency character(3),
  description text,
  category_name text,
  to_account_name text,
  direction text,
  is_debt_payment boolean,
  account_id uuid,
  category_id uuid,
  recurring_transaction_id uuid
)
language sql
stable
set search_path = ''
as $$
  with spendable as (
    select a.id, a.type
      from public.accounts a
     where a.user_id = (select auth.uid())
       and a.archived_at is null
       and not a.exclude_from_safe_to_spend
  ),
  upcoming as (
    select t.id, t.account_id, t.category_id, t.type, t.amount_minor,
           t.currency, t.occurred_on, t.description, t.transfer_group_id,
           t.recurring_transaction_id, s.type as account_type
      from public.transactions t
      join spendable s on s.id = t.account_id
     where t.user_id = (select auth.uid())
       and t.occurred_on > p_today
       and t.occurred_on <= p_until
       -- An incoming leg is never an item: money coming back from an excluded
       -- account does not count until it happens.
       and t.transfer_direction is distinct from 'in'
  )
  select u.id, u.occurred_on, u.amount_minor, u.currency, u.description,
         k.name, null::text,
         case when u.type = 'income' then 'in' else 'out' end,
         -- The MVP's debt model: an expense on a credit card is a payment
         -- due on it (docs/domain/safe-to-spend.md#debtpayments).
         u.type = 'expense' and u.account_type = 'credit_card',
         u.account_id, u.category_id, u.recurring_transaction_id
    from upcoming u
    left join public.categories k on k.id = u.category_id
   where u.type <> 'transfer'
  union all
  select u.id, u.occurred_on, u.amount_minor, u.currency, u.description,
         null, d.name, 'out',
         -- Paying a card the user left out of Safe to Spend.
         d.type = 'credit_card',
         u.account_id, null, null
    from upcoming u
    join public.transactions i
      on i.transfer_group_id = u.transfer_group_id
     and i.transfer_direction = 'in'
     and i.user_id = (select auth.uid())
    join public.accounts d on d.id = i.account_id
   where u.type = 'transfer'
     and not exists (select 1 from spendable s where s.id = i.account_id);
$$;

comment on function public.scheduled_movements(date, date) is
  'M8-B06: the future-dated transactions after p_today and up to p_until that '
  'move the spendable accounts. The one definition Safe to Spend and the Money '
  'Timeline share. Security invoker: RLS applies.';

revoke execute on function public.scheduled_movements(date, date) from public, anon;
grant execute on function public.scheduled_movements(date, date) to authenticated;

create or replace function public.safe_to_spend_schedule(
  p_today date,
  p_period_start date,
  p_period_end date
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with spendable as (
    select a.id
      from public.accounts a
     where a.user_id = (select auth.uid())
       and a.archived_at is null
       and not a.exclude_from_safe_to_spend
  )
  select pg_catalog.jsonb_build_object(
    'scheduled', coalesce((
      select pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', n.id,
                 'occurred_on', n.occurred_on,
                 'amount_minor', n.amount_minor,
                 'currency', n.currency,
                 'description', n.description,
                 'category_name', n.category_name,
                 'to_account_name', n.to_account_name,
                 'direction', n.direction,
                 'is_debt_payment', n.is_debt_payment
               )
               order by n.occurred_on, n.id
             )
        from public.scheduled_movements(p_today, p_period_end) n
    ), '[]'::jsonb),
    'received_income', coalesce((
      select pg_catalog.jsonb_agg(r order by r.currency)
        from (
          select t.currency, sum(t.amount_minor) as amount_minor
            from public.transactions t
            join spendable s on s.id = t.account_id
           where t.user_id = (select auth.uid())
             and t.type = 'income'
             and t.occurred_on between p_period_start and p_today
           group by t.currency
        ) r
    ), '[]'::jsonb),
    'contributions', coalesce((
      select pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', l.id,
                 'goal_id', l.goal_id,
                 'amount_minor', l.amount_minor,
                 'moved_minor', l.moved_minor,
                 'currency', l.currency,
                 'occurred_on', l.occurred_on
               )
               order by l.occurred_on, l.id
             )
        from (
          select c.id, c.goal_id, c.amount_minor, c.currency, c.occurred_on,
                 case
                   when o.id is null or c.occurred_on > p_period_end then 0
                   -- Both legs of one transfer may carry a contribution; the
                   -- second gets only what the first left.
                   else least(
                     c.amount_minor,
                     greatest(0, o.amount_minor - coalesce(
                       sum(c.amount_minor) over (
                         partition by o.id order by c.occurred_on, c.id
                         rows between unbounded preceding and 1 preceding
                       ), 0))
                   )
                 end as moved_minor
            from public.goal_contributions c
            left join lateral (
              -- The row that took the money out: the linked expense, or the
              -- out leg of the linked transfer, whichever leg carries the link.
              select x.id, x.amount_minor
                from public.transactions t
                join public.transactions x
                  on x.user_id = t.user_id
                 and ((t.type = 'expense' and x.id = t.id)
                   or (t.type = 'transfer'
                       and x.transfer_group_id = t.transfer_group_id
                       and x.transfer_direction = 'out'))
                join public.accounts a on a.id = x.account_id
               where t.id = c.transaction_id
                 and t.user_id = (select auth.uid())
                 and x.currency = c.currency
                 and x.occurred_on <= p_period_end
                 and not a.exclude_from_safe_to_spend
                 -- Archiving the source later does not undo a move that
                 -- happened. A scheduled one is an item only while it is open.
                 and (a.archived_at is null or x.occurred_on <= p_today)
                 and not exists (
                   select 1
                     from public.transactions i
                     join spendable s on s.id = i.account_id
                    where t.type = 'transfer'
                      and i.user_id = t.user_id
                      and i.transfer_group_id = t.transfer_group_id
                      and i.transfer_direction = 'in'
                 )
            ) o on true
           where c.user_id = (select auth.uid())
        ) l
       -- Out here, after the window: what an earlier month's contribution
       -- already used of a transfer is not there for this month's.
       where l.occurred_on >= p_period_start
    ), '[]'::jsonb)
  );
$$;

-- One jsonb value, as safe_to_spend_schedule and for its reason: PostgREST
-- cuts a row set at max_rows silently, and a missing bill looks fine.
--
--   scheduled         scheduled_movements, earliest first. Past 500 rows it
--                     stops at the end of a day, never inside one: part of a
--                     day could be its income without its bills.
--   complete_through  that day when rows were left out, else null. Nothing
--                     after it may be shown.
--   rules             the active rules on spendable accounts that can fire in
--                     [p_today, p_until]. The dates are lib/core's to compute.
--                     limit_rows_per_user bounds them at 200.
--   payments          per rule and occurrence, the earliest transaction that
--                     settles it, on any account and whatever day it was paid.
--                     A year wider than the horizon on both sides: a date
--                     that is not exactly an occurrence still settles its
--                     period, and lib/core works out which period that is.
create function public.timeline_schedule(p_today date, p_until date)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with movements as materialized (
    select * from public.scheduled_movements(p_today, p_until)
  ),
  shown as materialized (
    select * from movements m
     order by m.occurred_on
     fetch first 501 rows with ties
  ),
  rules as materialized (
    select r.id, r.account_id, r.category_id, r.type, r.amount_minor,
           r.currency, r.description, r.frequency, r.start_on, r.end_on,
           k.name as category_name
      from public.recurring_transactions r
      join public.accounts a on a.id = r.account_id
      left join public.categories k on k.id = r.category_id
     where r.user_id = (select auth.uid())
       and r.is_active
       and r.start_on <= p_until
       and (r.end_on is null or r.end_on >= p_today)
       and a.archived_at is null
       and not a.exclude_from_safe_to_spend
  ),
  payments as (
    select distinct on (t.recurring_transaction_id, t.recurring_occurrence_on)
           t.id, t.recurring_transaction_id, t.recurring_occurrence_on,
           t.occurred_on, t.amount_minor
      from public.transactions t
      join rules r on r.id = t.recurring_transaction_id
     where t.user_id = (select auth.uid())
       and t.recurring_occurrence_on between p_today - 366 and p_until + 366
     order by t.recurring_transaction_id, t.recurring_occurrence_on,
              t.occurred_on, t.id
  )
  select pg_catalog.jsonb_build_object(
    'scheduled', coalesce((
      select pg_catalog.jsonb_agg(
               pg_catalog.to_jsonb(s) - 'is_debt_payment'
               order by s.occurred_on, s.id)
        from shown s
    ), '[]'::jsonb),
    'complete_through', (
      select max(s.occurred_on) from shown s
      having count(*) < (select count(*) from movements)
    ),
    'rules', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) order by r.id)
        from rules r
    ), '[]'::jsonb),
    'payments', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) order by p.id)
        from payments p
    ), '[]'::jsonb)
  );
$$;

comment on function public.timeline_schedule(date, date) is
  'M8-B06: the Money Timeline''s rows from p_today to p_until: scheduled '
  'movements, active recurring rules on spendable accounts, and the payments '
  'that settle their occurrences. Security invoker: RLS applies.';

revoke execute on function public.timeline_schedule(date, date) from public, anon;
grant execute on function public.timeline_schedule(date, date) to authenticated;
