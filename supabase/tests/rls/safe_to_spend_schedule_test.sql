-- safe_to_spend_schedule: who may call it, and that it reads only the
-- caller's rows (M7-B04). What it selects is
-- tests/integration/safe-to-spend-queries.test.ts's.
begin;
\ir helpers.psql

insert into public.accounts (id, user_id, name, type, currency)
values
  ('a0000000-0000-4000-8000-0000000007a1', tests.user_a(), 'A bank', 'bank', 'PHP'),
  ('b0000000-0000-4000-8000-0000000007b1', tests.user_b(), 'B bank', 'bank', 'PHP');
insert into public.transactions
  (user_id, account_id, amount_minor, currency, type, occurred_on)
values
  (tests.user_a(), 'a0000000-0000-4000-8000-0000000007a1', 111, 'PHP', 'expense', '2026-09-20'),
  (tests.user_a(), 'a0000000-0000-4000-8000-0000000007a1', 222, 'PHP', 'income', '2026-09-05'),
  (tests.user_b(), 'b0000000-0000-4000-8000-0000000007b1', 999, 'PHP', 'expense', '2026-09-20'),
  (tests.user_b(), 'b0000000-0000-4000-8000-0000000007b1', 888, 'PHP', 'income', '2026-09-05');

select plan(4);

select tests.authenticate_as(tests.user_a());
select is(
  (select pg_catalog.jsonb_agg(s -> 'amount_minor')
     from pg_catalog.jsonb_array_elements(
       public.safe_to_spend_schedule('2026-09-09', '2026-09-01', '2026-09-30') -> 'scheduled') s),
  '[111]'::jsonb,
  'scheduled: the caller''s bill, not the other user''s'
);
select is(
  public.safe_to_spend_schedule('2026-09-09', '2026-09-01', '2026-09-30') -> 'received_income',
  '[{"currency": "PHP", "amount_minor": 222}]'::jsonb,
  'received_income: the caller''s income only'
);

select tests.authenticate_anon();
select throws_ok(
  $$select public.safe_to_spend_schedule('2026-09-09', '2026-09-01', '2026-09-30')$$,
  '42501', null,
  'anon cannot call it'
);

select tests.reset_role();
select is(
  (select p.prosecdef from pg_catalog.pg_proc p
    where p.oid = 'public.safe_to_spend_schedule(date, date, date)'::regprocedure),
  false,
  'security invoker: RLS applies to the caller'
);

select * from finish();
rollback;
