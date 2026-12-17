-- M9-B13 — judge a transfer by its owner's legs only.
--
-- transfer_group_id is not unique across users, and nothing stops two users
-- writing a valid pair each under the same id: RLS shows each only their own
-- two legs, so the check passes for both. A role that bypasses RLS sees all
-- four and calls the transfer broken. The demo cleanup runs as such a role,
-- so three people sharing one id could have made it fail, and roll back, every
-- hour for good.
--
-- Adding the owner gives every role the answer a signed-in user already gets.
-- The function is otherwise the one in 20261206100000; the triggers stand.
create or replace function public.transactions_transfer_group_balanced()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_groups uuid[];
  v_owner uuid;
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
    v_owner := old.user_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_groups := array_append(v_groups, new.transfer_group_id);
    v_owner := new.user_id;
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
    where t.transfer_group_id = v_group
      and t.user_id = v_owner;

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
