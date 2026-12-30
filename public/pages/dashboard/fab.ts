import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { findPageFab } from '/utils/fab.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { navModuleAccess } from '/permissions.ts';
import { isModuleDisabled } from '/shell/modules.ts';
import { navigate } from '/shell/navigation.ts';
import type { DashboardRefresh, DashboardUser } from './widgets.ts';

/** Was ein Anlegen-Blatt vom Aufrufer bekommt. */
interface OpenTargetHost {
  user?: DashboardUser | null;
  refresh?: DashboardRefresh | null;
  signal?: AbortSignal | null;
}

/** Die Optionen, mit denen ein Anlegen-Blatt geoeffnet wird. */
interface NewSheetOptions {
  user: DashboardUser | null;
  onChanged: DashboardRefresh;
  signal: AbortSignal | null;
}

export function onDesktopStage() {
  try {
    return Boolean(globalThis.window?.matchMedia?.(DESKTOP_STAGE_QUERY)?.matches);
  } catch {
    return false;
  }
}

export function renderNewPill() {
  const actions = FAB_ACTIONS();
  if (!actions.length) return nothing;
  const items = actions.map((a) => html`
          <button type="button" role="menuitem" class="popover-menu__item" data-new-route=${a.route}>
            <i data-lucide=${a.icon} class="icon-md" aria-hidden="true"></i>
            <span>${a.label}</span>
          </button>`);
  const label = t('dashboard.fabNew');
  return html`
        <div class="page-toolbar__actions dashboard-overview__new">
          <button type="button" class="page-fab btn btn--primary page-fab--docked popover-menu__trigger" id="fab-main"
                  data-dock-label=${label} data-action-label=${t('nav.quickActions')} title="${t('nav.quickActions')} (n)"
                  aria-keyshortcuts="n" aria-haspopup="menu" aria-expanded="false" popovertarget="dashboard-new-menu">
            <i data-lucide="plus" aria-hidden="true"></i><span class="toolbar-new-btn__label">${label}</span>
          </button>
          <div class="popover-menu" id="dashboard-new-menu" popover role="menu">${items}
          </div>
        </div>`;
}

/** Die Menuepunkte der Pille: dieselben Wege wie der Speed-Dial (openNewTarget). */
export function wireNewMenu(container: HTMLElement, signal: AbortSignal, host: OpenTargetHost = {}) {
  installPopoverMenus(container);
  container.addEventListener('click', async (event) => {
    const item = (event.target as Element).closest?.('[data-new-route]') as HTMLElement | null | undefined;
    if (!item) return;
    item.closest<HTMLElement>('[popover]')?.hidePopover?.();
    await openNewTarget(item.dataset.newRoute as string, { ...host, signal });
  }, { signal });
}

/**
 * DAS ANLEGEN-BLATT DES MODULS UEBER DER UEBERSICHT (DW, Ulas U2), wie das
 * Lesen seit R22 D3 (openTaskFromOverview, openEventFromOverview). Pille und
 * Speed-Dial wechselten ins Modul und klickten dort dessen FAB: die
 * Uebersicht war weg, und nach dem Speichern stand man in der Liste statt
 * dort, wo man angefangen hatte. Jetzt geht dasselbe Formular wie am FAB des
 * Moduls ueber ihr auf, und nach dem Speichern gleicht sie still ab
 * (`refresh` = refreshDashboardData, DW-P1-2): die neue Zeile steht in ihrer
 * Kachel, ohne Skelett und ohne Sprung.
 *
 * Nachgeladen beim Tipp, nicht mitgeladen: jedes Modul zieht sein Formular mit
 * sich, und dessen Gewicht gehoert nicht in den Start der Startseite
 * (test:startup-preload).
 *
 * EINKAUF BLEIBT DER WEG INS MODUL. Sein FAB oeffnet kein Formular, sondern
 * die Eingabezeile ueber der Liste, in die sie schreibt (shopping.js,
 * syncQuickAddDisclosure: "KEIN BOTTOM-SHEET"); ein Blatt dafuer gibt es nicht.
 */
