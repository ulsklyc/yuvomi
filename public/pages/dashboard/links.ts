import { errorSentence } from '/utils/friendly-error.ts';
import { openAvailabilityModal } from '/components/availability-modal.ts';
import { navigate } from '/shell/navigation.ts';
import { offerSealTravel } from '/utils/view-transition.ts';
import { showToast } from '/utils/toast-show.ts';
import { wireTodayMore, wireTodayOverdue } from './today/cockpit-model.ts';
import { wireTodayTimeline } from './today/timeline.ts';
import type { DashboardRefresh, DashboardUser } from './widgets.ts';

// --------------------------------------------------------
// Eine Aufgabe aus der Übersicht öffnen (#918)
// --------------------------------------------------------

/**
 * Dieselbe Leseansicht, die das Aufgabenmodul öffnet.
 *
 * Hier stand ein eigenes Kärtchen mit zwei Knöpfen: „Bearbeiten" schickte den
 * Nutzer ins Aufgabenmodul, „Erledigt" hakte ab. Alles andere, was an einer
 * Aufgabe hängt - Teilaufgaben, Kommentare, Dokumente, die abhakbaren Zeilen
 * in der Beschreibung, die Fälligkeit, die Zuweisung - war von hier aus nicht
 * zu sehen und nicht zu erreichen.
 *
 * Das wog schwerer, als die zwei fehlenden Knöpfe klingen: Die Übersicht ist
 * die Ansicht, in der die App im Alltag steht. Das Aufgabenmodul ist die, in
 * der Aufgaben angelegt und aufgeräumt werden. Die eine bot weniger an als die
 * andere, obwohl sie öfter offen ist.
 *
 * Das Modul wird nachgeladen statt mitgeladen: Es zieht das Aufgabenformular
 * mit sich, und dessen Gewicht gehört nicht in den Start der Startseite.
 *
 * `refresh` gleicht die Uebersicht still ab (refreshDashboardData, DW-P1-2):
 * der Nutzer bleibt, wo er war - kein Skelett, kein Sprung nach oben, und
 * keine Reise ins Aufgabenmodul. `user` reist mit,
 * weil an ihm haengt, wem seine eigenen Kommentare gehoeren und wer eine
 * gesperrte Aufgabe umschreiben darf.
 */
async function openTaskFromOverview(taskId: string, container: HTMLElement, refresh: DashboardRefresh | null, user: DashboardUser | null) {
  try {
    const { openTaskById } = await import('/pages/tasks/index.ts');
    await openTaskById(taskId, { user, container, onChanged: refresh as DashboardRefresh | undefined });
  } catch (err) {
    console.error('[Dashboard] Aufgabe konnte nicht geöffnet werden:', err);
    showToast(errorSentence(err, 'tasks.loadError'), 'danger');
  }
}

/** Ein Termin aus einer Kalender-Adresse: `id` und das Datum der Zeile, falls genannt. */
interface EventLink {
  id: string;
  date: string | null;
}

/** Was das Blatt gerade loescht: Termin, Serie und der Umfang (scheduleCalendarDeleteWithUndo). */
interface EventRemoval {
  eventId?: number | string | null;
  seriesId?: number | string | null;
  scope?: string;
  occurrenceDate?: string | null;
  recurrenceId?: string | null;
}

/**
 * Der Termin hinter einer Kalender-Adresse (`/calendar?open=<id>&date=..`) -
 * oder null. Heute-Blatt, Termin-Kachel und Countdown nennen ihren Termin so.
 */
export function eventLinkOf(route: string | undefined): EventLink | null {
  if (typeof route !== 'string' || !route.startsWith('/calendar?')) return null;
  const params = new URLSearchParams(route.slice('/calendar?'.length));
  const id = params.get('open');
  if (!id || !/^\d+$/.test(id)) return null;
  return { id, date: params.get('date') };
}

/**
 * Ob eine Zeile der Uebersicht zu einem Termin gehoert, den das Blatt gerade
 * loescht (R22-F). `scope` ist die Angabe des Kalenders
 * (scheduleCalendarDeleteWithUndo): ein Einzeltermin oder die ganze Serie
 * nimmt alle seine Zeilen mit, "nur dieser" den einen Tag, "dieser und
 * folgende" alle Tage ab dem Vorkommen.
 */
