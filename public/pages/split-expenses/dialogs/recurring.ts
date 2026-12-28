/**
 * The recurring expense dialog and its read view.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, confirmOverModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { openDetailView } from '/components/detail-view/index.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html, nothing } from 'lit-html';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import { todayKey } from '/shared/date.ts';
import { amountFieldHtml } from '/utils/amount-field.ts';
import { state, splitHooks } from '../state.ts';
import { categoryLabel, categoryOptions, collapseSplitRow, dialogBody, isArchivedView, loadedGroupId, money, readOnly } from '../common.ts';
import { defaultSplitValues } from '../split-values.ts';
import { frequencyLabel, mayActOnRecurring, recurringSplitValues, recurringStateIcon, recurringStateText } from '../recurring-model.ts';
import { loadGroupData } from '../data.ts';
import { collectSplitPayload, decimalString, groupMemberCheckboxes, memberOptions, rejectSplitAmounts, reportSplitProblem, wireSplitFields } from './split-form.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { recurringPastDateChoice } from './recurring-missed.ts';
import type { RecurringForm, SplitRecurring } from '../types.ts';

/**
 * Die Zeilen der Leseansicht einer Serie - was der Bearbeiten-Dialog zeigt,
 * ohne Felder. Die Aufteilung steht als Eingabe da, wie die Serie sie fuehrt:
 * bei "gleich" nur die Namen, sonst Name und Wert.
 */
export function recurringReadSections(recurring: SplitRecurring) {
  const method = recurring.split_method || 'equal';
  const names = new Map(state.groupMembers.map((m) => [Number(m.id ?? m.user_id), m.display_name]));
  const values: Record<string, string> = recurringSplitValues(recurring);
  const people = (recurring.participants || [])
    .map((id): [string, string | undefined] => [names.get(Number(id)) || '', values[String(id)]])
    .map(([name, value]) => (value != null && value !== '' ? `${name}: ${value}` : name))
    .filter(Boolean)
    .join('\n');
  return [
    { icon: 'banknote', label: t('splitExpenses.amount'), value: money(recurring.amount, recurring.currency) },
    { icon: 'user', label: t('splitExpenses.paidBy'), value: recurring.payer_name || '' },
    { icon: 'repeat', label: t('budget.recurringIntervalLabel'), value: frequencyLabel(recurring.frequency) },
    { icon: 'calendar', label: t('splitExpenses.recurring.nextDate'), value: recurring.paused_at ? '' : dateText(recurring.next_run_date) },
    { icon: recurringStateIcon(recurring), label: t('splitExpenses.statusLabel'), value: recurringStateText(recurring) },
    { icon: 'tag', label: t('splitExpenses.categoryLabel'), value: recurring.budget_category ? categoryLabel(recurring.budget_category) : '' },
    { icon: 'split', label: t('splitExpenses.splitMethod'),
      value: t(`splitExpenses.split${method.charAt(0).toUpperCase()}${method.slice(1)}`) },
    { icon: 'users', label: t('splitExpenses.participants'), value: people, multiline: true },
    { icon: 'sticky-note', label: t('splitExpenses.notes'), value: recurring.description || '', multiline: true },
  ];
}

function openRecurringReadView(recurring: SplitRecurring) {
  return openDetailView({
    title: recurring.title,
    size: 'sm',
    sections: recurringReadSections(recurring),
  });
}

/**
 * Wiederkehrende Ausgabe anlegen oder bearbeiten (#1647) - ein Dialog fuer
 * beides, mit den Feldern der Ausgabe und dazu Rhythmus und naechstem Termin.
 * Belege gibt es hier nicht: sie gehoeren zur einzelnen Buchung.
 *
 * Der Riegel steht VOR jeder Vorbereitung, wie in openExpenseModal(): ohne
 * Schreibrecht, im Archiv oder an einer Serie ohne `can_edit` geht eine
 * bestehende Serie als Leseansicht auf, und der Anlegeweg entfaellt.
 *
 * Geprueft wird am Server mit der Regel des Anlegens (`parseRecurringBody`);
 * hier laeuft dieselbe Formularpruefung wie bei der Ausgabe (wireSplitFields),
 * damit die Ablehnung am Feld steht statt englisch in einer Meldung.
 */
