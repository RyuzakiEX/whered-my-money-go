// The Content-Security-Policy, built per request because of its nonce
// (docs/security/security-model.md, T3). Set by proxy.ts; Next.js reads the
// nonce from the request header and puts it on its own scripts.

/** A script runs only from this site, or inline carrying this nonce. */
export function contentSecurityPolicy(nonce: string, development: boolean) {
  return [
    "default-src 'self'",
    // React's development build evaluates strings; production never does.
    `script-src 'self' 'nonce-${nonce}'${development ? " 'unsafe-eval'" : ''}`,
    // Charts, toasts and dialogs set inline styles, which take no nonce.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    // The browser never talks to Supabase: all data goes through the server.
    `connect-src 'self'${development ? ' ws:' : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
