// The session cookies' attributes, and removing them.
//
// MAY BE IMPORTED BY: server.ts, proxy.ts, and the two sign-out paths.

import { cookies } from 'next/headers';

import type { createServerSupabaseClient } from '@/lib/server/supabase/server';

/**
 * No browser code reads the session, so no script may: an injected one could
 * otherwise copy the tokens out. @supabase/ssr defaults to httpOnly: false.
 * Secure on Vercel only, which is always HTTPS; local runs are plain HTTP.
 */
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['VERCEL'] === '1',
  } as const;
}

/** `sb-<project>-auth-token`, its `.0`, `.1` chunks, and its code verifier. */
const SESSION_COOKIE = /^sb-.+-auth-token/;

/**
 * Signs out everywhere, and always at least here. When Auth cannot be
 * reached, supabase-js returns an error and KEEPS the session, which would
 * leave someone on a shared computer signed in after pressing Log out.
 */
export async function endSession(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
): Promise<{ errorCode: string | null }> {
  let errorCode: string | null = null;
  try {
    const { error } = await supabase.auth.signOut();
    if (error) errorCode = error.code ?? 'unknown';
  } catch {
    errorCode = 'thrown';
  }
  const jar = await cookies();
  for (const { name } of jar.getAll()) {
    if (SESSION_COOKIE.test(name)) jar.delete(name);
  }
  return { errorCode };
}
