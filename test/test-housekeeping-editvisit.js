/**
 * Modul: Housekeeping - `?editVisit=<id>` Deep-Link-Fehlerbehandlung (#1139)
 * Zweck: Vorher verschwand jeder Fehler beim Nachladen der Ziel-Besuchsanfrage
 *        in einem leeren `catch` - eine geloeschte, ungueltige oder fremde ID
 *        sah fuer die Person genauso aus wie ein erfolgreicher Link. Dieser
 *        Test deckt die Fehler-Klassifizierung ab - jeder 4xx ausser 429 (404
 *        fehlt, 403 kein Zugriff, 400 z.B. eine verstuemmelte ID) ist ein
 *        Endzustand ohne Retry; 429 (geteilter Rate-Limiter pro IP) darf es
 *        wie ein Server-/Netzwerkfehler erneut versuchen - und das Verhalten
 *        des Deep-Link-Handlers: Toast-Ton, Retry-Angebot, dass ein 4xx nie
 *        die rohe unlokalisierte Servermeldung durchreicht, dass nur der
 *        `editVisit`-Parameter aus der URL entfernt wird (uebrige Parameter,
 *        Hash und `history.state` bleiben), damit ein erneutes Rendern
 *        (Reload, Zurueck-Navigation) den Aufruf nicht wiederholt, und dass
 *        ein vom Router abgebrochenes Signal (Seitenwechsel) URL-Bereinigung,
 *        Toast und Retry stilllegt.
 *
 *        Die Saetze kommen aus der echten Zuordnung (`utils/friendly-error.js`,
 *        `loadErrorSentence`, #1909); `t()` des Loaders gibt den Schluessel
 *        zurueck.
 *
 *        Der Erfolgsfall verzweigt seit #1170 nach `visit.can_edit` zwischen
 *        Bearbeiten- und Berichtsmodal (#1135: wer einen abgerechneten Besuch
 *        nicht aendern darf, bekommt kein Formular, das erst beim Speichern
 *        scheitert). `test-browser-loader.mjs`s `openModal`-Stub reicht seine
 *        Argumente an `globalThis.__openModal` durch (dasselbe Muster wie
 *        `promptModal`/`confirmOverModal`), deshalb laesst sich die Verzweigung
 *        hier direkt pruefen, ohne dass ein echtes DOM noetig waere.
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-housekeeping-editvisit.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageSource } from './page-files.js';
import { litDocument, mountedMarkup } from './lit-markup.js';

globalThis.window = globalThis.window ?? {};
const toastCalls = [];
globalThis.window.yuvomi = {
  showToast: (...args) => toastCalls.push(args),
};
// friendly-error.js liest `navigator.onLine`; ohne Wert hielte es jeden Fehler fuer "offline".
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true, writable: true });

const openModalCalls = [];
globalThis.__openModal = (...args) => openModalCalls.push(args);
// `openVisitEditModal` liest `document.querySelector('.modal-panel')` direkt
// nach dem (gestubbten) `openModal()`-Aufruf, um Nebenverdrahtung anzuschliessen
// (Stundenrechner, Beleg-Datei-Input) - ohne echtes Panel bleibt das `null`.
globalThis.document = globalThis.document ?? { querySelector: () => null };

const replaceStateCalls = [];
// Die URL traegt absichtlich MEHR als den Deep-Link (einen weiteren Parameter,
// einen Hash) und `history.state` ist gesetzt: die Bereinigung darf nur
// `editVisit` entfernen und muss alles andere stehen lassen.
const historyState = { path: '/housekeeping' };
globalThis.history = { state: historyState, replaceState: (...args) => replaceStateCalls.push(args) };
globalThis.location = {
  pathname: '/housekeeping',
  search: '?tab=staff&editVisit=42',
  hash: '#reports',
  href: 'https://yuvomi.test/housekeeping?tab=staff&editVisit=42#reports',
};

const { __test: hk } = /** @type {{ __test: any }} */ (await import('../public/pages/housekeeping/index.ts'));
const { describeDeepLinkError, openVisitFromDeepLink } = hk;

function apiError(status, message = `HTTP ${status}`) {
  const err = new Error(message);
  err.name = 'ApiError';
  err.status = status;
  return err;
}

test('describeDeepLinkError: 404 ist ein Endzustand - kein Retry', () => {
  const { message, offerRetry } = describeDeepLinkError(apiError(404));
  assert.equal(message, 'common.errorNotFound');
  assert.equal(offerRetry, false);
});

