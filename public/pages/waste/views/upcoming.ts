/**
 * The upcoming pickups list: one row per type and the folded rest.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { todayKey } from '/shared/date.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { redrawList } from '/utils/list-motion.js';
import { pickupWhenLabel } from '../dates.ts';
import { state, wasteState } from '../state.ts';
import { readOnly } from '../common.ts';
import type { WasteOccurrence } from '../types.ts';

// -------------------------------------------------------------------------
// Upcoming pickups
// -------------------------------------------------------------------------

export function originBadges(occurrence: WasteOccurrence) {
  const parts = [];
  if (occurrence.moved) {
    const original = occurrence.origins.find((o) => o.kind === 'schedule' && o.original_date)?.original_date;
    parts.push(`<span class="waste-badge waste-badge--moved">${esc(t('waste.movedFromBadge', { date: original ? dateText(original) : '' }))}</span>`);
  }
  if (occurrence.coalesced) {
    parts.push(`<span class="waste-badge waste-badge--coalesced" title="${esc(t('waste.coalescedHint'))}">${esc(t('waste.coalescedHint'))}</span>`);
  }
  return parts.join('');
}

export function occurrenceRowHtml(occurrence: WasteOccurrence) {
  const hasScheduleOrigin = occurrence.origins.some((o) => o.kind === 'schedule');
  const oneOff = occurrence.origins.find((o) => o.kind === 'one_off');
  const menuId = `waste-occ-menu-${esc(occurrence.key.replace(/[^a-z0-9]/gi, '-'))}`;
  // WAS EINE ZEILE ANBIETET, HAENGT AN IHRER HERKUNFT.
  //
  // Verschieben, ueberspringen und zuruecksetzen haengen an einer Serie: der
  // Server legt die Ausnahme unter der Serie ab (PUT /waste/schedules/:id/
  // overrides/:date) und weist ein Datum zurueck, das die Serie gar nicht
  // berechnet. Bearbeiten und loeschen wiederum gibt es nur fuer den einzelnen
  // Termin, der eine eigene Zeile in der Datenbank hat.
  //
  // Eine EINGELESENE Abholung (kind: 'import') hat beides nicht: sie gehoert
  // keiner Serie und keinem Einzeltermin, sondern ihrer Quelle, und wird beim
  // naechsten Abgleich aus ihr erneuert. Fuer sie bleibt die Liste leer - das
  // ist kein Versehen, sondern der ehrliche Stand: an ihr laesst sich hier
  // nichts aendern.
  const menuItems = [
    ...(hasScheduleOrigin ? [
      `<button type="button" role="menuitem" class="popover-menu__item" data-action="move-occurrence"><i data-lucide="calendar-clock" aria-hidden="true"></i>${esc(t('waste.moveAction'))}</button>`,
      `<button type="button" role="menuitem" class="popover-menu__item" data-action="skip-occurrence"><i data-lucide="skip-forward" aria-hidden="true"></i>${esc(t('waste.skipAction'))}</button>`,
      ...(occurrence.moved ? [`<button type="button" role="menuitem" class="popover-menu__item" data-action="restore-occurrence"><i data-lucide="rotate-ccw" aria-hidden="true"></i>${esc(t('waste.restoreOccurrenceAction'))}</button>`] : []),
    ] : []),
    ...(oneOff ? [
      `<button type="button" role="menuitem" class="popover-menu__item" data-action="edit-pickup" data-id="${oneOff.one_off_id}"><i data-lucide="pencil" aria-hidden="true"></i>${esc(t('common.edit'))}</button>`,
      `<button type="button" role="menuitem" class="popover-menu__item popover-menu__item--danger" data-action="delete-pickup" data-id="${oneOff.one_off_id}"><i data-lucide="trash-2" aria-hidden="true"></i>${esc(t('common.delete'))}</button>`,
    ] : []),
  ].join('\n            ');

  // Jeder Eintrag dieses Menues schreibt (verschieben, ueberspringen,
  // zuruecksetzen, bearbeiten, loeschen) - im Nur-lesen-Modus faellt es
  // deshalb ganz weg statt als leeres Menue stehenzubleiben.
  //
  // UND KEIN KNOPF OHNE INHALT: der Drei-Punkte-Knopf stand vorher an JEDER
  // Zeile, auch an den eingelesenen. Dort zog er ein zehn Pixel hohes, leeres
  // Kaestchen auf - gemessen an „Gelbe Tonne" und „Bioabfall" aus einer
  // URL-Quelle. Die Zeile versprach damit Aktionen, die es fuer sie nicht gibt,
  // und der Nutzer suchte den Fehler bei sich („ich kann die Optionen nicht
  // sehen"). Dieselbe Bedingung traegt deshalb jetzt beides: Knopf und Menue.
  // Der Name des Menueknopfs nennt Art UND Tag: dieselbe Abfallart steht in
  // der aufgeklappten Liste mehrfach.
  const occurrenceName = `${occurrence.type_name ?? ''}, ${dateText(occurrence.date_key)}`;
  const actions = (readOnly() || !menuItems) ? '' : `
      <div class="row-actions">
        <button type="button" class="row-action" popovertarget="${menuId}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('common.moreActionsNamed', { name: occurrenceName }))}">
          <i data-lucide="more-horizontal" aria-hidden="true"></i>
        </button>
        <!-- Das geteilte .popover-menu (utils/popover-menu.js + layout.css), nicht
             eine vierte Lokalkopie: die Position im Top-Layer MUSS gerechnet
             werden, und eine eigene display-Regel ohne :popover-open schlaegt
             das UA-Blatt. Genau daran stand dieses Menue vorher bei (0,0) ueber
             der linken oberen Ecke und fing die Klicks fremder Zeilen ab. -->
        <div class="popover-menu" id="${menuId}" popover role="menu">
            ${menuItems}
        </div>
      </div>`;

  // ZWEI KLASSENNOTIZEN, die fuer ALLE vier Zeilentypen dieses Moduls gelten
  // (Abholung, Abfallart, Serie, Quelle) - deshalb stehen sie hier, an der
  // ersten Zeile, und nicht viermal:
  //
  // 1. `waste-row` ist die gemeinsame Marke. Dieses Modul steckt das Symbol MIT
  //    IN `.list-row__main` und buendelt Name und Meta darunter in
  //    `.list-row__body` - eine Struktur, die list-row.css nicht kennt und die
  //    waste.css deshalb selbst bedienen muss (Symbol | Textspalte als
  //    Flex-Zeile). Die Marke sagt genau: „diese Zeile hat den Symbol-Slot".
  //
  // 2. `list-row__main` steht IMMER, `--interactive` nur zusaetzlich. Der
  //    Modifikator traegt ausschliesslich die Knopf-Zuruecksetzung (Rand,
  //    Polsterung, Cursor); `flex: 1 1 auto` und `min-width: 0` kommen aus der
  //    Basisklasse. Wo er allein stand, loeste die Textspalte auf ihre
  //    Inhaltsbreite auf und zog die Bedienzone mit: gemessen 372px Luft rechts
  //    neben dem „..."-Knopf der Abfallart. Vorrat und Inventar schreiben
  //    darum beide Klassen nebeneinander - hier fehlte die Basis.
  return `
    <div class="list-row waste-row waste-occurrence-row" data-key="${esc(occurrence.key)}" data-type-id="${occurrence.type_id}" data-date="${esc(occurrence.date_key)}">
      <div class="list-row__main">
        <i data-lucide="${esc(occurrence.type_icon || 'trash-2')}" style="color:${esc(occurrence.type_color || '')}" aria-hidden="true"></i>
        <span class="list-row__body">
          <span class="list-row__name">${esc(occurrence.type_name ?? '')}</span>
          <span class="list-row__meta">${occurrence.date_key === todayKey()
    // HEUTE IST DIE WICHTIGSTE ZEILE DER SEITE (Critique R24,
    // G2-Entsorgung-P3-2): sie stand als "Heute" in derselben Metafarbe wie
    // "in 2 Tagen". Jetzt ein Etikett im Modulton, das sagt, was zu tun ist.
    ? `<span class="tag waste-today-tag">${esc(t('waste.putOutToday'))}</span>`
    : esc(pickupWhenLabel(occurrence.date_key))} ${originBadges(occurrence)}</span>
        </span>
      </div>
      ${actions}
    </div>`;
}

/**
 * Pure: `occurrences` (already date-sorted, per-type-order tie-broken - the
 * store's own sort) split into one row per type ("primary", its earliest/
 * next occurrence) and everything after that ("rest"). A full year's import
 * turns "Upcoming pickups" into dozens of rows per type; the page shows only
 * what the Dashboard widget already shows by default, and folds the rest
 * behind a collapsed-by-default disclosure instead of flooding the page.
 */
