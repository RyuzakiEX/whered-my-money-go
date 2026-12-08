// First-run progress (M4-F05): spec §30's journey — create an account, add
// income, add an expense — read as three yes/no facts for the dashboard's
// checklist.
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// Kept apart from getDashboardSummary so its round trips stay what M4-B03
// measured; these are three `limit 1` reads in parallel, independent of how
// much data the user has. The user comes from the verified session, and RLS
// scopes every read to that same user.

import { cache } from 'react';

import { sessionUserId } from '@/lib/server/auth/session';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';

export interface OnboardingProgress {
  /** Any account, archived ones included: the step was done. */
  readonly hasAccount: boolean;
  /** Any income recorded, on any date. */
  readonly hasIncome: boolean;
  /** Any expense recorded, on any date. */
  readonly hasExpense: boolean;
}

export const getOnboardingProgress = cache(
  async function getOnboardingProgress(): Promise<OnboardingProgress | null> {
    const supabase = await createServerSupabaseClient();
    const userId = await sessionUserId(supabase);
    if (!userId) return null;

    const ofType = (type: 'income' | 'expense') =>
      supabase
        .from('transactions')
        .select('id')
        .eq('user_id', userId)
        .eq('type', type)
        .limit(1);
    const [accounts, income, expense] = await Promise.all([
      supabase.from('accounts').select('id').eq('user_id', userId).limit(1),
      ofType('income'),
      ofType('expense'),
    ]);
    for (const read of [accounts, income, expense]) {
      if (read.error) {
        throw new Error(`onboarding read failed: ${read.error.code}`);
      }
    }
    return {
      hasAccount: (accounts.data?.length ?? 0) > 0,
      hasIncome: (income.data?.length ?? 0) > 0,
      hasExpense: (expense.data?.length ?? 0) > 0,
    };
  },
);