test('describeDeepLinkError: ein geloeschter Einsatz sagt den Satz der App, nie den Text des Servers (#1909)', () => {
  // So antwortet GET /housekeeping/visits/:id (server/routes/housekeeping/visits.ts).
  const err = apiError(404, 'Visit not found.');
  err.data = { error: 'Visit not found.', code: 404, reason: 'housekeeping_visit_not_found' };
  const { message, offerRetry } = describeDeepLinkError(err);
  assert.equal(message, 'housekeeping.errorVisitGone');
  assert.equal(offerRetry, false);
});

test('describeDeepLinkError: 403 ist ein Endzustand - kein Retry, keine Besuchsdetails', () => {
  const { message, offerRetry } = describeDeepLinkError(apiError(403));
  assert.equal(message, 'common.errorNoPermission');
  assert.equal(offerRetry, false);
});

test('describeDeepLinkError: eine ungueltige ID (400) ist ein Endzustand - kein Retry, keine rohe Servermeldung', () => {
  const err = apiError(400, 'id must be a positive integer');
  err.data = { error: 'id must be a positive integer', code: 400 };
  const { message, offerRetry } = describeDeepLinkError(err);
  assert.equal(offerRetry, false);
  assert.equal(message, 'common.errorGeneric');
  assert.ok(!message.includes('positive integer'), 'die rohe, unlokalisierte Servermeldung darf nicht durchgereicht werden');
});

test('describeDeepLinkError: Serverfehler darf erneut versucht werden', () => {
  const { offerRetry } = describeDeepLinkError(apiError(500));
  assert.equal(offerRetry, true);
});

test('describeDeepLinkError: 429 (Rate-Limit) darf erneut versucht werden - der Satz "kurz warten"', () => {
  // Der apiLimiter zaehlt pro IP, ein Haushalt hinter einem NAT teilt sich
  // eine - ein 429 ist kein Endzustand fuer diese ID, ein Retry kann gelingen.
  const err = apiError(429, 'Too many requests');
  err.data = { error: 'Too many requests', code: 429 };
  const { message, offerRetry } = describeDeepLinkError(err);
  assert.equal(offerRetry, true);
  assert.equal(message, 'common.errorRateLimited');
});

test('describeDeepLinkError: Netzwerkfehler (kein status) darf erneut versucht werden', () => {
  const { message, offerRetry } = describeDeepLinkError(new Error('Failed to fetch'));
  assert.equal(offerRetry, true);
  assert.equal(message, 'common.loadErrorDescription');
});

test('openVisitFromDeepLink: fehlende Besuchs-ID (404) zeigt Meldung ohne Retry und raeumt die URL', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  globalThis.__apiStub = { get: async () => { throw apiError(404); } };

  await openVisitFromDeepLink('999', { querySelector: () => null });

  assert.equal(replaceStateCalls.length, 1);
  // Chirurgisch, nicht alles: nur `editVisit` faellt weg, der andere Parameter,
  // der Hash und der Router-State (`history.state`) ueberleben die Bereinigung.
  assert.deepEqual(replaceStateCalls[0], [historyState, '', '/housekeeping?tab=staff#reports']);
  assert.equal(replaceStateCalls[0][0], historyState);
  assert.equal(toastCalls.length, 1);
  const [message, type, duration, action] = toastCalls[0];
  assert.equal(message, 'common.errorNotFound');
  assert.equal(type, 'danger');
  assert.equal(duration, undefined);
  assert.equal(action, undefined);
});

test('openVisitFromDeepLink: fremder Besuch (403) zeigt Meldung ohne Retry, keine Besuchsdetails im Toast', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  globalThis.__apiStub = { get: async () => { throw apiError(403); } };

  await openVisitFromDeepLink('7', { querySelector: () => null });

  assert.equal(replaceStateCalls.length, 1);
  assert.equal(toastCalls.length, 1);
  const [message, , , action] = toastCalls[0];
  assert.equal(message, 'common.errorNoPermission');
  assert.equal(action, undefined);
});

