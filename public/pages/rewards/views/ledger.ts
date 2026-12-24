/**
 * The ledger: its rows, the recent rows of the overview, the ledger drill-down.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { pageColumnsFrame } from '/utils/page-columns-frame.ts';
import { personChipsHtml } from '/utils/filter-sheet.ts';
import { state } from '../state.ts';
import { closeLedgerRoute } from '../route.ts';
import { fmtPoints, emptyState, icons, balances } from '../common.ts';
import { loadLedger } from '../data.ts';
import type { LedgerRow } from '../types.ts';

export const LEDGER_ICON: Record<string, string> = {
  earn: 'check-circle', bonus: 'sparkles', redeem: 'gift', adjust: 'sliders-horizontal', reversal: 'undo-2',
};

/* EINE GEGENBUCHUNG TRAEGT DENSELBEN TITEL WIE IHRE GUTSCHRIFT (#1607) - und
 * ohne eigenen Satz staenden im Verlauf zwei Zeilen "Zimmer aufraeumen", eine
 * mit Plus und eine mit Minus, ohne dass eine sagt, was geschehen ist.
 * `reversal` allein unterscheidet sie nicht: die Rueckbuchung einer
 * abgelehnten Einloesung ist derselbe Typ, gibt aber Punkte ZURUECK. Das
 * Vorzeichen ist die Unterscheidung, die auch dann haelt, wenn die Aufgabe
 * laengst geloescht ist und `task_id` leer zurueckkommt. */
function isTaskReopened(row: LedgerRow) {
  return row.type === 'reversal' && row.delta < 0;
}

export function ledgerReason(row: LedgerRow) {
  if (isTaskReopened(row)) {
    return row.reason
      ? t('rewards.ledgerTaskReopenedNamed', { task: row.reason })
      : t('rewards.ledgerTaskReopened');
  }
  if (row.reason) return row.reason;
  return t(`rewards.ledgerType.${row.type}`);
}

/* SPAETABZUG (tasks_late_decay_enabled): Hat eine Erledigung nach der Faelligkeit
 * Punkte verloren, traegt die Zeile ihre Erklaerung selbst - der volle Wert steht
 * durchgestrichen neben dem ausgezahlten, die Meta-Zeile nennt den Grund in
 * zurueckhaltender Sekundaerfarbe. Ohne `decay_days` (der Regelfall) bleibt die
 * Zeile unveraendert. */
function decayDaysOf(row: LedgerRow) {
  const days = Number(row?.decay_days) || 0;
  return days > 0 ? days : 0;
}

export function decayBaseHtml(row: LedgerRow): Markup {
  if (!decayDaysOf(row)) return nothing;
  // Fuer Sehende durchgestrichen; Screen-Reader kennen kein <s> - der Grundwert
  // bekommt deshalb eine eigene Ansage ("statt 5") als blendenter Text.
  const base = Math.abs(Number(row.base_points) || 0);
  return html`<s class="rw-delta__base" aria-hidden="true">${fmtPoints(base)}</s><span class="sr-only"> ${t('rewards.ledgerLateDecayInsteadOf', { count: base })}</span> `;
}

export function decayNoteHtml(row: LedgerRow): Markup {
  const days = decayDaysOf(row);
  if (!days) return nothing;
  return html` · <span class="rw-ledger-row__decay">${t('rewards.ledgerLateDecayNote', { count: days })}</span>`;
}

/* DER WUNSCHTEXT HINTER EINER EINLOESUNG: die Buchung nennt nur den Praemienamen,
 * der Text der Anfrage unterscheidet zwei Einloesungen derselben Praemie. Die
 * Anfuehrungszeichen traegt der Schluessel, nicht die Stelle, damit jede Sprache
 * ihre eigenen bekommt. */
export function requestNoteHtml(note: string | null | undefined): Markup {
  return note ? html` · ${t('rewards.requestNote', { note })}` : nothing;
}

/** Eine Buchungszeile - der Verlauf und die Seitenspalte der Uebersicht teilen sie.
 * Sie ist eine `.list-row` im `.row-carrier` (list-row.css): Zeichen | Grund +
 * Meta | Punkte. Bis R16 baute rewards.css Traeger, Zeile, Trennlinie und
 * Schnitt als `.rw-ledger*` ein zweites Mal nach. */
