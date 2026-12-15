-- M7-B04 — what is already committed this period, in one call.
--
-- Safe to Spend is a forecast, and until the V2 recurrence engine exists its
-- only source is a FUTURE-DATED TRANSACTION: a real row, in an account, that
-- has not happened yet (docs/domain/safe-to-spend.md#the-mvp-degradation-path).
-- account_balances counts occurred_on <= the owner's today, and this function
-- returns occurred_on > p_today, so every row is on exactly one side: never
-- in the balance and an upcoming bill at once, and never in neither (given the
-- same today: the view reads the clock, the caller passes a date).
--
-- One jsonb value, for the reason dashboard_totals gives: PostgREST cuts a
-- row-set at max_rows silently, and a missing bill is a figure that is too
-- high and looks fine.
--
--   scheduled           each item that will move the SPENDABLE accounts in
--                       (p_today, p_period_end]. Spendable is the rule of
--                       lib/core/accounts/spendable-balance.ts: active and not
--                       excluded. A bill on an excluded account moves nothing
--                       the headline counts, so it is not here.
--                       A transfer is here only as money leaving: out of a
--                       spendable account into one that is not. Between two
--                       spendable accounts it nets to zero. Money coming back
--                       from an excluded account is left out on purpose:
--                       counting set-aside money before it moves would
--                       overstate what is safe.
--   received_income     income already in the spendable accounts this period,
--                       per currency, for the status band.
--   later_contributions every goal contribution dated after p_today, with
--                       charged_minor: how much of it is money already leaving
--                       as one of the outgoing items above. The caller counts
--                       the charged part as contributed, or the same money
--                       would be both an upcoming expense and a planned
--                       saving; the rest it takes back out of the goal's saved
--                       amount, which goal_progress sums whatever the date.
--                       Never more than the item itself moves.
--
-- SQL selects; lib/core judges (ADR-0003). Security invoker (the default):
-- the caller's RLS applies, and the auth.uid() filter keeps the
-- (user_id, occurred_on) index in play.
create function public.safe_to_spend_schedule(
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
           u.type = 'expense' and u.account_type = 'credit_card' as is_debt_payment,
           null::uuid as sibling_id
      from upcoming u
      left join public.categories k on k.id = u.category_id
     where u.type <> 'transfer'
    union all
    select u.id, u.occurred_on, u.amount_minor, u.currency, u.description,
           null, d.name, 'out',
           -- Paying a card the user left out of Safe to Spend.
           d.type = 'credit_card',
           i.id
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
    'later_contributions', coalesce((
      select pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', l.id,
                 'goal_id', l.goal_id,
                 'amount_minor', l.amount_minor,
                 'charged_minor', l.charged_minor,
                 'currency', l.currency,
                 'occurred_on', l.occurred_on
               )
               order by l.occurred_on, l.id
             )
        from (
          select c.id, c.goal_id, c.amount_minor, c.currency, c.occurred_on,
                 case
                   when n.id is null or c.occurred_on > p_period_end then 0
                   -- Both legs of one transfer may carry a contribution; the
                   -- second gets only what the first left.
                   else least(
                     c.amount_minor,
                     greatest(0, n.amount_minor - coalesce(
                       sum(c.amount_minor) over (
                         partition by n.id order by c.occurred_on, c.id
                         rows between unbounded preceding and 1 preceding
                       ), 0))
                   )
                 end as charged_minor
            from public.goal_contributions c
            left join items n
              on n.direction = 'out'
             -- Either leg of a transfer may carry the link.
             and c.transaction_id in (n.id, n.sibling_id)
           where c.user_id = (select auth.uid())
             and c.occurred_on > p_today
        ) l
    ), '[]'::jsonb)
  );
$$;

comment on function public.safe_to_spend_schedule(date, date, date) is
  'M7-B04: what moves the spendable accounts after p_today and up to '
  'p_period_end, income already received this period, and the goal '
  'contributions dated after p_today, with how much of each those movements '
  'carry. Future-dated transactions stand in for '
  'the V2 recurrence engine. Security invoker: RLS applies.';

revoke execute on function public.safe_to_spend_schedule(date, date, date) from public, anon;
grant execute on function public.safe_to_spend_schedule(date, date, date) to authenticated;