test('openVisitFromDeepLink: eine ungueltige ID (400) zeigt eine generische Meldung ohne Retry und raeumt die URL', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  globalThis.__apiStub = {
    get: async () => {
      const err = apiError(400, 'id must be a positive integer');
      err.data = { error: 'id must be a positive integer', code: 400 };
      throw err;
    },
  };

  await openVisitFromDeepLink('not-a-number', { querySelector: () => null });

  assert.equal(replaceStateCalls.length, 1);
  assert.equal(toastCalls.length, 1);
  const [message, type, duration, action] = toastCalls[0];
  assert.equal(message, 'common.errorGeneric');
  assert.equal(type, 'danger');
  assert.equal(duration, undefined);
  assert.equal(action, undefined);
});

test('openVisitFromDeepLink: anderer Fehler bietet ein Retry an, das dieselbe ID erneut abruft', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  let getCalls = 0;
  let lastPath = null;
  globalThis.__apiStub = {
    get: async (path) => {
      getCalls += 1;
      lastPath = path;
      throw apiError(500);
    },
  };

  await openVisitFromDeepLink('13', { querySelector: () => null });

  assert.equal(getCalls, 1);
  assert.equal(lastPath, '/housekeeping/visits/13');
  assert.equal(toastCalls.length, 1);
  const [message, type, duration, action] = toastCalls[0];
  assert.equal(message, 'common.errorServer');
  assert.equal(type, 'danger');
  assert.equal(duration, 6000);
  assert.equal(typeof action.onClick, 'function');

  // Der Retry-Klick fasst dieselbe ID an, ohne dass sie noch aus der URL
  // kommen muss (die URL wurde beim ersten Fehlschlag schon bereinigt).
  await action.onClick();
  assert.equal(getCalls, 2);
  assert.equal(lastPath, '/housekeeping/visits/13');
});

test('openVisitFromDeepLink: 429 (Rate-Limit) bietet ein Retry an, das dieselbe ID erneut abruft', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  let getCalls = 0;
  globalThis.__apiStub = {
    get: async () => {
      getCalls += 1;
      const err = apiError(429, 'Too many requests');
      err.data = { error: 'Too many requests', code: 429 };
      throw err;
    },
  };

  await openVisitFromDeepLink('13', { querySelector: () => null });

  assert.equal(replaceStateCalls.length, 1);
  assert.equal(toastCalls.length, 1);
  const [message, type, duration, action] = toastCalls[0];
  assert.equal(message, 'common.errorRateLimited', 'keine rohe Servermeldung');
  assert.equal(type, 'danger');
  assert.equal(duration, 6000);
  assert.equal(typeof action?.onClick, 'function', '429 ist voruebergehend und muss ein Retry anbieten');

  await action.onClick();
  assert.equal(getCalls, 2);
});

test('openVisitFromDeepLink: Fehler nach Seitenwechsel (Signal abgebrochen) - keine URL-Bereinigung, kein Toast', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  const signal = { aborted: false };
  globalThis.__apiStub = {
    get: async () => {
      // Der Router bricht das Signal ab, WAEHREND der Abruf noch laeuft - die
      // Antwort kommt erst danach. `location`/`history` gehoeren dann schon
      // der naechsten Seite.
      signal.aborted = true;
      throw apiError(500);
    },
  };

  await openVisitFromDeepLink('13', { querySelector: () => null }, signal);

  assert.equal(replaceStateCalls.length, 0, 'kein replaceState gegen die URL der naechsten Seite');
  assert.equal(toastCalls.length, 0, 'kein Toast ueber der falschen Seite');
});

test('openVisitFromDeepLink: Retry-Klick nach Seitenwechsel (Signal abgebrochen) ruft nichts mehr ab', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  let getCalls = 0;
  const signal = { aborted: false };
  globalThis.__apiStub = {
    get: async () => {
      getCalls += 1;
      throw apiError(500);
    },
  };

  await openVisitFromDeepLink('13', { querySelector: () => null }, signal);
  assert.equal(toastCalls.length, 1);
  const [, , , action] = toastCalls[0];

  // Der Retry-Toast lebt bis zu 6 s - laenger als mancher Seitenwechsel.
  signal.aborted = true;
  await action.onClick();
  assert.equal(getCalls, 1, 'nach dem Abbruch darf der Klick keinen zweiten Abruf starten');
  assert.equal(toastCalls.length, 1, 'und keinen weiteren Toast ausloesen');
});

