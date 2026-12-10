-- M5-B02 — row level security for budgets, with cross-table ownership.
--
-- Policy matrix and reasoning: docs/architecture/rls-policies.md
-- #cross-table-ownership. A plain `user_id = auth.uid()` is not enough: a
-- user inserting a budget with THEIR user_id and SOMEONE ELSE'S category_id
-- passes it, and the foreign key passes too (FK checks do not apply RLS).
-- So insert and update also require that the category belongs to the caller.

alter table public.budgets enable row level security;

-- FORCE applies the policies to the table owner too.
alter table public.budgets force row level security;

create policy budgets_select_own on public.budgets
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy budgets_insert_own on public.budgets
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.categories c
      where c.id = category_id
        and c.user_id = (select auth.uid())
    )
  );

-- The whole WITH CHECK again: guarding insert but not update would let a user
-- create a legitimate budget and then re-point it at another user's category.
create policy budgets_update_own on public.budgets
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.categories c
      where c.id = category_id
        and c.user_id = (select auth.uid())
    )
  );

create policy budgets_delete_own on public.budgets
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- The anon role has no policy at all, and therefore no access.
