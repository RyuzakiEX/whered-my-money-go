-- budgets: user isolation, CROSS-TABLE OWNERSHIP of the category, and the
-- table's own invariants (M5-B01, M5-B02).
begin;
\ir helpers.psql

-- Fixed ids, so a write attempted AS user_b can name user_a's rows without
-- reading them (which RLS would prevent).
create function tests.food_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000005a1'::uuid $$;
create function tests.salary_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000005a2'::uuid $$;
create function tests.unused_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000005a3'::uuid $$;
create function tests.food_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000005b1'::uuid $$;
create function tests.budget_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000005b2'::uuid $$;
grant execute on all functions in schema tests to anon, authenticated;

-- Fixtures, as the runner: one budget per user.
insert into public.categories (id, user_id, name, type, icon)
values
  (tests.food_a(), tests.user_a(), 'A budget food', 'expense', 'tag'),
  (tests.salary_a(), tests.user_a(), 'A budget salary', 'income', 'tag'),
  (tests.unused_a(), tests.user_a(), 'A budget unused', 'expense', 'tag'),
  (tests.food_b(), tests.user_b(), 'B budget food', 'expense', 'tag');
insert into public.budgets (id, user_id, category_id, amount_minor, currency, period_start)
values
  (gen_random_uuid(), tests.user_a(), tests.food_a(), 800000, 'PHP', '2026-12-01'),
  (tests.budget_b(), tests.user_b(), tests.food_b(), 500000, 'PHP', '2026-12-01');

select plan(29);

-- The reusable assertion: 9 tests. Its insert carries user_a's id with
-- user_a's category, so the refusal comes from the user_id predicate.
select tests.assert_user_isolated(
  'budgets',
  'user_id',
  $$insert into public.budgets (user_id, category_id, amount_minor, currency, period_start)
    values (%L, tests.food_a(), 100, 'PHP', '2026-11-01')$$
);

-- ---------------------------------------------------------------------------
-- CROSS-TABLE OWNERSHIP. Each write carries user_b's OWN user_id, so a policy
-- checking only user_id passes it, and so does the foreign key (FK checks do
-- not apply RLS). These fail against the plausible-looking policy
-- (rls-policies.md#cross-table-ownership).
-- ---------------------------------------------------------------------------
select tests.authenticate_as(tests.user_b());
select throws_ok(
  $$ insert into public.budgets (user_id, category_id, amount_minor, currency, period_start)
     values (tests.user_b(), tests.food_a(), 100, 'PHP', '2026-11-01') $$,
  '42501', null,
  'budgets: cannot budget against another user''s category'
);
select throws_ok(
  $$ update public.budgets set category_id = tests.food_a()
     where id = tests.budget_b() $$,
  '42501', null,
  'budgets: cannot re-point own budget at another user''s category'
);
select tests.reset_role();
select is(
  (select count(*) from public.budgets where category_id = tests.food_a()),
  1::bigint,
  'budgets: user_a''s category still carries only user_a''s budget'
);

-- The owner's own path works: a policy that denies everything also passes
-- every isolation test above.
select tests.authenticate_as(tests.user_a());
select lives_ok(
  $$ insert into public.budgets (user_id, category_id, amount_minor, currency, period_start)
     values (tests.user_a(), tests.food_a(), 750000, 'PHP', '2026-11-01') $$,
  'budgets: a user can budget their own expense category'
);
update public.budgets set amount_minor = 760000
  where category_id = tests.food_a() and period_start = '2026-11-01';
select is(
  (select amount_minor from public.budgets
    where category_id = tests.food_a() and period_start = '2026-11-01'),
  760000::bigint,
  'budgets: a user can update their own budget'
);
delete from public.budgets
  where category_id = tests.food_a() and period_start = '2026-11-01';
select is(
  (select count(*) from public.budgets
    where category_id = tests.food_a() and period_start = '2026-11-01'),
  0::bigint,
  'budgets: a user can delete their own budget'
);
select throws_ok(
  $$ update public.budgets set user_id = tests.user_b() where user_id = tests.user_a() $$,
  '42501', null,
  'budgets: an update moving user_id to another user fails the with check'
);

-- Anonymous: no rows, no writes.
select tests.authenticate_anon();
select is((select count(*) from public.budgets), 0::bigint, 'budgets: anon sees no rows');
select throws_ok(
  $$ insert into public.budgets (user_id, category_id, amount_minor, currency, period_start)
     values (tests.user_a(), tests.food_a(), 100, 'PHP', '2026-11-01') $$,
  '42501', null,
  'budgets: anon cannot insert'
);
select tests.reset_role();

-- ---------------------------------------------------------------------------
-- Invariants, as the runner (constraints and triggers bind every writer).
-- ---------------------------------------------------------------------------
create function tests.budget(
  amount bigint default 100,
  category uuid default tests.food_a(),
  cur text default 'PHP',
  starts date default '2026-10-01'
) returns void language sql as $$
  insert into public.budgets (user_id, category_id, amount_minor, currency, period_start)
  values (tests.user_a(), category, amount, cur, starts)
$$;

select throws_ok($$ select tests.budget(amount => 0) $$, '23514',
  'new row for relation "budgets" violates check constraint "budgets_amount_positive"',
  'budgets: a zero budget is refused');
select throws_ok($$ select tests.budget(amount => -500) $$, '23514',
  'new row for relation "budgets" violates check constraint "budgets_amount_positive"',
  'budgets: a negative budget is refused');
select throws_ok($$ select tests.budget(cur => 'php') $$, '23514',
  'new row for relation "budgets" violates check constraint "budgets_currency_allowed"',
  'budgets: a currency outside the allowlist is refused');
select throws_ok($$ select tests.budget(starts => '2026-10-15') $$, '23514',
  'new row for relation "budgets" violates check constraint "budgets_period_start_is_month_start"',
  'budgets: a monthly budget must start on the first of a month');
select throws_ok($$ select tests.budget(starts => '2026-12-01') $$, '23505',
  'duplicate key value violates unique constraint "budgets_unique_period"',
  'budgets: a second budget for the same category and month is refused');

-- The expense-only guard (budgets_expense_categories_only).
select throws_ok($$ select tests.budget(category => tests.salary_a()) $$, '23514',
  'a budget needs an expense category; category a0000000-0000-4000-8000-0000000005a2 is income',
  'budgets: an income category cannot be budgeted');
select throws_ok(
  $$ update public.budgets set category_id = tests.salary_a()
     where user_id = tests.user_a() and period_start = '2026-12-01' $$, '23514',
  'a budget needs an expense category; category a0000000-0000-4000-8000-0000000005a2 is income',
  'budgets: an existing budget cannot be moved onto an income category');

-- The other half: a budgeted category keeps its type, even with no
-- transactions (categories_type_locked_when_used).
select lives_ok($$ select tests.budget(category => tests.unused_a()) $$,
  'budgets: fixture: budget a category that has no transactions');
select throws_ok(
  $$ update public.categories set type = 'income' where id = tests.unused_a() $$, '23514',
  'category type cannot change while budgets use it (category a0000000-0000-4000-8000-0000000005a3)',
  'budgets: a budgeted expense category cannot become an income category');
select lives_ok(
  $$ update public.categories set name = 'A budget renamed' where id = tests.unused_a() $$,
  'budgets: a budgeted category can still be renamed');

-- A budget for a deleted category means nothing: it goes with it.
delete from public.categories where id = tests.unused_a();
select is(
  (select count(*) from public.budgets where category_id = tests.unused_a()),
  0::bigint,
  'budgets: deleting a category deletes its budgets'
);

select * from finish();
rollback;
