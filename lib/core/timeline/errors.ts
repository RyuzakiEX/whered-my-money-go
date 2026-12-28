/** A caller bug: the input breaks the contract. Fails loudly, never guesses. */
export class InvalidTimelineInputError extends Error {
  override name = 'InvalidTimelineInputError';
}

/** The horizon is not one of TIMELINE_HORIZONS. */
export class InvalidHorizonError extends InvalidTimelineInputError {
  override name = 'InvalidHorizonError';
}
