// Form feedback: field errors and button states of a dialog form (phase 4, B3,
// decision E2). Moved out of components/modal.js, which re-exports every name
// until the last page imports from here.
import { t, getNumberFormat } from '/i18n.js';
import { expandIn } from '/utils/collapse.ts';
import { durationToken } from '/utils/motion-tokens.ts';

/** Eingabefeld, das einen Wert und eine Pflichtregel hat. */
type FieldControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** Ein Eintrag fuer reportFieldErrors: Feld und Meldung. */
type FieldProblem = [Element | null | undefined, string];

interface ReportFieldOptions {
  focus?: boolean;
  live?: boolean;
}

let _fieldErrorSeq = 0;

/**
 * Stellt sicher, dass die Feldgruppe eine Fehlermeldung besitzt und dass das
 * Eingabefeld per `aria-describedby` darauf zeigt. Ohne diese Verknüpfung
 * bekommen Screenreader die Meldung nie zu hören - ein Sammelbanner am
 * Formularende erfüllt WCAG 3.3.1 nicht.
 */
function _ensureFieldError(group: HTMLElement, input: Element, message: string | undefined, { live = true }: { live?: boolean } = {}) {
  // Defensiv: die Klassen-Umschaltung funktioniert auch auf schlanken
  // Containern, das Anlegen einer Meldung braucht einen echten DOM-Knoten.
  if (typeof group.querySelector !== 'function' || typeof group.appendChild !== 'function') return;

  let el = group.querySelector<HTMLElement>('.form-field__error');
  const created = !el;
  if (!el) {
    el = document.createElement('p');
    el.className = 'form-field__error';
  }
  // Live-Region: Screenreader hören die Meldung auch dann, wenn der Fokus
  // nicht springt (Critique-Folgebefund zu WCAG 4.1.3). SPRINGT er aufs Feld,
  // liest der Screenreader die Meldung dort ueber aria-describedby vor - eine
  // Alarm-Rolle daneben sagte sie ein zweites Mal, und beim Speichern mit
  // mehreren Fehlern liefen mehrere Alarme ineinander (Critique R19 Nachlese,
  // Guide accessible-error-announcement: "avoid double announcement").
  // Gesetzt bzw. genommen VOR der Textaenderung, sonst gilt sie fuer diese
  // schon nicht mehr.
  if (live) el.setAttribute?.('role', 'alert');
  else el.removeAttribute?.('role');
  if (created) {
    el.textContent = t('common.required');
    // Direkt hinter das Feld, nicht ans Gruppenende: liegen Hinweistexte
    // dazwischen, rutscht die Meldung sonst weit weg (gemessen 86px beim
    // Passwortfeld) und liest sich als Fehler des ganzen Formulars.
    // AUSNAHME DIE FORMULARZEILE (`.form-row`, utils/form-row.ts; R19): dort
    // steht das Feld in der rechten Spalte, und eine Meldung dahinter drueckte
    // es auf seine Mindestbreite (gemessen 52px im CardDAV-Dialog bei 390).
    // Die Meldung gehoert unter die Zeile, ueber beide Spalten (layout.css).
    if (group.classList?.contains?.('form-row')) {
      group.appendChild(el);
    } else if (typeof input.insertAdjacentElement === 'function') {
      input.insertAdjacentElement('afterend', el);
    } else {
      group.appendChild(el);
    }
  }
  if (message && el.textContent !== message) {
    // Eigene Meldung (z. B. „Enddatum vor Startdatum") anzeigen; den bisherigen
    // Text zum Wiederherstellen merken, damit eine spätere Pflichtfeld-
    // Validierung nicht die veraltete Spezialmeldung zeigt.
    if (el.dataset && el.dataset.defaultText === undefined) el.dataset.defaultText = el.textContent as string;
    el.textContent = message;
  } else if (!message && el.dataset && el.dataset.defaultText !== undefined) {
    el.textContent = el.dataset.defaultText;
    delete el.dataset.defaultText;
  }
  if (!el.id) el.id = `${input.id || `modal-field-${++_fieldErrorSeq}`}-error`;
  const describedBy = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  if (!describedBy.includes(el.id)) {
    describedBy.push(el.id);
    input.setAttribute('aria-describedby', describedBy.join(' '));
  }
}

