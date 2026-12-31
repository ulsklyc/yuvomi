/**
 * Modul: API-Client
 * Zweck: Fetch-Wrapper mit Session-Auth, einheitlicher Fehlerbehandlung und JSON-Parsing
 * Abhängigkeiten: sw-register (clearApiCache bei Logout)
 */

import { clearApiCache } from '/sw-register.ts';
import { setPermissions, clearPermissions } from '/permissions.ts';
import { setHouseholdSize, setOtherReaders, clearHouseholdSize } from '/utils/household.ts';
import { setInitialsRoster, clearInitialsRoster } from '/utils/initials.ts';
import { forgetLayoutHint } from '/utils/dashboard-layout-hint.ts';
import { forgetParkedSteps } from '/utils/pantry-outbox.ts';
import { clearResourceStore, invalidateResourcesForWrite, setResourceStoreAccount } from '/utils/resource-store.ts';
import { adoptDeviceChoices, dropDeviceChoices, endSessionChoices } from '/utils/account-storage.ts';
import { t } from '/i18n.js';
import { REFUSAL_MESSAGES } from '/utils/friendly-error.ts';
import { currentPushFingerprint, SIGN_IN_CHANGE_PATH } from '/utils/push-fingerprint.ts';
import { peekModules } from '/shell/modules.ts';

const API_BASE = '/api/v1';

/** Fetch options of a call; `withSource`, `withReplay` and `quietExpiry` are ours, see apiFetch(). */
type ApiOptions = Omit<RequestInit, 'headers'> & {
  headers?: Record<string, string>;
  withSource?: boolean;
  withReplay?: boolean;
  quietExpiry?: boolean;
};
type Id = string | number;

/** Der Grund, mit dem `server/middleware/csrf.js` ein ungueltiges Token ablehnt. */
const CSRF_INVALID_REASON = 'csrf_invalid';

/** In-Memory CSRF-Token (zuverlaessiger als document.cookie auf iOS Safari/PWA). */
let _csrfToken = '';

/** Das angemeldete Konto, sobald eine Antwort es genannt hat (#3311). */
let _ownUserId: string | null = null;
const OWN_ACCOUNT_PATH = /^\/auth\/(?:me|login|2fa\/verify|passkeys\/login\/verify)$/;

/**
 * Meldet diese Anfrage vielleicht eine Aenderung an der EIGENEN Anmeldung? Nur
 * dann liest der Server den Fingerabdruck, und nur dann lohnt das Warten auf ihn.
 * Ist das eigene Konto noch unbekannt, gilt ein Kontopfad als eigener.
 */
function changesOwnSignIn(path: string): boolean {
  if (!SIGN_IN_CHANGE_PATH.test(path)) return false;
  const account = /^\/auth\/users\/(\d+)/.exec(path)?.[1];
  return !account || _ownUserId === null || account === _ownUserId;
}

/** Liest den CSRF-Token: bevorzugt In-Memory, Fallback auf Cookie. */
function getCsrfToken(): string {
  if (_csrfToken) return _csrfToken;
  return document.cookie.split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith('csrf-token='))
    ?.slice('csrf-token='.length) ?? '';
}

/**
 * Die Antwort, die boot-fetch.js fuer `url` schon angefragt hat - oder null.
 * Eine einmal abgeholte Antwort gibt es kein zweites Mal (ihr Rumpf ist dann
 * gelesen); nach dem Start gibt es keine mehr.
 */
function takeBootResponse(url: string | null): Promise<Response> | null {
  // `null`: alles Vorab-Gefragte verwerfen.
  return typeof window !== 'undefined' && typeof window.__yuvomiTakeBoot === 'function'
    ? window.__yuvomiTakeBoot(url)
    : null;
}

/**
 * Zentraler Fetch-Wrapper.
 * Setzt Content-Type, handhabt 401-Redirects und parsed JSON-Fehler.
 *
 * @param path - API-Pfad ohne /api/v1 (z.B. '/tasks')
 * @param options - Fetch-Optionen
 * @returns Geparstes JSON oder wirft einen Fehler
 */
