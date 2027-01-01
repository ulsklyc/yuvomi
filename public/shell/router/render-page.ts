import { loadPageStyle } from './page-style.ts';
import { importPage } from './page-loader.ts';
import { unlessAborted } from '/utils/router-navigate.ts';
import { shellState, routerState, FAB_SEEN_KEY, FAB_SEEN_MAX, startHandoff } from './state.ts';
import { renderAppShell, updateNav, rebuildNavigation, renderError } from './ports.ts';
import { checkForUpdate } from './changelog.ts';
import { applyNavBadges } from '/utils/nav-badges.ts';
import { refreshModuleCountsUnlessPageProvides } from './nav-counts.ts';
import { pageMountTarget } from '/utils/page-mount.ts';
import { restoreScrollPorts, noteRestoringScroll } from '/utils/scroll-restore.ts';
import { holdFabAcrossSwap, clearPageFab, adoptPageFab, wirePageToolbars, markFabShortcut } from './fab-dock.ts';
import { consumeNewShortcut } from '/utils/fab.ts';
import { clearBulkPill } from '/utils/bulk-pill.ts';
import { dismissFilterPopovers } from '/utils/filter-sheet.ts';
import { moduleSectionOf } from './branding.ts';
import { endModuleFeedback } from '/utils/toast-show.ts';
import { accountDocument } from './account-document.ts';
import { PAGE_LEFT, navigationIdle, settleClosingOverlays } from './scroll-ports.ts';
import { bindModalsToPage } from '/components/modal/lifecycle.ts';
import { swapPage } from '/utils/view-transition.ts';
import { rememberVisitedPlace } from './search-results.ts';
import { navCatalog, disableFailedThirdPartyModule } from './nav-items.ts';
import { isUnreachableFailure, showPageUnreachable } from '/utils/session-unreachable.ts';
import { navigate } from '/shell/navigation.ts';
import { moduleApp } from '/shell/module-app.ts';
import { COMPOSITION_MODES } from '/utils/page-layout.ts';
import { navModuleAccess } from '/permissions.ts';
import { esc } from '/utils/html.ts';
import { t } from '/i18n.js';
import type { ShellRoute } from './routes.ts';
import type { PageContext, ThirdPartyModule } from './state.ts';

/** AbortController des laufenden Seitenaufbaus; abgebrochen, sobald die Route ersetzt wird (#976). */
let _pageController: AbortController | null = null;

/**
 * The page that stands ends without a next one (account-document.ts): its requests, and every
 * dialog it opened or still waits for.
 */
export function endPage() {
  _pageController?.abort(PAGE_LEFT);
}

/**
 * Lädt und rendert eine Seite dynamisch.
 * @param previousPath - Pfad vor der Navigation (null beim Kaltstart)
 * @param scrollTarget - Scrollstand der Zielseite (0 vorwärts, gemerkt bei popstate)
 * @param opts
 *   `onSwap` laeuft im Tausch selbst - die Navigation setzt dort ihre Pille,
 *   im selben Frame wie den neuen Inhalt (Critique R22, D1)
 */
