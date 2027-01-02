// Seeds the demo user (M4-B04): `npm run db:seed:demo [-- --anchor=YYYY-MM-DD]`.
//
// Idempotent: the demo user is deleted (cascading to everything they own)
// and recreated, so a re-run converges on exactly the generated dataset.
// Refuses any target but the local stack or the preview project (guard.mjs).
//
// The anchor is the demo user's "today" and defaults to today in
// Asia/Manila. The same anchor always produces the same rows; pass one to
// reproduce exact figures.

import { createClient } from '@supabase/supabase-js';

import { generateDemoData } from './generate.mjs';
import { seedTarget } from './guard.mjs';

export const DEMO_EMAIL = 'demo@example.com';
const LOCAL_DEMO_PASSWORD = 'demo-password-123';
const TIMEZONE = 'Asia/Manila';
const CURRENCY = 'PHP';
const BATCH = 1000;

function fail(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

try {
  process.loadEnvFile('.env.local');
} catch {
  // No .env.local: the variables must come from the environment.
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
let target;
try {
  target = seedTarget(url);
} catch (error) {
  fail(error.message);
}
if (serviceKey === '') fail('SUPABASE_SERVICE_ROLE_KEY is not set.');

const password =
  process.env.DEMO_PASSWORD ?? (target === 'local' ? LOCAL_DEMO_PASSWORD : '');
if (password === '') {
  fail(
    'Set DEMO_PASSWORD to seed preview: no default password leaves the local stack.',
  );
}

const anchorArg = process.argv.find((arg) => arg.startsWith('--anchor='));
const anchor = anchorArg
  ? anchorArg.slice('--anchor='.length)
  : new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(new Date());

const data = generateDemoData(anchor);
const admin = createClient(url, serviceKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
});

async function must(promise, what) {
  const { data: result, error } = await promise;
  if (error) fail(`${what}: ${error.message}`);
  return result;
}

// 1. Remove the previous demo user; the foreign keys cascade to their rows.
const users = await must(
  admin.auth.admin.listUsers({ perPage: 1000 }),
  'list users',
);
const previous = users.users.find((user) => user.email === DEMO_EMAIL);
if (previous) {
  await must(
    admin.auth.admin.deleteUser(previous.id),
    'delete previous demo user',
  );
}

// 2. Recreate them. Sign-up triggers create the profile and default categories.
const created = await must(
  admin.auth.admin.createUser({
    email: DEMO_EMAIL,
    password,
    email_confirm: true,
  }),
  'create demo user',
);
const userId = created.user.id;
await must(
  admin
    .from('profiles')
    .update({
      display_name: 'Demo User',
      timezone: TIMEZONE,
      currency: CURRENCY,
      onboarding_completed_at: new Date().toISOString(),
    })
    .eq('id', userId),
  'update profile',
);

// 3. Accounts.
const accounts = await must(
  admin
    .from('accounts')
    .insert(
      data.accounts.map((account) => ({
        user_id: userId,
        name: account.name,
        type: account.type,
        opening_balance_minor: account.openingBalanceMinor,
        currency: CURRENCY,
        exclude_from_safe_to_spend: account.excludeFromSafeToSpend ?? false,
      })),
    )
    .select('id, name'),
  'insert accounts',
);
const accountId = Object.fromEntries(
  data.accounts.map((account) => [
    account.key,
    accounts.find((row) => row.name === account.name).id,
  ]),
);

// 4. Categories, as the sign-up trigger seeded them, keyed by name and type
//    ('Other' exists once per type).
const categories = await must(
  admin.from('categories').select('id, name, type').eq('user_id', userId),
  'read categories',
);
const categoryId = (category) => {
  if (category === null) return null;
  const [name, type] = category;
  const found = categories.find(
    (row) => row.name === name && row.type === type,
  );
  if (!found) fail(`default category missing: ${name} (${type})`);
  return found.id;
};

// 5. Recurring rules (M8-B11), before the payments that name them.
const ruleRows = await must(
  admin
    .from('recurring_transactions')
    .insert(
      data.rules.map((rule) => ({
        user_id: userId,
        account_id: accountId[rule.account],
        category_id: categoryId(rule.category),
        type: rule.type,
        amount_minor: rule.amountMinor,
        currency: CURRENCY,
        description: rule.description,
        frequency: rule.frequency,
        start_on: rule.startOn,
        next_on: rule.nextOn,
      })),
    )
    .select('id, start_on, description'),
  'insert recurring rules',
);
const ruleId = Object.fromEntries(
  data.rules.map((rule) => [
    rule.key,
    // Both paydays have one description; no two have one start date as well.
    ruleRows.find(
      (row) =>
        row.description === rule.description && row.start_on === rule.startOn,
    ).id,
  ]),
);

// 6. Transactions, in batches that never split a transfer's two legs: the
//    balanced-group check runs at commit, once per insert statement.
const rows = data.transactions.map((t) => ({
  user_id: userId,
  account_id: accountId[t.account],
  category_id: categoryId(t.category),
  amount_minor: t.amountMinor,
  currency: CURRENCY,
  type: t.type,
  description: t.description,
  occurred_on: t.occurredOn,
  transfer_group_id: t.transferGroupId,
  transfer_direction: t.transferDirection,
  recurring_transaction_id: t.rule === null ? null : ruleId[t.rule],
  recurring_occurrence_on: t.occurrenceOn,
}));
for (let start = 0; start < rows.length;) {
  let end = Math.min(start + BATCH, rows.length);
  if (end < rows.length && rows[end].transfer_direction === 'in') end += 1;
  await must(
    admin.from('transactions').insert(rows.slice(start, end)),
    'insert transactions',
  );
  start = end;
}

// 7. Budgets (M5-B01), on the categories as the sign-up trigger seeded them.
await must(
  admin.from('budgets').insert(
    data.budgets.map((budget) => ({
      user_id: userId,
      category_id: categoryId(budget.category),
      amount_minor: budget.amountMinor,
      currency: CURRENCY,
      period: 'monthly',
      period_start: budget.periodStart,
    })),
  ),
  'insert budgets',
);

// 8. Goals and their contributions (M6-B01), in the goal's currency.
const goals = await must(
  admin
    .from('goals')
    .insert(
      data.goals.map((goal, index) => ({
        user_id: userId,
        name: goal.name,
        target_amount_minor: goal.targetAmountMinor,
        currency: CURRENCY,
        target_date: goal.targetDate,
        account_id: goal.account === null ? null : accountId[goal.account],
        display_order: index,
      })),
    )
    .select('id, name'),
  'insert goals',
);
await must(
  admin.from('goal_contributions').insert(
    data.goals.flatMap((goal) =>
      goal.contributions.map((contribution) => ({
        user_id: userId,
        goal_id: goals.find((row) => row.name === goal.name).id,
        amount_minor: contribution.amountMinor,
        currency: CURRENCY,
        occurred_on: contribution.occurredOn,
      })),
    ),
  ),
  'insert goal contributions',
);

console.log(
  `Seeded ${DEMO_EMAIL} on ${target}: ${String(accounts.length)} accounts, ` +
    `${String(data.rules.length)} recurring rules, ${String(rows.length)} transactions, ${String(data.budgets.length)} budgets, ` +
    `${String(data.goals.length)} goals, anchor ${anchor}.`,
);
