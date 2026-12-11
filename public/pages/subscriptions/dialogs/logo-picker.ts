/**
 * The logo search dialog.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { attachOverlay } from '/utils/overlay-history.js';
import { inertOutside } from '/utils/background-inert.js';
import { errorSentence } from '/utils/friendly-error.js';
import { setHtml } from '../common.ts';

function logoOptionsMarkup(options) {
  return options.length ? options.map((option, index) => `
    <button class="subscriptions-logo-option" type="button" data-logo-index="${index}" aria-label="${esc(t('subscriptions.useLogo'))}">
      <img src="${esc(option.logo_data)}" alt="">
      <span>${esc(t('subscriptions.logoSourceWebsite'))}</span>
    </button>
  `).join('') : `<p class="subscriptions-logo-empty">${t('subscriptions.logoSearchEmpty')}</p>`;
}

export function openLogoPickerModal(panel, initialQuery, onSelect) {
  // Der Knopf "Logo suchen", der den Picker oeffnet - dorthin geht der Fokus zurueck.
  const opener = document.activeElement;
  const stale = panel.querySelector('.subscriptions-logo-picker-modal');
  stale?._releaseBackground?.();
  stale?.remove();
  panel.insertAdjacentHTML('beforeend', `
    <div class="subscriptions-logo-picker-modal" role="dialog" aria-modal="true" aria-labelledby="subscription-logo-picker-title">
      <div class="subscriptions-logo-picker-panel">
        <div class="subscriptions-logo-picker-head" data-dialog-actions>
          <h3 id="subscription-logo-picker-title">${t('subscriptions.logoSearchTitle')}</h3>
          <button class="btn btn--secondary btn--icon" type="button" id="subscription-logo-picker-close" aria-label="${esc(t('common.close'))}">
            <i data-lucide="x" aria-hidden="true"></i>
          </button>
        </div>
        <form id="subscription-logo-search-form" class="subscriptions-logo-search-form">
          <label class="form-label" for="subscription-logo-search-input">${t('subscriptions.logoSearchLabel')}</label>
          <div class="subscriptions-logo-search" data-dialog-actions>
            <input class="form-input" id="subscription-logo-search-input" inputmode="url"
                   placeholder="${esc(t('subscriptions.logoSearchPlaceholder'))}" value="${esc(initialQuery || '')}">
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
  `);
  const overlay = panel.querySelector('.subscriptions-logo-picker-modal');
  // Das Abo-Formular darunter ist gesperrt, solange der Picker offen ist
  // (utils/background-inert.js); freigegeben VOR der Fokus-Rueckgabe.
  overlay._releaseBackground = inertOutside(overlay);
  const results = overlay.querySelector('#subscription-logo-results');
  const input = overlay.querySelector('#subscription-logo-search-input');
  let options = [];
  const close = () => {
    // Mit dem Picker ginge das fokussierte Suchfeld weg, und der Fokus fiele auf
    // body - aus der Fokusfalle des Abo-Formulars heraus (Codex-Review zu #2055).
    const hadFocus = overlay.contains(document.activeElement);
    overlay._releaseBackground();
    overlay.remove();
    if (!hadFocus) return;
    const target = opener?.isConnected ? opener : panel.querySelector('#subscription-find-logo');
    target?.focus();
  };
  // Der Picker liegt ueber dem Abo-Formular; die Zurueck-Geste meint ihn (#871).
  attachOverlay(overlay, close);
  const search = async () => {
    const query = input.value.trim();
    if (!query) return;
    const button = overlay.querySelector('[type="submit"]');
    button.disabled = true;
    setHtml(results, `<p class="subscriptions-logo-empty">${t('subscriptions.logoSearching')}</p>`);
    try {
      const response = await api.post('/budget/subscriptions/logo-search', { query });
      options = response.data?.options || [];
      setHtml(results, logoOptionsMarkup(options));
    } catch (err) {
      const message = errorSentence(err, 'subscriptions.logoSearchError');
      options = [];
      setHtml(results, `<p class="subscriptions-logo-empty">${esc(message)}</p>`);
      window.yuvomi?.showToast(message, 'danger');
    } finally {
      button.disabled = false;
      if (window.lucide) window.lucide.createIcons({ el: overlay });
    }
  };
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
    const option = event.target.closest('[data-logo-index]');
    if (!option) return;
    const selected = options[Number(option.dataset.logoIndex)];
    if (!selected) return;
    onSelect(selected.logo_data);
    close();
  });
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      // Esc meint den Picker, nicht das Abo-Formular darunter (onEscape in
      // modal.js wertet preventDefault als "schon erledigt").
      event.preventDefault();
      close();
    }
  });
  overlay.querySelector('#subscription-logo-picker-close').addEventListener('click', close);
  overlay.querySelector('#subscription-logo-search-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    await search();
  });
  if (window.lucide) window.lucide.createIcons({ el: overlay });
  setTimeout(() => input.focus(), 50);
}