/* Erstes Fehlerfeld in den Blick holen: Fokus ohne Doppel-Scroll, dann das
 * Feld mittig in den scrollbaren Modal-Body scrollen. Ohne das verortete nur
 * ein Toast unten links den Fehler - bei langen Formularen blieb das Feld
 * unsichtbar (Critique P1). */
/**
 * Liest der Screenreader die Meldung beim Fokus selbst? Ja, wenn der Fokus
 * auf genau dem Element landet, das aria-describedby traegt - ein natives
 * Feld. Ein Custom Element (yuvomi-datepicker) gibt den Fokus an sein inneres
 * Feld weiter, die Beschreibung haengt aber am Aussenelement.
 */
function _describesOnFocus(input: Element | null | undefined) {
  return typeof input?.matches === 'function' && input.matches('input, select, textarea, button');
}

function _focusField(input: Element) {
  // Ein Feld hinter einem geschlossenen "Weitere Angaben" (advancedSection)
  // ist nicht fokussierbar und unsichtbar: der Fehler klappt seinen Abschnitt
  // auf, statt ins Leere zu zeigen (R24, Umbuchung/Darlehen).
  for (let d = input?.closest?.('details:not([open])') as HTMLDetailsElement | null | undefined; d; d = d.parentElement?.closest?.('details:not([open])') as HTMLDetailsElement | null | undefined) d.open = true;
  // Custom Elements (z. B. yuvomi-datepicker) sind selbst nicht fokussierbar:
  // stattdessen ihren inneren Formular-Knoten fokussieren.
  const isNative = typeof input.matches === 'function' && input.matches('input, select, textarea, button');
  const focusTarget = ((!isNative && typeof input.querySelector === 'function'
    ? input.querySelector('input, select, textarea')
    : null) ?? input) as HTMLElement;
  if (typeof focusTarget.focus === 'function') focusTarget.focus({ preventScroll: true });
  if (typeof input.scrollIntoView === 'function') {
    // Bewusst instant statt smooth: Chrome bricht einen laufenden Smooth-
    // Scroll bei der gleichzeitigen Fehlertext-Einfügung ab (live gemessen),
    // und ein Fehler soll das Feld ohnehin SOFORT verorten.
    input.scrollIntoView({ block: 'center' });
  }
}

function _validateField(input: FieldControl, { live = true }: { live?: boolean } = {}) {
  const group = (input.closest('.form-field') ?? input.parentElement) as HTMLElement | null;
  const hasValue = input.value.trim().length > 0;
  const wasShown = Boolean(group?.classList.contains?.('form-field--error'));
  if (group) _ensureFieldError(group, input, undefined, { live });
  group?.classList.toggle('form-field--error', !hasValue);
  group?.classList.toggle('form-field--valid', hasValue);
  input.setAttribute('aria-invalid', String(!hasValue));
  // Die Meldung zieht auf, statt zu erscheinen: sie ist eine Zeile hoch, und
  // alles darunter rueckte in einem Frame um rund 24px - auch der Knopf, auf
  // den der Zeiger gerade zielt (R18). `expandIn` ist der Baustein dafuer.
  if (!hasValue && !wasShown) {
    const el = typeof group?.querySelector === 'function' ? group.querySelector<HTMLElement>('.form-field__error') : null;
    if (el) expandIn(el, { duration: durationToken('--duration-md', 200) });
  }

  if (!hasValue && group) {
    const count = parseInt(group.dataset.errorCount ?? '0', 10) + 1;
    group.dataset.errorCount = String(count);
    if (count >= 2) {
      group.classList.remove('form-field--error-repeat');
      void group.offsetWidth;
      group.classList.add('form-field--error-repeat');
      group.addEventListener('animationend', () => group.classList.remove('form-field--error-repeat'), { once: true });
    }
  } else if (hasValue && group) {
    group.dataset.errorCount = '0';
  }

  return hasValue;
}