export function splitUpcomingByType(occurrences: WasteOccurrence[]) {
  const seenTypes = new Set();
  const primary = [];
  const rest = [];
  for (const occ of occurrences) {
    if (!seenTypes.has(occ.type_id)) {
      seenTypes.add(occ.type_id);
      primary.push(occ);
    } else {
      rest.push(occ);
    }
  }
  return { primary, rest };
}

/* DIE DREI LISTEN DER SEITE BAUEN SICH BEI JEDER AENDERUNG NEU (R16, Bewegung).
 * Jede hat ihren eigenen Traeger, der das Neuzeichnen ueberlebt - redrawList()
 * (utils/list-motion.js) haelt davor die Lage fest und bewegt danach, was sich
 * geaendert hat: der erste Aufbau nach dem Skelett blendet gestaffelt ein, eine
 * neue Abholung, Abfallart oder Quelle zieht auf, und was nachrueckt oder die
 * Reihenfolge wechselt (Abfallart hoch/runter), gleitet an seine Stelle. */
export function renderUpcoming() {
  const host = wasteState._container!.querySelector<HTMLElement>('#waste-upcoming-list');
  if (!host) return;
  redrawList(host, () => drawUpcoming(host), { selector: '.waste-occurrence-row[data-key]', keyAttr: 'data-key' });
}

