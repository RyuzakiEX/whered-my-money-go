import { expect, test, type Page } from '@playwright/test';

import { createUser, signInAsNewUser } from './session';

/**
 * The Content-Security-Policy and the session cookie in a real browser. A
 * policy that blocks our own scripts breaks every button, so pages are loaded
 * and watched for violations, not just checked for a header.
 */

async function watchViolations(page: Page): Promise<string[]> {
  const seen: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) {
      seen.push(message.text());
    }
  });
  return Promise.resolve(seen);
}

test('no page breaks its own policy, signed out or in', async ({
  page,
  context,
  baseURL,
}) => {
  const violations = await watchViolations(page);
  for (const path of ['/', '/login', '/signup', '/reset-password', '/nope']) {
    await page.goto(path);
  }
  await signInAsNewUser(context, baseURL ?? 'http://localhost:3000');
  for (const path of [
    '/dashboard',
    '/transactions',
    '/budget',
    '/goals',
    '/accounts',
    '/settings',
  ]) {
    await page.goto(path);
  }
  await page.getByRole('button', { name: 'Add Transaction' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(violations).toEqual([]);
});

test('an injected inline script does not run', async ({ page }) => {
  const response = await page.goto('/login');
  const policy = response?.headers()['content-security-policy'] ?? '';
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
  expect(nonce).toBeTruthy();
  const again = await page.goto('/login');
  expect(again?.headers()['content-security-policy']).not.toContain(nonce);
  const ran = await page.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'window.__injected = true';
    document.body.append(script);
    return '__injected' in window;
  });
  expect(ran).toBe(false);
});

test('the session cookie is out of reach of scripts', async ({
  page,
  context,
}) => {
  const { email, password } = await createUser();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  const session = (await context.cookies()).filter((c) =>
    c.name.includes('auth-token'),
  );
  expect(session.length).toBeGreaterThan(0);
  expect(session.every((c) => c.httpOnly)).toBe(true);
  expect(await page.evaluate(() => document.cookie)).not.toContain(
    'auth-token',
  );
});

test('Log out clears the session even when it can no longer be read', async ({
  page,
  context,
  baseURL,
}) => {
  await signInAsNewUser(context, baseURL ?? 'http://localhost:3000');
  await page.goto('/dashboard');
  await page.getByRole('button', { name: /account menu/i }).click();
  // What the proxy sees when Auth is down and the token has expired: cookies
  // it cannot turn into a user.
  const cookies = await context.cookies();
  await context.addCookies(
    cookies
      .filter((c) => c.name.includes('auth-token'))
      .map((c) => ({ ...c, value: 'unreadable' })),
  );
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
  const left = (await context.cookies()).filter((c) =>
    c.name.includes('auth-token'),
  );
  expect(left).toEqual([]);
});
