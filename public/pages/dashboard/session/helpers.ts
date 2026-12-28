import { buildTodayCockpitModel } from '../today/cockpit-model.ts';
import { eventHasEnded, householdNowStamp } from '../events.ts';
import { buildTodayTimeline } from '../today/timeline.ts';
import { dashboardQuery, fetchPendingReminders } from '/utils/dashboard-widgets.ts';
import { api } from '/api.js';
import type { OverviewSession, SessionData } from './types.ts';
import type { WidgetConfig } from '../widgets.ts';


/**
 * Was sich am Tag allein durch die Uhr aendert: welche Zeilen im Blatt stehen
 * (samt offen/ueberfaellig) und welche Termine vorbei sind. Ein Stempel, kein
 * Markup - verglichen wird nur, ob ein Neuaufbau etwas anderes zeigen wuerde.
 */
export function todayFingerprint(data: SessionData | null | undefined, cfg: WidgetConfig[], now = new Date()) {
  if (!data) return '';
  const model = buildTodayCockpitModel(data, cfg, { now });
  const nowStamp = householdNowStamp(now);
  // Beide Terminlisten: auch die Familienkarte wechselt am Ende eines Termins
  // auf den naechsten oder auf „fuer heute durch" (#1449).
  const ended = (['upcomingEvents', 'familyEvents'] as const)
    .flatMap((key) => (Array.isArray(data[key]) ? data[key] : []))
    .filter((event) => eventHasEnded(event, nowStamp))
    .map((event) => `${event.id}@${event.start_datetime}`);
  // Und die Mahlzeit, deren Zeit da war - sie loest die vorige ab (#2393) -, und
  // die beendete eigene Schicht: unter der breiten Buehne verlassen sie die
  // Zeilen (timelineSheetRows), ohne dass ein Termin endet.
  const timeline = buildTodayTimeline(data, { now, includeMeals: true, includeShifts: true });
  const items = (timeline?.lanes ?? []).flatMap((lane) => lane.items);
  const passed = items
    .filter((item) => item.kind !== 'event' && item.state === 'past')
    .map((item) => item.key);
  // UND WAS BEGONNEN HAT (Critique 2026-10-26, Lauf 2): breit stehen die
  // Termine in keiner Zeile, und ein Beginn aenderte nichts am Stempel - der
  // Block hiess weiter „als Naechstes", seine Fahne zaehlte ins Leere, und der
  // naechste kam erst dran, wenn irgendwo etwas endete.
  const running = items.filter((item) => item.state === 'now').map((item) => item.key);
  return JSON.stringify([
    model.rows.map((row) => [row.kind, row.objectId ?? row.members?.map((m) => m.objectId), row.title, row.open, Boolean(row.overdue)]),
    model.overflow, Boolean(model.coda), Boolean(model.state), ended, [...new Set(passed)],
    timeline?.nextKey ?? null, [...new Set(running)],
    // DAS KNIE DER ACHSE (D7): es springt zur vollen Stunde, und mit ihm jede
    // Lage der Leiste - dann baut die Uebersicht neu; dazwischen wandert nur
    // der Strich (updateTodayTimelineNow).
    timeline?.knee ?? null,
  ]);
}


/**
 * Die faelligen Erinnerungen fuer das Heute-Blatt (utils/today-sheet.ts).
 *
 * Derselbe Endpunkt, den die Glocke pollt - er filtert Herkuenfte schon nach
 * Modulrecht und Token-Scope (`mayTouchOrigin`), das Blatt waehlt daraus nur
 * noch, welche Herkunft eine Zeile ist. Ein Fehler kostet die Zeilen, nicht
 * die Uebersicht: die Erinnerung spricht weiter ueber Toast und Glocke.
 *
 * `request` IST DIE EINE REGEL DER SEITE (`overviewRequest`): die Wand fragt
 * auch hier die Haushaltsfassung ab, und die ist leer - eine Erinnerung gilt
 * der Person, die um sie gebeten hat, nicht der Kueche (#1817).
 */
export async function loadPendingReminders(request: (path: string) => string = (path) => path, get: (path: string) => Promise<{ data?: unknown } | null | undefined> = (path) => fetchPendingReminders(path, { get: (p) => api.get(p) })) {
  try {
    const res = await get(request('/reminders/pending'));
    return Array.isArray(res?.data) ? res.data : [];
  } catch {
    return [];
  }
}


/**
 * Der Schichtplan eines Tages fuer die Kachel: Eintraege, ob es ueberhaupt
 * Typen gibt, und die Namen der Plan-Besitzer. data.users kommt aus der
 * Mitgliederliste (#1207); auch Hauspersonal kann einen Plan haben, und seine
 * Zeile traegt wie auf der Dienstplan- und der Kalenderseite einen Namen.
 * Faellt nur das Verzeichnis aus, bleibt die Kachel stehen und nennt die
 * Mitglieder wie zuvor.
 */
export async function loadScheduleSlice(day: string) {
  const [entriesRes, typesRes, peopleRes] = await Promise.all([
    api.get(`/schedule/entries?from=${day}&to=${day}`),
    api.get('/schedule/shift-types'),
    api.get('/auth/users').catch(() => ({ data: [] })),
  ]);
  return {
    entries: entriesRes.data?.entries ?? [],
    hasTypes: (typesRes.data ?? []).length > 0,
    people: peopleRes.data ?? [],
  };
}

/** The arrangement the shown data belongs to. While customizing, `widgetConfig` is a draft, and on the phone it is the
 * phone arrangement, which carries no tile options. */
export function storedArrangement(ses: OverviewSession): WidgetConfig[] {
  return ses.desktopWidgetConfig ?? ses.savedWidgetConfig;
}

/** The overview request of the stored options. An answer to another one is out of date (#3717). */
export function storedQuery(ses: OverviewSession): string {
  return dashboardQuery(storedArrangement(ses));
}
