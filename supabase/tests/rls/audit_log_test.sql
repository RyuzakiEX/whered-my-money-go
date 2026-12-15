-- audit_log: readable and insertable by its owner, changeable by no one, and
-- written whenever an account's Safe to Spend exclusion changes (M7-B03).
-- Not tests.assert_user_isolated: that assertion needs a table its owner can
-- update, and this one is append-only.
begin;
\ir helpers.psql

create function tests.audit_account_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000008a1'::uuid $$;
grant execute on function tests.audit_account_a() to anon, authenticated;

insert into public.accounts (id, user_id, name, type, currency)
values (tests.audit_account_a(), tests.user_a(), 'A bank', 'bank', 'PHP');
insert into public.audit_log (user_id, actor_id, action)
values (tests.user_b(), tests.user_b(), 'fixture.seeded');

select plan(14);

-- The trigger, as the account's owner. --------------------------------------
select tests.authenticate_as(tests.user_a());

select is_empty(
  'select 1 from public.audit_log',
  'another user''s entries are invisible, and creating an account records nothing'
);

update public.accounts
   set name = 'A bank renamed', exclude_from_safe_to_spend = false
 where id = tests.audit_account_a();
select is_empty(
  'select 1 from public.audit_log',
  'an edit that writes the same flag records nothing'
);

update public.accounts set exclude_from_safe_to_spend = true
 where id = tests.audit_account_a();
select results_eq(
  'select user_id, actor_id, action, entity_type, entity_id, metadata from public.audit_log',
  $$values (tests.user_a(), tests.user_a(), 'account.exclusion_changed', 'account',
            tests.audit_account_a(), '{"excluded_from_safe_to_spend": true}'::jsonb)$$,
  'excluding an account records who, which, and the new value — no amount, no name'
);

update public.accounts set exclude_from_safe_to_spend = false
 where id = tests.audit_account_a();
select results_eq(
  $$select metadata ->> 'excluded_from_safe_to_spend' from public.audit_log order by id$$,
  $$values ('true'), ('false')$$,
  'including it again is its own entry, in order'
);

-- Append-only, for its owner. ------------------------------------------------
select throws_ok(
  $$update public.audit_log set action = 'account.nothing_happened'$$,
  '42501', null, 'the owner cannot rewrite an entry'
);
select throws_ok(
  'delete from public.audit_log', '42501', null, 'the owner cannot delete an entry'
);
select throws_ok(
  'truncate public.audit_log', '42501', null, 'the owner cannot truncate the log'
);

-- What a user may insert. ----------------------------------------------------
select lives_ok(
  $$insert into public.audit_log (user_id, actor_id, action)
    values (tests.user_a(), tests.user_a(), 'goal.deleted')$$,
  'a user can record their own action'
);
select throws_ok(
  $$insert into public.audit_log (user_id, actor_id, action)
    values (tests.user_b(), tests.user_a(), 'goal.deleted')$$,
  '42501', null, 'but not in another user''s log'
);
select throws_ok(
  $$insert into public.audit_log (user_id, actor_id, action)
    values (tests.user_a(), tests.user_b(), 'goal.deleted')$$,
  '42501', null, 'nor as another actor'
);

-- anon. ----------------------------------------------------------------------
select tests.authenticate_anon();
select throws_ok(
  'select 1 from public.audit_log', '42501', null, 'anon cannot read it'
);
select throws_ok(
  $$insert into public.audit_log (action) values ('goal.deleted')$$,
  '42501', null, 'anon cannot write it'
);

-- Deleting the user keeps the record. ----------------------------------------
select tests.reset_role();
delete from auth.users where id = tests.user_a();
select is(
  (select count(*) from public.audit_log where entity_id = tests.audit_account_a()),
  2::bigint,
  'the entries outlive the account and its user'
);
select is(
  (select count(*) from public.audit_log
    where entity_id = tests.audit_account_a() and user_id is not null),
  0::bigint,
  'and no longer belong to anyone'
);

select * from finish();
rollback;
