/**
 * test-browser-loader.mjs - Node.js Custom Loader für Tests
 * Zweck: Browser-absolute Pfade (/foo.js) auf Stubs umleiten, damit
 *        Frontend-Module im Node-Test-Kontext importierbar sind.
 * Verwendung: node --loader ./test-browser-loader.mjs test-xxx.js
 * Dependencies: none
 */

/** The real public/shell/<name>.ts with a stand-in registered that forwards to window.yuvomi. */
/**
 * @param {string} name
 * @param {string} register
 */
function shellStub(name, register) {
  const real = new URL(`../public/shell/${name}.ts`, import.meta.url).href;
  return `
    import { ${register} } from '${real}';
    ${register}(new Proxy({}, { get: (_target, key) => (...args) => globalThis.window?.yuvomi?.[key]?.(...args) }));
    export * from '${real}';
  `;
}

const STUBS = {
  '/sw-register.js': `
    export function clearApiCache() { return globalThis.__clearApiCache?.(); }
    export const UPDATE_RELOAD_DELAY_MS = 200;
    export function onServiceWorkerUpdate() { return () => {}; }
  `,
  '/api.js': `
    // Tests, die eine REIHENFOLGE pruefen (die Antwort kommt NACH der
    // Bearbeitung), brauchen die Kontrolle ueber den Zeitpunkt der Aufloesung.
    // Sie setzen globalThis.__apiStub = { get, patch, ... }; ohne das bleibt es
    // bei der stummen Antwort wie bisher - dasselbe Muster wie __formatLocale
    // weiter unten. Jede Methode steht ausgeschrieben da und nicht als Fabrik:
    // test:frontend-audit liest diesen Stub als TEXT und prueft die Schreibweise
    // "patch: async" samt der auth-Namen. Und KEINE Backticks in diesem
    // Kommentar - der Stub IST ein Template-Literal, ein Backtick darin beendet
    // ihn mitten im Text.
    const viaStub = (name, args, fallback) => (
      typeof globalThis.__apiStub?.[name] === 'function'
        ? globalThis.__apiStub[name](...args)
        : fallback
    );
    export const api = {
      get: async (...a) => viaStub('get', a, { data: null }),
      // Liefert im Echtbetrieb { data, fromCache } - siehe api.js. Der Stub
      // faellt auf 'get' zurueck, damit Suiten, die die Cache-Herkunft gar
      // nicht pruefen, nichts davon wissen muessen.
      getWithSource: async (...a) => (
        typeof globalThis.__apiStub?.getWithSource === 'function'
          ? globalThis.__apiStub.getWithSource(...a)
          : { data: await viaStub('get', a, { data: null }), fromCache: false }
      ),
      post: async (...a) => viaStub('post', a, { data: null }),
      put: async (...a) => viaStub('put', a, { data: null }),
      patch: async (...a) => viaStub('patch', a, { data: null }),
      delete: async (...a) => viaStub('delete', a, { data: null }),
      rawPost: async (...a) => viaStub('rawPost', a, { data: null }),
    };
    export const auth = {
      login: async (...a) => viaStub('login', a, { user: null }),
      loginWithPasskey: async (...a) => viaStub('loginWithPasskey', a, { user: null }),
      me: async (...a) => viaStub('me', a, { user: null }),
      getUsers: async () => ({ data: [] }),
      logout: async () => ({ ok: true }),
      updateProfile: async () => ({ user: null }),
      // Das Ende des Rundgangs der Uebersicht vermerkt ihn am Konto
      // (test:first-steps faehrt den Rundgang bis zum Ende).
      markOnboardingSeen: async (...a) => viaStub('markOnboardingSeen', a, { ok: true }),
      // Die 2FA-Karte im Konto-Blatt (test:account-form-errors, #3002): nach
      // dem Einschalten und nach neuen Codes zeichnet sie den Verlauf neu.
      enableTwoFactor: async (...a) => viaStub('enableTwoFactor', a, { data: null }),
      regenerateRecoveryCodes: async (...a) => viaStub('regenerateRecoveryCodes', a, { data: null }),
    };
    export const email = {
      getConfig: async () => ({ data: null }),
      saveConfig: async () => ({ data: null }),
      test: async () => ({ data: null }),
    };
    export const notifications = {
      providers: async () => ({ data: [] }),
      listChannels: async () => ({ data: [] }),
      createChannel: async () => ({ data: null }),
      updateChannel: async () => ({ data: null }),
      deleteChannel: async () => ({ data: null }),
      testChannel: async () => ({ data: null }),
    };
    export const recipeProviders = {
      listAccounts: async () => ({ data: [] }),
      createAccount: async () => ({ data: null }),
      updateAccount: async () => ({ data: null }),
      deleteAccount: async () => ({ data: null }),
      testAccount: async () => ({ data: null }),
      syncAccount: async () => ({ data: null }),
      getStatus: async () => ({ data: [] }),
    };
    export const isAbortError = (err) => err?.name === 'AbortError';
  `,
  '/i18n.js': `
    export const t = (key, values = {}) => {
      // Wer echte Saetze braucht (der Intervall-Satz waehlt seine Pluralform an
      // der Vorlage, R24 S4), setzt globalThis.__tDict auf flache Schluessel ->
      // Text; Platzhalter werden wie im Original eingesetzt, unbekannte bleiben.
      const dict = globalThis.__tDict;
      if (dict && Object.prototype.hasOwnProperty.call(dict, key)) {
        return String(dict[key]).replace(/[{][{]([a-zA-Z0-9_]+)[}][}]/g, (m, name) => (values && name in values ? String(values[name]) : m));
      }
      if (!values || Object.keys(values).length === 0) return key;
      return key + JSON.stringify(values);
    };
    export const initI18n = async () => {};
    export const whenI18nReady = async () => {};
    export const setLocale = async () => {};
    export const pickLocale = () => globalThis.__locale ?? 'de';
    // Wie __formatLocale: Tests, die lokalisierte Monatsnamen pruefen, setzen
    // globalThis.__locale; ohne das bleibt es bei 'de'.
    export const getLocale = () => globalThis.__locale ?? 'de';
    // Die Format-Locale ist im Browser eine Einstellung des Haushalts und
    // entscheidet ueber Ziffernsystem, Dezimaltrenner und Gruppierung. Tests, die
    // genau das pruefen (utils/money.ts und alles, was dessen Umschrift nutzt),
    // setzen globalThis.__formatLocale; ohne das bleibt es bei 'de' wie bisher.
    export const getFormatLocale = () => globalThis.__formatLocale ?? 'de';
    export const getDateFormat = () => globalThis.__dateFormat ?? 'mdy';
    export const getNumberFormat = (options = {}) =>
      new Intl.NumberFormat(globalThis.__formatLocale ?? 'de', options);
    // Wert mit Einheit: das Wort aus der UI-Sprache (__locale), die Zahl aus der
    // Region (__formatLocale) - dieselbe Rechnung wie formatUnit() in
    // public/i18n.js. Ein Nachbau, weil das Original die Sprache aus seinem
    // eigenen Modulzustand liest und nicht aus __locale. Damit er nicht still
    // auseinanderlaeuft, fuehrt test:region-presets Original und Stub ueber
    // dieselben Sprach- und Regionspaare.
    export const formatUnit = (value, unit, options = {}) => {
      const { unitDisplay, ...digits } = options;
      const parts = new Intl.NumberFormat(globalThis.__locale ?? 'de', {
        ...digits, style: 'unit', unit, unitDisplay,
      }).formatToParts(value);
      const numeric = (part) => ['minusSign', 'plusSign', 'integer', 'group', 'decimal', 'fraction'].includes(part.type);
      let first = parts.findIndex(numeric);
      if (first === -1) return parts.map((part) => part.value).join('');
      const last = parts.findLastIndex(numeric);
      while (first > 0 && parts[first - 1].type === 'literal'
        && /^[\\u061c\\u200e\\u200f]+$/.test(parts[first - 1].value)) first--;
      return [
        ...parts.slice(0, first).map((part) => part.value),
        new Intl.NumberFormat(globalThis.__formatLocale ?? 'de', digits).format(value),
        ...parts.slice(last + 1).map((part) => part.value),
      ].join('');
    };
    export const getSupportedLocales = () => globalThis.__supportedLocales ?? ['de', 'en'];
    export const formatDate = (d) => String(d);
    // Tag+Monat und volles Datum sehen im Stub gleich aus. Wer pruefen will,
    // WELCHES von beiden gerufen wurde (relativeDateLabel), setzt
    // globalThis.__formatDayMonth - dasselbe Muster wie __locale.
    export const formatDayMonth = (d) => (globalThis.__formatDayMonth ?? String)(d);
    // Monat und Jahr in der Reihenfolge der Sprache (__locale), gregorianisch.
    // Ein Nachbau wie formatUnit; test:region-presets fuehrt ihn gegen das
    // Original.
    export const formatMonthYear = (year, month, { month: monthStyle = 'long' } = {}) => {
      const y = Number(year);
      const m = Number(month);
      if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return '';
      const locale = globalThis.__locale ?? 'de';
      const text = new Intl.DateTimeFormat(locale, {
        month: monthStyle === 'short' ? 'short' : 'long', year: 'numeric', timeZone: 'UTC', calendar: 'gregory',
      }).format(new Date(Date.UTC(y, m - 1, 1)));
      const [first = ''] = text;
      return first.toLocaleUpperCase(locale) + text.slice(first.length);
    };
    // Wer pruefen will, DASS ein Wert durch den Formatierer geht und wie er
    // danach aussieht, setzt globalThis.__formatTime (etwa auf das Original
    // aus public/i18n.js) - dasselbe Muster wie __formatDayMonth.
    export const formatTime = (d) => (globalThis.__formatTime ?? String)(d);
    export const getTimeFormat = () => '24h';
    // Wochenstart des Haushalts (#2533): wie im Original 'monday', ausser ein
    // Test setzt globalThis.__weekStart - dasselbe Muster wie __locale.
    export const getWeekStart = () => globalThis.__weekStart ?? 'monday';
    export const setWeekStart = (value) => { globalThis.__weekStart = value; };
    // Das Uhrzeit-Suffix der Locale („Uhr"): leer wie in den meisten Sprachen,
    // ausser ein Test setzt globalThis.__timeSuffix - dasselbe Muster wie
    // __locale. So laesst sich pruefen, WO es steht, nicht nur, dass nichts
    // steht.
    export const timeSuffix = () => globalThis.__timeSuffix ?? '';
    export const dateInputPlaceholder = () => 'YYYY-MM-DD';
    export const formatDateInput = (d) => String(d ?? '');
    export const parseDateInput = (d) => String(d ?? '');
    export const isDateInputValid = () => true;
    export const formatTimeInput = (d) => String(d ?? '');
    export const parseTimeInput = (d) => String(d ?? '');
    export const timeInputPlaceholder = () => 'HH:MM';
  `,
  '/rrule-ui.js': `
    // Suiten, die pruefen wollen, WO ein Dialog die Wiederholung hinstellt,
    // setzen globalThis.__renderRRuleFields - dasselbe Muster wie __apiStub.
    export const renderRRuleFields = (...args) => globalThis.__renderRRuleFields?.(...args) ?? '';
    // Dieselbe Form wie das Original, das immer { refreshMonthdayHint,
    // refreshStartDate } zurueckgibt: der Kalender-Dialog haengt es an sein
    // Startdatum, und ein leerer Rueckgabewert liess jede Suite sterben, die
    // wireEventForm FAEHRT.
    // Wer pruefen will, WAS ein Dialog dem Widget mitgibt und wann er es
    // nachziehen laesst, setzt globalThis.__bindRRuleEvents und liefert dieselbe Form.
    export const bindRRuleEvents = (...args) => globalThis.__bindRRuleEvents?.(...args)
      ?? ({ refreshMonthdayHint: () => {}, refreshStartDate: () => {} });
    // Das leere Objekt ist fuer jede Suite richtig, die nur das MARKUP prueft -
    // aber es hat kein 'valid_until', und jeder Formular-Handler, der die
    // Wiederholung mitliest, bricht damit sofort mit "invalidDate" ab. Suiten,
    // die einen Handler wirklich FAHREN, setzen globalThis.__rruleValues -
    // dasselbe Muster wie __apiStub in /api.js.
    export const getRRuleValues = () => globalThis.__rruleValues ?? ({});
    export const describeRRule = () => '';
    // Wer die Verdrahtung der Detailzeile pruefen will, setzt globalThis.__recurrenceRow.
    export const recurrenceRow = (...args) => globalThis.__recurrenceRow?.(...args) ?? ({ icon: 'repeat', label: '', value: '' });
    // Wer sehen will, DASS ein Dialog das Einheitenwort hier holt, setzt globalThis.__intervalUnitLabel.
    export const intervalUnitLabel = (...args) => globalThis.__intervalUnitLabel?.(...args) ?? '';
  `,
  '/components/modal/index.ts': `
    // Dialogregel Erstfokus (Critique R24 S3): wie das Original, rein.
    export const dialogInitialFocus = (isEdit, required = 'first-field') => (isEdit ? 'edit' : required);
    // Like the original, openModal() returns the handle of THIS dialog (phase 4,
    // B3): close() closes this dialog, so it carries the context of the open,
    // not the one of the moment it is called (#1997). A suite that returns a
    // handle of its own from __openModal gets that one.
    export const openModal = (...args) => {
      const own = globalThis.__openModal?.(...args);
      if (own && typeof own === 'object' && typeof own.close === 'function') return own;
      const context = contextId();
      return {
        signal: new AbortController().signal,
        close: async (opts = {}) => globalThis.__closeModal?.({ ...opts, context }),
        isOpen: () => isOwnContext(context),
      };
    };
    // Whether a form waits under a question; a suite sets globalThis.__modalParked = true.
    export const isModalParked = () => globalThis.__modalParked === true;
    // Suiten, die pruefen wollen, OB und WANN ein Handler schliesst (das
    // Formular bleibt nach einem Abbrechen offen), setzen globalThis.__closeModal.
    // Liefert, was der Haken liefert: das Original sagt mit false, dass das
    // Verwerfen abgelehnt wurde und der Dialog stehen bleibt.
    // Der Kontext kommt als seine Kennung an (__modalContextId), nicht als das
    // Objekt von captureModalContext(): die Suiten vergleichen die Kennung.
    export const closeModal = async (...args) => globalThis.__closeModal?.(...args.map((arg) => (
      arg?.context?.contextId === undefined ? arg : { ...arg, context: arg.context.contextId }
    )));
    // Wer die Rueckfrage selbst sehen will (Titel, Optionen, Antwort), setzt
    // globalThis.__confirmModal - dasselbe Muster wie __apiStub in /api.js.
    export const confirmModal = async (...args) => (
      typeof globalThis.__confirmModal === 'function' ? globalThis.__confirmModal(...args) : true
    );
    export const confirmOverModal = async (...args) => globalThis.__confirmOverModal?.(...args) ?? true;
    // Wer ein VERZOEGERTES Schliessen nachstellt (mobil: Animation bis 400 ms),
    // setzt globalThis.__whenModalClosed; ohne das ist das Modal sofort zu.
    export const whenModalClosed = async (...args) => globalThis.__whenModalClosed?.(...args);
    // Wie das Original ohne offenes Modal: ask() oeffnet den Dialog (ueber
    // openModal, also __openModal) und liefert die Antwort. Wer sehen will,
    // DASS eine Frage ueber dem Formular gestellt wird statt es zu ersetzen,
    // setzt globalThis.__askOverModal und bekommt ask in die Hand.
    export const askOverModal = async (ask) => (
      typeof globalThis.__askOverModal === 'function' ? globalThis.__askOverModal(ask) : ask()
    );
    // Ohne Stub bricht die Auswahl ab (null) - dann sendet KEIN Aufrufer etwas,
    // auch mit Schreibrecht nicht. Wer den Weg hinter der Auswahl messen will
    // (Ordner oder Dokumente verschieben), setzt globalThis.__selectModal und
    // bekommt Titel und Optionen - dasselbe Muster wie __promptModal.
    export const selectModal = async (...args) => (
      typeof globalThis.__selectModal === 'function' ? globalThis.__selectModal(...args) : null
    );
    // Der Tausch selbst muss laufen, genau einmal und synchron. Wer die
    // Dirty-Basis dahinter messen will, haengt die ECHTE Funktion aus
    // components/modal/dirty.ts an globalThis.__swapFieldsKeepingDirtyBase.
    export const swapFieldsKeepingDirtyBase = (panel, swap) => (
      typeof globalThis.__swapFieldsKeepingDirtyBase === 'function'
        ? globalThis.__swapFieldsKeepingDirtyBase(panel, swap)
        : swap()
    );
    const contextId = () => globalThis.__modalContextId?.() ?? 'test-modal-context';
    // Wie das Original mit isOpen(), hier an der Kennung (isOwnContext).
    export const captureModalContext = () => {
      const id = contextId();
      // signal faellt wie im Original, sobald ein anderer Dialog den Platz hat.
      return { contextId: id, isOpen: () => isOwnContext(id), signal: { get aborted() { return !isOwnContext(id); } } };
    };
    // Der Oeffnungswunsch mit Signal (Phase 3, E4): ein Platz in der Reihe der
    // Wuensche, nur der neueste gilt (#1997, Codex an #2132). Er faellt bei einem
    // neueren Wunsch und wenn __modalContextId wechselt (ein anderer Dialog, eine
    // andere Seite) - beim Lesen. Wer einen Abbruch selbst
    // ausloesen will, bekommt den Controller ueber globalThis.__modalWish.
    let openIntent = 0;
    export const beginModalOpen = () => {
      const intent = ++openIntent;
      const openContext = contextId();
      const controller = new AbortController();
      globalThis.__modalWish?.(controller);
      const stale = () => intent !== openIntent
        || (globalThis.__modalContextId?.() !== undefined && globalThis.__modalContextId() !== openContext);
      return {
        get aborted() { if (!controller.signal.aborted && stale()) controller.abort(); return controller.signal.aborted; },
        get reason() { return controller.signal.reason; },
        addEventListener: (...args) => controller.signal.addEventListener(...args),
        removeEventListener: (...args) => controller.signal.removeEventListener(...args),
      };
    };
    // Ob der festgehaltene Dialog noch offen ist (#1997). Wer die spaete
    // Antwort messen will, setzt globalThis.__isOwnModalOpen. Sonst wie das
    // Original: hat __modalContextId inzwischen gewechselt (ein anderer Dialog
    // hat den Slot), ist der eigene nicht mehr offen; ohne Sonde: ja.
    const isOwnContext = (context) => {
      if (typeof globalThis.__isOwnModalOpen === 'function') return globalThis.__isOwnModalOpen(context);
      const current = globalThis.__modalContextId?.();
      return current === undefined || typeof context !== 'string' || current === context;
    };
    export const promptModal = async (...args) => globalThis.__promptModal?.(...args) ?? null;
  `,
  // Focus and field errors live beside the dialog (phase 4, M5). Its own parts import them
  // relatively and keep the originals.
  '/components/dialog-focus.ts': `
    // Die letzte Eingabe (Taste oder Zeiger); wer den Tastaturweg meint, setzt
    // globalThis.__lastInputKeyboard = true.
    export const lastInputWasKeyboard = () => globalThis.__lastInputKeyboard === true;
    export const focusFirstField = () => null;
    // Wer sehen will, OB eine Seite den Fokus nach dem Neuzeichnen
    // zuruecktraegt, setzt globalThis.__refocusAfterRender.
    export const refocusAfterRender = () => { globalThis.__refocusAfterRender?.(); };
    // Wer sehen will, OB ein Neuzeichnen den Fokus mitnimmt, setzt
    // globalThis.__renderKeepingFocus (bekommt den Neuaufbau mitgeliefert).
    export const renderKeepingFocus = (render) => { globalThis.__renderKeepingFocus?.(render); render(); return null; };
    export const forgetRestore = () => {};
    // Die Fokus-Merker der Detailansicht (Popover): ohne Browser nichts zu merken.
    export const rememberFocus = () => null;
    export const restoreFocusAfterClose = () => {};
  `,
  '/components/form-feedback.ts': `
    export const wireBlurValidation = () => {};
    // Suiten, die pruefen wollen, WO ein Handler einen Fehler meldet (statt zu
    // speichern), setzen globalThis.__reportFieldError - dasselbe Muster wie
    // __apiStub in /api.js. Ohne das bleibt es beim stummen false.
    export const reportFieldError = (...args) => {
      globalThis.__reportFieldError?.(...args);
      return false;
    };
    // Das Gegenstueck: wer sehen will, dass ein Handler einen alten
    // Feldfehler raeumt, setzt globalThis.__clearFieldError.
    export const clearFieldError = (...args) => {
      globalThis.__clearFieldError?.(...args);
    };
    // Wie das Original (components/form-feedback.ts): alle Eintraege mit Feld, je Feld
    // der erste - ueber __reportFieldError gemeldet, in der Reihenfolge der
    // Liste (eine Dokumentreihenfolge kennt der Stub nicht).
    export const reportFieldErrors = (errors) => {
      const seen = new Set();
      let any = false;
      for (const entry of errors ?? []) {
        if (!Array.isArray(entry) || !entry[0] || seen.has(entry[0])) continue;
        seen.add(entry[0]);
        any = true;
        globalThis.__reportFieldError?.(entry[0], entry[1]);
      }
      return any;
    };
    // Die Regeln des Markups (components/form-feedback.ts, Critique R21): das Original
    // liest den ValidityState der Felder - die Attrappen-Panels der Suiten
    // haben keinen, also meldet der Stub nichts. Wer den Weg messen will,
    // setzt globalThis.__constraintErrors.
    export const constraintErrors = (...args) => (
      typeof globalThis.__constraintErrors === 'function' ? globalThis.__constraintErrors(...args) : []
    );
    export const validateAll = () => true;
    // Gibt eine FUNKTION zurueck wie das Original - der Aufrufer haelt sie als
    // stop() fest und ruft sie im Fehlerpfad. Ein leeres Objekt hier liess jeden
    // Test sterben, der genau diesen Pfad faehrt, und zwar an einem TypeError
    // statt an der Sache, die er messen wollte. Den Knopfzustand baut der Stub
    // bewusst NICHT nach: wer ihn pruefen will, wuerde sonst den Stub messen.
    // Wer den Riegel gegen den zweiten Tipp sehen will, setzt globalThis.__btnLoading.
    export const btnLoading = (btn) => globalThis.__btnLoading?.(btn) ?? (() => {});
    export const btnSuccess = () => {};
    export const btnError = () => {};
  `,
  // The parts of the dialog that single callers import (phase 4, M3); the folder itself imports
  // them relatively and keeps the originals.
  '/components/modal/advanced-section.ts': `
    // Wer wissen will, OB ein Abschnitt aufgeklappt aufgeht, setzt
    // globalThis.__advancedSection und bekommt Inhalt UND Optionen - die
    // Entscheidung trifft der Aufrufer, und hier kaeme sie sonst nie an.
    export const advancedSection = (inner = '', options = {}) => (
      typeof globalThis.__advancedSection === 'function'
        ? globalThis.__advancedSection(inner, options)
        : String(inner)
    );
  `,
  '/components/modal/footer.ts': `
    export const mountFooter = (...args) => globalThis.__mountFooter?.(...args) ?? null;
    export const decorateFooterDelete = () => [];
    export const updateHeaderAction = () => null;
  `,
  '/components/modal/dock.ts': `
    // Wer sehen will, WOHIN ein Formular sich legt (R19, Bearbeiten in der
    // Detailspalte), setzt globalThis.__dockNextModal.
    export const dockNextModal = (...args) => globalThis.__dockNextModal?.(...args);
  `,
  '/components/modal/dirty.ts': `
    export const refreshDirtySnapshot = () => { globalThis.__refreshDirtySnapshot?.(); };
  `,
  '/components/modal/lifecycle.ts': `
    // Der Router reicht hier sein Seitensignal herein; ohne Router nichts zu tun.
    export const bindModalsToPage = () => {};
    export const leaveModalRoute = () => {};
  `,
  '/components/detail-view/index.ts': `
    // Tests, die pruefen wollen, WELCHE Bedienelemente ein Aufrufer anbietet -
    // die Statusknoepfe der Aufgaben-Leseansicht etwa -, setzen
    // globalThis.__openDetailView und bekommen die Optionen in die Hand,
    // dasselbe Muster wie __apiStub in /api.js. Ohne das bleibt es beim stummen
    // Rueckgabewert wie bisher. Ein Guard ueber den QUELLTEXT der Ansicht
    // taete es hier nicht: er sieht eine Aktionsliste, die gebaut wird, nicht
    // eine, die auch bei diesem Status herauskommt.
    export const openDetailView = (options) => {
      globalThis.__openDetailView?.(options);
      // Wer sehen will, was ein Aufrufer NACHTRAEGT, setzt globalThis.__updateDetailView.
      return { update: (sections) => { globalThis.__updateDetailView?.(sections, options); return true; }, isOpen: () => true };
    };
    export const closeDetailView = () => {};
    // R21 D7: Sprung aus der Leseansicht in ein anderes Modul - hier nur Merker.
    export const leaveDetailTo = (url) => { globalThis.__leftDetailTo = url; };
    // Dieselbe Regel wie im Original (R19): Bearbeiten als der eine
    // Primaerknopf am Ende, andere Primaerknoepfe treten zurueck.
    export const withPrimaryEdit = (actions = [], edit = null) => {
      const list = (actions ?? []).filter(Boolean);
      if (!edit) return list;
      return [...list.map((a) => (a.variant === 'primary' ? { ...a, variant: 'secondary' } : a)), { icon: 'pencil', ...edit, variant: 'primary' }];
    };
    // Der Fuss als schlichte Knopfreihe - genug fuer Tests, die nach einer
    // id oder einem Primaerknopf fragen.
    export const detailFooterEl = (actions = []) => {
      const visible = (actions ?? []).filter((a) => a && !a.hidden);
      if (!visible.length || typeof document === 'undefined') return null;
      const footer = document.createElement('div');
      footer.className = 'detail-view__footer';
      for (const action of visible) {
        const btn = document.createElement('button');
        btn.className = 'btn btn--' + (action.variant ?? 'secondary');
        if (action.id) btn.id = action.id;
        btn.textContent = action.label ?? '';
        if (typeof action.onClick === 'function') btn.addEventListener('click', () => {
          // Wie das Original (R19): das Formular legt sich in die Detailspalte.
          if (action.dock) globalThis.__dockNextModal?.(btn.closest('.split-view__detail'));
          action.onClick({ close: () => {}, button: btn });
        });
        footer.appendChild(btn);
      }
      return footer;
    };
    export const visibilityRow = () => ({ icon: 'users', label: '', value: '' });
    export const assignedRow = (...args) => globalThis.__assignedRow?.(...args) ?? { icon: 'user', label: '', value: '' };
  `,
  '/utils/stagger.ts': `
    export const stagger = () => {};
    // Zeichen in Sicht-Reihenfolge (R22): wer sehen will, WIE eine Seite
    // zeichnen laesst, setzt globalThis.__iconStub; das Original haelt test:ux-utils.
    export const drawIconsInSightOrder = (listEl, opts) => { globalThis.__iconStub?.(listEl, opts); };
  `,
  '/utils/tactile.ts': `
    // Suiten, die pruefen wollen, WANN eine Seite vibriert (im Moment des
    // Tipps, nicht nach der Serverantwort), setzen globalThis.__vibrateStub.
    export const vibrate = (pattern) => { globalThis.__vibrateStub?.(pattern); };
    // Im Test gibt es keine Animation, die ausspielen koennte - der Aufrufer
    // awaitet das Ergebnis, also loest der Stub sofort auf.
    // Suiten, die die Quittung eines Tipps messen, setzen
    // globalThis.__acknowledgeCheckStub = (el, opts) => {}.
    export const acknowledgeCheck = (el, opts) => { globalThis.__acknowledgeCheckStub?.(el, opts); return Promise.resolve(); };
    // Ohne Layout kein Ladezustand am Knopf: nur die Arbeit selbst.
    export const withBusy = (_el, work) => work();
    // Reine Pruefung ohne DOM - der Stub rechnet wie das Original.
    export const isImeComposing = (event) => Boolean(event?.isComposing || event?.keyCode === 229);
  `,
  '/utils/scroll-fade.ts': `
    // Wer pruefen will, WELCHE Leiste den Scroll-Fade bekommt, setzt
    // globalThis.__scrollFadeStub = (el, opts) => {}; gibt er ein Objekt zurueck,
    // bekommt die Seite dieses als Griff (wer das Abraeumen messen will).
    export const wireScrollFade = (el, opts) => {
      const own = globalThis.__scrollFadeStub?.(el, opts);
      return own && typeof own === 'object' ? own : { update: () => {}, destroy: () => {} };
    };
  `,
  '/utils/undo-delete.ts': `
    // Tests, die das Undo-Fenster selbst schliessen oder zuruecknehmen wollen,
    // setzen globalThis.__undoStub = (opts) => {} und bekommen commit/restore
    // in die Hand - dasselbe Muster wie __apiStub in /api.js.
    export const scheduleUndoableDelete = (opts) => { globalThis.__undoStub?.(opts); };
    // Die Quittung einer Statusaktion (R23, D6): dieselbe Form wie das Original,
    // damit ein Test am showToast-Stub Satz und Rueckgaengig in die Hand bekommt.
    // Seit R24 mit pending (Quittung im Tipp) und update (Satz nachtragen).
    export const offerUndo = ({ message, undo, onError, label, duration = 5000, pending = null, scope = null }) => {
      const run = async () => {
        if (pending) { try { await pending; } catch { return; } }
        try { await undo(); } catch (err) { onError?.(err); }
      };
      const handle = {};
      const shown = globalThis.window?.yuvomi?.showToast?.(message, 'default', duration, label ? { label, onClick: run } : run, { scope, handle }) === true;
      return { shown, update: (text) => { handle.setMessage?.(text); globalThis.__offerUndoUpdate?.(text); } };
    };
  `,
  '/utils/collapse.ts': `
    // Austritt und Aufziehen (Abhaken, Gruppen) - ohne Layout gibt es nichts
    // zu bewegen, der Aufrufer wartet nur auf das Ende.
    // Wer sehen will, WANN eine Zeile zu gehen beginnt, setzt globalThis.__collapseOutStub = (el) => {};
    // gibt er ein Promise zurueck, dauert das Ausklappen bis dahin.
    export const collapseOut = (el) => Promise.resolve(globalThis.__collapseOutStub?.(el));
    // Wer sehen will, WELCHE Zeile einzieht, setzt globalThis.__expandIn.
    export const expandIn = (el) => { globalThis.__expandIn?.(el); return Promise.resolve(); };
    // Token-Leser ohne Stylesheet: der Rueckfall ist der Wert (utils/flip.ts).
    // Region auf-/zuklappen: ohne Layout bleibt nur der Zustand selbst (hidden).
    // Wer sehen will, DASS geklappt wird, setzt globalThis.__motionStub (wie swapContent).
    export const toggleRegion = (region, open) => { globalThis.__motionStub?.('toggleRegion', region, open); if (region) region.hidden = !open; return Promise.resolve(); };
  `,
  '/utils/chart-motion.ts': `
    // Balken wachsen lassen: ohne Layout nichts zu tun, der Endwert steht im Markup.
    export const growBars = () => 0;
    export const drawChartOnce = () => 0;
  `,
  '/utils/motion-tokens.ts': `
    export const durationToken = (name, fallback) => fallback;
    export const easingToken = (name, fallback = 'ease-out') => fallback;
  `,
  '/utils/collapsing-header.ts': `
    // Den Kopf mit der Flaeche falten (Telefon-Monat): ohne Shell-Kopf nichts zu tun.
    // Wer pruefen will, OB die Seite fragt, setzt globalThis.__headCollapse.
    export const requestHeadCollapse = (toolbar, collapsed) => { globalThis.__headCollapse?.(toolbar, collapsed); };
  `,
  // Inhaltswechsel und Listenbewegung (R16): ohne Layout gibt es nichts zu
  // bewegen - der Tausch selbst muss trotzdem laufen, genau einmal und
  // synchron. Die Originale importieren motion-tokens.ts, collapse.ts, stagger.ts RELATIV und bekaemen hier das
  // echte statt des Stubs darueber; test:motion faehrt sie ungestubbt.
  // Suiten, die pruefen wollen, OB und WIE eine Seite den Uebergang anfragt,
  // setzen globalThis.__motionStub = (name, ...args) => {}.
  '/utils/content-swap.ts': `
    export const SWAP_SHIFT_PX = 8;
    export const SWAP_FROM_OPACITY = 0.4;
    export function swapContent(host, update, opts = {}) {
      globalThis.__motionStub?.('swapContent', host, opts);
      if (typeof update === 'function') update();
      return null;
    }
    export const REGION_NAME = 'region-swap';
    export function canSwapRegion() { return false; }
    export function regionSwapType(d) { return d > 0 ? 'region-forward' : d < 0 ? 'region-back' : 'region-fade'; }
    export async function swapRegion(host, update, opts = {}) {
      globalThis.__motionStub?.('swapRegion', host, opts);
      if (typeof update === 'function') await update();
      return { transition: false, finished: Promise.resolve() };
    }
  `,
  '/utils/list-motion.ts': `
    export function redrawList(host, render, opts = {}) {
      globalThis.__motionStub?.('redrawList', host, opts);
      render();
      return { first: false, entered: 0, moved: 0 };
    }
    export function collapseRow(row, opts = {}) {
      globalThis.__motionStub?.('collapseRow', row, opts);
      return Promise.resolve();
    }
  `,
  '/utils/html.js': `
    export const esc = (value) => String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
    // Wer pruefen will, DASS ein Ort durch den Formatierer geht, setzt
    // globalThis.__fmtLocation - dasselbe Muster wie __formatTime.
    export const fmtLocation = (value) => (globalThis.__fmtLocation ?? String)(value ?? '');
    // Der Pflichtstern (R16): dieselbe Zeichenkette wie in public/utils/html.js;
    // test-frontend-audit.js haelt das Original fest.
    export const REQUIRED_MARK = '<span class="required-marker" aria-hidden="true"> *</span>';
    // Rechnet wie das Original (test:detail-view prueft es dort).
    export const externalHref = (value) => {
      const url = String(value ?? '').trim();
      // Doppelte Backslashes: der Stub ist ein Template-Literal.
      return /^https?:\\/\\/\\S/i.test(url) ? url : '';
    };
    // Wie __renderUserMultiSelect weiter unten: Suiten, die pruefen wollen, WAS
    // ein Aufrufer dem Markdown-Renderer uebergibt (die Checklisten-Optionen
    // etwa), setzen globalThis.__renderMarkdownLight. Ohne das bleibt es beim
    // durchgereichten Text wie bisher - der Stub soll nicht die halbe
    // Markdown-Umschrift nachbauen.
    export const renderMarkdownLight = (value, options) => (
      typeof globalThis.__renderMarkdownLight === 'function'
        ? globalThis.__renderMarkdownLight(value, options)
        : String(value ?? '')
    );
  `,
  '/utils/sortable.ts': `
    // Suiten, die pruefen wollen, WORAUF eine Seite das Ziehen ueberhaupt
    // einhaengt, setzen globalThis.__sortableCalls auf ein Array und bekommen
    // je Aufruf das Element und die Optionen - dasselbe Muster wie __apiStub in
    // /api.js. Der Riegel, den das misst, ist nicht im Markup zu sehen: eine
    // Ablegezone, die gar nicht erst verdrahtet wird, sieht im HTML aus wie
    // jede andere.
    export const isDragActive = () => false;
    // Der Merker der Dialog-Instanzen (#2152): reicht an makeSortable unten
    // durch, damit __sortableCalls auch diese Aufrufe sieht. Sein eigenes
    // Verhalten misst test:manager-endzone am echten Modul. Wer sehen will, WANN
    // eine Seite ihren Merker fuellt und freigibt, setzt globalThis.__sortableSetLog
    // auf ein Array und bekommt 'add' und 'clear' in ihrer Folge.
    export const sortableSet = () => ({
      add: (listEl, opts) => {
        if (Array.isArray(globalThis.__sortableSetLog)) globalThis.__sortableSetLog.push('add');
        return makeSortable(listEl, opts);
      },
      clear() {
        if (Array.isArray(globalThis.__sortableSetLog)) globalThis.__sortableSetLog.push('clear');
      },
      size: () => 0,
    });
    // Wie das Original: gespeicherte Folge nach einem gescheiterten Zug.
    // test:manager-endzone misst das Original UND den Weg der Seiten hierher.
    export const restoreOrder = (listEl, ids, idOf) => {
      if (!listEl) return;
      const rows = new Map([...listEl.children].map((row) => [String(idOf(row)), row]));
      for (const id of ids) {
        const row = rows.get(String(id));
        if (row) listEl.appendChild(row);
      }
    };
    export const makeSortable = async (listEl, opts) => {
      if (Array.isArray(globalThis.__sortableCalls)) {
        globalThis.__sortableCalls.push({ el: listEl, opts });
      }
      // Wer sehen will, ob eine Seite ihre Instanzen wieder abraeumt, setzt
      // globalThis.__sortableDestroyed auf ein Array und bekommt je destroy() das Element.
      return { destroy() { if (Array.isArray(globalThis.__sortableDestroyed)) globalThis.__sortableDestroyed.push(listEl); } };
    };
  `,
  '/reminders.js': `
    export const refresh = async () => {};
  `,
  '/components/user-multi-select.ts': `
    // Tests, die das Markup einer Personen-Auswahl pruefen, setzen
    // globalThis.__renderUserMultiSelect (etwa auf die echte Komponente).
    export const renderUserMultiSelect = (...args) => globalThis.__renderUserMultiSelect?.(...args) ?? '';
    // Suiten, die einen Formular-Handler mit gewaehlten Personen FAHREN, setzen
    // globalThis.__getSelectedUserIds; ohne das bleibt es bei niemandem.
    export const getSelectedUserIds = (...args) => globalThis.__getSelectedUserIds?.(...args) ?? [];
    // Wie die beiden Haken darueber: Suiten, die das Avatar-Markup pruefen oder
    // die Auswahl-Logik fahren (der Koch einer Mahlzeit, #1679), setzen
    // globalThis.__renderAvatarStack bzw. globalThis.__bindUserMultiSelect auf
    // die echte Komponente. Ohne das bleibt es beim leeren Markup wie bisher.
    export const bindUserMultiSelect = (...args) => globalThis.__bindUserMultiSelect?.(...args);
    export const renderAvatarStack = (...args) => globalThis.__renderAvatarStack?.(...args) ?? '';
    // Der geteilte Nachname (Chips ohne "Johnson"): Suiten, die ihn pruefen,
    // setzen globalThis.__sharedSurname auf die echte Funktion; sonst keiner.
    export const sharedSurname = (...args) => globalThis.__sharedSurname?.(...args) ?? '';
  `,
  '/utils/shopping-categories.ts': `
    export const DEFAULT_CATEGORY_NAME = 'Sonstiges';
    // __categoryLabel: ein Test sieht so, dass die Seite den Namen hierher reicht (test-shopping-page.js).
    export const categoryLabel = (category) => globalThis.__categoryLabel?.(category) ?? category?.name ?? String(category ?? '');
  `,
  // renderKitchenTabsBar: der Essensplan-Harness (test/meals-harness.js) haengt
  // ueber __renderKitchenTabsBar die ECHTE Funktion ein; sonst bleibt sie still.
  // __setKitchenTabsTrailing ebenso (der Einkauf-Harness zeichnet mit, was die Seite in die Zone legt)
  // und __mountKitchenSearchTrailing (der Vorrats-Harness).
  '/utils/kitchen-tabs.ts': `
    export const renderKitchenTabsBar = (...args) => globalThis.__renderKitchenTabsBar?.(...args);
    export const getLastKitchenRoute = () => '/meals';
    export const refreshKitchenBadges = () => { globalThis.__refreshKitchenBadges?.(); };
    export const setKitchenTabsTrailing = (...args) => globalThis.__setKitchenTabsTrailing?.(...args);
    export const mountKitchenSearchTrailing = (...args) => globalThis.__mountKitchenSearchTrailing?.(...args);
  `,
  '/utils/pwa-install.ts': `
    export const getPwaInstallState = () => ({
      installed: false,
      ios: false,
      canPrompt: false,
      supported: false,
    });
    export const onPwaInstallStateChanged = () => () => {};
    export const promptPwaInstall = async () => ({ outcome: 'unavailable' });
  `,
  // DIE SHELL ALS IMPORT (Phase 4, B2): eine Seite ruft navigate,
  // isModuleDisabled & Co. aus public/shell/*.ts statt aus window.yuvomi. Im
  // Browser registriert der Router vor der ersten Seite; hier tut es der Stub:
  // er laedt das ECHTE Modul und registriert einen Stellvertreter, der an das
  // window.yuvomi der Suite weiterreicht - die Stubs der Suiten bleiben, wie
  // sie sind, und ohne window.yuvomi bleibt jeder Aufruf still (undefined).
  '/shell/navigation.ts': shellStub('navigation', 'registerNavigation'),
  '/shell/modules.ts': shellStub('modules', 'registerModules'),
  '/shell/theme.ts': shellStub('theme', 'registerTheme'),
  // showToast ist ein Modul (utils/toast-show.ts), keine Shell-Funktion; die
  // Suiten pruefen Rueckmeldungen aber am window.yuvomi.showToast-Stub. Der
  // Rest des Moduls bleibt echt (test:toast-show laedt es relativ, ungestubbt).
  '/utils/toast-show.ts': `
    export * from '${new URL('../public/utils/toast-show.ts', import.meta.url).href}';
    export const showToast = (...args) => globalThis.window?.yuvomi?.showToast?.(...args);
  `,
  // pdf.js liest im Browser Worker, Canvas und Netz. Ein Test, der
  // den Seitenstapel des Betrachters faehrt, setzt globalThis.__pdfjs mit
  // getDocument(); ohne das scheitert das Laden wie ein kaputtes PDF.
  '/vendor/pdfjs/pdf.min.mjs': `
    export const GlobalWorkerOptions = {};
    export const getDocument = (...args) => {
      if (typeof globalThis.__pdfjs?.getDocument !== 'function') throw new Error('pdf.js gibt es im Test nicht');
      return globalThis.__pdfjs.getDocument(...args);
    };
  `,
  // /shared/timezone.ts steht ebenfalls nicht hier - localStorage ist dort in
  // try/catch gekapselt, in Node faellt der ReferenceError also auf 'keine Zone'
  // zurueck, und genau das ist das Verhalten ohne Einstellung.
  // /shared/date.ts steht bewusst NICHT hier: die Datei hat keine DOM- oder
  // i18n-Abhängigkeit und wird vom Pfad-Fallback unten direkt geladen. Der
  // Nachbau, der hier stand, war schon auseinandergelaufen (er kannte den
  // Default-Parameter von toLocalDateKey() nicht) - ein Stub für ein Modul,
  // das im Node-Kontext ohnehin läuft, kann nur driften.
};

