-- M9-B11 — ECB reference rates, stored once a day for display conversion.
--
-- ADR-0008: amounts stay in the currency they were recorded in; a total that
-- spans currencies is converted into the profile currency when it is shown,
-- at the latest stored rate. This table is that rate source. It is the first
-- table no user owns: every signed-in user reads the same rows, and only the
-- database's own scheduled job (20261212100100) writes them.
--
-- One row per (rate_date, currency): how many units of `currency` one euro
-- bought on that date, as published by the European Central Bank and served
-- by Frankfurter (https://frankfurter.dev, free, no API key). EUR itself is
-- the base and has no row (its rate is 1 by definition), so a cross rate such
-- as USD -> PHP is per_eur(PHP) / per_eur(USD), computed exactly in lib/core.
--
-- `numeric`, not `bigint`: a rate is a ratio, not money, so ADR-0005's
-- "no numeric money columns" does not apply. It never reaches JavaScript as a
-- number: clients cannot select the table at all, only call
-- latest_exchange_rates(), which returns each rate as text; lib/core parses
-- the decimal string into an exact BigInt fraction (a float rate is exactly
-- the drift ADR-0005 exists to prevent).
create table public.exchange_rates (
  rate_date date not null,
  currency char(3) not null,
  per_eur numeric(20, 10) not null,
  fetched_at timestamptz not null default now(),
  primary key (rate_date, currency),
  -- The profile allowlist (lib/core/money/currency.ts) minus EUR, the base.
  constraint exchange_rates_currency_allowed
    check (currency in ('PHP', 'USD', 'JPY')),
  constraint exchange_rates_per_eur_positive check (per_eur > 0)
);

comment on table public.exchange_rates is
  'ECB reference rates per euro (ADR-0008). Written only by refresh_exchange_rates().';

-- No client touches the table directly: RLS forced with no policy, and no
-- privilege. Reading goes through latest_exchange_rates() (security definer,
-- below), so a rate never leaves as a JSON number; writing is the scheduled
-- job's alone, so a client can never plant a rate that converts its own (or
-- anyone's) totals wrongly.
alter table public.exchange_rates enable row level security;
alter table public.exchange_rates force row level security;
revoke all on table public.exchange_rates from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The fetch log: one row per HTTP request the job sends, so the next run can
-- collect its response (pg_net is asynchronous) and so a failing source is
-- visible. Internal: RLS on with no policy, and no client privileges at all.
-- ---------------------------------------------------------------------------
create table public.exchange_rate_fetches (
  -- Its own key, not pg_net's request id: that id comes from an UNLOGGED
  -- sequence, which restarts at 1 after crash recovery or a restore, so it
  -- repeats. A unique request_id would then refuse every new request until
  -- the sequence caught up — days without rates.
  id bigint generated always as identity primary key,
  request_id bigint not null,
  requested_at timestamptz not null default now(),
  processed_at timestamptz,
  outcome text,
  constraint exchange_rate_fetches_outcome_when_processed
    check ((processed_at is null) = (outcome is null))
);

comment on table public.exchange_rate_fetches is
  'pg_net requests sent by refresh_exchange_rates() and what came of each.';

alter table public.exchange_rate_fetches enable row level security;
alter table public.exchange_rate_fetches force row level security;
revoke all on table public.exchange_rate_fetches from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ingest_exchange_rates(payload): validate one Frankfurter response and store
-- its rates. Kept apart from the HTTP plumbing so it can be tested directly.
--
-- Refuses (raises) rather than storing anything doubtful: a base other than
-- EUR, a missing or future date, a rate that is not a number inside its
-- currency's plausible band (below). A
-- currency outside the allowlist is ignored; one the response lacks is simply
-- not updated. Re-ingesting the same date overwrites it (the ECB's figures
-- for a date are final; a correction should win). Returns the rows stored.
-- ---------------------------------------------------------------------------
create function public.ingest_exchange_rates(p_payload jsonb)
returns integer
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_date date;
  v_rates jsonb;
  v_currency text;
  v_value jsonb;
  v_rate numeric;
  v_low numeric;
  v_high numeric;
  v_stored integer := 0;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ingest_exchange_rates: payload is not an object'
      using errcode = 'invalid_parameter_value';
  end if;
  if p_payload ->> 'base' is distinct from 'EUR' then
    raise exception 'ingest_exchange_rates: base must be EUR, got %',
      coalesce(p_payload ->> 'base', 'nothing')
      using errcode = 'invalid_parameter_value';
  end if;
  -- `amount` is how many euros the rates are for; anything but 1 would scale
  -- every rate.
  if (p_payload -> 'amount') is null
     or jsonb_typeof(p_payload -> 'amount') <> 'number'
     or (p_payload ->> 'amount')::numeric <> 1 then
    raise exception 'ingest_exchange_rates: amount must be 1'
      using errcode = 'invalid_parameter_value';
  end if;
  if coalesce(p_payload ->> 'date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'ingest_exchange_rates: date is missing or malformed'
      using errcode = 'invalid_parameter_value';
  end if;
  v_date := (p_payload ->> 'date')::date;
  -- A day of slack for the ECB's timezone; a date beyond that is a bad source.
  if v_date > (now() at time zone 'utc')::date + 1 then
    raise exception 'ingest_exchange_rates: date % is in the future', v_date
      using errcode = 'invalid_parameter_value';
  end if;

  v_rates := p_payload -> 'rates';
  if v_rates is null or jsonb_typeof(v_rates) <> 'object' then
    raise exception 'ingest_exchange_rates: rates is not an object'
      using errcode = 'invalid_parameter_value';
  end if;

  foreach v_currency in array array['PHP', 'USD', 'JPY'] loop
    v_value := v_rates -> v_currency;
    continue when v_value is null;
    if jsonb_typeof(v_value) <> 'number' then
      raise exception 'ingest_exchange_rates: % rate is not a number', v_currency
        using errcode = 'invalid_parameter_value';
    end if;
    v_rate := (v_value #>> '{}')::numeric;
    -- A plausible band per currency, several times wider than any move the
    -- euro has made against it: wide enough never to refuse a real rate,
    -- narrow enough to refuse a shifted decimal point or a planted value,
    -- which range validation alone would store and every converted total
    -- would then show. A real rate leaving its band is a reason to revisit
    -- ADR-0008, not to store it unseen.
    v_low := case v_currency when 'PHP' then 20 when 'USD' then 0.3 else 50 end;
    v_high := case v_currency when 'PHP' then 300 when 'USD' then 3 else 500 end;
    if v_rate < v_low or v_rate > v_high then
      raise exception 'ingest_exchange_rates: % rate % is outside % to %',
        v_currency, v_rate, v_low, v_high
        using errcode = 'invalid_parameter_value';
    end if;

    insert into public.exchange_rates (rate_date, currency, per_eur, fetched_at)
    values (v_date, v_currency, v_rate, now())
    on conflict (rate_date, currency) do update
      set per_eur = excluded.per_eur,
          fetched_at = excluded.fetched_at;
    v_stored := v_stored + 1;
  end loop;

  return v_stored;
end;
$$;

revoke execute on function public.ingest_exchange_rates(jsonb)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- latest_exchange_rates(): what the app reads. The most recent date for which
-- every allowlisted currency has a rate, with each rate as TEXT so it never
-- passes through a JavaScript float. Null when no complete date exists.
-- Security DEFINER, the one way a client reads the table: it takes no input
-- and returns only public reference data, and `search_path = ''` with
-- qualified names closes the search_path attack (rls-policies.md).
-- ---------------------------------------------------------------------------
create function public.latest_exchange_rates()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with complete as (
    select r.rate_date
      from public.exchange_rates r
     group by r.rate_date
    having count(*) = 3
     order by r.rate_date desc
     limit 1
  )
  select jsonb_build_object(
           'rate_date', c.rate_date,
           'per_eur', jsonb_object_agg(r.currency, r.per_eur::text)
         )
    from complete c
    join public.exchange_rates r on r.rate_date = c.rate_date
   group by c.rate_date
$$;

revoke execute on function public.latest_exchange_rates() from public, anon;
grant execute on function public.latest_exchange_rates() to authenticated;
