-- M5-B01 — a budget is a spending limit, so its category must be an expense
-- category (data-model.md#constraints-summary,
-- `budgets_expense_categories_only`).
--
-- A check constraint cannot see another table, so this is a trigger, the same
-- shape as transactions_category_type_guard (M3-B03, M3-B08). The Server
-- Action checks too (M5-B05) so the user gets a field error; this is the
-- backstop for every other writer, since the anon key is public and a
-- signed-in user can POST straight to PostgREST.
--
-- Two halves, one unit, as in M3-B08:
--   1. the budgets guard refuses an income category, reading it `for share`;
--   2. categories_type_locked_when_used also refuses turning a budgeted
--      expense category into an income one. Without (2), "Food" with a budget
--      and no transactions yet could become income, leaving a budget on an
--      income category that (1) never saw. The `for share` in (1) closes the
--      race between the two under READ COMMITTED.

-- NOT security definer: it runs as the caller and reads only a category the
-- caller can see. Another user's category is left to the insert policy,
-- which refuses it (M5-B02).
create function public.budgets_category_must_be_expense()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_category_type public.category_type;
begin
  select c.type into v_category_type
  from public.categories c
  where c.id = new.category_id
  for share;

  -- Not visible: another user's category, or none. RLS and the foreign key
  -- answer that; this trigger answers only "is it an expense category".
  if not found then
    return new;
  end if;

  if v_category_type <> 'expense' then
    raise exception 'a budget needs an expense category; category % is %',
        new.category_id, v_category_type
      using errcode = 'check_violation',
            constraint = 'budgets_expense_categories_only',
            table = 'budgets',
            schema = 'public';
  end if;

  return new;
end;
$$;

comment on function public.budgets_category_must_be_expense() is
  'Enforces budgets_expense_categories_only: a budget''s category is an expense category. Not security definer.';

revoke execute on function public.budgets_category_must_be_expense() from public, anon, authenticated;

-- `of category_id`: changing the amount cannot change the category's type.
create trigger budgets_category_must_be_expense
  before insert or update of category_id on public.budgets
  for each row execute function public.budgets_category_must_be_expense();

-- The category type lock (20261206090000) now also counts budgets.
-- Forward-only, so the function is replaced here rather than edited in place.
-- Still NOT security definer: the cross-table insert policies (M3-B04, M5-B02)
-- let only a category's owner file transactions or budgets under it, so the
-- caller's view is the whole set for any category the caller may update.
create or replace function public.categories_type_locked_when_used()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.type is distinct from old.type
    and exists (
      select 1 from public.transactions t where t.category_id = new.id
    )
  then
    raise exception 'category type cannot change while transactions use it (category %)',
        new.id
      using errcode = 'check_violation',
            constraint = 'categories_type_locked_when_used',
            table = 'categories',
            schema = 'public';
  end if;

  if new.type is distinct from old.type
    and exists (
      select 1 from public.budgets b where b.category_id = new.id
    )
  then
    raise exception 'category type cannot change while budgets use it (category %)',
        new.id
      using errcode = 'check_violation',
            constraint = 'categories_type_locked_when_used',
            table = 'categories',
            schema = 'public';
  end if;

  return new;
end;
$$;
