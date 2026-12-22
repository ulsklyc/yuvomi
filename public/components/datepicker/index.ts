/**
 * Module: yuvomi-datepicker web component (phase 4, R3: folder, TypeScript, lit-html)
 * Purpose: the shared date/time input of the whole app. Typing stays the quick path (locale
 *          parsing as before, #442); the icon trigger, arrow down in the field and a finger tap
 *          into the field open a glass popover (calendar grid / columns hour | minute, #2671).
 *          Only without the Popover API does touch fall back to the native OS sheet
 *          (showPicker()).
 * Dependencies: /i18n.js (format/parse), ./templates.ts (markup), ./calendar-panel.ts and
 *          ./time-panel.ts (the two sheets of the popover).
 *
 * API (modelled on the native input, so the switch is mechanical):
 *   type="date" | "time" | "datetime"   (default: date)
 *   value  - canonical ISO: "YYYY-MM-DD", "HH:MM" or "YYYY-MM-DDTHH:MM".
 *            The setter also takes the locale display format and normalises it.
 *   min / max - ISO bounds (date only; optional)
 *   step   - minute grid of the minute column (default 5)
 *   disabled
 *   The property `.value` always returns the canonical ISO form (or "").
 *   Fires `input` + `change` (bubbling) on every change of value.
 */
import {
  t,
  parseDateInput,
  formatDateInput,
  parseTimeInput,
  formatTimeInput,
  dateInputPlaceholder,
  timeInputPlaceholder,
} from '/i18n.js';
import { overlayHost } from '/utils/overlay-host.ts';
import { holdUntilStyled, warmStyle } from '/utils/component-style.ts';
import { draw } from '/utils/lit-draw.ts';
import { fieldsTemplate, type SubKind } from './templates.ts';
import { CalendarPanel } from './calendar-panel.ts';
import { drawTime, syncTime, type TimeContext } from './time-panel.ts';

// The sheet no longer stands in index.html (critique R19): preloaded when idle after the
// start, and a field that appears before it stays invisible until it is there
// (utils/component-style.ts).
const STYLE = '/styles/datepicker.css';
warmStyle(STYLE);

const VALID_TYPES = ['date', 'time', 'datetime'];

interface DpSub { kind: SubKind; wrap: HTMLElement; input: HTMLInputElement; native: HTMLInputElement; trigger: HTMLButtonElement; iso: string }

class YuvomiDatepicker extends HTMLElement {
  // form-associated: shows up in form.elements / FormData through `name`, so name-based
  // reads (form.elements.x.value) get the ISO value.
  static formAssociated = true;

  static get observedAttributes() {
    return ['type', 'value', 'min', 'max', 'step', 'disabled', 'placeholder'];
  }

  _internals: ElementInternals | undefined;
  _type = 'date';
  _subs: DpSub[] = [];
  /** The reused top-layer popover. */
  _popover: HTMLElement | null = null;
  /** The field whose popover is open. */
  _activeSub: DpSub | null = null;
  /** Where the focus goes back after Esc or a finished choice. */
  _returnTo: HTMLElement | null = null;
  /** Set while the popover was opened by a finger: it then carries "type in". */
  _byTap = false;
  /** The month sheet of the popover (calendar-panel.ts). */
  _calendar = new CalendarPanel();
  _built = false;

  constructor() {
    super();
    this._internals = this.attachInternals?.();
    this._onDocPointer = this._onDocPointer.bind(this);
    this._reposition = this._reposition.bind(this);
  }

  connectedCallback() {
    if (this._built) return;
    const type = this.getAttribute('type');
    this._type = type && VALID_TYPES.includes(type) ? type : 'date';
    this._built = true;
    holdUntilStyled(this, STYLE);
    this._render();
    // take over the value attribute (tolerates ISO and the display format)
    if (this.hasAttribute('value')) this.value = this.getAttribute('value');
  }

  disconnectedCallback() {
    this._closePopover();
    this._popover?.remove();
    this._popover = null;
  }

  attributeChangedCallback(name: string, oldV: string | null, newV: string | null) {
    if (!this._built || oldV === newV) return;
    if (name === 'value') this.value = newV;
    else if (name === 'disabled') this._syncDisabled();
    else if (name === 'placeholder') this._syncPlaceholders();
  }

  // ── public property: canonical ISO ──────────────────────────────────────
  get value(): string {
    if (this._type === 'datetime') {
      const d = this._subs.find((s) => s.kind === 'date')?.iso || '';
      const tm = this._subs.find((s) => s.kind === 'time')?.iso || '';
      if (d && tm) return `${d}T${tm}`;
      return d || '';
    }
    return this._subs[0]?.iso || '';
  }

