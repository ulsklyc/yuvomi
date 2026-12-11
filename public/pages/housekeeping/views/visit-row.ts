/**
 * A visit row, its menu and its wiring, and the visit details the report dialog shows.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { pathAccess } from '/utils/module-access.js';
import { rowMenuHtml } from '/utils/row-action.js';
import { installPopoverMenus } from '/utils/popover-menu.js';
import { housekeepingHooks } from '../state.ts';
import { amountsHidden, visitTimeText, money } from '../common.ts';
import { readOnly } from '../access.ts';
import { payVisit, deleteVisitWithUndo } from '../visit-actions.ts';
import type { HousekeepingVisit } from '../types.ts';

/**
 * DIE EINE BESUCHSZEILE (Re-Critique 2026-09-27, A3 P2-4 / R10 L10; R18/D6
 * seit 2026-10-16).
 *
 * Derselbe Besuch stand in zwei Grammatiken: in der Uebersicht mit dem Datum
 * als Titel, in den Berichten mit Avatar und Namen als Titel. Ein Besuch ist
 * ein Ereignis an einem Tag; das Datum fuehrt, die Person steht im Meta
 * (entfaellt, wo die Liste schon einer Person gehoert: Personal-Protokoll).
 *
 * SEIT D6 AUCH DIESELBEN AKTIONEN. Bis hierher trug die Uebersicht einen Stift
 * (der den Koerper doppelte, der selbst nichts tat), die Berichte Geldschein +
 * Bericht, das Protokoll Geldschein + Stift + Papierkorb - drei Zeilen fuer
 * einen Besuch. Jetzt: der KOERPER oeffnet den Einsatzbericht (die
 * Leseansicht, die jede Person sehen darf und in deren Fuss Bezahlen steht),
 * und EIN Mehr-Knopf traegt Bearbeiten, Bezahlen und Loeschen - jeweils nur,
 * wenn der Server es fuer diesen Besuch zugesteht (`can_edit`, `can_mark_paid`,
 * `can_delete`, #1135). Warum etwas fehlt, steht in der Metazeile.
 *
 * `readOnly()` steht ZUSAETZLICH da (#1265 P6): die Felder sind so alt wie
 * die letzte Antwort, ein Rechtewechsel kommt ohne Neuladen an.
 *
 * @param {object} visit
 * @param {{ dateText: string, visitDate?: string, showWorker?: boolean,
 *           paymentText?: string, className?: string }} opts
 */
export function visitRow(visit: HousekeepingVisit, { dateText, visitDate = dateText, showWorker = true, paymentText, className = '' }: { dateText?: string; visitDate?: string; showWorker?: boolean; paymentText?: string; className?: string } = {}): Markup {
  // Ohne Betragsrecht (R20) nennt die Zeile die Zeit statt Betrag und Zahlstatus.
  const hidden = amountsHidden(visit.total_amount);
  // OFFEN IST EIN ETIKETT, BEZAHLEN DIE HANDLUNG DER ZEILE (Critique R24,
  // G2-Haushaltshilfe-P2-2). "Ausstehend" stand als drittes Wort im
  // Metatext und Bezahlen im Mehr-Menue - der haeufigste Schritt nach einem
  // Besuch lag zwei Tipps tief. Jetzt traegt ein offener Besuch das Etikett
  // (`.tag`) neben dem Datum - die Titelzeile ist kurz, die Metazeile mit
  // Person und Betrag bricht bei 390px sonst um - und, wo der Server es
  // zugesteht, "Bezahlt" als EINE sichtbare Handlung der Endzone (D10);
  // bezahlt bleibt es ein leises Wort in der Metazeile.
  const pending = !hidden && !visit.paid_at;
  const meta = [
    showWorker ? (visit.worker_name || t('housekeeping.unnamedWorker')) : null,
    hidden ? visitTimeText(visit) : money(visit.total_amount),
    hidden || pending ? null : (paymentText ?? visitPaymentMeta(visit)),
  ].filter(Boolean).join(' · ');
  const tag = pending ? html`<span class="tag housekeeping-visit-tag">${t('housekeeping.paymentPending')}</span>` : nothing;
  const pay = pending && visit.can_mark_paid && !readOnly() ? html`
      <button type="button" class="btn btn--secondary btn--sm housekeeping-visit-pay" data-pay-visit="${visit.id}"
              aria-label="${t('housekeeping.markPaidNamed', { date: visitDate })}">${t('housekeeping.markPaidShort')}</button>` : nothing;
  return html`
    <article class="list-row housekeeping-visit-row${className ? ` ${className}` : ''}">
      <button type="button" class="list-row__main list-row__main--interactive" data-open-visit="${visit.id}">
        <span class="list-row__name">${dateText}${tag}</span>
        <span class="list-row__meta">${meta}</span>
      </button>${pay}
      ${foreign(visitMenuHtml(visit, visitDate))}
    </article>`;
}

