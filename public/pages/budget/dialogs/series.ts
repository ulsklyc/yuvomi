/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reportFieldErrors } from '/components/form-feedback.ts';
import { vibrate } from '/utils/tactile.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { state, budgetHooks } from '../state.ts';
import { readOnly } from '../read-only.ts';
import { summaryWith } from '../format.ts';
import { showBudgetError, BUDGET_SAVE_FAILED } from '../refusals.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { findEntry, reloadMonth } from '../data.ts';
import type { BudgetEntry } from '../types.ts';

// --------------------------------------------------------
// Hilfsfunktion
// --------------------------------------------------------

/** Felder, die den Rhythmus einer Serie beschreiben - nie Werte einer Buchung. */
const SERIES_RHYTHM_FIELDS = new Set([
  'is_recurring', 'recurrence_interval', 'recurrence_interval_count',
  'recurrence_virtual', 'recurrence_confirm', 'recurrence_rule',
]);

/**
 * Der Body fuer "Alle zukuenftigen" aus einem VORKOMMEN heraus (#1546).
 *
 * Das Formular ist mit den Werten DIESES Vorkommens vorbelegt. Fuer die Werte
 * ist das richtig, fuer den Rhythmus nicht: ein erzeugtes Vorkommen traegt
 * is_recurring = 0 und die Spalten-Defaults (monatlich, alle 1, nicht virtuell,
 * ohne Bestaetigung). Gingen die an PUT /budget/:id/series, beendete das die
 * Serie, loeschte jedes Vorkommen ab heute und setzte eine Wochen-, Jahres-
 * oder virtuelle Serie auf "monatlich" zurueck - gemessen, still, mit
 * Erfolgs-Toast. Der Rhythmus faellt deshalb ganz weg; er wird an der ersten
 * Buchung geaendert.
 *
 * Von den Werten geht nur mit, was der Nutzer GEAENDERT hat. Ein Vorkommen kann
 * einen einmaligen Betrag tragen (Nachzahlung im Maerz); wer an ihm nur den
 * Titel der Serie korrigiert, soll den Maerz-Betrag nicht in jeden kuenftigen
 * Monat schreiben. Und bei einer virtuellen Serie ist der Betrag des Vorkommens
 * der Monatsanteil, nicht der Periodenbetrag der Serie - unveraendert
 * mitgeschickt wuerde er ein zweites Mal geglaettet. Datum und Belege gehoeren
 * ohnehin der einzelnen Buchung.
 *
 * @param {object} body   der Body, den der Dialog gebaut hat
 * @param {object} entry  das Vorkommen, an dem der Dialog geoeffnet wurde
 * @param {string} [shownSubcategory]  die Unterkategorie, die das Formular beim Oeffnen zeigte
 * @returns {object}
 */
export function occurrenceSeriesBody(body: Record<string, any>, entry: BudgetEntry, shownSubcategory = entry.subcategory ?? ''): Record<string, any> {
  return changedSeriesBody(body, entry, { amount: Number(entry.amount), subcategory: shownSubcategory, keepRhythm: false });
}

/**
 * Der Body fuer "Alle zukuenftigen" von der ERSTEN Buchung aus (#1035).
 *
 * Die erste Buchung traegt den Rhythmus der Serie wirklich - er geht mit, von
 * hier aus wird er geaendert. Ihre WERTE dagegen sind seit #1035 die einer
 * gebuchten Buchung: nach einem "alle kuenftigen" an einem Vorkommen haelt die
 * Definition den neuen Titel und Betrag, der Anker weiter den alten, und mit
 * genau dem ist das Formular vorbelegt. Schickte der Dialog sie alle mit,
 * schriebe "nur den Rhythmus aendern" die alten Werte still zurueck in die
 * Serie und in jede Buchung ab heute. Es geht deshalb nur mit, was der Nutzer
 * hier geaendert hat - wie an einem Vorkommen.
 *
 * Verglichen wird mit dem, was das Formular zeigt: bei einer virtuellen Serie
 * ist das der Periodenbetrag, nicht der Monatsanteil in `amount`. Ebenso die
 * Unterkategorie: hat die Kategorie genau eine, steht sie vorgewaehlt, auch wenn
 * die Buchung keine traegt. Der Dialog reicht den Wert vom Oeffnen herein; beim
 * Speichern neu berechnet, saehe eine eben im Dialog angelegte wie die Vorwahl aus.
 *
 * Das DATUM gehoert wie der Rhythmus hierher (#1545): die Serie hat einen
 * eigenen Starttag, und nur von der ersten Buchung aus laesst er sich
 * verlegen. Geht nur mit, wenn es hier geaendert wurde - nach einer
 * Einzelkorrektur ("abgebucht am 6., nicht am 5.") zeigt das Formular das
 * Datum der Buchung, nicht den Starttag, und unveraendert mitgeschickt
 * verschoebe es das Raster der ganzen Serie.
 *
 * @param {object} body   der Body, den der Dialog gebaut hat
 * @param {object} entry  die erste Buchung der Serie
 * @param {string} [shownSubcategory]  die Unterkategorie, die das Formular beim Oeffnen zeigte
 * @returns {object}
 */
