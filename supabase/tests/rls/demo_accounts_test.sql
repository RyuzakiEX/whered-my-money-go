-- Demo accounts (M9-B13): an anonymous user is isolated exactly as a
-- registered one, only an anonymous user can be seeded, the number of them is
-- capped, and the cleanup deletes expired demos and no one else.
begin;
\ir helpers.psql

create function tests.demo_new() returns uuid language sql immutable
  as $$ select 'dddddddd-0000-4000-8000-000000000001'::uuid $$;
create function tests.demo_old() returns uuid language sql immutable
  as $$ select 'dddddddd-0000-4000-8000-000000000002'::uuid $$;
create function tests.demo_claimed() returns uuid language sql immutable
  as $$ select 'dddddddd-0000-4000-8000-000000000003'::uuid $$;
-- Auth puts is_anonymous in the token; a policy or function reads it there.
create function tests.authenticate_demo(user_id uuid) returns void
language plpgsql as $$
begin
  perform pg_catalog.set_config('role', 'authenticated', true);
  perform pg_catalog.set_config('request.jwt.claims',
    pg_catalog.json_build_object('sub', user_id::text, 'role', 'authenticated',
                                 'is_anonymous', true)::text, true);
end;
$$;

-- Nothing left over from local use may decide these counts.
delete from auth.users where is_anonymous;
insert into auth.users (id, instance_id, aud, role, email, is_anonymous, created_at)
values
  (tests.demo_new(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', null, true, now() - interval '23 hours'),
  (tests.demo_old(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', null, true, now() - interval '25 hours'),
  (tests.demo_claimed(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'claimed@test.local', true, now() - interval '25 hours');
update auth.users set created_at = now() - interval '2 years'
 where id in (tests.user_a(), tests.user_b());
insert into public.accounts (user_id, name, type, currency)
values (tests.user_a(), 'A bank', 'bank', 'PHP');

-- Transfer group ids are not unique across users, so two registered users and
-- the expired demo can share one. Each sees only their own valid pair, but the
-- cleanup's role sees all six legs and must not judge them as one transfer.
insert into public.accounts (user_id, name, type, currency)
select u, 'Shared ' || d, 'bank', 'PHP'
  from unnest(array[tests.user_a(), tests.user_b()]) u,
       unnest(array['out', 'in']) d;
create function tests.shared_leg(p_user uuid) returns void language sql as $$
  insert into public.transactions
    (user_id, account_id, type, amount_minor, currency, occurred_on, transfer_group_id, transfer_direction)
  select p_user, a.id, 'transfer', 100, 'PHP', '2026-09-01',
         'eeeeeeee-0000-4000-8000-000000000001',
         replace(a.name, 'Shared ', '')::public.transfer_direction
    from public.accounts a where a.user_id = p_user and a.name like 'Shared %';
$$;
select tests.shared_leg(tests.user_a());
select tests.shared_leg(tests.user_b());

select plan(22);

select lives_ok('set constraints all immediate',
  'two users may each hold a valid transfer under the same group id');
set constraints all deferred;

-- Seeding -------------------------------------------------------------------
select tests.authenticate_as(tests.user_b());
select throws_ok(
  $$select public.seed_demo_data('2026-09-09')$$, '42501', null,
  'a registered user''s ledger is never seeded'
);
select tests.authenticate_anon();
select throws_ok(
  $$select public.seed_demo_data('2026-09-09')$$, '42501', null,
  'a signed-out caller cannot seed'
);
select tests.authenticate_demo(tests.demo_old());
select lives_ok($$select public.seed_demo_data('2026-09-09')$$, 'a demo user can');
select tests.authenticate_demo(tests.demo_new());
select lives_ok($$select public.seed_demo_data('2026-09-09')$$, 'and so can another');
select throws_ok(
  $$select public.seed_demo_data('2026-09-09')$$, '55000', null,
  'but only once'
);

-- Isolation -----------------------------------------------------------------
select results_eq(
  'select distinct user_id from public.transactions',
  'select tests.demo_new()',
  'a demo user sees their own transactions and no one else''s'
);
select results_eq(
  'select pg_catalog.count(*)::int from public.accounts', 'values (5)',
  'nor another demo''s or a registered user''s accounts'
);
select results_eq(
  'select pg_catalog.count(*)::int from public.recurring_transactions',
  'values (5)', 'nor another demo''s recurring rules'
);
select throws_ok(
  pg_catalog.format(
    'insert into public.accounts (user_id, name, type, currency) values (%L, ''x'', ''bank'', ''PHP'')',
    tests.user_a()),
  '42501', null, 'and cannot write as someone else'
);
select tests.authenticate_as(tests.user_a());
select results_eq(
  'select name from public.accounts order by name',
  $$values ('A bank'), ('Shared in'), ('Shared out')$$,
  'a registered user sees no demo data'
);

-- Cleanup -------------------------------------------------------------------
select throws_ok(
  'select public.delete_expired_demo_users()', '42501', null,
  'no session may run the cleanup'
);
select tests.authenticate_demo(tests.demo_old());
update public.accounts set exclude_from_safe_to_spend = true where name = 'Payroll Bank';
select tests.reset_role();
select isnt_empty(
  'select 1 from public.audit_log where actor_id = tests.demo_old()',
  'fixture: the expired demo left an audit entry'
);
insert into public.accounts (user_id, name, type, currency)
values (tests.demo_old(), 'Shared out', 'bank', 'PHP'),
       (tests.demo_old(), 'Shared in', 'bank', 'PHP');
select tests.shared_leg(tests.demo_old());
select is(public.delete_expired_demo_users(), 1, 'only the expired demo is deleted');
-- The balance check is deferred to commit, where it would undo the cleanup.
select lives_ok('set constraints all immediate',
  'and the deletion holds at commit, a shared transfer group included');
set constraints all deferred;
select is_empty(
  $$select 1 from auth.users where id = tests.demo_old()
    union all select 1 from public.transactions where user_id = tests.demo_old()
    union all select 1 from public.goals where user_id = tests.demo_old()
    union all select 1 from public.recurring_transactions where user_id = tests.demo_old()
    union all select 1 from public.audit_log where actor_id = tests.demo_old()$$,
  'with everything it owned, its audit entries included'
);
select isnt_empty(
  'select 1 from public.transactions where user_id = tests.demo_new()',
  'a demo under 24 hours old keeps its data'
);
select results_eq(
  $$select pg_catalog.count(*)::int from auth.users
     where id in (tests.user_a(), tests.user_b(), tests.demo_claimed())$$,
  'values (3)',
  'registered users, however old, and one who attached an email are kept'
);
select is(public.delete_expired_demo_users(), 0, 'a second run finds nothing');
select results_eq(
  $$select schedule || ' ' || command from cron.job where jobname = 'delete-expired-demo-users'$$,
  $$values ('47 * * * * select public.delete_expired_demo_users()')$$,
  'the cleanup is scheduled'
);

-- The cap -------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, is_anonymous)
select pg_catalog.gen_random_uuid(), '00000000-0000-0000-0000-000000000000',
       'authenticated', 'authenticated', true
  from pg_catalog.generate_series(
    1, 300 - (select pg_catalog.count(*)::int from auth.users where is_anonymous));
select throws_ok(
  $$insert into auth.users (id, instance_id, aud, role, is_anonymous)
    values (pg_catalog.gen_random_uuid(), '00000000-0000-0000-0000-000000000000',
            'authenticated', 'authenticated', true)$$,
  '53400', null, 'a demo past the cap is refused'
);
select lives_ok(
  $$insert into auth.users (id, instance_id, aud, role, email)
    values (pg_catalog.gen_random_uuid(), '00000000-0000-0000-0000-000000000000',
            'authenticated', 'authenticated', 'new@test.local')$$,
  'while a real sign-up still works'
);

select * from finish();
rollback;
