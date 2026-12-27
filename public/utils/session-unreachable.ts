/**
 * Modul: Sitzung nicht pruefbar
 * Zweck: Der Fehlerzustand der Shell, wenn `/auth/me` beim Start NICHT mit
 *        "nicht angemeldet" (401) antwortet, sondern gar nicht oder mit einer
 *        Bremse (429), einem Serverfehler (5xx) oder ohne Netz.
 * Abhaengigkeiten: i18n.js, utils/empty-state.ts, utils/friendly-error.ts
 *
 * Bis hierher fuehrte JEDER Fehler der Sitzungspruefung zur Anmeldung
 * (Critique R19, 2026-10-16): ein Neustart des NAS, ein haengender Proxy oder
 * das Abruflimit, das sich hinter einem Proxy alle Geraete teilen, zeigte der
 * Familie das Anmeldeformular - mit gueltigen Cookies. Wer sich dann anmeldete,
 * lief obendrein in die Bremse der Anmeldung (5/min). Nur ein 401 sagt
 * "nicht angemeldet"; alles andere sagt "gerade nicht pruefbar", und dafuer
 * gibt es diesen Zustand: ein Satz zur Ursache, "Erneut versuchen" und ein
 * automatischer Versuch mit wachsendem Abstand, der `Retry-After` achtet.
 *
 * Die Entscheidung 401 oder nicht faellt in navigate() (utils/router-navigate.ts);
 * dieses Modul zeichnet nur und plant den naechsten Versuch.
 */
import { t } from '/i18n.js';
import { emptyStateEl } from '/utils/empty-state.ts';
import { isServiceWorkerOffline, loadErrorSentence } from '/utils/friendly-error.ts';

type UnreachableErrorInfo = {
  status?: number | string | null;
  response?: { status?: number | string | null } | null;
  retryAfter?: string | number | null;
  name?: string;
  message?: string;
};

type OnlineNav = { onLine?: boolean };

type TimerHandle = ReturnType<typeof setTimeout> | number;

type SessionWindow = {
  navigator?: OnlineNav | null;
  lucide?: { createIcons(options?: { el?: Element | null }): void } | null;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
};

type UnreachableContainer = {
  replaceChildren(...nodes: Array<Node | string>): void;
};

type SessionUnreachableEnv = {
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => TimerHandle;
  clearTimer?: (id: TimerHandle) => void;
  win?: SessionWindow;
};

type PageUnreachableEnv = {
  win?: SessionWindow;
  nav?: OnlineNav | null | undefined;
};

type SessionUnreachableEpisode = {
  attempt: number;
  box: HTMLElement;
  container: UnreachableContainer;
  win: SessionWindow;
  clearTimer: (id: TimerHandle) => void;
  timer: TimerHandle | null;
  running?: boolean;
  onOnline: () => void;
  runRetry: () => void;
};

type PageEpisode = { onOnline: () => void };

/**
 * Wartezeit vor dem naechsten automatischen Versuch, in Millisekunden.
 *
 * Exponentiell ab 2 s bis 30 s (2, 4, 8, 16, 30, 30 ...). Nennt der Server mit
 * `Retry-After` eine laengere Pause - Sekunden oder ein HTTP-Datum -, gilt
 * seine: ein Versuch VOR dieser Zeit traefe nur wieder die Bremse. Gekappt bei
 * 10 Minuten, damit ein verirrter Kopf die Seite nicht fuer Stunden einfriert;
 * der Knopf "Erneut versuchen" bleibt ohnehin jederzeit.
 *
 * @param attempt - 0 fuer den ersten Wiederholversuch
 * @param retryAfter - Kopf `Retry-After`
 * @param now - Date.now() des Aufrufers (fuer ein HTTP-Datum)
 * @returns
 */
