-- exchange_rates: reference data every signed-in user reads and no client
-- writes; the ingest validation; and the scheduled refresh job (M9-B11,
-- ADR-0008). No network: the job's HTTP responses are planted in
-- net._http_response, and anything it queues is rolled back with the rest.
begin;
\ir helpers.psql

-- A clean slate: a local stack may already hold real rates from the job.
delete from public.exchange_rate_fetches;
delete from public.exchange_rates;

create function tests.frankfurter(p_date text, p_rates jsonb)
returns jsonb language sql immutable
  as $$ select jsonb_build_object('amount', 1.0, 'base', 'EUR', 'date', p_date, 'rates', p_rates) $$;
grant execute on all functions in schema tests to anon, authenticated;

select plan(41);

-- ---------------------------------------------------------------------------
-- Structure and privileges.
-- ---------------------------------------------------------------------------
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class
    where oid = 'public.exchange_rates'::regclass),
  'exchange_rates: RLS enabled and forced'
);
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class
    where oid = 'public.exchange_rate_fetches'::regclass),
  'exchange_rate_fetches: RLS enabled and forced'
);
select is(
  (select schedule || ' ' || command from cron.job
    where jobname = 'refresh-exchange-rates'),
  '17 * * * * select public.refresh_exchange_rates()',
  'the refresh job runs hourly at :17'
);
select ok(
  has_function_privilege('authenticated', 'public.latest_exchange_rates()', 'execute'),
  'authenticated may read the latest rates'
);
select ok(
  not has_function_privilege('anon', 'public.latest_exchange_rates()', 'execute'),
  'anon may not read the latest rates'
);
select ok(
  not has_function_privilege('authenticated', 'public.ingest_exchange_rates(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.ingest_exchange_rates(jsonb)', 'execute'),
  'no client may ingest rates'
);
select ok(
  not has_function_privilege('authenticated', 'public.refresh_exchange_rates()', 'execute')
  and not has_function_privilege('anon', 'public.refresh_exchange_rates()', 'execute'),
  'no client may run the refresh'
);

-- ---------------------------------------------------------------------------
-- ingest_exchange_rates: what is stored, and what is refused.
-- ---------------------------------------------------------------------------
select is(
  public.ingest_exchange_rates(tests.frankfurter('2026-12-10',
    '{"PHP": 69.292, "USD": 1.082, "JPY": 174.42, "GBP": 0.85}')),
  3,
  'ingest stores the three allowlisted rates and ignores GBP'
);
select is(
  (select per_eur::text from public.exchange_rates
    where rate_date = '2026-12-10' and currency = 'PHP'),
  '69.2920000000',
  'ingest keeps the rate exactly'
);
select is(
  (select count(*)::int from public.exchange_rates where currency = 'GBP'),
  0,
  'a currency outside the allowlist is not stored'
);
select is(
  public.ingest_exchange_rates(tests.frankfurter('2026-12-10',
    '{"PHP": 70, "USD": 1.082, "JPY": 174.42}')),
  3,
  're-ingesting a date stores it again'
);
select is(
  (select per_eur::text from public.exchange_rates
    where rate_date = '2026-12-10' and currency = 'PHP'),
  '70.0000000000',
  're-ingesting a date overwrites its rate rather than duplicating it'
);
select is(
  public.ingest_exchange_rates(tests.frankfurter('2026-12-11', '{"PHP": 69.5}')),
  1,
  'a partial response stores what it has'
);
select throws_ok(
  $$ select public.ingest_exchange_rates(
       '{"amount": 1.0, "base": "USD", "date": "2026-12-10", "rates": {"PHP": 58}}') $$,
  '22023', null,
  'a base other than EUR is refused'
);
select throws_ok(
  $$ select public.ingest_exchange_rates(
       '{"amount": 100, "base": "EUR", "date": "2026-12-10", "rates": {"PHP": 6929}}') $$,
  '22023', null,
  'rates for an amount other than one euro are refused'
);
select throws_ok(
  $$ select public.ingest_exchange_rates(tests.frankfurter('2999-01-01', '{"PHP": 69}')) $$,
  '22023', null,
  'a future date is refused'
);
select throws_ok(
  $$ select public.ingest_exchange_rates(tests.frankfurter('11/12/2026', '{"PHP": 69}')) $$,
  '22023', null,
  'a malformed date is refused'
);
select throws_ok(
  $$ select public.ingest_exchange_rates(tests.frankfurter('2026-12-10', '{"PHP": -69}')) $$,
  '22023', null,
  'a negative rate is refused'
);
select throws_ok(
  $$ select public.ingest_exchange_rates(tests.frankfurter('2026-12-10', '{"PHP": "69"}')) $$,
  '22023', null,
  'a rate that is not a JSON number is refused'
);
select throws_ok(
  $$ select public.ingest_exchange_rates(tests.frankfurter('2026-12-10', '{"PHP": 1000000000}')) $$,
  '22023', null,
  'an absurd rate is refused'
);
select throws_ok(
  $$ select public.ingest_exchange_rates('[]') $$,
  '22023', null,
  'a payload that is not an object is refused'
);
select throws_ok(
  $$ insert into public.exchange_rates (rate_date, currency, per_eur)
     values ('2026-12-01', 'GBP', 0.85) $$,
  '23514', null,
  'the table refuses a currency outside the allowlist'
);
select throws_ok(
  $$ insert into public.exchange_rates (rate_date, currency, per_eur)
     values ('2026-12-01', 'PHP', 0) $$,
  '23514', null,
  'the table refuses a zero rate'
);