export function eventRowRemovedBy(link: EventLink | null, scope: EventRemoval | null) {
  if (!link || !scope) return false;
  const ids = [scope.eventId, scope.seriesId].filter((id) => id != null).map(String);
  if (!ids.includes(String(link.id))) return false;
  if (scope.scope === 'this') return !link.date || link.date === scope.occurrenceDate;
  if (scope.scope === 'following') {
    const from = String(scope.recurrenceId ?? '').slice(0, 10);
    return !link.date || !from || link.date >= from;
  }
  return true;
}

/**
 * DER TERMIN OEFFNET UEBER DER UEBERSICHT (Critique R22, D3), wie die
 * Aufgabe daneben (openTaskFromOverview): das Blatt des Kalenders, die
 * Uebersicht bleibt stehen. Seit R22-F wird dort auch bearbeitet und
 * geloescht: danach gleicht die Uebersicht still ab (`refresh`), und
 * waehrend der Rueckgaengig-Frist sind die Zeilen des Termins ausgeblendet.
 * Scheitert das Laden, fuehrt die Zeile wie bisher in den Kalender - ein
 * Fehler soll den Weg nicht verschliessen.
 */
async function openEventFromOverview(link: EventLink, anchor: HTMLElement, { container = null, refresh = null, user = null, signal = null }: { container?: HTMLElement | null; refresh?: DashboardRefresh | null; user?: DashboardUser | null; signal?: AbortSignal | null } = {}) {
  const onRemoving = (scope: EventRemoval, removing: boolean) => {
    container?.querySelectorAll<HTMLElement>('[data-route]').forEach((row) => {
      if (eventRowRemovedBy(eventLinkOf(row.dataset.route), scope)) row.hidden = removing;
    });
  };
  try {
    const { openEventById } = await import('/pages/calendar/index.ts');
    // `signal` ist die Lebenszeit der Uebersicht: so lange leiht das Blatt
    // calendar.css fuer sein Formular (Farbwahl, Erinnerungszeilen).
    await openEventById(link.id, { date: link.date, anchor, user, onChanged: refresh as (() => void | Promise<void>) | undefined, onRemoving, signal });
  } catch (err) {
    console.error('[Dashboard] Termin konnte nicht geöffnet werden:', err);
    const params = new URLSearchParams({ open: link.id });
    if (link.date) params.set('date', link.date);
    navigate(`/calendar?${params.toString()}`);
  }
}

/**
 * Fuehrt der Tipp aus einer Kachel in IHR Modul, reist ihr Siegel mit in den
 * Seitenkopf (#1803). Das Modul nennt der Ton des Siegels: eine Kachel, die
 * woandershin fuehrt (Countdown, Familie), wird dort nichts. Ein Objekt-Link
 * (`?open=`) oeffnet ein Blatt ueber der Seite und reist nicht.
 */
function offerTileSeal(el: HTMLElement, route: string) {
  const [path = '', query] = route.split('?');
  const slug = path.split('/')[1];
  if (!slug || new URLSearchParams(query).has('open')) return;
  const seal = el.closest('.metric-card--tile, .widget')
    ?.querySelector<HTMLElement>('.metric-card__tile-head > .module-seal, .widget__header .module-seal');
  if (seal?.getAttribute('style')?.includes(`var(--module-${slug},`)) offerSealTravel(seal, path);
}

// --------------------------------------------------------
// Navigations-Links verdrahten
// --------------------------------------------------------

