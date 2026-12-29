-- recurring_transactions, and the link from transactions to it: user
-- isolation, CROSS-TABLE OWNERSHIP in both directions, and the invariants the
-- dedupe relies on (M8-B04).
begin;
\ir helpers.psql

-- Fixed ids, so a write attempted AS user_b can name user_a's rows without
-- reading them (which RLS would prevent).
create function tests.rec_account_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000008a1'::uuid $$;
create function tests.rec_rule_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000008a2'::uuid $$;
create function tests.rec_category_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000008a3'::uuid $$;
create function tests.rec_account_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000008b1'::uuid $$;
create function tests.rec_rule_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000008b2'::uuid $$;
create function tests.rec_category_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000008b3'::uuid $$;
create function tests.rec_tx_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000008b4'::uuid $$;
create function tests.rule_with(col text, val text) returns text
language sql immutable as $$
  select pg_catalog.format(
    'update public.recurring_transactions set %I = %L where id = %L',
    col, val, tests.rec_rule_a())
$$;
grant execute on all functions in schema tests to anon, authenticated;

insert into public.accounts (id, user_id, name, type, currency)
values
  (tests.rec_account_a(), tests.user_a(), 'A bills', 'bank', 'PHP'),
  (tests.rec_account_b(), tests.user_b(), 'B bills', 'bank', 'PHP');
insert into public.categories (id, user_id, name, type, color, icon)
values
  (tests.rec_category_a(), tests.user_a(), 'A rent', 'expense', '#0D9488', 'home'),
  (tests.rec_category_b(), tests.user_b(), 'B rent', 'expense', '#0D9488', 'home');
insert into public.recurring_transactions
  (id, user_id, account_id, category_id, type, amount_minor, currency, frequency, start_on, next_on)
values
  (tests.rec_rule_a(), tests.user_a(), tests.rec_account_a(), tests.rec_category_a(),
   'expense', 1500000, 'PHP', 'monthly', '2026-01-31', '2027-01-31'),
  (tests.rec_rule_b(), tests.user_b(), tests.rec_account_b(), tests.rec_category_b(),
   'expense', 900000, 'PHP', 'monthly', '2026-01-05', '2027-01-05');
insert into public.transactions
  (id, user_id, account_id, amount_minor, currency, type, occurred_on)
values
  (tests.rec_tx_b(), tests.user_b(), tests.rec_account_b(), 900000, 'PHP', 'expense', '2026-12-05');

select plan(49);

select tests.assert_user_isolated(
  'recurring_transactions',
  'user_id',
  $$insert into public.recurring_transactions
      (user_id, account_id, type, amount_minor, currency, frequency, start_on)
    values (%L, tests.rec_account_a(), 'expense', 100, 'PHP', 'monthly', '2026-12-01')$$
);

-- ---------------------------------------------------------------------------
-- CROSS-TABLE OWNERSHIP. Each write carries user_b's OWN user_id, so a policy
-- checking only user_id passes it, and so does the foreign key.
-- ---------------------------------------------------------------------------
select tests.authenticate_as(tests.user_b());
select throws_ok(
  $$ insert into public.recurring_transactions
       (user_id, account_id, type, amount_minor, currency, frequency, start_on)
     values (tests.user_b(), tests.rec_account_a(), 'expense', 100, 'PHP', 'monthly', '2026-12-01') $$,
  '42501', null, 'recurring: cannot put a rule on another user''s account'
);
select throws_ok(
  $$ update public.recurring_transactions set account_id = tests.rec_account_a()
     where id = tests.rec_rule_b() $$,
  '42501', null, 'recurring: cannot move own rule onto another user''s account'
);
select throws_ok(
  $$ insert into public.recurring_transactions
       (user_id, account_id, category_id, type, amount_minor, currency, frequency, start_on)
     values (tests.user_b(), tests.rec_account_b(), tests.rec_category_a(),
             'expense', 100, 'PHP', 'monthly', '2026-12-01') $$,
  '42501', null, 'recurring: cannot file a rule under another user''s category'
);
select throws_ok(
  $$ update public.recurring_transactions set category_id = tests.rec_category_a()
     where id = tests.rec_rule_b() $$,
  '42501', null, 'recurring: cannot re-file own rule under another user''s category'
);
-- The guards must not answer first: they would disclose the row they name.
select throws_ok(
  $$ insert into public.recurring_transactions
       (user_id, account_id, category_id, type, amount_minor, currency, frequency, start_on)
     values (tests.user_b(), tests.rec_account_a(), tests.rec_category_a(),
             'income', 100, 'USD', 'monthly', '2026-12-01') $$,
  '42501', null, 'recurring: another user''s account and category disclose nothing through the guards'
);

