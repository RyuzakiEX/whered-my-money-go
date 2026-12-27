'use server';

// The one-click demo (M9-B13).
//
// MAY BE IMPORTED BY: the (auth) pages and the app shell's layout.
//
// Each visitor becomes their own Supabase anonymous user, filled with sample
// data by seed_demo_data() through that user's own session, so RLS applies
// and no service-role key is involved. A demo that cannot be filled is signed
// out again: an empty dashboard is the thing the demo exists to avoid.
//
// What bounds abuse is in the database, not here: the anon key is public, so
// anyone can call Auth directly (20261219090000_demo_accounts.sql).

import { redirect } from 'next/navigation';

import { logger, newRequestId } from '@/lib/server/logger';
import { fail, type ActionResult } from '@/lib/server/result';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { DEFAULT_SIGNED_IN_PATH } from '@/lib/utils/routes';
import { todayIn } from '@/lib/utils/today';
import { DEFAULT_TIME_ZONE } from '@/lib/validation/timezone';

/**
 * Full, switched off, unreachable, or rate limited: the way forward is the
 * same. The limit gets no "too many tries" message because visitors may share
 * it (Auth can see our server's address), so this may be someone's first.
 */
const DEMO_UNAVAILABLE =
  'The demo isn’t available right now. Try again later, or create an account. It’s free.';

/**
 * `local` clears the cookies before calling Auth. The default scope keeps
 * them when Auth fails, which would leave the visitor inside the demo.
 */
async function leaveDemo(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
): Promise<void> {
  await supabase.auth.signOut({ scope: 'local' });
}

export async function startDemo(): Promise<ActionResult<never>> {
  const requestId = newRequestId();
  const supabase = await createServerSupabaseClient();

  // A stale tab must not replace a signed-in user's session with a demo.
  const { data: existing } = await supabase.auth.getClaims();
  if (existing?.claims.sub) redirect(DEFAULT_SIGNED_IN_PATH);

  const { data, error } = await supabase.auth.signInAnonymously({
    options: { data: { display_name: 'Demo visitor' } },
  });
  if (error) {
    logger.warn('auth.failure', {
      requestId,
      action: 'startDemo',
      outcome: 'failure',
      errorCode: error.code ?? `status_${String(error.status ?? 'unknown')}`,
    });
    return fail({ kind: 'auth_failed', message: DEMO_UNAVAILABLE });
  }

  const { error: seedError } = await supabase.rpc('seed_demo_data', {
    // A new profile's timezone is the default one.
    p_today: todayIn(DEFAULT_TIME_ZONE),
  });
  if (seedError) {
    logger.error('auth.demo_seed_failed', {
      requestId,
      action: 'startDemo',
      outcome: 'failure',
      errorCode: seedError.code,
    });
    await leaveDemo(supabase);
    return fail({ kind: 'unexpected', correlationId: requestId });
  }

  logger.info('auth.demo_started', {
    requestId,
    action: 'startDemo',
    outcome: 'success',
    ...(data.user ? { userId: data.user.id } : {}),
  });
  redirect(DEFAULT_SIGNED_IN_PATH);
}

/**
 * Leaves the demo for the sign-up page. Signs out first: /signup sends a
 * signed-in visitor back to the app, and the new account must start empty
 * rather than inherit sample data.
 */
export async function endDemo(): Promise<never> {
  const supabase = await createServerSupabaseClient();
  await leaveDemo(supabase);
  redirect('/signup');
}
