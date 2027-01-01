/** A page's `searchParams`, before any of it is validated. */
export type SearchParams = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

/** A param given exactly once; a repeated one is ambiguous, so dropped. */
export const single = (value: SearchParams[string]): string | undefined =>
  typeof value === 'string' ? value : undefined;
