-- account_balances: the derived balance (M2-B02), its isolation through
-- security_invoker, and the "actual only" rule — a future-dated transaction
-- does not move a balance yet (docs/product/glossary.md, "Actual").
begin;
\ir helpers.psql

create function tests.wallet_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000000c1'::uuid $$;
create function tests.bank_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000000c2'::uuid $$;
create function tests.empty_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000000c3'::uuid $$;
create function tests.wallet_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000000c1'::uuid $$;
grant execute on all functions in schema tests to anon, authenticated;

-- Fixtures, as the runner.
insert into public.accounts (id, user_id, name, type, currency, opening_balance_minor)
values
  (tests.wallet_a(), tests.user_a(), 'A wallet', 'cash', 'PHP', 100000),
  (tests.bank_a(), tests.user_a(), 'A bank', 'bank', 'PHP', 50000),
  (tests.empty_a(), tests.user_a(), 'A empty', 'ewallet', 'PHP', 7700),
  (tests.wallet_b(), tests.user_b(), 'B wallet', 'cash', 'PHP', 900000);

insert into public.transactions
  (user_id, account_id, amount_minor, currency, type, occurred_on,
   transfer_group_id, transfer_direction)
values
  -- A wallet: +20000 income, -5000 expense, -30000 transfer out.
  (tests.user_a(), tests.wallet_a(), 20000, 'PHP', 'income',  '2026-11-01', null, null),
  (tests.user_a(), tests.wallet_a(),  5000, 'PHP', 'expense', '2026-11-02', null, null),
  (tests.user_a(), tests.wallet_a(), 30000, 'PHP', 'transfer', '2026-11-03',
   'a0000000-0000-4000-8000-0000000000d1', 'out'),
  -- A bank: +30000, the transfer's in-leg.
  (tests.user_a(), tests.bank_a(),   30000, 'PHP', 'transfer', '2026-11-03',
   'a0000000-0000-4000-8000-0000000000d1', 'in'),
  -- Scheduled, not actual: must not move A wallet's balance yet.
  (tests.user_a(), tests.wallet_a(), 99999, 'PHP', 'expense', '2999-12-31', null, null),
  -- B: one expense.
  (tests.user_b(), tests.wallet_b(),  1234, 'PHP', 'expense', '2026-11-01', null, null);

select plan(17);

select has_view('public', 'account_balances', 'account_balances exists');

