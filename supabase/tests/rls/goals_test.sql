-- goals and goal_contributions: user isolation, TRANSITIVE OWNERSHIP of the
-- goal (and of the optional account and transaction), and the tables' own
-- invariants (M6-B01, M6-B02).
begin;
\ir helpers.psql

-- Fixed ids, so a write attempted AS user_b can name user_a's rows without
-- reading them (which RLS would prevent).
create function tests.goal_account_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000006a1'::uuid $$;
create function tests.goal_tx_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000006a2'::uuid $$;
create function tests.goal_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000006a3'::uuid $$;
create function tests.goal_account_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000006b1'::uuid $$;
create function tests.goal_tx_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000006b2'::uuid $$;
create function tests.goal_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000006b3'::uuid $$;
create function tests.contribution_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000006b4'::uuid $$;
grant execute on all functions in schema tests to anon, authenticated;

-- Fixtures, as the runner: per user an account, a transaction, a goal and a
-- contribution to it.
insert into public.accounts (id, user_id, name, type, currency)
values
  (tests.goal_account_a(), tests.user_a(), 'A goal savings', 'savings', 'PHP'),
  (tests.goal_account_b(), tests.user_b(), 'B goal savings', 'savings', 'PHP');
insert into public.transactions
  (id, user_id, account_id, amount_minor, currency, type, occurred_on)
values
  (tests.goal_tx_a(), tests.user_a(), tests.goal_account_a(), 500000, 'PHP', 'income', '2026-12-01'),
  (tests.goal_tx_b(), tests.user_b(), tests.goal_account_b(), 500000, 'PHP', 'income', '2026-12-01');
insert into public.goals (id, user_id, name, target_amount_minor, currency)
values
  (tests.goal_a(), tests.user_a(), 'Japan Trip', 12000000, 'PHP'),
  (tests.goal_b(), tests.user_b(), 'Japan Trip', 12000000, 'PHP');
insert into public.goal_contributions
  (id, user_id, goal_id, amount_minor, currency, occurred_on)
values
  (gen_random_uuid(), tests.user_a(), tests.goal_a(), 4200000, 'PHP', '2026-12-01'),
  (tests.contribution_b(), tests.user_b(), tests.goal_b(), 100000, 'PHP', '2026-12-01');

select plan(67);

-- ---------------------------------------------------------------------------
-- The reusable assertion, once per table: 18 tests. Each insert carries
-- user_a's id with user_a's own references, so the refusal comes from the
-- user_id predicate.
-- ---------------------------------------------------------------------------
select tests.assert_user_isolated(
  'goals',
  'user_id',
  $$insert into public.goals (user_id, name, target_amount_minor, currency)
    values (%L, 'Isolation goal', 100, 'PHP')$$
);
select tests.assert_user_isolated(
  'goal_contributions',
  'user_id',
  $$insert into public.goal_contributions (user_id, goal_id, amount_minor, currency, occurred_on)
    values (%L, tests.goal_a(), 100, 'PHP', '2026-12-02')$$
);

