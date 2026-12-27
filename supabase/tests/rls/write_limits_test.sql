-- Limits on direct writes (20261227090000): a signed-in user calling PostgREST
-- skips the app's validation, so the database must refuse the same things.
begin;
\ir helpers.psql
select plan(24);

insert into public.accounts (id, user_id, name, type, currency) values
  ('11111111-0000-4000-8000-000000000001', tests.user_a(), 'Pesos', 'bank', 'PHP'),
  ('11111111-0000-4000-8000-000000000002', tests.user_a(), 'Empty', 'bank', 'PHP');
insert into public.goals (id, user_id, name, target_amount_minor, currency) values
  ('22222222-0000-4000-8000-000000000001', tests.user_a(), 'Trip', 100, 'PHP');

create function tests.spend(p_amount bigint, p_on date, p_currency text default 'PHP')
returns void language sql as $$
  insert into public.transactions (user_id, account_id, type, amount_minor, currency, occurred_on)
  values (tests.user_a(), '11111111-0000-4000-8000-000000000001', 'expense', p_amount, p_currency, p_on);
$$;

select tests.authenticate_as(tests.user_a());

-- Sizes and ranges ----------------------------------------------------------
select lives_ok($$select tests.spend(9007199254740991, '2099-12-31')$$, 'the largest exact amount, on the last date, is accepted');
select throws_ok($$select tests.spend(9007199254740992, '2026-01-01')$$, '23514', null, 'an amount JavaScript would round is refused');
select throws_ok($$select tests.spend(100, 'infinity')$$, '23514', null, 'an infinite date is refused');
select throws_ok($$select tests.spend(100, '1999-12-31')$$, '23514', null, 'a date before 2000 is refused');
select throws_ok(
  $$insert into public.accounts (user_id, name, type, currency) values (tests.user_a(), 'a' || repeat(' ', 100000), 'bank', 'PHP')$$,
  '23514', null, 'an account name padded with spaces is refused');
select throws_ok(
  $$insert into public.accounts (user_id, name, type, currency, opening_balance_minor) values (tests.user_a(), 'Big', 'bank', 'PHP', -9007199254740992)$$,
  '23514', null, 'an opening balance out of range is refused');
select throws_ok(
  $$insert into public.categories (user_id, name, type, color, icon) values (tests.user_a(), 'a' || repeat(' ', 100), 'expense', '#112233', 'tag')$$,
  '23514', null, 'a padded category name is refused');
select throws_ok(
  $$update public.profiles set display_name = 'a' || repeat(' ', 100) where id = tests.user_a()$$,
  '23514', null, 'a padded display name is refused');
select throws_ok(
  $$insert into public.goals (user_id, name, target_amount_minor, currency, target_date) values (tests.user_a(), 'G', 1, 'PHP', 'infinity')$$,
  '23514', null, 'an infinite goal date is refused');
select throws_ok(
  $$insert into public.goals (user_id, name, target_amount_minor, currency) values (tests.user_a(), 'G' || repeat(' ', 100), 1, 'PHP')$$,
  '23514', null, 'a padded goal name is refused');
select throws_ok(
  $$insert into public.goal_contributions (user_id, goal_id, amount_minor, currency, occurred_on) values (tests.user_a(), '22222222-0000-4000-8000-000000000001', 1, 'PHP', '-infinity')$$,
  '23514', null, 'an infinite contribution date is refused');
select throws_ok(
  $$insert into public.budgets (user_id, category_id, amount_minor, currency, period_start)
    select tests.user_a(), id, 9007199254740992, 'PHP', '2026-01-01' from public.categories where name = 'Food'$$,
  '23514', null, 'a budget out of range is refused');
select throws_ok(
  $$insert into public.audit_log (user_id, actor_id, action, metadata) values (tests.user_a(), tests.user_a(), 'x.y', jsonb_build_object('a', repeat('x', 5000)))$$,
  '23514', null, 'a large audit entry is refused');

-- Account currency ----------------------------------------------------------
select throws_ok($$select tests.spend(100, '2026-01-01', 'USD')$$, '23514', null, 'a dollar row in a peso account is refused');
select throws_ok(
  $$update public.transactions set currency = 'USD' where user_id = tests.user_a()$$,
  '23514', null, 'a row cannot be switched to another currency');
select throws_ok(
  $$update public.accounts set currency = 'USD' where id = '11111111-0000-4000-8000-000000000001'$$,
  '23514', null, 'an account with transactions keeps its currency');
select lives_ok(
  $$update public.accounts set currency = 'USD' where id = '11111111-0000-4000-8000-000000000002'$$,
  'an empty account can change currency');

-- Row limits ----------------------------------------------------------------
create function pg_temp.add_accounts(p_count integer) returns void language sql as $$
  insert into public.accounts (user_id, name, type, currency)
  select auth.uid(), 'Account ' || gen_random_uuid(), 'cash', 'PHP'
    from pg_catalog.generate_series(1, p_count);
$$;
select lives_ok($$select pg_temp.add_accounts(198)$$, 'a user can fill the limit (2 + 198)');
select throws_ok($$select pg_temp.add_accounts(1)$$, '53400', null, 'one account past the limit is refused');
select tests.authenticate_as(tests.user_b());
select lives_ok($$select pg_temp.add_accounts(1)$$, 'another user''s rows do not count against you');
select throws_ok($$select pg_temp.add_accounts(200)$$, '53400', null, 'a bulk insert is judged as a whole');
select set_config('request.jwt.claims',
  json_build_object('sub', tests.user_b()::text, 'role', 'authenticated', 'is_anonymous', true)::text, true);
select throws_ok($$select pg_temp.add_accounts(20)$$, '53400', null, 'a demo has the lower limit');

reset role;
select is(
  (select count(*)::integer from pg_trigger t
    where t.tgfoid = 'public.limit_rows_per_user()'::regprocedure),
  (select count(*)::integer from information_schema.columns c
    where c.table_schema = 'public' and c.column_name = 'user_id'
      and c.table_name in (select tablename from pg_tables where schemaname = 'public')),
  'every table a user owns rows in has a row limit');

-- Demo accounts -------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, is_anonymous)
values ('dddddddd-0000-4000-8000-000000000009', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', null, true);
select throws_ok(
  $$update auth.users set email = 'keep@test.local', is_anonymous = false where id = 'dddddddd-0000-4000-8000-000000000009'$$,
  '42501', null, 'a demo account cannot be made permanent');

select * from finish();
rollback;
