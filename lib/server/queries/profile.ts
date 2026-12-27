// Profile reads (M1-F04, M1-F05).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// The user comes from the verified session; RLS scopes the read to that same
// user, so this cannot return anyone else's profile. Throws on an
// infrastructure failure — reads do not return an envelope
// (docs/architecture/api-and-data-access.md).

import { cache } from 'react';

import type { SupportedCurrency } from '@/lib/core/money/currency';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { usableTimeZone } from '@/lib/validation/timezone';

export interface Profile {
  id: string;
  email: string;
  displayName: string | null;
  currency: SupportedCurrency;
  timezone: string;
  /** A temporary demo user (M9-B13): no email, deleted after 24 hours. */
  isDemo: boolean;
}

/**
 * The signed-in user's profile, or null when there is no session — or no
 * profile row for it (a deleted user whose token is still valid, or a sign-up
 * whose trigger failed). It used to throw on the missing row, which put an
 * error on every app page (code review of #56); the layout now signs such a
 * session out instead.
 *
 * Wrapped in React's cache(): the layout and the page both read the profile,
 * and this makes that one verification and one query per request.
 */
export const getProfile = cache(async (): Promise<Profile | null> => {
  const supabase = await createServerSupabaseClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (!claims?.sub) return null;

  const { data, error } = await supabase
    .from('profiles')
    .select('id, display_name, currency, timezone')
    .eq('id', claims.sub)
    .single();
  // PGRST116: `.single()` found no row.
  if (error?.code === 'PGRST116') return null;
  if (error) throw new Error(`profile read failed: ${error.code}`);

  return {
    id: data.id,
    email: typeof claims.email === 'string' ? claims.email : '',
    displayName: data.display_name,
    // The profiles_currency_allowed constraint guarantees one of the four.
    currency: data.currency as SupportedCurrency,
    // A zone the database accepts but ICU does not reads as the default.
    timezone: usableTimeZone(data.timezone),
    isDemo: claims.is_anonymous === true,
  };
});

/** What the shell calls the user: their name, else their email's local part. */
export function displayNameOf(
  profile: Pick<Profile, 'displayName' | 'email'>,
): string {
  const local = profile.email.split('@')[0];
  return (
    profile.displayName ?? (local !== undefined && local !== '' ? local : 'You')
  );
}