function drawUpcoming(host: HTMLElement) {
  if (state.loading) {
    host.replaceChildren();
    host.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 4, lines: 2 }));
    return;
  }
  if (!state.occurrences.length) {
    host.replaceChildren();
    host.insertAdjacentHTML('beforeend', emptyStateHTML({
      title: t('waste.emptyUpcomingTitle'),
      description: t('waste.emptyUpcomingDescription'),
    }));
    if (window.lucide) window.lucide.createIcons({ el: host });
    return;
  }
  host.replaceChildren();
  const { primary, rest } = splitUpcomingByType(state.occurrences);
  host.insertAdjacentHTML('beforeend', primary.map(occurrenceRowHtml).join(''));
  if (rest.length) {
    const expanded = state.upcomingExpanded === true;
    host.insertAdjacentHTML('beforeend', `
      <button type="button" class="waste-upcoming-toggle" data-action="toggle-upcoming-rest"
              aria-expanded="${expanded}" aria-controls="waste-upcoming-rest">
        <i data-lucide="chevron-down" class="waste-upcoming-toggle__icon" aria-hidden="true"></i>
        <span>${esc(expanded ? t('waste.upcomingShowLess') : t('waste.upcomingShowMore', { count: rest.length }))}</span>
      </button>
      <div class="row-divided" id="waste-upcoming-rest"${expanded ? '' : ' hidden'}>
        ${rest.map(occurrenceRowHtml).join('')}
      </div>
    `);
  }
  if (window.lucide) window.lucide.createIcons({ el: host });
}
