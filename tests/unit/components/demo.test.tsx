// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DemoButton } from '@/components/auth/demo-button';
import { AccountMenu } from '@/components/shell/account-menu';
import { DemoBanner } from '@/components/shell/demo-banner';

/** M9-B13: the way into the demo, and what a visitor is told once inside. */

afterEach(cleanup);

describe('DemoButton', () => {
  it('starts the demo, and says why when it cannot', async () => {
    const action = vi.fn().mockResolvedValue({ message: 'The demo is full.' });
    render(<DemoButton action={action} />);
    await userEvent.click(screen.getByRole('button', { name: 'Try the demo' }));
    expect(action).toHaveBeenCalledOnce();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The demo is full.',
    );
  });
});

describe('DemoBanner', () => {
  it('says what this is, when it goes, and how to keep going', async () => {
    const endAction = vi.fn().mockResolvedValue(undefined);
    render(<DemoBanner endAction={endAction} />);
    const banner = screen.getByRole('region', { name: 'Demo' });
    expect(banner.textContent).toMatch(/sample data/);
    expect(banner.textContent).toMatch(/deleted after 24 hours/);
    await userEvent.click(
      screen.getByRole('button', { name: 'End demo and create an account' }),
    );
    expect(endAction).toHaveBeenCalledOnce();
  });
});

describe('AccountMenu in a demo', () => {
  const open = async (demo: boolean) => {
    render(
      <AccountMenu
        name="Demo visitor"
        email={demo ? '' : 'ana@example.test'}
        demo={demo}
        signOutAction={vi.fn()}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Account menu for Demo visitor' }),
    );
  };

  it('warns that leaving is final', async () => {
    await open(true);
    expect(
      screen.getByRole('menuitem', { name: /End demo/ }).textContent,
    ).toContain('You can’t come back to it');
    expect(screen.queryByText('Log out')).toBeNull();
  });

  it('is unchanged for a registered user', async () => {
    await open(false);
    expect(screen.getByText('ana@example.test')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Log out' })).toBeTruthy();
  });
});