test('openVisitFromDeepLink: Antwort nach Seitenwechsel (Signal abgebrochen) oeffnet kein Modal', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  let modalLookup = false;
  const signal = { aborted: false };
  globalThis.__apiStub = {
    get: async () => {
      signal.aborted = true;
      return { data: { id: 21 } };
    },
  };
  const container = { querySelector: () => { modalLookup = true; return null; } };

  await openVisitFromDeepLink('21', container, signal);

  assert.equal(modalLookup, false, 'das Bearbeiten-Modal darf nicht ueber einer fremden Seite aufgehen');
  assert.equal(toastCalls.length, 0);
});

test('openVisitFromDeepLink: leere Antwort (kein Visit-Payload) zeigt keinen Toast und raeumt die URL nicht auf', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  let modalOpened = false;
  globalThis.__apiStub = {
    get: async () => ({ data: null }), // keine Visit-Nutzlast -> kein Modal-Aufruf, kein echtes DOM noetig
  };
  const container = { querySelector: () => { modalOpened = true; return null; } };

  await openVisitFromDeepLink('21', container);

  assert.equal(modalOpened, false, 'ohne Visit-Daten wird kein Modal-Inhalt gesucht');
  assert.equal(replaceStateCalls.length, 0);
  assert.equal(toastCalls.length, 0);
});

test('openVisitFromDeepLink: can_edit=true oeffnet das Bearbeiten-Modal', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  openModalCalls.length = 0;
  hk.state().workers = [{ id: 7, display_name: 'Maria' }];
  globalThis.__apiStub = {
    get: async () => ({
      data: {
        id: 21, worker_id: 7, can_edit: true, rate_type: 'daily',
        check_in: '2026-09-12T10:00:00Z', daily_rate: 50, extras: 0,
      },
    }),
  };

  await openVisitFromDeepLink('21', { querySelector: () => null });

  assert.equal(openModalCalls.length, 1);
  assert.equal(openModalCalls[0][0].title, 'housekeeping.editVisit');
  assert.equal(toastCalls.length, 0);
});

test('openVisitFromDeepLink: can_edit=false oeffnet den Berichtsmodal statt eines scheiternden Formulars (#1135)', async () => {
  toastCalls.length = 0;
  replaceStateCalls.length = 0;
  openModalCalls.length = 0;
  globalThis.__apiStub = {
    get: async () => ({
      data: {
        id: 22, worker_id: 7, can_edit: false, paid_at: '2026-09-12T10:00:00Z',
        check_in: '2026-09-12T10:00:00Z', daily_rate: 50, extras: 0, total_amount: 50,
        can_mark_paid: false, can_mark_unpaid: false,
      },
    }),
  };

  await openVisitFromDeepLink('22', { querySelector: () => null });

  assert.equal(openModalCalls.length, 1);
  assert.equal(openModalCalls[0][0].title, 'housekeeping.visitReportDetails');
  assert.equal(toastCalls.length, 0);
});

// Der Tag im Bearbeiten-Formular ist der des Haushalts (#1540): `check_in` ist
// ein UTC-Instant, und `check_in.slice(0, 10)` war der UTC-Tag. Ein Besuch am
// 1. Oktober um 00:30 in Berlin stand im Formular am 30. September.
const tzModule = await import('/shared/timezone.js');

async function editFormDay(checkIn, zone) {
  openModalCalls.length = 0;
  hk.state().workers = [{ id: 7, display_name: 'Maria' }];
  globalThis.__apiStub = {
    get: async () => ({ data: { id: 23, worker_id: 7, can_edit: true, rate_type: 'daily', check_in: checkIn, daily_rate: 40, extras: 0 } }),
  };
  tzModule.setDisplayTimeZone(zone);
  try {
    await openVisitFromDeepLink('23', { querySelector: () => null });
  } finally {
    tzModule.setDisplayTimeZone(null);
  }
  // Der Dialog zeichnet per `mount` (lit-html): das Markup, das der Rumpf bekommt.
  const opened = openModalCalls[0]?.[0];
  const content = opened ? mountedMarkup(opened) : '';
  return (/<yuvomi-datepicker name="date"[^>]*value="([^"]*)"/.exec(content) || [])[1];
}

test('#1540 Bearbeiten-Formular: der Besuchstag ist der Tag des Haushalts, nicht der UTC-Tag', async () => {
  assert.equal(await editFormDay('2026-09-30T22:30:00.000Z', 'Europe/Berlin'), '2026-10-01');
  assert.equal(await editFormDay('2026-10-01T02:00:00.000Z', 'America/Los_Angeles'), '2026-09-30');
  // Gegenfall: Haushalt in UTC - der Tag bleibt, was er war.
  assert.equal(await editFormDay('2026-09-30T22:30:00.000Z', 'UTC'), '2026-09-30');
});

