// The colours a category may use (M3-F05): the 16 seeded with the starter
// categories (M3-B02), each already shown to meet WCAG 1.4.11 non-text
// contrast (3:1) on every surface in both themes. Offering only these means
// no user-made category can be illegible in a chart or chip;
// tests/unit/components/category-palette.test.ts holds the bar.
//
// Named, so the picker's swatches are announced by name, not by hex.

export interface CategoryColor {
  readonly name: string;
  /** `#RRGGBB`, as categories.color stores it. */
  readonly value: string;
}

export const CATEGORY_COLORS: readonly CategoryColor[] = [
  { name: 'Red', value: '#DC2626' },
  { name: 'Rose', value: '#E11D48' },
  { name: 'Pink', value: '#DB2777' },
  { name: 'Fuchsia', value: '#C026D3' },
  { name: 'Violet', value: '#7C3AED' },
  { name: 'Indigo', value: '#6366F1' },
  { name: 'Blue', value: '#2563EB' },
  { name: 'Sky', value: '#0284C7' },
  { name: 'Cyan', value: '#0891B2' },
  { name: 'Teal', value: '#0D9488' },
  { name: 'Emerald', value: '#047857' },
  { name: 'Green', value: '#16A34A' },
  { name: 'Amber', value: '#B45309' },
  { name: 'Orange', value: '#EA580C' },
  { name: 'Stone', value: '#78716C' },
  { name: 'Slate', value: '#64748B' },
];

/** A stored colour's name, or the hex itself for one set through the API. */
export function colorName(value: string): string {
  const upper = value.toUpperCase();
  return CATEGORY_COLORS.find((c) => c.value === upper)?.name ?? value;
}
