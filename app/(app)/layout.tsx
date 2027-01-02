// The authenticated app shell (M0-F02, M1-F04). A Server Component: the
// client boundaries are only NavLink (active route), MobileNav (drawer
// state), AccountMenu, and ThemeToggle — see
// docs/architecture/frontend-architecture.md.
//
// proxy.ts already sends a signed-out visitor to /login. This layout checks
// again, because a matcher change could silently skip the proxy, and a page
// must never render for nobody.

import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { AccountMenu } from '@/components/shell/account-menu';
import { AddTransactionButton } from '@/components/shell/add-transaction-button';
import { AddTransactionProvider } from '@/components/transactions/add-transaction-provider';
import { DemoBanner } from '@/components/shell/demo-banner';
import { MobileNav } from '@/components/shell/mobile-nav';
import { SidebarNav } from '@/components/shell/sidebar-nav';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { signOut } from '@/lib/server/actions/auth';
import { endDemo } from '@/lib/server/actions/demo';
import { listAccounts } from '@/lib/server/queries/accounts';
import { listCategories } from '@/lib/server/queries/categories';
import { displayNameOf, getProfile } from '@/lib/server/queries/profile';
import { lastUsedAccountId } from '@/lib/server/queries/transactions';

import {
  addTransaction,
  addTransfer,
  editTransaction,
  recordPayment,
  removeTransaction,
  restoreTransaction,
} from './transaction-actions';

/** Form action for the menu's Log out. signOut redirects to /login. */
async function signOutFromForm(): Promise<void> {
  'use server';
  await signOut();
}

/** Form action for the demo banner. endDemo redirects to /signup. */
async function endDemoFromForm(): Promise<void> {
  'use server';
  await endDemo();
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const [profile, accounts, categories, defaultAccountId] = await Promise.all([
    getProfile(),
    listAccounts(),
    listCategories(),
    lastUsedAccountId(),
  ]);
  // No profile with a live session: sign that session out, rather than
  // redirect to /login, which the proxy would bounce straight back here.
  if (!profile) redirect('/auth/signout');

  const account = (
    <AccountMenu
      name={displayNameOf(profile)}
      email={profile.email}
      demo={profile.isDemo}
      signOutAction={signOutFromForm}
    />
  );

  return (
    <AddTransactionProvider
      accounts={accounts.map(({ id, name, currency }) => ({
        id,
        name,
        currency,
      }))}
      categories={categories.map(({ id, name, type, color, icon }) => ({
        id,
        name,
        type,
        color,
        icon,
      }))}
      defaultAccountId={defaultAccountId}
      timeZone={profile.timezone}
      addTransaction={addTransaction}
      addTransfer={addTransfer}
      editTransaction={editTransaction}
      recordPayment={recordPayment}
      removeTransaction={removeTransaction}
      restoreTransaction={restoreTransaction}
    >
      <div className="flex min-h-dvh">
        {/* Desktop: persistent sidebar from 768px up. */}
        <aside className="hidden w-64 shrink-0 flex-col gap-6 border-r bg-sidebar p-4 md:flex">
          <span className="px-3 text-base font-semibold">
            Where&apos;d My Money Go
          </span>
          <AddTransactionButton />
          <SidebarNav />
          <div className="mt-auto flex flex-col gap-2">
            {account}
            <ThemeToggle />
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Mobile: top bar with the drawer trigger, and the CTA kept within
            thumb reach. */}
          <header className="flex items-center gap-2 border-b p-2 md:hidden">
            <MobileNav>
              <div className="flex h-full flex-col gap-4">
                <SidebarNav />
                <div className="mt-auto">{account}</div>
              </div>
            </MobileNav>
            <span className="flex-1 truncate font-semibold">
              Where&apos;d My Money Go
            </span>
            <ThemeToggle />
          </header>

          {profile.isDemo ? <DemoBanner endAction={endDemoFromForm} /> : null}

          <main className="flex-1 p-6">{children}</main>

          <div className="sticky bottom-0 border-t bg-background p-3 md:hidden">
            <AddTransactionButton />
          </div>
        </div>
      </div>
    </AddTransactionProvider>
  );
}
