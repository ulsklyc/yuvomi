/**
 * The logo search dialog.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { api } from '/api.js';
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw, fieldDefault, imageSource } from '/utils/lit-draw.ts';
import { attachOverlay } from '/utils/overlay-history.ts';
import { inertOutside } from '/utils/background-inert.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { setHtml } from '../common.ts';
import { closeOnBackdrop } from '/components/modal/backdrop.ts';

/** Ein Treffer der Logo-Suche (`/budget/subscriptions/logo-search`). */
interface LogoOption {
  logo_data: string;
}

/** Das Overlay des Pickers; `_releaseBackground` gibt den Hintergrund frei (inertOutside). */
interface LogoPickerOverlay extends HTMLElement {
  _releaseBackground: () => void;
}

function logoOptionsMarkup(options: LogoOption[]) {
  return options.length ? html`${options.map((option, index) => html`
    <button class="subscriptions-logo-option" type="button" data-logo-index="${index}" aria-label="${t('subscriptions.useLogo')}">
      <img ${imageSource(option.logo_data)} alt="">
      <span>${t('subscriptions.logoSourceWebsite')}</span>
    </button>
  `)}` : html`<p class="subscriptions-logo-empty">${t('subscriptions.logoSearchEmpty')}</p>`;
}

export function openLogoPickerModal(panel: HTMLElement, initialQuery: string, onSelect: (logoData: string) => void) {
  // Der Knopf "Logo suchen", der den Picker oeffnet - dorthin geht der Fokus zurueck.
  const opener = document.activeElement as HTMLElement | null;
  const stale = panel.querySelector<LogoPickerOverlay>('.subscriptions-logo-picker-modal');
  stale?._releaseBackground?.();
  stale?.remove();
  draw(panel, html`
    <div class="subscriptions-logo-picker-modal" role="dialog" aria-modal="true" aria-labelledby="subscription-logo-picker-title">
      <div class="subscriptions-logo-picker-panel">
        <div class="subscriptions-logo-picker-head" data-dialog-actions>
          <h3 id="subscription-logo-picker-title">${t('subscriptions.logoSearchTitle')}</h3>
          <button class="btn btn--secondary btn--icon" type="button" id="subscription-logo-picker-close" aria-label="${t('common.close')}">
            <i data-lucide="x" aria-hidden="true"></i>
          </button>
        </div>
        <form id="subscription-logo-search-form" class="subscriptions-logo-search-form">
          <label class="form-label" for="subscription-logo-search-input">${t('subscriptions.logoSearchLabel')}</label>
          <div class="subscriptions-logo-search" data-dialog-actions>
            <input class="form-input" id="subscription-logo-search-input" inputmode="url"
                   placeholder="${t('subscriptions.logoSearchPlaceholder')}" ${fieldDefault(initialQuery || '')}>
            <button class="btn btn--primary" type="submit">
              <i data-lucide="search" aria-hidden="true"></i>${t('subscriptions.searchLogo')}
            </button>
          </div>
        </form>
        <div class="subscriptions-logo-results" id="subscription-logo-results">
          <p class="subscriptions-logo-empty">${t('subscriptions.findLogoHint')}</p>
        </div>
      </div>
    </div>
  `, 'beforeend');
  const overlay = panel.querySelector<LogoPickerOverlay>('.subscriptions-logo-picker-modal')!;
  // Das Abo-Formular darunter ist gesperrt, solange der Picker offen ist
  // (utils/background-inert.ts); freigegeben VOR der Fokus-Rueckgabe.
  overlay._releaseBackground = inertOutside(overlay);
  const results = overlay.querySelector<HTMLElement>('#subscription-logo-results')!;
  const input = overlay.querySelector<HTMLInputElement>('#subscription-logo-search-input')!;
  let options: LogoOption[] = [];
  const close = () => {
    // Mit dem Picker ginge das fokussierte Suchfeld weg, und der Fokus fiele auf
    // body - aus der Fokusfalle des Abo-Formulars heraus (Codex-Review zu #2055).
    const hadFocus = overlay.contains(document.activeElement);
    overlay._releaseBackground();
    overlay.remove();
    if (!hadFocus) return;
    const target = opener?.isConnected ? opener : panel.querySelector<HTMLElement>('#subscription-find-logo');
    target?.focus();
  };
  // Der Picker liegt ueber dem Abo-Formular; die Zurueck-Geste meint ihn (#871).
  attachOverlay(overlay, close);
  const search = async () => {
    const query = input.value.trim();
    if (!query) return;
    const button = overlay.querySelector<HTMLButtonElement>('[type="submit"]')!;
    button.disabled = true;
    setHtml(results, html`<p class="subscriptions-logo-empty">${t('subscriptions.logoSearching')}</p>`);
    try {
      const response = await api.post('/budget/subscriptions/logo-search', { query });
      options = response.data?.options || [];
      setHtml(results, logoOptionsMarkup(options));
    } catch (err) {
      const message = errorSentence(err, 'subscriptions.logoSearchError');
      options = [];
      setHtml(results, html`<p class="subscriptions-logo-empty">${message}</p>`);
      showToast(message, 'danger');
    } finally {
      button.disabled = false;
      if (window.lucide) window.lucide.createIcons({ el: overlay });
    }
  };
  closeOnBackdrop(overlay, close);
  overlay.addEventListener('click', (event: MouseEvent) => {
    const option = (event.target as HTMLElement).closest<HTMLElement>('[data-logo-index]');
    if (!option) return;
    const selected = options[Number(option.dataset.logoIndex)];
    if (!selected) return;
    onSelect(selected.logo_data);
    close();
  });
  overlay.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      // Esc meint den Picker, nicht das Abo-Formular darunter (onEscape in
      // modal.js wertet preventDefault als "schon erledigt").
      event.preventDefault();
      close();
    }
  });
  overlay.querySelector<HTMLButtonElement>('#subscription-logo-picker-close')!.addEventListener('click', close);
  overlay.querySelector<HTMLFormElement>('#subscription-logo-search-form')!.addEventListener('submit', async (event: Event) => {
    event.preventDefault();
    await search();
  });
  if (window.lucide) window.lucide.createIcons({ el: overlay });
  setTimeout(() => input.focus(), 50);
}