// Und das Speichern schickt den vorbelegten Tag als `original_date` mit: ohne
// eingestellte Haushaltszone liest der Server eine andere Uhr als der Browser
// und verschiebt den Besuch um den Abstand zu DIESEM Tag (#1540, Review).
test('#1540 Bearbeiten-Formular: Speichern schickt den vorbelegten Tag als original_date', async () => {
  const puts = [];
  openModalCalls.length = 0;
  hk.state().workers = [{ id: 7, display_name: 'Maria' }];
  globalThis.__apiStub = {
    get: async () => ({ data: { id: 24, worker_id: 7, can_edit: true, rate_type: 'daily', check_in: '2026-09-30T22:30:00.000Z', daily_rate: 40, extras: 0 } }),
    put: async (path, body) => { puts.push({ path, body }); return { data: {} }; },
  };
  tzModule.setDisplayTimeZone('Europe/Berlin');
  try {
    await openVisitFromDeepLink('24', { querySelector: () => null });
    let submit = null;
    const form = { addEventListener: (type, fn) => { if (type === 'submit') submit = fn; } };
    openModalCalls[0][0].onSave({ querySelector: (sel) => (sel === '#housekeeping-visit-form' ? form : null) });
    assert.equal(typeof submit, 'function', 'das Formular muss seinen Submit-Handler anhaengen');
    const elements = { date: { value: '2026-10-05' }, daily_rate: { value: '40' }, extras: { value: '0' } };
    await submit({ preventDefault() {}, currentTarget: { elements, querySelector: () => null } });
  } finally {
    tzModule.setDisplayTimeZone(null);
    delete globalThis.__apiStub;
  }
  assert.equal(puts.length, 1, 'genau ein PUT');
  assert.equal(puts[0].body.date, '2026-10-05');
  assert.equal(puts[0].body.original_date, '2026-10-01', 'der Tag, den das Formular gezeigt hat');
});

// -------------------------------------------------------------------------
// #1997: eine spaete Erfolgsantwort schliesst nur ihren EIGENEN Dialog
// -------------------------------------------------------------------------

// Kommt die Antwort erst, nachdem der Nutzer den Dialog geschlossen und einen
// anderen geoeffnet hat, darf das force-Schliessen nur den eigenen treffen. Ob
// der Slot noch denselben Dialog haelt, entscheidet closeModal({ context }) in
// components/modal.js (am echten Modul gemessen in test-modal-dead-time.js);
// hier zaehlt die Verdrahtung: jeder Weg der Seite, der nach einer Anfrage
// schliesst, reicht den VOR der Anfrage gemerkten Kontext hinein. Gefahren wird
// je Weg der echte Submit-Handler; die schreibende Anfrage wechselt den
// Kontext, wie es ein inzwischen geoeffneter Dialog tut.

/** Oeffnet einen Dialog ueber den Modal-Stub; liefert den Submit des Formulars `formSel`. */
function hkDialog(oeffne, formSel, felder) {
  let opts = null;
  const vorher = globalThis.__openModal;
  globalThis.__openModal = (o) => { opts = o; };
  try { oeffne(); } finally { globalThis.__openModal = vorher; }
  assert.ok(opts, 'der Dialog wurde geoeffnet');
  const handlers = {};
  const element = (sel) => ({
    addEventListener(type, fn) { handlers[`${sel}:${type}`] = fn; },
    querySelector: () => null, querySelectorAll: () => [], setAttribute() {}, removeAttribute() {},
    classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, style: {},
  });
  opts.onSave({ querySelector: element, querySelectorAll: () => [], addEventListener() {} });
  const elements = Object.fromEntries(Object.entries(felder).map(([k, v]) => [k, { value: v, focus() {} }]));
  return () => handlers[`${formSel}:submit`]({ preventDefault() {}, currentTarget: { elements, querySelector: () => null } });
}

