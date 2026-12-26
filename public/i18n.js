/**
 * Modul: Fassade /i18n.js (Drittmodul-Vertrag, docs/SPEC.md)
 * Zweck: Der Code liegt in i18n.ts. Diese Datei bleibt, weil Drittmodule `/i18n.js`
 *        beim Namen laden (scripts/build/static-files.ts, FACADES). Der Zustand
 *        (geladene Sprache, Pakete der Drittmodule) lebt nur in i18n.ts: wer hier
 *        laedt, bekommt dieselbe Instanz.
 */
export {
  REGION_TAG, pickLocale, initI18n, whenI18nReady, setLocale, t, getDateFormat, getTimeFormat,
  getWeekStart, setWeekStart, timeSuffix, getLocale, EXTENSION_LOCALE_FALLBACKS,
  nestFlatLocaleDict, setExtensionLocaleBundles, clearExtensionLocaleBundles,
  registerExtensionTranslations, unregisterExtensionTranslations, clearExtensionTranslations,
  getFormatLocale, getNumberFormat, formatUnit, getSupportedLocales, formatDate, formatDayMonth,
  formatMonthYear, dateInputPlaceholder, formatDateInput, parseDateInput, isDateInputValid,
  formatTime, formatTimeInput, parseTimeInput, isTimeInputValid, timeInputPlaceholder,
  resolveExtensionTranslation, extensionLocaleChain,
} from './i18n.ts';
