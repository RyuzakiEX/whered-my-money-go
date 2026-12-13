-- goal_progress and the achieved state (M6-B06): the view derives a goal's
-- saved amount under the reader's RLS, and the triggers keep a goal's status
-- in line with its contributions — achieved when they reach the target,
-- active again when they fall below, achieved_at stamped once and kept.
begin;
\ir helpers.psql

create function tests.gp_goal_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000007a1'::uuid $$;
create function tests.gp_goal_b() returns uuid language sql immutable
  as $$ select 'b0000000-0000-4000-8000-0000000007b1'::uuid $$;
create function tests.gp_goal_c() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000007a3'::uuid $$;
create function tests.gp_contribution_a() returns uuid language sql immutable
  as $$ select 'a0000000-0000-4000-8000-0000000007a2'::uuid $$;
grant execute on all functions in schema tests to anon, authenticated;

insert into public.goals (id, user_id, name, target_amount_minor, currency)
values
  (tests.gp_goal_a(), tests.user_a(), 'Laptop', 1000, 'PHP'),
  (tests.gp_goal_b(), tests.user_b(), 'Laptop', 1000, 'PHP');
insert into public.goal_contributions
  (user_id, goal_id, amount_minor, currency, occurred_on)
values
  (tests.user_b(), tests.gp_goal_b(), 700, 'PHP', '2026-11-02');

select plan(30);

-- ---------------------------------------------------------------------------
-- The view.
-- ---------------------------------------------------------------------------
select has_view('public', 'goal_progress', 'goal_progress exists');
select ok(
  (select 'security_invoker=true' = any (reloptions)
   from pg_class where oid = 'public.goal_progress'::regclass),
  'goal_progress: security_invoker, so RLS applies to the reader'
);

select tests.authenticate_as(tests.user_a());

select results_eq(
  $$ select saved_minor, remaining_minor, contribution_count, first_contribution_on
     from public.goal_progress where goal_id = tests.gp_goal_a() $$,
  $$ values (0::bigint, 1000::bigint, 0, null::date) $$,
  'goal_progress: a goal with no contributions has saved 0 and the whole target left'
);
select is(
  (select count(*) from public.goal_progress where goal_id = tests.gp_goal_b()),
  0::bigint,
  'goal_progress: another user''s goal is invisible'
);

-- ---------------------------------------------------------------------------
-- Reaching the target, as the owner.
-- ---------------------------------------------------------------------------
insert into public.goal_contributions
  (id, user_id, goal_id, amount_minor, currency, occurred_on)
values
  (tests.gp_contribution_a(), tests.user_a(), tests.gp_goal_a(), 400, 'PHP', '2026-11-01');
select is(
  (select status::text from public.goals where id = tests.gp_goal_a()),
  'active',
  'a contribution short of the target leaves the goal active'
);
select is(
  (select achieved_at from public.goals where id = tests.gp_goal_a()),
  null,
  'achieved_at stays null short of the target'
);

insert into public.goal_contributions
  (user_id, goal_id, amount_minor, currency, occurred_on)
values
  (tests.user_a(), tests.gp_goal_a(), 600, 'PHP', '2026-12-01');
select is(
  (select status::text from public.goals where id = tests.gp_goal_a()),
  'achieved',
  'reaching the target exactly marks the goal achieved'
);
select isnt(
  (select achieved_at from public.goals where id = tests.gp_goal_a()),
  null,
  'reaching the target stamps achieved_at'
);
select results_eq(
  $$ select saved_minor, remaining_minor, contribution_count, first_contribution_on, last_contribution_on
     from public.goal_progress where goal_id = tests.gp_goal_a() $$,
  $$ values (1000::bigint, 0::bigint, 2, '2026-11-01'::date, '2026-12-01'::date) $$,
  'goal_progress: sums the contributions and floors the remainder at 0'
);

-- Pin the stamp to a known past moment: now() is constant inside this test's
-- transaction, so only a fixed value proves it is never moved or cleared.
-- Only the database writes the stamp (the trigger keeps the stored one), so
-- the runner pins it with triggers off.
select tests.reset_role();
set local session_replication_role = replica;
update public.goals set achieved_at = '2000-01-01T00:00:00Z'
where id = tests.gp_goal_a();
set local session_replication_role = origin;
select tests.authenticate_as(tests.user_a());

-- The owner can neither clear nor move it through the API.
update public.goals set achieved_at = null where id = tests.gp_goal_a();
select is(
  (select achieved_at from public.goals where id = tests.gp_goal_a()),
  '2000-01-01T00:00:00Z'::timestamptz,
  'achieved_at cannot be cleared by a direct update'
);
update public.goals set achieved_at = now() where id = tests.gp_goal_a();
select is(
  (select achieved_at from public.goals where id = tests.gp_goal_a()),
  '2000-01-01T00:00:00Z'::timestamptz,
  'achieved_at cannot be moved by a direct update'
);

-- Over-funding keeps it achieved with the same stamp.
insert into public.goal_contributions
  (user_id, goal_id, amount_minor, currency, occurred_on)
values
  (tests.user_a(), tests.gp_goal_a(), 50, 'PHP', '2026-12-02');
select is(
  (select achieved_at from public.goals where id = tests.gp_goal_a()),
  '2000-01-01T00:00:00Z'::timestamptz,
  'a later contribution does not move achieved_at'
);

