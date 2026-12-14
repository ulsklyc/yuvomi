/**
 * The default split editor of the group dialog.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { fieldDefault } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { defaultSplitValues } from '../split-values.ts';
import { decimalString, numberValue, percentTotal } from './split-form.ts';
import type { SplitGroup, SplitPayloadEntry } from '../types.ts';

/**
 * Standard-Aufteilungs-Editor im Gruppen-Modal (#517). Bietet Methode +
 * pro-Mitglied-Werte (percentage/shares), mit denen neue Ausgaben starten.
 * 'exact' ist bewusst nicht wählbar - exakte Beträge hängen vom Ausgabenbetrag
 * ab, ein fixer Default ergibt keinen Sinn. Erst ab zwei Mitgliedern sichtbar.
 */
export function renderGroupDefaults(group: SplitGroup | null): Markup {
  const members = state.groupMembers.length ? state.groupMembers : state.members;
  if (members.length < 2) return nothing;
  const method = group?.default_split_method || 'equal';
  const values: Record<string, string> = defaultSplitValues(group);
  const opt = (value: string, label: string) => html`<option value="${value}" ?selected=${value === method}>${label}</option>`;
  return html`
    <fieldset class="split-defaults">
      <legend>${t('splitExpenses.defaultSplit')}</legend>
      <p class="form-hint">${t('splitExpenses.defaultSplitHint')}</p>
      <label class="form-field"><span class="form-label">${t('splitExpenses.splitMethod')}</span><select class="form-input" name="default_split_method">
        ${opt('equal', t('splitExpenses.splitEqual'))}
        ${opt('percentage', t('splitExpenses.splitPercentage'))}
        ${opt('shares', t('splitExpenses.splitShares'))}
      </select></label>
      ${members.map((member) => {
        const id = member.id ?? member.user_id;
        return html`
        <div class="split-participant-row" data-default-row="${id}">
          <span>${member.display_name}</span>
          <input class="form-input split-default-value" name="default_value_${id}" inputmode="decimal" aria-label="${member.display_name} ${t('splitExpenses.splitValue')}" ${fieldDefault(values[String(id)] ?? '')}>
        </div>`;
      })}
      <p class="form-hint" id="split-default-hint" role="status"></p>
    </fieldset>
  `;
}

/**
 * Zeigt/versteckt die Default-Werte je Methode und blockiert das Speichern der
 * Gruppe nur, wenn eine percentage-Config ausgefüllt ist, aber nicht 100 ergibt.
 * Leere Werte = keine Vorbelegung (erlaubt).
 */
export function updateGroupDefaults(panel: HTMLElement): boolean {
  const select = panel.querySelector<HTMLSelectElement>('[name="default_split_method"]');
  if (!select) return true;
  const method = select.value;
  const rows = [...panel.querySelectorAll<HTMLInputElement>('.split-default-value')];
  rows.forEach((input) => {
    input.hidden = method === 'equal';
    if (method === 'percentage') input.placeholder = '50';
    else if (method === 'shares') input.placeholder = '1';
    else input.placeholder = '';
  });
  const filled = rows.filter((input) => String(input.value).trim() !== '');
  let valid = true;
  let message = '';
  if (method === 'percentage' && filled.length) {
    const total = rows.reduce((sum, input) => sum + (numberValue(input.value) || 0), 0);
    valid = Math.abs(total - 100) < 0.01;
    message = t('splitExpenses.splitCurrentTotal', { total: percentTotal(total) });
  } else if (method === 'shares' && filled.length) {
    valid = filled.every((input) => {
      const value = numberValue(input.value);
      return Number.isInteger(value) && value > 0;
    });
  }
  const hint = panel.querySelector('#split-default-hint');
  if (hint) hint.textContent = valid ? message : `${t('splitExpenses.defaultSplitInvalid')} ${message}`.trim();
  // Der Primaerknopf bleibt bedienbar (R24, D4); das Absenden meldet den
  // Grund an der ersten Zahl (openGroupModal).
  return valid;
}

/**
 * Baut aus den Default-Wert-Feldern die default_split_config für die API und
 * entfernt die flachen default_value_*-Felder aus dem Payload.
 */
export function collectGroupDefaults(form: HTMLElement, data: Record<string, unknown>): void {
  const method = form.querySelector<HTMLSelectElement>('[name="default_split_method"]')?.value;
  Object.keys(data).forEach((key) => { if (key.startsWith('default_value_')) delete data[key]; });
  if (!method) return;
  data.default_split_method = method;
  const config: SplitPayloadEntry[] = [];
  if (method === 'percentage' || method === 'shares') {
    form.querySelectorAll<HTMLInputElement>('.split-default-value').forEach((input) => {
      const raw = decimalString(input.value);
      if (!raw) return;
      const uid = Number(input.name.replace('default_value_', ''));
      config.push(method === 'shares' ? { user_id: uid, shares: Number(raw) } : { user_id: uid, percentage: raw });
    });
  }
  data.default_split_config = config;
}
