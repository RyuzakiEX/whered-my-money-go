import { describe, expect, it } from 'vitest';

import { contentSecurityPolicy } from '@/lib/server/content-security-policy';

const scripts = (policy: string) =>
  policy.split('; ').find((d) => d.startsWith('script-src'));

describe('contentSecurityPolicy', () => {
  it('runs only this site’s scripts and inline ones with the nonce', () => {
    const policy = contentSecurityPolicy('abc', false);
    expect(scripts(policy)).toBe("script-src 'self' 'nonce-abc'");
    expect(policy).toContain("connect-src 'self';");
    expect(policy).toContain("frame-ancestors 'none'");
  });

  it('allows eval in development only', () => {
    expect(scripts(contentSecurityPolicy('abc', true))).toContain(
      "'unsafe-eval'",
    );
  });
});