export async function renderPage(route: ShellRoute, previousPath: string | null = null, scrollTarget = 0, { signal = null, onSwap = null }: { signal?: AbortSignal | null; onSwap?: (() => void) | null } = {}) {
  const app = document.getElementById('app')!;

  // Den Ladebildschirm (#app-loading) blendet hier bewusst nichts aus: er steht
  // in #app und faellt mit dessen erstem `replaceChildren` weg - der
  // App-Shell, der Auth-Seite oder dem Fehlerbildschirm. Bis dahin ueberbrueckt
  // er das Laden des Seitenmoduls. Das `hidden`, das hier stand, hat nie
  // gewirkt: `.app-loading { display: flex }` schlug es (#1340).

  try {
    const extension = Boolean(route.thirdPartyModule);
    const style = loadPageStyle(extension ? null : route.module, route.style, { extension });
    const loading = Promise.all([
      importPage(route.page),
      style.ready,
    ]);

    // UEBERHOLT (Critique R19, Nachlese 1b): waehrend Modul und Blatt luden,
    // hat jemand ein anderes Ziel angetippt. Dieses Modul rendert nichts mehr;
    // sein Blatt geht wieder, und das der stehenden Seite bleibt. Gewartet
    // wird nur bis zum Abbruch - ein langsames Modul haelt den neueren Tipp
    // nicht auf (Review #2049). Ebenso, wenn das Dokument inzwischen fuer ein
    // anderes Konto aufgegeben ist (account-document.ts).
    const loaded = await unlessAborted(loading, signal);
    if (!loaded || signal?.aborted || accountDocument.isLeft()) {
      style.abandon();
      return false;
    }
    const [module] = await loading;

    if (typeof module.render !== 'function') {
      throw new Error(`Seite ${route.page} exportiert keine render()-Funktion.`);
    }

    // Vollflächige Auth-Seiten (Login, Setup, Passwort-vergessen/-zurücksetzen)
    // rendern ohne App-Shell. Nach einem Logout kann noch eine Shell aus der
    // vorigen Sitzung im DOM stehen — sie muss entfernt werden, sonst bleibt die
    // Navigationsleiste neben dem Login-Formular sichtbar (#478).
    if (!route.requiresAuth) {
      if (document.querySelector('.nav-bottom')) {
        app.replaceChildren();
        shellState._navBuiltForUserId = null;
      }
    }
    // App-Shell einmalig aufbauen BEVOR render() aufgerufen wird -
    // main-content muss im DOM existieren damit document.getElementById()
    // in Seiten-Modulen funktioniert.
    else if (!document.querySelector('.nav-bottom') && routerState.currentUser) {
      renderAppShell(app);
      shellState._navBuiltForUserId = routerState.currentUser.id;
      // Das Ziel ist schon beim Kaltstart markiert, nicht erst nach dem Rendern
      // der Seite (Critique R19): auf /settings/personal/notifications stand
      // "Mehr" sonst ohne Aktivzustand, bis der langsamste Abschnitt fertig
      // war (gemessen 3,3 s). Bei einem Wechsel macht navigate() das schon vor
      // renderPage - beim Kaltstart gab es da noch keine Leiste.
      updateNav(routerState.currentPath);
      // Nebenläufig und still: der Hinweis darf das erste Rendern nicht aufhalten.
      checkForUpdate();
      /* Und die Zahlen an den Nav-Zielen (#868).
       *
       * ERST AUS DEM SPEICHER, dann nachziehen - aus demselben Grund wie beim
       * Mehr-Blatt: `refreshModuleCounts()` kehrt innerhalb seiner TTL sofort
       * zurueck, ohne zu zeichnen. Die Shell wird aber auch INNERHALB dieser
       * Minute neu gebaut - `/reset-password`, `/forgot-password` und `/join`
       * sind ohne Auth erreichbar und raeumen sie ab, auch wenn man angemeldet
       * ist. Ohne diese Zeile kaeme die Navigation danach ohne Badges zurueck:
       * der gemeldete Fehler, nur ueber einen schmaleren Weg.
       *
       * Das Nachziehen bleibt still: ohne Antwort bleibt die Navigation ohne
       * Badges - das war bis hierher der Normalfall. */
      applyNavBadges();
      refreshModuleCountsUnlessPageProvides(route.path);
    } else if (routerState.currentUser && shellState._navBuiltForUserId !== routerState.currentUser.id) {
      // Shell besteht bereits, aber der Nutzer hat gewechselt → Nav mit den
      // Modul-Rechten des aktuellen Nutzers neu aufbauen (#467).
      rebuildNavigation();
      shellState._navBuiltForUserId = routerState.currentUser.id;
      // Die Zahlen gehoeren dem Mitglied, nicht dem Geraet: `forgetSessionState`
      // hat sie geleert, hier kommen die des neuen Mitglieds (#868).
      applyNavBadges();
      refreshModuleCountsUnlessPageProvides(route.path);
    }

    // Eine Seite ohne Anmeldung haengt an der App-Wurzel, nie im `main` ihrer
    // Vorgaengerin (utils/page-mount.ts).
    const content = pageMountTarget(route, app);

    // Seitenwechsel (Critique 2026-09-26, P2-1): der Tausch laeuft als View
    // Transition, wo der Browser sie kann - alter Inhalt blendet in den neuen,
    // Navigation, Kopf und Kuechen-Leiste stehen (utils/view-transition.ts).
    // Beim Kaltstart gibt es nichts zu ueberblenden.
    const shouldAnimate = Boolean(previousPath);

    // Marke "Wechsel laeuft" auf <html>; sie faellt mit dem Ende der Transition.
    if (shouldAnimate) document.documentElement.classList.add('navigating');

    let pageWrapper: HTMLElement | null = null;
    let renderPromise: unknown = null;
    // Die inneren Ports des Rueckwegs (D2): genommen, nicht gelesen - eine
    // weiche Navigation danach soll sie nicht erben. Gesetzt werden sie wie
    // `scrollTarget` nach dem Render, und ein Port, dessen Zeilen erst danach
    // kommen, wird nachgezogen (utils/scroll-restore.ts).
    const portTargets = shellState._pendingPortTargets;
    shellState._pendingPortTargets = null;
    let stopPortRestore: (() => void) | null = null;
    const restorePorts = () => {
      if (!portTargets || signal?.aborted) return;
      stopPortRestore?.();
      stopPortRestore = restoreScrollPorts(content, portTargets, { signal: _pageController?.signal ?? signal });
    };
    // Der SYNCHRONE Teil des Wechsels: Inhalt tauschen, Scrollport zuruecksetzen,
    // alte Seite abbauen, render() starten. Er ist der Update-Callback der View
    // Transition - der Browser haelt bis zu seinem Ende das alte Bild, es gibt
    // also keinen leeren Frame mehr dazwischen. Die Daten wartet er NICHT ab:
    // das Bild stuende sonst fuer die Dauer eines Abrufs.
    const swap = () => {
      // ZUERST festhalten, ob die alte Seite einen FAB hatte - schwebend in der
      // Ebene oder (Desktop) angedockt in ihrem Kopf, der mit dem Inhalt gleich
      // faellt: der naechste poppt dann nicht neu herein, und die Kapsel haelt
      // seine Reserve (holdFabAcrossSwap).
      holdFabAcrossSwap();
      // Alter Inhalt ist jetzt weg - altes Stylesheet kann entfernt werden
      pageWrapper = document.createElement('div');
      pageWrapper.className = 'page-transition';
      // Sofort sichtbar: das neue Bild der View Transition wird gleich nach
      // diesem Callback aufgenommen und darf nicht bei 0 stehen. Die Blende
      // des Rueckfalls ist eine Animation und schlaegt den Inline-Wert.
      pageWrapper.style.opacity = '1';
      // DIE ALTE SEITE GEHT GANZ (R20, Re-Critique 2026-10-17 a6 P3). Jedes
      // Modul haelt seine Wurzel in einer Modulvariablen (`_container`) - und
      // mit ihr den ganzen letzten Baum: nach Aufgaben mit 200 Eintraegen hielt
      // die Uebersicht 37.356 statt 2.054 Knoten, der Heap wuchs von 4,6 auf
      // 9,7 MB. Das alte Bild hat die View Transition schon; die Kinder der
      // alten Huelle werden hier geleert, gehalten bleibt nur die leere Huelle.
      // Was ein Modul ueber den Wechsel retten will (die Kuechen-Leiste), haelt
      // es selbst und setzt es im neuen render() wieder ein.
      const oldPages = [...content.children];
      content.replaceChildren(pageWrapper);
      // Scrollport auf Anfang, solange er leer ist. `content` IST der Scrollport
      // (#main-content == .app-content) und überlebt die Navigation; ohne diese
      // Zeile öffnet die Zielseite auf dem Scrollstand der Vorseite.
      //
      // HIER, NICHT NACH DEM RENDER: Module scrollen beim Aufbau selbst - die
      // Tagesansicht des Kalenders zur aktuellen Stunde, der Essensplan zum
      // heutigen Tag. Ein Reset danach würde genau das wieder einkassieren. Die
      // Wiederherstellung bei popstate darf und soll das dagegen überschreiben,
      // sie steht deshalb unten hinter dem await.
      content.scrollTop = 0;
      for (const old of oldPages) old.replaceChildren();
      // Der FAB der alten Seite lebt in der Shell und fiele sonst nicht mit ihrem
      // Inhalt weg - er bliebe über der neuen Seite stehen, bis diese adoptiert.
      // Hier und nicht eine Zeile höher: der Scroll-Reset gehört unmittelbar an
      // den Inhaltstausch (Guard in test-mobile-scroll-layout.js).
      clearPageFab();
      // Dieselbe Begründung, dieselbe Schicht: die Sammelaktions-Pille gehört zur
      // Teilmenge EINER Liste und darf nicht über der nächsten Seite stehen
      // bleiben. Sie hat kein Gegenstück zu adoptPageFab() - wer sie braucht,
      // setzt sie beim Rendern.
      clearBulkPill();
      // Und die Filter-Popover (Aufgaben, Kalender): sie haengen an
      // `document.body` und schliessen nur per Light-Dismiss von selbst.
      dismissFilterPopovers();
      // DIE RUECKMELDUNG ENDET MIT IHREM MODUL (Critique R22, D18): der Toast
      // "Aufgabe erledigt - Rueckgaengig" wanderte in den Einkauf mit (a2,
      // Casey). Ihre Handlung gilt (utils/toast-show.ts); zwischen den Reitern
      // der Kueche bleibt sie - die Kueche ist EIN Modul der Navigation. Seit
      // R24 (G0-Shell-P1-2) auch die, die erst NACH dem Wechsel kaeme: der
      // Wechsel macht jede vorher genommene Modul-Marke alt (feedbackScope).
      if (moduleSectionOf(previousPath) !== moduleSectionOf(route.path)) endModuleFeedback();
      style.cleanup();
      // Lebenszyklus-Vertrag (#976): der Router besitzt EIN AbortController je
      // Seitenaufbau und bricht ihn hier ab, wo die Route ersetzt wird. Die
      // Seite bekommt das Signal als `context.signal` und haengt Timer und
      // Listener daran (Bruecke: utils/page-lifecycle.ts). Bis dahin gab es
      // keinen Teardown fuer Seiten - das Dashboard brach seinen Controller nur
      // zu Beginn des NAECHSTEN eigenen render() ab, also nie beim Verlassen:
      // Uhr, stiller Refresh, Wetter- und Wandtimer liefen gegen einen
      // abgehaengten Container weiter und starteten Anfragen hinter der
      // naechsten Seite.
      _pageController?.abort(PAGE_LEFT);
      _pageController = new AbortController();
      // Und die Dialoge: was ab jetzt einen Dialog erwartet (Oeffnungswunsch,
      // Kontext, offener Dialog), faellt mit DIESER Seite (modal.js, E4).
      bindModalsToPage(_pageController.signal);

      // DIE NAVIGATION ZEIGT DEN ORT IM FRAME SEINES INHALTS (Critique R22, D1):
      // Pille, Aktivzustand und Statusleiste wechseln hier, im Update-Callback
      // der View Transition, und erscheinen mit dem neuen Bild.
      onSwap?.();

      // Teardown abgeschlossen: ein evtl. gemerktes Soft-Update-Ziel ist jetzt
      // ungültig, bis das neue Modul erfolgreich gerendert hat.
      routerState._renderedModule = null;
      routerState._renderedModuleName = null;

      // render() synchron starten: Der synchrone Teil (Grundgerüst + Lade-Skeleton)
      // ist danach bereits im DOM. Den Wrapper SOFORT einblenden - so wird das
      // Skeleton während des Daten-await des Moduls sichtbar (statt leerer Fläche;
      // der Wrapper war zuvor bis zur vollständigen Auflösung von render() opak-0,
      // wodurch jedes vor dem Daten-await geseedete Skeleton beim Erstladen nie
      // erschien). Der Rest von render() (Daten + Verdrahtung) wird danach abgewartet.
      //
      // Ein Erweiterungsmodul rendert nicht in den nackten Wrapper, sondern in
      // die Seitenwurzel seines im Manifest erklaerten Modus (`page.composition`,
      // `page.width`; docs/PAGE-COMPOSITION.md). Angewandt wird die Erklaerung
      // HIER, sonst waere sie ein Feld ohne Wirkung: der Server prueft sie, die
      // Admin-Liste zeigt sie, und die Seite saehe trotzdem aus wie ohne.
      const target = route.thirdPartyModule
        ? mountExtensionPage(pageWrapper, route.thirdPartyModule)
        : pageWrapper;
      const context: PageContext = route.thirdPartyModule
        ? { user: routerState.currentUser, page: { ...route.thirdPartyModule.page }, signal: _pageController.signal }
        : { user: routerState.currentUser, signal: _pageController.signal };
      if (route.thirdPartyModule) context.app = moduleApp();
      // Ein Rueckweg mit gemerktem Stand: lange Listen zeichnen dann ganz
      // statt in Happen (utils/row-fill.ts) - die Zeilen ueber dem Ziel
      // brauchen ihre echte Hoehe. Der synchrone Teil von render() liest es,
      // der Rest nach seinem Daten-await; zurueck nimmt es das Setzen unten.
      noteRestoringScroll(scrollTarget > 0 || Boolean(portTargets));
      renderPromise = module.render(target, context);

      // Schon jetzt umziehen, nicht erst nach den Daten: die meisten Seiten legen
      // ihren FAB im synchronen Teil an, und er soll gar nicht erst im Scrollport
      // erscheinen. Der zweite Aufruf unten holt die Nachzügler.
      adoptPageFab();
      wirePageToolbars();

      // DAS NEUE BILD WARTET AUF DEN INHALT (Critique R21, D1): swapPage haelt
      // das alte Bild, bis dieser Render steht - hoechstens FIRST_RENDER_WAIT_MS
      // (utils/view-transition.ts). Was zum fertigen ersten Bild gehoert, kommt
      // deshalb hier schon dazu: der gemerkte Scrollstand des Rueckwegs (sonst
      // zeigte das neue Bild den Seitenanfang und sprang danach) und ein FAB,
      // den die Seite erst mit ihren Daten anlegt. Beides ist idempotent; der
      // Router wiederholt es unten fuer eine Seite, die die Frist verpasst.
      // Ein Fehler der Seite gehoert dem `await` unten, nicht diesem Zweig.
      return Promise.resolve(renderPromise).then(() => {
        noteRestoringScroll(false);
        if (signal?.aborted) return;
        if (scrollTarget > 0) content.scrollTop = scrollTarget;
        restorePorts();
        adoptPageFab();
      }, () => { noteRestoringScroll(false); });
    };

    // Wird die Navigation erst NACH dem Tausch ueberholt, verliert die neue
    // Seite ihr Signal: sie bricht ihr Laden ab, statt die naechste aufzuhalten.
    signal?.addEventListener('abort', () => _pageController?.abort(PAGE_LEFT), { once: true });
    const { transition, finished } = await swapPage(swap, {
      content,
      from: previousPath,
      animate: shouldAnimate,
      // Ein Tipp, der die Blende abbrach, wird nachgereicht (R19) - aber erst,
      // wenn diese Navigation durch ist: navigate() verwirft jeden Aufruf,
      // solange `isNavigating` steht.
      whenSettled: navigationIdle,
      settle: settleClosingOverlays,
      // Zwischen zwei Kuechen-Reitern schneidet der Wechsel wie ueberall
      // (R22, D1) - der eigene Typ `kitchen` (R21, D11: nur der Koerper blendet)
      // ist darin aufgegangen.
    });

    // DER WECHSEL SCHNEIDET (Critique R22, D1): mit View Transition haelt der
    // Browser nur das alte Bild bis zum ersten Render; ohne sie (keine API,
    // verdeckter Tab) steht die neue Seite sofort - keine Blende, auch nicht
    // als Rueckfall.
    if (transition) {
      // Die Transition haelt das Bild bis zu ihrem Ende; erst dann darf das
      // Glas im Inhalt zurueck.
      finished.then(() => document.documentElement.classList.remove('navigating'));
    } else {
      document.documentElement.classList.remove('navigating');
    }

    // UEBERHOLT NACH DEM TAUSCH (Review #2049): der Rest von render() laedt
    // Daten, und nicht jede Seite haengt ihren ersten Abruf an das Signal. Das
    // Warten endet deshalb mit dem Abbruch, sonst hielte ein haengender Abruf
    // den neueren Tipp auf. Die Seite steht schon (Eintrag bleibt, `true`);
    // fertiggestellt wird sie nicht mehr - kein Scroll-Restore, keine
    // Soft-Update-Freigabe, kein FAB, keine Ansage. Die naechste Navigation
    // tauscht sie aus.
    if (!(await unlessAborted(renderPromise, signal))) return true;

    // Browser-Zurück/-Vor: gemerkten Stand wiederherstellen, jetzt wo der Inhalt
    // seine volle Höhe hat. Best effort - ist die Seite kürzer als beim Verlassen
    // (gefilterte Liste, gelöschter Eintrag), klemmt der Browser auf sein Maximum.
    if (scrollTarget > 0) content.scrollTop = scrollTarget;
    restorePorts();

    // Ab hier kann das Modul Soft-Navigationen bedienen (sofern es update() bietet).
    routerState._renderedModule = module;
    routerState._renderedModuleName = route.module;
    rememberVisitedPlace(route);

    wirePageToolbars();

    // FAB Long Loop: Einstiegsanimation nach FAB_SEEN_MAX Views pro Modul deaktivieren
    const pageFab = adoptPageFab();
    if (pageFab) {
      // Shortcut-Discoverability (Audit P3): der 'n'-Chord öffnet den FAB — als
      // Tooltip-Titel + aria-keyshortcuts sichtbar bzw. vorlesbar machen.
      markFabShortcut(pageFab);

      const fabKey = FAB_SEEN_KEY(route.module!);
      let fabCount = parseInt(localStorage.getItem(fabKey) ?? '0', 10);
      if (fabCount < FAB_SEEN_MAX) {
        fabCount++;
        localStorage.setItem(fabKey, String(fabCount));
      }
      document.documentElement.classList.toggle('fab-anim-done', fabCount >= FAB_SEEN_MAX);
    }

    // Read-only-Modus (#467): Bei „Nur lesen"-Modulen die Anlege-Affordance (FAB)
    // ausblenden und einen erklärenden Hinweis einblenden — sonst führt jeder
    // Anlege-/Speicherversuch nur in einen 403. Die verbindliche Sperre bleibt
    // serverseitig; dies ist die ehrliche UI-Entsprechung.
    applyModuleReadonly(route.module!, pageWrapper);

    // `?new` (App-Shortcut des Manifests, #3009): NACH dem Readonly-Flag oben -
    // triggerPageFab() darin liest `data-module-readonly` auf <html>, das erst
    // applyModuleReadonly() fuer DIESE Seite gesetzt hat.
    consumeNewShortcut();

    // Route-Announcer: Screenreader über Seitenwechsel informieren (gezielt, nicht gesamter Inhalt)
    const announcer = document.getElementById('route-announcer');
    if (announcer) {
      const pageLabel = navCatalog().find((n) => n.path === route.path)?.label ?? route.path;
      announcer.textContent = '';
      setTimeout(() => { announcer.textContent = pageLabel; }, 50);
    }

  } catch (err) {
    document.documentElement.classList.remove('navigating');
    console.error('[Router] Seiten-Render-Fehler:', err);
    if (route.thirdPartyModule?.id) {
      await disableFailedThirdPartyModule(route.thirdPartyModule.id);
    }
    // Fehler NUR in den Inhaltsbereich rendern. #app enthält auch die App-Shell
    // (Sidebar, Bottom-Nav, Suche); ein replaceChildren() darauf löscht die
    // gesamte Navigation und die Fehlerkarte dehnt sich über die Nav-Spalte -
    // die Seite ist dann nur noch per Reload verlassbar. Erst wenn noch keine
    // Shell steht (Auth-Seiten, früher Fehler), ist #app der richtige Ort.
    const errorHost = document.getElementById('main-content') ?? app;
    // OHNE NETZ KEIN ABSTURZ (Re-Critique 2026-10-17): ein Seitenwechsel
    // offline zeigte "Etwas ist schiefgelaufen" samt Stack. Ein Netzfehler
    // bekommt den Zustand der Sitzungsseite und zeichnet sich bei `online`
    // selbst neu; nur ein Fehler im Code der Seite bleibt der Fehlerbildschirm.
    if (!route.thirdPartyModule && isUnreachableFailure(err)) {
      const retryPath = `${location.pathname}${location.search}${location.hash}`;
      showPageUnreachable(errorHost, err, () => navigate(retryPath, false));
    } else {
      renderError(errorHost, err, {
        page: navCatalog().find((n) => n.path === route.path)?.label ?? null,
        home: route.path !== '/',
      });
    }
  } finally {
    // Die Uebergabe gilt der Seite, die DIESER Start zeichnet (utils/start-handoff.ts).
    startHandoff.expirePage();
  }
}

