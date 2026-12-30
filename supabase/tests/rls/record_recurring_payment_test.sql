-- record_recurring_payment (M8-B09): the payment is written only against the
-- caller's own rule, and only while its schedule is the one given.
begin;
\ir helpers.psql
-- Shows which lock a row holds. Rolled back with everything else here.
create extension pgrowlocks with schema extensions;

create function tests.pay_account_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000009a1'::uuid $$;
create function tests.pay_rule_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000009a2'::uuid $$;
create function tests.pay_account_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000009b1'::uuid $$;
-- A's weekly rule from 7 September, paid for that day.
create function tests.pay(
  frequency text default 'weekly',
  start_on date default '2026-09-07',
  type text default 'expense',
  account uuid default tests.pay_account_a(),
  rule uuid default tests.pay_rule_a(),
  duplicate boolean default false
) returns text language sql immutable as $$
  select pg_catalog.format(
    'select public.record_recurring_payment(%L, %L, %L, %L, %L, %L, 100, %L, %L, %L)',
    rule, '2026-09-07', start_on, frequency, type, account, 'PHP', '2026-09-06', duplicate)
$$;
grant execute on all functions in schema tests to anon, authenticated;

insert into public.accounts (id, user_id, name, type, currency)
values
  (tests.pay_account_a(), tests.user_a(), 'A pays', 'bank', 'PHP'),
  (tests.pay_account_b(), tests.user_b(), 'B pays', 'bank', 'PHP');
insert into public.recurring_transactions
  (id, user_id, account_id, type, amount_minor, currency, frequency, start_on)
values
  (tests.pay_rule_a(), tests.user_a(), tests.pay_account_a(),
   'expense', 100, 'PHP', 'weekly', '2026-09-07');

select plan(14);

select ok(
  not has_function_privilege('anon',
    'public.record_recurring_payment(uuid, date, date, public.recurrence_frequency, public.transaction_type, uuid, bigint, text, date, boolean, uuid, text)',
    'execute'),
  'payment: anon cannot call it'
);

select tests.authenticate_as(tests.user_b());
select throws_ok(tests.pay(account => tests.pay_account_b()), 'P0002', null,
  'payment: not against another user''s rule');

select tests.authenticate_as(tests.user_a());
select throws_ok(tests.pay(account => tests.pay_account_b()), '42501', null,
  'payment: not from another user''s account');
select throws_ok(tests.pay(rule => gen_random_uuid()), 'P0002', null,
  'payment: not against a rule that does not exist');
-- 7 September is an occurrence of the monthly rule too, but a different bill.
select throws_ok(tests.pay(frequency => 'monthly'), 'P0002', null,
  'payment: refused when the frequency is not the rule''s');
select throws_ok(tests.pay(start_on => '2026-08-31'), 'P0002', null,
  'payment: refused when the start date is not the rule''s');
select throws_ok(tests.pay(type => 'income'), 'P0002', null,
  'payment: refused when the type is not the rule''s');
select is((select count(*) from public.transactions), 0::bigint,
  'payment: no refusal wrote anything');

select lives_ok(tests.pay(), 'payment: recorded against the caller''s own rule');
-- The payment's own trigger takes a share lock, which two payments can hold at
-- once. Only this one makes a second payment, or a new schedule, wait.
select tests.reset_role();
select ok(
  (select 'No Key Update' = any (l.modes) or 'For No Key Update' = any (l.modes)
     from extensions.pgrowlocks('public.recurring_transactions') l
     join public.recurring_transactions r on r.ctid = l.locked_row
    where r.id = tests.pay_rule_a()),
  'payment: holds the rule until it commits, alone');
select tests.authenticate_as(tests.user_a());
select results_eq(
  $$ select user_id, recurring_transaction_id, recurring_occurrence_on, occurred_on
       from public.transactions $$,
  $$ values (tests.user_a(), tests.pay_rule_a(), '2026-09-07'::date, '2026-09-06'::date) $$,
  'payment: names the rule and the occurrence'
);
select throws_ok(
  $$ update public.recurring_transactions set frequency = 'monthly' where id = tests.pay_rule_a() $$,
  '23514', null, 'payment: and from then on the schedule is locked');

select throws_ok(tests.pay(), '23505', null,
  'payment: a second one for the occurrence is refused');
select lives_ok(tests.pay(duplicate => true),
  'payment: unless a duplicate is allowed');

select * from finish();
rollback;
