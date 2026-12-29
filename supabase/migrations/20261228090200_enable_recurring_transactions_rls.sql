-- M8-B04 — row level security for recurring_transactions, and for the new
-- reference from transactions. Matrix and reasoning:
-- docs/architecture/rls-policies.md#cross-table-ownership.

alter table public.recurring_transactions enable row level security;
alter table public.recurring_transactions force row level security;

create policy recurring_transactions_select_own on public.recurring_transactions
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy recurring_transactions_insert_own on public.recurring_transactions
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.accounts a
      where a.id = account_id
        and a.user_id = (select auth.uid())
    )
    and (
      category_id is null
      or exists (
        select 1 from public.categories c
        where c.id = category_id
          and c.user_id = (select auth.uid())
      )
    )
  );

-- The whole WITH CHECK again: guarding insert but not update would let a user
-- create a legitimate rule and then re-point it at another user's account.
create policy recurring_transactions_update_own on public.recurring_transactions
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.accounts a
      where a.id = account_id
        and a.user_id = (select auth.uid())
    )
    and (
      category_id is null
      or exists (
        select 1 from public.categories c
        where c.id = category_id
          and c.user_id = (select auth.uid())
      )
    )
  );

create policy recurring_transactions_delete_own on public.recurring_transactions
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- transactions: the checks of 20261116161353, plus the rule. Without it a user
-- could record THEIR payment against SOMEONE ELSE'S rule: the foreign key
-- accepts it, and the victim's bill would stop being projected.
--
-- ALTER, not drop and create: the table is never without its policies.
-- ---------------------------------------------------------------------------
alter policy transactions_insert_own on public.transactions
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.accounts a
      where a.id = account_id
        and a.user_id = (select auth.uid())
    )
    and (
      category_id is null
      or exists (
        select 1 from public.categories c
        where c.id = category_id
          and c.user_id = (select auth.uid())
      )
    )
    and (
      recurring_transaction_id is null
      or exists (
        select 1 from public.recurring_transactions r
        where r.id = recurring_transaction_id
          and r.user_id = (select auth.uid())
      )
    )
  );

alter policy transactions_update_own on public.transactions
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.accounts a
      where a.id = account_id
        and a.user_id = (select auth.uid())
    )
    and (
      category_id is null
      or exists (
        select 1 from public.categories c
        where c.id = category_id
          and c.user_id = (select auth.uid())
      )
    )
    and (
      recurring_transaction_id is null
      or exists (
        select 1 from public.recurring_transactions r
        where r.id = recurring_transaction_id
          and r.user_id = (select auth.uid())
      )
    )
  );

-- The anon role has no policy at all, and therefore no access.