  set value(v: string | null | undefined) {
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

  // ── build ───────────────────────────────────────────────────────────────
  _render() {
    const kinds: SubKind[] = this._type === 'datetime' ? ['date', 'time']
      : this._type === 'time' ? ['time'] : ['date'];
    this.classList.add('ydp');
    if (this._type === 'datetime') this.classList.add('ydp--datetime');

    // The host carries the id (for the .value contract) but is not labelable; the inner field
    // gets its name from the `label` attribute instead. aria-describedby (an error or hint
    // region) goes on to the inner field.
    const label = this._resolveLabel();
    const describedBy = this.getAttribute('aria-describedby');
    draw(this, fieldsTemplate(kinds.map((kind) => ({
      kind,
      placeholder: kind === 'date' ? dateInputPlaceholder() : timeInputPlaceholder(),
      label,
      describedBy,
    }))));

    this._subs = kinds.map((kind, i) => {
      const wrap = this.querySelectorAll<HTMLElement>('.ydp__sub')[i];
      const sub: DpSub = {
        kind,
        wrap,
        input: wrap.querySelector<HTMLInputElement>('.ydp__input')!,
        native: wrap.querySelector<HTMLInputElement>('.ydp__native')!,
        trigger: wrap.querySelector<HTMLButtonElement>('.ydp__trigger')!,
        iso: '',
      };
      this._bindSub(sub);
      return sub;
    });
    this._syncDisabled();
  }

  // Accessible name of the inner field: an explicit `label` attribute, else a matching
  // <label for="hostId">, else a wrapping <label>. Migrated native fields so keep their name
  // without extra wiring.
  _resolveLabel() {
    const explicit = this.getAttribute('label');
    if (explicit) return explicit;
    if (this.id) {
      const forLabel = document.querySelector(`label[for="${CSS.escape(this.id)}"]`);
      if (forLabel) return (forLabel.textContent ?? '').trim();
    }
    const wrapping = this.closest('label');
    if (wrapping) return (wrapping.textContent ?? '').trim();
    return '';
  }

  _bindSub(sub: DpSub) {
    const isDate = sub.kind === 'date';
    const parse = isDate ? parseDateInput : parseTimeInput;
    const format = isDate ? formatDateInput : formatTimeInput;

    // Typing: allow only sensible characters (as the former js-date/time inputs)
    const allow = isDate ? /[\d./-]/ : /[\d:.,hH apmAPM]/;
    sub.input.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length !== 1) return;
      if (!allow.test(e.key)) e.preventDefault();
    });

    // Blur: normalise and mirror validity (min/max bounds included). Emits
    // only when the ISO value or the validity actually CHANGE across the
    // blur (#3453): a focus change with no typing (arrow-down into the
    // calendar, a day click) blurred the field unchanged but still fired
    // input+change with the stale value - any consumer that saves or
    // reloads on change without comparing did that on a mere tab-out.
    sub.input.addEventListener('blur', () => {
      const wasIso = sub.iso;
      const wasInvalid = sub.wrap.classList.contains('is-invalid');
      const raw = sub.input.value.trim();
      const iso = parse(raw);
      let nowInvalid: boolean;
      if (raw && (!iso || this._outOfRange(sub.kind, iso))) {
        sub.wrap.classList.add('is-invalid');
        sub.input.setAttribute('aria-invalid', 'true');
        sub.iso = '';               // out of bounds is not kept as valid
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

    // Live typing: keep the ISO value up to date without rewriting the display. Red comes
    // only on blur; here the error state is only lifted once a valid value within the bounds
    // is reached.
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

    // On a finger a tap into the field opens the choice instead of the keyboard (#2671);
    // "type in" in the sheet fetches the keyboard. With mouse or keyboard the field stays a
    // text field - no sheet that opens while tabbing through or correcting a digit; the
    // button and arrow down open it there. Decided per tap (pointerType), not per device: a
    // laptop with a touch screen gets the sheet on a finger and the field with the mouse.
    // Without the Popover API (#2107) it stays a field.
    let tap = false;
    sub.input.addEventListener('pointerdown', (e: PointerEvent) => {
      // Whoever already types in the field (after "type in") sets the cursor with a finger:
      // that is no tap that fetches the sheet and takes the keyboard away.
      tap = (e.pointerType === 'touch' || e.pointerType === 'pen') && document.activeElement !== sub.input;
      if (!tap || this._activeSub === sub || this.hasAttribute('disabled') || !this._supportsPopover()) return;
      e.preventDefault(); // no focus, so no keyboard
    });
    // A gesture that was cancelled (scrolling that began on the field) is no tap.
    sub.input.addEventListener('pointercancel', () => { tap = false; });
    sub.input.addEventListener('click', () => {
      const byTap = tap;
      tap = false;
      if (!byTap || this.hasAttribute('disabled') || !this._supportsPopover()) return;
      // A tap into the field with the sheet open does what "type in" does: the focus is in the
      // field already, the sheet closes.
      if (this._activeSub === sub) { this._closePopover(); return; }
      this._openPopover(sub, { byTap: true });
    });
    sub.input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this._activeSub === sub) {
        e.preventDefault();
        this._closePopover();
      } else if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        // Arrow down leads from the keyboard into the choice
        e.preventDefault();
        if (this._activeSub !== sub) this._openPopover(sub, { returnTo: sub.input });
        else { // stayed open (clicked into the field with the mouse): go in
          const into = this._popover?.querySelector<HTMLElement>('[aria-selected="true"]')
            || this._popover?.querySelector<HTMLElement>('[tabindex="0"]') || null;
          into?.focus();
        }
      }
    });

    // Trigger: the DOM popover is the primary path on every pointer type - it is driven by
    // the DOM entirely and opens reliably on desktop and touch. The native OS sheet
    // (showPicker) stays a fallback for touch browsers without the Popover API (very old iOS
    // <17): on iOS showPicker() on a hidden proxy input (opacity 0/aria-hidden) is a silent
    // no-op without an exception, which is why it is no good as the primary path.
    sub.trigger.addEventListener('click', () => {
      if (this.hasAttribute('disabled')) return;
      const coarse = window.matchMedia?.('(pointer: coarse)').matches;
      if (coarse && !this._supportsPopover() && this._openNative(sub)) return;
      this._openPopover(sub);
    });

    // the native input writes ISO back
    sub.native.addEventListener('change', () => {
      if (sub.native.value) this._setSubIso(sub, sub.native.value, true);
    });
  }

  // Popover API present? (The top-layer popover is the preferred path; only without it does
  // touch fall back to the native OS sheet.)
  _supportsPopover() {
    return typeof HTMLElement !== 'undefined'
      && typeof HTMLElement.prototype.showPopover === 'function';
  }

  _openNative(sub: DpSub) {
    try {
      sub.native.value = sub.iso || '';
      const min = this.getAttribute('min');
      const max = this.getAttribute('max');
      if (min) sub.native.min = min;
      if (max) sub.native.max = max;
      sub.native.showPicker();
      return true;
    } catch {
      return false; // showPicker unavailable: fall back to the popover
    }
  }

  // ── set a value (from popover / native / property) ─────────────────────
  _setSubIso(sub: DpSub | undefined, rawValue: string | null | undefined, emit: boolean) {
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

  // A date outside the optional min/max bounds? (Typed values only - values stored through
  // the attribute are deliberately not dropped.)
  _outOfRange(kind: SubKind, iso: string) {
    if (kind !== 'date' || !iso) return false;
    const min = this.getAttribute('min');
    const max = this.getAttribute('max');
    return (!!min && iso < min) || (!!max && iso > max);
  }

  // Writing direction (RTL for ar/fa): at the nearest dir ancestor, else <html>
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

  // ── popover (top layer) ─────────────────────────────────────────────────
  _ensurePopover() {
    if (this._popover) return this._popover;
    const el = document.createElement('div');
    el.className = 'ydp-popover';
    el.setAttribute('popover', 'manual');
    el.setAttribute('role', 'dialog');
    el.addEventListener('keydown', (e) => {
      // Esc closes ONLY the calendar. `preventDefault` takes the close request away from the
      // native dialog underneath (else the form would go too), and the modal leaves an Esc
      // that was already handled alone (modal.js, onEscape). The focus goes back where the
      // sheet came from (_returnTo); before, it asked `_activeSub` only AFTER closing and
      // stayed on a row of the hidden sheet.
      if (e.key === 'Escape') { e.preventDefault(); this._returnFocus(); return; }
      if (e.key === 'Tab') this._trapTab(e, el);
    });
    this._popover = el;
    return el;
  }

  // Keep the focus in the popover (role="dialog"): let Tab wrap at the edges.
  _trapTab(e: KeyboardEvent, el: HTMLElement) {
    const focusable = [...el.querySelectorAll<HTMLElement>('button:not([tabindex="-1"]):not(:disabled), [tabindex="0"]')]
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

  _openPopover(sub: DpSub, { byTap = false, returnTo = null }: { byTap?: boolean, returnTo?: HTMLElement | null } = {}) {
    // Without the Popover API the calendar sheet is not available (#2107): reset.css hides
    // every `[popover]`, and an `aria-expanded="true"` with a focus jump reported a dialog
    // nobody sees. Typing stays.
    if (!this._supportsPopover()) return;
    const el = this._ensurePopover();
    // IN THE DIALOG IT OPENS FROM (D7): outside a modal <dialog> everything is inert, even a
    // popover in the top layer above it. Without a dialog it stays `document.body`. On every
    // open, because the same picker can open in another context.
    const host = overlayHost(this);
    if (el.parentNode !== host) host.appendChild(el);
    this._activeSub = sub;
    // After Esc or a finished choice back to the button, after arrow down into the field; on
    // a finger never into the field, else the keyboard would come.
    this._returnTo = returnTo || sub.trigger;
    // "Type in" only on a finger: with the keyboard the field is one Esc away, on a finger it
    // is the way to the keyboard (#2671). In the calendar next to Today/Clear, under the time
    // columns in a footer of its own.
    this._byTap = byTap;
    // Accessible name of the dialog and writing direction (RTL for ar/fa)
    el.setAttribute('aria-label', this._resolveLabel()
      || (sub.kind === 'date' ? t('datepicker.openCalendar') : t('datepicker.openTimePicker')));
    el.dir = this._dir();
    if (sub.kind === 'date') this._openCalendar(el, sub);
    else this._drawTime(el, sub);

    sub.trigger.setAttribute('aria-expanded', 'true');
    try { el.showPopover(); } catch { /* already open */ }
    this._position(sub.trigger, el);
    document.addEventListener('pointerdown', this._onDocPointer, true);
    window.addEventListener('resize', this._reposition, { passive: true });
    window.addEventListener('scroll', this._reposition, { passive: true, capture: true });

    // Focus into the active choice. Centre the columns only now: before showPopover() the
    // list has no height.
    if (sub.kind === 'time') this._syncTime(el, sub);
    (el.querySelector<HTMLElement>('[aria-selected="true"]') || el.querySelector<HTMLElement>('[tabindex="0"]')
      || el.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
  }

  /** "Type in": sheet closed, focus into the field. Only for a sheet a finger opened. */
  _typeIn(sub: DpSub) {
    return this._byTap ? () => { this._closePopover(); sub.input.focus(); } : null;
  }

  // After a finished choice (day, minute, Today, Clear) and with Esc: sheet closed, focus
  // where it came from (_returnTo).
  _returnFocus() {
    const target = this._returnTo;
    this._closePopover();
    target?.focus();
  }

  // Mirror what is typed into the open sheet (left open because someone clicked into the
  // field with the mouse): the columns mark hour and minute, the calendar jumps to the month
  // of the day.
  _syncPopover(sub: DpSub) {
    if (this._activeSub !== sub || !this._popover) return;
    if (sub.kind === 'time') { this._syncTime(this._popover, sub); return; }
    this._calendar.follow();
  }

  _closePopover() {
    if (!this._popover) return;
    try { this._popover.hidePopover(); } catch { /* was closed */ }
    this._activeSub?.trigger.setAttribute('aria-expanded', 'false');
    this._activeSub = null;
    this._returnTo = null;
    this._byTap = false;
    document.removeEventListener('pointerdown', this._onDocPointer, true);
    window.removeEventListener('resize', this._reposition);
    window.removeEventListener('scroll', this._reposition, true);
  }

  _onDocPointer(e: Event) {
    const target = e.target as Node | null;
    if (this._popover?.contains(target)) return;
    if (this._activeSub?.wrap.contains(target)) return;
    this._closePopover();
  }

  _reposition() {
    if (this._activeSub && this._popover) this._position(this._activeSub.trigger, this._popover);
  }

  _position(anchor: HTMLElement, el: HTMLElement) {
    const r = anchor.getBoundingClientRect();
    const pw = el.offsetWidth || 320;
    const ph = el.offsetHeight || 320;
    const gap = 6;
    // LTR: aligned to the trigger's right; RTL: to its left - then clamped against collisions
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

  // ── calendar and time columns (calendar-panel.ts, time-panel.ts) ─────────
  _openCalendar(el: HTMLElement, sub: DpSub) {
    this._calendar.open(el, {
      iso: () => sub.iso,
      min: () => this.getAttribute('min'),
      max: () => this.getAttribute('max'),
      rtl: this._dir() === 'rtl',
      pick: (iso) => { this._setSubIso(sub, iso, true); this._returnFocus(); },
      onTypeIn: this._typeIn(sub),
      reposition: () => this._position(sub.trigger, el),
    });
  }

  _timeContext(sub: DpSub): TimeContext {
    return {
      iso: () => sub.iso,
      step: () => Number(this.getAttribute('step')) || 5,
      set: (iso) => this._setSubIso(sub, iso, true),
      done: () => this._returnFocus(),
      onTypeIn: this._typeIn(sub),
    };
  }

  _drawTime(el: HTMLElement, sub: DpSub) {
    drawTime(el, this._timeContext(sub));
  }

  _syncTime(el: HTMLElement, sub: DpSub) {
    syncTime(el, this._timeContext(sub));
  }
}

if (!customElements.get('yuvomi-datepicker')) {
  customElements.define('yuvomi-datepicker', YuvomiDatepicker);
}

export { YuvomiDatepicker };