async function apiFetch(path: string, options: ApiOptions = {}, _retried = false): Promise<any> {
  const url = `${API_BASE}${path}`;

  const method = options.method ?? 'GET';
  const stateChanging = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  // `withSource` ist KEINE fetch-Option und wird deshalb hier herausgeloest,
  // bevor der Rest weitergereicht wird.
  // `withReplay` ebenso, siehe die Rueckgabe am Ende.
  // `quietExpiry` ebenso: ein 401 feuert dann KEIN `auth:expired`. Nur fuer die
  // Vorab-Frage des Starts (utils/start-handoff.ts) - dort feuert das Ereignis
  // spaeter, wenn der Auth-Guard die Antwort abholt.
  const { headers: optionHeaders = {}, withSource = false, withReplay = false, quietExpiry = false, ...fetchOptions } = options;

  let response: Response | undefined;
  try {
    // Die Vorab-Frage des Starts (boot-fetch.js): dieselbe Adresse, einmal.
    // Scheitert sie, fragt dieser Aufruf selbst - wie ohne sie.
    // Nur eine Erfolgsantwort zaehlt: eine 401 von vor dem Anmelden darf die
    // Sitzung danach nicht beenden. Jede schreibende Anfrage (Anmelden,
    // Abmelden, ...) verwirft den Rest - er gehoerte dem Stand davor.
    if (stateChanging) takeBootResponse(null);
    const early = method === 'GET' && !fetchOptions.body ? takeBootResponse(url) : null;
    if (early) {
      const answer = await early.catch(() => null);
      if (answer?.ok) response = answer;
    }
    if (!response) {
      const fingerprint = stateChanging && changesOwnSignIn(path) ? await currentPushFingerprint() : undefined;
      response = await fetch(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        ...fetchOptions,
        headers: {
          'Content-Type': 'application/json',
          ...(stateChanging ? { 'X-CSRF-Token': getCsrfToken() } : {}),
          ...(fingerprint ? { 'X-Push-Subscription-Fingerprint': fingerprint } : {}),
          ...optionHeaders,
        },
      });
    }
  } catch (err) {
    // Vom Aufrufer abgebrochen (`{ signal }`): kein Netzfehler und schon gar
    // kein "offline" - siehe ApiAbortError.
    if (fetchOptions.signal?.aborted) throw new ApiAbortError();
    // Offline/Netzfehler bei state-changing Requests (POST/PUT/PATCH/DELETE):
    // klaren ApiError werfen statt nacktem TypeError, damit die UI eine
    // verständliche „offline"-Meldung zeigen kann (read-only Offline-Modus).
    if (stateChanging) throw new ApiError('offline', 0);
    throw err;
  }

  if (response.status === 401) {
    // Beim Login-Endpunkt bedeutet 401 "falsche Zugangsdaten", nicht "Session abgelaufen".
    // auth:expired würde die Login-Seite neu rendern und die Fehlermeldung verwerfen.
    // Für den zweiten Faktor gilt dasselbe: dort heißt 401 "falscher Code" oder
    // "der Wartezustand ist abgelaufen" - beides gehört auf die Anmeldeseite
    // gesagt und nicht in einen Sitzungsabbruch übersetzt (#672).
    if (path !== '/auth/login' && path !== '/auth/2fa/verify' && path !== '/auth/passkeys/login/verify') {
      // Der Wurf traegt seinen Status in BEIDEN Faellen (Critique R19): nur
      // ein 401 schickt den Auth-Guard in navigate() zur Anmeldung, jeder
      // andere Fehler der Sitzungspruefung zeigt den Fehlerzustand der Shell.
      const expired = Object.assign(new Error('Sitzung abgelaufen.'), { status: 401 });
      // Ein im Vorrat geparkter Schritt (#3339/3) gehoert der Sitzung, die
      // hier endet - auch der stillen des Starts: angemeldet wird danach
      // vielleicht jemand anderes.
      forgetParkedSteps();
      clearResourceStore();
      endSessionChoices();
      _ownUserId = null;
      if (quietExpiry) throw expired;
      window.dispatchEvent(new CustomEvent('auth:expired'));
      throw expired;
    }
    // Für beide: fall-through zum generischen !response.ok-Handler unten.
  }

  // Der Rumpf wird VOR der Wiederholung gelesen: ob sie sich lohnt, steht im `reason`.
  const data = await response.json().catch(() => null);
  // Ein Abbruch WAEHREND des Rumpfs laesst `json()` scheitern - das catch oben
  // machte daraus `null` unter einem Status 200, also eine leere Erfolgsantwort.
  if (fetchOptions.signal?.aborted) throw new ApiAbortError();

  // CSRF-Token-Desync (haeufig nach iOS-PWA-Resume): einmal GET /auth/me
  // ausfuehren um den CSRF-Token zu erneuern, dann den Request wiederholen.
  //
  // Nur, wenn die Absage das Token meint oder es offen laesst (#1669). Der
  // Server nennt es immer `csrf_invalid` (middleware/csrf.js, die einzige
  // Stelle, die das Token prueft). Eine 403 OHNE `reason` bleibt aus Vorsicht
  // dabei: sie kann von etwas vor der App stammen (Proxy), das seinen Grund
  // nicht nennt. Jeder andere Grund (gesperrte Aufgabe, fehlendes Recht) ist
  // mit frischem Token dieselbe Absage - sie ging bis dahin zweimal an den Server.
  const tokenMayBeStale = !data?.reason || data.reason === CSRF_INVALID_REASON;
  if (response.status === 403 && stateChanging && !_retried && tokenMayBeStale) {
    // Token aus der 403-Antwort selbst extrahieren (Server liefert den
    // korrekten Token im Header mit, auch bei Fehlschlag)
    const errorCsrf = response.headers.get('X-CSRF-Token');
    if (errorCsrf) {
      _csrfToken = errorCsrf;
      return apiFetch(path, options, true);
    }
    // Fallback: /auth/me aufrufen um Token zu erneuern
    const meRes = await fetch(`${API_BASE}/auth/me`, { credentials: 'same-origin', cache: 'no-store' });
    if (meRes.status === 401) {
      forgetParkedSteps();
      endSessionChoices();
      window.dispatchEvent(new CustomEvent('auth:expired'));
      throw Object.assign(new Error('Sitzung abgelaufen.'), { status: 401 });
    }
    const meData = await meRes.json().catch(() => null);
    if (meData?.csrfToken) _csrfToken = meData.csrfToken;
    return apiFetch(path, options, true);
  }

  // CSRF-Token aus Response-Header extrahieren (wird bei jeder API-Antwort mitgeliefert)
  const csrfHeader = response.headers.get('X-CSRF-Token');
  if (csrfHeader) _csrfToken = csrfHeader;

  // Fallback: CSRF-Token aus Response-Body (fuer /auth/me und /auth/login)
  if (data?.csrfToken) _csrfToken = data.csrfToken;
  if (response.ok && data?.user?.id && OWN_ACCOUNT_PATH.test(path)) {
    const nextUserId = String(data.user.id);
    _ownUserId = nextUserId;
    setResourceStoreAccount(nextUserId);
  }

  if (!response.ok) {
    // Waehrend ein Backup eingespielt wird, lehnt der Server Schreibzugriffe
    // mit 503 ab (#1431). Die Seiten zeigen meist `err.message` - also hier
    // uebersetzen, statt den englischen Servertext durchzureichen.
    if (response.status === 503 && data?.reason === 'restore_in_progress') {
      throw new ApiError(t('common.errorRestoreInProgress'), response.status, data, response.headers.get('Retry-After'));
    }
    // Eine Absage, die ihren Grund nennt (#1607 das Modul-Gate, #1640 gesperrte
    // Aufgabe, gespiegeltes Rezept, CSRF): der Satz zum Grund statt des
    // englischen vom Server. Manche Seiten zeigen `err.data.error` statt
    // `err.message` (Gesundheit, deren Einstellungen) - deshalb traegt beides
    // die Uebersetzung. Die Liste steht in public/utils/friendly-error.ts, wo
    // unhandledErrorSentence denselben Satz zeigt.
    const refusalKey = response.status === 403 ? REFUSAL_MESSAGES.get(data?.reason) : undefined;
    if (refusalKey) {
      const text = t(refusalKey);
      throw new ApiError(text, response.status, { ...data, error: text }, response.headers.get('Retry-After'));
    }
    // Jede andere Absage OHNE Grund (#1607): "Not authorized.", "Admin access
    // required." und rund hundert Geschwister sagen nur "das darfst du nicht",
    // und zwar englisch - also ein uebersetzter Satz, an beiden Stellen wie
    // beim Gate darueber. Der Server bleibt sprachfrei, sein Text unveraendert.
    //
    // NUR OHNE `reason`. Wer einen nennt, traegt eine Auskunft, die dieser Satz
    // verschluckte (Display-Konto), oder eine Seite liest ihn selbst (Anmeldung,
    // Zwei-Faktor, Kalender-Anhang). Eine
    // neue 403 mit eigener Auskunft bekommt am Server einen `reason` - die Liste
    // haelt test:api. Ein Rumpf ohne `error` ist keine Absage der App (Proxy).
    if (response.status === 403 && typeof data?.error === 'string' && !data.reason) {
      const text = t('common.errorNoPermission');
      throw new ApiError(text, response.status, { ...data, error: text }, response.headers.get('Retry-After'));
    }
    const message = data?.error || `HTTP ${response.status}`;
    throw new ApiError(message, response.status, data, response.headers.get('Retry-After'));
  }

  if (stateChanging) {
    notifyWrite(path, response.headers.get('X-Live-Receipt'));
    notifyCountedMutation(path);
  }

  // `withSource` beantwortet EINE Frage: kam diese Antwort aus dem
  // Offline-Cache des Service Workers?
  //
  // `networkFirstApi` in `sw.js` setzt `x-cached-at` nur beim ABLEGEN und gibt
  // die Netzantwort unveraendert zurueck - der Header ist damit das eindeutige
  // Merkmal, und ohne aktiven Service Worker gibt es ihn nie. Ein Cache-Treffer
  // kommt mit dem urspruenglichen Status 200 zurueck, ist also von einer
  // frischen Antwort sonst nicht zu unterscheiden.
  //
  // Am ERGEBNIS und nicht in einem Modulfeld: zwei gleichzeitige Anfragen
  // haetten sich einen gemeinsamen Merker gegenseitig ueberschrieben, und die
  // Frage stellt sich gerade dort, wo mehrere Rundlaeufe offen sind.
  if (withSource) return { data, fromCache: response.headers.has('x-cached-at') };

  // `withReplay` answers: is this the stored answer of an earlier request with
  // the same Idempotency-Key (server/middleware/idempotency.js), or did this
  // request run? A stored answer shows the data as it was back then.
  if (withReplay) return { data, replayed: response.headers.get('Idempotent-Replayed') === 'true' };

  return data;
}

