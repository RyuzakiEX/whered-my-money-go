-- add_goal_contribution_with_transfer (M6-F03): a contribution that moved real
-- money writes the transfer's two legs and the contribution in ONE call, so a
-- failure leaves none of them. It runs as the caller (security invoker), so
-- RLS decides what it may touch, and it re-checks the accounts itself, since
-- it is callable directly through the API. One transaction backs at most one
-- contribution.
begin;
\ir helpers.psql

create function tests.gt_goal_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000008a1'::uuid $$;
create function tests.gt_goal_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000008b1'::uuid $$;
create function tests.gt_spend_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000008a2'::uuid $$;
create function tests.gt_save_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000008a3'::uuid $$;
create function tests.gt_usd_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000008a4'::uuid $$;
create function tests.gt_old_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000008a5'::uuid $$;
create function tests.gt_save_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000008b2'::uuid $$;
grant execute on all functions in schema tests to anon, authenticated;

insert into public.accounts (id, user_id, name, type, currency, archived_at)
values
  (tests.gt_spend_a(), tests.user_a(), 'A wallet', 'cash', 'PHP', null),
  (tests.gt_save_a(), tests.user_a(), 'A savings', 'savings', 'PHP', null),
  (tests.gt_usd_a(), tests.user_a(), 'A dollars', 'savings', 'USD', null),
  (tests.gt_old_a(), tests.user_a(), 'A closed', 'savings', 'PHP', now()),
  (tests.gt_save_b(), tests.user_b(), 'B savings', 'savings', 'PHP', null);
insert into public.goals (id, user_id, name, target_amount_minor, currency)
values
  (tests.gt_goal_a(), tests.user_a(), 'Japan Trip', 12000000, 'PHP'),
  (tests.gt_goal_b(), tests.user_b(), 'Japan Trip', 12000000, 'PHP');

select plan(17);

select has_function(
  'public', 'add_goal_contribution_with_transfer',
  array['uuid', 'uuid', 'uuid', 'bigint', 'date', 'text'],
  'add_goal_contribution_with_transfer exists'
);
select ok(
  not (select prosecdef from pg_proc
       where oid = 'public.add_goal_contribution_with_transfer(uuid,uuid,uuid,bigint,date,text)'::regprocedure),
  'it is security invoker: RLS applies to everything it writes'
);

-- ---------------------------------------------------------------------------
-- The happy path, as the owner.
-- ---------------------------------------------------------------------------
select tests.authenticate_as(tests.user_a());
create temp table gt_result as
select public.add_goal_contribution_with_transfer(
  tests.gt_goal_a(), tests.gt_spend_a(), tests.gt_save_a(),
  500000, '2026-12-01', 'December'
) as r;
grant select on gt_result to authenticated;

select results_eq(
  $$ select t.account_id, t.transfer_direction::text, t.amount_minor, t.currency::text, t.occurred_on
     from public.transactions t
     where t.transfer_group_id = (select (r->>'transfer_group_id')::uuid from gt_result)
     order by t.transfer_direction::text $$,
  $$ values (tests.gt_save_a(), 'in', 500000::bigint, 'PHP', '2026-12-01'::date),
            (tests.gt_spend_a(), 'out', 500000::bigint, 'PHP', '2026-12-01'::date) $$,
  'writes an out leg on the source and an in leg on the destination, in the goal''s currency'
);
select results_eq(
  $$ select c.goal_id, c.amount_minor, c.currency::text, c.occurred_on, c.note, c.transaction_id
     from public.goal_contributions c
     where c.id = (select (r->>'contribution_id')::uuid from gt_result) $$,
  $$ select tests.gt_goal_a(), 500000::bigint, 'PHP', '2026-12-01'::date, 'December',
            (select (r->>'out_id')::uuid from gt_result) $$,
  'writes the contribution, linked to the out leg'
);
select is(
  (select sum(case t.transfer_direction when 'in' then t.amount_minor else -t.amount_minor end)
   from public.transactions t
   where t.transfer_group_id = (select (r->>'transfer_group_id')::uuid from gt_result)),
  0::numeric,
  'the transfer is balance-neutral across the user''s accounts'
);

