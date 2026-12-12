-- profiles_timezone_known also refuses 'Factory'.
--
-- The trigger admits any name in pg_timezone_names. That list includes
-- 'Factory', tzdata's placeholder for "no zone set", which Postgres reads as
-- UTC but Node's ICU rejects (measured on Node 22.22: the only one of the
-- local database's 598 names it rejects). The app reads a zone ICU rejects as
-- the column default (usableTimeZone), so for a 'Factory' profile
-- account_balances would count today in UTC while the rest of the app counts
-- it in Asia/Manila. A dashboard total could then include an expense the
-- balance leaves out. Refusing the name keeps the database and the app on
-- the same today for every value either can store.

create or replace function public.profiles_timezone_known()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.timezone = 'Factory' or not exists (
    select 1 from pg_catalog.pg_timezone_names where name = new.timezone
  ) then
    raise exception 'unknown time zone: %', new.timezone
      using errcode = 'check_violation',
            constraint = 'profiles_timezone_known',
            table = 'profiles',
            schema = 'public';
  end if;
  return new;
end;
$$;

comment on function public.profiles_timezone_known() is
  'Enforces profiles_timezone_known: the zone is a name in pg_timezone_names, so account_balances can use it with `at time zone`, other than Factory, which the app''s ICU rejects. Not security definer.';

revoke execute on function public.profiles_timezone_known() from public, anon, authenticated;

-- A row already holding 'Factory' falls back to the column default, which is
-- what the app has been reading it as. Only the count is reported: never
-- which users.
do $$
declare
  fixed bigint;
begin
  update public.profiles set timezone = 'Asia/Manila' where timezone = 'Factory';
  get diagnostics fixed = row_count;
  raise notice 'profiles_timezone_not_factory: % profile(s) reset to Asia/Manila', fixed;
end;
$$;
