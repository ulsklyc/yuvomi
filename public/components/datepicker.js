/**
 * Modul: yuvomi-datepicker Web Component
 * Zweck: Gemeinsame Datum-/Zeit-Eingabe für die ganze App. Tippen bleibt der
 *        schnelle Pfad (locale-Parsing wie bisher, #442); der Icon-Trigger,
 *        Pfeil runter im Feld und am Finger ein Tipp ins Feld öffnen ein
 *        Glass-Popover (Kalender-Grid / Spalten Stunde | Minute, #2671). Nur
 *        ohne Popover-API greift auf Touch das native OS-Sheet (showPicker()).
 * Abhängigkeiten: /i18n.js (Format/Parse/Locale), /utils/html.ts (esc)
 *
 * API (an nativem Input orientiert, damit der Umstieg mechanisch ist):
 *   type="date" | "time" | "datetime"   (default: date)
 *   value  — kanonisch ISO: "YYYY-MM-DD", "HH:MM" oder "YYYY-MM-DDTHH:MM".
 *            Der Setter toleriert auch locale-Anzeigeformat und normalisiert.
 *   min / max — ISO-Grenzen (nur Datum; optional)
 *   step   — Minuten-Raster der Minuten-Spalte (default 5)
 *   disabled
 *   Property `.value` liefert immer die kanonische ISO-Form (oder "").
 *   Feuert `input` + `change` (bubbles) bei jeder Wertänderung.
 */
import {
  t,
  getLocale,
  parseDateInput,
  formatDateInput,
  parseTimeInput,
  formatTimeInput,
  dateInputPlaceholder,
  timeInputPlaceholder,
  getTimeFormat,
  getWeekStart,
} from '/i18n.js';
import { esc } from '/utils/html.ts';
import { overlayHost } from '/utils/overlay-host.ts';
import { todayKey, weekdayOrder, weekStartIndex, startOfLocalWeekKey, parseLocalDateKey } from '/shared/date.ts';
import { swapContent } from '/utils/content-swap.ts';
import { nowFields } from '/shared/timezone.ts';
import { holdUntilStyled, warmStyle } from '/utils/component-style.ts';

// Das Blatt steht nicht mehr in index.html (Critique R19): im Leerlauf nach
// dem Start vorgeladen, und ein Feld, das trotzdem davor erscheint, bleibt
// unsichtbar, bis es da ist (utils/component-style.js).
const STYLE = '/styles/datepicker.css';
warmStyle(STYLE);

// ── lokale Datums-Helfer (kanonisches ISO, lokale Zeitzone) ──────────────
const pad2 = (n) => String(n).padStart(2, '0');
const isoOf = (y, m, d) => `${y}-${pad2(m + 1)}-${pad2(d)}`;

function parseIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) };
}

// Der Tag, den das Raster als „heute" markiert, folgt der ANZEIGEZONE. Die
// Browser-Wanduhr taugt dafuer nicht: auf einem Geraet in einer anderen Zone
// staende der Ring einen Tag daneben - und zwar genau an dem Tag, an dem
// jemand hinsieht, weil er wissen will, welcher heute ist (#829, Nachlese #851).
// Das uebrige Raster bleibt Browser-Wanduhr: es sind reine Kalenderfelder ohne
// Uhrzeit, und `parseLocalDateKey`/`isoOf` bilden dort ein Paar.
function todayIso() {
  return todayKey();
}

// Wochentagskürzel und Monats-/Jahres-Label rein aus Intl - keine eigenen
// Locale-Strings für Kalenderbeschriftung nötig. Die Reihenfolge folgt dem
// Wochenstart des Haushalts (`weekStart` als getDay()-Index), bis #2533 stand
// hier fest Montag.
function weekdayLabels(locale, weekStart) {
  // timeZone:'UTC', weil die Tage per Date.UTC() gebaut werden - ohne das würde
  // Intl westlich von UTC auf den Vortag zurückrutschen und die Kürzel verschieben.
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  // 2024-01-07 war ein Sonntag → 7 + getDay()-Index trifft den Tag.
  return weekdayOrder(weekStart).map((day) =>
    fmt.format(new Date(Date.UTC(2024, 0, 7 + day))));
}

function monthLabel(locale, year, month) {
  // timeZone:'UTC' passend zur Date.UTC()-Konstruktion: sonst zeigt das Label
  // westlich von UTC den Vormonat (UTC-Mitternacht des 1. fällt lokal auf den 30./31.).
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, month, 1)));
}

// Minimale, lucide-nahe Inline-Icons (das Popover lebt im Top-Layer außerhalb
// der Seite; Inline-SVG ist dort robuster als data-lucide + createIcons).
const ICON = {
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>',
};

const VALID_TYPES = ['date', 'time', 'datetime'];

/** @typedef {{ kind: string, wrap: HTMLElement, input: HTMLInputElement, native: HTMLInputElement, trigger: HTMLButtonElement, iso: string }} DpSub */

// ── Zeit-Spalten als reine Logik (test-datepicker.js faehrt sie direkt) ──
const timeOf = (iso) => {
  const m = /^(\d{2}):(\d{2})$/.exec(iso || '');
  return m ? { h: Number(m[1]), m: Number(m[2]) } : null;
};

