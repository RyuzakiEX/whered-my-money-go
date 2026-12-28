import { expect, test } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * No page scrolls sideways on a phone, even at 320px and with the longest
 * names the app accepts (the 2026-12-27 audit found three that did).
 */

const LONG = 'Supercalifragilisticexpialidocious'.repeat(3);

test.describe('long names on a phone', () => {
  for (const width of [320, 360]) {
    test(`no page scrolls sideways at ${String(width)}px`, async ({
      page,
      context,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 740 });
      const { client, userId } = await signInWithClient(
        context,
        baseURL ?? 'http://localhost:3000',
      );
      const must = <T>(r: { data: T; error: { message: string } | null }) => {
        if (r.error) throw new Error(r.error.message);
        return r.data;
      };
      const account = must(
        await client
          .from('accounts')
          .insert({
            user_id: userId,
            name: LONG.slice(0, 60),
            type: 'cash',
            currency: 'PHP',
          })
          .select('id')
          .single<{ id: string }>(),
      )!;
      const category = must(
        await client
          .from('categories')
          .insert({
            user_id: userId,
            name: LONG.slice(0, 40),
            type: 'expense',
            color: '#0D9488',
            icon: 'utensils',
          })
          .select('id')
          .single<{ id: string }>(),
      )!;
      must(
        await client.from('transactions').insert({
          user_id: userId,
          account_id: account.id,
          category_id: category.id,
          type: 'expense',
          amount_minor: 123_456_789_012,
          currency: 'PHP',
          occurred_on: new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Manila',
          }).format(new Date()),
          description: 'W'.repeat(120),
        }),
      );
      must(
        await client.from('goals').insert({
          user_id: userId,
          name: LONG.slice(0, 80),
          target_amount_minor: 999_999_999_999,
          currency: 'PHP',
        }),
      );
      must(
        await client
          .from('profiles')
          .update({ display_name: LONG.slice(0, 60) })
          .eq('id', userId),
      );

      const wide: string[] = [];
      for (const path of [
        '/dashboard',
        '/transactions',
        `/transactions?category=${category.id}&account=${account.id}`,
        '/accounts',
        `/accounts/${account.id}`,
        '/budget',
        '/goals',
        '/settings/profile',
        '/settings/categories',
      ]) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        // The seeded name is on the page, so an empty state can't pass.
        if (path !== '/settings/profile') {
          await expect(page.getByText(/Supercali/).first()).toBeAttached();
        }
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        if (over > 0) wide.push(`${path.split('?')[0]!} by ${String(over)}px`);
      }
      expect(wide).toEqual([]);
    });
  }
});