const HK_INHALT = {
  // Die Seite zeichnet mit lit-html (utils/lit-draw.ts) in das Dokument ihres Ziels.
  ownerDocument: litDocument,
  isConnected: false, querySelector: () => null, querySelectorAll: () => [],
  replaceChildren() {}, insertAdjacentHTML() {}, appendChild() {}, addEventListener() {},
};
const HK_ERFOLGSWEGE = [
  ['Aufgabe anlegen', () => hkDialog(() => hk.openTaskCreateModal(HK_INHALT), '#housekeeping-task-form',
    { name: 'Fenster', area: 'Wohnzimmer', frequency_days: '14' })],
  ['Aufgabe bearbeiten', () => hkDialog(() => hk.openTaskEditModal({ id: 5, name: 'Fenster', area: 'Wohnzimmer', frequency_days: 14 }, HK_INHALT),
    '#housekeeping-task-edit-form', { name: 'Fenster', area: 'Bad', frequency_days: '7' })],
  ['Einsatz bearbeiten', () => hkDialog(() => hk.openVisitEditModal(
    { id: 24, worker_id: 7, can_edit: true, rate_type: 'daily', check_in: '2026-09-30T08:00:00.000Z', daily_rate: 40, extras: 0 },
    HK_INHALT, { onDone() {} }), '#housekeeping-visit-form', { date: '2026-10-05', daily_rate: '40', extras: '0' })],
  ['Person speichern', () => hkDialog(() => hk.openStaffModal(null, HK_INHALT, { afterSave() {} }), '#housekeeping-worker-form', {
    id: '', display_name: 'Maria', username: '', phone: '', email: '', birth_date: '', rate_type: 'daily', daily_rate: '40',
    hourly_rate: '0', payment_schedule: 'monthly', calendar_color: '', avatar_color: '', notes: '',
  })],
];

test('Erfolg nach Dialogwechsel - jeder Weg schliesst nur mit dem Kontext von VOR der Anfrage (#1997)', async () => {
  const s = hk.state();
  const zuvor = { workers: s.workers, canManageWorkers: s.canManageWorkers, tab: s.tab };
  // Nach dem Schliessen zeichnet die Seite neu - dafuer genuegt das Mini-DOM.
  const { installMiniDom } = await import('./mini-dom.js');
  const deinstalliere = installMiniDom();
  try {
    for (const [name, vorbereiten] of HK_ERFOLGSWEGE) {
      Object.assign(s, { workers: [{ id: 7, display_name: 'Maria' }], canManageWorkers: true, tab: 'staff' });
      const ausloesen = vorbereiten();
      toastCalls.length = 0;
      let kontext = 'eigener-dialog';
      const geschlossen = [];
      const geschrieben = [];
      globalThis.__modalContextId = () => kontext;
      globalThis.__closeModal = (opts) => { geschlossen.push(opts); };
      const schreibe = (verb) => async (path) => {
        geschrieben.push(`${verb} ${path}`);
        kontext = 'ein-anderer-dialog';
        return { data: {} };
      };
      globalThis.__apiStub = { get: async () => ({ data: [] }), post: schreibe('POST'), put: schreibe('PUT'), patch: schreibe('PATCH') };
      try {
        await ausloesen();
        // Das Anlegen startet seinen Lauf ohne ihn abzuwarten (Submit und
        // Vorlagen teilen sich `run`): einmal die Warteschlange leerlaufen lassen.
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.ok(geschrieben.length > 0, `${name}: der Weg schreibt`);
        assert.equal(toastCalls.some(([, art]) => art === 'danger'), false, `${name}: der Erfolg ist kein Fehler (${JSON.stringify(toastCalls)})`);
        assert.equal(geschlossen.length, 1, `${name}: genau ein Schliessen (${JSON.stringify(geschlossen)})`);
        assert.equal(geschlossen[0].force, true, `${name}: force wie bisher`);
        assert.equal(geschlossen[0].context, 'eigener-dialog',
          `${name}: geschlossen wird ohne den Kontext von vor der Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist`);
      } finally {
        delete globalThis.__modalContextId;
        delete globalThis.__closeModal;
        delete globalThis.__apiStub;
      }
    }
  } finally {
    Object.assign(s, zuvor);
    deinstalliere();
  }
});

