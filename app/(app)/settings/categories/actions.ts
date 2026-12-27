'use server';

// Settings > Categories' Server Action adapters (M3-F05). Each calls the
// category action, which takes the user from the session and re-verifies
// ownership, and adapts its envelope for the form. These are endpoints a
// client can call with anything, so the fields are named one by one and the
// action's strict schema checks each value.

import type {
  CategoryField,
  CategoryFormValues,
  CategoryResult,
} from '@/components/categories/category-save-result';
import {
  createCategory,
  deleteCategory,
  updateCategory,
} from '@/lib/server/actions/categories';
import type { ActionResult } from '@/lib/server/result';

type Input = Partial<CategoryFormValues> | null | undefined;

const fields = (values: Input) => ({
  name: values?.name,
  type: values?.type,
  color: values?.color,
  icon: values?.icon,
});

export async function addCategory(values: Input) {
  return toCategoryResult(await createCategory(fields(values)));
}

export async function editCategory(id: unknown, values: Input) {
  return toCategoryResult(await updateCategory({ id, ...fields(values) }));
}

export async function removeCategory(id: unknown) {
  return toCategoryResult(await deleteCategory({ id }));
}

const FIELDS: readonly CategoryField[] = ['name', 'type', 'color', 'icon'];

function toCategoryResult(result: ActionResult<unknown>): CategoryResult {
  if (result.ok) return { ok: true };
  const { error } = result;
  switch (error.kind) {
    case 'validation': {
      const onFields: Partial<Record<CategoryField, string>> = {};
      let other: string | undefined;
      for (const [field, messages] of Object.entries(error.fields)) {
        const first = messages[0];
        if (first === undefined) continue;
        const known = FIELDS.find((f) => f === field);
        if (known) onFields[known] ??= first;
        else other ??= first;
      }
      return {
        ok: false,
        fields: onFields,
        ...(other ? { message: other } : {}),
      };
    }
    case 'conflict':
      // The type lock is the Type field's problem; the default-category
      // rule is the delete's.
      return error.reason === 'category_in_use'
        ? { ok: false, fields: { type: error.message } }
        : { ok: false, message: error.message };
    case 'not_found':
      return {
        ok: false,
        message:
          "We couldn't find that category. It may have been deleted in another tab. Refresh to see the latest.",
      };
    case 'unauthenticated':
      return {
        ok: false,
        message: 'Your session ended. Log in and try again.',
      };
    case 'unexpected':
      return {
        ok: false,
        message: `Something went wrong on our side. Nothing was saved. Try again, and if it keeps happening, mention code ${error.correlationId}.`,
      };
    case 'blocked':
    case 'auth_failed':
    case 'rate_limited':
    case 'unconfirmed':
      return { ok: false, message: "That didn't save. Try again." };
  }
}