-- ---------------------------------------------------------------------------
-- Refusals: each leaves nothing behind (the call is one transaction).
-- ---------------------------------------------------------------------------
select throws_ok(
  $$ select public.add_goal_contribution_with_transfer(
       tests.gt_goal_a(), tests.gt_spend_a(), tests.gt_spend_a(), 1000, '2026-12-01', null) $$,
  '23514', null,
  'the same account on both sides is refused'
);
select throws_ok(
  $$ select public.add_goal_contribution_with_transfer(
       tests.gt_goal_a(), tests.gt_spend_a(), tests.gt_usd_a(), 1000, '2026-12-01', null) $$,
  '23514', null,
  'an account in another currency than the goal is refused'
);
select throws_ok(
  $$ select public.add_goal_contribution_with_transfer(
       tests.gt_goal_a(), tests.gt_spend_a(), tests.gt_old_a(), 1000, '2026-12-01', null) $$,
  '23514', null,
  'an archived account is refused'
);
select throws_ok(
  $$ select public.add_goal_contribution_with_transfer(
       tests.gt_goal_a(), tests.gt_spend_a(), tests.gt_save_b(), 1000, '2026-12-01', null) $$,
  'P0002', null,
  'another user''s account is refused, as missing'
);
select throws_ok(
  $$ select public.add_goal_contribution_with_transfer(
       tests.gt_goal_b(), tests.gt_spend_a(), tests.gt_save_a(), 1000, '2026-12-01', null) $$,
  'P0002', null,
  'another user''s goal is refused, as missing'
);
select is(
  (select count(*) from public.transactions where user_id = tests.user_a()),
  2::bigint,
  'the refused calls wrote no transaction'
);
select is(
  (select count(*) from public.goal_contributions where user_id = tests.user_a()),
  1::bigint,
  'and no contribution'
);

-- ---------------------------------------------------------------------------
-- One transaction backs at most one contribution.
-- ---------------------------------------------------------------------------
select throws_ok(
  $$ insert into public.goal_contributions
       (user_id, goal_id, amount_minor, currency, occurred_on, transaction_id)
     values (tests.user_a(), tests.gt_goal_a(), 500000, 'PHP', '2026-12-02',
             (select (r->>'out_id')::uuid from gt_result)) $$,
  '23505', null,
  'a transaction that already backs a contribution cannot back a second'
);
select lives_ok(
  $$ insert into public.goal_contributions
       (user_id, goal_id, amount_minor, currency, occurred_on)
     values (tests.user_a(), tests.gt_goal_a(), 1000, 'PHP', '2026-12-02'),
            (tests.user_a(), tests.gt_goal_a(), 1000, 'PHP', '2026-12-03') $$,
  'contributions without a transaction are unaffected'
);

-- ---------------------------------------------------------------------------
-- Who may call it.
-- ---------------------------------------------------------------------------
select tests.authenticate_anon();
select throws_ok(
  $$ select public.add_goal_contribution_with_transfer(
       tests.gt_goal_a(), tests.gt_spend_a(), tests.gt_save_a(), 1000, '2026-12-01', null) $$,
  '42501', null,
  'anon cannot execute it'
);
select tests.reset_role();

select ok(
  not pg_catalog.has_function_privilege('public',
    'public.add_goal_contribution_with_transfer(uuid,uuid,uuid,bigint,date,text)', 'execute'),
  'PUBLIC has no execute'
);
select ok(
  pg_catalog.has_function_privilege('authenticated',
    'public.add_goal_contribution_with_transfer(uuid,uuid,uuid,bigint,date,text)', 'execute'),
  'authenticated has execute'
);

select * from finish();
rollback;
