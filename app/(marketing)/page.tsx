// The site root. Until the marketing landing page (M9-F03) replaces it, the
// root is a door into the app: the dashboard for a signed-in visitor, and —
// through proxy.ts, which guards /dashboard — the login page for everyone
// else. It used to render the M0 scaffold, a dead end with no way in.

import { redirect } from 'next/navigation';

import { DEFAULT_SIGNED_IN_PATH } from '@/lib/utils/routes';

export default function HomePage() {
  redirect(DEFAULT_SIGNED_IN_PATH);
}