-- ---------------------------------------------------------------------------
-- TRANSITIVE OWNERSHIP. Each write carries user_b's OWN user_id, so a policy
-- checking only user_id passes it, and so does the foreign key (FK checks do
-- not apply RLS). These fail against the plausible-looking policy
-- (rls-policies.md#cross-table-ownership).
-- ---------------------------------------------------------------------------
select tests.authenticate_as(tests.user_b());

-- The goal's optional account.
select throws_ok(
  $$ insert into public.goals (user_id, name, target_amount_minor, currency, account_id)
     values (tests.user_b(), 'B on A''s account', 100, 'PHP', tests.goal_account_a()) $$,
  '42501', null,
  'goals: cannot link a goal to another user''s account'
);
select throws_ok(
  $$ update public.goals set account_id = tests.goal_account_a()
     where id = tests.goal_b() $$,
  '42501', null,
  'goals: cannot re-point own goal at another user''s account'
);

-- The contribution's goal: inflating someone else's progress.
select throws_ok(
  $$ insert into public.goal_contributions (user_id, goal_id, amount_minor, currency, occurred_on)
     values (tests.user_b(), tests.goal_a(), 100000, 'PHP', '2026-12-02') $$,
  '42501', null,
  'goal_contributions: cannot contribute to another user''s goal'
);
select throws_ok(
  $$ update public.goal_contributions set goal_id = tests.goal_a()
     where id = tests.contribution_b() $$,
  '42501', null,
  'goal_contributions: cannot move own contribution onto another user''s goal'
);

-- The contribution's optional transaction.
select throws_ok(
  $$ insert into public.goal_contributions
       (user_id, goal_id, amount_minor, currency, occurred_on, transaction_id)
     values (tests.user_b(), tests.goal_b(), 100000, 'PHP', '2026-12-02', tests.goal_tx_a()) $$,
  '42501', null,
  'goal_contributions: cannot link a contribution to another user''s transaction'
);
select throws_ok(
  $$ update public.goal_contributions set transaction_id = tests.goal_tx_a()
     where id = tests.contribution_b() $$,
  '42501', null,
  'goal_contributions: cannot re-link own contribution to another user''s transaction'
);
-- The currency guard must not answer first: it runs as the caller, so it
-- cannot see user_a's goal, and the refusal is the policy's 42501. A
-- security definer guard would answer 23514 "goal … is PHP", disclosing that
-- the goal exists and its currency.
select throws_ok(
  $$ insert into public.goal_contributions (user_id, goal_id, amount_minor, currency, occurred_on)
     values (tests.user_b(), tests.goal_a(), 100000, 'USD', '2026-12-02') $$,
  '42501', null,
  'goal_contributions: another user''s goal discloses nothing through the currency guard'
);
select tests.reset_role();

select is(
  (select pg_catalog.sum(amount_minor) from public.goal_contributions where goal_id = tests.goal_a()),
  4200000::numeric,
  'goal_contributions: user_a''s goal still sums only user_a''s contributions'
);
select is(
  (select count(*) from public.goal_contributions where transaction_id = tests.goal_tx_a()),
  0::bigint,
  'goal_contributions: user_a''s transaction backs no contribution'
);
select is(
  (select count(*) from public.goals where account_id = tests.goal_account_a()),
  0::bigint,
  'goals: user_a''s account backs no goal'
);

-- The owner's own path works: a policy that denies everything also passes
-- every isolation test above.
select tests.authenticate_as(tests.user_a());
select lives_ok(
  $$ insert into public.goals (user_id, name, target_amount_minor, currency, account_id)
     values (tests.user_a(), 'Emergency Fund', 10000000, 'PHP', tests.goal_account_a()) $$,
  'goals: a user can create a goal on their own account'
);
select lives_ok(
  $$ insert into public.goal_contributions
       (user_id, goal_id, amount_minor, currency, occurred_on, transaction_id)
     values (tests.user_a(), tests.goal_a(), 300000, 'PHP', '2026-12-03', tests.goal_tx_a()) $$,
  'goal_contributions: a user can contribute to their own goal from their own transaction'
);
update public.goals set target_amount_minor = 13000000 where id = tests.goal_a();
select is(
  (select target_amount_minor from public.goals where id = tests.goal_a()),
  13000000::bigint,
  'goals: a user can update their own goal'
);
update public.goal_contributions set amount_minor = 350000
  where goal_id = tests.goal_a() and occurred_on = '2026-12-03';
select is(
  (select amount_minor from public.goal_contributions
    where goal_id = tests.goal_a() and occurred_on = '2026-12-03'),
  350000::bigint,
  'goal_contributions: a user can update their own contribution'
);
delete from public.goal_contributions
  where goal_id = tests.goal_a() and occurred_on = '2026-12-03';
select is(
  (select count(*) from public.goal_contributions
    where goal_id = tests.goal_a() and occurred_on = '2026-12-03'),
  0::bigint,
  'goal_contributions: a user can delete their own contribution'
);
delete from public.goals where name = 'Emergency Fund';
select is(
  (select count(*) from public.goals where name = 'Emergency Fund'),
  0::bigint,
  'goals: a user can delete their own goal'
);
select throws_ok(
  $$ update public.goals set user_id = tests.user_b() where user_id = tests.user_a() $$,
  '42501', null,
  'goals: an update moving user_id to another user fails the with check'
);
select throws_ok(
  $$ update public.goal_contributions set user_id = tests.user_b() where user_id = tests.user_a() $$,
  '42501', null,
  'goal_contributions: an update moving user_id to another user fails the with check'
);

-- Anonymous: no rows, no writes.
select tests.authenticate_anon();
select is((select count(*) from public.goals), 0::bigint, 'goals: anon sees no rows');
select is((select count(*) from public.goal_contributions), 0::bigint,
  'goal_contributions: anon sees no rows');
select throws_ok(
  $$ insert into public.goals (user_id, name, target_amount_minor, currency)
     values (tests.user_a(), 'Anon goal', 100, 'PHP') $$,
  '42501', null,
  'goals: anon cannot insert'
);
select throws_ok(
  $$ insert into public.goal_contributions (user_id, goal_id, amount_minor, currency, occurred_on)
     values (tests.user_a(), tests.goal_a(), 100, 'PHP', '2026-12-02') $$,
  '42501', null,
  'goal_contributions: anon cannot insert'
);
select tests.reset_role();

-- RLS is forced, so the table owner is bound too.
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_catalog.pg_class
    where oid = 'public.goals'::regclass),
  'goals: row level security is enabled and forced'
);
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_catalog.pg_class
    where oid = 'public.goal_contributions'::regclass),
  'goal_contributions: row level security is enabled and forced'
);