/* WER ETWAS AENDERT, DAS GEZAEHLT WIRD, MELDET ES HIER - EINMAL FUER ALLE (#868).
 *
 * Die Zahlen an den Nav-Zielen und an den Modulkacheln kommen aus `/dashboard`
 * und altern sonst bis zu einer Minute. Sie an den Schreibpfaden der Module
 * einzeln nachzuziehen hiesse: allein im Aufgabenmodul siebzehn Stellen, und
 * die achtzehnte wird vergessen. Deshalb steht die Meldung an der Schicht, die
 * ohnehin jeder Schreibvorgang durchlaeuft.
 *
 * NICHT AN DER RENDER-SCHICHT, und das ist der Unterschied, der zaehlt: eine
 * erste Fassung haengte sie an `updateOverdueBadge()`, das jedes
 * `renderTaskList()` ruft - also auch bei jedem Tastenanschlag in der Suche,
 * bei jedem Filter- und Ansichtswechsel. Jede Tipppause laenger als der
 * Entprellzeitraum stiess damit eine vollstaendige Dashboard-Aggregation an,
 * ohne dass sich an den gezaehlten Daten irgendetwas geaendert haette.
 *
 * DIE LISTE IST KURZ UND BLEIBT ES. Sie nennt die Praefixe, deren Bestand in
 * einer Zahl auftaucht - nicht jeden Schreibpfad der App. Ein Praefix zu
 * vergessen kostet eine veraltete Zahl bis zum Ablauf der TTL; jeden
 * Einstellungsklick mitzuzaehlen kostet eine Aggregation pro Klick. */
