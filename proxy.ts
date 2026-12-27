// Route protection (M1-B06). Next.js 16's `proxy` — the convention formerly
// called `middleware`.
//
// Sets the Content-Security-Policy, keeps the session fresh on every page
// request, and applies two redirects:
//   - no session, app page        -> /login?next=<the page>
//   - a session, signed-out page  -> a safe `next`, else /dashboard
//
// This is a convenience layer, not the security boundary. Server Functions
// are POSTs to the page that uses them, so a matcher change could silently
// skip one; every action and query checks the session itself, and RLS checks
// it again in the database.

import type { NextRequest, NextResponse } from 'next/server';

import { contentSecurityPolicy } from '@/lib/server/content-security-policy';
import {
  redirectWithCookies,
  updateSession,
} from '@/lib/server/supabase/proxy';
import {
  DEFAULT_SIGNED_IN_PATH,
  isProtectedPath,
  isSignedOutOnlyPath,
  safeNextPath,
} from '@/lib/utils/routes';

export async function proxy(request: NextRequest) {
  // Both on the request, overwriting anything the visitor sent: Next.js takes
  // the nonce for its scripts from the policy, the layout from x-nonce.
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(
    nonce,
    process.env.NODE_ENV === 'development',
  );
  request.headers.set('x-nonce', nonce);
  request.headers.set('Content-Security-Policy', policy);
  const response = await route(request);
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

async function route(request: NextRequest): Promise<NextResponse> {
  const { response, userId } = await updateSession(request);
  const { pathname, search, searchParams } = request.nextUrl;

  // Not a POST: that is a Server Action, which checks the session itself and
  // must still run without one. Log out is one of them. With Auth unreachable
  // the session cannot be read, and a redirect here would skip clearing it.
  if (
    userId === null &&
    request.method !== 'POST' &&
    isProtectedPath(pathname)
  ) {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', `${pathname}${search}`);
    return redirectWithCookies(login, response);
  }

  if (userId !== null && isSignedOutOnlyPath(pathname)) {
    const next = safeNextPath(searchParams.get('next'));
    const target = new URL(next ?? DEFAULT_SIGNED_IN_PATH, request.url);
    // Second, independent guard: whatever `next` became, the redirect must
    // stay on this origin. A path normalising to `//host` resolves off-site.
    const destination =
      target.origin === request.nextUrl.origin
        ? target
        : new URL(DEFAULT_SIGNED_IN_PATH, request.url);
    return redirectWithCookies(destination, response);
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except build assets, image optimisation, and the named
    // public files (icons, robots, sitemap): those need no session. Each
    // exclusion is anchored (code review of #52): a bare `icon` prefix or a
    // blanket `.png` rule would also skip /iconography or a protected
    // /reports/chart.png, leaving it unprotected.
    '/((?!_next/static/|_next/image|favicon\\.ico$|(?:apple-)?icon\\d*\\.(?:svg|png|ico)$|robots\\.txt$|sitemap\\.xml$).*)',
  ],
};
