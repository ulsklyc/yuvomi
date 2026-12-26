/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { api } from '/api.js';
import { setWeekStart } from '/i18n.js';
import { todayKey, addLocalDays, weekStartIndex, startOfLocalWeekKey } from '/shared/date.ts';
import { initialOverviewSelection, loadSavedOverviewSelection, hasSavedOverviewSelection, scheduleMod } from './state.ts';
import { statisticBounds } from './model.ts';
import type { SchedulePattern, SchedulePerson } from './types.ts';

export async function load() {
  const day = todayKey();
  const [users, types, customFields, patternResult, overrides, extras, entries, preferences, householdPrefs, householdMembers] = await Promise.all([
    api.get('/auth/users'),
    api.get('/schedule/shift-types'),
    api.get('/schedule/custom-fields'),
    api.get('/schedule/patterns'),
    api.get('/schedule/overrides'),
    api.get('/schedule/extras'),
    api.get(`/schedule/entries?from=${day}&to=${day}`),
    api.get('/schedule/preferences'),
    // Haushaltweit, admin-only (server/routes/preferences.js) - welche
    // Quickstart-Vorlagen ueberhaupt angeboten werden, nicht zu verwechseln
    // mit den per-Nutzer-Werten oben aus /schedule/preferences.
    api.get('/preferences').catch(() => ({ data: {} })),
    // Vorgefiltert (householdMemberSql()) fuer den Uebersicht-Tab - Haushaltshilfen
    // und Split-Expense-Gaeste sollen dort nie eine eigene Spur bekommen.
    api.get('/schedule/household-members').catch(() => ({ data: [] })),
  ]);
  const patterns: SchedulePattern[] = patternResult.data ?? [];
  const days = await Promise.all(patterns.map((pattern) => api.get(`/schedule/patterns/${pattern.id}/days`)));
  scheduleMod.state = {
    users: users.data ?? [],
    types: types.data ?? [],
    customFields: customFields.data ?? [],
    patterns: patterns.map((pattern, index) => ({ ...pattern, days: days[index].data ?? [] })),
    overrides: overrides.data ?? [],
    extras: extras.data ?? [],
    entries: entries.data?.entries ?? [],
    warnings: entries.data?.warnings ?? [],
    reminderOffsetMinutes: preferences.data?.reminderOffsetMinutes ?? null,
    weeklyHours: preferences.data?.weeklyHours ?? null,
    overtimeEnabled: preferences.data?.overtimeEnabled !== false,
    hiddenTemplates: Array.isArray(householdPrefs.data?.schedule_hidden_templates) ? householdPrefs.data.schedule_hidden_templates : [],
    weekStartPref: householdPrefs.data?.week_start ?? null,
  };
  // Der frische Wert auch fuer den Datepicker, der ihn aus i18n.js liest (#2533).
  if (scheduleMod.state.weekStartPref) setWeekStart(scheduleMod.state.weekStartPref);
  scheduleMod.overview = {
    ...scheduleMod.overview,
    people: householdMembers.data ?? [],
    selectedIds: initialOverviewSelection({
      saved: loadSavedOverviewSelection(scheduleMod.currentUserId),
      hasSaved: hasSavedOverviewSelection(scheduleMod.currentUserId),
      eligibleIds: (householdMembers.data ?? []).map((person: SchedulePerson) => person.id),
      ownId: scheduleMod.currentUserId,
    }),
  };
}

// Liest `statisticsRequestId` bewusst OHNE Parameter: der Aufrufer (activateView()/
// submitForm()) erhoeht den geteilten Zaehler synchron, BEVOR er diese Funktion
// ruft (kein await dazwischen), sodass die hier gelesene Nummer garantiert die
// ist, die der Aufrufer gerade reserviert hat. Kommt die Antwort zurueck,
// nachdem ein juengerer Aufruf den Zaehler weitergedreht hat, ist dieses
// Ergebnis veraltet und darf `statistics` nicht mehr ueberschreiben - sonst
// gewinnt ein schnelles Doppel-Klicken auf "Anwenden" oder ein rascher
// Tab-Wechsel manchmal die AELTERE Antwort gegen die juengere.
export async function refreshStatistics() {
  const requestId = scheduleMod.statisticsRequestId;
  const bounds = statisticBounds();
  // S-06: ein ungueltiger Zeitraum (leer oder umgekehrt, from > to) ist kein
  // Verbindungsfehler - kein Fetch, kein Fehler-Toast, nur der bereits
  // vorhandene "Waehle einen gueltigen Zeitraum"-Zustand (renderStatistics()'
  // !bounds-Zweig unten). Vorher warf diese Funktion hier, und beide Aufrufer
  // (activateView()/submitForm()) fingen das im catch als generischen Fehler
  // auf (statistics.error = true) - der invalidRange-Text existierte zwar
  // schon lange, war aber ueber keinen der beiden Wege je erreichbar.
  if (!bounds) {
    if (requestId !== scheduleMod.statisticsRequestId) return; // ueberholt, siehe Kommentar unten
    scheduleMod.statistics = { ...scheduleMod.statistics, bounds: null, loading: false };
    return;
  }
  const userId = scheduleMod.statistics.userId || scheduleMod.currentUserId;
  const result = await api.get('/schedule/entries?from=' + encodeURIComponent(bounds.from) + '&to=' + encodeURIComponent(bounds.to) + '&user_id=' + encodeURIComponent(userId!));
  if (requestId !== scheduleMod.statisticsRequestId) return; // ueberholt - eine juengere Anfrage laeuft/liegt bereits vor
  scheduleMod.statistics = { ...scheduleMod.statistics, userId: Number(userId), entries: result.data?.entries ?? [], bounds, loading: false };
}

/**
 * Einen Tag vor dem ersten sichtbaren Tag mitholen: eine Nachtschicht auf dem
 * letzten Tag der VORIGEN Woche wird sonst nie geladen, und ihre Fortsetzung
 * auf dem ersten sichtbaren Tag der neuen Woche faellt ersatzlos weg statt zu
 * erscheinen (Review-Fund 2026-09-05, #1022). buildOverviewLanes() rendert
 * diesen zusaetzlichen Tag nie selbst als Spalte - er dient nur als Quelle
 * fuer eine Fortsetzung, die auf einen Tag aus `weekDays` faellt. Die
 * Feiertage brauchen das nicht, sie kennen keine Fortsetzung ueber Mitternacht.
 */
export function overviewFetchRange(weekCursor: string, weekStartPref: string | null | undefined) {
  const weekStart = weekStartIndex(weekStartPref);
  const from = startOfLocalWeekKey(weekCursor, weekStart);
  return { entriesFrom: addLocalDays(from, -1), from, to: addLocalDays(from, 6) };
}

export async function refreshOverview() {
  const requestId = scheduleMod.overviewRequestId;
  const { entriesFrom, from, to } = overviewFetchRange(scheduleMod.overview.weekCursor, scheduleMod.state.weekStartPref);
  const [entriesRes, holidaysRes] = await Promise.all([
    api.get(`/schedule/entries?from=${entriesFrom}&to=${to}`),
    api.get(`/calendar/holidays?from=${from}&to=${to}`).catch(() => ({ data: [] })),
  ]);
  if (requestId !== scheduleMod.overviewRequestId) return; // ueberholt - siehe refreshStatistics()
  scheduleMod.overview = {
    ...scheduleMod.overview,
    entries: entriesRes.data?.entries ?? [],
    holidays: holidaysRes.data ?? [],
    loading: false,
  };
}