-- ---------------------------------------------------------------------------
-- Invariants, as the runner (constraints and triggers bind every writer).
-- ---------------------------------------------------------------------------
-- The saved amount is derived, never stored (data-model.md, decision 6).
select hasnt_column('public', 'goals', 'current_amount',
  'goals: there is no stored current_amount');
select hasnt_column('public', 'goals', 'current_amount_minor',
  'goals: there is no stored current_amount_minor');
select enum_has_labels('public', 'goal_status',
  array['active', 'paused', 'achieved', 'archived'],
  'goal_status has the four documented values');
select col_default_is('public', 'goals', 'status', 'active'::public.goal_status,
  'goals: a new goal is active');

create function tests.goal(
  goal_name text default 'Invariant goal',
  target bigint default 100,
  cur text default 'PHP',
  monthly bigint default null
) returns void language sql as $$
  insert into public.goals (user_id, name, target_amount_minor, currency, monthly_target_minor)
  values (tests.user_a(), goal_name, target, cur, monthly)
$$;

select throws_ok($$ select tests.goal(target => 0) $$, '23514',
  'new row for relation "goals" violates check constraint "goals_target_positive"',
  'goals: a zero target is refused');
select throws_ok($$ select tests.goal(target => -100) $$, '23514',
  'new row for relation "goals" violates check constraint "goals_target_positive"',
  'goals: a negative target is refused');
select throws_ok($$ select tests.goal(cur => 'php') $$, '23514',
  'new row for relation "goals" violates check constraint "goals_currency_allowed"',
  'goals: a currency outside the allowlist is refused');
select throws_ok($$ select tests.goal(goal_name => '   ') $$, '23514',
  'new row for relation "goals" violates check constraint "goals_name_length"',
  'goals: a blank name is refused');
select throws_ok($$ select tests.goal(goal_name => pg_catalog.repeat('x', 81)) $$, '23514',
  'new row for relation "goals" violates check constraint "goals_name_length"',
  'goals: a name over 80 characters is refused');
select throws_ok($$ select tests.goal(monthly => -1) $$, '23514',
  'new row for relation "goals" violates check constraint "goals_monthly_target_non_negative"',
  'goals: a negative monthly target is refused');
select lives_ok($$ select tests.goal(goal_name => 'Not contributing', monthly => 0) $$,
  'goals: an explicit zero monthly target is allowed ("not contributing right now")');
select throws_ok($$ select tests.goal(goal_name => 'JAPAN TRIP') $$, '23505',
  'duplicate key value violates unique constraint "goals_unique_name"',
  'goals: a second goal with the same name, in any case, is refused');

