/**
 * The rows of the read view of an item.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { formatMoney } from '/utils/money.ts';
import { pathAccess } from '/utils/module-access.ts';
import { iconOrFallback } from '/utils/lucide-icons.ts';
import { canSeeInventoryPrices } from '/permissions.ts';
import { warrantyStatus, dateStatus } from '/utils/inventory-warranty.ts';
import { inventoryState } from '../state.ts';
import { readOnly, formatOdometer, odometerUnitLabel, roleLabel, itemCategoryLabel, statusLabel } from '../common.ts';
import { historyDetailNode } from './history.ts';
import type { InventoryItem, ItemAttachment, ItemHistory, TrackedDate } from '../types.ts';

/** One line of a detail list: text with an optional link and a line below. */
interface DetailListEntry {
  href?: string;
  text: string;
  sub?: string;
}

// --------------------------------------------------------
// Detailansicht (nur Lesen, mit Inline-Wechsel ins Formular)
// --------------------------------------------------------

/**
 * Eine Liste aus Text(+Link)/Unterzeile-Paaren fuer eine Detail-Zeile -
 * gleiches Muster wie public/pages/contacts.js#contactLinksNode, wiederverwendet
 * fuer Anhaenge, verknuepfte Buchungen und getrackte Fristen (alle drei sind
 * strukturell "eine Liste aus Eintraegen mit optionalem Link und Unterzeile").
 * @param {{href?: string, text: string, sub?: string}[]} entries
 * @returns {HTMLElement|null}
 */
function inventoryDetailListNode(entries: DetailListEntry[]) {
  if (!entries.length) return null;
  const wrap = document.createElement('div');
  wrap.className = 'inventory-detail-list';
  entries.forEach(({ href, text, sub }) => {
    const line = document.createElement('div');
    line.className = 'inventory-detail-list__item';

    if (href) {
      const a = document.createElement('a');
      a.className = 'inventory-detail-list__link';
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = text;
      line.appendChild(a);
    } else {
      const span = document.createElement('span');
      span.className = 'inventory-detail-list__text';
      span.textContent = text;
      line.appendChild(span);
    }

    if (sub) {
      const s = document.createElement('span');
      s.className = 'inventory-detail-list__sub';
      s.textContent = sub;
      line.appendChild(s);
    }
    wrap.appendChild(line);
  });
  return wrap;
}

/**
 * Garantie-Zeile: die Dauer, und mit Kaufdatum dahinter der berechnete Stand
 * („24 Monate · Garantie gueltig bis ..."). Bis R17 stand der Stand ALLEIN
 * unter dem Formular-Label „Garantie (Monate)" - das Label versprach eine
 * Zahl, der Wert nannte ein Datum. Die Zeile heisst jetzt „Garantie" und nennt
 * beides.
 */
export function warrantyDetailValue(item: InventoryItem) {
  if (item.warranty_months == null) return '';
  const months = t('inventory.warrantyMonthsValue', { count: item.warranty_months });
  const status = warrantyStatus(item);
  if (!status) return months;
  // Der Key direkt, ohne Date-Umweg: `new Date(key + 'T00:00:00')` ist
  // Mitternacht der BROWSER-Zone, und in einer Haushaltszone westlich davon
  // faellt der angezeigte Tag dann auf den Vortag (#829 Teil 3).
  const formattedDate = dateText(status.endDateKey);
  let stand: string;
  if (status.state === 'expired') stand = t('inventory.warrantyStatusExpired', { date: formattedDate });
  else if (status.state === 'expiring') stand = t('inventory.warrantyStatusExpiringSoon', { count: status.days });
  else stand = t('inventory.warrantyStatusValid', { date: formattedDate });
  return `${months} · ${stand}`;
}

/**
 * Was an einer Frist sonst nur das Formular zeigt: der Erinnerungs-Vorlauf und
 * das Monats-Intervall. Wer schreiben darf, findet beides hinter „Bearbeiten";
 * bei `read` gibt es das Formular nicht, also stehen die Werte in der Zeile
 * (Regel 9) - mit den Beschriftungen des Formulars, damit beide dasselbe sagen.
 */
function trackedDateFormOnlyValues(d: TrackedDate) {
  if (!readOnly()) return [];
  return [
    d.reminder_offset_days != null ? `${t('inventory.trackedDateRemindBeforeLabel')}: ${d.reminder_offset_days}` : '',
    d.interval_months ? `${t('inventory.trackedDateIntervalMonthsLabel')}: ${d.interval_months}` : '',
  ];
}