export function openRecurringModal(recurring: SplitRecurring | null = null) {
  const groupId = loadedGroupId();
  if (!groupId) return;
  const isEdit = Boolean(recurring && recurring.id);
  if (isEdit ? !mayActOnRecurring(recurring!) : (readOnly() || isArchivedView())) {
    if (isEdit) openRecurringReadView(recurring!);
    return;
  }
  const group = state.groups.find((g) => g.id === groupId);
  if (!group) return;
  const method = isEdit ? (recurring!.split_method || 'equal') : (group.default_split_method || 'equal');
  const selectedIds = isEdit ? (recurring!.participants || []) : null;
  const splitValues = isEdit ? recurringSplitValues(recurring!) : defaultSplitValues(group);
  const currency = recurring?.currency || group.default_currency;
  const frequency = recurring?.frequency || 'monthly';
  const stateText = isEdit ? recurringStateText(recurring!) : '';
  // Ein Zahler, der die Gruppe verlassen hat, steht nicht unter den
  // Mitgliedern. Ohne eigene Option zeigte das Feld das ERSTE Mitglied, und ein
  // Speichern, das nur den Titel meint, wechselte still den Zahler. Er bleibt
  // deshalb vorbelegt und gekennzeichnet, bis jemand bewusst einen anderen
  // waehlt - speichern laesst sich die Serie mit ihm nicht (siehe submit).
  const formerPayerId = isEdit && !state.groupMembers.some((m) => Number(m.id ?? m.user_id) === Number(recurring!.payer_id))
    ? Number(recurring!.payer_id)
    : null;
  const formerPayer = formerPayerId == null ? nothing
    : html`<option value="${formerPayerId}" selected>${`${recurring!.payer_name || ''} (${t('settings.memberFormerBadge')})`}</option>`;
  const option = (value: string, label: string, selected: string) => html`<option value="${value}" ?selected=${value === selected}>${label}</option>`;
  // Dasselbe Geldgeruest wie die Ausgabe (openExpenseModal): Betrag mit der
  // Waehrung im Suffix zuerst, dann Titel, Rhythmus und Termin, Zahler.
  openSharedModal({
    title: isEdit ? t('splitExpenses.recurring.edit') : t('splitExpenses.recurring.add'),
    initialFocus: isEdit ? 'edit' : 'first-field',
    mount: dialogBody(html`
      <form id="split-recurring-form" class="split-form" novalidate>
        ${stateText ? html`<p class="form-hint field-hint--warn" role="status"><i data-lucide="${recurringStateIcon(recurring!)}" aria-hidden="true"></i><span>${stateText}</span></p>` : nothing}
        <div class="form-field">
          <label class="form-label" for="split-recurring-amount">${t('splitExpenses.amount')}${foreign(REQUIRED_MARK)}</label>
          ${foreign(amountFieldHtml({ id: 'split-recurring-amount', name: 'amount', currency, value: recurring?.amount || '', currencies: state.meta!.currencies, describedBy: 'split-amount-reason' }))}
        </div>
        <p class="form-hint form-hint--danger" id="split-amount-reason" role="status" hidden></p>
        <label class="form-field"><span class="form-label">${t('splitExpenses.titleLabel')}${foreign(REQUIRED_MARK)}</span><input class="form-input" name="title" required maxlength="200" ${fieldDefault(recurring?.title || '')}></label>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('budget.recurringIntervalLabel')}</span><select class="form-input" name="frequency">
            ${['weekly', 'monthly', 'yearly'].map((f) => option(f, frequencyLabel(f), frequency))}
          </select></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.recurring.nextDate')}</span><yuvomi-datepicker name="next_run_date" type="date" value="${recurring?.next_run_date || todayKey()}"></yuvomi-datepicker></label>
        </div>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.paidBy')}</span><select class="form-input" name="payer_id">${formerPayer}${memberOptions(isEdit ? recurring!.payer_id : state.user?.id)}</select></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.categoryLabel')}</span><select class="form-input" name="budget_category">${categoryOptions(recurring?.budget_category ?? null)}</select></label>
        </div>
        <label class="form-field"><span class="form-label">${t('splitExpenses.splitMethod')}</span><select class="form-input" name="split_method">
          ${option('equal', t('splitExpenses.splitEqual'), method)}
          ${option('percentage', t('splitExpenses.splitPercentage'), method)}
          ${option('exact', t('splitExpenses.splitExact'), method)}
          ${option('shares', t('splitExpenses.splitShares'), method)}
        </select></label>
        ${groupMemberCheckboxes(selectedIds, splitValues)}
        <p class="form-hint" id="split-method-hint">${t(`splitExpenses.splitHint.${method}`)}</p>
        ${advancedSectionMarkup(html`
        <label class="form-field"><span class="form-label">${t('splitExpenses.notes')}</span><textarea class="form-input" name="description" rows="3" maxlength="5000" .defaultValue=${recurring?.description || ''}></textarea></label>`, {
          hint: t('splitExpenses.notes'),
          open: Boolean(recurring?.description),
        })}
        ${isEdit ? html`<p class="form-hint">${t('splitExpenses.recurring.editHint')}</p>` : nothing}
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? html`<button class="btn btn--danger-outline" type="button" id="split-delete-recurring">
            <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
          </button>` : nothing}
          <div class="split-form__footer-actions">
            <button class="btn btn--secondary" type="button" id="split-cancel-recurring">${t('common.cancel')}</button>
            <button class="btn btn--primary" type="submit" id="split-save-recurring">${isEdit ? t('common.save') : t('common.add')}</button>
          </div>
        </div>
      </form>
    `),
    onSave(panel: HTMLElement) {
      panel.querySelector('#split-cancel-recurring')?.addEventListener('click', () => closeModal());
      wireSplitFields(panel, '#split-recurring-form');
      const form = panel.querySelector<HTMLFormElement>('#split-recurring-form');
      // Was der Dialog beim Oeffnen ZEIGT. Gesendet wird beim Bearbeiten nur,
      // was davon abweicht (changedRecurringFields).
      const shown = isEdit && form ? readRecurringForm(form) : null;
      // Rechte und Archiv koennen sich aendern, waehrend der Dialog offen
      // steht, und die Liste wird dabei neu geladen: gefragt wird deshalb die
      // Serie, wie sie JETZT in der Liste steht, nicht die von beim Oeffnen.
      const mayStillAct = () => (isEdit
        ? mayActOnRecurring(state.recurring.find((item) => item.id === recurring!.id))
        : !readOnly() && !isArchivedView());
      // Ein zweites Absenden, waehrend das erste unterwegs ist (zweimal Enter),
      // legte eine zweite Serie an.
      let busy = false;
      panel.querySelector('#split-delete-recurring')?.addEventListener('click', async () => {
        if (readOnly()) return;
        if (!mayStillAct() || busy) return;
        const confirmed = await confirmOverModal(t('splitExpenses.recurring.deleteConfirm'), {
          danger: true,
          confirmLabel: t('common.delete'),
          detail: t('splitExpenses.recurring.deleteConfirmDetail'),
        });
        if (!confirmed || !mayStillAct() || busy) return;
        busy = true;
        try {
          await api.delete(`/split-expenses/recurring/${recurring!.id}`);
        } finally {
          busy = false;
        }
        await loadGroupData();
        await collapseSplitRow(`recurring-${recurring!.id}`);
        splitHooks.renderAll!({ motion: true });
        refocusAfterRender();
      });
      form?.addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        if (readOnly()) return;
        if (!mayStillAct() || busy) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(form!))) return;
        if (reportSplitProblem(panel)) return;
        const chosenCurrency = form!.querySelector<HTMLSelectElement>('[name="currency"]')?.value || group.default_currency;
        if (rejectSplitAmounts(form!, chosenCurrency,
          { original: isEdit ? recurring!.amount : null, originalCurrency: isEdit ? recurring!.currency : null })) return;
        const now = readRecurringForm(form!);
        // Der ausgetretene Zahler steht noch im Feld: der Server wiese die
        // Serie ab (die ganze Serie wird geprueft), und zwar englisch und
        // ortlos. Der Grund steht deshalb hier, am Feld, das ihn behebt.
        if (formerPayerId != null && Number(now.payer_id) === formerPayerId) {
          reportFieldError(form!.querySelector<HTMLSelectElement>('[name="payer_id"]'), t('splitExpenses.recurring.reason.not_a_member'));
          return;
        }
        const payload = isEdit ? changedRecurringFields(shown!, now, recurring!) : now;
        // Ein Termin vor heute fragt, bevor die Luecke gebucht wird (#1748).
        // Der Riegel steht auch waehrend der Frage; danach wird Recht und
        // Archiv neu gefragt wie beim Loeschen.
        busy = true;
        let missed: Awaited<ReturnType<typeof recurringPastDateChoice>>;
        try {
          missed = await recurringPastDateChoice(now, payload, isEdit ? recurring : null);
        } finally {
          busy = false;
        }
        if (missed === null || !mayStillAct()) return;
        const sent = missed ? { ...payload, missed } : payload;
        const dialog = captureModalContext();
        busy = true;
        try {
          // Nichts geaendert: kein Aufruf, kein Verlaufseintrag "bearbeitet".
          if (isEdit && Object.keys(payload).length === 0) { /* nur schliessen */ }
          else if (isEdit) await api.put(`/split-expenses/recurring/${recurring!.id}`, sent);
          else await api.post(`/split-expenses/groups/${groupId}/recurring`, sent);
        } catch (err) {
          // Der Termin liegt nicht nach der letzten Buchung (der Server haelt
          // einen gebuchten Tag fest): der Satz dazu steht am Datumsfeld, der
          // Dialog bleibt offen.
          const failure = err as { data?: { reason?: string, last_booked?: string } } | null;
          if (failure?.data?.reason === 'next_run_not_after_last_booking') {
            reportFieldError(form!.querySelector<HTMLElement>('[name="next_run_date"]'),
              t('splitExpenses.recurring.dateBooked', { date: dateText(failure.data.last_booked) }));
            return;
          }
          throw err;
        } finally {
          busy = false;
        }
        // Nur diesen Dialog schliessen, nicht einen, der waehrend der Anfrage
        // aufgegangen ist; den Fokus nur zurueck, wenn er es war (#1997).
        const ownDialog = dialog.isOpen();
        closeModal({ force: true, context: dialog });
        await loadGroupData();
        splitHooks.renderAll!({ motion: true });
        if (ownDialog) refocusAfterRender();
      });
    },
  });
}

