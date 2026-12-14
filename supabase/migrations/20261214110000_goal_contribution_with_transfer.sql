-- M6-F03 — a goal contribution that moves real money.
--
-- 1. add_goal_contribution_with_transfer writes a transfer between two of the
--    user's accounts (an `out` leg and an `in` leg, as createTransfer does)
--    and the contribution, linked to the out leg, in ONE call — one database
--    transaction, so a refusal anywhere leaves none of the three rows. Two
--    PostgREST requests could not promise that: a failure between them would
--    move the money without recording the contribution, or the reverse.
--
--    Why a transfer: saving for a goal moves money between the user's own
--    accounts, so it is neither income nor spending, and both balances stay
--    true (data-model.md: "a transfer into a savings account can be recorded
--    as a goal contribution without double-counting").
--
--    security INVOKER: it runs as the caller, so the RLS policies on
--    transactions and goal_contributions (with their cross-table ownership
--    checks) decide what it may write. It is callable directly through the
--    API, so it re-checks what the action checks too: both accounts are the
--    caller's and active, they differ, and both are in the goal's currency.
--    A missing goal or account — or another user's — raises P0002 alike.
--
-- 2. One transaction backs at most one contribution: a unique partial index
--    on goal_contributions(transaction_id) replaces the plain one, so the same
--    money cannot be counted towards two goals, or twice towards one.

create function public.add_goal_contribution_with_transfer(
  p_goal_id uuid,
  p_from_account_id uuid,
  p_to_account_id uuid,
  p_amount_minor bigint,
  p_occurred_on date,
  p_note text default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_currency char(3);
  v_name text;
  v_from_currency char(3);
  v_from_archived timestamptz;
  v_to_currency char(3);
  v_to_archived timestamptz;
  v_group uuid := pg_catalog.gen_random_uuid();
  v_out uuid;
  v_in uuid;
  v_contribution uuid;
begin
  if v_user is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  select g.currency, g.name into v_currency, v_name
  from public.goals g
  where g.id = p_goal_id and g.user_id = v_user;
  if not found then
    raise exception 'goal not found' using errcode = 'P0002';
  end if;

  select a.currency, a.archived_at into v_from_currency, v_from_archived
  from public.accounts a
  where a.id = p_from_account_id and a.user_id = v_user;
  if not found then
    raise exception 'source account not found' using errcode = 'P0002';
  end if;
  select a.currency, a.archived_at into v_to_currency, v_to_archived
  from public.accounts a
  where a.id = p_to_account_id and a.user_id = v_user;
  if not found then
    raise exception 'destination account not found' using errcode = 'P0002';
  end if;

  if p_from_account_id = p_to_account_id then
    raise exception 'a transfer needs two different accounts'
      using errcode = '23514', constraint = 'goal_transfer_distinct_accounts';
  end if;
  if v_from_archived is not null or v_to_archived is not null then
    raise exception 'an archived account cannot take a transfer'
      using errcode = '23514', constraint = 'goal_transfer_active_accounts';
  end if;
  if v_from_currency <> v_currency or v_to_currency <> v_currency then
    raise exception 'both accounts must be in the goal''s currency'
      using errcode = '23514', constraint = 'goal_transfer_currency_matches';
  end if;

  insert into public.transactions (
    user_id, account_id, category_id, type, amount_minor, currency,
    occurred_on, description, transfer_group_id, transfer_direction
  )
  values (
    v_user, p_from_account_id, null, 'transfer', p_amount_minor, v_currency,
    p_occurred_on, pg_catalog.left('Saved toward ' || v_name, 200), v_group, 'out'
  )
  returning id into v_out;

  insert into public.transactions (
    user_id, account_id, category_id, type, amount_minor, currency,
    occurred_on, description, transfer_group_id, transfer_direction
  )
  values (
    v_user, p_to_account_id, null, 'transfer', p_amount_minor, v_currency,
    p_occurred_on, pg_catalog.left('Saved toward ' || v_name, 200), v_group, 'in'
  )
  returning id into v_in;

  insert into public.goal_contributions (
    user_id, goal_id, amount_minor, currency, occurred_on, note, transaction_id
  )
  values (
    v_user, p_goal_id, p_amount_minor, v_currency, p_occurred_on, p_note, v_out
  )
  returning id into v_contribution;

  return pg_catalog.jsonb_build_object(
    'contribution_id', v_contribution,
    'transfer_group_id', v_group,
    'out_id', v_out,
    'in_id', v_in
  );
end;
$$;

comment on function public.add_goal_contribution_with_transfer(uuid, uuid, uuid, bigint, date, text) is
  'A goal contribution that moved real money: the transfer''s two legs and the contribution (linked to the out leg) in one transaction. Security invoker; re-checks the accounts. M6-F03.';

revoke execute on function public.add_goal_contribution_with_transfer(uuid, uuid, uuid, bigint, date, text)
  from public, anon;
grant execute on function public.add_goal_contribution_with_transfer(uuid, uuid, uuid, bigint, date, text)
  to authenticated;

-- One transaction, at most one contribution. Unique and partial: most
-- contributions carry no transaction. It also serves the foreign key's
-- `set null` cascade, which the index it replaces existed for.
create unique index goal_contributions_transaction_unique
  on public.goal_contributions (transaction_id)
  where transaction_id is not null;

drop index public.goal_contributions_transaction_idx;