-- The other direction: a payment that names someone else's rule would
-- suppress their bill.
select throws_ok(
  $$ insert into public.transactions
       (user_id, account_id, amount_minor, currency, type, occurred_on,
        recurring_transaction_id, recurring_occurrence_on)
     values (tests.user_b(), tests.rec_account_b(), 100, 'PHP', 'expense', '2026-12-31',
             tests.rec_rule_a(), '2026-12-31') $$,
  '42501', null, 'transactions: cannot record a payment against another user''s rule'
);
select throws_ok(
  $$ update public.transactions
        set recurring_transaction_id = tests.rec_rule_a(), recurring_occurrence_on = '2026-12-31'
      where id = tests.rec_tx_b() $$,
  '42501', null, 'transactions: cannot re-link own payment to another user''s rule'
);
select throws_ok(
  $$ insert into public.transactions
       (user_id, account_id, amount_minor, currency, type, occurred_on,
        recurring_transaction_id, recurring_occurrence_on)
     values (tests.user_b(), tests.rec_account_b(), 100, 'PHP', 'income', '2026-12-31',
             tests.rec_rule_a(), '2026-12-31') $$,
  '42501', null, 'transactions: another user''s rule discloses nothing through the type guard'
);
-- The checks this migration rewrote still hold.
select throws_ok(
  $$ insert into public.transactions
       (user_id, account_id, amount_minor, currency, type, occurred_on)
     values (tests.user_b(), tests.rec_account_a(), 100, 'PHP', 'expense', '2026-12-31') $$,
  '42501', null, 'transactions: another user''s account is still refused'
);
select throws_ok(
  $$ update public.transactions set category_id = tests.rec_category_a()
      where id = tests.rec_tx_b() $$,
  '42501', null, 'transactions: another user''s category is still refused'
);
select tests.reset_role();
select is(
  (select count(*) from public.transactions where recurring_transaction_id = tests.rec_rule_a()),
  0::bigint, 'recurring: nothing was attached to user_a''s rule'
);

-- ---------------------------------------------------------------------------
-- The owner's own path works.
-- ---------------------------------------------------------------------------
select tests.authenticate_as(tests.user_a());
select lives_ok(
  $$ insert into public.recurring_transactions
       (user_id, account_id, type, amount_minor, currency, frequency, start_on, end_on, description)
     values (tests.user_a(), tests.rec_account_a(), 'income', 3500000, 'PHP', 'biweekly',
             '2026-01-02', '2026-01-02', 'Salary') $$,
  'recurring: a user can create a rule, ending the day it starts'
);
select lives_ok(
  $$ update public.recurring_transactions
        set frequency = 'weekly', start_on = '2026-01-01', amount_minor = 1
      where description = 'Salary' $$,
  'recurring: an unpaid rule can change its dates'
);
select lives_ok(
  $$ insert into public.transactions
       (id, user_id, account_id, amount_minor, currency, type, occurred_on,
        recurring_transaction_id, recurring_occurrence_on)
     values ('a0000000-0000-4000-8000-0000000008a4', tests.user_a(), tests.rec_account_a(),
             1520000, 'PHP', 'expense', '2026-11-29', tests.rec_rule_a(), '2026-11-30') $$,
  'transactions: a user can record a payment against their own rule'
);

