-- M2-B02 follow-on — profiles.timezone must be a zone this database knows.
--
-- account_balances computes the owner's today as
-- `now() at time zone profiles.timezone`, the first place the database itself
-- reads the column. `at time zone` raises 22023 for a zone it does not know,
-- so one unknown value would fail EVERY balance read for that user — the
-- accounts list and every account page.
--
-- Until now only the app validated the zone (M1-B07), because a check
-- constraint cannot consult pg_timezone_names. But profiles_update_own lets a
-- signed-in user PATCH their own profile directly through PostgREST, skipping
-- the app, and the app's zone list (ICU) need not match this server's tzdata.
--
-- So validate in a trigger. The test is membership in pg_timezone_names, not
-- "does `at time zone` accept it": that also accepts abbreviations ('PST')
-- and POSIX strings, and POSIX reads 'UTC+8' as eight hours WEST of UTC, so a
-- user meaning Manila would get a today sixteen hours behind theirs. Every
-- name in pg_timezone_names is one `at time zone` accepts, so a value this
-- allows is still, by construction, one the view can use.

create function public.profiles_timezone_known()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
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
  'Enforces profiles_timezone_known: the zone is a name in pg_timezone_names, so account_balances can use it with `at time zone`. Not security definer.';

revoke execute on function public.profiles_timezone_known() from public, anon, authenticated;

-- Rows written before this trigger existed were checked only by the app, or
-- not at all (a direct PATCH). A zone that is not a known name is unusable,
-- and would fail the owner's every balance read, so it falls back to the
-- column default. Only the count is reported: never which users.
do $$
declare
  fixed bigint;
begin
  update public.profiles p
     set timezone = 'Asia/Manila'
   where not exists (
     select 1 from pg_catalog.pg_timezone_names z where z.name = p.timezone
   );
  get diagnostics fixed = row_count;
  raise notice 'profiles_timezone_known: % profile(s) reset to Asia/Manila', fixed;
end;
$$;

create trigger profiles_timezone_known
  before insert or update of timezone on public.profiles
  for each row execute function public.profiles_timezone_known();