export function sessionRetryDelay(attempt: number, retryAfter: string | number | null | undefined, now: number): number {
  const step = Math.max(0, Math.floor(Number(attempt)) || 0);
  const backoff = Math.min(30_000, 2000 * 2 ** Math.min(step, 10));
  let asked = 0;
  if (retryAfter != null && retryAfter !== '') {
    const text = String(retryAfter).trim();
    if (/^\d+$/.test(text)) {
      asked = Number(text) * 1000;
    } else {
      const at = Date.parse(text);
      if (Number.isFinite(at)) asked = at - now;
    }
  }
  return Math.min(600_000, Math.max(backoff, asked));
}

/**
 * Der Titel folgt der Ursache, wie der Satz darunter (Re-Critique 2026-10-17):
 * ueber "Serverfehler. Bitte versuche es spaeter erneut." stand bei einer 503
 * "Verbindung unterbrochen" - die Verbindung war da, der Server nicht bereit.
 * Eine 503 des Service Workers (`{ error: 'offline' }`) ist kein Serverfehler.
 * @returns Schluessel
 */
export function unreachableTitleKey(err: unknown, nav: OnlineNav | null | undefined = navigator): string {
  const status = Number((err as UnreachableErrorInfo | null | undefined)?.status ?? (err as UnreachableErrorInfo | null | undefined)?.response?.status);
  if (nav?.onLine === false || status === 0) return 'common.sessionUnreachableTitle';
  if (isServiceWorkerOffline(err)) return 'common.sessionUnreachableTitle';
  if (status === 429) return 'common.rateLimitedTitle';
  if (status >= 500) return 'common.serverNotReadyTitle';
  return 'common.sessionUnreachableTitle';
}

/** Der laufende Zustand: Zeitgeber, Netz-Lauscher und der gezeichnete Knoten. */
let episode: SessionUnreachableEpisode | null = null;

function endEpisode(): void {
  if (!episode) return;
  episode.clearTimer(episode.timer!);
  episode.win.removeEventListener('online', episode.onOnline);
  episode = null;
}

/**
 * Zeichnet den Fehlerzustand in `container` und plant den naechsten Versuch.
 *
 * Ein Aufruf, waehrend der vorige Zustand noch steht, zaehlt als weiterer
 * Fehlversuch derselben Folge (der Abstand waechst). Hat ein Versuch die Seite
 * gezeichnet, ist der Knoten weg, und die naechste Folge beginnt wieder bei 2 s.
 *
 * @param container - `#app`
 * @param err - der Fehler aus `auth.me()`
 * @param retry - startet die Navigation erneut
 * @param [env] - fuer Tests: Uhr, Zeitgeber, window
 * @returns der gezeichnete Zustand
 */
