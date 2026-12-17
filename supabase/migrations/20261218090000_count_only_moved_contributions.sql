-- M7-B04 follow-up — a contribution that moved no money releases none.
--
-- "No, just log it" raises a goal's saved amount while the money stays in an
-- account Safe to Spend counts. Counting it as contributed raised the figure
-- by the same amount with nothing having moved. Decided 2026-12-18: a
-- contribution counts this month only for what a linked transaction takes out
-- of the spendable accounts.
--
-- Replaces safe_to_spend_schedule (20261215090000, whose header still explains
-- `scheduled` and `received_income`). `later_contributions` becomes:
--
--   contributions       every goal contribution dated from p_period_start on,
--                       with moved_minor: how much of it its transaction took,
--                       or will take by p_period_end, out of the spendable
--                       accounts. 0 without a transaction, from an excluded
--                       account, or into another spendable one. Never more
--                       than the transaction moves.
--
-- The key is renamed, not kept: no deployed page calls this function yet
-- (the first is M7-F01). Signature, security and grants are unchanged.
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
    select a.id, a.type
      from public.accounts a
     where a.user_id = (select auth.uid())
       and a.archived_at is null
       and not a.exclude_from_safe_to_spend
  ),
  upcoming as (
    select t.id, t.account_id, t.category_id, t.type, t.amount_minor,
           t.currency, t.occurred_on, t.description, t.transfer_group_id,
           s.type as account_type
      from public.transactions t
      join spendable s on s.id = t.account_id
     where t.user_id = (select auth.uid())
       and t.occurred_on > p_today
       and t.occurred_on <= p_period_end
       -- An incoming leg is never an item: see the header.
       and t.transfer_direction is distinct from 'in'
  ),
  items as (
    select u.id, u.occurred_on, u.amount_minor, u.currency, u.description,
           k.name as category_name,
           null::text as to_account_name,
           case when u.type = 'income' then 'in' else 'out' end as direction,
           -- The MVP's debt model: an expense on a credit card is a payment
           -- due on it (docs/domain/safe-to-spend.md#debtpayments).
           u.type = 'expense' and u.account_type = 'credit_card' as is_debt_payment
      from upcoming u
      left join public.categories k on k.id = u.category_id
     where u.type <> 'transfer'
    union all
    select u.id, u.occurred_on, u.amount_minor, u.currency, u.description,
           null, d.name, 'out',
           -- Paying a card the user left out of Safe to Spend.
           d.type = 'credit_card'
      from upcoming u
      join public.transactions i
        on i.transfer_group_id = u.transfer_group_id
       and i.transfer_direction = 'in'
       and i.user_id = (select auth.uid())
      join public.accounts d on d.id = i.account_id
     where u.type = 'transfer'
       and not exists (select 1 from spendable s where s.id = i.account_id)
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
        from items n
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

comment on function public.safe_to_spend_schedule(date, date, date) is
  'M7-B04: what moves the spendable accounts after p_today and up to '
  'p_period_end, income already received this period, and the goal '
  'contributions dated from p_period_start on, with how much of each a linked '
  'transaction takes out of those accounts. Future-dated transactions stand in '
  'for the V2 recurrence engine. Security invoker: RLS applies.';