/**
 * Werte und Markierung der Spalten fuer einen ISO-Wert ('HH:MM' oder '').
 * Minuten im Raster `step`; eine Minute ausserhalb (18:07) kommt dazu.
 * `focus` ist die Zeile, die den Tastaturfokus traegt: die Markierung, ohne
 * Wert die laufende Stunde (`nowHour`, 0-23) - dorthin rollt die Spalte, also
 * muss auch der Fokus dort stehen, nicht auf einer unsichtbaren 00.
 * @param {string} iso
 * @param {{ use12h?: boolean, step?: number, nowHour?: number }} [opts]
 */
function timeColumns(iso, { use12h = false, step = 5, nowHour = 0 } = {}) {
  const cur = timeOf(iso);
  const minutes = [];
  for (let m = 0; m < 60; m += Math.max(1, step)) minutes.push(m);
  if (cur && !minutes.includes(cur.m)) minutes.push(cur.m);
  minutes.sort((a, b) => a - b);
  /** @type {Record<string, number[]>} */
  const values = {
    hour: use12h ? [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] : [...Array(24).keys()],
    minute: minutes,
  };
  /** @type {Record<string, number|null>} */
  const selected = {
    hour: cur ? (use12h ? (cur.h % 12 || 12) : cur.h) : null,
    minute: cur ? cur.m : null,
  };
  if (use12h) {
    values.period = [0, 1];
    selected.period = cur ? (cur.h >= 12 ? 1 : 0) : null;
  }
  /** @type {Record<string, number>} */
  const focus = {
    hour: selected.hour ?? (use12h ? (nowHour % 12 || 12) : nowHour),
    minute: selected.minute ?? minutes[0],
  };
  if (use12h) focus.period = selected.period ?? (nowHour >= 12 ? 1 : 0);
  return { parts: Object.keys(values), values, selected, focus };
}

/**
 * Neuer ISO-Wert nach einem Tipp in eine Spalte. Ohne Wert gilt die
 * laufende Stunde (`nowHour`) und Minute 00 als Ausgang.
 * @param {string} iso
 * @param {string} part  'hour' | 'minute' | 'period'
 * @param {number} value
 * @param {{ use12h?: boolean, nowHour?: number }} [opts]
 */
function pickTime(iso, part, value, { use12h = false, nowHour = 0 } = {}) {
  let { h, m } = timeOf(iso) || { h: nowHour, m: 0 };
  if (part === 'hour') h = use12h ? (value % 12) + (h >= 12 ? 12 : 0) : value;
  else if (part === 'minute') m = value;
  else h = (h % 12) + (value ? 12 : 0);
  return `${pad2(h)}:${pad2(m)}`;
}

class YuvomiDatepicker extends HTMLElement {
  // form-associated: erscheint in form.elements / FormData über `name`,
  // damit `name`-basierte Reads (form.elements.x.value) den ISO-Wert erhalten.
  static formAssociated = true;

  static get observedAttributes() {
    return ['type', 'value', 'min', 'max', 'step', 'disabled', 'placeholder'];
  }

  constructor() {
    super();
    this._internals = this.attachInternals?.();
    this._type = 'date';
    this._subs = [];          // [{ kind, wrap, input, native, trigger, iso }]
    this._popover = null;     // wiederverwendetes Top-Layer-Popover
    this._activeSub = null;   // Subfeld, dessen Popover offen ist
    this._viewYear = 0;       // aktuell angezeigter Kalendermonat
    this._viewMonth = 0;
    this._onDocPointer = this._onDocPointer.bind(this);
    this._reposition = this._reposition.bind(this);
  }

  connectedCallback() {
    if (this._built) return;
    this._type = VALID_TYPES.includes(this.getAttribute('type'))
      ? this.getAttribute('type') : 'date';
    this._built = true;
    holdUntilStyled(this, STYLE);
    this._render();
    // value-Attribut initial übernehmen (toleriert ISO & Anzeigeformat)
    if (this.hasAttribute('value')) this.value = this.getAttribute('value');
  }

  disconnectedCallback() {
    this._closePopover();
    this._popover?.remove();
    this._popover = null;
  }

  attributeChangedCallback(name, oldV, newV) {
    if (!this._built || oldV === newV) return;
    if (name === 'value') this.value = newV;
    else if (name === 'disabled') this._syncDisabled();
    else if (name === 'placeholder') this._syncPlaceholders();
  }

  // ── öffentliche Property: kanonisches ISO ──────────────────────────────
  get value() {
    if (this._type === 'datetime') {
      const d = this._subs.find((s) => s.kind === 'date')?.iso || '';
      const tm = this._subs.find((s) => s.kind === 'time')?.iso || '';
      if (d && tm) return `${d}T${tm}`;
      return d || '';
    }
    return this._subs[0]?.iso || '';
  }

  set value(v) {
    const raw = v == null ? '' : String(v);
    if (this._type === 'datetime') {
      const [datePart, timePart] = raw.split('T');
      this._setSubIso(this._subs.find((s) => s.kind === 'date'), datePart, false);
      this._setSubIso(this._subs.find((s) => s.kind === 'time'), timePart, false);
    } else {
      this._setSubIso(this._subs[0], raw, false);
    }
    this._internals?.setFormValue(this.value);
  }

  get type() { return this._type; }

  focus() { this._subs[0]?.input?.focus(); }

