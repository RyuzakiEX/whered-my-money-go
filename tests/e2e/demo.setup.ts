import { execFileSync } from 'node:child_process';

import { expect, test as setup } from '@playwright/test';

import { generateDemoData } from '../../scripts/seed-demo/generate.mjs';

import { DEMO_ANCHOR, demoClient } from './demo';

/**
 * Seeds the M4-B04 demo user once, before the `demo` project (M4-B05). The
 * anchor is today in Asia/Manila — the demo user's timezone — so the app's
 * "this month" is the generator's, and the specs compute the expected
 * figures from the same anchor.
 *
 * Nothing else runs the script, so what it does with the recurring rules is
 * checked here (M8-B11): a payment on the wrong rule breaks no figure.
 */
setup('seed the demo user', async () => {
  setup.setTimeout(120_000);
  execFileSync(
    process.execPath,
    ['scripts/seed-demo/run.mjs', `--anchor=${DEMO_ANCHOR}`],
    { stdio: 'inherit' },
  );

  const { rules, transactions } = generateDemoData(DEMO_ANCHOR);
  const client = await demoClient();
  const { data, error } = await client
    .from('transactions')
    .select(
      'occurred_on, recurring_occurrence_on, rule:recurring_transactions!inner(description, start_on, next_on)',
    )
    .overrideTypes<
      {
        occurred_on: string;
        recurring_occurrence_on: string;
        rule: { description: string; start_on: string; next_on: string };
      }[],
      { merge: false }
    >();
  if (error) throw new Error(error.message);
  const saved = data.map(({ rule, ...t }) =>
    [
      rule.description,
      rule.start_on,
      rule.next_on,
      t.recurring_occurrence_on,
      t.occurred_on,
    ].join(' '),
  );
  const expected = transactions.flatMap((t) => {
    const rule = rules.find((r) => r.key === t.rule);
    return rule
      ? [
          [
            rule.description,
            rule.startOn,
            rule.nextOn,
            t.occurrenceOn,
            t.occurredOn,
          ].join(' '),
        ]
      : [];
  });
  expect(new Set(transactions.map((t) => t.rule).filter(Boolean)).size).toBe(5);
  expect(saved.sort()).toEqual(expected.sort());
});