// R23 S10 (Critique G2 P2/P3): der Besuchsbericht ist ein Leseblatt - kein
// "Abbrechen" ohne Eingabe, dafuer Bearbeiten; das Einchecken meldet sich in
// derselben Form wie das Auschecken; ein Wort fuer den Besuch.
test('R23: Besuchsbericht mit Bearbeiten statt Abbrechen, Einchecken mit Namen, ein Wort "Besuch"', async () => {
  const { readFileSync: read } = await import('node:fs');
  const src = pageSource('housekeeping');
  const fn = src.slice(src.indexOf('function openVisitReportModal('), src.indexOf('function renderStaff('));
  assert.doesNotMatch(fn, /data-action="close-modal">\$\{esc\(t\('common\.cancel'\)\)\}/, 'kein Abbrechen im Leseblatt');
  assert.match(fn, /id="visit-report-edit"/, 'Bearbeiten im Fuss');
  assert.match(fn, /const editable = writable && visit\.can_edit;/, 'nur wo der Server es zugesteht');
  assert.match(fn, /t\('housekeeping\.visitDate'\)/, 'das Datum heisst Besuchsdatum, nicht "Letzter Besuch"');
  assert.match(src, /t\('housekeeping\.checkedInNamed', \{ name: worker\.display_name \}\)/);
  const de = JSON.parse(read(new URL('../public/locales/de.json', import.meta.url), 'utf8')).housekeeping;
  const einsatz = Object.entries(de).filter(([, v]) => /Einsatz|Einsätze/.test(v)).map(([k]) => k);
  assert.deepEqual(einsatz, [], 'die Haushaltshilfe sagt "Besuch" (Reiter "Besuche"), nicht "Einsatz"');
});

// #2258: ein Beleg ueber der Upload-Grenze ist eine Eingabe, die nicht
// durchgeht, kein Fehlschlag des Speicherns. Im try geworfen, ersetzte das
// allgemeine catch den Satz durch `errorSentence(err)` - der Toast sagte nur,
// dass nicht gespeichert wurde. Gefahren wird der echte Submit-Handler mit
// einer Datei, die eine Bytes ueber der Grenze liegt.
test('#2258 Beleg ueber der Upload-Grenze: der Toast nennt die Grenze, nichts geht raus, der Dialog bleibt offen', async () => {
  const { maxUploadBytes, maxUploadMb } = await import('../public/utils/upload-limit.js');
  const s = hk.state();
  const zuvor = { workers: s.workers };
  s.workers = [{ id: 7, display_name: 'Maria' }];
  const geschrieben = [];
  const geschlossen = [];
  globalThis.__apiStub = {
    get: async () => ({ data: [] }),
    post: async (path) => { geschrieben.push(`POST ${path}`); return { data: { id: 1 } }; },
    put: async (path) => { geschrieben.push(`PUT ${path}`); return { data: {} }; },
  };
  globalThis.__closeModal = (opts) => { geschlossen.push(opts); };
  let opts = null;
  const vorher = globalThis.__openModal;
  globalThis.__openModal = (o) => { opts = o; };
  try {
    hk.openVisitEditModal(
      { id: 24, worker_id: 7, can_edit: true, rate_type: 'daily', check_in: '2026-09-30T08:00:00.000Z', daily_rate: 40, extras: 0 },
      HK_INHALT, { onDone() {} },
    );
    assert.ok(opts, 'der Dialog wurde geoeffnet');
    let submit = null;
    const form = { addEventListener: (type, fn) => { if (type === 'submit') submit = fn; } };
    const fileInput = { files: [{ name: 'beleg.pdf', type: 'application/pdf', size: maxUploadBytes() + 1 }] };
    opts.onSave({ querySelector: (sel) => ({ '#housekeeping-visit-form': form, '#housekeeping-receipt-file': fileInput })[sel] ?? null });
    assert.equal(typeof submit, 'function', 'das Formular haengt seinen Submit-Handler an');
    toastCalls.length = 0;
    const elements = { date: { value: '2026-10-05' }, daily_rate: { value: '40', focus() {} }, extras: { value: '0', focus() {} } };
    await submit({ preventDefault() {}, currentTarget: { elements, querySelector: () => null } });
  } finally {
    globalThis.__openModal = vorher;
    delete globalThis.__apiStub;
    delete globalThis.__closeModal;
    Object.assign(s, zuvor);
  }
  assert.deepEqual(toastCalls.map(([msg, art]) => [msg, art]), [[`documents.fileTooLarge${JSON.stringify({ size: maxUploadMb() })}`, 'danger']],
    'der Satz nennt die Grenze statt des allgemeinen Speicher-Satzes');
  assert.deepEqual(geschrieben, [], 'weder Beleg noch Besuch werden geschickt');
  assert.deepEqual(geschlossen, [], 'der Dialog bleibt offen mit der Eingabe');
});