-- ---------------------------------------------------------------------------
-- A paid rule keeps what its period keys are computed from.
-- ---------------------------------------------------------------------------
select throws_ok(
  $$ update public.recurring_transactions set frequency = 'weekly' where id = tests.rec_rule_a() $$,
  '23514', null, 'recurring: a paid rule keeps its frequency'
);
select throws_ok(
  $$ update public.recurring_transactions set start_on = '2026-01-30' where id = tests.rec_rule_a() $$,
  '23514', null, 'recurring: a paid rule keeps its start date'
);
select throws_ok(
  $$ update public.recurring_transactions set type = 'income', category_id = null
      where id = tests.rec_rule_a() $$,
  '23514', null, 'recurring: a paid rule keeps its type'
);
select lives_ok(
  $$ update public.recurring_transactions
        set amount_minor = 1600000, end_on = '2027-06-30', is_active = false, next_on = null,
            frequency = 'monthly', start_on = '2026-01-31'
      where id = tests.rec_rule_a() $$,
  'recurring: a paid rule can change its amount, end and pause'
);

-- ---------------------------------------------------------------------------
-- The link's own shape.
-- ---------------------------------------------------------------------------
select throws_ok(
  $$ insert into public.transactions
       (user_id, account_id, amount_minor, currency, type, occurred_on, recurring_transaction_id)
     values (tests.user_a(), tests.rec_account_a(), 100, 'PHP', 'expense', '2026-12-31', tests.rec_rule_a()) $$,
  '23514', null, 'transactions: a payment must name the occurrence it settles'
);
select throws_ok(
  $$ insert into public.transactions
       (user_id, account_id, amount_minor, currency, type, occurred_on,
        recurring_transaction_id, recurring_occurrence_on)
     values (tests.user_a(), tests.rec_account_a(), 100, 'PHP', 'income', '2026-12-31',
             tests.rec_rule_a(), '2026-12-31') $$,
  '23514', null, 'transactions: income cannot settle a bill'
);
select throws_ok(
  $$ update public.transactions set type = 'income'
      where id = 'a0000000-0000-4000-8000-0000000008a4' $$,
  '23514', null, 'transactions: a payment cannot become income while linked'
);
select throws_ok(
  $$ update public.transactions set recurring_occurrence_on = 'infinity'
      where id = 'a0000000-0000-4000-8000-0000000008a4' $$,
  '23514', null, 'transactions: an occurrence is a real date'
);

-- ---------------------------------------------------------------------------
-- The rule's own checks and guards.
-- ---------------------------------------------------------------------------
select throws_ok(tests.rule_with('amount_minor', '0'), '23514', null, 'recurring: zero is refused');
select throws_ok(tests.rule_with('amount_minor', '9007199254740992'), '23514', null,
  'recurring: an amount the app cannot read exactly is refused');
-- Named: the account's currency would refuse GBP too.
select throws_ok(tests.rule_with('currency', 'GBP'), '23514',
  'new row for relation "recurring_transactions" violates check constraint "recurring_currency_allowed"',
  'recurring: an unsupported currency is refused');
select throws_ok(tests.rule_with('currency', 'USD'), '23514', null,
  'recurring: a currency other than the account''s is refused');
select throws_ok(tests.rule_with('end_on', '2026-01-30'), '23514', null,
  'recurring: an end before the start is refused');
select throws_ok(tests.rule_with('end_on', 'infinity'), '23514', null,
  'recurring: an infinite end is refused');
select throws_ok(tests.rule_with('next_on', 'infinity'), '23514', null,
  'recurring: an infinite next date is refused');
select throws_ok(tests.rule_with('description', pg_catalog.repeat('x', 201)), '23514', null,
  'recurring: a long description is refused');