export function anchorSeriesBody(body: Record<string, any>, entry: BudgetEntry, shownSubcategory = entry.subcategory ?? ''): Record<string, any> {
  const shown = entry.recurrence_virtual && entry.recurrence_full_amount != null
    ? entry.recurrence_full_amount
    : entry.amount;
  const out = changedSeriesBody(body, entry, { amount: Number(shown), subcategory: shownSubcategory, keepRhythm: true });
  if (body.date && body.date !== entry.date) out.start_date = body.date;
  return out;
}

/**
 * Nur die Werte, die im Formular von `entry` abweichen; Datum und Belege nie
 * (sie gehoeren der einzelnen Buchung - den Starttag der Serie setzt
 * anchorSeriesBody() eigens), den Rhythmus nur mit `keepRhythm`.
 */
function changedSeriesBody(body: Record<string, any>, entry: BudgetEntry, { amount, subcategory, keepRhythm }: { amount: number; subcategory: string; keepRhythm: boolean }): Record<string, any> {
  const before: Record<string, any> = {
    title: entry.title ?? '',
    amount,
    category: entry.category ?? '',
    subcategory,
    account_id: entry.account_id ?? null,
    visibility: entry.visibility,
    responsible_user_ids: (entry.responsible_users ?? []).map((u) => u.id),
    end_date: entry.series_end_date ?? null,
  };
  const same = (a: unknown, b: unknown) => (Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i])
    : a === b);
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === 'date' || key === 'attachment_document_ids' || key === 'is_pending') continue;
    if (SERIES_RHYTHM_FIELDS.has(key)) {
      if (keepRhythm) out[key] = value;
      continue;
    }
    if (key in before && same(key === 'amount' ? Number(value) : value, before[key])) continue;
    out[key] = value;
  }
  // #3558: der Server prueft category/subcategory als Paar. Ein Vorkommen kann
  // eine eigene Kategorie tragen ("Nur dieser Eintrag") - geht dann nur das
  // geaenderte Feld mit, prueft der Server es gegen das andere Feld der
  // SERIE, das der Nutzer im Formular nie gesehen hat. Sobald eines der
  // beiden Felder geaendert ist, geht deshalb das jeweils andere mit, so wie
  // das Formular es gerade zeigt.
  if ('category' in out && !('subcategory' in out)) out.subcategory = body.subcategory;
  if ('subcategory' in out && !('category' in out)) out.category = body.category;
  return out;
}

/**
 * Zeigt ein Modal mit zwei Wahloptionen für wiederkehrende Einträge.
 * Gibt 'this' | 'series' | null (abgebrochen) zurück.
 *
 * `note` steht ÜBER den Knöpfen, nicht darunter: der Hinweis soll gelesen
 * werden, bevor die Wahl fällt, und die gestapelten Knöpfe sind das Ende des
 * Dialogs. Optional: das Bearbeiten nennt ihn immer, das Löschen nur an der
 * ersten Buchung einer Serie (#1544) - dort beendet auch „Nur dieser Eintrag"
 * die Serie, an einem Vorkommen sagen die Knöpfe schon alles.
 */
export function recurringChoiceModal({ title, thisLabel, seriesLabel, seriesDanger = false, note = '', endLabel = '' }: {
  endLabel?: string;
  title: string;
  thisLabel: string;
  seriesLabel: string;
  seriesDanger?: boolean;
  note?: string;
}): Promise<'this' | 'series' | 'end' | null> {
  return new Promise((resolve) => {
    let resolved = false;
    function finish(value: 'this' | 'series' | 'end' | null) {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    }
    const body = html`
        ${note ? html`<p class="form-hint">${note}</p>` : nothing}
        <div class="modal-actions modal-actions--stack">
          <button type="button" class="btn btn--secondary" id="rcs-this">${thisLabel}</button>
          ${endLabel ? html`<button type="button" class="btn btn--secondary" id="rcs-end">${endLabel}</button>` : nothing}
          <button type="button" class="btn ${seriesDanger ? 'btn--danger' : 'btn--primary'}" id="rcs-series">${seriesLabel}</button>
          <button type="button" class="btn btn--secondary" id="rcs-cancel">${t('common.cancel')}</button>
        </div>`;
    openSharedModal({
      title,
      size: 'sm',
      mount: (el: HTMLElement) => draw(el, body),
      onClose: () => finish(null),
      onSave(panel) {
        panel.querySelector('#rcs-this')?.addEventListener('click', () => finish('this'));
        panel.querySelector('#rcs-series')?.addEventListener('click', () => finish('series'));
        panel.querySelector('#rcs-end')?.addEventListener('click', () => finish('end'));
        panel.querySelector('#rcs-cancel')?.addEventListener('click', () => finish(null));
      },
    });
  });
}

