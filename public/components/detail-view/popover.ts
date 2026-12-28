/**
 * Module: the read view as a popover (phase 4, R3, lit-html)
 * Purpose: a small card at its trigger: placed inside the window, keeps the focus, closes on Escape, on
 *          a click beside it and on the back gesture.
 * Dependencies: /components/dialog-focus.ts (rememberFocus), /utils/overlay-history.ts, ./rows.ts, ./footer.ts, ./close.ts, ./state.ts
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { rememberFocus } from '/components/dialog-focus.ts';
import { elementsOf } from '/utils/lit-draw.ts';
import { pushOverlay } from '/utils/overlay-history.ts';
import { closeDetailView } from './close.ts';
import { detailFooterEl, withPrimaryEdit } from './footer.ts';
import { bodyEl } from './rows.ts';
import { detailState } from './state.ts';
import type { ApplySections, DetailViewOptions } from './types.ts';

// Abstand des Popovers zum Auslöser und zum Viewport-Rand.
const POPOVER_GAP = 8;
const POPOVER_MARGIN = 8;

/**
 * Positioniert das Popover am Auslöser: erst messen, dann im Viewport halten.
 * Übernommen aus der erprobten Logik des Termin-Popups und hierher gezogen,
 * damit jedes Modul dieselbe Verankerung bekommt.
 */
function positionPopover(popover: HTMLElement, anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;

  const fitsBelow = rect.bottom + POPOVER_GAP + popRect.height <= viewportHeight - POPOVER_MARGIN;
  const top = fitsBelow
    ? rect.bottom + POPOVER_GAP
    : Math.max(POPOVER_MARGIN, rect.top - POPOVER_GAP - popRect.height);
  const left = Math.min(
    Math.max(POPOVER_MARGIN, rect.left),
    Math.max(POPOVER_MARGIN, viewportWidth - popRect.width - POPOVER_MARGIN),
  );
  const maxTop = Math.max(POPOVER_MARGIN, viewportHeight - popRect.height - POPOVER_MARGIN);

  popover.style.top = `${Math.min(Math.max(POPOVER_MARGIN, top), maxTop)}px`;
  popover.style.left = `${left}px`;
  // Der Ausgang nimmt die Karte zum Anker hin zurueck (detail-view.css): der
  // Ursprung ist die Kante am Anker, waagerecht dessen Anfang - in px
  // gerechnet wie die Position selbst, also ohne physische Seite im Blatt.
  popover.style.transformOrigin = `${Math.round(Math.min(Math.max(0, rect.left - left), popRect.width))}px ${fitsBelow ? '0' : '100%'}`;
}

/**
 * A card that grows after it was placed (a section that loads its own rows) keeps its
 * footer inside the window. Only upwards: a card that shrinks stays where it is.
 */
function keepInWindow(popover: HTMLElement) {
  if (typeof ResizeObserver !== 'function') return null;
  const observer = new ResizeObserver(() => {
    const maxTop = document.documentElement.clientHeight - popover.offsetHeight - POPOVER_MARGIN;
    if (parseFloat(popover.style.top) > maxTop) popover.style.top = `${Math.max(POPOVER_MARGIN, maxTop)}px`;
  });
  observer.observe(popover);
  return observer;
}