// Read-only-Modus für ein Modul anwenden (#467): FAB via <html data-module-readonly>
// ausblenden (CSS) und einen erklärenden Banner oben in die Seite einfügen.
// navModuleAccess liefert 'write' für nicht-gateable Module (Dashboard, Settings,
// Third-Party), sodass diese nie fälschlich als read-only markiert werden.
/**
 * Die Seitenwurzel eines Erweiterungsmoduls: `.app-page` im erklaerten Modus,
 * mit `--page-measure` gesetzt und `page.width` als Verfeinerung daran
 * (layout.css). Das Modul bekommt DIESE Wurzel als `container` und baut darin
 * Kopf und Koerper mit den Helfern aus /utils/page-layout.ts - Geometrie
 * gehoert dem Kern, nicht dem Modul.
 *
 * Der Modus ist serverseitig normalisiert (services/modules.js); der Rueckfall
 * hier faengt nur einen manipulierten oder veralteten Listeneintrag ab.
 */
function mountExtensionPage(wrapper: HTMLElement, thirdPartyModule: ThirdPartyModule) {
  const page = thirdPartyModule?.page || {};
  const mode = page.composition && COMPOSITION_MODES.includes(page.composition) ? page.composition : 'reading';
  const root = document.createElement('div');
  root.className = `app-page app-page--${mode} extension-page`;
  root.dataset.composition = mode;
  if (page.width) root.dataset.pageWidth = String(page.width);
  wrapper.appendChild(root);
  return root;
}

