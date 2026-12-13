-- M6-B02 — row level security for goals and goal_contributions, with
-- transitive ownership.
--
-- Policy matrix and reasoning: docs/architecture/rls-policies.md#goals and
-- #goal_contributions. A plain `user_id = auth.uid()` is not enough: a user
-- inserting a contribution with THEIR user_id and SOMEONE ELSE'S goal_id
-- passes it, and the foreign key passes too (FK checks do not apply RLS). So
-- every insert and update also requires that each referenced row belongs to
-- the caller: the goal, and the optional account or transaction.

alter table public.goals enable row level security;
alter table public.goals force row level security;

alter table public.goal_contributions enable row level security;
alter table public.goal_contributions force row level security;

-- ---------------------------------------------------------------------------
-- goals. account_id is optional, so it is "owned or null": an optional
-- foreign key is exactly as exploitable as a required one.
-- ---------------------------------------------------------------------------
create policy goals_select_own on public.goals
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy goals_insert_own on public.goals
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (
      account_id is null
      or exists (
        select 1 from public.accounts a
        where a.id = account_id
          and a.user_id = (select auth.uid())
      )
    )
  );

-- The whole WITH CHECK again: guarding insert but not update would let a user
-- create a legitimate goal and then re-point it at another user's account.
create policy goals_update_own on public.goals
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and (
      account_id is null
      or exists (
        select 1 from public.accounts a
        where a.id = account_id
          and a.user_id = (select auth.uid())
      )
    )
  );

create policy goals_delete_own on public.goals
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- goal_contributions. Two foreign keys, two checks: the goal must be the
-- caller's (or B could inflate A's progress), and a linked transaction must be
-- the caller's (or B could claim A's money movement).
-- ---------------------------------------------------------------------------
create policy goal_contributions_select_own on public.goal_contributions
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy goal_contributions_insert_own on public.goal_contributions
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.goals g
      where g.id = goal_id
        and g.user_id = (select auth.uid())
    )
    and (
      transaction_id is null
      or exists (
        select 1 from public.transactions t
        where t.id = transaction_id
          and t.user_id = (select auth.uid())
      )
    )
  );

create policy goal_contributions_update_own on public.goal_contributions
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.goals g
      where g.id = goal_id
        and g.user_id = (select auth.uid())
    )
    and (
      transaction_id is null
      or exists (
        select 1 from public.transactions t
        where t.id = transaction_id
          and t.user_id = (select auth.uid())
      )
    )
  );

create policy goal_contributions_delete_own on public.goal_contributions
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- The anon role has no policy at all, and therefore no access.