/**
 * Felder, in die schon jemand geschrieben hat - je Knoten, ohne Spur im DOM.
 *
 * EIN UNBERUEHRTES PFLICHTFELD RUEGT NICHT (R18). Der Dialog oeffnet mit dem
 * Fokus im ersten Feld; der erste Tab, der Griff zum Datumswaehler, ein Klick
 * daneben - alles ein `blur` auf einem leeren Titel, und jedes davon meldete
 * "Dieses Feld ist erforderlich.", bevor irgendwer etwas versaeumt hatte
 * ("Neuer Termin", zwei Laeufe). Geruegt wird, wo eine Eingabe FEHLT: nach
 * dem Absenden (`validateAll`) oder wenn jemand das Feld beschrieben und
 * wieder geleert hat. Wer es nur durchquert, hat nichts falsch gemacht.
 */
const _touchedFields = new WeakSet();

export function wireBlurValidation(formContainer: ParentNode) {
  formContainer.querySelectorAll<FieldControl>('input[required], select[required], textarea[required]').forEach((input) => {
    input.addEventListener('blur', () => {
      const pristineEmpty = input.value.trim().length === 0
        && !_touchedFields.has(input)
        && input.getAttribute('aria-invalid') !== 'true';
      if (pristineEmpty) return;
      _validateField(input);
    });
    // Sofortige Entwarnung: ist das Feld bereits als fehlerhaft markiert,
    // räumt die nächste Eingabe den Fehler ohne erneuten Blur auf.
    input.addEventListener('input', () => {
      _touchedFields.add(input);
      if (input.getAttribute('aria-invalid') === 'true') _validateField(input);
    });
  });
}

export function validateAll(formContainer: ParentNode) {
  let firstInvalid: FieldControl | null = null;
  let allValid = true;

  // Beim Absenden: der Fokus geht aufs erste leere Pflichtfeld und liest dort
  // seine Meldung - keine Alarm-Rolle je Feld daneben (Critique R19 Nachlese,
  // dieselbe Regel wie reportFieldErrors). Beim Verlassen eines Feldes (Blur)
  // bleibt die Meldung eine Live-Region, dort springt kein Fokus.
  formContainer.querySelectorAll<FieldControl>('input[required], select[required], textarea[required]').forEach((input) => {
    const valid = _validateField(input, { live: !_describesOnFocus(input) });
    if (!valid && !firstInvalid) firstInvalid = input;
    if (!valid) allValid = false;
  });

  if (firstInvalid) _focusField(firstInvalid);
  return allValid;
}

/**
 * Meldet einen feldbezogenen Fehler mit eigener Meldung am Ort des Geschehens:
 * Meldung unter dem Feld (aria-describedby), Fehler-Rahmen über die
 * form-field--error-Tokens, Fokus + Scroll aufs Feld. Ersetzt die ortlosen
 * Fehler-Toasts der Modal-Speicherpfade (Critique P1); der Fehler räumt sich
 * bei der nächsten Eingabe im Feld selbst auf. Gibt immer false zurück, damit
 * Speicherpfade kompakt `return reportFieldError(...)` abbrechen können.
 */
export function reportFieldError(input: Element | null | undefined, message: string, { focus = true, live = !(focus && _describesOnFocus(input)) }: ReportFieldOptions = {}): false {
  if (!input) return false;
  const group = ((typeof input.closest === 'function' ? input.closest('.form-field') : null) ?? input.parentElement) as HTMLElement | null;
  if (!group) return false;

  const wasShown = Boolean(group.classList?.contains?.('form-field--error'));
  _ensureFieldError(group, input, message, { live });
  group.classList?.add('form-field--error');
  group.classList?.remove('form-field--valid');
  // Dieselbe Bewegung wie in _validateField: die Meldung zieht auf.
  if (!wasShown && typeof group.querySelector === 'function') {
    const el = group.querySelector<HTMLElement>('.form-field__error');
    if (el) expandIn(el, { duration: durationToken('--duration-md', 200) });
  }
  input.setAttribute?.('aria-invalid', 'true');
  if (focus) _focusField(input);

  if (typeof input.addEventListener === 'function' && typeof input.removeEventListener === 'function') {
    const clear = () => {
      input.removeEventListener('input', clear);
      input.removeEventListener('change', clear);
      _clearFieldErrorIn(group, input);
    };
    input.addEventListener('input', clear);
    input.addEventListener('change', clear);
  }
  return false;
}