  // ── Aufbau ─────────────────────────────────────────────────────────────
  _render() {
    const kinds = this._type === 'datetime' ? ['date', 'time']
      : this._type === 'time' ? ['time'] : ['date'];
    this.classList.add('ydp');
    if (this._type === 'datetime') this.classList.add('ydp--datetime');

    this.replaceChildren();
    this.insertAdjacentHTML('beforeend',
      `<div class="ydp__fields">${kinds.map((k) => this._subHtml(k)).join('')}</div>`);

    this._subs = kinds.map((kind, i) => {
      const wrap = this.querySelectorAll('.ydp__sub')[i];
      const sub = {
        kind,
        wrap,
        input: wrap.querySelector('.ydp__input'),
        native: wrap.querySelector('.ydp__native'),
        trigger: wrap.querySelector('.ydp__trigger'),
        iso: '',
      };
      this._bindSub(sub);
      return sub;
    });
    this._syncDisabled();
  }

  // Zugänglicher Name des inneren Feldes: explizites `label`-Attribut, sonst
  // ein zugehöriges <label for="hostId">, sonst ein umschließendes <label>.
  // So erben migrierte native Felder ihren Namen ohne Extra-Verdrahtung.
  _resolveLabel() {
    const explicit = this.getAttribute('label');
    if (explicit) return explicit;
    if (this.id) {
      const forLabel = document.querySelector(`label[for="${CSS.escape(this.id)}"]`);
      if (forLabel) return forLabel.textContent.trim();
    }
    const wrapping = this.closest('label');
    if (wrapping) return wrapping.textContent.trim();
    return '';
  }

  _subHtml(kind) {
    const isDate = kind === 'date';
    const placeholder = isDate ? dateInputPlaceholder() : timeInputPlaceholder();
    const nativeType = isDate ? 'date' : 'time';
    const triggerLabel = isDate ? t('datepicker.openCalendar') : t('datepicker.openTimePicker');
    const icon = isDate ? ICON.calendar : ICON.clock;
    // Der Host trägt die id (für den .value-Kontrakt), ist aber nicht labelbar;
    // deshalb bekommt das innere Feld über das `label`-Attribut einen Namen.
    const fieldLabel = this._resolveLabel();
    const ariaLabel = fieldLabel
      ? ` aria-label="${esc(fieldLabel)}"` : '';
    // aria-describedby (z. B. Fehler-/Hinweisregion) an das innere Feld reichen
    const describedBy = this.getAttribute('aria-describedby');
    const ariaDescribedBy = describedBy
      ? ` aria-describedby="${esc(describedBy)}"` : '';
    return `
      <div class="ydp__sub ydp__sub--${kind}">
        <input type="text" class="form-input ydp__input" autocomplete="off"
               inputmode="text" placeholder="${esc(placeholder)}"
               aria-invalid="false"${ariaLabel}${ariaDescribedBy}>
        <input type="${nativeType}" class="ydp__native" tabindex="-1" aria-hidden="true">
        <button type="button" class="ydp__trigger" aria-haspopup="dialog"
                aria-expanded="false" aria-label="${esc(triggerLabel)}">${icon}</button>
      </div>`;
  }

