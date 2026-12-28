/**
 * The recurring expenses of the group: list, pause and resume.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { whenModalClosed } from '/components/modal/index.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { swapContent } from '/utils/content-swap.ts';
import { state, splitState, splitHooks } from '../state.ts';
import { categoryDot, money } from '../common.ts';
import { frequencyLabel, mayActOnRecurring, recurringIsFailing } from '../recurring-model.ts';
import { loadGroupData } from '../data.ts';
import { recurringResumeChoice } from '../dialogs/recurring-missed.ts';
import { openRecurringModal } from '../dialogs/recurring.ts';

/**
 * Wiederkehrende Ausgaben der Gruppe (#1647). Bis hierher zeigte die App sie
 * nirgends: eine vom Buchungslauf pausierte Serie stand nur im Verlauf, und
 * fortsetzen, aendern oder loeschen liess sie sich allein ueber die API.
 *
 * ZUSTAND BLEIBT, HANDLUNG GEHT (Nur-lesen-Regel): Titel, Betrag, Rhythmus,
 * naechster Termin, "Pausiert" und der Grund, warum eine Serie nicht bucht,
 * stehen bei jedem Recht und im Archiv. Bearbeiten (die Zeile), Pausieren /
 * Fortsetzen (der Knopf daneben) und Anlegen (der Knopf darunter) gibt es nur
 * mit Schreibrecht ausserhalb des Archivs - und die ersten beiden nur an einer
 * Serie, fuer die der Server `can_edit` meldet (Verwalter oder wer sie angelegt
 * hat). Sonst oeffnet die Zeile die Leseansicht.
 *
 * DIE ZEILE TRAEGT IN 300PX (Critique R17). Der Abschnitt steht in der rechten
 * Spalte des Gruppenrasters, und dort blieben der Textspalte neben Marke,
 * Betrag und Umschalter 68px: der Titel gekappt, "Naechster Termin" dreizeilig,
 * die Zeile 134px hoch und beim Pausieren 98px. Das Markup der Zeile ist
 * geblieben, die Anordnung macht split-expenses.css (Titel / Betrag + Rhythmus
 * / Termin oder Zustand); der Umschalter ist die geteilte Zeilenaktion
 * (`rowActionHtml`) statt eines umrandeten Knopfes.
 *
 * Der Grund (`blocked_reason`) ist am heutigen Stand gemessen: er steht auch an
 * einer laufenden Serie, die der naechste Lauf pausieren wuerde, und faellt,
 * sobald eine Bearbeitung sie repariert hat.
 */
export function renderRecurring(asList = false): Markup {
  if (!state.recurring.length) return html`<div class="split-muted">${t('splitExpenses.recurring.empty')}</div>`;
  const rows = state.recurring.map((recurring) => {
    const paused = Boolean(recurring.paused_at);
    const when = paused
      ? html`<span class="split-recurring__state">${t('splitExpenses.recurring.paused')}</span>`
      : html`<span>${`${t('splitExpenses.recurring.nextDate')}: ${dateText(recurring.next_run_date)}`}</span>`;
    const reason = recurring.blocked_reason
      ? html`<span class="split-recurring__reason">${t(`splitExpenses.recurring.reason.${recurring.blocked_reason}`)}</span>`
      : nothing;
    // Unerwartet gescheitert (#1746): die Serie laeuft weiter, der Lauf
    // versucht sie stuendlich - gesagt wird es hier, nicht nur im Serverlog.
    const failing = recurringIsFailing(recurring)
      ? html`<span class="split-recurring__reason">${t('splitExpenses.recurring.failing')}</span>`
      : nothing;
    const body = html`
      ${categoryDot(recurring.budget_category)}
      <div class="split-expense__body">
        <strong>${recurring.title}</strong>
        <span>${frequencyLabel(recurring.frequency)}</span>
        ${when}
        ${reason}
        ${failing}
      </div>
      <div class="split-expense__amount">${money(recurring.amount, recurring.currency)}</div>
    `;
    const acts = !asList && recurring.can_edit;
    const toggleLabel = t(paused ? 'splitExpenses.recurring.resume' : 'splitExpenses.recurring.pause');
    return html`
      <div class="split-recurring-row${paused ? ' split-recurring-row--paused' : ''}" data-row-key="recurring-${recurring.id}">
        ${acts
    ? html`<button type="button" class="split-expense" data-recurring-id="${recurring.id}">${body}<span class="sr-only"> - ${t('splitExpenses.recurring.edit')}</span></button>
        ${foreign(rowActionHtml({
    icon: paused ? 'play' : 'pause',
    label: `${recurring.title} - ${toggleLabel}`,
    className: 'split-recurring-toggle',
    attrs: { 'data-recurring-toggle': recurring.id, title: toggleLabel },
  }))}`
    : html`<button type="button" class="split-expense" data-recurring-view="${recurring.id}">${body}</button>`}
      </div>`;
  });
  return html`<div class="row-carrier">${rows}</div>`;
}