/**
 * Die Module, in denen ein Wandtablett trotz `read` etwas TUN kann (#1209):
 * eine Aufgabe abhaken und eine Einloesung beantragen.
 *
 * DIE WAHRHEIT STEHT AUF DEM SERVER (`DISPLAY_WRITE_ROUTES` in
 * server/display-scopes.js), und diese Liste hier ist bewusst KEINE zweite
 * davon - sie steuert nichts als einen Hinweistext. Liefe sie auseinander,
 * waere die Folge ein ueberfluessiges oder ein fehlendes Band, nie ein Recht
 * mehr oder weniger. Deshalb kostet sie auch keinen zusaetzlichen Aufruf: ein
 * Feld in `/auth/me` waere der genauere Weg und fuer diesen Nutzen zu teuer.
 */
const DISPLAY_ACTING_MODULES = ['tasks', 'rewards'];

function applyModuleReadonly(moduleName: string, pageWrapper: HTMLElement | null) {
  const readOnly = navModuleAccess(moduleName) === 'read';
  // DAS BAND WIDERSPRAECHE SONST DEM KNOPF DARUNTER. Ein Tablett traegt auf
  // Aufgaben und Belohnungen `read`, und das stimmt fuer alles ausser den zwei
  // Handlungen, die es hat - „Aenderungen sind nicht moeglich" liest sich davor
  // wie ein Fehler des Geraets, waehrend die Zeile darunter sich abhaken laesst
  // (im Browser gemessen). Ein widerspruechlicher Hinweis ist schlechter als
  // keiner; das Band bleibt ueberall sonst, auch am Display.
  if (readOnly && routerState.currentUser?.access_scope === 'display'
    && DISPLAY_ACTING_MODULES.includes(moduleName)) {
    document.documentElement.toggleAttribute('data-module-readonly', true);
    return;
  }
  document.documentElement.toggleAttribute('data-module-readonly', readOnly);
  if (!readOnly || !pageWrapper || pageWrapper.querySelector('.module-readonly-banner')) return;
  const banner = document.createElement('div');
  banner.className = 'module-readonly-banner';
  banner.setAttribute('role', 'status');
  banner.insertAdjacentHTML(
    'afterbegin',
    `<i data-lucide="eye" aria-hidden="true"></i><span>${esc(t('settings.permReadOnlyBanner'))}</span>`,
  );
  pageWrapper.insertBefore(banner, pageWrapper.firstChild);
  window.lucide?.createIcons({ el: banner });
}