/** Fristen-Zeile je getrackter Frist: Bezeichnung + Datum + Countdown. */
export function trackedDateDetailEntries(item: InventoryItem): DetailListEntry[] {
  return (item.tracked_dates || []).map((d) => {
    const status = dateStatus(d.date);
    const countdown = !status ? '' : status.days < 0
      ? t('inventory.trackedDateOverdueDays', { count: Math.abs(status.days) })
      : status.days === 0 ? t('inventory.trackedDateDueToday')
      : t('inventory.trackedDateInDays', { count: status.days });
    const distanceHint = d.interval_distance
      ? t('inventory.trackedDateDistanceHint', { value: formatOdometer(d.interval_distance), count: d.interval_distance, unit: odometerUnitLabel(item.odometer_unit) })
      : '';
    const sub = [countdown ? `${dateText(d.date)} · ${countdown}` : dateText(d.date), distanceHint, ...trackedDateFormOnlyValues(d)]
      .filter(Boolean).join(' · ');
    return { text: d.label, sub };
  });
}

/**
 * Fristen-Zeilen der Detailansicht MIT "Erledigt"-Aktion auf einer faelligen
 * Zeile - eigener Knoten statt inventoryDetailListNode, weil dort keine
 * Aktion je Zeile vorgesehen ist. `onDone` bekommt die einzelne getrackte
 * Frist und loest die Abschluss-Karte aus (siehe openCompletionSheet).
 */
export function trackedDatesDetailNode(item: InventoryItem, onDone: ((trackedDate: TrackedDate) => unknown) | null) {
  const rows = item.tracked_dates || [];
  if (!rows.length) return null;
  const entries = trackedDateDetailEntries(item);
  const wrap = document.createElement('div');
  wrap.className = 'inventory-detail-list';
  rows.forEach((d, i) => {
    const { text, sub } = entries[i];
    const status = dateStatus(d.date);
    const due = !!status && status.state !== 'valid';

    const line = document.createElement('div');
    line.className = 'inventory-tracked-date-detail-row';
    const main = document.createElement('div');
    main.className = 'inventory-detail-list__item';
    const span = document.createElement('span');
    span.className = 'inventory-detail-list__text';
    span.textContent = text;
    main.appendChild(span);
    if (sub) {
      const subEl = document.createElement('span');
      subEl.className = 'inventory-detail-list__sub';
      subEl.textContent = sub;
      main.appendChild(subEl);
    }
    line.appendChild(main);

    // „Erledigt" ist eine Handlung und faellt bei `read` weg; dass die Frist
    // faellig ist, sagt die Zeile selbst (Countdown in `sub`).
    if (due && typeof onDone === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--secondary btn--sm inventory-tracked-date-detail-row__done';
      btn.textContent = t('inventory.markDoneAction');
      btn.addEventListener('click', () => onDone(d));
      line.appendChild(btn);
    }
    wrap.appendChild(line);
  });
  return wrap;
}

/** Detail-Vorschau: eigenes DOM-Element statt Text/Link, gleiche Rolle wie
 *  inventoryDetailListNode fuer die anderen komplexen Zeilen. Kein `node:` in
 *  openDetailView's `sections` erzwingt ein Label/Value-Paar (bodyMarkup
 *  schickt jeden Eintrag durch rowMarkup) - ein eigener Top-Level-Bild-Slot
 *  existiert in der geteilten Komponente nicht, deshalb als erste Zeile statt
 *  als Kopfbild. */
function photoDetailNode(photoData: string | null | undefined) {
  if (!photoData) return null;
  const img = document.createElement('img');
  img.className = 'inventory-detail-photo';
  img.src = photoData;
  img.alt = '';
  return img;
}

/**
 * Die Belege fuer die Detailansicht. Sie gehoeren dem Dokumente-Modul: bei
 * `documents: none` gibt es keine Zeile, jeder Link ginge ins 403 (dieselbe
 * Antwort wie attachmentLinksNode in components/document-attach.ts). Ohne
 * Leserecht kommt vom Server `attachments: null` (#1358) - dann gibt es keine
 * Zeile und keinen Hinweis; eine Zeile ohne ID wird nie zum Link.
 */
export function attachmentDetailEntries(attachments: ItemAttachment[] | null | undefined): DetailListEntry[] {
  if (pathAccess('/documents') === 'none') return [];
  return (attachments || []).filter((doc) => doc?.document_id).map((doc) => ({
    text: doc.name || doc.original_name || '',
    href: `/api/v1/documents/${Number(doc.document_id)}/preview`,
  }));
}

/**
 * Lese-Zeilen fuer die Detailansicht. Zeilen ohne Inhalt fallen selbst weg
 * (rowMarkup), also keine Fallunterscheidung hier noetig.
 * @returns {Array} Sections fuer openDetailView
 */