const COUNTED_PATHS = ['/tasks', '/shopping', '/rewards', '/health', '/birthdays', '/inventory'];

/** Name des Ereignisses, mit dem jeder geglueckte Schreibvorgang sich meldet.
 * Leser schreiben ihn aus (der Test-Loader stubt diese Datei - ein neuer
 * Export braeche jede Suite, die einen Leser importiert). */
const WRITE_EVENT = 'yuvomi:write';

/* JEDER GEGLUECKTE SCHREIBVORGANG MELDET SICH (Critique R21). Wer einen Stand
 * ueber den Seitenwechsel haelt, muss wissen, wann er nicht mehr stimmt: die
 * Uebersicht zeichnet einen eben geladenen Stand beim Zurueckkommen sofort
 * (pages/dashboard.js, `takeOverviewMemo`) - aber nicht, wenn dazwischen
 * irgendwo etwas geaendert wurde. Ein Ereignis am window statt eines Exports:
 * die API-Schicht kennt ihre Leser nicht. */
function notifyWrite(path: string, receipt: string | null) {
  // Anmelden aendert keine Daten - es beginnt nur eine Sitzung (dieselben
  // zwei Pfade, die auch kein `auth:expired` ausloesen).
  const base = path.split('?')[0];
  if (base === '/auth/login' || base === '/auth/2fa/verify') return;
  invalidateResourcesForWrite(path);
  try {
    window.dispatchEvent(new CustomEvent(WRITE_EVENT, { detail: { path, receipt } }));
  } catch { /* ein Leser darf keinen Schreibvorgang scheitern lassen */ }
}