/** Der Mehr-Knopf einer Besuchszeile - leer, wo der Server nichts zugesteht. */
export function visitMenuHtml(visit: HousekeepingVisit, visitDate: string | undefined) {
  if (readOnly()) return '';
  return rowMenuHtml({
    id: `housekeeping-visit-menu-${visit.id}`,
    label: t('common.moreActionsNamed', { name: visitDate }),
    items: [
      visit.can_edit
        ? { action: 'edit-visit', icon: 'pencil', label: t('common.edit'), attrs: { 'data-edit-visit': visit.id } }
        : null,
      // Bezahlen steht als sichtbare Handlung in der Zeile (visitRow) -
      // im Menue nur noch, wo die Zeile keine Betraege zeigt.
      !visit.paid_at && visit.can_mark_paid && amountsHidden(visit.total_amount)
        ? { action: 'pay-visit', icon: 'banknote', label: t('housekeeping.markPaid'), attrs: { 'data-pay-visit': visit.id } }
        : null,
      visit.can_delete
        ? { action: 'delete-visit', icon: 'trash-2', label: t('common.delete'), danger: true, attrs: { 'data-delete-visit': visit.id } }
        : null,
    ],
  });
}

/**
 * Verdrahtet die Besuchszeilen einer Liste - in allen drei Reitern derselbe
 * Satz Wege. `refresh` laedt nach und zeichnet den Reiter neu.
 */
export function wireVisitRows(content: HTMLElement, visits: HousekeepingVisit[], refresh: () => unknown, { onEdit }: { onEdit?: (visit: HousekeepingVisit) => void } = {}) {
  installPopoverMenus(content);
  const find = (id: string | undefined) => visits.find((item) => String(item.id) === String(id));
  content.querySelectorAll<HTMLElement>('[data-open-visit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const visit = find(btn.dataset.openVisit);
      if (visit) housekeepingHooks.openVisitReportModal(visit, null, { onRefresh: () => { if (content.isConnected) return refresh(); } });
    });
  });
  // Alles darunter schreibt; bei `read` haengt es gar nicht erst.
  if (readOnly()) return;
  content.querySelectorAll<HTMLElement>('[data-edit-visit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const visit = find(btn.dataset.editVisit);
      if (!visit) return;
      if (onEdit) onEdit(visit);
      else housekeepingHooks.openVisitEditModal(visit, content);
    });
  });
  content.querySelectorAll<HTMLElement>('[data-pay-visit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const visit = find(btn.dataset.payVisit);
      if (visit) payVisit(visit, refresh);
    });
  });
  content.querySelectorAll<HTMLElement>('[data-delete-visit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const visit = find(btn.dataset.deleteVisit);
      if (visit) deleteVisitWithUndo(content, visit, refresh);
    });
  });
}

/* Warum die Knoepfe fehlen, steht in der Metazeile, wo der Zahlstatus die
 * Zeile ohnehin beschreibt - nicht als Tooltip an einem Knopf, den es nicht gibt.
 * Bei `housekeeping: read` ist „nur durch einen Admin" nicht der Grund: dort
 * fehlen die Knoepfe an JEDEM Besuch, bezahlt oder nicht. Die Zeile nennt dann
 * nur den Zahlstatus. */