-- ---------------------------------------------------------------------------
-- Falling below: reopened, stamp kept.
-- ---------------------------------------------------------------------------
delete from public.goal_contributions where id = tests.gp_contribution_a();
select is(
  (select status::text from public.goals where id = tests.gp_goal_a()),
  'active',
  'deleting a contribution below the target reopens the goal'
);
select is(
  (select achieved_at from public.goals where id = tests.gp_goal_a()),
  '2000-01-01T00:00:00Z'::timestamptz,
  'reopening keeps achieved_at: the goal was reached'
);

-- Saved is now 650. Reducing a contribution is the same as deleting one.
update public.goal_contributions set amount_minor = 950
where goal_id = tests.gp_goal_a() and amount_minor = 600;
select is(
  (select status::text from public.goals where id = tests.gp_goal_a()),
  'achieved',
  'raising a contribution to the target achieves the goal again'
);
select is(
  (select achieved_at from public.goals where id = tests.gp_goal_a()),
  '2000-01-01T00:00:00Z'::timestamptz,
  'achieving a reopened goal keeps the first achieved_at'
);
update public.goal_contributions set amount_minor = 100
where goal_id = tests.gp_goal_a() and amount_minor = 950;
select is(
  (select status::text from public.goals where id = tests.gp_goal_a()),
  'active',
  'reducing a contribution below the target reopens the goal'
);

-- ---------------------------------------------------------------------------
-- The target moving. Saved is 150.
-- ---------------------------------------------------------------------------
update public.goals set target_amount_minor = 150 where id = tests.gp_goal_a();
select is(
  (select status::text from public.goals where id = tests.gp_goal_a()),
  'achieved',
  'lowering the target to the saved amount achieves the goal'
);
update public.goals set target_amount_minor = 5000 where id = tests.gp_goal_a();
select is(
  (select status::text from public.goals where id = tests.gp_goal_a()),
  'active',
  'raising the target above the saved amount reopens the goal'
);
update public.goals set name = 'Laptop Pro' where id = tests.gp_goal_a();
select is(
  (select status::text from public.goals where id = tests.gp_goal_a()),
  'active',
  'an unrelated edit leaves the status alone'
);

-- ---------------------------------------------------------------------------
-- Status written directly is held to the saved amount.
-- ---------------------------------------------------------------------------
update public.goals set status = 'achieved' where id = tests.gp_goal_a();
select is(
  (select status::text from public.goals where id = tests.gp_goal_a()),
  'active',
  'a goal below its target cannot be set achieved directly'
);

-- A goal cannot be created achieved, or with a stamp, before anything is
-- saved.
insert into public.goals
  (id, user_id, name, target_amount_minor, currency, status, achieved_at)
values
  (tests.gp_goal_c(), tests.user_a(), 'Bike', 100, 'PHP', 'achieved', '2001-01-01T00:00:00Z');
select results_eq(
  $$ select status::text, achieved_at from public.goals where id = tests.gp_goal_c() $$,
  $$ values ('active', null::timestamptz) $$,
  'a new goal is active with no stamp, whatever the writer sent'
);

-- Paused and archived are the user's choices: funding a paused goal stamps
-- achieved_at but leaves it paused.
update public.goals set status = 'paused' where id = tests.gp_goal_c();
insert into public.goal_contributions
  (user_id, goal_id, amount_minor, currency, occurred_on)
values
  (tests.user_a(), tests.gp_goal_c(), 100, 'PHP', '2026-12-03');
select is(
  (select status::text from public.goals where id = tests.gp_goal_c()),
  'paused',
  'a paused goal stays paused when funded'
);
select isnt(
  (select achieved_at from public.goals where id = tests.gp_goal_c()),
  null,
  'funding a paused goal stamps achieved_at'
);
update public.goals set status = 'active' where id = tests.gp_goal_c();
select is(
  (select status::text from public.goals where id = tests.gp_goal_c()),
  'achieved',
  'resuming a funded goal makes it achieved, not active'
);

-- ---------------------------------------------------------------------------
-- No reach into another user's goal through the trigger, and none for anon.
-- ---------------------------------------------------------------------------
-- user_b's goal is 300 short; user_a tries to fund it with user_a's own id.
select throws_ok(
  $$ insert into public.goal_contributions (user_id, goal_id, amount_minor, currency, occurred_on)
     values (tests.user_a(), tests.gp_goal_b(), 300, 'PHP', '2026-12-04') $$,
  '42501', null,
  'user_a cannot contribute to user_b''s goal to flip its status'
);
select is(
  (select status::text from public.goals where id = tests.gp_goal_b()),
  null,
  'user_a still cannot see user_b''s goal'
);

select tests.authenticate_anon();
select throws_ok(
  $$ select count(*) from public.goal_progress $$,
  '42501', null,
  'goal_progress: anon has no access'
);
select tests.reset_role();

select is(
  (select status::text from public.goals where id = tests.gp_goal_b()),
  'active',
  'user_b''s goal stays active after user_a''s attempt'
);

-- A goal delete cascades its contributions; the trigger finds no goal to
-- update and does not fail the delete. As the owner, under RLS.
select tests.authenticate_as(tests.user_a());
delete from public.goals where id = tests.gp_goal_a();
select tests.reset_role();
select is(
  (select count(*) from public.goal_contributions where goal_id = tests.gp_goal_a()),
  0::bigint,
  'deleting a goal still cascades its contributions'
);

select * from finish();
rollback;