export function showSessionUnreachable(container: UnreachableContainer, err: unknown, retry: () => unknown, env?: SessionUnreachableEnv): HTMLElement;
export function showSessionUnreachable(container: UnreachableContainer | null | undefined, err: unknown, retry: () => unknown, env?: SessionUnreachableEnv): HTMLElement | null;
export function showSessionUnreachable(container: UnreachableContainer | null | undefined, err: unknown, retry: () => unknown, {
  now = Date.now,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  win = window,
}: SessionUnreachableEnv = {}): HTMLElement | null {
  if (!container) return null;
  // Fortsetzung nur im SELBEN Traeger, solange der Knoten dort steht.
  const previous = episode?.box?.isConnected && episode.container === container ? episode.box : null;
  const attempt = previous ? episode!.attempt + 1 : 0;
  endEpisode();

  const delay = sessionRetryDelay(attempt, (err as UnreachableErrorInfo | null | undefined)?.retryAfter, now());
  const seconds = Math.max(1, Math.round(delay / 1000));
  const status = Number((err as UnreachableErrorInfo | null | undefined)?.status);
  const description = loadErrorSentence(err) ?? t('common.loadErrorDescription');
  const hintText = t('common.sessionRetryHint', { seconds });
  const detailText = Number.isInteger(status) && status > 0
    ? `HTTP ${status} /auth/me`
    : `${(err as UnreachableErrorInfo | null | undefined)?.name ?? 'Error'}: ${(err as UnreachableErrorInfo | null | undefined)?.message ?? ''} /auth/me`;

  // EINE ANSAGE JE FOLGE (Critique R19 Nachlese, Guides accessibility
  // "Live Regions" und accessible-error-announcement). Die erste Absage kommt
  // als Alarm (`role="alert"`, kritisch: die App ist nicht bedienbar). Jeder
  // weitere Fehlversuch der Folge aktualisiert DENSELBEN Knoten still - vorher
  // stand alle 2, 4, 8 ... 30 s ein neuer Alarm da, und "Neuer Versuch
  // laeuft" war ein Zwischenstand in einer Live-Region. Den Fokus nimmt der
  // Zustand nicht: Alarm und Fokus auf dem Alarm sagten dasselbe zweimal; der
  // Tab erreicht "Technische Details" und dann "Erneut versuchen" (gemessen).
  let box = previous;
  if (box) {
    box.removeAttribute('role');
    box.removeAttribute('aria-busy');
    const set = (selector: string, text: string) => { const el = box!.querySelector(selector); if (el) el.textContent = text; };
    set('.empty-state__title', t(unreachableTitleKey(err, win.navigator)));
    set('.empty-state__description', description);
    set('.empty-state__hint', hintText);
    set('.empty-state__details pre', detailText);
    box.querySelector('[data-action="session-retry"]')?.removeAttribute('aria-disabled');
  } else {
    box = emptyStateEl({
      variant: 'error',
      icon: 'cloud-off',
      title: t(unreachableTitleKey(err, win.navigator)),
      description,
      hint: hintText,
      details: { summary: t('common.errorDetails'), text: detailText },
      action: {
        label: t('common.retry'),
        icon: 'refresh-cw',
        attrs: { 'data-action': 'session-retry' },
        // Ueber die laufende Folge, nicht ueber diese: der Knoten ueberlebt
        // weitere Fehlversuche, sein Knopf startet immer den naechsten.
        onClick: () => episode?.runRetry?.(),
      },
      className: 'session-unreachable',
    });
  }

  const current: SessionUnreachableEpisode = {
    attempt,
    box: box!,
    container,
    win,
    clearTimer,
    timer: null,
    onOnline: () => runRetry(),
    runRetry: () => runRetry(),
  };

  // EIN Versuch zur Zeit: Knopf, Zeitgeber und das `online`-Ereignis laufen
  // hier zusammen. Der Zustand bleibt stehen, bis die Navigation entschieden
  // hat - ein erneuter Fehler aktualisiert ihn (Abstand waechst), ein Erfolg
  // ersetzt ihn durch die Seite.
  function runRetry() {
    if (episode !== current || current.running) return;
    current.running = true;
    current.clearTimer(current.timer!);
    win.removeEventListener('online', current.onOnline);
    // Ab hier still: "Neuer Versuch laeuft" ist ein Zwischenstand, keine
    // Ansage. `aria-disabled` statt `disabled`, damit der Fokus auf dem Knopf
    // bleibt, wenn jemand ihn gedrueckt hat (ein gesperrter Knopf gibt ihn an
    // <body> ab).
    box!.removeAttribute('role');
    box!.setAttribute('aria-busy', 'true');
    box!.querySelector('[data-action="session-retry"]')?.setAttribute('aria-disabled', 'true');
    const hint = box!.querySelector('.empty-state__hint');
    if (hint) hint.textContent = t('common.sessionRetrying');
    retry();
  }

  episode = current;
  current.timer = setTimer(runRetry, delay);
  win.addEventListener('online', current.onOnline);

  if (!previous) {
    container.replaceChildren(box!);
    if (win.lucide) win.lucide.createIcons({ el: box });
  }
  return box;
}

/** Der Lauscher des zuletzt gezeichneten Seitenzustands (showPageUnreachable). */
let pageEpisode: PageEpisode | null = null;