select throws_ok(
  $$ insert into public.recurring_transactions
       (user_id, account_id, type, amount_minor, currency, frequency, start_on)
     values (tests.user_a(), tests.rec_account_a(), 'transfer', 100, 'PHP', 'monthly', '2026-12-01') $$,
  '23514', null, 'recurring: a recurring transfer is refused'
);
select throws_ok(
  $$ insert into public.recurring_transactions
       (user_id, account_id, category_id, type, amount_minor, currency, frequency, start_on)
     values (tests.user_a(), tests.rec_account_a(), tests.rec_category_a(),
             'income', 100, 'PHP', 'monthly', '2026-12-01') $$,
  '23514', null, 'recurring: income cannot use a spending category'
);
-- The other halves: the category and the account cannot change under a rule.
insert into public.categories (id, user_id, name, type, color, icon)
values ('a0000000-0000-4000-8000-0000000008a5', tests.user_a(), 'Only a rule', 'expense', '#0D9488', 'home');
update public.recurring_transactions
   set category_id = 'a0000000-0000-4000-8000-0000000008a5' where id = tests.rec_rule_a();
select throws_ok(
  $$ update public.categories set type = 'income'
      where id = 'a0000000-0000-4000-8000-0000000008a5' $$,
  '23514', null, 'categories: a category a rule uses keeps its type'
);
insert into public.accounts (id, user_id, name, type, currency)
values ('a0000000-0000-4000-8000-0000000008a6', tests.user_a(), 'Only a rule', 'bank', 'PHP');
insert into public.recurring_transactions
  (user_id, account_id, type, amount_minor, currency, frequency, start_on)
values (tests.user_a(), 'a0000000-0000-4000-8000-0000000008a6', 'expense', 100, 'PHP', 'monthly', '2026-12-01');
select throws_ok(
  $$ update public.accounts set currency = 'USD'
      where id = 'a0000000-0000-4000-8000-0000000008a6' $$,
  '23514', null, 'accounts: an account a rule uses keeps its currency'
);

-- ---------------------------------------------------------------------------
-- Deleting. A rule is an intention: it goes with its account. A payment is
-- history: it stays, no longer linked.
-- ---------------------------------------------------------------------------
delete from public.accounts where id = 'a0000000-0000-4000-8000-0000000008a6';
select is(
  (select count(*) from public.recurring_transactions
    where account_id = 'a0000000-0000-4000-8000-0000000008a6'),
  0::bigint, 'recurring: a rule goes with its account'
);
delete from public.recurring_transactions where id = tests.rec_rule_a();
select results_eq(
  $$ select recurring_transaction_id, recurring_occurrence_on, amount_minor
       from public.transactions where id = 'a0000000-0000-4000-8000-0000000008a4' $$,
  $$ values (null::uuid, '2026-11-30'::date, 1520000::bigint) $$,
  'recurring: deleting a rule keeps its payments'
);

-- Anonymous: nothing. And RLS binds the owner too.
select tests.authenticate_anon();
select is((select count(*) from public.recurring_transactions), 0::bigint,
  'recurring: anon sees no rows');
select throws_ok(
  $$ insert into public.recurring_transactions
       (user_id, account_id, type, amount_minor, currency, frequency, start_on)
     values (tests.user_a(), tests.rec_account_a(), 'expense', 100, 'PHP', 'monthly', '2026-12-01') $$,
  '42501', null, 'recurring: anon cannot insert'
);
select tests.reset_role();
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_catalog.pg_class
    where oid = 'public.recurring_transactions'::regclass),
  'recurring: row level security is enabled and forced'
);

-- A user with a rule and a linked payment still deletes cleanly.
-- As the test owner: the tests cannot act as GoTrue's role, which reads no public
-- table. tests/integration/timeline-queries.test.ts deletes through GoTrue.
update public.transactions
   set recurring_transaction_id = tests.rec_rule_b(), recurring_occurrence_on = '2026-12-05'
 where id = tests.rec_tx_b();
select lives_ok(
  $$ delete from auth.users where id = tests.user_b() $$,
  'recurring: a user with rules and payments can be deleted'
);

select * from finish();
rollback;
