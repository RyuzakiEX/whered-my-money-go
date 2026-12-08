// The hosted Supabase projects that E2E may run against (M9-B09), and their
// credentials. An allowlist by name: `preview` and `production`, each pinned
// to its project host, so a typo or a copied URL cannot aim a run elsewhere.
//
// Credentials come from `.env.hosted.local` (gitignored; see
// docs/ops/testing-strategy.md#hosted-e2e), or from the environment, which
// wins.

export const HOSTED_PROJECTS = {
  preview: 'qvqamjyjjcnvjsflvrsb.supabase.co',
  production: 'xseokwrfhpsdhvxwhfzd.supabase.co',
};

/** The deployed site each target's smoke spec signs in to. */
export const SITE_URLS = {
  // Preview deployments sit behind Vercel's team login, so preview runs
  // against a local production build pointed at the preview project.
  preview: 'http://localhost:3000',
  production: 'https://whered-my-money-go.vercel.app',
};

export function loadHostedEnv(path = '.env.hosted.local') {
  try {
    process.loadEnvFile(path);
  } catch {
    // No file: the variables must come from the environment.
  }
}

/**
 * The named target's URL and keys, or a thrown error naming what is
 * missing. `needService` asks for the service-role key too, which only the
 * seed scripts use; no test reads it.
 */
export function hostedTarget(
  name,
  { needService = false, env = process.env } = {},
) {
  const host = HOSTED_PROJECTS[name];
  if (!host) {
    throw new Error(
      `Unknown hosted target "${String(name)}": expected ${Object.keys(HOSTED_PROJECTS).join(' or ')}.`,
    );
  }
  const prefix = name.toUpperCase();
  const read = (key) => env[`${prefix}_${key}`] ?? '';
  const anonKey = read('SUPABASE_ANON_KEY');
  const serviceKey = read('SUPABASE_SERVICE_ROLE_KEY');
  const missing = [
    anonKey === '' && `${prefix}_SUPABASE_ANON_KEY`,
    needService && serviceKey === '' && `${prefix}_SUPABASE_SERVICE_ROLE_KEY`,
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`Missing ${missing.join(', ')} (see .env.hosted.local).`);
  }
  return {
    name,
    url: `https://${host}`,
    anonKey,
    serviceKey: needService ? serviceKey : undefined,
    siteUrl: SITE_URLS[name],
  };
}
