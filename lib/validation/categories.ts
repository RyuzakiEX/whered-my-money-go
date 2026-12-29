/**
 * Category input schemas (M3-B05) — the contract between Settings >
 * Categories (M3-F05) and the category actions (M3-B08).
 *
 * Strict, so a submitted `user_id` or `isDefault` is an error: ownership comes
 * from the session, and only the sign-up seed creates a default category.
 *
 * Mirrors the database checks on `public.categories` (categories_name_length,
 * categories_color_hex, categories_icon_format), which stay as the backstop.
 * Uniqueness of the name per type needs the database, so the action maps that
 * violation to a message (M3-B08); it is not checked here.
 */

import { z } from 'zod';

import { CATEGORY_TYPES, type CategoryType } from '@/lib/core/types';
import type { SameSet } from '@/lib/validation/same-set';
import type { Database } from '@/types/database';

/**
 * `CATEGORY_TYPES`, typed so this file stops compiling when the domain union
 * and the generated database enum differ in either direction.
 */
const categoryTypes: SameSet<
  CategoryType,
  Database['public']['Enums']['category_type']
> extends true
  ? typeof CATEGORY_TYPES
  : never = CATEGORY_TYPES;

export const CATEGORY_MESSAGES = {
  nameRequired: 'Give the category a name.',
  nameTooLong: "That name's a bit long. 40 characters max, please.",
  typeUnknown: 'Pick income or expense.',
  colorInvalid: 'Pick a color from the list.',
  iconInvalid: 'Pick an icon from the list.',
  idInvalid: "We couldn't find that category.",
  /** `existing` as the user wrote it, so "food" is told about their "Food". */
  nameTaken: (existing: string, type: CategoryType) =>
    `You already have an ${type} category called “${existing}”.`,
  defaultUndeletable:
    "This is one of the starter categories, so it can't be deleted. You can rename it instead.",
  typeLocked: (type: CategoryType) =>
    `This category already has transactions, so it has to stay ${type}. Create a new category for the other type instead.`,
  typeLockedByBudget: (type: CategoryType) =>
    `This category has a budget, so it has to stay ${type}. Delete its budgets first, or create a new category for the other type.`,
  typeLockedByRule: (type: CategoryType) =>
    `A recurring ${type} uses this category, so it has to stay ${type}. Create a new category for the other type instead.`,
} as const;

const categoryFields = {
  name: z
    .string()
    .trim()
    .min(1, { error: CATEGORY_MESSAGES.nameRequired })
    .max(40, { error: CATEGORY_MESSAGES.nameTooLong }),
  type: z.enum(categoryTypes, { error: CATEGORY_MESSAGES.typeUnknown }),
  /** `#RRGGBB`. Optional on create: the column default applies. */
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, { error: CATEGORY_MESSAGES.colorInvalid })
    .optional(),
  /** A lucide icon name, kebab-case, as categories_icon_format requires. */
  icon: z
    .string()
    .max(40, { error: CATEGORY_MESSAGES.iconInvalid })
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
      error: CATEGORY_MESSAGES.iconInvalid,
    }),
};

const categoryId = z.uuid({ error: CATEGORY_MESSAGES.idInvalid });

export const categoryCreateSchema = z.strictObject(categoryFields);

/**
 * `type` is accepted here; whether it may change is a rule about existing
 * transactions, so the action enforces it (M3-B08), not the schema.
 */
export const categoryUpdateSchema = z.strictObject({
  id: categoryId,
  ...categoryFields,
});

/** Archive, restore, and delete name a category and nothing else. */
export const categoryIdSchema = z.strictObject({ id: categoryId });

export type CategoryCreateInput = z.input<typeof categoryCreateSchema>;
export type CategoryCreate = z.output<typeof categoryCreateSchema>;
export type CategoryUpdateInput = z.input<typeof categoryUpdateSchema>;
export type CategoryUpdate = z.output<typeof categoryUpdateSchema>;
export type CategoryIdInput = z.input<typeof categoryIdSchema>;