function ledgerRowHtml(row: LedgerRow): Markup {
  const positive = row.delta > 0;
  return html`
      <li class="list-row rw-ledger-row">
        <span class="rw-ledger-row__icon rw-ledger-row__icon--${row.type}"><i data-lucide="${LEDGER_ICON[row.type] || 'circle'}" aria-hidden="true"></i></span>
        <div class="list-row__main">
          <p class="list-row__name rw-ledger-row__reason">${ledgerReason(row)}</p>
          <p class="list-row__meta rw-ledger-row__meta">${row.user_name} · ${dateText(row.created_at)}${requestNoteHtml(row.note)}${decayNoteHtml(row)}</p>
        </div>
        <span class="rw-delta ${positive ? 'rw-delta--pos' : 'rw-delta--neg'}">${decayBaseHtml(row)}${positive ? '+' : '−'}${fmtPoints(Math.abs(row.delta))}</span>
      </li>`;
}

/* Seitenspalte der Uebersicht: die letzten Buchungen, derselbe Baustein wie im
 * Reiter Verlauf, gekappt. Der Abschnittstitel ist der Weg dorthin (der Name
 * des Reiters, mit Pfeil) - kein zweiter Knopf, kein neuer Text. Ohne Buchung
 * oder ohne Antwort entfaellt die Spalte. */
export function renderRecentLedger(): Markup {
  const rows = state.recentLedger;
  if (!rows?.length) return nothing;
  return html`
      <section class="rw-section rw-recent">
        <h2 class="rw-section__title u-section-title">
          <button class="section-title-link rw-section__more" type="button">${t('rewards.tabLedger')}<i data-lucide="chevron-right" aria-hidden="true"></i></button>
        </h2>
        <ul class="rw-ledger row-carrier">${rows.map(ledgerRowHtml)}</ul>
      </section>`;
}

export function renderLedger(el: HTMLElement) {
  el.replaceChildren();
  // EINE PERSONENZEILE (personChipsHtml, utils/filter-sheet.ts; Critique R24
  // G2-Quer-P2-1): Scheibe + Vorname wie im Aufgaben-Verlauf und im Kalender.
  const filterChips = foreign(personChipsHtml({
    filter: 'ledger-member',
    label: t('rewards.ledgerFilterLabel'),
    people: balances(),
    isActive: (b) => (state.ledgerFilter ?? null) === b.id,
    all: { label: t('rewards.all'), active: (state.ledgerFilter ?? null) === null },
    className: 'page-chip-row rw-chips',
  }));

  const rows = state.ledger.map(ledgerRowHtml);

  // DER VERLAUF IST EINE EBENE UNTER "PUNKTE" (Critique R24, E8): vorn der
  // Rueckweg mit dem Namen der Ebene darueber, dann der Titel, die Personen,
  // die Buchungen. Keine Seitenspalte mehr - die Punktestaende daneben waren
  // genau die Spiegelung, die E8 aufhebt; sie stehen eine Ebene hoeher.
  draw(el, html`
    <div class="rewards-content__inner">
      ${pageColumnsFrame({
        main: html`
      <section class="rw-section rw-ledger-view" aria-labelledby="rw-ledger-title">
        <button type="button" class="rw-back" data-rw-back>
          <i data-lucide="chevron-left" aria-hidden="true"></i><span>${t('rewards.tabPoints')}</span>
        </button>
        <h2 class="rw-section__title u-section-title" id="rw-ledger-title">${t('rewards.tabLedger')}</h2>
        ${filterChips}
        ${state.ledger.length
          ? html`<ul class="rw-ledger row-carrier">${rows}</ul>`
          : emptyState('history', t('rewards.emptyLedgerTitle'), t('rewards.emptyLedgerBody'))}
      </section>`,
      })}
    </div>`, 'beforeend');
  el.querySelector('[data-rw-back]')?.addEventListener('click', closeLedgerRoute);

  el.querySelectorAll<HTMLElement>('[data-filter="ledger-member"]').forEach((chip) => chip.addEventListener('click', async () => {
    const val = chip.dataset.value;
    state.ledgerFilter = val === '' ? null : Number(val);
    await loadLedger();
    renderLedger(el);
  }));
  icons(el);
}
