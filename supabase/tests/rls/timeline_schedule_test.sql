-- timeline_schedule and scheduled_movements: who may call them, and that they
-- read only the caller's rows (M8-B06). What they select is
-- tests/integration/timeline-queries.test.ts's.
begin;
\ir helpers.psql

insert into public.accounts (id, user_id, name, type, currency)
values
  ('a0000000-0000-4000-8000-0000000008a1', tests.user_a(), 'A bank', 'bank', 'PHP'),
  ('b0000000-0000-4000-8000-0000000008b1', tests.user_b(), 'B bank', 'bank', 'PHP');
insert into public.recurring_transactions
  (id, user_id, account_id, type, amount_minor, currency, frequency, start_on)
values
  ('a0000000-0000-4000-8000-0000000008a2', tests.user_a(), 'a0000000-0000-4000-8000-0000000008a1', 'expense', 333, 'PHP', 'weekly', '2026-09-10'),
  ('b0000000-0000-4000-8000-0000000008b2', tests.user_b(), 'b0000000-0000-4000-8000-0000000008b1', 'expense', 777, 'PHP', 'weekly', '2026-09-10');
insert into public.transactions
  (user_id, account_id, amount_minor, currency, type, occurred_on,
   recurring_transaction_id, recurring_occurrence_on)
values
  (tests.user_a(), 'a0000000-0000-4000-8000-0000000008a1', 111, 'PHP', 'expense', '2026-09-20', null, null),
  (tests.user_a(), 'a0000000-0000-4000-8000-0000000008a1', 222, 'PHP', 'expense', '2026-09-08', 'a0000000-0000-4000-8000-0000000008a2', '2026-09-10'),
  (tests.user_b(), 'b0000000-0000-4000-8000-0000000008b1', 999, 'PHP', 'expense', '2026-09-20', null, null),
  (tests.user_b(), 'b0000000-0000-4000-8000-0000000008b1', 888, 'PHP', 'expense', '2026-09-08', 'b0000000-0000-4000-8000-0000000008b2', '2026-09-10');

create function tests.amounts(p_key text) returns jsonb language sql as $$
  select pg_catalog.jsonb_agg(s -> 'amount_minor')
    from pg_catalog.jsonb_array_elements(
      public.timeline_schedule('2026-09-09', '2026-10-09') -> p_key) s;
$$;
grant usage on schema tests to authenticated;
grant execute on function tests.amounts(text) to authenticated;

select plan(9);

select tests.authenticate_as(tests.user_a());
select is(tests.amounts('scheduled'), '[111]'::jsonb, 'scheduled: the caller''s only');
select is(tests.amounts('rules'), '[333]'::jsonb, 'rules: the caller''s only');
select is(tests.amounts('payments'), '[222]'::jsonb, 'payments: the caller''s only');
select is(
  (select array_agg(m.amount_minor) from public.scheduled_movements('2026-09-09', '2026-10-09') m),
  array[111::bigint],
  'scheduled_movements: the caller''s only'
);

select tests.authenticate_anon();
select throws_ok(
  $$select public.timeline_schedule('2026-09-09', '2026-10-09')$$,
  '42501', null, 'anon cannot call timeline_schedule'
);
select throws_ok(
  $$select public.scheduled_movements('2026-09-09', '2026-10-09')$$,
  '42501', null, 'anon cannot call scheduled_movements'
);

select tests.reset_role();
select is(p.prosecdef, false, p.proname || ' is security invoker: RLS applies to the caller')
  from pg_catalog.pg_proc p
 where p.oid in (
   'public.timeline_schedule(date, date)'::regprocedure,
   'public.scheduled_movements(date, date)'::regprocedure,
   'public.safe_to_spend_schedule(date, date, date)'::regprocedure);

select * from finish();
rollback;