/**
 * Der Stub zu einem Specifier, gleich ob er `.js` oder `.ts` nennt. Phase 4 R5 benennt
 * public/utils und public/shared nach .ts um: ein Importeur fragt dann `/utils/x.ts`,
 * der Schluessel hier heisst vielleicht noch `/utils/x.js` (oder umgekehrt). Ohne diese
 * Bruecke liefe das echte Modul still statt des Stubs, und die Suite saehe gruen aus.
 * @param {string} specifier
 */
function stubFor(specifier) {
  if (Object.hasOwn(STUBS, specifier)) return STUBS[specifier];
  const twin = specifier.replace(/\.(js|ts)$/, (_, ext) => (ext === 'js' ? '.ts' : '.js'));
  return twin !== specifier && Object.hasOwn(STUBS, twin) ? STUBS[twin] : undefined;
}

export async function resolve(specifier, context, nextResolve) {
  const stub = stubFor(specifier);
  if (stub) {
    return {
      shortCircuit: true,
      url: `data:text/javascript,${encodeURIComponent(stub)}`,
    };
  }
  // lit-html liest `document` beim Laden (test/lit-document.mjs): jedes
  // lit-html-Modul laedt zwischen setup und restore, damit es ein Dokument sieht.
  if ((specifier === 'lit-html' || specifier.startsWith('lit-html/')) && !context.parentURL?.startsWith('data:')) {
    const real = await nextResolve(specifier, context);
    const doc = new URL('./lit-document.mjs', import.meta.url).href;
    const wrapper = [
      `import ${JSON.stringify(`${doc}?step=setup`)};`,
      `export * from ${JSON.stringify(real.url)};`,
      `import ${JSON.stringify(`${doc}?step=restore`)};`,
      // test/lit-markup.js zeichnet mit genau diesem render() (ohne eigenen Import vor dem Loader).
      ...(specifier === 'lit-html' ? [`import { render as litRender } from ${JSON.stringify(real.url)};`, `globalThis[Symbol.for('yuvomi.test.litRender')] = litRender;`] : []),
    ].join('\n');
    return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(wrapper)}` };
  }
  // Browser-absolute paths (/foo.js, /utils/bar.js) → public/foo.js, public/utils/bar.js
  // Loader liegt in test/, daher eine Ebene hoch ins Projekt-Root.
  if (specifier.startsWith('/') && !specifier.startsWith('//')) {
    const resolved = new URL('../public' + specifier, import.meta.url).href;
    return nextResolve(resolved, context);
  }
  return nextResolve(specifier, context);
}
