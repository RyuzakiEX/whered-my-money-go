-- M6-B06 — a goal's saved amount, and its achieved state
-- (data-model.md#goal_progress--a-goals-saved-amount-m6, #triggers).
--
-- 1. `goal_progress`: the saved amount is a sum over contributions, derived on
--    read like an account balance. security_invoker, so RLS on goals and
--    goal_contributions applies to whoever reads it.
-- 2. `goals_sync_achieved`: when contributions reach the target the goal is
--    `achieved` and `achieved_at` is stamped; when they fall back below it (a
--    contribution deleted or reduced, or the target raised) an achieved goal
--    is `active` again. `achieved_at` is never cleared: the goal *was*
--    reached. `paused` and `archived` are the user's choices and are left
--    alone; only `achieved_at` is stamped on them.
-- 3. The currency guard now takes the goal row `for no key update` rather
--    than `for share`. The achieved trigger updates the goal after the
--    insert, and two concurrent contributions to one goal, each holding a
--    share lock while waiting to update, would deadlock. With the stronger
--    lock the second waits for the first to commit, and then sums both.
--    Writes that touch two goals in opposite orders (moving contributions
--    between goals both ways at once) can still deadlock; Postgres aborts
--    one with 40P01, so no figure is wrong, and no action moves contributions.
--
-- None of these functions is security definer: each runs as the caller,
-- touching only the caller's own goal (RLS answers for anything else).

-- 1 -----------------------------------------------------------------------

create view public.goal_progress with (security_invoker = true) as
select
  g.id                                                  as goal_id,
  g.user_id,
  g.currency,
  g.target_amount_minor,
  coalesce(sum(c.amount_minor), 0)::bigint              as saved_minor,
  greatest(g.target_amount_minor
           - coalesce(sum(c.amount_minor), 0), 0)::bigint as remaining_minor,
  count(c.id)::integer                                  as contribution_count,
  min(c.occurred_on)                                    as first_contribution_on,
  max(c.occurred_on)                                    as last_contribution_on
from public.goals g
left join public.goal_contributions c on c.goal_id = g.id
group by g.id;

comment on view public.goal_progress is
  'A goal''s saved amount: the sum of its contributions, derived on read (never stored). security_invoker, so RLS applies. No projection: that is lib/core''s.';

revoke all on public.goal_progress from anon;
grant select on public.goal_progress to authenticated;

-- 2 -----------------------------------------------------------------------

-- The status a goal should have for a saved amount: the one rule, shared by
-- both triggers below.
create function public.goal_status_for_saved(
  p_status public.goal_status,
  p_saved bigint,
  p_target bigint
)
returns public.goal_status
language sql
immutable
set search_path = ''
as $$
  select case
    when p_status = 'active' and p_saved >= p_target then 'achieved'::public.goal_status
    when p_status = 'achieved' and p_saved < p_target then 'active'::public.goal_status
    else p_status
  end;
$$;

-- The triggers below call it as the signed-in user, so `authenticated` keeps
-- execute; it is a pure case expression and reads nothing.
revoke execute on function public.goal_status_for_saved(public.goal_status, bigint, bigint)
  from public, anon;
grant execute on function public.goal_status_for_saved(public.goal_status, bigint, bigint)
  to authenticated;

-- After a contribution changes: re-sum the goal (or both goals, when one moved
-- between goals) and bring its status in line.
create function public.goal_contributions_sync_achieved()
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
  'Marks a goal achieved when its contributions reach the target, and an achieved goal active again when they fall below. achieved_at is set once and never cleared. Not security definer.';

revoke execute on function public.goal_contributions_sync_achieved() from public, anon, authenticated;

create trigger goal_contributions_sync_achieved
  after insert or update of goal_id, amount_minor or delete on public.goal_contributions
  for each row execute function public.goal_contributions_sync_achieved();

-- Before the target changes: raising it above the saved amount reopens an
-- achieved goal; lowering it to the saved amount or below achieves an active
-- one.
create function public.goals_sync_achieved_on_target()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_saved bigint;
begin
  select coalesce(sum(c.amount_minor), 0) into v_saved
  from public.goal_contributions c
  where c.goal_id = new.id;

  new.status := public.goal_status_for_saved(new.status, v_saved, new.target_amount_minor);

  -- achieved_at is the database's to write, once. A new goal has no
  -- contributions and so no stamp; on update the stored stamp is kept
  -- whatever the writer sent, and set only the first time the goal is funded.
  -- A direct API write can neither forge nor clear it.
  if tg_op = 'INSERT' then
    new.achieved_at := null;
  else
    new.achieved_at := old.achieved_at;
    if new.achieved_at is null and v_saved >= new.target_amount_minor then
      new.achieved_at := now();
    end if;
  end if;
  return new;
end;
$$;

comment on function public.goals_sync_achieved_on_target() is
  'Re-judges a goal''s achieved state on insert and when its target, status or stamp changes; achieved_at is written once, by the database only. Not security definer.';

revoke execute on function public.goals_sync_achieved_on_target() from public, anon, authenticated;

-- On insert too: a goal cannot be created `achieved` (or with a stamp) before
-- anything is saved. On update of the target, the status (a goal set back to
-- active that is already funded is achieved, not active), or the stamp itself.
create trigger goals_sync_achieved_on_target
  before insert or update of target_amount_minor, status, achieved_at on public.goals
  for each row execute function public.goals_sync_achieved_on_target();

-- 3 -----------------------------------------------------------------------

create or replace function public.goal_contributions_currency_matches_goal()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_goal_currency char(3);
begin
  -- `for no key update`, not `for share`: goal_contributions_sync_achieved
  -- updates this goal after the insert, and two share locks waiting on each
  -- other to update would deadlock. Foreign-key checks take `for key share`,
  -- which this does not block.
  select g.currency into v_goal_currency
  from public.goals g
  where g.id = new.goal_id
  for no key update;

  -- Not visible: another user's goal, or none. RLS and the foreign key answer
  -- that; this trigger answers only "is it the goal's currency".
  if not found then
    return new;
  end if;

  if new.currency <> v_goal_currency then
    raise exception 'a contribution must be in its goal''s currency; goal % is %, not %',
        new.goal_id, v_goal_currency, new.currency
      using errcode = 'check_violation',
            constraint = 'goal_contributions_currency_matches_goal',
            table = 'goal_contributions',
            schema = 'public';
  end if;

  return new;
end;
$$;
