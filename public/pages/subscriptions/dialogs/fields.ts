/**
 * Form fields the dialogs share: comboboxes for currency, category and payment method, the account and the visibility field, the colour choices.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { html, nothing } from 'lit-html';
import { getLocale, t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import { isImeComposing } from '/utils/tactile.ts';
import { CURRENCY_CODES } from '/shared/currency-codes.ts';
import { familyColorOptions } from '/utils/color-picker.ts';
import { isCurrentOwner, state } from '../state.ts';
import { SUBSCRIPTION_COLOR_DEFAULT, categoryLabel, paymentMethodLabel } from '../common.ts';
import { reload } from '../data.ts';
import { resetGoneFilter } from '../errors.ts';
import type { PageOwner, Subscription } from '../types.ts';

/** Ein Eintrag der Auswahl: der Wert und was er heisst. */
interface ComboboxItem {
  value: string | number;
  label: string;
}

/** Eine Kategorie- oder Zahlungsart-Auswahl des Abo-Dialogs (META_COMBOBOXES). */
interface MetaComboboxConfig {
  label: string;
  placeholder: string;
  items: () => ComboboxItem[];
}

export function currencyItems() {
  let names;
  try {
    names = new Intl.DisplayNames([getLocale()], { type: 'currency' });
  } catch {
    names = null;
  }
  return CURRENCY_CODES.map((code) => ({
    value: code,
    label: `${code} · ${names?.of(code) || code}`,
  }));
}

// Ein Auswahlfeld mit Tippfilter, kein Suchfeld: es steht im Formular neben
// anderen Feldern, traegt ein sichtbares Label und zeigt den GEWAEHLTEN Wert
// („EUR · Euro"). Deshalb `type="text"` (die Rolle kommt aus role="combobox")
// und die Feldform des Formulars, nicht die Suchkapsel (Komponenten-Kanon).
export function comboboxMarkup({ id, label, items, value = '', placeholder, required = false }: {
  id: string;
  label: string;
  items: ComboboxItem[];
  value?: string | number;
  placeholder: string;
  required?: boolean;
}) {
  const selected = items.find((item) => String(item.value) === String(value));
  return html`
    <div class="form-group subscriptions-combobox" data-combobox="${id}">
      <label class="form-label" for="${id}-search">${label}${required ? foreign(REQUIRED_MARK) : nothing}</label>
      <div class="subscriptions-combobox__control">
        <i data-lucide="search" aria-hidden="true"></i>
        <input class="form-input" id="${id}-search" type="text" role="combobox"
               aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-options"
               autocomplete="off" placeholder="${placeholder}" ${fieldDefault(selected?.label || '')}>
        <input id="${id}" type="hidden" ${fieldDefault(String(selected?.value ?? ''))}>
      </div>
      <div class="subscriptions-combobox__options" id="${id}-options" role="listbox" hidden>
        ${items.map((item) => html`
          <button type="button" role="option" data-value="${item.value}"
                  aria-selected="${String(item.value) === String(value)}">${item.label}</button>
        `)}
      </div>
    </div>
  `;
}

