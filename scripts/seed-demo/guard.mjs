// Where the demo seed may write (M4-B04). The seed deletes and recreates a
// user, so pointing it at production would replace a real account's data.
// An allowlist, not a denylist: a new hosted project is refused until it is
// added here on purpose.

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '0.0.0.0']);

/** The preview project (docs/ops/environments.md). Never production. */
export const PREVIEW_HOST = 'qvqamjyjjcnvjsflvrsb.supabase.co';

/**
 * Returns 'local' or 'preview' for an allowed Supabase API URL, and throws for
 * anything else — production included.
 */
export function seedTarget(apiUrl) {
  let host;
  try {
    host = new URL(apiUrl).hostname;
  } catch {
    throw new Error(`Refusing to seed: not a URL: ${String(apiUrl)}`);
  }
  if (LOCAL_HOSTS.has(host)) return 'local';
  if (host === PREVIEW_HOST) return 'preview';
  throw new Error(
    `Refusing to seed ${host}: the demo seed runs only against the local stack ` +
      `or the preview project (${PREVIEW_HOST}), never production.`,
  );
}