function notifyCountedMutation(path: string) {
  const base = path.split('?')[0];
  if (!COUNTED_PATHS.some((prefix) => base === prefix || base.startsWith(`${prefix}/`))) return;
  // Still und entkoppelt: die API-Schicht kennt den Router nicht, und ein
  // fehlender Zaehler darf keinen Schreibvorgang scheitern lassen.
  try { peekModules()?.invalidateModuleCounts(); } catch { /* siehe oben */ }
}

/**
 * Strukturierter API-Fehler mit HTTP-Status-Code.
 */
class ApiError extends Error {
  declare status: number;
  declare data: any;
  declare retryAfter: string | null;

  constructor(message: string, status: number, data: any = null, retryAfter: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.retryAfter = retryAfter;
  }
}

/**
 * Der Aufrufer hat seine Anfrage selbst abgebrochen (`{ signal }`).
 *
 * EIN EIGENER, STILLER FEHLER. Was `fetch` bei einem Abbruch wirft, haengt vom
 * Grund ab, den der Aufrufer `abort()` mitgibt - mal ein DOMException namens
 * AbortError, mal der Grund selbst. Hier wird daraus immer dasselbe, erkennbar
 * ueber `isAbortError()`. Still heisst: der Sammelhandler fuer unbehandelte
 * Ablehnungen im Router zeigt dafuer KEINEN Fehler-Toast. Eine Seite, die ihre
 * Abrufe beim Verlassen abbricht, hat nichts falsch gemacht.
 */
class ApiAbortError extends Error {
  declare aborted: boolean;

  constructor() {
    super('Request aborted.');
    this.name = 'AbortError';
    this.aborted = true;
  }
}

/**
 * Ist dieser Fehler ein Abbruch durch den Aufrufer? Erkennt auch den rohen
 * AbortError eines `fetch`, das nicht durch diesen Client lief.
 */
function isAbortError(err: unknown): boolean {
  return err instanceof ApiAbortError || (err as { name?: string } | null | undefined)?.name === 'AbortError';
}

// --------------------------------------------------------
// Convenience-Methoden
// --------------------------------------------------------