/** Das Serienformular als Aufruf-Koerper: nur die Felder der Route, in ihrer Schreibweise. */
export function readRecurringForm(form: HTMLFormElement): RecurringForm {
  const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
  const { participants, splits } = collectSplitPayload(form);
  return {
    title: String(data.title ?? ''),
    amount: decimalString(data.amount),
    currency: data.currency,
    payer_id: Number(data.payer_id),
    frequency: data.frequency,
    next_run_date: data.next_run_date,
    split_method: data.split_method || 'equal',
    budget_category: data.budget_category || null,
    description: String(data.description ?? ''),
    participants,
    splits,
  };
}

/**
 * Was ein Bearbeiten sendet: NUR, was der Nutzer gegenueber dem beim Oeffnen
 * gezeigten Stand geaendert hat. Der Server laesst jedes weggelassene Feld
 * stehen (PUT /recurring/:id ist ein Teil-Update).
 *
 * Der Grund ist der Termin: der Dialog zeigt `next_run_date` vom Laden der
 * Liste. Bucht der Lauf inzwischen und rueckt die Serie weiter, schickte ein
 * Speichern, das nur den Titel meint, den alten Termin zurueck - eine
 * Verlegung, die niemand wollte, auf einen Tag, der schon gebucht ist. Dasselbe
 * gilt fuer jedes andere Feld, das ein Zweiter inzwischen geaendert hat.
 *
 * Zusammen reisen, was nur zusammen gilt: Betrag und Waehrung (der Betrag wird
 * im Raster seiner Waehrung gelesen), und Aufteilungsart, Beteiligte und Werte.
 *
 * Die Beteiligten messen sich an der GESPEICHERTEN Serie, nicht am Formular:
 * wer die Gruppe verlassen hat, hat dort kein Haekchen mehr. Der Dialog zeigt
 * die Serie dann schon ohne ihn, und Speichern schreibt, was er zeigt - das ist
 * die Reparatur einer Serie, die deshalb nicht bucht.
 */
export function changedRecurringFields(shown: RecurringForm, now: RecurringForm, recurring: SplitRecurring): Partial<RecurringForm> {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const ids = (list: Array<number | string> | null | undefined) => (list || []).map(Number).sort((a, b) => a - b);
  const out: Partial<RecurringForm> = {};
  for (const key of ['title', 'payer_id', 'frequency', 'next_run_date', 'budget_category', 'description'] as const) {
    if (!same(shown[key], now[key])) (out as Record<string, unknown>)[key] = now[key];
  }
  if (!same(shown.amount, now.amount) || !same(shown.currency, now.currency)) {
    out.amount = now.amount;
    out.currency = now.currency;
  }
  if (!same(shown.split_method, now.split_method) || !same(shown.splits, now.splits)
    || !same(ids(recurring.participants), ids(now.participants))) {
    out.split_method = now.split_method;
    out.participants = now.participants;
    out.splits = now.splits;
  }
  return out;
}
