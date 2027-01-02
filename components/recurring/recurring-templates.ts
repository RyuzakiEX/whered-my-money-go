// The examples spec §15 names, as starting points for a new rule (M8-F04).
// Only what is typical of each: the amount, account and dates are the user's.

import type { RecurringFormCategory } from './recurring-form';
import type { RecurringFormValues } from './recurring-values';

interface RecurringTemplate extends Pick<
  RecurringFormValues,
  'type' | 'frequency'
> {
  readonly name: string;
  /** A default category's name: renamed or archived, it is not guessed at. */
  readonly category: string;
}

export const RECURRING_TEMPLATES: readonly RecurringTemplate[] = [
  { name: 'Salary', type: 'income', frequency: 'monthly', category: 'Salary' },
  { name: 'Rent', type: 'expense', frequency: 'monthly', category: 'Housing' },
  {
    name: 'Internet',
    type: 'expense',
    frequency: 'monthly',
    category: 'Bills',
  },
  {
    name: 'Netflix',
    type: 'expense',
    frequency: 'monthly',
    category: 'Subscriptions',
  },
  {
    name: 'Insurance',
    type: 'expense',
    frequency: 'yearly',
    category: 'Bills',
  },
];

/** What choosing one fills in. */
export function templateValues(
  template: RecurringTemplate,
  categories: readonly RecurringFormCategory[],
): Pick<
  RecurringFormValues,
  'description' | 'type' | 'frequency' | 'categoryId'
> {
  const category = categories.find(
    ({ name, type }) => name === template.category && type === template.type,
  );
  return {
    description: template.name,
    type: template.type,
    frequency: template.frequency,
    categoryId: category?.id ?? '',
  };
}
