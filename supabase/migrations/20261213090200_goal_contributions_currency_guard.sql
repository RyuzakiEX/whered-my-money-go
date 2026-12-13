-- M6-B01 — a contribution is in its goal's currency
-- (data-model.md#constraints-summary, `goal_contributions_currency_matches_goal`).
--
-- A goal's saved amount is a plain sum of its contributions. A ₱ goal holding
-- a $100 contribution would read ₱100 more, or ₱100 less than the truth after
-- conversion: either way a wrong number. A check constraint cannot see the
-- goal, so this is a trigger, the same shape as
-- budgets_category_must_be_expense (M5-B01). The Server Action sets the
-- currency from the goal (M6-B06); this is the backstop for every other
-- writer, since a signed-in user can POST straight to PostgREST.
--
-- Two halves, one unit, as in M5-B01:
--   1. a contribution must match its goal's currency, reading the goal
--      `for share`;
--   2. a goal's currency cannot change while it has contributions, or (1)
--      would be bypassed by changing the goal after the fact.

-- NOT security definer: it runs as the caller and reads only a goal the
-- caller can see. Another user's goal is left to the insert policy, which
-- refuses it (M6-B02).
create function public.goal_contributions_currency_matches_goal()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_goal_currency char(3);
begin
  select g.currency into v_goal_currency
  from public.goals g
  where g.id = new.goal_id
  for share;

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

comment on function public.goal_contributions_currency_matches_goal() is
  'Enforces goal_contributions_currency_matches_goal: a contribution is in its goal''s currency. Not security definer.';

revoke execute on function public.goal_contributions_currency_matches_goal() from public, anon, authenticated;

-- `of goal_id, currency`: changing the amount or date cannot change either.
create trigger goal_contributions_currency_matches_goal
  before insert or update of goal_id, currency on public.goal_contributions
  for each row execute function public.goal_contributions_currency_matches_goal();

-- The other half. Every contribution to a goal belongs to the goal's owner
-- (M6-B02's insert policy), so the caller sees all of them.
create function public.goals_currency_locked_when_contributed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.currency <> old.currency and exists (
    select 1 from public.goal_contributions c where c.goal_id = new.id
  ) then
    raise exception 'goal currency cannot change while it has contributions (goal %)', new.id
      using errcode = 'check_violation',
            constraint = 'goal_contributions_currency_matches_goal',
            table = 'goals',
            schema = 'public';
  end if;

  return new;
end;
$$;

comment on function public.goals_currency_locked_when_contributed() is
  'The other half of goal_contributions_currency_matches_goal: a contributed goal keeps its currency. Not security definer.';

revoke execute on function public.goals_currency_locked_when_contributed() from public, anon, authenticated;

create trigger goals_currency_locked_when_contributed
  before update of currency on public.goals
  for each row execute function public.goals_currency_locked_when_contributed();