/**
 * "Diese Serie endet am ..." (#1742), aus der ersten Buchung wie aus jedem
 * Vorkommen. Vorbelegt mit dem gespeicherten Ende, sonst mit dem Tag, fuer den
 * die Buchung steht (`due_date`: danach schneidet der Server), nie vor dem
 * Beginn der Serie (#3924); ein geleertes Feld hebt das Ende auf. Nur `end_date` geht raus, der
 * Server laesst dann die Werte jeder bleibenden Buchung, wie sie sind.
 */
export function openSeriesEndModal(entry: BudgetEntry): void {
  if (readOnly()) return;
  // Fehlt der Starttag (aelterer Server, verborgene erste Buchung), bleibt der
  // Vorschlag wie er ist und der Server weist einen zu fruehen Tag ab.
  const start = entry.series_start_date;
  const day = entry.series_end_date || entry.due_date || entry.date;
  const body = html`
    <div class="form-group">
      <label class="form-label" for="bm-end-date">${t('budget.seriesEndDateLabel')}</label>
      <yuvomi-datepicker type="date" id="bm-end-date" value="${start && day < start ? start : day}"></yuvomi-datepicker>
      <p class="form-hint">${t('budget.recurringEndHint')}</p>
    </div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <button type="button" class="btn btn--secondary" id="se-cancel">${t('common.cancel')}</button>
      <button type="button" class="btn btn--primary" id="se-save">${t('common.save')}</button>
    </div>`;

  openSharedModal({
    title: t('budget.recurringEndOn'),
    size: 'sm',
    mount: (el: HTMLElement) => draw(el, body),
    onSave(panel) {
      panel.querySelector('#se-cancel')?.addEventListener('click', () => closeModal());
      panel.querySelector('#se-save')?.addEventListener('click', async () => {
        if (readOnly()) return;
        const field = panel.querySelector('#bm-end-date');
        const endDate = field.value || null;
        // Ein unlesbares Datum hat keinen Wert, nur Text - als leer gelesen
        // hoebe es das Ende auf (wie im Buchungsdialog, entryFormErrors()).
        const unread = !endDate && Boolean(field.querySelector('.ydp__input')?.value.trim());
        const early = Boolean(start && endDate && endDate < start);
        if (reportFieldErrors([
          unread && [field, t('calendar.invalidDate')],
          early && [field, t('budget.seriesEndBeforeStartDay', { date: dateText(start, { year: true }) })],
        ])) return;
        const modalContext = captureModalContext();
        try {
          const res = await api.put(`/budget/${entry.id}/series`, { end_date: endDate });
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadMonth());
          budgetHooks.renderBody!();
          refocusAfterRender();
          if (res.data.series) showToast(t('budget.recurringSeriesSaved'), 'success');
          else showToast(t('budget.recurringEndNotRunning'), 'warning');
        } catch (err) {
          showBudgetError(err, { panel, fallback: BUDGET_SAVE_FAILED });
        }
      });
    },
  });
}

export async function deleteEntrySeries(id: number | string): Promise<void> {
  if (readOnly()) return;
  const entry = findEntry(id);
  const parentId = entry?.recurrence_parent_id ?? (entry?.is_recurring ? entry.id : id);
  const inSeries = (e: BudgetEntry) => e.id === parentId || e.recurrence_parent_id === parentId;
  const removed = state.entries.filter(inSeries);
  state.entries = state.entries.filter((e) => !inSeries(e));
  if (state.ledgerResults) state.ledgerResults = state.ledgerResults.filter((e) => !inSeries(e));
  // Das Undo laedt den Monat neu (restore unten) - herausrechnen genuegt hier.
  // Auch im Konto-Drilldown: die Bilanz folgt seit der Re-Critique 2026-10-17
  // dem Kontofilter, die Vorkommen auf anderen Konten zaehlt sie also gar
  // nicht erst (Codex #1485 fragte nach genau dieser Luecke).
  state.summary = summaryWith(state.summary, removed, -1);
  budgetHooks.renderBody!();
  vibrate([30, 50, 30]);

  scheduleUndoableDelete({
    message: t('budget.recurringSeriesDeleted'),
    commit: async ({ keepalive }) => {
      await api.delete(`/budget/${id}/series`, { keepalive });
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      await reloadMonth();
      budgetHooks.renderBody!();
    },
    // Undo stellte bisher nichts wieder her (Serie blieb bis zum nächsten
    // Reload verschwunden) — jetzt lädt der Monat neu, der Server hat ja
    // nie gelöscht.
    restore: async (err) => {
      await reloadMonth();
      budgetHooks.renderBody!();
      if (err) showBudgetError(err);
    },
  });
}
