/**
 * Module: the lifecycle of a dialog as an AbortSignal (phase 4, R3)
 * Purpose: The signals of page, route, slot and open wish, and the contexts read from them.
 * Dependencies: ./state.ts.
 */
import { modal } from './state.ts';

/*
 * DER LEBENSZYKLUS EINES DIALOGS IST EIN AbortSignal (Phase 3, Plan E4).
 *
 * Ein asynchroner Ablauf muss wissen, ob der Bildschirm, auf dem er begann,
 * noch steht: der Dialog, die Seite, der Oeffnungswunsch. Bis Phase 3 hielt
 * das ein Token aus vier Vergleichen (Generation, `_openIntent`, Route,
 * Seitenwurzel), das jeder Aufrufer nach seinem `await` selbst befragte. Jetzt
 * ist jeder dieser Vergleiche ein ABBRUCHGRUND, und es gibt EINEN Mechanismus:
 *
 *   - `openModal()` gibt `content` und `onSave` ein Signal je Dialog
 *     (`{ signal }` als Argument): es faellt, wenn DIESER Dialog schliesst oder
 *     ein neuerer ihn verdraengt, und mit der Seite. Geparkt unter einer
 *     Rueckfrage lebt er weiter - sein Signal auch.
 *   - `beginModalOpen()` ist der Oeffnungswunsch eines Dialogs, der erst nach
 *     einer Antwort aufgeht: das Signal faellt bei einem neueren Wunsch, bei
 *     jedem Dialog, der inzwischen aufgeht, und mit der Seite.
 *   - `captureModalContext()`/`captureOpenContext()` tragen dasselbe als
 *     `ctx.signal`; `isModalContextCurrent(ctx)` ist `!ctx.signal.aborted`.
 *
 * DIE SEITE KOMMT VOM ROUTER (`bindModalsToPage`): er besitzt je Seitenaufbau
 * einen AbortController und bricht ihn beim Seitenwechsel ab (shell/router/render-page.ts,
 * #976). modal.js importiert den Router nicht (der importiert modal.js), er
 * reicht sein Signal herein. Was der Router NICHT meldet - eine Adresse per
 * `history.replaceState`, eine Seitenwurzel, die jemand anders abhaengt -,
 * stellt `isModalContextCurrent()` beim Lesen fest und macht daraus denselben
 * Abbruch: das Token-Verhalten der 22 uebrigen Aufrufer bleibt gleich.
 *
 * KEIN `AbortSignal.any()`: erst ab Safari 17.4, die Untergrenze ist 15.4
 * (vite.config.ts `build.target`). Verkettet wird von Hand wie in
 * utils/page-lifecycle.ts; `abort(reason)`/`signal.reason` gibt es ab 15.4.
 */

/** What closeModal({ context }) and isOwnModalOpen() need of a context: the node of the dialog. */
export interface OwnDialog { overlay?: Element | null }

/** Where an asynchronous flow began (captureModalContext). */
export interface ModalContext {
  overlay: Element | null;
  route: string;
  pageRoot: Element | null;
  signal: AbortSignal;
  _controller: AbortController;
}

/** Die Gruende, je einmal erzeugt (ein `abort()` ohne Grund baut je Aufruf eine Ausnahme samt Stapel, shell/router/scroll-ports.ts PAGE_LEFT). */
export const DIALOG_CLOSED = new DOMException('The dialog closed.', 'AbortError');

export const NEWER_DIALOG = new DOMException('Another dialog opened.', 'AbortError');

const NEWER_WISH = new DOMException('A newer dialog was asked for.', 'AbortError');

const ROUTE_CHANGED = new DOMException('The route changed.', 'AbortError');

const PAGE_DETACHED = new DOMException('The page was taken down.', 'AbortError');

/**
 * Laesst `controller` mit `signal` fallen. Der Zuhoerer haengt am Signal des
 * Controllers: faellt der zuerst, geht der Zuhoerer mit, und ein langlebiges
 * Seitensignal sammelt keine toten Zuhoerer.
 */
export function _follow(controller: AbortController, signal: AbortSignal | null | undefined): void {
  if (!signal || controller.signal.aborted) return;
  if (signal.aborted) {
    controller.abort(signal.reason);
    return;
  }
  signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true, signal: controller.signal });
}

/**
 * Beendet das Signal eines Dialogs (openModal); ein zweiter Aufruf ist ohne Wirkung.
 */
export function _abortDialog(overlay: Element | null | undefined, reason: DOMException): void {
  (overlay as { _dialogController?: AbortController } | null | undefined)?._dialogController?.abort(reason);
}

// Das Signal der Seite, auf der gerade gearbeitet wird (bindModalsToPage).
let _pageSignal: AbortSignal | null = null;

// Faellt bei jedem openModal(): der einzige Slot hat den Besitzer gewechselt.
// Ein asynchroner Ablauf erkennt damit, dass inzwischen ein anderer Dialog
// den Slot besessen hat - auch wenn der schon wieder zu ist und im DOM keine
// Spur mehr hinterlaesst.
let _slotController = new AbortController();

// Faellt bei jedem neueren Oeffnungswunsch (beginModalOpen/captureOpenContext).
let _wishController = new AbortController();

// Faellt, sobald eine Navigation beginnt (leaveModalRoute, router-navigate.js):
// vor dem neuen Eintrag in der History, also VOR dem Seitensignal, das erst
// nach dem Laden des Zielmoduls faellt. Ohne diesen Schritt oeffnete eine
// Antwort, die in dieser Luecke kommt, einen Dialog ueber der gehenden Seite.
let _routeController = new AbortController();

