import { describe, expect, it } from 'vitest';

import { HOSTED_PROJECTS, hostedTarget } from '@/scripts/hosted/targets.mjs';

/** M9-B09: hosted E2E may aim only at the two named projects. */

const env = {
  PREVIEW_SUPABASE_ANON_KEY: 'anon-p',
  PREVIEW_SUPABASE_SERVICE_ROLE_KEY: 'service-p',
  PRODUCTION_SUPABASE_ANON_KEY: 'anon-x',
};

describe('hostedTarget', () => {
  it('pins each name to its project host', () => {
    expect(hostedTarget('preview', { env }).url).toBe(
      `https://${HOSTED_PROJECTS.preview}`,
    );
    expect(hostedTarget('production', { env }).url).toBe(
      'https://xseokwrfhpsdhvxwhfzd.supabase.co',
    );
  });

  it('refuses any other name', () => {
    for (const name of ['', 'prod', 'local', 'https://evil.example']) {
      expect(() => hostedTarget(name, { env })).toThrow(
        /Unknown hosted target/,
      );
    }
  });

  it('hands out the service key only when asked', () => {
    expect(hostedTarget('preview', { env }).serviceKey).toBeUndefined();
    expect(hostedTarget('preview', { env, needService: true }).serviceKey).toBe(
      'service-p',
    );
  });

  it('names what is missing', () => {
    expect(() =>
      hostedTarget('production', { env, needService: true }),
    ).toThrow(/PRODUCTION_SUPABASE_SERVICE_ROLE_KEY/);
    expect(() => hostedTarget('preview', { env: {} })).toThrow(
      /PREVIEW_SUPABASE_ANON_KEY/,
    );
  });
});