const api = {
  // opts wie bei post/put/patch/delete, zuerst fuer `{ signal }`: eine Seite
  // kann einen Abruf abbrechen, dessen Antwort niemand mehr braucht. Die
  // Methode steht zuletzt, damit kein opts aus einem GET etwas anderes macht.
  get: (path: string, opts: ApiOptions = {}) => apiFetch(path, { ...opts, method: 'GET' }),

  /**
   * Wie `get`, liefert aber `{ data, fromCache }` statt nur den Rumpf.
   *
   * Fuer Aufrufer, die eine Antwort AUS DEM CACHE nicht wie eine frische
   * behandeln duerfen. Der Einkauf ist der erste: er haelt Merker fuer
   * ausstehende Abhak-Vorgaenge und darf sie erst raeumen, wenn eine Antwort
   * beweist, dass der Server den Wert kennt - eine gecachte beweist nichts.
   */
  getWithSource: (path: string) => apiFetch(path, { method: 'GET', withSource: true }),

  post: (path: string, body?: unknown, opts: ApiOptions = {}) => apiFetch(path, {
    method: 'POST',
    body: JSON.stringify(body),
    ...opts,
  }),

  rawPost: (path: string, body: BodyInit | null, headers: Record<string, string> = {}) => apiFetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      ...headers,
    },
    body,
  }),

  // opts (z. B. { keepalive: true }) siehe delete unten — auch Serien-Scope-
  // Löschungen committen per PUT/POST (UNTIL-Kürzung, EXDATE).
  put: (path: string, body?: unknown, opts: ApiOptions = {}) => apiFetch(path, {
    method: 'PUT',
    body: JSON.stringify(body),
    ...opts,
  }),

  // opts wie bei put/delete: { keepalive: true } für Writes, die beim
  // Tab-Schließen noch rausgehen müssen - genutzt vom pagehide-Flush des
  // Vorrats-Steppers, dessen PATCH 450ms gedebounced ist.
  patch: (path: string, body?: unknown, opts: ApiOptions = {}) => apiFetch(path, {
    method: 'PATCH',
    body: JSON.stringify(body),
    ...opts,
  }),

  // opts erlaubt fetch-Optionen wie { keepalive: true } — genutzt vom
  // pagehide-Flush des Undo-Löschmusters (utils/undo-delete.ts, Audit F-13), damit der
  // Request auch beim Schließen/Neuladen des Tabs noch abgesetzt wird.
  delete: (path: string, opts: ApiOptions = {}) => apiFetch(path, { method: 'DELETE', ...opts }),
};

// --------------------------------------------------------
// Auth-spezifische Methoden
// --------------------------------------------------------