-- ---------------------------------------------------------------------------
-- latest_exchange_rates: the newest COMPLETE date, rates as text.
-- 2026-12-11 has only PHP, so 2026-12-10 is the answer.
-- ---------------------------------------------------------------------------
select is(
  public.latest_exchange_rates() ->> 'rate_date',
  '2026-12-10',
  'latest rates skip a date missing a currency'
);
select is(
  public.latest_exchange_rates() -> 'per_eur',
  '{"PHP": "70.0000000000", "USD": "1.0820000000", "JPY": "174.4200000000"}'::jsonb,
  'latest rates are text, never JSON numbers'
);

-- ---------------------------------------------------------------------------
-- refresh_exchange_rates: collect earlier responses, then maybe send.
-- Four requests already sent, one per outcome; responses planted by hand.
-- ---------------------------------------------------------------------------
insert into public.exchange_rate_fetches (request_id, requested_at) values
  (900001, now() - interval '1 hour'),
  (900002, now() - interval '1 hour'),
  (900003, now() - interval '1 hour'),
  (900004, now() - interval '7 hours'),
  (900005, now() - interval '5 minutes');
insert into net._http_response (id, status_code, content, timed_out, created) values
  (900001, 200, tests.frankfurter('2026-12-09',
     '{"PHP": 68.9, "USD": 1.07, "JPY": 170.1}')::text, false, now()),
  (900002, 500, 'server error', false, now()),
  (900003, 200, '{"amount": 1.0, "base": "USD", "date": "2026-12-09", "rates": {}}', false, now());
-- 900004 has no response and is past pg_net's six-hour retention.
-- 900005 has no response yet: still in flight.

select lives_ok(
  $$ select public.refresh_exchange_rates() $$,
  'the refresh survives a mix of good, failed and refused responses'
);
select is(
  (select outcome from public.exchange_rate_fetches where request_id = 900001),
  'stored 3',
  'a good response is stored'
);
select is(
  (select count(*)::int from public.exchange_rates where rate_date = '2026-12-09'),
  3,
  'its rates are in the table'
);
select is(
  (select outcome from public.exchange_rate_fetches where request_id = 900002),
  'http 500',
  'an HTTP error is recorded, not stored'
);
select matches(
  (select outcome from public.exchange_rate_fetches where request_id = 900003),
  '^rejected: .*base must be EUR',
  'a response ingest refuses is recorded with the reason'
);
select is(
  (select outcome from public.exchange_rate_fetches where request_id = 900004),
  'expired',
  'a request whose response expired is closed'
);
select ok(
  (select processed_at is null from public.exchange_rate_fetches where request_id = 900005),
  'a request still in flight is left open'
);
select is(
  (select count(*)::int from public.exchange_rate_fetches),
  5,
  'no new request is sent while one is in flight'
);

-- Once the in-flight one is answered and every request is older than three
-- hours, the next run sends a new one (queued, rolled back with the test).
update public.exchange_rate_fetches
   set requested_at = now() - interval '4 hours',
       processed_at = coalesce(processed_at, now()),
       outcome = coalesce(outcome, 'stored 3');
select public.refresh_exchange_rates();
select is(
  (select count(*)::int from public.exchange_rate_fetches where processed_at is null),
  1,
  'a new request is sent when none is outstanding and the last is three hours old'
);

-- ---------------------------------------------------------------------------
-- As clients. Reading is allowed to signed-in users; writing is not, to
-- anyone — a planted rate would convert every user's totals wrongly.
-- ---------------------------------------------------------------------------
select tests.authenticate_as(tests.user_a());
select isnt_empty(
  'select 1 from public.exchange_rates',
  'authenticated can read the rates'
);
select is(
  public.latest_exchange_rates() ->> 'rate_date',
  '2026-12-10',
  'authenticated can call latest_exchange_rates'
);
select throws_ok(
  $$ insert into public.exchange_rates (rate_date, currency, per_eur)
     values ('2026-12-08', 'PHP', 1) $$,
  '42501', null,
  'authenticated cannot insert a rate'
);
select throws_ok(
  $$ update public.exchange_rates set per_eur = 1 $$,
  '42501', null,
  'authenticated cannot change a rate'
);
select throws_ok(
  $$ delete from public.exchange_rates $$,
  '42501', null,
  'authenticated cannot delete a rate'
);
select throws_ok(
  $$ select 1 from public.exchange_rate_fetches $$,
  '42501', null,
  'authenticated cannot read the fetch log'
);

select tests.authenticate_anon();
select throws_ok(
  $$ select 1 from public.exchange_rates $$,
  '42501', null,
  'anon cannot read the rates'
);

select tests.reset_role();
select * from finish();
rollback;