export function renderItemDetail(item: InventoryItem, history: ItemHistory | null, onDoneTrackedDate: ((trackedDate: TrackedDate) => unknown) | null, historyLoadFailed: boolean) {
  const bookingEntries = (item.linked_entries || []).map((link) => ({
    text: `${link.title} · ${formatMoney(link.amount, link.currency || inventoryState._householdCurrency)}`,
    sub: `${roleLabel(link.role)} · ${dateText(link.date)}`,
  }));
  const attachmentEntries = attachmentDetailEntries(item.attachments);

  // GEGLIEDERT STATT DREIZEHN LOSER ZEILEN (R10 L3, A6 P3-3). Oben, was das
  // Ding ist und wo es steht; darunter benannte Gruppen wie die Abschnitte
  // einer Kontaktkarte - Kauf, Garantie und Fristen, Zustand, Belege. Eine
  // Gruppe ohne Inhalt faellt samt Titel weg (detail-view/rows.ts, groupMarkup).
  return [
    { icon: 'image', label: t('inventory.photoLabel'), node: photoDetailNode(item.photo_data) },
    { icon: iconOrFallback(item.category_icon, 'package'), label: t('inventory.categoryLabel'), value: itemCategoryLabel(item) },
    { icon: 'map-pin', label: t('inventory.locationLabel'), value: item.location_path || '' },
    {
      group: t('inventory.detailGroupPurchase'),
      rows: [
        { icon: 'building-2', label: t('inventory.brandLabel'), value: item.brand || '' },
        { icon: 'package', label: t('inventory.modelLabel'), value: item.model || '' },
        { icon: 'hash', label: t('inventory.serialNumberLabel'), value: item.serial_number || '' },
        { icon: 'calendar', label: t('inventory.purchaseDateLabel'), value: item.purchase_date ? dateText(item.purchase_date) : '' },
        { icon: 'banknote', label: t('inventory.purchasePriceLabel'), value: canSeeInventoryPrices() && item.purchase_price != null ? formatMoney(item.purchase_price, item.currency) : '' },
        { icon: 'store', label: t('inventory.vendorLabel'), value: item.vendor || '' },
        // Konto, unter dem das Geraet registriert ist (#1004) - eine Adresse oder ein
        // Benutzername, nie ein Passwort. Steht bei den uebrigen Herkunftsangaben,
        // weil es dieselbe Art Frage beantwortet: woher kommt das Ding, und unter
        // wessen Namen laeuft es.
        { icon: 'at-sign', label: t('inventory.accountUsernameLabel'), value: item.account_username || '' },
      ],
    },
    {
      group: t('inventory.detailGroupWarranty'),
      rows: [
        // „Garantie" ist dasselbe Wort wie die Dokument-Kategorie (ein Key, eine
        // Uebersetzung); „Garantie (Monate)" bleibt das Label des Formularfelds.
        { icon: 'shield', label: t('documents.category.warranty'), value: warrantyDetailValue(item) },
        { icon: 'calendar-clock', label: t('inventory.trackedDatesLabel'), node: trackedDatesDetailNode(item, onDoneTrackedDate) },
      ],
    },
    {
      group: t('inventory.detailGroupCondition'),
      rows: [
        { icon: 'sparkles', label: t('inventory.conditionLabel'), value: t(`inventory.condition${item.condition.charAt(0).toUpperCase()}${item.condition.slice(1)}`) },
        { icon: 'info', label: t('inventory.statusLabel'), value: statusLabel(item.status) },
        { icon: 'gauge', label: t('inventory.odometerLabel'), value: odometerDetailValue(item) },
        { icon: 'align-left', label: t('inventory.notesLabel'), value: item.notes || '', multiline: true },
      ],
    },
    {
      group: t('inventory.detailGroupRecords'),
      rows: [
        { icon: 'receipt', label: t('inventory.linkedBookingsLabel'), node: inventoryDetailListNode(bookingEntries) },
        { icon: 'paperclip', label: t('inventory.attachmentsLabel'), node: inventoryDetailListNode(attachmentEntries) },
        { icon: 'history', label: t('inventory.historyLabel'), node: historyDetailNode(history, item, historyLoadFailed) },
      ],
    },
  ];
}
/** Kilometerstand-Zeile: Wert + Einheit + Ablesedatum, oder leer ohne Wert. */
function odometerDetailValue(item: InventoryItem) {
  if (item.odometer == null) return '';
  const value = `${formatOdometer(item.odometer)} ${odometerUnitLabel(item.odometer_unit)}`;
  return item.odometer_on ? `${value} · ${dateText(item.odometer_on)}` : value;
}