const auth = {
  loginWithPasskey: async (credential: object) => {
    const res = await api.post('/auth/passkeys/login/verify', { credential });
    setPermissions(res?.permissions);
    setHouseholdSize(res?.householdSize);
    setOtherReaders(res?.othersCanRead);
    setInitialsRoster(res?.initialsRoster);
    return res;
  },
  login: async (username: string, password: string) => {
    dropDeviceChoices();
    const res = await api.post('/auth/login', { username, password });
    setPermissions(res?.permissions);
    setHouseholdSize(res?.householdSize);
    setOtherReaders(res?.othersCanRead);
    setInitialsRoster(res?.initialsRoster);
    return res;
  },
  // Zweiter Schritt der Anmeldung (#672). Der Code darf ein TOTP-Code oder ein
  // Wiederherstellungscode sein - welcher es war, sagt die Antwort.
  verifyTwoFactor: async (code: string) => {
    const res = await api.post('/auth/2fa/verify', { code });
    setPermissions(res?.permissions);
    setHouseholdSize(res?.householdSize);
    setOtherReaders(res?.othersCanRead);
    setInitialsRoster(res?.initialsRoster);
    return res;
  },
  // Verwaltung des eigenen zweiten Faktors.
  getTwoFactor: () => api.get('/auth/2fa'),
  setupTwoFactor: () => api.post('/auth/2fa/setup', {}),
  enableTwoFactor: (code: string) => api.post('/auth/2fa/enable', { code }),
  disableTwoFactor: (code: string) => api.post('/auth/2fa/disable', { code }),
  regenerateRecoveryCodes: (code: string) => api.post('/auth/2fa/recovery-codes', { code }),
  // Beendet jede andere Sitzung des Kontos, diese bleibt (#1354). Antwort: { ok, ended }.
  logoutOthers: () => api.post('/auth/logout-others', {}),
  logout: async () => {
    try {
      return await api.post('/auth/logout');
    } finally {
      _ownUserId = null;
      clearResourceStore();
      clearPermissions();
      clearHouseholdSize();
      clearInitialsRoster();
      // API-Cache IMMER leeren — auch wenn der Logout-Request offline oder bei
      // nicht erreichbarem Server fehlschlägt. Der Settings-Handler navigiert in
      // seinem finally trotzdem zu /login, daher darf hier kein offline gecachter
      // Stand des vorigen Nutzers am selben Gerät zurückbleiben.
      clearApiCache();
      // Aus demselben Grund der Layout-Hinweis der Übersicht: seit die
      // Anordnung jeder Person gehört (#585), sagt er am geteilten Tablett
      // sonst das Raster des vorigen Nutzers voraus.
      forgetLayoutHint();
      // Und ein im Vorrat geparkter Schritt (#3339/3): er gehoert dieser Sitzung.
      forgetParkedSteps();
      // Und die einmal wirkenden Merker der Sitzung (#3588).
      endSessionChoices();
    }
  },
  // opts nur fuer den Start des Routers (`quietExpiry`, siehe apiFetch).
  me: async (opts: ApiOptions = {}) => {
    const res = await api.get('/auth/me', opts);
    // Vor der ersten Seite dieser Sitzung (#3588).
    adoptDeviceChoices(res?.user?.id);
    setPermissions(res?.permissions);
    // Neben den Rechten die zweite Angabe, die JEDE Seite braucht und die
    // niemand einzeln holen soll: die Haushaltsgroesse (utils/household.ts).
    setHouseholdSize(res?.householdSize);
    setOtherReaders(res?.othersCanRead);
    setInitialsRoster(res?.initialsRoster);
    return res;
  },
  // `language` und `timezone` sind optional: fehlt eines, laesst JSON.stringify
  // das Feld weg, und der Server verhaelt sich wie vor seiner Einfuehrung.
  setup: (username: string, display_name: string, password: string, language?: string, timezone?: string) => api.post('/auth/setup', { username, display_name, password, language, timezone }),
  getUsers: () => api.get('/auth/users'),
  // DER HAUSHALT KANN SICH AENDERN, UND DANN AENDERT SICH, WAS GEFRAGT WIRD.
  // `householdSize` kommt sonst nur aus /auth/me und /auth/login, wird also
  // erst beim naechsten Kaltstart neu gezaehlt - ein Haushalt, der gerade sein
  // zweites Mitglied bekommen hat, bliebe bis dahin in der Solo-Darstellung
  // und zeigte weder Sichtbarkeit noch Zuweisung. Ein Rundweg bei einer
  // Handlung, die ein Haushalt selten macht, ist dafuer der billige Preis.
  createUser: async (data: object) => {
    const res = await api.post('/auth/users', data);
    await auth.me().catch(() => {});
    return res;
  },
  // Rolle und Rechte entscheiden, wer ein Modul mitlesen kann (`othersCanRead`):
  // derselbe Rundweg wie beim Anlegen, sonst blieben die Schutzfelder bis zum
  // naechsten Kaltstart in der alten Lage.
  updateUser: async (id: Id, data: object) => {
    const res = await api.patch(`/auth/users/${id}`, data);
    await auth.me().catch(() => {});
    return res;
  },
  // Der eigene Name steht in der Liste, aus der gleiche Initialen aufgeloest
  // werden (`initialsRoster`, utils/initials.ts, #1464): derselbe Rundweg,
  // sonst truege ein umbenanntes Konto bis zum naechsten Kaltstart die Zeichen
  // seines alten Namens - oder dieselben wie ein anderes.
  updateProfile: async (data: object) => {
    const res = await api.patch('/auth/me/profile', data);
    await auth.me().catch(() => {});
    return res;
  },
  markOnboardingSeen: () => api.post('/auth/onboarding-seen', {}),
  deleteUser: async (id: Id) => {
    const res = await api.delete(`/auth/users/${id}`);
    await auth.me().catch(() => {});
    return res;
  },
  reactivateUser: async (id: Id) => {
    const res = await api.post(`/auth/users/${id}/reactivate`, {});
    await auth.me().catch(() => {});
    return res;
  },
  forgotPassword: (identifier: string) => api.post('/auth/forgot-password', { identifier }),
  resetPassword: (token: string | null, password: string) => api.post('/auth/reset-password', { token, password }),
  /**
   * Gilt dieser Reset-Link noch? Fragt, ohne ihn einzuloesen (Critique R22,
   * D19). Der Token geht im Koerper, nicht in der URL. `{ data: { valid } }`.
   */
  checkResetToken: (token: string | null) => api.post('/auth/reset-password/check', { token }),
  /**
   * Kann dieser Server einen Passwort-Reset ueberhaupt durchfuehren?
   *
   * Zwei Gruende sprechen dagegen und beide fuehren zu derselben Sackgasse:
   * kein zustellbarer Weg (SMTP oder BASE_URL fehlt) oder gar kein Passwort,
   * das sich zuruecksetzen liesse (SSO als einziger Anmeldeweg, #847). Die
   * beiden Reset-Seiten fragen deshalb nicht nach dem Grund, sondern nach der
   * Faehigkeit - der Server fasst beide in `password_reset_enabled` zusammen.
   *
   * Ein Fehlschlag gilt bewusst als "moeglich": eine kurzzeitig unerreichbare
   * `/version` darf niemanden von seinem Reset aussperren.
   */
  passwordResetAvailable: async (): Promise<boolean> => {
    try {
      return (await api.get('/version'))?.password_reset_enabled !== false;
    } catch {
      return true;
    }
  },
  /**
   * Gibt es auf diesem Server ueberhaupt Passwoerter? (#847)
   *
   * Bewusst eine ANDERE Frage als `passwordResetAvailable`: dort geht es um die
   * Zustellbarkeit einer Mail, hier um die Existenz des Anmeldewegs. Wer einen
   * bereits verschickten Token einloest, braucht keine Mail mehr - eine
   * zwischenzeitlich abgeschaltete SMTP darf ihn deshalb nicht aussperren.
   *
   * Ein Fehlschlag gilt wieder als "ja": der Server prueft ohnehin selbst.
   */
  passwordLoginEnabled: async (): Promise<boolean> => {
    try {
      return (await api.get('/auth/oidc/config'))?.password_login_enabled !== false;
    } catch {
      return true;
    }
  },
  // Einladungen: die ersten drei sind Admin-Routen, die letzten beiden öffentlich
  // (die /join-Seite ruft sie ohne Session auf).
  createInvite: (data: object) => api.post('/auth/invites', data),
  getInvites: () => api.get('/auth/invites'),
  revokeInvite: (id: Id) => api.delete(`/auth/invites/${id}`),
  previewInvite: (token: string) => api.get(`/auth/invites/preview?token=${encodeURIComponent(token)}`),
  acceptInvite: (data: object) => api.post('/auth/invites/accept', data),
};

