-- M3-B08 — a category's type cannot change once transactions reference it.
--
-- Changing "Freelance" from income to expense would move every transaction
-- already filed under it from one side of the ledger to the other: past
-- months' income and spending would change with nothing in the history to
-- show why. The category actions refuse it with an explanation (M3-B08);
-- this is the backstop for every other writer, since the anon key is public
-- and a signed-in user can PATCH a category straight through PostgREST (found
-- by the 2026-12-05 regression pass).
--
-- Two halves, one unit: the trigger alone still loses a race. Under READ
-- COMMITTED, a transaction insert and a type change running at the same moment
-- each check the other before it commits, so both pass and the history ends up
-- with an expense filed under an income category. Locking the category row in
-- the transactions guard serialises them: `for share` conflicts with the
-- update's row lock, so whichever runs second waits, then sees the first.
--
-- Data-model: docs/architecture/data-model.md#constraints-summary
-- (`categories_type_locked_when_used`).

-- NOT security definer: it runs as the caller and counts the transactions the
-- caller can see. The cross-table insert policy (M3-B04) lets only a
-- category's owner file transactions under it, so the caller's view is the
-- whole set for any category the caller may update.
create function public.categories_type_locked_when_used()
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
  return new;
end;
$$;

comment on function public.categories_type_locked_when_used() is
  'Enforces categories_type_locked_when_used: a category referenced by a transaction keeps its type. Not security definer.';

revoke execute on function public.categories_type_locked_when_used() from public, anon, authenticated;

-- `of type`: a rename or a colour change cannot reclassify anything, so it
-- skips the lookup.
create trigger categories_type_locked_when_used
  before update of type on public.categories
  for each row execute function public.categories_type_locked_when_used();

-- The transactions guard, as in 20261116161350, with one change: the category
-- row is read `for share`. Forward-only, so the function is replaced here
-- rather than edited in place.
create or replace function public.transactions_category_type_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_category_type public.category_type;
begin
  if new.category_id is null or new.type = 'transfer' then
    return new;
  end if;

  -- `for share`: held to the end of this transaction, so the category's type
  -- cannot change underneath a transaction that was just checked against it
  -- (categories_type_locked_when_used, above). It needs the caller to be able
  -- to update the row, which RLS grants only on their own categories; another
  -- user's category is invisible here either way.
  select c.type into v_category_type
  from public.categories c
  where c.id = new.category_id
  for share;

  if not found then
    return new;
  end if;

  if v_category_type::text <> new.type::text then
    raise exception 'transaction type % does not match category type % (category %)',
        new.type, v_category_type, new.category_id
      using errcode = 'check_violation',
            constraint = 'transactions_category_type_matches',
            table = 'transactions',
            schema = 'public';
  end if;

  return new;
end;
$$;
