-- M3-B09 — a transfer is exactly two legs that cancel out.
--
-- A transfer moves money between two of the user's accounts, so its legs must
-- net to zero across them: one `out`, one `in`, the same amount, currency, and
-- date, on two different accounts. Anything else is money that left one
-- account and arrived nowhere (a lone leg), or arrived twice (two `in` legs),
-- and every balance, total, and Safe to Spend figure built on it is wrong
-- while looking right. createTransfer always writes a valid pair and
-- deleteTransaction removes both legs together (M3-B07); this is the backstop
-- for every other writer, since a signed-in user can insert or delete a single
-- leg straight through PostgREST (found by the 2026-12-05 regression pass).
--
-- A constraint trigger, DEFERRED to commit: the two legs are two rows, so the
-- group is only whole once both are written. createTransfer inserts both in
-- one statement; a hand-written SQL session may insert them one at a time
-- inside a transaction, and that passes too, as long as the pair is whole by
-- COMMIT.
--
-- Data-model: docs/architecture/data-model.md#3-transfer_group_id-uuid-pairs-the-two-legs-of-a-transfer.

-- NOT security definer: it runs as the caller and checks the legs the caller
-- can see. The cross-table insert policy (M3-B04) puts each leg on one of the
-- caller's own accounts, so a group the caller created is wholly visible to
-- them. A leg another user forges into the group with the same id is checked
-- against that user's view, where it is a lone leg, and refused.
create function public.transactions_transfer_group_balanced()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_groups uuid[];
  v_group uuid;
  v_legs bigint;
  v_out bigint;
  v_in bigint;
  v_amounts bigint;
  v_currencies bigint;
  v_accounts bigint;
  v_dates bigint;
begin
  -- A role that cannot read transactions cannot have written a leg either.
  -- It gets here only through the cascade when a user is deleted: GoTrue
  -- deletes from auth.users as supabase_auth_admin, the cascade removes every
  -- one of the user's transactions, and this deferred check then fires at
  -- COMMIT as that role. Querying would raise "permission denied" and fail
  -- the account deletion, and there is nothing left to balance anyway.
  if not pg_catalog.has_table_privilege('public.transactions', 'select') then
    return null;
  end if;

  -- The group the row left and the group it joined: an update can move a leg.
  if tg_op in ('UPDATE', 'DELETE') then
    v_groups := array_append(v_groups, old.transfer_group_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_groups := array_append(v_groups, new.transfer_group_id);
  end if;

  foreach v_group in array v_groups loop
    continue when v_group is null;

    select count(*),
           count(*) filter (where t.transfer_direction = 'out'),
           count(*) filter (where t.transfer_direction = 'in'),
           count(distinct t.amount_minor),
           count(distinct t.currency),
           count(distinct t.account_id),
           count(distinct t.occurred_on)
      into v_legs, v_out, v_in, v_amounts, v_currencies, v_accounts, v_dates
    from public.transactions t
    where t.transfer_group_id = v_group;

    -- The whole transfer was deleted: nothing left to balance.
    continue when v_legs = 0;

    if not (v_legs = 2 and v_out = 1 and v_in = 1 and v_amounts = 1
            and v_currencies = 1 and v_accounts = 2 and v_dates = 1) then
      raise exception 'transfer % must be two legs, one out and one in, with the same amount, currency, and date, between two different accounts',
          v_group
        using errcode = 'check_violation',
              constraint = 'transactions_transfer_group_balanced',
              table = 'transactions',
              schema = 'public';
    end if;
  end loop;

  return null;
end;
$$;

comment on function public.transactions_transfer_group_balanced() is
  'Enforces transactions_transfer_group_balanced at commit: a transfer group is one out leg and one in leg that cancel out. Not security definer.';

revoke execute on function public.transactions_transfer_group_balanced() from public, anon, authenticated;

-- Three triggers on one function, so each can skip rows that are not transfer
-- legs (a WHEN clause cannot read OLD on insert or NEW on delete). Income and
-- expense writes, nearly all of them, never run the lookup.
create constraint trigger transactions_transfer_group_balanced_insert
  after insert on public.transactions
  deferrable initially deferred
  for each row
  when (new.transfer_group_id is not null)
  execute function public.transactions_transfer_group_balanced();

-- `of` every column the balance depends on, plus the ones that decide which
-- group a row is in. A description edit cannot unbalance a transfer.
create constraint trigger transactions_transfer_group_balanced_update
  after update of transfer_group_id, transfer_direction, type, amount_minor,
    currency, account_id, occurred_on
  on public.transactions
  deferrable initially deferred
  for each row
  when (old.transfer_group_id is not null or new.transfer_group_id is not null)
  execute function public.transactions_transfer_group_balanced();

create constraint trigger transactions_transfer_group_balanced_delete
  after delete on public.transactions
  deferrable initially deferred
  for each row
  when (old.transfer_group_id is not null)
  execute function public.transactions_transfer_group_balanced();
