export {
  dedupeMaterialized,
  periodKeyFor,
  type DedupeResult,
  type MaterializedActual,
  type PeriodKey,
  type ProjectedOccurrence,
} from './dedupe';
export {
  expandOccurrences,
  expandOccurrencesDetailed,
  firstOccurrenceOnOrAfter,
  MAX_OCCURRENCES_PER_RULE,
  occurrenceAt,
} from './expand';
export { nextOccurrences, nextUnpaidOccurrence } from './next-dates';
export {
  FREQUENCIES,
  type ExpansionResult,
  type Frequency,
  type RecordableOccurrence,
  type RecurrenceRule,
} from './types';
export { UNRECORDED_DAYS, unrecordedOccurrences } from './unrecorded';
export { upcomingOccurrences, type UpcomingOccurrence } from './upcoming';
