// What a category save or delete reports to Settings > Categories (M3-F05).
// The app layer adapts the action envelope into this, because components may
// not import lib/server.

import type { CategoryType } from '@/lib/core/types';

export interface CategoryFormValues {
  readonly name: string;
  readonly type: CategoryType;
  readonly color: string;
  readonly icon: string;
}

export type CategoryField = keyof CategoryFormValues;

export type CategoryResult =
  | { ok: true }
  | {
      ok: false;
      /** One message per field, shown on that field. */
      fields?: Partial<Record<CategoryField, string>>;
      /** A problem that is not any one field's. */
      message?: string;
    };
