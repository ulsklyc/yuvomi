/**
 * Model primitives for linked local recurrence overrides (#975).
 *
 * The route layer deliberately consumes these small, dependency-free helpers so
 * every occurrence mutation applies the same ownership and eligibility rules.
 *
 * Seit S6 ist die Datei der Einstieg für Routen, Dienste und Tests und nennt
 * dieselben Exporte wie vorher. Der Code liegt unter calendar-occurrence-overrides/,
 * geschichtet von links nach rechts (ein Teil importiert nur Teile links von ihm):
 *
 *   core.js       Fehler, Felder, Identität und Auflösung eines Vorkommens
 *   read.js       Auflösen beim Lesen, Eignung einer Serie für lokale Änderungen
 *   write.js      ein Vorkommen ändern, Anhänge, Zuweisungen, Erinnerungen
 *   series.js     eine Serie ändern und umschlüsseln (#2034)
 *   structure.js  Vorkommen löschen, Serie kürzen oder teilen
 */

export {
  OVERRIDE_FIELDS, CalendarOccurrenceError, CalendarAttachmentCloneRequiredError,
  parseOverrideFields, isLinkedOccurrence, seriesIdFor, recurrenceIdFor, baseOccurrenceFor,
  linkedOccurrenceChild, resolveOccurrence,
} from './calendar-occurrence-overrides/core.js';
export {
  resolveEventRows, loadLinkedOverrides, classifyLocalSeries, isLocallyOwnedSeries,
  buildRecurrenceCapabilityMap, isEligibleLocalSeries, assertSlotChildVisible,
} from './calendar-occurrence-overrides/read.js';
export {
  upsertOccurrenceOverride, followInboundStartChange,
} from './calendar-occurrence-overrides/write.js';
export {
  rekeyForHouseholdZoneChange, rekeySeriesAfterUpdate, updateSeriesWithOverrides,
} from './calendar-occurrence-overrides/series.js';
export {
  assertSuccessorHasOccurrence, deleteEventWithOccurrences, deleteOccurrence, truncateSeries, splitSeries,
} from './calendar-occurrence-overrides/structure.js';
