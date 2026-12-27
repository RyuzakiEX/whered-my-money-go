'use server';

// The dashboard's own Server Action (M7-F03). It touches no user data, so it
// needs no session: it only remembers, in this browser, that the note was read.

import { cookies } from 'next/headers';

import { STS_EXPLAINED_COOKIE } from '@/lib/utils/preference-cookies';

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

/** Set by the server: Safari drops a cookie a script wrote after 7 days. */
export async function dismissSafeToSpendExplainer(): Promise<void> {
  (await cookies()).set(STS_EXPLAINED_COOKIE, '1', {
    path: '/',
    maxAge: ONE_YEAR_SECONDS,
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['VERCEL'] === '1',
  });
}
