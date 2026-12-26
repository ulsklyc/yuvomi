/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { attachmentLinksNode } from '/components/document-attach.ts';
import { openDetailView, closeDetailView, withPrimaryEdit } from '/components/detail-view/index.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { intervalUnitLabel } from '/rrule-ui.ts';
import { state } from '../state.ts';
import { categoryLabel, subcategoryLabel } from '../categories.ts';
import { accountName } from '../accounts.ts';
import { amountByRole } from '../format.ts';
import { openBudgetModal } from './entry-form.ts';
import type { BudgetEntry } from '../types.ts';

/**
 * Die Zeilen der Leseansicht einer Buchung (#1265 P7) - alles, was der
 * Bearbeiten-Dialog zeigt, als Text. Eine reine Funktion, damit sich messen
 * laesst, WAS ein Nur-lesen-Mitglied zu sehen bekommt.
 *
 * Der Betrag steht wie im Dialog: bei einer virtuellen Serie der eingegebene
 * Periodenbetrag, nicht der Monatsanteil der Zeile. Zeilen ohne Wert (keine
 * Unterkategorie, kein Konto, keine Wiederholung) faellt `rowMarkup` selbst
 * weg - die Antwort folgt dem Datensatz. Die Belege gehoeren dem
 * Dokumente-Modul und fragen dessen Recht (`attachmentLinksNode`).
 */
export function entryReadSections(entry: BudgetEntry) {
  const amount = entry.recurrence_virtual && entry.recurrence_full_amount != null
    ? Math.sign(entry.amount || -1) * Math.abs(entry.recurrence_full_amount)
    : entry.amount;
  const interval = entry.recurrence_interval || 'monthly';
  const count = Math.min(99, Math.max(1, Number(entry.recurrence_interval_count) || 1));
  const every = count === 1
    ? t(`budget.interval${interval.charAt(0).toUpperCase()}${interval.slice(1)}`)
    : `${t('rrule.labelEvery')} ${count} ${intervalUnitLabel(interval, count)}`;
  const recurrence = entry.is_recurring
    ? [every, entry.recurrence_virtual ? t('budget.virtualBudgetLabel') : '',
      entry.recurrence_confirm ? t('budget.confirmFirstLabel') : ''].filter(Boolean).join(' · ')
    : '';
  return [
    { icon: 'banknote', label: t('budget.amountLabel'), value: amountByRole(amount, 'flow').text },
    { icon: 'calendar', label: t('budget.detailDateLabel'), value: entry.date ? dateText(entry.date, { weekday: true }) : '' },
    { icon: 'tag', label: t('budget.categoryLabel'), value: entry.category ? categoryLabel(entry.category) : '' },
    { icon: 'tags', label: t('budget.subcategoryLabel'), value: entry.subcategory ? subcategoryLabel(entry.subcategory) : '' },
    { icon: 'wallet', label: t('budget.accountLabel'), value: accountName(entry.account_id) },
    {
      icon: entry.visibility === 'private' ? 'lock' : 'eye',
      label: t('budget.visibilityLabel'),
      value: state.budgetMode === 'personal' && entry.visibility ? t(`budget.visibility_${entry.visibility}`) : '',
    },
    {
      icon: (entry.responsible_users?.length ?? 0) > 1 ? 'users' : 'user',
      label: t('budget.responsibleLabel'),
      value: (entry.responsible_users ?? []).map((u) => u.display_name).filter(Boolean).join(', '),
    },
    { icon: 'repeat', label: t('budget.recurringLabel'), value: recurrence },
    { icon: 'receipt', label: t('budget.receiptsLabel'), node: attachmentLinksNode(entry.attachments) },
  ];
}

/**
 * Die Buchung als LESEBLATT (R24, E1; Critique G4-Budget-P2-4).
 *
 * Bei `budget: read` (#1265 P7) die reine Leseansicht ohne `actions` - weder
 * „Bearbeiten" noch eine Fusszeile, kein gesperrter Knopf. Seit R24 oeffnet
 * auch der Zeilen-Tipp mit Schreibrecht zuerst dieses Blatt: wer eine Buchung
 * antippt, will sie meist ansehen (Betrag, Kategorie, Konto, Beleg, Serie);
 * Bearbeiten ist darin der EINE Primaerknopf (withPrimaryEdit), dieselbe
 * Antwort wie Inventar, Notiz, Termin und Mahlzeit.
 */
export function openEntryReadView(entry: BudgetEntry, { editable = false }: { editable?: boolean } = {}) {
  const actions = editable ? withPrimaryEdit([], {
    id: 'budget-read-edit',
    label: t('common.edit'),
    onClick: async ({ close }: { close?: typeof closeDetailView } = {}) => {
      await (close ?? closeDetailView)({ force: true });
      openBudgetModal({ mode: 'edit', entry } as any);
    },
  }) : [];
  return openDetailView({
    title: entry.details_hidden ? t('budget.maskedEntryTitle') : entry.title,
    key: `budget-entry:${entry.id}`,
    size: 'sm',
    sections: entryReadSections(entry),
    actions,
  });
}
