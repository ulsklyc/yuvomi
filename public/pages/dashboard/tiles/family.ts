import { html, nothing } from 'lit-html';
import { t, formatTime, getLocale, getNumberFormat } from '/i18n.js';
import { AVATAR_FALLBACK_COLOR, getReadableTextColor } from '/utils/color.ts';
import { relativeDateLabel } from '/utils/day-label.ts';
import { initials } from '/utils/initials.ts';
import { todayKey as householdToday } from '/shared/date.ts';
import { findSettingsLeaf } from '/settings/registry.ts';
import { TILE_GEOMETRY } from '/utils/dashboard-widgets.ts';
import { MODULE_ICON } from '/nav-icons.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { planBlockName } from '/utils/schedule-plan.ts';
import type { ScheduleEntry } from '/utils/schedule-types.ts';
import { eventHasEnded, householdNowStamp, householdStamp, overviewEventSpan } from '../events.ts';
import { TILE_PARTS, tileSpan } from '../tile-grid.ts';
import { widgetHeader } from '../tile-parts.ts';
import { lazyImage } from '../markup.ts';
import type { OverviewEvent } from '../state.ts';

/** A member as the tiles read it: name, colour and picture. */
export interface Member {
  id: number;
  display_name: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

/** A person assigned to an event or task (avatar stack). */
export interface AssignedUser {
  id: number;
  display_name: string;
  color: string | null;
}

/** Availability per member (#1591): only entries that have not expired. */
export interface AvailabilityRow {
  user_id: number;
  state: string;
  note?: string | null;
  expires_at?: string | null;
}

/** An event as the family tile reads it: the payload's calendar entry (`familyEvents`). */
export type AgendaEvent = OverviewEvent;

/** An event of the household day with the shares of the shown members. */
interface AgendaItem {
  event: AgendaEvent;
  day: string;
  allDay: boolean;
  until?: string | null;
  start: string;
  ended: boolean;
  people: Set<number>;
  shared: boolean;
}

interface PersonAgenda {
  nextToday: AgendaItem | null;
  hadToday: boolean;
  sharedToday: boolean;
  nextLater: AgendaItem | null;
}

interface ShiftEntry {
  /** A lesson of a plan (source 'plan'): cancelled ones do not count. */
  source?: string;
  cancelled?: boolean;
  plan?: ScheduleEntry['plan'];

