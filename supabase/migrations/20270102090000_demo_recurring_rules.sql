-- M8-B11 — the demo gets recurring rules.
--
-- Rent, internet, a subscription and both paydays become rules, with their
-- payments so far linked to them. They replace the rows that were scheduled
-- ahead for the same bills: with both, each would count twice. One bill is
-- already paid early, so a visitor can see it is not asked for again.
--
-- The rest of seed_demo_data is as 20261219090000 wrote it, and its grants and
-- contract do not change: anonymous callers only, once, all or nothing. A demo
-- made before this keeps its scheduled rows until it expires, within a day.
create or replace function public.seed_demo_data(p_today date)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_month date := pg_catalog.date_trunc('month', p_today)::date;
  v_first date := (v_month - interval '5 months')::date;
  v_until date := p_today + 30;
  v_early date;
begin
  -- Never a registered user: sample rows in a real ledger are false records.
  if v_user is null
     or not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'only a demo user can be seeded' using errcode = '42501';
  end if;
  -- A double click must not fill the demo twice.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user::text, 0));
  if exists (select 1 from public.accounts a where a.user_id = v_user) then
    raise exception 'this demo already has data' using errcode = '55000';
  end if;

  insert into public.accounts
    (user_id, name, type, currency, opening_balance_minor, exclude_from_safe_to_spend)
  values
    (v_user, 'Payroll Bank', 'bank', 'PHP', 3000000, false),
    (v_user, 'Wallet Cash', 'cash', 'PHP', 250000, false),
    (v_user, 'E-Wallet', 'ewallet', 'PHP', 180000, false),
    (v_user, 'Credit Card', 'credit_card', 'PHP', -850000, false),
    (v_user, 'Savings', 'savings', 'PHP', 12000000, true);

  -- Recurring rules (M8-B11). Day 31 means the month's last day. The start date
  -- is the anchor of every later one, so the rule for the 31st starts on a 31st:
  -- when the first month is shorter, on the last day of the month before it.
  -- next_on is the cache the app keeps: the first date from today on.
  insert into public.recurring_transactions
    (user_id, account_id, category_id, type, amount_minor, currency,
     description, frequency, start_on, next_on)
  select v_user, a.id, k.id, r.type::public.transaction_type, r.amount_minor,
         'PHP', r.description, 'monthly',
         case when v_first + r.day - 1 < (v_first + interval '1 month')::date
              then v_first + r.day - 1
              else v_first - 1 end,
         case when d.this_month >= p_today then d.this_month else d.next_month end
    from (values
     ( 1, 'Payroll Bank', 'Housing',       'expense', 1200000, 'Rent'),
     ( 5, 'Credit Card',  'Bills',         'expense',  169900, 'Home internet'),
     ( 8, 'Credit Card',  'Subscriptions', 'expense',   54900, 'Video streaming'),
     (15, 'Payroll Bank', 'Salary',        'income',  2800000, 'Payroll'),
     (31, 'Payroll Bank', 'Salary',        'income',  2800000, 'Payroll')
   ) as r (day, account, category, type, amount_minor, description)
   cross join lateral (
     select least(v_month + r.day - 1,
                  (v_month + interval '1 month')::date - 1) as this_month,
            least((v_month + interval '1 month')::date + r.day - 1,
                  (v_month + interval '2 months')::date - 1) as next_month
   ) d
    join public.accounts a on a.user_id = v_user and a.name = r.account
    join public.categories k
      on k.user_id = v_user and k.name = r.category and k.type::text = r.type;

  -- Their payments up to today, each naming the occurrence it settles. What is
  -- still to come is the rules' to project, so nothing is scheduled for them.
  insert into public.transactions
    (user_id, account_id, category_id, type, amount_minor, currency, occurred_on,
     description, recurring_transaction_id, recurring_occurrence_on)
  select v_user, r.account_id, r.category_id, r.type, r.amount_minor, r.currency,
         o.occurred_on, r.description, r.id, o.occurred_on
    from public.recurring_transactions r
   cross join pg_catalog.generate_series(
           v_first, v_month, interval '1 month') as m (start)
   cross join lateral (
     select least(
       m.start::date + extract(day from r.start_on)::integer - 1,
       (m.start + interval '1 month')::date - 1
     ) as occurred_on
   ) o
   where r.user_id = v_user
     and o.occurred_on <= p_today;

  -- One bill paid early: the next subscription, so it is not projected again.
  v_early := v_month + 7;
  if v_early <= p_today then
    v_early := (v_month + interval '1 month')::date + 7;
  end if;
  insert into public.transactions
    (user_id, account_id, category_id, type, amount_minor, currency, occurred_on,
     description, recurring_transaction_id, recurring_occurrence_on)
  select v_user, r.account_id, r.category_id, r.type, r.amount_minor, r.currency,
         p_today - 1, r.description || ' (paid early)', r.id, v_early
    from public.recurring_transactions r
   where r.user_id = v_user and r.description = 'Video streaming';

  -- Other monthly items, scheduled up to 30 days ahead.
  insert into public.transactions
    (user_id, account_id, category_id, type, amount_minor, currency, occurred_on, description)
  select v_user, a.id, k.id, f.type::public.transaction_type, f.amount_minor,
         'PHP', o.occurred_on, f.description
    from pg_catalog.generate_series(
           v_first, v_month + interval '1 month', interval '1 month') as m (start)
   cross join (values
     ( 5, 'Payroll Bank', 'Bills',         'expense',  265000, 'Electricity'),
     ( 5, 'Payroll Bank', 'Bills',         'expense',   48000, 'Water'),
     (12, 'E-Wallet',     'Education',     'expense',   45000, 'Online course')
   ) as f (day, account, category, type, amount_minor, description)
   cross join lateral (
     select least(
       m.start::date + f.day - 1,
       (m.start + interval '1 month')::date - 1
     ) as occurred_on
   ) o
    join public.accounts a on a.user_id = v_user and a.name = f.account
    join public.categories k
      on k.user_id = v_user and k.name = f.category and k.type::text = f.type
   where o.occurred_on <= v_until;

  -- Everyday spending, counted back from today so today is never empty.
  insert into public.transactions
    (user_id, account_id, category_id, type, amount_minor, currency, occurred_on, description)
  select v_user, a.id, k.id, e.type::public.transaction_type,
         -- Whole pesos, varied by day without a random source.
         (e.base + (n.back * 37) % e.spread) * 100,
         'PHP', p_today - n.back, e.description
    from pg_catalog.generate_series(0, p_today - v_first) as n (back)
    join (values
      ( 4,  1, 'Wallet Cash',  'Food',           'expense',  140,   90, 'Lunch'),
      ( 5,  2, 'E-Wallet',     'Food',           'expense',  240,  160, 'Dinner'),
      ( 7,  0, 'E-Wallet',     'Food',           'expense',  120,   60, 'Coffee'),
      ( 7,  3, 'Credit Card',  'Food',           'expense', 1800,  700, 'Groceries'),
      ( 4,  2, 'Wallet Cash',  'Transportation', 'expense',   30,   30, 'Jeepney'),
      ( 8,  5, 'E-Wallet',     'Transportation', 'expense',  150,  120, 'Ride-hailing'),
      (10,  4, 'Credit Card',  'Shopping',       'expense',  700, 1100, 'Shopping'),
      (14,  6, 'Credit Card',  'Entertainment',  'expense',  380,  300, 'Movies'),
      (40, 17, 'Wallet Cash',  'Health',         'expense',  250,  350, 'Pharmacy'),
      (30, 11, 'Wallet Cash',  null,             'expense',   80,  200, null),
      (45, 20, 'Payroll Bank', 'Freelance',      'income',  5000, 3000, 'Design project')
    ) as e (every, at, account, category, type, base, spread, description)
      on n.back % e.every = e.at
    join public.accounts a on a.user_id = v_user and a.name = e.account
    left join public.categories k
      on k.user_id = v_user and k.name = e.category and k.type::text = e.type;

  -- Transfers: both legs in one statement, under one group id.
  with moves as materialized (
    select pg_catalog.gen_random_uuid() as group_id,
           m.start::date + t.day - 1 as occurred_on,
           t.source, t.target, t.amount_minor, t.description
      from pg_catalog.generate_series(
             v_first, v_month + interval '1 month', interval '1 month') as m (start)
     cross join (values
       ( 1, 'Payroll Bank', 'Savings',      500000, 'To emergency fund'),
       ( 1, 'Payroll Bank', 'Savings',      400000, 'To Japan trip'),
       ( 2, 'Payroll Bank', 'Wallet Cash',  250000, 'ATM withdrawal'),
       ( 3, 'Payroll Bank', 'E-Wallet',     400000, 'E-wallet top-up'),
       (20, 'Payroll Bank', 'Credit Card', 1550000, 'Card payment')
     ) as t (day, source, target, amount_minor, description)
     where m.start::date + t.day - 1 <= v_until
  )
  insert into public.transactions
    (user_id, account_id, type, amount_minor, currency, occurred_on, description,
     transfer_group_id, transfer_direction)
  select v_user, a.id, 'transfer', v.amount_minor, 'PHP', v.occurred_on,
         v.description, v.group_id, leg.direction::public.transfer_direction
    from moves v
   cross join (values ('out'), ('in')) as leg (direction)
    join public.accounts a
      on a.user_id = v_user
     and a.name = case leg.direction when 'out' then v.source else v.target end;

  insert into public.budgets
    (user_id, category_id, amount_minor, currency, period, period_start)
  select v_user, k.id, b.amount_minor, 'PHP', 'monthly', p.start
    from (values
      ('Food', 1250000), ('Transportation', 150000), ('Shopping', 350000)
    ) as b (category, amount_minor)
   cross join (values (v_month), ((v_month - interval '1 month')::date)) as p (start)
    join public.categories k
      on k.user_id = v_user and k.name = b.category and k.type = 'expense';

  insert into public.goals
    (user_id, name, target_amount_minor, currency, target_date, monthly_target_minor,
     account_id, display_order)
  select v_user, g.name, g.target_minor, 'PHP', g.target_date, g.monthly_minor, a.id, g.position
    from (values
      ('Emergency Fund', 10000000, null::date, 500000, 0),
      ('Japan Trip', 6000000, (v_month + interval '6 months')::date, null::integer, 1)
    ) as g (name, target_minor, target_date, monthly_minor, position)
    join public.accounts a on a.user_id = v_user and a.name = 'Savings';

  -- Each contribution is linked to the transfer that moved its money.
  insert into public.goal_contributions
    (user_id, goal_id, amount_minor, currency, occurred_on, transaction_id)
  select v_user, g.id, t.amount_minor, 'PHP', t.occurred_on, t.id
    from public.transactions t
    join public.goals g
      on g.user_id = v_user
     and g.name = case t.description
                    when 'To emergency fund' then 'Emergency Fund'
                    when 'To Japan trip' then 'Japan Trip'
                  end
   where t.user_id = v_user
     and t.transfer_direction = 'out'
     and t.occurred_on <= p_today;
end;
$$;

comment on function public.seed_demo_data(date) is
  'M9-B13, M8-B11: fills the calling ANONYMOUS user''s empty account with sample '
  'data, recurring rules included, all or nothing. Refuses a registered user and '
  'a demo that has data. Security invoker: RLS applies.';