export function openAsPopover(opts: DetailViewOptions): ApplySections {
  // Ein vorheriges Popover hat openDetailView bereits abgeräumt. Hier erneut zu
  // schließen nähme dieser Ansicht ihre gerade vergebene Nummer, und alles
  // Nachgereichte fiele stillschweigend auf den Boden.
  // Im Popover führt „Bearbeiten" ins reguläre Formular-Modal statt in einen
  // Pane-Wechsel: ein 320px-Kärtchen ist kein Ort für sieben Selects, und der
  // Weg ist derselbe, den der Desktop schon immer ging.
  //
  // DIESELBE ORDNUNG WIE IM SHEET (Re-Kritik 2026-09-25, P2). Mit
  // `edit.primary` steht Bearbeiten dort als Primaerknopf am Ende und Löschen
  // zurueckgenommen am Anfang. Das Popover setzte Bearbeiten weiter VOR alle
  // Aktionen: Löschen stand 8px daneben, sein `--start` schob nichts mehr
  // auseinander (es war nicht mehr das erste), und „In Maps öffnen" rutschte
  // allein in eine zweite Zeile. Jetzt folgt es derselben Reihenfolge - in
  // 286px Innenbreite teilen sich Löschen und Maps die erste Zeile, Bearbeiten
  // steht als Hauptaktion unten am Ende, so weit von Löschen weg wie im Sheet.
  // Seit R19 immer so (withPrimaryEdit), nicht mehr nur mit `edit.primary`.
  const edit = opts.edit?.standalone ? {
    label: opts.edit.label ?? t('common.edit'),
    id: 'detail-popover-edit',
    onClick: () => { closeDetailView(); opts.edit!.standalone!(); },
  } : null;

  const footer = detailFooterEl(withPrimaryEdit(opts.actions, edit, { keepPrimary: opts.keepPrimary }));
  footer?.classList.add('detail-popover__footer');

  let body = bodyEl(opts);
  const [popover] = elementsOf(html`<div id="detail-view-popover" class="detail-popover" role="dialog" aria-modal="false" tabindex="-1" aria-labelledby="detail-popover-title"><h2
    class="detail-popover__title" id="detail-popover-title">${opts.title ?? ''}</h2>${body}${footer ?? nothing}</div>`);
  document.body.append(popover);
  positionPopover(popover, opts.anchor!);
  const growth = keepInWindow(popover);

  const onKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      // Den Fokus gibt closeDetailView() an den Ausloeser zurueck (#1083).
      closeDetailView();
      return;
    }
    if (e.key !== 'Tab') return;
    // Fokus im Popover halten: Es liegt am Ende des Body, ein durchlaufender
    // Tab würde sonst hinter dem Auslöser landen und den Bezug verlieren.
    const focusable = popover.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])');
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const onOutsideClick = (e: MouseEvent) => {
    if (popover.isConnected && popover.contains(e.target as Node)) return;
    // DER KLICK DANEBEN SCHLIESST NUR (Re-Kritik 2026-09-28, P1). Er lief
    // weiter zu dem, was darunter lag: im Kalender war das die leere
    // Wochenspalte, und wer die Leseansicht wegklickte, bekam das Formular
    // "Neuer Termin". Der Listener sitzt deshalb in der CAPTURE-Phase am
    // Dokument, also vor jedem Handler der Seite, und schluckt den Klick -
    // samt Standardaktion, sonst folgte ein Link darunter trotzdem. Angelegt
    // wird im Kalender seit R17 (Z2) ohnehin nur per Doppelklick oder langem
    // Druck, wie bei Apple Kalender (wireTimeGridCreate) - der Riegel hier
    // bleibt fuer jede andere Flaeche unter dem Popover. Ausgenommen sind nur
    // Klicks in einer ANDEREN Ebene (Dialog, Rueckfrage, Toast): sie liegen
    // ueber dem Popover, und ihr Knopf muss tun, was er sagt. Ebenso
    // Klicks aus Code (`el.click()`), die niemand "daneben" gesetzt hat.
    const inOtherLayer = typeof (e.target as Element | null)?.closest === 'function' && Boolean((e.target as Element).closest(
      '.modal-overlay, .toast-container, [role="dialog"], [role="alertdialog"]',
    ));
    if (popover.isConnected && e.isTrusted && !inOtherLayer) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    // Ohne Fokus-Rueckgabe: wer daneben klickt, wollte woanders hin, und ein
    // Sprung zurueck zum Ausloeser naehme ihm das Ziel weg.
    closeDetailView({ fokus: false });
  };

  detailState.popover = {
    el: popover,
    anchor: opts.anchor!,
    // Wie `openModal` den Ausloeser merkt - damit das Schliessen ihn auch nach
    // einem Neuaufbau wiederfindet (#1083).
    merker: rememberFocus(opts.anchor!),
    onClose: opts.onClose,
    // Die Sheet-Praesentation erbt den Marker der Zurueck-Geste von modal.js;
    // das Popover ist der zweite Weg dieser API und braucht deshalb seinen
    // eigenen (#871). Es hat keinen Dirty-Guard - eine Leseansicht kann nichts
    // zu verwerfen haben -, also geht es immer zu.
    overlayToken: pushOverlay(() => { closeDetailView(); }),
    teardown() {
      growth?.disconnect();
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('click', onOutsideClick, true);
    },
  };

  document.addEventListener('keydown', onKeydown);
  // Erst im nächsten Tick binden, sonst schließt der Klick, der das Popover
  // geöffnet hat, es sofort wieder.
  // Capture: siehe onOutsideClick - nur so kommt er VOR den Handlern der Seite.
  setTimeout(() => document.addEventListener('click', onOutsideClick, true), 0);
  popover.focus();

  return (sections) => {
    if (!popover.isConnected) return;
    const next = bodyEl({ ...opts, sections });
    body.replaceWith(next);
    body = next;
    // Die Karte ist gewachsen oder geschrumpft; sonst hinge sie schief am Anker
    // oder ragte unten heraus.
    positionPopover(popover, opts.anchor!);
  };
}