function _clearFieldErrorIn(group: HTMLElement, input: Element) {
  group.classList?.remove('form-field--error');
  input.setAttribute?.('aria-invalid', 'false');
  const el = typeof group.querySelector === 'function' ? group.querySelector<HTMLElement>('.form-field__error') : null;
  if (el?.dataset?.defaultText !== undefined) {
    el.textContent = el.dataset.defaultText;
    delete el.dataset.defaultText;
  }
}

/**
 * Raeumt einen Feldfehler, den `reportFieldError()` gesetzt hat, ohne dass im
 * Feld getippt wurde - fuer Handler, die denselben Wert erneut pruefen (eine
 * Suche, die beim zweiten Versuch klappt). Sonst raeumt ihn erst die naechste
 * Eingabe, und das Feld stuende mit dem alten Fehler neben gueltigen Treffern.
 */
export function clearFieldError(input: Element | null | undefined) {
  if (!input) return;
  const group = ((typeof input.closest === 'function' ? input.closest('.form-field') : null) ?? input.parentElement) as HTMLElement | null;
  if (!group) return;
  _clearFieldErrorIn(group, input);
}

/**
 * ALLE FELDFEHLER EINES FORMULARS AUF EINMAL (Critique R19, 2026-10-16).
 *
 * Die Speicherpfade prueften Feld fuer Feld und brachen beim ersten Fehler ab:
 * wer im Budget Titel UND Kategorie vergass, sah erst den einen Fehler, dann
 * nach dem naechsten Klick den anderen - und der Titel wurde vor dem Betrag
 * geprueft, obwohl der Betrag oben steht. Hier stehen alle Meldungen zugleich
 * an ihren Feldern, und der Fokus geht auf das ERSTE fehlerhafte Feld in der
 * Reihenfolge des Dokuments, nicht in der Reihenfolge der Pruefung.
 *
 * Ein Eintrag ist `[feld, meldung]`; leere Eintraege (`false`, `null`, ein
 * fehlendes Feld) zaehlen nicht, sodass ein Aufrufer `bedingung && [feld, text]`
 * schreiben kann. Mehrere Meldungen fuer DASSELBE Feld: die erste gewinnt.
 *
 * @param {Array<[Element|null|undefined, string]|false|null|undefined>} errors
 * @returns {boolean} true, wenn mindestens ein Fehler gemeldet wurde
 */
export function reportFieldErrors(errors: ReadonlyArray<FieldProblem | false | null | undefined> | null | undefined) {
  const seen = new Set<Element>();
  const list: Array<[Element, string]> = [];
  for (const entry of errors ?? []) {
    const input = Array.isArray(entry) ? entry[0] : null;
    if (!input || seen.has(input)) continue;
    seen.add(input);
    list.push(entry as [Element, string]);
  }
  if (!list.length) return false;
  // Node.DOCUMENT_POSITION_FOLLOWING = 4: b steht hinter a.
  list.sort(([a], [b]) => {
    if (typeof a.compareDocumentPosition !== 'function') return 0;
    return (a.compareDocumentPosition(b) & 4) ? -1 : 1;
  });
  // Das erste Feld in DOM-Reihenfolge - destrukturiert, weil der
  // Initialen-Guard (test:initials) doppelte Null-Indizes als handgebaute
  // Initialen-Regel liest.
  const [[firstField]] = list;
  // EINE Ansage, nicht eine je Feld (Critique R19 Nachlese): der Fokus geht
  // aufs erste Feld, und dort liest der Screenreader dessen Meldung. Die
  // uebrigen stehen an ihren Feldern (aria-invalid, aria-describedby) und
  // werden beim Weitergehen gelesen - drei Alarme auf einmal liefen
  // ineinander. Nur ein Feld, das seine Beschreibung beim Fokus nicht selbst
  // liest (Datepicker), behaelt die Alarm-Rolle.
  for (const [input, message] of list) {
    reportFieldError(input, message, { focus: false, live: input === firstField && !_describesOnFocus(input) });
  }
  _focusField(firstField);
  return true;
}