export function visitPaymentMeta(visit: HousekeepingVisit) {
  if (!visit.paid_at) return t('housekeeping.paymentPending');
  if (visit.can_edit || readOnly()) return t('housekeeping.paymentPaid');
  return `${t('housekeeping.paymentPaid')} · ${t('housekeeping.settledAdminOnly')}`;
}

/* DER EINSATZBERICHT IST DIE LESEANSICHT EINES BESUCHS (#1265 P6). Bei
 * `housekeeping: read` - und an einem abgerechneten Besuch schon seit #1135 -
 * fuehrt jeder Weg zu einem Besuch hierher statt in den Einsatz-Dialog. Was
 * nur der Dialog zeigte, stand damit nirgends: die Arbeitszeit eines Besuchs
 * nach Stunden und der Beleg. Beides steht jetzt auch hier, in der Form, die der
 * Dialog ihm gibt: nach Stunden die Minuten und der daraus berechnete Betrag,
 * sonst der Tagessatz. */
export function visitWorkDetails(visit: HousekeepingVisit): Markup {
  if (amountsHidden(visit.daily_rate)) {
    return visit.rate_type === 'hourly' && visit.minutes_worked != null
      ? html`
          <div><dt>${t('housekeeping.minutesWorked')}</dt><dd>${visit.minutes_worked}</dd></div>`
      : nothing;
  }
  if (visit.rate_type === 'hourly') {
    return html`
          <div><dt>${t('housekeeping.minutesWorked')}</dt><dd>${visit.minutes_worked ?? 0}</dd></div>
          <div><dt>${t('housekeeping.computedAmount')}</dt><dd>${money(visit.daily_rate)}</dd></div>`;
  }
  return html`
          <div><dt>${t('housekeeping.dailyRate')}</dt><dd>${money(visit.daily_rate)}</dd></div>`;
}

/* Der Beleg im Bericht - so weit das Dokumentenrecht das Lesen erlaubt, dieselbe
 * Stufe wie im Einsatz-Dialog (`receiptFieldHtml()`): bei `documents: none`
 * antwortet schon das Lesen mit 403, dort steht er nicht. Gesetzt heisst
 * sichtbar, ein Besuch ohne Beleg hat keine Zeile dafuer. */
export function visitReceiptDetail(visit: HousekeepingVisit): Markup {
  if (pathAccess('/documents') === 'none') return nothing;
  if (receiptHiddenFromViewer(visit)) {
    return html`
          <div><dt>${t('housekeeping.receiptLabel')}</dt><dd>${t('documentAttach.lockedPrivate')}</dd></div>`;
  }
  if (!visit.receipt_document_name) return nothing;
  return html`
          <div><dt>${t('housekeeping.receiptLabel')}</dt><dd>${visit.receipt_document_name}</dd></div>`;
}

/* Der Besuch hat einen Beleg, den der Server diesem Betrachter nicht nennt
 * (#1358): ein privates Dokument einer anderen Person. `has_receipt` gehoert
 * dem Besuch, Name und ID dem Dokumente-Modul - beide kommen dann als `null`.
 * Die Stelle zeigt nur, DASS es ihn gibt, ohne Ablage zum Ersetzen: der Server
 * nimmt einen unsichtbaren Beleg weder weg noch tauscht er ihn, und das
 * Speichern schickt `null`, was dort "behalten" heisst. Gefragt wird nach der
 * Server-Regel, der maskierten ID - nicht nach dem Namen: ein Besuch mit
 * sichtbarer ID ohne Namensfeld oder mit leerem Namen gehoert dem Betrachter. */
export function receiptHiddenFromViewer(visit: HousekeepingVisit) {
  return Boolean(visit.has_receipt) && visit.receipt_document_id == null;
}
