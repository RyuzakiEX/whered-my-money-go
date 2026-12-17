-- M9-B13 — one-click demo accounts.
--
-- A visitor who presses "Try the demo" becomes a Supabase ANONYMOUS user: a
-- real row in auth.users with no email, whose role is `authenticated`. Every
-- RLS policy already applies to them unchanged, so one visitor cannot see
-- another's demo or a real user's data. This adds what the demo needs:
--
--   seed_demo_data(p_today)       fills the caller's own empty demo
--   limit_demo_users()            caps how many demos exist at once
--   delete_expired_demo_users()   removes each one after 24 hours
--
-- "Demo user" below always means auth.users.is_anonymous.

-- ---------------------------------------------------------------------------
-- The sample. SECURITY INVOKER: it writes through the visitor's own session,
-- so RLS and every constraint check it as they would the app, and no
-- service-role key is involved. One function call is one transaction: a demo
-- is filled completely or not at all.
--
-- Deterministic: the same p_today gives the same figures. Dates are relative
-- to it, so every widget has something to show on any day of the month. Fixed
-- monthly items run up to 30 days past today: those are the scheduled bills and pay
-- Safe to Spend looks ahead to. Nothing here is real data.
-- ---------------------------------------------------------------------------
create function public.seed_demo_data(p_today date)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_month date := pg_catalog.date_trunc('month', p_today)::date;
  v_first date := (v_month - interval '5 months')::date;
  v_until date := p_today + 30;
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

  -- Fixed monthly items. Day 31 means the month's last day.
  insert into public.transactions
    (user_id, account_id, category_id, type, amount_minor, currency, occurred_on, description)
  select v_user, a.id, k.id, f.type::public.transaction_type, f.amount_minor,
         'PHP', o.occurred_on, f.description
    from pg_catalog.generate_series(
           v_first, v_month + interval '1 month', interval '1 month') as m (start)
   cross join (values
     ( 1, 'Payroll Bank', 'Housing',       'expense', 1200000, 'Rent'),
     ( 5, 'Payroll Bank', 'Bills',         'expense',  265000, 'Electricity'),
     ( 5, 'Payroll Bank', 'Bills',         'expense',   48000, 'Water'),
     ( 5, 'Credit Card',  'Bills',         'expense',  169900, 'Home internet'),
     ( 8, 'Credit Card',  'Subscriptions', 'expense',   54900, 'Video streaming'),
     (12, 'E-Wallet',     'Education',     'expense',   45000, 'Online course'),
     (15, 'Payroll Bank', 'Salary',        'income',  2800000, 'Payroll'),
     (31, 'Payroll Bank', 'Salary',        'income',  2800000, 'Payroll')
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
  'M9-B13: fills the calling ANONYMOUS user''s empty account with sample data, '
  'all or nothing. Refuses a registered user and a demo that has data. '
  'Security invoker: RLS applies.';

revoke execute on function public.seed_demo_data(date) from public, anon;
grant execute on function public.seed_demo_data(date) to authenticated;

-- ---------------------------------------------------------------------------
-- The cap. The anon key is public, so anyone can call Auth's anonymous sign-in
-- directly and skip the button and anything guarding it. A limit in the
-- database holds whichever way they arrive: at worst the demo is full until
-- the next cleanup, and real sign-ups are untouched.
--
-- The count is not locked, so a burst can pass it by a few. It is a bound on
-- growth, not an exact quota.
-- ---------------------------------------------------------------------------
create function public.limit_demo_users()
returns trigger
language plpgsql
-- Runs inside Auth's insert, as a role that should need no extra privilege.
security definer
set search_path = ''
as $$
begin
  if (select pg_catalog.count(*) from auth.users u where u.is_anonymous) >= 300 then
    raise exception 'too many demo users' using errcode = '53400';
  end if;
  return new;
end;
$$;

comment on function public.limit_demo_users() is
  'security definer, search_path empty. Refuses a new anonymous user while 300 exist (M9-B13). Justified in its migration.';

revoke execute on function public.limit_demo_users() from public, anon, authenticated;

create trigger limit_demo_users
  before insert on auth.users
  for each row
  when (new.is_anonymous)
  execute function public.limit_demo_users();

-- ---------------------------------------------------------------------------
-- The cleanup. Deleting the user cascades to everything they own. audit_log
-- outlives its user on purpose (M7-B03), so a demo's entries go first.
--
-- `email is null` as well as is_anonymous: a user who attached an email has
-- made the account theirs, and nothing here may ever delete one.
-- ---------------------------------------------------------------------------
create function public.delete_expired_demo_users()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid;
  v_deleted integer := 0;
begin
  for v_user in
    select u.id
      from auth.users u
     where u.is_anonymous
       and u.email is null
       and u.created_at < pg_catalog.now() - interval '24 hours'
  loop
    -- One at a time, each in its own subtransaction, with the deferred checks
    -- run inside it: a demo that cannot be deleted must not keep the others.
    begin
      delete from public.audit_log l where l.user_id = v_user;
      delete from auth.users u where u.id = v_user;
      set constraints all immediate;
      set constraints all deferred;
      v_deleted := v_deleted + 1;
    exception when others then
      raise warning 'demo user % was not deleted: %', v_user, sqlstate;
    end;
  end loop;
  return v_deleted;
end;
$$;

comment on function public.delete_expired_demo_users() is
  'M9-B13: deletes anonymous users older than 24 hours and all they own. Run hourly by pg_cron as the database owner; no session role may call it.';

revoke execute on function public.delete_expired_demo_users()
  from public, anon, authenticated;

-- Hourly, away from :00 and from refresh-exchange-rates' :17.
select cron.schedule(
  'delete-expired-demo-users',
  '47 * * * *',
  $$select public.delete_expired_demo_users()$$
);
