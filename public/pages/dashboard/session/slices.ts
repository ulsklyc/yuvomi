/** The opt-in slices of the overview (cycle, schedule, waste) and the reload when the query of the layout changed. */
import type { OverviewSession } from './types.ts';
import { api } from '/api.js';
import { loadScheduleSlice, storedArrangement, storedQuery } from './helpers.ts';
import { todayKey as householdToday } from '/shared/date.ts';
import { isModuleDisabled } from '/shell/modules.ts';
import { localizeEventLists } from '../events.ts';
import { setCountdownAvailability } from '../widgets.ts';

export function installSlices(ses: OverviewSession): void {

  // Zyklus-Slice strikt owner-only nachladen: Zyklusdaten sind privat und dürfen
  // nicht in den familienweiten /dashboard-Payload. Einmal je Stand (data.cycle
  // bleibt sonst undefined = „noch nie geladen"; der stille Refresh setzt ihn
  // zurueck und holt neu). Ein Fehler lässt die Kachel auf ihren
  // Onboarding-Empty fallen, statt das Dashboard zu kippen.
  //
  // `user_id` muss mit, sonst liefert die Route auch Perioden, die ein anderes
  // Mitglied mit `visibility: family` geteilt hat (#3703, wie #3501 in Health):
  // ist eine geteilte neuer als die eigene, zaehlt die Kachel von ihr statt von
  // der eigenen. Ohne bekannte eigene Id wird nichts gefragt.
  ses.ensureCycleSlice = async function ensureCycleSlice() {
    if (ses.data.cycle !== undefined) return;
    if (isModuleDisabled('health')) return;
    const ownId = ses.user?.id;
    if (ownId == null) { ses.data.cycle = null; return; }
    try {
      const [periodsRes, settingsRes] = await Promise.all([
        api.get(`/health/cycle/periods?user_id=${encodeURIComponent(ownId)}`),
        api.get('/health/cycle/settings').catch(() => ({ data: {} })),
      ]);
      ses.data.cycle = { periods: periodsRes.data || [], settings: settingsRes.data || {} };
    } catch (err) {
      console.error('[Dashboard] Zyklus-Slice Ladefehler:', err);
      ses.data.cycle = null;
    }
  };

  // Eigener Slice wie Zyklus, aber aus einem anderen Grund: nicht Privatsphaere,
  // sondern weil /dashboard das Modul schlicht nicht mitfuehrt. `/schedule/entries`
  // ohne user_id liefert schon den ganzen Haushalt (dieselbe Abfrage, die die
  // Schedule-Seite fuer ihre eigene „Heute"-Karte nutzt); die Typenliste daneben
  // unterscheidet „niemand hat heute Dienst" von „das Modul ist noch leer".
  ses.ensureScheduleSlice = async function ensureScheduleSlice() {
    if (ses.data.schedule !== undefined) return;
    if (isModuleDisabled('schedule')) return;
    try {
      ses.data.schedule = await loadScheduleSlice(householdToday());
    } catch (err) {
      console.error('[Dashboard] Schedule-Slice Ladefehler:', err);
      ses.data.schedule = null;
    }
  };

  // Eigener Slice aus demselben Grund wie Schedule: /dashboard fuehrt Waste
  // nicht mit. Zwei parallele Aufrufe wie beim Schedule-Slice (Entries + Typen) -
  // hier "naechste Abholung je Typ" UND die Quellen-Liste, weil "braucht
  // Auffrischung" (invariant #6) ein Source-Feld ist, kein Feld der Occurrence
  // selbst (siehe Kommentar an renderWasteWidget).
  ses.ensureWasteSlice = async function ensureWasteSlice() {
    if (ses.data.waste !== undefined) return;
    if (isModuleDisabled('waste')) return;
    try {
      const [nextRes, sourcesRes] = await Promise.all([
        api.get('/waste/occurrences/next'),
        api.get('/waste/sources'),
      ]);
      // Per-type widget option (#1063 Phase 10), same shape as tasks' own
      // category filter: no selection (or every type selected) means "all" -
      // an empty picked list would otherwise be an empty widget for anyone
      // who only ever opened the options dialog.
      const selectedTypes = storedArrangement(ses).find((w) => w.id === 'waste')?.options?.types;
      const items = nextRes.data ?? [];
      ses.data.waste = {
        items: (selectedTypes?.length ? items.filter((i: { type: { id: number } }) => selectedTypes.includes(i.type.id)) : items),
        needsRefresh: (sourcesRes.data ?? []).some((s: { needs_refresh?: boolean }) => s.needs_refresh),
      };
    } catch (err) {
      console.error('[Dashboard] Waste-Slice Ladefehler:', err);
      ses.data.waste = null;
    }
  };


  // Einziger Persist-Pfad für Inline- UND Modal-Speichern. Legt vor dem Schreiben
  // einen Schnappschuss an und bietet — wenn sich etwas geändert hat — im Toast ein
  // „Rückgängig" an, das den vorherigen Stand wiederherstellt (inkl. Server).
  /** Die Uebersicht neu holen, wenn sich die Filter geaendert haben (#814). */
  ses.reloadIfQueryChanged = async function reloadIfQueryChanged(previousQuery) {
    const query = storedQuery(ses);
    if (query === previousQuery) return;
    try {
      const requestDay = householdToday();
      const fresh = await api.get(ses.overviewRequest(query));
      // Eine spaetere Aenderung hat ihre eigene Frage gestellt (#3717).
      if (storedQuery(ses) !== query) return;
      localizeEventLists(fresh);
      fresh.cycle = ses.data.cycle;
      fresh.schedule = ses.data.schedule;
      fresh.waste = ses.data.waste;
      fresh.pendingReminders = ses.data.pendingReminders;
      ses.data = fresh;
      setCountdownAvailability(ses.data?.countdowns);
      ses.markLoaded(requestDay, { partial: true });
    } catch { /* der alte Stand bleibt stehen, statt die Seite zu leeren */ }
  };
}
