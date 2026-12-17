/** A caller bug: the input breaks the contract. Fails loudly, never guesses. */
export class InvalidSafeToSpendInputError extends Error {
  override name = 'InvalidSafeToSpendInputError';
}

/** The horizon does not run forward from today. */
export class InvalidHorizonError extends InvalidSafeToSpendInputError {
  override name = 'InvalidHorizonError';
}