-- Without security_invoker a view runs as its owner and bypasses RLS on
-- accounts and transactions entirely (rls-policies.md#views-and-rls).
select ok(
  (select 'security_invoker=true' = any (c.reloptions)
     from pg_catalog.pg_class c
    where c.oid = 'public.account_balances'::regclass),
  'account_balances is security_invoker'
);

-- ---------------------------------------------------------------------------
-- The balance itself, as user A.
-- ---------------------------------------------------------------------------
select tests.authenticate_as(tests.user_a());

select results_eq(
  $$ select account_id, user_id, currency::text, current_balance_minor
       from public.account_balances order by account_id $$,
  $$ values
       (tests.wallet_a(), tests.user_a(), 'PHP', 85000::bigint),
       (tests.bank_a(),   tests.user_a(), 'PHP', 80000::bigint),
       (tests.empty_a(),  tests.user_a(), 'PHP',  7700::bigint) $$,
  'A sees exactly their three balances: income +, expense -, each transfer leg by its direction; the 2999 expense is not counted'
);

select is(
  (select current_balance_minor from public.account_balances
    where account_id = tests.empty_a()),
  7700::bigint,
  'an account with no transactions returns its opening balance, not null'
);

select is(
  (select sum(current_balance_minor) from public.account_balances),
  (100000 + 50000 + 7700 + 20000 - 5000)::numeric,
  'the transfer nets to zero across its two legs'
);

-- ---------------------------------------------------------------------------
-- ISOLATION. Absence of access, asserted directly.
-- ---------------------------------------------------------------------------
select is_empty(
  $$ select 1 from public.account_balances where user_id = tests.user_b() $$,
  'A sees none of B''s balances'
);
select is_empty(
  $$ select 1 from public.account_balances where account_id = tests.wallet_b() $$,
  'A cannot read B''s balance by naming B''s account'
);

select tests.authenticate_as(tests.user_b());
select results_eq(
  $$ select account_id, current_balance_minor from public.account_balances $$,
  $$ values (tests.wallet_b(), (900000 - 1234)::bigint) $$,
  'B sees only their own balance'
);
select is_empty(
  $$ select 1 from public.account_balances where user_id = tests.user_a() $$,
  'B sees none of A''s balances'
);

select tests.authenticate_anon();
select is_empty(
  $$ select 1 from public.account_balances $$,
  'anon sees no balances'
);

-- ---------------------------------------------------------------------------
-- The isolation tests above, watched failing: with security_invoker switched
-- off (inside this rolled-back transaction) the view runs as its owner and B
-- reads A's balances. If this ever stops leaking, the tests above have
-- stopped proving anything.
-- ---------------------------------------------------------------------------
select tests.reset_role();
alter view public.account_balances set (security_invoker = false);
select tests.authenticate_as(tests.user_b());
select isnt_empty(
  $$ select 1 from public.account_balances where user_id = tests.user_a() $$,
  'control: WITHOUT security_invoker, B reads A''s balances (the leak the tests above catch)'
);
select tests.reset_role();
alter view public.account_balances set (security_invoker = true);

-- ---------------------------------------------------------------------------
-- "Today" is the OWNER's calendar date, from profiles.timezone, not the
-- server's UTC date (docs/domain/recurrence.md#the-timezone-rule).
-- Kiritimati (UTC+14) is always one or two calendar days ahead of Pago Pago
-- (UTC-11), so a transaction dated Kiritimati's today has happened for a
-- Kiritimati user and is still scheduled for a Pago Pago user, whatever the
-- clock reads when this runs.
-- ---------------------------------------------------------------------------
update public.profiles set timezone = 'Pacific/Kiritimati' where id = tests.user_a();
update public.profiles set timezone = 'Pacific/Pago_Pago'  where id = tests.user_b();
insert into public.transactions
  (user_id, account_id, amount_minor, currency, type, occurred_on)
values
  (tests.user_a(), tests.empty_a(), 300, 'PHP', 'expense',
   (pg_catalog.now() at time zone 'Pacific/Kiritimati')::date),
  (tests.user_b(), tests.wallet_b(), 300, 'PHP', 'expense',
   (pg_catalog.now() at time zone 'Pacific/Kiritimati')::date);

select tests.authenticate_as(tests.user_a());
select is(
  (select current_balance_minor from public.account_balances
    where account_id = tests.empty_a()),
  (7700 - 300)::bigint,
  'a transaction dated the owner''s local today is counted'
);

select tests.authenticate_as(tests.user_b());
select is(
  (select current_balance_minor from public.account_balances
    where account_id = tests.wallet_b()),
  (900000 - 1234)::bigint,
  'the same date is still the future for an owner behind it, and is not counted'
);

-- ---------------------------------------------------------------------------
-- profiles_timezone_known: an unknown zone would make every balance read
-- raise 22023, so it is refused at write time — including a user's own direct
-- PATCH through PostgREST, which skips the app's validation.
-- ---------------------------------------------------------------------------
select tests.authenticate_as(tests.user_a());
select throws_ok(
  $$ update public.profiles set timezone = 'Mars/Olympus_Mons' where id = tests.user_a() $$,
  '23514', null,
  'a user cannot store a time zone the database does not know'
);
-- `at time zone` accepts 'UTC+8', reading it the POSIX way: eight hours WEST.
-- A user meaning Manila would get a today sixteen hours behind, so it is
-- refused too: only names in pg_timezone_names pass.
select throws_ok(
  $$ update public.profiles set timezone = 'UTC+8' where id = tests.user_a() $$,
  '23514', null,
  'a POSIX offset string is refused, though `at time zone` would accept it'
);
-- 'Factory' is in pg_timezone_names, but Node's ICU rejects it, so the app
-- would read it as Asia/Manila while this view read it as UTC.
select throws_ok(
  $$ update public.profiles set timezone = 'Factory' where id = tests.user_a() $$,
  '23514', null,
  'Factory is refused, though pg_timezone_names lists it'
);
select lives_ok(
  $$ update public.profiles set timezone = 'Asia/Tokyo' where id = tests.user_a() $$,
  'a real IANA zone is accepted'
);
select * from finish();
rollback;