export const NEW_SHEETS: Record<string, (opts: NewSheetOptions) => Promise<unknown>> = {
  '/tasks':    async (opts) => (await import('/pages/tasks/index.ts')).openNewTask(opts),
  '/calendar': async (opts) => (await import('/pages/calendar/index.ts')).openNewEvent(opts),
  '/notes':    async (opts) => (await import('/pages/notes/index.ts')).openNewNote(opts),
};

/**
 * DER ANLEGEN-KNOPF DER ZIELSEITE, ALS ID - fuer Einkauf, und fuer jedes
 * andere Ziel der Weg, wenn sein Blatt nicht laedt: ein Fehler soll das
 * Anlegen nicht verschliessen (wie openEventFromOverview). Bis DW-P1-1 stand
 * hier ein Selektor je Ziel, und `'#btn-new-task'` ueberlebte die Umbenennung
 * in `fab-new-task` (#1483): "+ Neu > Aufgabe" landete wortlos in der Liste.
 * Eine Id fuer `findPageFab()` statt eines Selektors - der FAB lebt nach
 * `adoptPageFab()` in der Shell-Layer, und dort sucht ihn nur diese eine
 * Stelle. Dass jede Id im Markup ihrer Zielseite steht, haelt
 * `test:dashboard-clarity`.
 */
export const FAB_NEW_BTN: Record<string, string> = {
  '/tasks':    'fab-new-task',
  '/calendar': 'fab-new-event',
  '/shopping': 'fab-new-item',
  '/notes':    'fab-new-note',
};

/**
 * Das Anlegen-Blatt eines Ziels oeffnen - der eine Weg fuer Pille und
 * Speed-Dial. Ueber der Uebersicht, wo das Modul eins hat (NEW_SHEETS), sonst
 * im Modul.
 *
 * DER FOKUS STEHT VORHER AUF "+ NEU". Das Blatt gibt ihn beim Schliessen an
 * das Element zurueck, das ihn beim Oeffnen hielt - das waere der Menuepunkt,
 * den Popover bzw. Speed-Dial gerade versteckt haben, und der Fokus fiele auf
 * das Dokument. Abbrechen fuehrt so an den Knopf zurueck, von dem man kam.
 * @param {string} route
 * @param {{ user?: object|null, refresh?: () => Promise<void>, signal?: AbortSignal|null }} [host]
 */
export async function openNewTarget(route: string, { user = null, refresh = null, signal = null }: OpenTargetHost = {}) {
  const sheet = NEW_SHEETS[route];
  if (sheet) {
    findPageFab('fab-main')?.focus({ preventScroll: true });
    try {
      await sheet({ user, onChanged: refresh ?? (() => {}), signal });
      return;
    } catch (err) {
      console.error('[Dashboard] Anlegen-Blatt konnte nicht geöffnet werden:', err);
    }
    // Wer die Uebersicht inzwischen verlassen hat, steht schon woanders: der
    // Weg ins Modul risse ihn von dort weg (Review p11). Das Blatt selbst
    // prueft dasselbe Signal, bevor es aufgeht.
    if (signal?.aborted) return;
  }
  await navigate(route);
  const id = FAB_NEW_BTN[route];
  if (id) findPageFab(id)?.click();
}