export function wireCombobox(panel: HTMLElement, id: string) {
  const root = panel.querySelector<HTMLElement>(`[data-combobox="${id}"]`)!;
  const search = root.querySelector<HTMLInputElement>(`#${id}-search`)!;
  const value = root.querySelector<HTMLInputElement>(`#${id}`)!;
  const options = [...root.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  let suppressFocusOpen = false;
  const open = () => {
    root.querySelector<HTMLElement>('.subscriptions-combobox__options')!.hidden = false;
    search.setAttribute('aria-expanded', 'true');
  };
  const close = () => {
    root.querySelector<HTMLElement>('.subscriptions-combobox__options')!.hidden = true;
    search.setAttribute('aria-expanded', 'false');
  };
  const select = (option: HTMLButtonElement) => {
    value.value = option.dataset.value!;
    search.value = option.textContent!.trim();
    options.forEach((item) => item.setAttribute('aria-selected', String(item === option)));
    close();
    // Das Wertfeld ist ein verstecktes Input, das nur programmatisch gesetzt
    // wird - ohne dieses Event erfährt niemand von der Auswahl. Die Betragsfelder
    // hängen an der Währungs-Combobox und müssen dabei nachziehen.
    value.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const selectFromKeyboard = (option: HTMLButtonElement) => {
    select(option);
    suppressFocusOpen = true;
    search.focus({ preventScroll: true });
    setTimeout(() => { suppressFocusOpen = false; }, 120);
  };
  const filter = () => {
    const query = search.value.trim().toLocaleLowerCase(getLocale());
    options.forEach((option) => {
      option.hidden = Boolean(query) && !option.textContent!.toLocaleLowerCase(getLocale()).includes(query);
    });
    open();
  };
  search.addEventListener('focus', () => {
    if (suppressFocusOpen) return;
    search.select();
    filter();
  });
  search.addEventListener('input', () => {
    value.value = '';
    filter();
  });
  search.addEventListener('keydown', (event: KeyboardEvent) => {
    const visible = options.filter((option) => !option.hidden);
    const active = visible.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      open();
      (visible[Math.min(active + 1, visible.length - 1)] || visible[0])?.focus();
    }
    if (event.key === 'Enter' && visible.length && !isImeComposing(event)) {
      event.preventDefault();
      event.stopPropagation();
      selectFromKeyboard(visible[0]);
    }
    if (event.key === 'Escape' && !root.querySelector<HTMLElement>('.subscriptions-combobox__options')!.hidden) {
      // Offene Liste: Esc schliesst nur sie. preventDefault sagt dem Modal
      // (onEscape), dass das Esc verbraucht ist - sonst ginge das Formular mit.
      event.preventDefault();
      close();
    }
  });
  options.forEach((option) => {
    option.addEventListener('pointerdown', (event: PointerEvent) => {
      event.preventDefault();
    });
    option.addEventListener('click', (event: MouseEvent) => {
      event.preventDefault();
      select(option);
    });
    option.addEventListener('keydown', (event: KeyboardEvent) => {
      const visible = options.filter((item) => !item.hidden);
      const index = visible.indexOf(option);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        visible[Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        search.focus();
      }
    });
  });
  root.addEventListener('focusout', () => setTimeout(() => {
    if (!root.contains(document.activeElement)) close();
  }, 0));
}

/**
 * Kategorie und Zahlungsart im Abo-Dialog: EIN Helfer fuer Beschriftung und
 * Optionen, beim Oeffnen wie beim Neuaufbau nach "die gewaehlte gibt es nicht
 * mehr" - damit beide nicht auseinanderlaufen (#1909, Codex an #1994).
 */
const META_COMBOBOXES: Record<string, MetaComboboxConfig> = {
  'subscription-category': {
    label: 'subscriptions.categoryLabel',
    placeholder: 'subscriptions.categorySearchPlaceholder',
    items: () => [
      { value: '', label: t('subscriptions.uncategorized') },
      ...state.meta.categories.map((item) => ({ value: item.id, label: categoryLabel(item) })),
    ],
  },
  'subscription-method': {
    label: 'subscriptions.paymentMethodLabel',
    placeholder: 'subscriptions.paymentMethodSearchPlaceholder',
    items: () => [
      { value: '', label: t('subscriptions.unspecified') },
      ...state.meta.payment_methods.map((item) => ({ value: item.id, label: paymentMethodLabel(item) })),
    ],
  },
};

export function metaComboboxMarkup(id: string, value: string | number = '', { without = null }: { without?: string | null } = {}) {
  const config = META_COMBOBOXES[id];
  const items = config.items().filter((item) => without === null || String(item.value) !== without);
  return comboboxMarkup({ id, label: t(config.label), items, value, placeholder: t(config.placeholder) });
}

/**
 * Die im Abo-Dialog GEWAEHLTE Kategorie oder Zahlungsart ist weg (#1909): der
 * Dialog bleibt mit der Eingabe offen. Die Seite laedt ueber das normale Laden
 * mit Ladenummer neu (ein Filter auf die geloeschte geht vorher auf "alle"),
 * dann wird die Auswahl ueber denselben Helfer wie beim Oeffnen aus dem
 * frischen Stand gebaut, steht auf "keine" und traegt den Fokus. Scheitert
 * das Laden, faellt wenigstens die geloeschte aus der Auswahl. Eine andere
 * Seiteninstanz bleibt unberuehrt.
 */
export async function offerCurrentMeta(panel: HTMLElement, id: string, reason: string | undefined, owner: PageOwner) {
  const goneId = String(panel.querySelector<HTMLInputElement>(`#${id}`)?.value ?? '');
  if (!isCurrentOwner(owner)) return;
  resetGoneFilter(reason, goneId);
  await reload(undefined, { owner, quiet: true });
  if (!isCurrentOwner(owner)) return;
  const root = panel.querySelector<HTMLElement>(`[data-combobox="${id}"]`);
  if (!root) return;
  draw(root, metaComboboxMarkup(id, '', { without: goneId }), 'afterend');
  root.remove();
  wireCombobox(panel, id);
  panel.querySelector<HTMLElement>(`#${id}-search`)?.focus();
}

/**
 * DAS KONTO DES ABOS (#1277): die Vorgabe fuer jede Buchung, die es bucht.
 * Zur Wahl stehen die aktiven Konten; ein archiviertes nur, wenn es das
 * gewaehlte ist - dann bucht das Abo ohne Konto (Entscheidung zu #1277), und
 * der Hinweis darunter sagt es. Ohne Konten gibt es das Feld nicht, wie im
 * Buchungsdialog.
 */
export function accountFieldHtml(subscription: Subscription | null) {
  const accounts = state.meta.accounts ?? [];
  if (!accounts.length) return nothing;
  const current = subscription?.account_id ?? null;
  const options = accounts
    .filter((account) => !account.archived || account.id === current)
    .map((account) => html`<option value="${account.id}" ?selected=${account.id === current} data-archived=${account.archived ? 'true' : nothing}>${account.archived
      ? t('subscriptions.accountArchivedOption', { name: account.name })
      : account.name}</option>`);
  const archived = accounts.some((account) => account.id === current && account.archived);
  return html`
        <div class="form-group" data-subscription-account-field>
          <label class="form-label" for="subscription-account-id">${t('budget.accountLabel')}</label>
          <select class="form-input" id="subscription-account-id"
                  aria-describedby="subscription-account-id-hint subscription-account-id-archived">
            <option value="" ?selected=${current === null}>${t('budget.noAccount')}</option>${options}
          </select>
          <p class="form-hint" id="subscription-account-id-hint">${t('subscriptions.accountHint')}</p>
          <p class="form-hint" id="subscription-account-id-archived" ?hidden=${!archived}>${t('subscriptions.accountArchivedHint')}</p>
        </div>`;
}

/** Der Archiv-Hinweis folgt der Wahl: er steht, solange ein archiviertes gewaehlt ist. */
export function wireAccountField(panel: HTMLElement) {
  const select = panel.querySelector<HTMLSelectElement>('#subscription-account-id');
  if (!select) return;
  select.addEventListener('change', () => {
    const hint = panel.querySelector<HTMLElement>('#subscription-account-id-archived');
    if (hint) hint.hidden = select.selectedOptions?.[0]?.dataset.archived !== 'true';
  });
}

/**
 * DIE SICHTBARKEIT DES ABOS (#1701): dieselbe Wahl unter derselben Bedingung
 * wie im Buchungsdialog (budget.js) - nur im persoenlichen Budget-Modus, im
 * geteilten sieht ohnehin jeder alles. Ein neues Abo steht auf "geteilt" wie
 * eine neue Buchung; die Buchungen des Abos folgen seiner Stufe.
 */
export function visibilityFieldHtml(subscription: Subscription | null) {
  if (state.meta.budget_mode !== 'personal') return nothing;
  const level = subscription?.visibility === 'private' ? 'private' : 'shared';
  return html`
        <div class="form-group">
          <label class="form-label" for="subscription-visibility">${t('budget.visibilityLabel')}</label>
          <select class="form-input" id="subscription-visibility" aria-describedby="subscription-visibility-hint">
            ${['private', 'shared'].map((option) => html`<option value="${option}" ?selected=${option === level}>${t(`budget.visibility_${option}`)}</option>`)}
          </select>
          <p class="form-hint" id="subscription-visibility-hint">${t(`subscriptions.visibilityHint_${level}`)}</p>
        </div>`;
}

/**
 * Das gewaehlte Konto gibt es nicht mehr (#1277): wie bei Kategorie und
 * Zahlungsart bleibt der Dialog offen, die Seite laedt neu, und die Wahl kommt
 * aus dem frischen Stand, auf "Kein Konto".
 */
export async function offerCurrentAccounts(panel: HTMLElement, owner: PageOwner) {
  const goneId = Number(panel.querySelector<HTMLSelectElement>('#subscription-account-id')?.value) || null;
  if (!isCurrentOwner(owner)) return;
  await reload(undefined, { owner, quiet: true });
  if (!isCurrentOwner(owner)) return;
  const field = panel.querySelector<HTMLElement>('[data-subscription-account-field]');
  if (!field) return;
  state.meta.accounts = (state.meta.accounts ?? []).filter((account) => account.id !== goneId);
  draw(field, accountFieldHtml(null), 'afterend');
  field.remove();
  wireAccountField(panel);
  panel.querySelector<HTMLSelectElement>('#subscription-account-id')?.focus();
}

/**
 * DIE FARBREIHE DER ABOS (Critique R24 E6): vorn die Standardfarbe des Moduls
 * (`#0F766E`, auch der Rueckfall jeder Zeile ohne Markenfarbe), dahinter die
 * Familientoene und "Eigene" fuer die echte Markenfarbe.
 */
export function subscriptionColorOptions() {
  return [{ value: SUBSCRIPTION_COLOR_DEFAULT, label: t('colorPicker.standard') }, ...familyColorOptions()];
}
