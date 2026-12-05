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
-- So validate in a trigger, using the exact operation the view performs: a
-- value this accepts is, by construction, one the view can use.

create function public.profiles_timezone_known()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  begin
    perform pg_catalog.now() at time zone new.timezone;
  exception when invalid_parameter_value then
    raise exception 'unknown time zone: %', new.timezone
      using errcode = 'check_violation',
            constraint = 'profiles_timezone_known',
            table = 'profiles',
            schema = 'public';
  end;
  return new;
end;
$$;

comment on function public.profiles_timezone_known() is
  'Enforces profiles_timezone_known: the zone works with `at time zone`, as account_balances needs. Not security definer.';

revoke execute on function public.profiles_timezone_known() from public, anon, authenticated;

create trigger profiles_timezone_known
  before insert or update of timezone on public.profiles
  for each row execute function public.profiles_timezone_known();
