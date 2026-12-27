'use server';

// The demo button's form action, shared by /login and /signup (M9-B13).

import type { FormState } from '@/components/auth/form-parts';
import { startDemo } from '@/lib/server/actions/demo';

import { toFormState } from './form-state';

export async function startDemoFromForm(): Promise<FormState> {
  return toFormState(await startDemo());
}
