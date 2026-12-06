import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { CATEGORY_COLORS } from '@/components/categories/category-palette';
import { CATEGORY_ICONS } from '@/components/categories/category-icon';
import {
  contrast,
  parseHex,
  parseOklch,
  tokensIn,
} from '@/tests/unit/design/color';

/**
 * M3-F05: the colour picker offers only colours that meet WCAG 1.4.11
 * non-text contrast (3:1) against every surface a category is drawn on, in
 * both themes — the bar M3-B02 holds the seeded colours to.
 */

const css = readFileSync('app/globals.css', 'utf8');
const surfaces = (['background', 'card', 'popover'] as const).flatMap((token) =>
  (
    [
      ['light', tokensIn(css, ':root')],
      ['dark', tokensIn(css, '.dark')],
    ] as const
  ).map(([theme, tokens]) => ({
    label: `${theme} ${token}`,
    value: parseOklch(tokens.get(token)!),
  })),
);

describe('CATEGORY_COLORS', () => {
  it('reaches 3:1 on background, card and popover in light and dark', () => {
    const failures = CATEGORY_COLORS.flatMap((c) =>
      surfaces
        .map((s) => ({
          pair: `${c.name} ${c.value} on ${s.label}`,
          ratio: contrast(parseHex(c.value), s.value),
        }))
        .filter(({ ratio }) => ratio < 3),
    );
    expect(failures).toEqual([]);
  });

  it('offers every seeded colour, so a default category can keep its own', () => {
    const seed = readFileSync(
      'supabase/migrations/20261116160439_seed_default_categories.sql',
      'utf8',
    );
    const seeded = [...seed.matchAll(/'(#[0-9A-F]{6})'/g)].map((m) => m[1]);
    expect(seeded).toHaveLength(16);
    const offered = new Set(CATEGORY_COLORS.map((c) => c.value));
    expect(seeded.filter((hex) => !offered.has(hex!))).toEqual([]);
  });

  it('names each colour once, with distinct values', () => {
    const names = CATEGORY_COLORS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(CATEGORY_COLORS.map((c) => c.value)).size).toBe(
      names.length,
    );
  });

  it('every seeded icon is drawable (the icon picker offers this set)', () => {
    const seed = readFileSync(
      'supabase/migrations/20261116160439_seed_default_categories.sql',
      'utf8',
    );
    const icons = [...seed.matchAll(/'#[0-9A-F]{6}',\s*'([a-z0-9-]+)'/g)].map(
      (m) => m[1]!,
    );
    expect(icons).toHaveLength(16);
    expect(icons.filter((name) => !(name in CATEGORY_ICONS))).toEqual([]);
  });
});
