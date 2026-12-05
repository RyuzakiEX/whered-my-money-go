import { describe, expect, it } from 'vitest';

import {
  CATEGORY_MESSAGES,
  categoryCreateSchema,
  categoryIdSchema,
  categoryUpdateSchema,
} from '@/lib/validation/categories';

/**
 * M3-B05: the category contract, consumed by the category actions (M3-B08)
 * and Settings > Categories (M3-F05). Mirrors the checks on public.categories.
 */

function messageFor(
  result: { error?: { issues: { path: PropertyKey[]; message: string }[] } },
  field: string,
): string | undefined {
  return result.error?.issues.find((i) => i.path[0] === field)?.message;
}

const ID = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const noColor = { name: '  Coffee  ', type: 'expense', icon: 'coffee' };
const valid = { ...noColor, color: '#A0522D' };

describe('categoryCreateSchema', () => {
  it('parses a complete category, trimming the name', () => {
    expect(categoryCreateSchema.safeParse(valid).data).toEqual({
      name: 'Coffee',
      type: 'expense',
      color: '#A0522D',
      icon: 'coffee',
    });
  });

  it('leaves color out when not given, so the column default applies', () => {
    expect(categoryCreateSchema.safeParse(noColor).data).toEqual({
      name: 'Coffee',
      type: 'expense',
      icon: 'coffee',
    });
  });

  it.each([
    ['', CATEGORY_MESSAGES.nameRequired],
    ['   ', CATEGORY_MESSAGES.nameRequired],
    ['x'.repeat(41), CATEGORY_MESSAGES.nameTooLong],
  ])('rejects the name %j', (name, message) => {
    expect(
      messageFor(categoryCreateSchema.safeParse({ ...valid, name }), 'name'),
    ).toBe(message);
  });

  // Length is counted in characters (code points), as categories_name_length's
  // char_length does — not UTF-16 units, where each emoji counts twice.
  it('counts an emoji as one character, as the database does', () => {
    expect(
      categoryCreateSchema.safeParse({ ...valid, name: '🍜'.repeat(40) })
        .success,
    ).toBe(true);
    expect(
      messageFor(
        categoryCreateSchema.safeParse({ ...valid, name: '🍜'.repeat(41) }),
        'name',
      ),
    ).toBe(CATEGORY_MESSAGES.nameTooLong);
  });

  it('accepts a 40-character name', () => {
    expect(
      categoryCreateSchema.safeParse({ ...valid, name: 'x'.repeat(40) })
        .success,
    ).toBe(true);
  });

  // A category is income or expense; there is no transfer category.
  it.each([['transfer'], ['other'], ['']])('rejects the type %j', (type) => {
    expect(
      messageFor(categoryCreateSchema.safeParse({ ...valid, type }), 'type'),
    ).toBe(CATEGORY_MESSAGES.typeUnknown);
  });

  it.each([['#fff'], ['A0522D'], ['#GGGGGG'], ['red']])(
    'rejects the color %j',
    (color) => {
      expect(
        messageFor(
          categoryCreateSchema.safeParse({ ...valid, color }),
          'color',
        ),
      ).toBe(CATEGORY_MESSAGES.colorInvalid);
    },
  );

  it.each([
    ['Coffee'],
    ['coffee cup'],
    ['-coffee'],
    ['coffee-'],
    ['x'.repeat(41)],
  ])('rejects the icon %j', (icon) => {
    expect(
      messageFor(categoryCreateSchema.safeParse({ ...valid, icon }), 'icon'),
    ).toBe(CATEGORY_MESSAGES.iconInvalid);
  });

  it('accepts a kebab-case icon name', () => {
    expect(
      categoryCreateSchema.safeParse({ ...valid, icon: 'shopping-bag-2' })
        .success,
    ).toBe(true);
  });

  // is_default is set by the sign-up seed only; user_id comes from the session.
  it.each([['isDefault'], ['is_default'], ['user_id'], ['archivedAt']])(
    'rejects the unknown key %j',
    (key) => {
      expect(
        categoryCreateSchema.safeParse({ ...valid, [key]: true }).success,
      ).toBe(false);
    },
  );
});

describe('categoryUpdateSchema', () => {
  it('takes the id plus every create field', () => {
    expect(
      categoryUpdateSchema.safeParse({ ...valid, id: ID }).data,
    ).toMatchObject({ id: ID, name: 'Coffee' });
  });

  it('requires a valid id', () => {
    expect(
      messageFor(categoryUpdateSchema.safeParse({ ...valid, id: 'x' }), 'id'),
    ).toBe(CATEGORY_MESSAGES.idInvalid);
  });
});

describe('categoryIdSchema', () => {
  it('names a category and nothing else', () => {
    expect(categoryIdSchema.safeParse({ id: ID }).data).toEqual({ id: ID });
    expect(categoryIdSchema.safeParse({ id: ID, name: 'x' }).success).toBe(
      false,
    );
  });
});
