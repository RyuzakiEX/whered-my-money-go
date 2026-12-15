-- M7-B03 — "why did my Safe to Spend drop?"
--
-- 1. audit_log, to the shape docs/architecture/data-model.md#audit_log
--    settled. It was to arrive empty in M9; it arrives here because one event
--    needs it now. Append-only: a select and an insert policy, and
--    deliberately no update or delete policy for anyone
--    (docs/architecture/rls-policies.md#audit_log).
--
-- 2. The first event: accounts.exclude_from_safe_to_spend changed. Flipping it
--    moves the headline figure by the whole balance of the account and leaves
--    no transaction behind to explain it. A trigger rather than the Server
--    Action, so a direct API write is recorded too, and in the same
--    transaction: the flag never changes without its record.

create table public.audit_log (
  -- Identity, not a uuid: insertion order is the point of a log.
  id bigint generated always as identity primary key,

  -- SET NULL: the record of what a deleted user did outlives them. Only
  -- opaque ids remain (actor_id, entity_id); metadata holds no amounts, names
  -- or other personal data.
  user_id uuid references auth.users (id) on delete set null,

  -- Who did it. The user themselves until shared budgets exist (V3); null when
  -- no signed-in user did, such as an operator with the service role.
  actor_id uuid,

  -- `<entity>.<verb>`. Text, not an enum: the vocabulary keeps growing.
  action text not null,
  entity_type text,
  -- No foreign key: the row it names may be gone.
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  ip_hash text,
  occurred_at timestamptz not null default pg_catalog.now(),

  constraint audit_log_action_shape
    check (action ~ '^[a-z_]+\.[a-z_]+$' and pg_catalog.char_length(action) <= 80),
  constraint audit_log_metadata_is_object
    check (pg_catalog.jsonb_typeof(metadata) = 'object')
);

comment on table public.audit_log is
  'Who changed what, and when. Append-only. No amounts, descriptions or personal data in metadata (docs/architecture/observability.md#audit-log).';

create index audit_log_user_occurred_idx
  on public.audit_log (user_id, occurred_at desc);

alter table public.audit_log enable row level security;
alter table public.audit_log force row level security;

create policy audit_log_select_own on public.audit_log
  for select to authenticated
  using (user_id = (select auth.uid()));

-- actor_id too: a user may not record an action as someone else's.
create policy audit_log_insert_own on public.audit_log
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and actor_id = (select auth.uid())
  );

-- No update or delete policy: append-only, for the application as well. The
-- privileges go too, so an attempt is refused rather than matching no rows.
revoke all on public.audit_log from anon;
revoke update, delete, truncate on public.audit_log from authenticated;

create function public.audit_account_exclusion()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.audit_log
    (user_id, actor_id, action, entity_type, entity_id, metadata)
  values (
    new.user_id,
    auth.uid(),
    'account.exclusion_changed',
    'account',
    new.id,
    pg_catalog.jsonb_build_object(
      'excluded_from_safe_to_spend', new.exclude_from_safe_to_spend
    )
  );
  return null;
end;
$$;

comment on function public.audit_account_exclusion() is
  'Records a change of accounts.exclude_from_safe_to_spend in audit_log. Not security definer: the insert policy applies. M7-B03.';

revoke execute on function public.audit_account_exclusion() from public, anon, authenticated;

-- The WHEN, not the body, decides: every account edit writes the column, and
-- only a real change is an event.
create trigger accounts_audit_exclusion
  after update of exclude_from_safe_to_spend on public.accounts
  for each row
  when (old.exclude_from_safe_to_spend is distinct from new.exclude_from_safe_to_spend)
  execute function public.audit_account_exclusion();

-- The MVP's substitute for the V2 recurrence engine, stated where the column
-- is (docs/domain/safe-to-spend.md#the-mvp-degradation-path).
comment on column public.transactions.occurred_on is
  'Spec §22 `date`, renamed: `date` is an SQL keyword. A calendar date in the '
  'user''s timezone, never an instant. After the owner''s today the row is '
  'SCHEDULED: account_balances and every actual figure leave it out, and '
  'safe_to_spend_schedule counts it as upcoming. This stands in for recurring '
  'transactions until V2.';
