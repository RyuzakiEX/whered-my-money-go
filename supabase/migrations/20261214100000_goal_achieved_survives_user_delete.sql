-- Deleting a user with goal contributions failed with "Database error
-- deleting user" (found by the M6-F01 demo reseed, 2026-12-14).
--
-- GoTrue deletes from auth.users as supabase_auth_admin. The cascade removes
-- the user's goal_contributions, and goal_contributions_sync_achieved
-- (20261214090000) then fires as that role. It reads public.goals, on which
-- supabase_auth_admin has no privilege, so the read raises "permission denied"
-- and the whole account deletion rolls back.
--
-- The fix is the one 20261206100000 made to the transfer-group check: a role
-- that cannot read goals reaches a contribution DELETE only through that
-- cascade, where the goal is going too and there is no status left to keep,
-- so the trigger steps aside. Only on DELETE: an insert or update by such a
-- role is refused by the currency guard first, and the status must never be
-- skipped silently on a write that keeps the row.
--
-- Still not security definer; the body is otherwise unchanged.

create or replace function public.goal_contributions_sync_achieved()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_goal_id uuid;
  v_target bigint;
  v_status public.goal_status;
  v_achieved_at timestamptz;
  v_saved bigint;
begin
  -- Only the auth server's cascade gets here without privilege on goals: see
  -- the header. Querying would fail the account deletion.
  if tg_op = 'DELETE'
     and not pg_catalog.has_table_privilege('public.goals', 'select') then
    return null;
  end if;

  foreach v_goal_id in array (
    case tg_op
      when 'INSERT' then array[new.goal_id]
      when 'DELETE' then array[old.goal_id]
      else array[old.goal_id, new.goal_id]
    end
  ) loop
    -- Lock first, then sum: a concurrent contribution to the same goal waits
    -- here, and this statement's fresh snapshot then sees it.
    select g.target_amount_minor, g.status, g.achieved_at
      into v_target, v_status, v_achieved_at
    from public.goals g
    where g.id = v_goal_id
    for no key update;

    -- Gone (a goal delete cascading to its contributions) or not visible.
    continue when not found;

    select coalesce(sum(c.amount_minor), 0) into v_saved
    from public.goal_contributions c
    where c.goal_id = v_goal_id;

    if public.goal_status_for_saved(v_status, v_saved, v_target) is distinct from v_status
       or (v_saved >= v_target and v_achieved_at is null) then
      update public.goals
      set status = public.goal_status_for_saved(v_status, v_saved, v_target),
          achieved_at = case
            when v_saved >= v_target then coalesce(achieved_at, now())
            else achieved_at
          end
      where id = v_goal_id;
    end if;
  end loop;

  return null;
end;
$$;

comment on function public.goal_contributions_sync_achieved() is
  'Marks a goal achieved when its contributions reach the target, and an achieved goal active again when they fall below. achieved_at is set once and never cleared. Steps aside on a DELETE by a role that cannot read goals (the auth user-delete cascade). Not security definer.';

-- create or replace keeps the grants; restated so this file reads whole.
revoke execute on function public.goal_contributions_sync_achieved() from public, anon, authenticated;