  user_id: number;
  shift_type?: { color?: string | null; icon?: string | null; short_code?: string | null; name?: string | null } | null;
}

interface FamilyData {
  memberTodayTasks?: { user_id: number; open_count?: number | string | null }[];
  familyStatuses?: AvailabilityRow[];
  familyEvents?: AgendaEvent[];
  upcomingEvents?: AgendaEvent[];
  schedule?: { entries?: ShiftEntry[] } | null;
  tasksDoneToday?: number | string | null;
}

/*
 * DIE TAGESLAGE DER FAMILIENKARTE (#1449, Critique 2026-09-23).
 *
 * Die Karte nahm den ERSTEN Termin des Tages, den sie fuer eine Person fand,
 * und verglich ihn nie mit der Uhr: 06:30 stand dort den ganzen Nachmittag,
 * und ein ganztaegiger Eintrag gewann den Tag, weil er vorne sortiert war.
 * Release-Notes 2.4.0 und SPEC versprechen den NAECHSTEN.
 *
 * „Vorbei" ist `eventHasEnded` - DIESELBE Regel, nach der die Termin-Kachel
 * einen Termin als „Vorbei" zuruecktreten laesst und das Heute-Blatt ihn
 * entlaesst (seit /dashboard die heute beendeten mitliefert, #1449). Eine
 * eigene Rechnung hier hatte in Randfaellen (Ende nur als Datum) das Gegenteil
 * der Kachel gesagt. Verglichen wird als Stempel der Anzeigezone
 * (`householdStamp`) - das Geraet hat keine Stimme. Unter den heutigen geht
 * ein Termin mit Uhrzeit dem ganztaegigen vor.
 *
 * Die Termine kommen seit #1449 aus `familyEvents`, eigens je Mitglied
 * geladen - nicht mehr aus der Liste der Kalenderkachel (fuenf Eintraege, ihr
 * „nur meine"-Filter).
 */
function familyAgenda(events: AgendaEvent[], shownIds: Set<number>, todayKey: string, now: Date = new Date()) {
  const nowStamp = householdNowStamp(now);
  const items: AgendaItem[] = events.map((event) => {
    const raw = String(event?.start_datetime || '');
    // Was vor heute begann und heute noch laeuft, ist ein Termin von HEUTE
    // (#1457) - ganztaegig, wenn es ueber heute hinausgeht, sonst „bis".
    const span = overviewEventSpan(event, todayKey);
    const { day, allDay, until } = span;
    const start = allDay ? '' : span.carried ? `${todayKey}T00:00` : householdStamp(raw);
    // An imported occurrence of a birthday names its people without assigning them (#4030).
    const people = new Set([...(Array.isArray(event?.assigned_users) ? event.assigned_users : []).map((a) => Number(a.id)), ...(event?.birthday_person_ids ?? [])]
      .filter((id) => shownIds.has(id)));
    const ended = !allDay && eventHasEnded(event, nowStamp);
    return { event, day, allDay, until, start, ended, people, shared: people.size >= 2 };
  }).filter((item) => item.day && item.day >= todayKey && item.people.size > 0);

  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  items.sort((a, b) => cmp(a.day, b.day) || (Number(a.allDay) - Number(b.allDay)) || cmp(a.start, b.start));
  const ahead = items.filter((item) => !item.ended);

  const byPerson = new Map<number, PersonAgenda>();
  for (const id of shownIds) {
    const own = ahead.filter((item) => !item.shared && item.people.has(id));
    byPerson.set(id, {
      nextToday: own.find((item) => item.day === todayKey) ?? null,
      hadToday: items.some((item) => item.day === todayKey && item.people.has(id)),
      sharedToday: ahead.some((item) => item.shared && item.day === todayKey && item.people.has(id)),
      nextLater: own.find((item) => item.day > todayKey) ?? null,
    });
  }
  return { nextShared: ahead.find((item) => item.shared) ?? null, byPerson };
}

/** „10:00 Zahnarzt" heute, „Sa. · Zahnarzt" an einem spaeteren Tag (Text, die Vorlage escaped). */
function familyEventLabel(item: AgendaItem, todayKey: string) {
  const title = item.event.title;
  if (item.day === todayKey) {
    if (item.until) return `${t('dashboard.todayUntil', { time: formatTime(item.until) })} ${title}`;
    return item.allDay ? title : `${formatTime(item.event.start_datetime)} ${title}`;
  }
  return `${relativeDateLabel(item.day)} · ${title}`;
}

/** „Alex und Linda" in der Grammatik der App-Sprache. */
function familyNameList(names: string[]) {
  try {
    return new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}

/* „VERWALTEN" FUEHRT AN EIN FESTES BLATT, ODER NIRGENDWOHIN (Re-Critique
 * 2026-09-27, A7 P1-1). Der Link zeigte auf `/settings`, und die Wurzel stellt
 * das zuletzt besuchte Blatt wieder her (pages/settings/index.ts): nach einem Besuch
 * der Darstellung landete „Verwalten" dort. Das Ziel ist deshalb das Blatt
 * selbst, und ob es erscheint, entscheidet DERSELBE Guard, der das Blatt
 * oeffnet (`findSettingsLeaf`) - wer es nicht oeffnen darf, bekaeme sonst einen
 * Link, der ihn auf sein Konto umleitet. */
const FAMILY_SETTINGS_LEAF = '/settings/admin/family';

export function familyManageHref(user: unknown) {
  return findSettingsLeaf(FAMILY_SETTINGS_LEAF, user)?.path ?? null;
}

export function renderFamilyWidget(users: Member[], data: FamilyData | null | undefined, { manageHref = null, size = '1x2' }: { manageHref?: string | null; size?: string } = {}) {
  // IM SOLO-HAUSHALT GIBT ES DIESES WIDGET NICHT - entschieden in
  // `isWidgetModuleEnabled`, damit es auch aus der „Anpassen"-Ablage faellt.
  // Es war das prominenteste Widget rechts oben und zeigte einer Solo-Nutzerin
  // eine grosse 1 mit „im Haushalt", ein Zaehler, dessen einziger Inhalt ist,
  // dass sie allein ist (Critique 2026-08-10, Persona Miriam).
  //
  // „Heute dran" statt Stat-Zahl (Seele-Paket): die Karte beantwortet, was die
  // Mitglieder HEUTE angeht - naechster eigener Termin plus offene Tageslast -
  // statt einer Zahl, die sich nie aendert. Zaehlerquelle ist memberTodayTasks
  // (serverseitig aggregiert, sichtbarkeitsgefiltert); aus dem 5er-Limit von
  // urgentTasks zu zaehlen wuerde luegen, sobald mehr ansteht.
  const openByUser = new Map<number, number>(
    (Array.isArray(data?.memberTodayTasks) ? data.memberTodayTasks : [])
      .map((r) => [r.user_id, Number(r.open_count) || 0])
  );
  // Verfuegbarkeitsstatus je Mitglied (#1591): nur nicht abgelaufene Eintraege
  // kommen vom Server; der Client prueft kein Verfallsdatum mehr.
  const availByUser = new Map<number, AvailabilityRow>(
    (Array.isArray(data?.familyStatuses) ? data.familyStatuses : [])
      .map((/** @type {import('/components/availability-modal.ts').AvailabilityRow} */ r) => [r.user_id, r])
  );
  // Eigene Termine je Mitglied (#1449): die Liste der Kachel ist bei fuenf
  // Kommenden gedeckelt und traegt deren „nur meine". Ein aelterer Server ohne
  // `familyEvents` faellt auf sie zurueck.
  const events = Array.isArray(data?.familyEvents)
    ? data.familyEvents
    : Array.isArray(data?.upcomingEvents) ? data.upcomingEvents : [];
  const todayKey = householdToday();
  // S-18 (UX-Audit): dieselbe Schichtplan-Kachel, direkt daneben, widersprach
  // dieser Zeile - eine Person mit einer echten Schicht heute stand hier
  // trotzdem als "Heute frei", weil dieses Widget Schichtplan nie kannte.
  // `data.schedule` existiert nur, wenn die Schichtplan-Kachel selbst sichtbar
  // ist (ensureScheduleSlice() laedt sie nicht sonst) - ohne sie bleibt diese
  // Zeile unveraendert wie zuvor.
  const scheduleEntriesToday = Array.isArray(data?.schedule?.entries) ? data.schedule.entries : [];

  const shown = users.slice(0, 6);
  const shownIds = new Set(shown.map((u) => Number(u.id)));
  const agenda = familyAgenda(events, shownIds, todayKey);

  // DER GETEILTE TERMIN STEHT EINMAL DA. Ein Termin fuer drei Personen stand in
  // drei Zeilen („26.09.2026 · Zahnarzt - Familie" bei Alex, Leo und Linda) -
  // die Karte wiederholte dieselbe Auskunft, statt zu sagen, dass es EIN
  // gemeinsamer Termin ist (Critique 2026-09-23). Geteilt heisst: zwei oder
  // mehr der gezeigten Personen sind zugewiesen. Der naechste solche Termin
  // bekommt eine eigene Zeile oben, die Personenzeilen zeigen nur Eigenes.
  const sharedNext = agenda.nextShared;
  let sharedRow: ReturnType<typeof html> | typeof nothing = nothing;
  if (sharedNext) {
    const who = shown.filter((u) => sharedNext.people.has(Number(u.id)));
    const label = who.length === users.length
      ? t('dashboard.familyEveryone')
      : familyNameList(who.map((u) => u.display_name));
    sharedRow = html`
      <div class="list-row family-member family-member--shared">
        <span class="list-row__lead family-widget-avatar family-widget-avatar--group" aria-hidden="true">
          <i data-lucide="users"></i>
        </span>
        <span class="list-row__main family-member__body">
          <span class="list-row__name family-member__name">${label}</span>
          <span class="list-row__meta family-member__status">${familyEventLabel(sharedNext, todayKey)}</span>
        </span>
      </div>`;
  }

  const rows = shown.map((u) => {
    const mine = agenda.byPerson.get(Number(u.id)) ?? { nextToday: null, hadToday: false, sharedToday: false, nextLater: null };
    const avail = availByUser.get(u.id) ?? null;
    const stateLabel = avail ? t(`dashboard.availState_${avail.state}`) : null;
    const parts = [];
    // Verfuegbarkeitsstatus voran (#1591): Label immer, Notiz danach wenn vorhanden.
    // Status verdraengt die abgeleitete Zeile (Termine, Schicht) - wer einen Status
    // gesetzt hat, will dass er das erste ist, was andere lesen.
    if (avail) {
      parts.push(avail.note ? `${stateLabel}: ${avail.note}` : stateLabel);
    } else {
      if (mine.nextToday) parts.push(familyEventLabel(mine.nextToday, todayKey));
      const myShift = scheduleEntriesToday.find((entry) => Number(entry.user_id) === Number(u.id) && entry.shift_type && !entry.cancelled);
      // A day of lessons reads as its word ("Schule"), not as the first subject.
      if (myShift) parts.push(myShift.source === 'plan' ? planBlockName(myShift) : shiftTypeLabel(myShift.shift_type));
    }
    const open = openByUser.get(u.id) ?? 0;
    if (open > 0) parts.push(t('dashboard.memberOpenTasks', { count: open }));

    // An freien Tagen erzählt die Zeile „als Nächstes dran" statt viermal
    // dasselbe „Heute frei" zu stapeln (Critique P5: die größte Karte des
    // Boards mit einem Bit Information). Erst wer auch im Ausblick nichts
    // hat, ist wirklich frei - und das darf dann leise dastehen.
    //
    // Davor zwei Zustaende, die „frei" sonst falsch benannt haette (#1449):
    // wer heute nur noch den gemeinsamen Termin oben vor sich hat, ist nicht
    // frei; und wer heute Termine HATTE und keiner mehr kommt, ist „fuer heute
    // durch" - nicht frei und nicht mit dem Termin von 06:30 beschriftet.
    let status: string;
    let free = false;
    if (parts.length) {
      status = parts.join(' · ');
    } else if (mine.sharedToday) {
      status = t('dashboard.familyOnlyShared');
    } else if (mine.hadToday) {
      status = t('dashboard.familyDoneToday');
      free = true;
    } else if (mine.nextLater) {
      status = familyEventLabel(mine.nextLater, todayKey);
    } else {
      status = t('dashboard.todayFree');
      free = true;
    }
    // MOBIL EINE AVATAR-REIHE (R19, Entscheidung Ulas 2026-10-16): dort steht
    // je Person nur das Gesicht mit der Zahl offener Aufgaben und der Vorname
    // (dashboard.css, `.family-member__face` / `__short`); Name und Satz
    // bleiben im Baum und sind der Name fuer Screenreader. Zahl und Vorname
    // sind Malerei (`aria-hidden`), der Satz sagt dasselbe.
    const firstName = String(u.display_name || '').trim().split(/\s+/)[0] || '';
    return html`
      <div class="list-row family-member" data-avail-set="${String(u.id)}">
        <span class="list-row__lead family-member__face">
          <span class="family-widget-avatar" style="background:${u.avatar_color || AVATAR_FALLBACK_COLOR};color:${getReadableTextColor(u.avatar_color || AVATAR_FALLBACK_COLOR)}"
                data-avail=${avail ? avail.state : nothing} data-avail-note=${avail ? avail.note || '' : nothing} data-avail-expires=${avail ? avail.expires_at || '' : nothing}>
            ${u.avatar_data ? lazyImage(u.avatar_data) : initials(u.display_name)}
            ${avail ? html`<span class="sr-only">${stateLabel}</span>` : nothing}
          </span>
          ${/* DIE MARKE NENNT IHRE EINHEIT (Critique R21, clarify): eine nackte
                "1" am Gesicht las sich wie eine Benachrichtigung. Das Zeichen der
                Aufgaben (wie in der Leiste) steht davor und sagt, was gezaehlt
                ist; Name und Satz im Baum sagen es Screenreadern. */ nothing}
          ${open > 0 ? html`<span class="family-member__count" aria-hidden="true"><i data-lucide="${MODULE_ICON.tasks}" class="family-member__count-icon"></i>${getNumberFormat().format(open)}</span>` : nothing}
        </span>
        <span class="family-member__short" aria-hidden="true">${firstName}</span>
        <span class="list-row__main family-member__body">
          <span class="list-row__name family-member__name">${u.display_name}</span>
          <span class="list-row__meta family-member__status${free ? ' family-member__status--free' : ''}">${status}</span>
        </span>
      </div>`;
  });
  const moreCount = users.length - Math.min(users.length, 6);

  // DIE BILANZ DES HAUSHALTSTAGES ALS FUSSZEILE.
  //
  // Die Karte beantwortet zeilenweise „wer ist heute dran" - aber nicht, wie der
  // Tag als Ganzes steht. Genau diese Summe fehlte, und genau dort sass in der
  // 1x2-Kachel der tote Raum: der Koerper endete nach der letzten Person, und
  // die restlichen ~170px trugen nichts. Die Fusszeile schliesst die Karte ab
  // (unten verankert, siehe dashboard.css) und sagt dabei etwas, das keine
  // einzelne Zeile sagen kann.
  //
  // Beide Zahlen sind serverseitig aggregiert und sichtbarkeitsgefiltert
  // (memberTodayTasks, tasksDoneToday) - aus den fuenf gerenderten Zeilen zu
  // summieren wuerde luegen, sobald der Haushalt groesser ist als das Limit.
  // Die Platzhalter heissen bewusst NICHT `count`: „offen" und „erledigt" sind
  // im Deutschen unveraenderliche Adjektive, es gibt also keine Singularform,
  // die eine `_one`-Variante tragen koennte.
  const openToday = [...openByUser.values()].reduce((sum, n) => sum + n, 0);
  const doneToday = Number(data?.tasksDoneToday) || 0;
  const footer = openToday + doneToday > 0
    ? t('dashboard.familyDayTally', { open: openToday, done: doneToday })
    : t('dashboard.familyDayCalm');

  // Breit stehen Zeilen (am Telefon die Gesichterreihe, R19): die gemeinsame
  // Zeile, eine je Mitglied, der Rest als Fussnote, darunter die Tagesbilanz.
  const familyRows = (sharedNext ? 1 : 0) + shown.length;
  const span = tileSpan(() => ({
    body: TILE_PARTS.familyPad + familyRows * TILE_GEOMETRY.row + (moreCount > 0 ? TILE_PARTS.familyMore : 0) + TILE_PARTS.familyFooter,
  }), size);
  return html`<div class="widget widget--family" ${span}>
    ${/* EIN WORT FUER DEN KOPF-LINK (Critique 2026-10-16): jede Kachel fuehrt
         mit „Alle" zu ihrer Seite, nur die Familie sagte „Verwalten" - fuer
         denselben Weg, die ganze Liste. */ nothing}
    ${widgetHeader('family', t('dashboard.familyTitle'), null, manageHref, null, 'contacts')}
    <div class="family-widget">
      <div class="widget__rows row-divided family-widget__list">
        ${sharedRow}
        ${rows}
        ${moreCount > 0 ? html`<div class="family-member family-member--more">${t('dashboard.shoppingMore', { count: moreCount })}</div>` : nothing}
      </div>
      <p class="family-widget__footer">${footer}</p>
    </div>
  </div>`;
}