create function tests.contribution(
  amount bigint default 100,
  cur text default 'PHP',
  goal uuid default tests.goal_a(),
  note_text text default null
) returns void language sql as $$
  insert into public.goal_contributions (user_id, goal_id, amount_minor, currency, occurred_on, note)
  values (tests.user_a(), goal, amount, cur, '2026-12-05', note_text)
$$;

select throws_ok($$ select tests.contribution(amount => 0) $$, '23514',
  'new row for relation "goal_contributions" violates check constraint "goal_contributions_amount_positive"',
  'goal_contributions: a zero contribution is refused');
select throws_ok($$ select tests.contribution(amount => -500) $$, '23514',
  'new row for relation "goal_contributions" violates check constraint "goal_contributions_amount_positive"',
  'goal_contributions: a negative contribution is refused (a withdrawal is not a contribution)');
select throws_ok($$ select tests.contribution(note_text => pg_catalog.repeat('x', 201)) $$, '23514',
  'new row for relation "goal_contributions" violates check constraint "goal_contributions_note_length"',
  'goal_contributions: a note over 200 characters is refused');

-- The currency guard (goal_contributions_currency_matches_goal), both halves.
select throws_ok($$ select tests.contribution(cur => 'USD') $$, '23514',
  'a contribution must be in its goal''s currency; goal a0000000-0000-4000-8000-0000000006a3 is PHP, not USD',
  'goal_contributions: a contribution in another currency is refused');
select throws_ok(
  $$ update public.goal_contributions set currency = 'USD' where goal_id = tests.goal_a() $$, '23514',
  'a contribution must be in its goal''s currency; goal a0000000-0000-4000-8000-0000000006a3 is PHP, not USD',
  'goal_contributions: an existing contribution cannot change currency');
select throws_ok(
  $$ update public.goals set currency = 'USD' where id = tests.goal_a() $$, '23514',
  'goal currency cannot change while it has contributions (goal a0000000-0000-4000-8000-0000000006a3)',
  'goals: a goal with contributions keeps its currency');
select lives_ok(
  $$ update public.goals set currency = 'USD' where name = 'Not contributing' $$,
  'goals: a goal with no contributions can change currency');
select throws_ok(
  $$ update public.goal_contributions
       set goal_id = (select id from public.goals where name = 'Not contributing')
     where goal_id = tests.goal_a() $$, '23514', null,
  'goal_contributions: a contribution cannot move onto an own goal in another currency');
select lives_ok(
  $$ update public.goals set name = 'Japan Trip 2027' where id = tests.goal_a() $$,
  'goals: a contributed goal can still be renamed');

-- Deleting the transaction keeps the contribution, unlinked: progress must not
-- silently shrink.
select lives_ok(
  $$ insert into public.goal_contributions
       (user_id, goal_id, amount_minor, currency, occurred_on, transaction_id)
     values (tests.user_a(), tests.goal_a(), 250000, 'PHP', '2026-12-06', tests.goal_tx_a()) $$,
  'goal_contributions: fixture: a contribution linked to a transaction');
delete from public.transactions where id = tests.goal_tx_a();
select is(
  (select transaction_id from public.goal_contributions
    where goal_id = tests.goal_a() and occurred_on = '2026-12-06'),
  null::uuid,
  'goal_contributions: deleting the transaction unlinks the contribution and keeps it'
);

-- Deleting the account keeps the goal, unlinked.
update public.goals set account_id = tests.goal_account_a() where id = tests.goal_a();
delete from public.accounts where id = tests.goal_account_a();
select is(
  (select account_id from public.goals where id = tests.goal_a()),
  null::uuid,
  'goals: deleting the account unlinks the goal and keeps it'
);

-- A contribution means nothing without its goal: it goes with it.
delete from public.goals where id = tests.goal_a();
select is(
  (select count(*) from public.goal_contributions where goal_id = tests.goal_a()),
  0::bigint,
  'goal_contributions: deleting a goal deletes its contributions'
);

select * from finish();
rollback;
