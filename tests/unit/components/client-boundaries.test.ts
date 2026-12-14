import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The app shell is a Server Component; `'use client'` is allowed only where a
 * component genuinely needs the browser
 * (docs/architecture/frontend-architecture.md#the-serverclient-boundary).
 *
 * Listing the boundaries here means adding one is a visible, reviewed change
 * to this test — not something that slips into the shell unnoticed.
 */

const SHELL_DIRS = ['app/(app)', 'components/shell', 'components/theme'];

const ALLOWED = new Set([
  'components/shell/add-transaction-button.tsx', // opens the sheet via context (M3-F01)
  'components/shell/account-menu.tsx', // dropdown open state, keyboard (M1-F04)
  'components/shell/mobile-nav.tsx', // drawer open/close state
  'components/shell/nav-link.tsx', // usePathname() for aria-current
  'components/theme/theme-provider.tsx', // localStorage, matchMedia
  'components/theme/theme-toggle.tsx', // interaction
]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.tsx?$/.test(entry) ? [full.split('\\').join('/')] : [];
  });
}

function isClient(file: string): boolean {
  // The directive must be the first statement; comments may precede it.
  const code = readFileSync(file, 'utf8')
    .replace(/^\s*(\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/g, '')
    .trimStart();
  return /^['"]use client['"]/.test(code);
}

describe('client boundaries in the app shell', () => {
  const files = SHELL_DIRS.flatMap(walk);
  const clients = files.filter(isClient);

  it('scans the shell (guards against a wrong path silently passing)', () => {
    expect(files).toContain('app/(app)/layout.tsx');
    expect(files.length).toBeGreaterThan(10);
  });

  it("declares 'use client' only in the allowed files", () => {
    expect(new Set(clients)).toEqual(ALLOWED);
  });

  it('keeps the shell layout a Server Component', () => {
    expect(isClient('app/(app)/layout.tsx')).toBe(false);
  });
});

/**
 * A Server Action module may take TYPES from a client module, never values:
 * a function exported from a 'use client' file is a client reference on the
 * server, and calling it throws at runtime ("Attempted to call … from the
 * server"). Vitest ignores the directive, so only this scan catches it before
 * the browser does (found by M6-F02's e2e).
 */
function isServerActions(file: string): boolean {
  const code = readFileSync(file, 'utf8')
    .replace(/^\s*(\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/g, '')
    .trimStart();
  return /^['"]use server['"]/.test(code);
}

/** The value (non-type) names each `@/` import brings in, by resolved file. */
function valueImports(file: string): { from: string; names: string[] }[] {
  const code = readFileSync(file, 'utf8');
  const found: { from: string; names: string[] }[] = [];
  for (const match of code.matchAll(
    /import\s+(type\s+)?\{([^}]*)\}\s+from\s+'@\/([^']+)'/g,
  )) {
    if (match[1]) continue;
    const names = (match[2] ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '' && !part.startsWith('type '));
    if (names.length === 0) continue;
    const base = match[3] ?? '';
    const resolved = ['.tsx', '.ts', '/index.ts']
      .map((ext) => `${base}${ext}`)
      .find((candidate) => {
        try {
          return statSync(candidate).isFile();
        } catch {
          return false;
        }
      });
    if (resolved) found.push({ from: resolved, names });
  }
  return found;
}

describe('server actions and client modules', () => {
  const actions = walk('app').filter(isServerActions);

  it('scans the action adapters (guards against a wrong path silently passing)', () => {
    expect(actions).toContain('app/(app)/budget/actions.ts');
    expect(actions).toContain('app/(app)/goals/actions.ts');
  });

  it("import only types from 'use client' modules", () => {
    const offending = actions.flatMap((file) =>
      valueImports(file)
        .filter(({ from }) => isClient(from))
        .map(({ from, names }) => `${file} ← ${from}: ${names.join(', ')}`),
    );
    expect(offending).toEqual([]);
  });
});
