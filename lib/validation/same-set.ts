/**
 * True only when A and B are the same set of literals. Used to tie a domain
 * union to its generated database enum, so a value added on one side but not
 * the other is a compile error rather than a row the app cannot render.
 */
export type SameSet<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : false
  : false;