/**
 * Der Router reicht hier das Signal jedes Seitenaufbaus herein (shell/router/render-page.ts,
 * direkt nach dem neuen `_pageController`). Was danach beginnt, faellt mit
 * dieser Seite; `null` loest die Bindung (Sonden ohne Router).
 */
export function bindModalsToPage(signal: AbortSignal | null): void {
  _pageSignal = signal ?? null;
}

/** What ends a dialog from outside: its page and the route, in this order. */
export function pageSignals(): (AbortSignal | null)[] {
  return [_pageSignal, _routeController.signal];
}

/** The one slot changes hands (openModal): every context and wish taken before is stale. */
export function takeSlot(): void {
  _slotController.abort(NEWER_DIALOG);
  _slotController = new AbortController();
}

/**
 * Eine Navigation beginnt (router-navigate.js, nach dem Verlassen-Schutz und
 * dem History-Eintrag, auch bei Soft-Navigation und Zurueck): jeder Kontext,
 * jeder Oeffnungswunsch und jeder noch offene Dialog endet damit, wie es das
 * Token per Adressvergleich tat - nur ohne auf das Lesen zu warten.
 */
export function leaveModalRoute(): void {
  _routeController.abort(ROUTE_CHANGED);
  _routeController = new AbortController();
}

/** Ein Controller, der mit der Seite, der Route und einem Slotwechsel faellt - die Basis jedes Kontexts. */
function _contextController(): AbortController {
  const controller = new AbortController();
  _follow(controller, _slotController.signal);
  _follow(controller, _pageSignal);
  _follow(controller, _routeController.signal);
  return controller;
}

/**
 * Merkt den UI-Kontext, in dem ein asynchroner Modal-Ablauf gestartet wurde.
 * Neben dem Shared-Slot gehoert die konkrete Seiteninstanz dazu: Pfadvergleich
 * allein erkennt Navigation weg und wieder zurueck nicht, der alte Page-Wrapper
 * bleibt danach aber dauerhaft getrennt.
 */
export function captureModalContext(): ModalContext {
  return _context(_contextController());
}

function _context(controller: AbortController): ModalContext {
  return {
    // Der Dialog selbst, fuer closeModal({ context }): nur DIESEN darf ein
    // spaeter Ablauf schliessen (#1997).
    overlay: modal.overlay,
    route: `${window.location.pathname}${window.location.search}${window.location.hash}`,
    pageRoot: document.getElementById('main-content')?.firstElementChild ?? null,
    signal: controller.signal,
    _controller: controller,
  };
}

/**
 * Ob der Dialog, der bei captureModalContext() offen war, noch der offene ist -
 * derselbe Knoten, auch nach einer Rueckfrage, die ihn geparkt und
 * zurueckgegeben hat. Die Regel hinter closeModal({ context }) (#1997); eine
 * Seite fragt sie selbst nur fuer das, was AN DIESEM DIALOG haengt (etwa den
 * Fokus nach dem Schliessen zurueckzutragen).
 */
export function isOwnModalOpen(context: OwnDialog | null | undefined): boolean {
  // Schliessend zaehlt nicht als offen: modal.overlay zeigt bis _doClose()
  // noch auf den Knoten, waehrend er schon ausfaehrt - der Nutzer hat ihn
  // dann bewusst zugemacht, und nichts soll ihn danach neu aufbauen (Codex an #2021).
  return Boolean(context?.overlay) && context?.overlay === modal.overlay && modal.phase !== 'closing';
}

/**
 * Der Oeffnungswunsch eines Dialogs, der erst nach einer Antwort aufgeht
 * (#1997): ein Signal, das bei einem neueren Wunsch faellt. Tippt der Nutzer A
 * und dann B, bevor eine der Anfragen zurueck ist, gilt nur B - in welcher
 * Reihenfolge die Antworten auch kommen (Codex an #2132). Ebenso faellt es,
 * wenn inzwischen irgendein Dialog aufging, und mit der Seite. Das Signal
 * taugt auch fuer die Anfrage selbst (`api.get(path, { signal })`).
 */
export function beginModalOpen(): AbortSignal {
  return _nextWish().signal;
}

/** Ein neuer Wunsch: der vorige faellt, der neue folgt Slot und Seite. */
function _nextWish(): AbortController {
  _wishController.abort(NEWER_WISH);
  _wishController = new AbortController();
  const controller = _contextController();
  _follow(controller, _wishController.signal);
  return controller;
}

/**
 * Der Kontext fuer einen Dialog, der erst nach einer Antwort aufgeht (#1997):
 * wie captureModalContext(), dazu ein Platz in der Reihe der Oeffnungswuensche
 * (beginModalOpen). Ohne den Platz fingen zwei Wuensche dieselbe Generation,
 * die zuerst angekommene Antwort oeffnete, und der zuletzt gewaehlte Dialog
 * wurde verworfen (Codex an #2132).
 */
export function captureOpenContext(): ModalContext {
  return _context(_nextWish());
}

/**
 * Ob seit captureModalContext() weder Dialog noch Seiteninstanz wechselte:
 * `!ctx.signal.aborted`. Route und Seitenwurzel werden hier noch einmal
 * angesehen, fuer die Wechsel, die der Router nicht meldet - und dann ebenso
 * zum Abbruch.
 */
export function isModalContextCurrent(context: Partial<ModalContext> | null | undefined): boolean {
  if (!context?.signal) return false;
  if (!context.signal.aborted) {
    const route = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (context.route !== route) context._controller?.abort(ROUTE_CHANGED);
    else if (context.pageRoot && !context.pageRoot.isConnected) context._controller?.abort(PAGE_DETACHED);
  }
  return !context.signal.aborted;
}