export function renderFab() {
  // Am Desktop steht Anlegen als Pille im Kopf (renderNewPill).
  if (onDesktopStage()) return nothing;
  const actions = FAB_ACTIONS();
  // Kein Eintrag, kein Knopf. Ein Speed-Dial, der sich auf eine leere Liste
  // oeffnet, waere die schlechtere Haelfte des Fehlers, den der Filter behebt.
  if (!actions.length) return nothing;
  const actionsHtml = actions.map((a) => html`
    <button type="button" class="fab-action" data-route=${a.route} tabindex="-1"
            aria-label=${a.label}>
      <span class="fab-action__label">${a.label}</span>
      <span class="fab-action__btn" aria-hidden="true">
        <i data-lucide=${a.icon} aria-hidden="true"></i>
      </span>
    </button>
  `);

  // Der Knopf ist ein `.page-fab` und die Gruppe eine `.page-fab-group`: nur so
  // hebt `adoptPageFab()` den Speed-Dial nach dem Rendern aus dem Scrollport in
  // die Shell-Layer (#634). Backdrop und Aktionsliste liegen deshalb IN der
  // Gruppe - sie sind beide `position: fixed`/`absolute` und müssen den Umzug
  // mitmachen, sonst bleibt die halbe Mechanik im Scroller zurück.
  return html`
    <div class="page-fab-group" id="fab-group">
      <div class="fab-backdrop" id="fab-backdrop"></div>
      <button type="button" class="page-fab" id="fab-main" aria-label=${t('nav.quickActions')} title="${t('nav.quickActions')} (n)" aria-keyshortcuts="n" aria-expanded="false">
        <i data-lucide="plus" aria-hidden="true"></i>
      </button>
      <div class="fab-actions" id="fab-actions" aria-hidden="true">
        ${actionsHtml}
      </div>
    </div>
  `;
}

/**
 * Speed-Dial verdrahten - dokumentweit gesucht, nicht im Seiten-Container.
 *
 * Der Router zieht die Gruppe direkt nach dem Rendern in die Shell-Layer
 * (adoptPageFab, #634). Ein `container.querySelector('#fab-main')` fände sie
 * danach still nicht mehr, und die Verdrahtung entfiele lautlos: der Knopf wäre
 * sichtbar und täte nichts - genau der Bug hinter #634. `findPageFab()` ist die
 * eine Stelle, an der der Ort steht.
 */
/**
 * Den Speed-Dial im Anpassen-Modus ausblenden (A7 P2-1). Ausgeblendet wird der
 * KNOPF, nicht die Gruppe: `.page-fab[hidden]` (layout.css) nimmt ihn aus der
 * Anzeige, und nur an `.page-fab:not([hidden])` haengen Kapselreserve und
 * `--fab-safe-zone` - eine versteckte Gruppe liesse beide stehen und die Seite
 * einen Nachlauf fuer einen Knopf freihalten, den es nicht gibt.
 */
export function setCustomizeFabHidden(hidden: boolean) {
  const fab = findPageFab('fab-main');
  if (!fab) return;
  fab.hidden = hidden;
}

export function initFab(signal: AbortSignal, host: OpenTargetHost = {}) {
  const fabMain     = findPageFab('fab-main');
  const fabGroup    = fabMain?.closest('.page-fab-group');
  const fabActions  = fabGroup?.querySelector('#fab-actions');
  const fabBackdrop = fabGroup?.querySelector('#fab-backdrop');
  if (!fabMain || !fabActions) return;

  let open = false;

  function toggleFab(force?: boolean) {
    open = force !== undefined ? force : !open;
    // Kein zweiter Zustandsträger neben `aria-expanded`: die Drehung zum X
    // hängt in dashboard.css direkt am Attribut.
    fabMain!.setAttribute('aria-expanded', String(open));
    fabActions!.classList.toggle('fab-actions--visible', open);
    fabActions!.setAttribute('aria-hidden', String(!open));
    fabBackdrop?.classList.toggle('fab-backdrop--visible', open);
    fabActions!.querySelectorAll<HTMLElement>('.fab-action').forEach((el) => {
      el.tabIndex = open ? 0 : -1;
    });
    if (window.lucide) window.lucide.createIcons({ el: fabGroup });
  }

  fabMain.addEventListener('click', (e) => {
    e.stopPropagation();
    // Der Kurzbefehl `n` klickt den Knopf auch, wenn er ausgeblendet ist
    // (triggerPageFab) - im Anpassen-Modus oeffnet er nichts.
    if (fabMain.hidden) return;
    toggleFab();
  });

  fabActions.querySelectorAll<HTMLElement>('[data-route]').forEach((el) => {
    const go = async () => {
      toggleFab(false);
      await openNewTarget(el.dataset.route as string, { ...host, signal });
    };
    el.addEventListener('click', go);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
    });
  });

  document.addEventListener('click', () => { if (open) toggleFab(false); }, { signal });

  // ESCAPE SCHLIESST DEN DIAL, und der Fokus geht zurueck an den Knopf.
  // Vorher schloss ihn nur ein Klick irgendwohin - wer ihn mit der Tastatur
  // geoeffnet hatte, konnte ihn ohne Maus nicht mehr zumachen und stand in
  // einer Liste von vier Zielen, die er nicht angesteuert hatte (WCAG 2.1.2).
  // Der Fokus muss mitgehen: `tabIndex = -1` nimmt den Aktionen beim Schliessen
  // die Fokussierbarkeit, ein Fokus darauf faellt sonst an den Body.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !open) return;
    toggleFab(false);
    fabMain.focus();
  }, { signal });
}