/**
 * DIE REGELN DES MARKUPS, IN DER STIMME DER APP (Critique R21, a5).
 *
 * Ein Formular mit `novalidate` zeigt keine Browser-Blasen mehr - aber dann
 * prueft auch niemand mehr `required`, `min`, `max`, `step` und den Zahltyp,
 * die im Markup stehen. Statt sie im Handler ein zweites Mal von Hand
 * nachzurechnen, liest diese Funktion den ValidityState jedes Feldes (Guide
 * `forms`: "use ValidityState interfaces") und macht daraus Eintraege fuer
 * `reportFieldErrors()`: die Regel bleibt im Markup, die Meldung steht am Feld.
 *
 * Ausgenommen: Felder, die gerade nicht gezeichnet sind (`display: none` am
 * Feld oder einem Vorfahren - ihr Wert geht nicht mit), und die inneren Felder
 * des Datumsfelds, das seine Eingabe selbst prueft. Ein Feld in einem
 * zugeklappten „Weitere Angaben" zaehlt: der Aufklapper geht dafuer auf.
 *
 * @param {HTMLFormElement|null|undefined} form
 * @returns {Array<[Element, string]>}
 */
export function constraintErrors(form: HTMLFormElement | null | undefined) {
  const out: Array<[Element, string]> = [];
  for (const el of Array.from(form?.elements ?? []) as HTMLInputElement[]) {
    if (!el.willValidate || el.validity?.valid !== false) continue;
    if (el.closest?.('yuvomi-datepicker')) continue;
    const folded = el.closest?.('details:not([open])') as HTMLDetailsElement | null | undefined;
    if (folded) folded.open = true;
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) {
      // Auch aufgeklappt nicht gezeichnet: kein Feld, das jemand sieht.
      if (folded) folded.open = false;
      continue;
    }
    out.push([el, constraintMessage(el)]);
  }
  return out;
}

function constraintMessage(el: HTMLInputElement) {
  const v = el.validity;
  const num = (raw: string) => {
    const n = Number(raw);
    return Number.isFinite(n) ? getNumberFormat({ maximumFractionDigits: 6 }).format(n) : String(raw);
  };
  if (v.valueMissing) return t('common.required');
  if (v.badInput) return t('common.fieldNumber');
  if (v.rangeUnderflow) return t('common.fieldMin', { min: num(el.min) });
  if (v.rangeOverflow) return t('common.fieldMax', { max: num(el.max) });
  if (v.stepMismatch) {
    const step = Number(el.step);
    return Number.isInteger(step) && step === 1 ? t('common.fieldWholeNumber') : t('common.fieldStep', { step: num(el.step) });
  }
  return t('common.fieldInvalid');
}

export function btnSuccess(btn: HTMLElement, originalLabel?: string) {
  btn.classList.remove('btn--loading');
  const label = originalLabel ?? btn.textContent;
  btn.classList.add('btn--success');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reducedMotion) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.5');
    svg.setAttribute('aria-hidden', 'true');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    poly.setAttribute('points', '20 6 9 17 4 12');
    svg.appendChild(poly);
    btn.replaceChildren(svg);
  }
  setTimeout(() => {
    btn.classList.remove('btn--success');
    btn.textContent = label;
  }, 700);
}

export function btnLoading(btn: HTMLButtonElement) {
  btn.classList.add('btn--loading');
  btn.disabled = true;
  return () => {
    btn.classList.remove('btn--loading');
    btn.disabled = false;
  };
}

export function btnError(btn: HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    btn.classList.add('btn--error-static');
    setTimeout(() => btn.classList.remove('btn--error-static'), 700);
    return;
  }
  btn.classList.remove('btn--shaking');
  void btn.offsetWidth;
  btn.classList.add('btn--shaking');
  btn.addEventListener('animationend', () => btn.classList.remove('btn--shaking'), { once: true });
}
