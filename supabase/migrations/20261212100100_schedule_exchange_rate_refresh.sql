-- M9-B11 — fetch the ECB rates from inside the database, on a schedule.
--
-- ADR-0008: pg_cron runs the job and pg_net makes the HTTP request, so no API
-- key, service-role key or endpoint secret exists anywhere — the job runs as
-- the database itself. Both extensions are available on Supabase's free plan
-- and locally.
--
-- pg_net is asynchronous: http_get() queues the request and returns its id,
-- and the response lands in net._http_response a moment later (kept six
-- hours by default). So each run first COLLECTS the responses of earlier
-- requests, then SENDS a new one when none is outstanding and the last was
-- sent three or more hours ago — about eight small requests a day, and a new
-- ECB rate is stored within a few hours of its ~16:00 CET publication.
--
-- A failure at the source (HTTP error, timeout, a response ingest refuses)
-- is recorded in exchange_rate_fetches.outcome and stores nothing; the app
-- keeps showing the last stored rate with its date.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

create function public.refresh_exchange_rates()
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_fetch record;
  v_response record;
  v_outcome text;
begin
  for v_fetch in
    select f.request_id, f.requested_at
      from public.exchange_rate_fetches f
     where f.processed_at is null
     order by f.request_id
  loop
    select r.status_code, r.content, r.timed_out, r.error_msg
      into v_response
      from net._http_response r
     where r.id = v_fetch.request_id;

    if not found then
      -- Still in flight, or its response already expired from pg_net.
      continue when v_fetch.requested_at > now() - interval '6 hours';
      v_outcome := 'expired';
    elsif v_response.timed_out then
      v_outcome := 'timed out';
    elsif v_response.status_code is distinct from 200 then
      v_outcome := 'http ' || coalesce(v_response.status_code::text, 'error')
        || coalesce(': ' || left(v_response.error_msg, 200), '');
    else
      begin
        v_outcome := 'stored '
          || public.ingest_exchange_rates(v_response.content::jsonb)::text;
      exception when others then
        -- One bad response must not stop the job, nor be retried forever.
        v_outcome := 'rejected: ' || left(sqlerrm, 200);
      end;
    end if;

    update public.exchange_rate_fetches
       set processed_at = now(), outcome = v_outcome
     where request_id = v_fetch.request_id;
  end loop;

  if not exists (
       select 1 from public.exchange_rate_fetches f
        where f.processed_at is null
           or f.requested_at > now() - interval '3 hours'
     ) then
    insert into public.exchange_rate_fetches (request_id)
    values (
      net.http_get(
        url := 'https://api.frankfurter.dev/v1/latest?symbols=PHP,USD,JPY',
        timeout_milliseconds := 10000
      )
    );
  end if;

  -- The log is for diagnosis, not history.
  delete from public.exchange_rate_fetches f
   where f.requested_at < now() - interval '30 days';
end;
$$;

revoke execute on function public.refresh_exchange_rates()
  from public, anon, authenticated;

-- Hourly, at an odd minute so it is not one more job at :00. cron.schedule
-- with a name replaces a job of the same name, so a replay is harmless.
select cron.schedule(
  'refresh-exchange-rates',
  '17 * * * *',
  $$select public.refresh_exchange_rates()$$
);