/** Delegierter Klick in der Serienliste. */
export function onRecurringClick(e: Event) {
  const toggle = (e.target as Element).closest<HTMLElement>('[data-recurring-toggle]');
  if (toggle) return toggleRecurring(Number(toggle.dataset.recurringToggle));
  const row = (e.target as Element).closest<HTMLElement>('[data-recurring-view], [data-recurring-id]');
  if (!row) return undefined;
  const recurring = state.recurring.find((item) => item.id === Number(row.dataset.recurringView ?? row.dataset.recurringId));
  if (!recurring) return undefined;
  // openRecurringModal() verzweigt selbst in die Leseansicht, wenn hier nicht
  // gehandelt werden darf - der Riegel haengt nicht am Markup.
  return openRecurringModal(recurring);
}

/** Vom Verlaufseintrag "automatisch pausiert" zur Zeile der Serie. */
export function jumpToRecurring(id: number) {
  const row = splitState._container?.querySelector<HTMLElement>(`[data-recurring-id="${id}"], [data-recurring-view="${id}"]`);
  if (!row) return;
  row.scrollIntoView?.({ block: 'center' });
  row.focus?.();
}

/**
 * Pausieren oder Fortsetzen (#1647). Fortsetzen stellt EINE Frage, und nur,
 * wenn waehrend der Pause Termine faellig gewesen waeren
 * (`recurringResumeChoice`): ab dem naechsten Termin weiter oder die
 * versaeumten nachbuchen. Ohne versaeumte Termine setzt der Knopf direkt fort.
 * Abbrechen laesst die Serie pausiert.
 */
export async function toggleRecurring(id: number) {
  const recurring = state.recurring.find((item) => item.id === id);
  if (!mayActOnRecurring(recurring) || splitState._recurringToggleBusy) return;
  let body = {};
  if (recurring!.paused_at) {
    body = { missed: 'skip' };
    if (recurring!.missed_count! > 0) {
      const answer = await recurringResumeChoice(recurring!);
      if (answer !== 'skip' && answer !== 'book') return;
      body = { missed: answer };
      // Erst wenn die Frage ganz zu ist (mobil laeuft eine Animation): ihr
      // Schliessen gibt den Fokus an den Umschalter zurueck, und der wird
      // unten neu gezeichnet.
      await whenModalClosed();
    }
  }
  splitState._recurringToggleBusy = true;
  try {
    await api.post(`/split-expenses/recurring/${id}/pause`, body);
  } finally {
    splitState._recurringToggleBusy = false;
    await loadGroupData();
    splitHooks.renderAll!();
    // Pausiert <-> laeuft tauscht Zeichen und Termin an derselben Zeile (gleich
    // hoch seit R17): sie blendet ihren neuen Zustand ein statt umzuspringen.
    swapContent(splitState._container?.querySelector(`#split-main [data-row-key="recurring-${id}"]`) ?? null, null);
    // Der Umschalter ist ein neuer Knopf (Pausieren wurde zu Fortsetzen oder
    // umgekehrt). Wer ihn bedient hat, behaelt ihn unter dem Finger bzw. dem
    // Tastaturfokus, statt auf den Seitenanfang zu fallen. Hier schliesst kein
    // Dialog, also greift der Merker von refocusAfterRender() nicht.
    splitState._container?.querySelector<HTMLElement>(`[data-recurring-toggle="${id}"]`)?.focus?.();
  }
}