  _bindSub(sub) {
    const isDate = sub.kind === 'date';
    const parse = isDate ? parseDateInput : parseTimeInput;
    const format = isDate ? formatDateInput : formatTimeInput;

    // Tippen: nur sinnvolle Zeichen zulassen (wie bisherige js-date/time-Inputs)
    const allow = isDate ? /[\d./\-]/ : /[\d:.,hH apmAPM]/;
    sub.input.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length !== 1) return;
      if (!allow.test(e.key)) e.preventDefault();
    });

    // Blur: normalisieren + Validität spiegeln (inkl. min/max-Grenzen). Emittiert
    // wird nur, wenn sich der ISO-Wert oder die Gueltigkeit dabei WIRKLICH
    // aendern (#3453): ein Fokuswechsel ohne Tippen (z.B. Pfeil runter in den
    // Kalender) blurte das Feld unveraendert und feuerte trotzdem input+change
    // mit dem alten Wert - jeder Konsument, der auf change ohne Vergleich
    // speichert oder neu laedt, tat das auf ein blosses Tabben hin.
    sub.input.addEventListener('blur', () => {
      const wasIso = sub.iso;
      const wasInvalid = sub.wrap.classList.contains('is-invalid');
      const raw = sub.input.value.trim();
      const iso = parse(raw);
      let nowInvalid;
      if (raw && (!iso || this._outOfRange(sub.kind, iso))) {
        sub.wrap.classList.add('is-invalid');
        sub.input.setAttribute('aria-invalid', 'true');
        sub.iso = '';               // außerhalb der Grenzen nicht als gültig behalten
        nowInvalid = true;
      } else {
        sub.wrap.classList.remove('is-invalid');
        sub.input.setAttribute('aria-invalid', 'false');
        sub.iso = iso;
        if (iso) sub.input.value = format(iso);
        nowInvalid = false;
      }
      if (sub.iso !== wasIso || nowInvalid !== wasInvalid) this._emit();
    });

    // Live-Tippen: ISO fortlaufend nachziehen, ohne die Anzeige umzuschreiben.
    // Rot markiert wird erst beim Blur; hier nur den Fehlerzustand aufheben,
    // sobald ein gültiger Wert innerhalb der Grenzen erreicht ist.
    sub.input.addEventListener('input', () => {
      const iso = parse(sub.input.value.trim());
      const valid = iso && !this._outOfRange(sub.kind, iso);
      sub.iso = valid ? iso : '';
      if (valid) {
        sub.wrap.classList.remove('is-invalid');
        sub.input.setAttribute('aria-invalid', 'false');
      }
      this._emit();
      this._syncPopover(sub);
    });

    // Am Finger oeffnet ein Tipp ins Feld die Auswahl statt der Tastatur
    // (#2671); "Eintippen" im Blatt holt die Tastatur. Mit Maus oder Tastatur
    // bleibt das Feld ein Textfeld - kein Blatt, das beim Durchtabben oder beim
    // Korrigieren einer Ziffer aufgeht; dort oeffnen Knopf und Pfeil runter.
    // Entschieden wird je Tipp (pointerType), nicht je Geraet: ein Laptop mit
    // Touchscreen bekommt am Finger das Blatt, mit der Maus das Feld. Ohne
    // Popover-API (#2107) bleibt es ein Feld.
    let tap = false;
    sub.input.addEventListener('pointerdown', (/** @type {PointerEvent} */ e) => {
      // Wer schon im Feld tippt (nach "Eintippen"), setzt mit dem Finger den
      // Cursor: das ist kein Tipp, der das Blatt holt und die Tastatur nimmt.
      tap = (e.pointerType === 'touch' || e.pointerType === 'pen') && document.activeElement !== sub.input;
      if (!tap || this._activeSub === sub || this.hasAttribute('disabled') || !this._supportsPopover()) return;
      e.preventDefault(); // kein Fokus, also keine Tastatur
    });
    // Eine abgebrochene Geste (Scrollen, das auf dem Feld begann) ist kein Tipp.
    sub.input.addEventListener('pointercancel', () => { tap = false; });
    sub.input.addEventListener('click', () => {
      const byTap = tap;
      tap = false;
      if (!byTap || this.hasAttribute('disabled') || !this._supportsPopover()) return;
      // Ein Tipp ins Feld bei offenem Blatt tut, was "Eintippen" tut: der
      // Fokus ist schon im Feld, das Blatt geht zu.
      if (this._activeSub === sub) { this._closePopover(); return; }
      this._openPopover(sub, { byTap: true });
    });
    sub.input.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (e.key === 'Escape' && this._activeSub === sub) {
        e.preventDefault();
        this._closePopover();
      } else if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        // Pfeil runter fuehrt von der Tastatur in die Auswahl
        e.preventDefault();
        if (this._activeSub !== sub) this._openPopover(sub, { returnTo: sub.input });
        else { // offen geblieben (mit der Maus ins Feld geklickt): hinein
          const into = /** @type {HTMLElement|null} */ (this._popover?.querySelector('[aria-selected="true"]')
            || this._popover?.querySelector('[tabindex="0"]') || null);
          into?.focus();
        }
      }
    });

    // Trigger: das DOM-Popover ist auf jedem Pointer-Typ der Primärpfad - es ist
    // vollständig DOM-getrieben und öffnet auf Desktop wie Touch zuverlässig.
    // Das native OS-Sheet (showPicker) bleibt nur Fallback für Touch-Browser
    // ohne Popover-API (sehr altes iOS <17): auf iOS ist showPicker() bei einem
    // versteckten Proxy-Input (opacity:0/aria-hidden) ein stilles No-op ohne
    // Exception, weshalb es nicht als Primärpfad taugt.
    sub.trigger.addEventListener('click', () => {
      if (this.hasAttribute('disabled')) return;
      const coarse = window.matchMedia?.('(pointer: coarse)').matches;
      if (coarse && !this._supportsPopover() && this._openNative(sub)) return;
      this._openPopover(sub);
    });

    // natives Input schreibt ISO zurück
    sub.native.addEventListener('change', () => {
      if (sub.native.value) this._setSubIso(sub, sub.native.value, true);
    });
  }

  // Popover-API vorhanden? (Top-Layer-Popover ist der bevorzugte Pfad; nur ohne
  // sie greift auf Touch das native OS-Sheet.)
  _supportsPopover() {
    return typeof HTMLElement !== 'undefined'
      && typeof HTMLElement.prototype.showPopover === 'function';
  }

  _openNative(sub) {
    try {
      sub.native.value = sub.iso || '';
      if (this.getAttribute('min')) sub.native.min = this.getAttribute('min');
      if (this.getAttribute('max')) sub.native.max = this.getAttribute('max');
      sub.native.showPicker();
      return true;
    } catch {
      return false; // showPicker nicht verfügbar → Fallback aufs Popover
    }
  }

  // ── Wert setzen (aus Popover / native / Property) ──────────────────────
  _setSubIso(sub, rawValue, emit) {
    if (!sub) return;
    const parse = sub.kind === 'date' ? parseDateInput : parseTimeInput;
    const format = sub.kind === 'date' ? formatDateInput : formatTimeInput;
    const iso = parse(rawValue == null ? '' : String(rawValue).trim());
    sub.iso = iso;
    sub.input.value = iso ? format(iso) : '';
    sub.wrap.classList.remove('is-invalid');
    sub.input.setAttribute('aria-invalid', 'false');
    if (emit) this._emit();
  }

  // Datum außerhalb der optionalen min/max-Grenzen? (nur für getippte Werte —
  // bereits gespeicherte Werte via Attribut werden bewusst nicht verworfen)
  _outOfRange(kind, iso) {
    if (kind !== 'date' || !iso) return false;
    const min = this.getAttribute('min');
    const max = this.getAttribute('max');
    return (!!min && iso < min) || (!!max && iso > max);
  }

  // Schreibrichtung (RTL für ar/fa): am nächsten dir-Vorfahren, sonst <html>
  _dir() {
    const d = this.closest('[dir]')?.getAttribute('dir')
      || document.documentElement.getAttribute('dir') || 'ltr';
    return d.toLowerCase() === 'rtl' ? 'rtl' : 'ltr';
  }

  _emit() {
    this._internals?.setFormValue(this.value);
    this.dispatchEvent(new Event('input', { bubbles: true }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
  }

  _syncDisabled() {
    const off = this.hasAttribute('disabled');
    this._subs.forEach((s) => {
      s.input.disabled = off;
      s.trigger.disabled = off;
    });
  }

  _syncPlaceholders() {
    const ph = this.getAttribute('placeholder');
    if (ph == null) return;
    this._subs.forEach((s) => { s.input.placeholder = ph; });
  }

  // ── Popover (Top-Layer) ────────────────────────────────────────────────
  _ensurePopover() {
    if (this._popover) return this._popover;
    const el = document.createElement('div');
    el.className = 'ydp-popover';
    el.setAttribute('popover', 'manual');
    el.setAttribute('role', 'dialog');
    el.addEventListener('keydown', (e) => {
      // Esc schliesst NUR den Kalender. `preventDefault` nimmt dem nativen
      // Dialog darunter den Close-Request (sonst ginge das Formular mit zu),
      // und das Modal laesst ein schon erledigtes Esc liegen (modal.js, onEscape).
      // Der Fokus geht dorthin zurueck, woher das Blatt kam (_returnTo); vorher
      // fragte er `_activeSub` erst NACH dem Schliessen und blieb auf einer
      // Zeile des verborgenen Blatts liegen.
      if (e.key === 'Escape') { e.preventDefault(); this._returnFocus(); return; }
      if (e.key === 'Tab') this._trapTab(e, el);
    });
    this._popover = el;
    return el;
  }

  // Fokus im Popover halten (role="dialog"): Tab am Rand zirkulieren lassen.
  _trapTab(e, el) {
    const focusable = [...el.querySelectorAll('button:not([tabindex="-1"]):not(:disabled), [tabindex="0"]')]
      .filter((n) => n.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !el.contains(active))) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && (active === last || !el.contains(active))) {
      e.preventDefault(); first.focus();
    }
  }

  _openPopover(sub, { byTap = false, returnTo = null } = {}) {
    // Ohne Popover-API ist das Kalenderblatt nicht verfuegbar (#2107): reset.css
    // blendet jedes `[popover]` aus, und ein `aria-expanded="true"` samt
    // Fokus-Sprung meldete einen Dialog, den niemand sieht. Tippen bleibt.
    if (!this._supportsPopover()) return;
    const el = this._ensurePopover();
    // IM DIALOG, AUS DEM ER AUFGEHT (D7): ausserhalb eines modalen <dialog>
    // ist alles inert, auch ein Popover in der Top-Layer darueber. Ohne Dialog
    // bleibt es `document.body`. Bei jedem Oeffnen neu, weil derselbe Picker
    // in einem anderen Zusammenhang aufgehen kann.
    const host = overlayHost(this);
    if (el.parentNode !== host) host.appendChild(el);
    this._activeSub = sub;
    // Nach Esc oder einer fertigen Wahl zurueck auf den Knopf, nach Pfeil
    // runter ins Feld; am Finger nie ins Feld, sonst kaeme die Tastatur.
    this._returnTo = returnTo || sub.trigger;
    // Zugänglicher Name des Dialogs + Schreibrichtung (RTL für ar/fa)
    el.setAttribute('aria-label', this._resolveLabel()
      || (sub.kind === 'date' ? t('datepicker.openCalendar') : t('datepicker.openTimePicker')));
    el.dir = this._dir();
    if (sub.kind === 'date') this._renderCalendar(el, sub);
    else this._renderTimeColumns(el, sub);
    // "Eintippen" nur am Finger: mit der Tastatur ist das Feld einen Esc
    // entfernt, am Finger ist es der Weg zur Tastatur (#2671). Im Kalender
    // neben Heute/Loeschen, unter den Zeit-Spalten in einer eigenen Fusszeile.
    if (byTap) {
      let foot = el.querySelector('.ydp-cal__foot');
      if (!foot) {
        el.insertAdjacentHTML('beforeend', '<div class="ydp-time__foot"></div>');
        foot = el.querySelector('.ydp-time__foot');
      }
      foot?.insertAdjacentHTML('beforeend',
        `<button type="button" class="ydp-textbtn ydp-textbtn--type ydp-type">${esc(t('datepicker.typeIn'))}</button>`);
      el.querySelector('.ydp-type')?.addEventListener('click', () => {
        this._closePopover();
        sub.input.focus();
      });
    }

    sub.trigger.setAttribute('aria-expanded', 'true');
    try { el.showPopover(); } catch { /* bereits offen */ }
    this._position(sub.trigger, el);
    document.addEventListener('pointerdown', this._onDocPointer, true);
    window.addEventListener('resize', this._reposition, { passive: true });
    window.addEventListener('scroll', this._reposition, { passive: true, capture: true });

    // Fokus in die aktive Auswahl. Die Spalten erst jetzt mitten: vor
    // showPopover() hat die Liste keine Hoehe.
    if (sub.kind === 'time') this._syncTimeColumns(el, sub);
    (el.querySelector('[aria-selected="true"]') || el.querySelector('[tabindex="0"]')
      || el.querySelector('button'))?.focus({ preventScroll: true });
  }

  // Nach einer fertigen Wahl (Tag, Minute, Heute, Loeschen) und mit Esc:
  // Blatt zu, Fokus dorthin, woher es kam (_returnTo).
  _returnFocus() {
    const target = this._returnTo;
    this._closePopover();
    target?.focus();
  }

  // Getipptes ins offene Blatt spiegeln (offen geblieben, weil jemand mit der
  // Maus ins Feld geklickt hat): die Spalten markieren Stunde und Minute, der
  // Kalender springt auf den Monat des Tages.
  /** @param {DpSub} sub */
  _syncPopover(sub) {
    if (this._activeSub !== sub || !this._popover) return;
    if (sub.kind === 'time') { this._syncTimeColumns(this._popover, sub); return; }
    const p = parseIso(sub.iso);
    if (p && (p.y !== this._viewYear || p.m !== this._viewMonth)) {
      this._viewYear = p.y;
      this._viewMonth = p.m;
    }
    this._paintDays(this._popover, sub);
  }

  _closePopover() {
    if (!this._popover) return;
    try { this._popover.hidePopover(); } catch { /* war zu */ }
    this._activeSub?.trigger.setAttribute('aria-expanded', 'false');
    this._activeSub = null;
    this._returnTo = null;
    document.removeEventListener('pointerdown', this._onDocPointer, true);
    window.removeEventListener('resize', this._reposition);
    window.removeEventListener('scroll', this._reposition, true);
  }

  _onDocPointer(e) {
    if (this._popover?.contains(e.target)) return;
    if (this._activeSub?.wrap.contains(e.target)) return;
    this._closePopover();
  }

  _reposition() {
    if (this._activeSub) this._position(this._activeSub.trigger, this._popover);
  }

  _position(anchor, el) {
    const r = anchor.getBoundingClientRect();
    const pw = el.offsetWidth || 320;
    const ph = el.offsetHeight || 320;
    const gap = 6;
    // LTR: rechtsbündig zum Trigger; RTL: linksbündig — dann kollisionssicher klemmen
    let left = this._dir() === 'rtl' ? r.left : (r.right - pw);
    left = Math.max(8, Math.min(left, window.innerWidth - pw - 8));
    let top = r.bottom + gap;
    if (top + ph > window.innerHeight - 8) {
      const above = r.top - gap - ph;
      top = above > 8 ? above : Math.max(8, window.innerHeight - ph - 8);
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  // ── Kalender ───────────────────────────────────────────────────────────
  _renderCalendar(el, sub) {
    const base = parseIso(sub.iso) || parseIso(todayIso());
    this._viewYear = base.y;
    this._viewMonth = base.m;
    el.replaceChildren();
    el.insertAdjacentHTML('beforeend', `
      <div class="ydp-cal">
        <div class="ydp-cal__head">
          <button type="button" class="ydp-navbtn ydp-nav-prev" aria-label="${esc(t('datepicker.previousMonth'))}">${this._dir() === 'rtl' ? ICON.next : ICON.prev}</button>
          <span class="ydp-cal__label" aria-live="polite"></span>
          <button type="button" class="ydp-navbtn ydp-nav-next" aria-label="${esc(t('datepicker.nextMonth'))}">${this._dir() === 'rtl' ? ICON.prev : ICON.next}</button>
        </div>
        <div class="ydp-cal__grid ydp-cal__weekdays" aria-hidden="true"></div>
        <div class="ydp-cal__grid ydp-cal__days" role="grid"></div>
        <div class="ydp-cal__foot">
          <button type="button" class="ydp-textbtn ydp-textbtn--today ydp-today">${esc(t('datepicker.today'))}</button>
          <button type="button" class="ydp-textbtn ydp-textbtn--clear ydp-clear">${esc(t('datepicker.clear'))}</button>
        </div>
      </div>`);

    const locale = getLocale();
    // Je Oeffnen gelesen: Kopfzeile und Raster (_paintDays) teilen denselben
    // Wert, auch wenn der Wochenstart zwischendurch geaendert wurde.
    this._weekStart = weekStartIndex(getWeekStart());
    const wdRow = el.querySelector('.ydp-cal__weekdays');
    weekdayLabels(locale, this._weekStart).forEach((w) => {
      wdRow.insertAdjacentHTML('beforeend', `<span class="ydp-cal__wd">${esc(w)}</span>`);
    });

    el.querySelector('.ydp-nav-prev').addEventListener('click', () => this._shiftMonth(el, sub, -1));
    el.querySelector('.ydp-nav-next').addEventListener('click', () => this._shiftMonth(el, sub, 1));
    el.querySelector('.ydp-today').addEventListener('click', () => {
      this._setSubIso(sub, todayIso(), true);
      this._returnFocus();
    });
    el.querySelector('.ydp-clear').addEventListener('click', () => {
      this._setSubIso(sub, '', true);
      this._returnFocus();
    });

    this._paintDays(el, sub);
    // EINMAL je Popover, nicht je Monat: das Raster ueberlebt jedes
    // _paintDays() (nur seine Tage werden ersetzt). Hier gebunden statt dort
    // sammelte jeder Monatswechsel einen weiteren Zuhoerer - nach zwei
    // Wechseln sprang ein Pfeil drei Tage, Bild-ab drei Monate.
    this._bindGridKeys(el.querySelector('.ydp-cal__days'), el, sub);
  }

  _shiftMonth(el, sub, delta) {
    let m = this._viewMonth + delta;
    let y = this._viewYear;
    if (m < 0) { m = 11; y -= 1; }
    if (m > 11) { m = 0; y += 1; }
    this._viewMonth = m;
    this._viewYear = y;
    this._swapDays(el, sub, delta);
    this._position(sub.trigger, el);
  }

  /* DER MONAT WECHSELT WIE IM KALENDER UND IM BUDGET (R17, Bewegung): das
   * Tagesraster kommt von der Seite, zu der man blaettert (utils/content-swap.js,
   * in RTL gespiegelt). Getauscht wird synchron und zuerst - der Fokus, den der
   * Aufrufer danach setzt, trifft schon die neuen Tage. Kopfzeile und
   * Wochentage stehen; nur `.ydp-cal__days` bewegt sich. */
  _swapDays(el, sub, direction) {
    swapContent(el.querySelector('.ydp-cal__days'), () => this._paintDays(el, sub), { direction });
  }

  _paintDays(el, sub) {
    const locale = getLocale();
    el.querySelector('.ydp-cal__label').textContent =
      monthLabel(locale, this._viewYear, this._viewMonth);

    const grid = el.querySelector('.ydp-cal__days');
    grid.replaceChildren();

    // Erste Zelle: der Wochenstart des Haushalts am oder vor dem Monatsersten.
    const start = parseLocalDateKey(
      startOfLocalWeekKey(isoOf(this._viewYear, this._viewMonth, 1), this._weekStart ?? 1));

    const selIso = sub.iso;
    const today = todayIso();
    const min = this.getAttribute('min');
    const max = this.getAttribute('max');

    for (let i = 0; i < 42; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const iso = isoOf(d.getFullYear(), d.getMonth(), d.getDate());
      const outside = d.getMonth() !== this._viewMonth;
      const disabled = (min && iso < min) || (max && iso > max);
      const selected = iso === selIso;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ydp-cal__day'
        + (outside ? ' is-outside' : '')
        + (iso === today ? ' is-today' : '');
      btn.textContent = String(d.getDate());
      btn.dataset.iso = iso;
      btn.setAttribute('role', 'gridcell');
      btn.tabIndex = selected ? 0 : -1;
      if (selected) btn.setAttribute('aria-selected', 'true');
      if (disabled) btn.disabled = true;
      btn.addEventListener('click', () => {
        this._setSubIso(sub, iso, true);
        this._returnFocus();
      });
      grid.appendChild(btn);
    }
    // Kein selektierter Tag im Monat → ersten fokussierbaren Tag markieren
    if (!grid.querySelector('[tabindex="0"]')) {
      const firstIn = [...grid.children].find((b) => !b.classList.contains('is-outside') && !b.disabled);
      if (firstIn) firstIn.tabIndex = 0;
    }
  }

  _bindGridKeys(grid, el, sub) {
    grid.addEventListener('keydown', (e) => {
      const cur = document.activeElement;
      if (!cur?.dataset?.iso) return;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (step != null) {
        e.preventDefault();
        const p = parseIso(cur.dataset.iso);
        const d = new Date(p.y, p.m, p.d + step);
        const iso = isoOf(d.getFullYear(), d.getMonth(), d.getDate());
        if (d.getFullYear() !== this._viewYear || d.getMonth() !== this._viewMonth) {
          this._viewYear = d.getFullYear();
          this._viewMonth = d.getMonth();
          this._swapDays(el, sub, Math.sign(step));
          this._position(sub.trigger, el);
        }
        const target = grid.querySelector(`[data-iso="${iso}"]`);
        if (target && !target.disabled) {
          grid.querySelectorAll('[tabindex="0"]').forEach((b) => { b.tabIndex = -1; });
          target.tabIndex = 0;
          target.focus();
        }
      } else if (e.key === 'PageUp' || e.key === 'PageDown') {
        e.preventDefault();
        this._shiftMonth(el, sub, e.key === 'PageUp' ? -1 : 1);
        (grid.querySelector('[tabindex="0"]'))?.focus();
      }
    });
  }

  // ── Zeit-Spalten ───────────────────────────────────────────────────────
  // Stunde und Minute nebeneinander (im 12h-Format dazu AM/PM), statt EINER
  // Liste aller Zeiten im 15-Minuten-Raster (96 Zeilen, 18:05 gab es nicht).
  // Antippen stellt ein, die Position in der Spalte nicht: ein Rad, das den
  // Wert in der Mitte liest, verstellte sich beim Vorbeiscrollen und braeuchte
  // `scrollend` (Safari erst ab 26.2). Die Stunde laesst das Blatt offen, die
  // Minute schliesst es. Minuten im Raster `step` (default 5); eine getippte
  // Minute ausserhalb (18:07) steht als eigene Zeile markiert dabei.
  // Spaltennamen aus Intl, wie Wochentage und Monate: keine Locale-Keys.
  /** @param {HTMLElement} el @param {DpSub} sub */
  _renderTimeColumns(el, sub) {
    const use12h = getTimeFormat() === '12h';
    // Intl liefert die Form fuer den Satz ("hour", "heure"); als Spaltenkopf
    // mit grossem Anfang wie formatMonthYear().
    /** @param {string} field @param {string} fallback */
    const fieldName = (field, fallback) => {
      let name = fallback;
      try { name = new Intl.DisplayNames(getLocale(), { type: 'dateTimeField' }).of(field) || fallback; }
      catch { /* aelterer Browser: Rueckfall */ }
      return name.charAt(0).toLocaleUpperCase(getLocale()) + name.slice(1);
    };
    /** @type {Record<string, string>} */
    const names = { hour: fieldName('hour', 'h'), minute: fieldName('minute', 'min'), period: fieldName('dayPeriod', 'AM/PM') };
    const cols = timeColumns('', { use12h }).parts.map((part) => [part, names[part]]);
    el.replaceChildren();
    el.insertAdjacentHTML('beforeend', `<div class="ydp-time">${cols.map(([part, name]) => `
      <div class="ydp-time__col">
        <span class="ydp-time__head" aria-hidden="true">${esc(name)}</span>
        <div class="ydp-time__list" role="listbox" data-part="${part}" aria-label="${esc(name)}"></div>
      </div>`).join('')}</div>`);
    el.querySelectorAll('.ydp-time__list').forEach((node) => {
      const list = /** @type {HTMLElement} */ (node);
      list.addEventListener('click', (e) => {
        const opt = /** @type {HTMLElement|null} */ (/** @type {Element} */ (e.target).closest('.ydp-time__opt'));
        if (opt) this._pickTime(el, sub, list.dataset.part || '', Number(opt.dataset.value));
      });
      list.addEventListener('keydown', (e) => this._timeListKeys(e, list));
    });
    this._syncTimeColumns(el, sub);
  }

  // Optionen und Markierung aus `sub.iso` - beim Oeffnen und nach jedem
  // Tastendruck im Feld: wer "18" tippt, sieht die Stunden-Spalte auf 18.
  /** @param {HTMLElement} el @param {DpSub} sub */
  _syncTimeColumns(el, sub) {
    const use12h = getTimeFormat() === '12h';
    // Die laufende Stunde IM HAUSHALT (Anzeigezone), nicht die Uhr des Geraets.
    const { values, selected: sel, focus } = timeColumns(sub.iso, {
      use12h, step: Number(this.getAttribute('step')) || 5, nowHour: nowFields()?.hour ?? 0,
    });
    /** @param {string} part @param {number} v */
    const label = (part, v) => (part === 'period' ? (v ? 'PM' : 'AM')
      : part === 'hour' && use12h ? String(v) : pad2(v));
    el.querySelectorAll('.ydp-time__list').forEach((node) => {
      const list = /** @type {HTMLElement} */ (node);
      const part = list.dataset.part || '';
      const hadFocus = list.contains(document.activeElement);
      list.replaceChildren();
      values[part].forEach((v) => {
        const opt = document.createElement('button');
        opt.type = 'button';
        opt.className = 'ydp-time__opt';
        opt.setAttribute('role', 'option');
        opt.dataset.value = String(v);
        opt.textContent = label(part, v);
        opt.tabIndex = -1;
        if (v === sel[part]) opt.setAttribute('aria-selected', 'true');
        list.appendChild(opt);
      });
      // Fokuszeile (Markierung, ohne Wert die laufende Stunde) traegt den
      // Tabstopp und steht in der Mitte der Spalte, ohne die Seite zu bewegen
      // (scrollIntoView rollte auch den Dialog darunter). Gewaehlt ist ohne
      // Wert nichts.
      const target = /** @type {HTMLElement|null} */ (list.querySelector(`[data-value="${focus[part]}"]`)
        || list.firstElementChild);
      if (target) target.tabIndex = 0;
      if (hadFocus) target?.focus({ preventScroll: true });
      if (target) list.scrollTop = target.offsetTop - (list.clientHeight - target.offsetHeight) / 2;
    });
  }

  /** @param {HTMLElement} el @param {DpSub} sub @param {string} part @param {number} value */
  _pickTime(el, sub, part, value) {
    const iso = pickTime(sub.iso, part, value, {
      use12h: getTimeFormat() === '12h', nowHour: nowFields()?.hour ?? 0,
    });
    this._setSubIso(sub, iso, true);
    if (part === 'minute') { this._returnFocus(); return; }
    this._syncTimeColumns(el, sub);
  }

  /** @param {KeyboardEvent} e @param {HTMLElement} list */
  _timeListKeys(e, list) {
    const cur = /** @type {HTMLElement|null} */ (document.activeElement);
    if (!cur?.classList.contains('ydp-time__opt')) return;
    /** @type {Element|null} */
    let next = null;
    if (e.key === 'ArrowDown') next = cur.nextElementSibling;
    else if (e.key === 'ArrowUp') next = cur.previousElementSibling;
    else if (e.key === 'Home') next = list.firstElementChild;
    else if (e.key === 'End') next = list.lastElementChild;
    const target = /** @type {HTMLElement|null} */ (next);
    if (target) {
      e.preventDefault();
      cur.tabIndex = -1;
      target.tabIndex = 0;
      target.focus();
      target.scrollIntoView({ block: 'nearest' });
    }
  }
}

if (!customElements.get('yuvomi-datepicker')) {
  customElements.define('yuvomi-datepicker', YuvomiDatepicker);
}

export { YuvomiDatepicker, timeColumns, pickTime };