/**
 * Eine SEITE ist nicht erreichbar - offline oder ohne Antwort des Servers
 * (Re-Critique 2026-10-17, P1). Ein Seitenwechsel ohne Netz endete in "Etwas ist
 * schiefgelaufen" samt Stack und "Neu laden"; nach der Rueckkehr des Netzes
 * blieb er stehen. Jetzt derselbe Ton wie der Sitzungszustand oben: ein Satz zur
 * Ursache, "Erneut versuchen", und sobald das Geraet wieder online ist, zeichnet
 * sich die Seite selbst neu. Kein Zeitgeber: ohne Netz traefe er nur wieder das
 * Netz, und das `online`-Ereignis sagt genau, wann es sich lohnt.
 *
 * Offline (`navigator.onLine === false`) sagt der Zustand "Du bist offline";
 * mit Netz, aber ohne Antwort, nennt er die Ursache wie die Sitzung
 * (loadErrorSentence). Kein Alarm: es ist ein Zustand, kein Fehler, den jemand
 * verursacht hat - `role="status"`, der Fokus geht auf den Zustand, damit die
 * Tastatur nicht im abgeraeumten Baum haengt.
 *
 * @param container - `#main-content`
 * @param err - der Fehler aus dem Seitenaufbau
 * @param retry - zeichnet dieselbe Seite neu
 * @param [env] - fuer Tests: window/navigator
 * @returns
 */
export function showPageUnreachable(container: UnreachableContainer, err: unknown, retry: () => unknown, env?: PageUnreachableEnv): HTMLDivElement;
export function showPageUnreachable(container: UnreachableContainer | null | undefined, err: unknown, retry: () => unknown, env?: PageUnreachableEnv): HTMLDivElement | null;
export function showPageUnreachable(container: UnreachableContainer | null | undefined, err: unknown, retry: () => unknown, { win = window, nav = win.navigator }: PageUnreachableEnv = {}): HTMLDivElement | null {
  if (!container) return null;
  if (pageEpisode) win.removeEventListener('online', pageEpisode.onOnline);
  const offline = nav?.onLine === false;
  const status = Number((err as UnreachableErrorInfo | null | undefined)?.status);
  const box = emptyStateEl({
    variant: 'error',
    icon: offline ? 'wifi-off' : 'cloud-off',
    title: t(offline ? 'offline.pageTitle' : unreachableTitleKey(err, nav)),
    description: offline ? t('offline.pageDescription') : (loadErrorSentence(err) ?? t('common.loadErrorDescription')),
    details: {
      summary: t('common.errorDetails'),
      text: Number.isInteger(status) && status > 0 ? `HTTP ${status}` : `${(err as UnreachableErrorInfo | null | undefined)?.name ?? 'Error'}: ${(err as UnreachableErrorInfo | null | undefined)?.message ?? ''}`,
    },
    action: {
      label: t('common.retry'),
      icon: 'refresh-cw',
      attrs: { 'data-action': 'page-retry' },
      onClick: () => run(),
    },
    className: 'page-unreachable',
  });
  box.setAttribute('role', 'status');
  box.tabIndex = -1;
  const current: PageEpisode = { onOnline: () => { if (box.isConnected) run(); } };
  function run() {
    win.removeEventListener('online', current.onOnline);
    if (pageEpisode === current) pageEpisode = null;
    retry();
  }
  pageEpisode = current;
  win.addEventListener('online', current.onOnline);
  container.replaceChildren(box);
  if (win.lucide) win.lucide.createIcons({ el: box });
  box.focus?.({ preventScroll: true });
  return box;
}

/**
 * Scheiterte der Seitenaufbau am Netz und nicht am Code? Offline immer; sonst,
 * wenn der Wurf ein Netzfehler ist: fetch ohne Antwort (status 0, "Failed to
 * fetch" / "NetworkError" / "Load failed") oder ein Seitenmodul, das nicht
 * geladen werden konnte. Ein Fehler IM Code der Seite bleibt der Fehlerbildschirm.
 */
export function isUnreachableFailure(err: unknown, nav: OnlineNav | null | undefined = navigator): boolean {
  if (nav?.onLine === false) return true;
  if ((err as UnreachableErrorInfo | null | undefined)?.status === 0) return true;
  return /Failed to fetch|NetworkError|Load failed|dynamically imported module|Importing a module script failed/i
    .test(String((err as UnreachableErrorInfo | null | undefined)?.message ?? ''));
}