export function wireLinks(container: HTMLElement, refresh: DashboardRefresh | null, { editing = false, user = null, signal = null }: { editing?: boolean; user?: DashboardUser | null; signal?: AbortSignal | null } = {}) {
  wireTodayMore(container);
  wireTodayOverdue(container);
  wireTodayTimeline(container);
  container.querySelectorAll<HTMLElement>('[data-route]').forEach((el) => {
    if (el.id === 'fab-main' || el.closest('#fab-actions')) return;
    if (editing && el.closest('.widget-wrapper--editing')) return;
    // Objekt-Deep-Link (Paket 2): die Cockpit-Aufgabenzeile nennt EIN Objekt,
    // also trifft der Klick auch dieses Objekt - die Leseansicht der Aufgabe
    // wie bei den Zeilen des Tasks-Widgets, statt den Nutzer in der
    // Aufgabenliste erneut suchen zu lassen (Critique P3).
    // Essen-Zeile bewusst ohne Sonderweg: /meals öffnet die aktuelle Woche und
    // scrollt den Heute-Slot selbst in den Blick (meals.js, day-header--today).
    if (!editing && el.dataset.objectKind === 'task' && el.dataset.objectId) {
      const show = () => openTaskFromOverview(el.dataset.objectId as string, container, refresh, user);
      el.addEventListener('click', show);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(); }
      });
      return;
    }
    // Ein Termin oeffnet sein Blatt ueber der Uebersicht (R22, D3); Cmd- und
    // Mittelklick auf einen Link behalten unten ihren neuen Tab.
    const eventLink = editing ? null : eventLinkOf(el.dataset.route);
    const go = eventLink
      ? () => openEventFromOverview(eventLink, el, { container, refresh, user, signal })
      : () => {
        offerTileSeal(el, el.dataset.route as string);
        navigate(el.dataset.route as string);
      };
    if (el.tagName === 'A') {
      el.addEventListener('click', (e) => {
        // DER BROWSER BEHÄLT SEINEN KLICK. Ein bedingungsloses
        // `preventDefault()` nimmt dem `<a href>` genau das wieder weg, wofür
        // der Widget-Kopf von `<button>` auf Link umgestellt wurde: Cmd- und
        // Mittelklick öffnen einen neuen Tab, Shift ein Fenster. Ohne diese
        // Zeile wäre der href ein Versprechen, das der Handler bricht.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        go();
      });
    } else {
      el.addEventListener('click', go);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
      });
    }
  });

  // Der Weg zur Pflege der Schnellzugriffe geht von der Kachel aus (#469): die
  // Reihe hat keine Seite, weil sie kein Modul ist. Im Anpassen-Modus nicht -
  // dort zieht man Kacheln, man bearbeitet ihren Inhalt nicht.
  if (!editing) {
    container.querySelectorAll<HTMLElement>('[data-quick-links-manage]').forEach((el) => {
      // Erst beim Tipp geladen (Critique R19): der Verwalter samt Sortierung
      // lag sonst in der Startkette jeder Uebersicht, geoeffnet wird er selten.
      el.addEventListener('click', async () => {
        const { openQuickLinksManager } = await import('/components/quick-links-manager.ts');
        openQuickLinksManager({ onChange: refresh as DashboardRefresh | undefined });
      });
    });
  }

  // Eigene Familien-Kachel-Zeile: Klick oeffnet den Status-Dialog (#1591).
  // Nur die Zeile der eingeloggten Person - die anderen sind nur lesbar.
  if (!editing && user) {
    // A user id is a number: it needs no CSS escaping inside the attribute selector.
    const ownId = Number(/** @type {{ id: number }} */ (user).id);
    const selfRow = container.querySelector<HTMLElement>(`[data-avail-set="${ownId}"]`);
    if (selfRow) {
      const availAvatar = selfRow.querySelector<HTMLElement>('.family-widget-avatar[data-avail]');
      const currentAvail = availAvatar ? {
        state: String(availAvatar.dataset.avail),
        note: availAvatar.dataset.availNote || null,
        expires_at: availAvatar.dataset.availExpires || undefined,
      } : null;
      selfRow.classList.add('family-member--own');
      selfRow.setAttribute('role', 'button');
      selfRow.setAttribute('tabindex', '0');
      selfRow.setAttribute('aria-haspopup', 'dialog');
      selfRow.addEventListener('click', () => openAvailabilityModal(ownId, currentAvail, refresh as DashboardRefresh | undefined));
      selfRow.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAvailabilityModal(ownId, currentAvail, refresh as DashboardRefresh | undefined); }
      });
    }
  }

  // Task-Items öffnen die Leseansicht statt zu navigieren (#918)
  if (editing) return;
  // Die Countdown-Zeile einer Aufgabe hängt an demselben Griff (#647): sie
  // nennt ein Objekt, also trifft der Klick dieses Objekt. Ein eigener Handler
  // daneben wäre ein zweiter Weg zur selben Handlung.
  container.querySelectorAll<HTMLElement>('.task-item[data-task-id], .countdown-item[data-task-id]').forEach((el) => {
    const show = () => openTaskFromOverview(el.dataset.taskId as string, container, refresh, user);
    el.addEventListener('click', show);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(); }
    });
  });
}