// --------------------------------------------------------
// E-Mail (SMTP) – Admin-Konfiguration
// --------------------------------------------------------

const email = {
  getConfig: () => api.get('/email/config'),
  saveConfig: (cfg: object) => api.put('/email/config', cfg),
  test: (to?: string) => api.post('/email/test', to ? { to } : {}),
};

const notifications = {
  providers: () => api.get('/notifications/providers'),
  listChannels: () => api.get('/notifications/channels'),
  createChannel: (body: object) => api.post('/notifications/channels', body),
  updateChannel: (id: Id, body: object) => api.put(`/notifications/channels/${id}`, body),
  deleteChannel: (id: Id) => api.delete(`/notifications/channels/${id}`),
  testChannel: (id: Id) => api.post(`/notifications/channels/${id}/test`, {}),
};

// --------------------------------------------------------
// Recipe Providers – Rezept-Mirror-Sync (Mealie, Tandoor, ...)
// --------------------------------------------------------

const recipeProviders = {
  listAccounts: () => api.get('/recipe-providers/accounts'),
  createAccount: (body: object) => api.post('/recipe-providers/accounts', body),
  updateAccount: (id: Id, body: object) => api.patch(`/recipe-providers/accounts/${id}`, body),
  deleteAccount: (id: Id) => api.delete(`/recipe-providers/accounts/${id}`),
  testAccount: (id: Id) => api.post(`/recipe-providers/accounts/${id}/test`, {}),
  syncAccount: (id: Id) => api.post(`/recipe-providers/accounts/${id}/sync`, {}),
  getStatus: () => api.get('/recipe-providers/status'),
};

export { api, auth, email, notifications, recipeProviders, ApiError, isAbortError };