// --------------------------------------------------------
// FAB Speed-Dial
// --------------------------------------------------------

/**
 * Der Speed-Dial bietet nur an, was der Betrachter auch ANLEGEN darf.
 *
 * Die Liste stand bis #1208 ungefiltert da: wer Notizen auf `none` hatte, bekam
 * trotzdem „Notiz anlegen" angeboten und lief in ein 403. Aufgefallen ist es am
 * Wandtablett, wo ALLE vier Eintraege ins Leere fuehren - dessen Module stehen
 * samt und sonders auf `read`. Der Filter ist deshalb nicht am Display
 * aufgehaengt, sondern an der Frage, um die es geht: darf diese Route beschrieben
 * werden? Damit verschwindet derselbe tote Knopf auch fuer ein eingeschraenktes
 * Mitglied.
 *
 * `navModuleAccess` und nicht `moduleAccess`: die Schluessel hier sind
 * NAVIGATIONS-Routen, und die Zuordnung auf den Rechte-Schluessel steht in
 * permissions.js (`/shopping` haengt etwa am Kuechen-Modul). Eine eigene
 * Uebersetzung hier waere die zweite Tabelle dafuer.
 *
 * Das Recht allein reicht nicht: ein fuer den Haushalt abgeschaltetes Modul
 * bleibt beschreibbar (DECISIONS 11), der neue Eintrag waere aber nirgends zu
 * sehen.
 */
export const FAB_ACTIONS = () => [
  { route: '/tasks',    label: t('dashboard.fabTask'),     icon: 'check-square'   },
  { route: '/calendar', label: t('dashboard.fabCalendar'), icon: 'calendar-plus'  },
  { route: '/shopping', label: t('dashboard.fabShopping'), icon: 'shopping-cart'  },
  { route: '/notes',    label: t('dashboard.fabNote'),     icon: 'sticky-note'    },
].filter((a) => !isModuleDisabled(a.route.slice(1)) && navModuleAccess(a.route.slice(1)) === 'write');

/* AM DESKTOP IST ANLEGEN EINE ANGEDOCKTE PILLE (R14, A8 P3-2). Die Uebersicht
 * war der einzige schwebende FAB am Desktop - 48x48 unten rechts, nur
 * "Schnellaktionen" als Name -, waehrend jedes andere Modul "+ Nomen" im Kopf
 * traegt. Dieselbe Grenze wie das Andocken der Shell (shell/router/fab-dock.ts,
 * isDesktopViewport); dieselbe Form (`page-fab--docked`, schon so gerendert,
 * damit ein Neuaufbau des Kopfs nicht auf das Andocken warten muss), dasselbe
 * Menue als Popover. Der Kurzbefehl `n` klickt den `.page-fab` und oeffnet es. */
const DESKTOP_STAGE_QUERY = '(min-width: 1024px)';
