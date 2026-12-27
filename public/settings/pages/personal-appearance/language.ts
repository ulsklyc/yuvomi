/**
 * Module: appearance sheet, section "language"
 * Purpose: the language of this device and, for admins, the language of the household's data.
 * Dependencies: lit-html, /i18n.js, /settings/components.ts, /settings/preferences-cache.ts,
 *          ./common.ts, ./region-options.ts.
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { setLocale, t } from '/i18n.js';
import { settingRowTemplate } from '/settings/components.ts';
import { getPreferences, savePreferences } from '/settings/preferences-cache.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { draw, type Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { clearError, safeStorageRemove, setHint, showError, type AppearancePreferences } from './common.ts';
import { dataLanguageHintText, dataLanguageOptions, localeOptions } from './region-options.ts';

export function languageSection(preferences: AppearancePreferences, isAdmin: boolean): Markup {
  return html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.languageTitle')}</h2>
      <div class="row-carrier settings-group">
        ${settingRowTemplate({
          label: t('settings.localeLabel'),
          labelFor: 'locale-select',
          extra: html`<div id="locale-error" class="form-error" role="alert" hidden></div>`,
          control: html`<select class="form-input locale-picker__select" id="locale-select" aria-describedby="locale-error">
            ${localeOptions()}
          </select>`,
        })}
        ${/* Eigene Zeile mit eigenem Hinweis, nicht als Fuss der Gruppe: unter
             beiden Zeilen läse sich der Hinweis wie die Erklärung der
             Anzeigesprache - und beide sagen etwas Gegensätzliches aus. */ ''}
        ${isAdmin ? settingRowTemplate({
          label: t('settings.dataLanguageLabel'),
          labelFor: 'data-language-select',
          description: dataLanguageHintText(preferences.language, preferences.language_auto),
          descriptionId: 'data-language-hint',
          extra: html`<div id="data-language-error" class="form-error" role="alert" hidden></div>`,
          control: html`<select class="form-input" id="data-language-select" aria-describedby="data-language-hint data-language-error">
            ${dataLanguageOptions(preferences.language)}
          </select>`,
        }) : nothing}
      </div>
      ${isAdmin ? nothing : html`<p class="form-hint settings-group__footer">${t('settings.dataLanguageAdminOnly')}</p>`}
    </section>
  `;
}

/**
 * Baut die Optionen der Datensprache neu auf. Nötig nach einem Regionswechsel:
 * steht die Datensprache auf "automatisch", leitet der Server sie aus der Region
 * ab, und das Label nennt dann eine andere Sprache. Die Ableitung bleibt dabei
 * beim Server - hier wird nur der frisch gelesene Wert angezeigt, statt die
 * Regel im Client zu wiederholen. Die Hinweiszeile geht mit (R21).
 */
export async function refreshDataLanguageOptions(container: HTMLElement) {
  const select = container.querySelector('#data-language-select');
  if (!select) return;
  const preferences = await getPreferences();
  draw(select, dataLanguageOptions(preferences.language || null));
  // Die Hinweiszeile traegt das Automatik-Ergebnis ("Zurzeit: Englisch.") - sie
  // geht mit, auch wenn sich nur die Ableitung geaendert hat (Regionswechsel).
  setHint(container, 'data-language-hint', dataLanguageHintText(preferences.language || null, preferences.language_auto));
}

/** `redraw` draws the whole sheet again in the new language. */
export function bindLocale(container: HTMLElement, redraw: () => Promise<void>): void {
  const localeSelect = container.querySelector<HTMLSelectElement>('#locale-select')!;
  // Die Auswahl, die wirklich gilt (auch "System") - dorthin geht ein
  // gescheiterter Wechsel zurueck.
  const appliedLocaleChoice = localeSelect?.value;
  localeSelect?.addEventListener('change', async () => {
    const errorElement = container.querySelector<HTMLElement>('#locale-error');
    clearError(errorElement);
    localeSelect.disabled = true;
    try {
      if (localeSelect.value === 'system') {
        safeStorageRemove('yuvomi-locale');
        location.reload();
        return;
      }
      const locale = localeSelect.value;
      await setLocale(locale);
      // The daily summary is written on the server, in the language last chosen
      // (#3798). A display has none; a failure leaves the previous language.
      api.put('/push/daily-summary', { locale }).catch(() => {});
      await redraw();
    } catch {
      // Die Sprachdatei kam nicht (offline, und dieses Geraet hat die Sprache
      // nie geladen). setLocale() hat dann nichts umgestellt - die Auswahl geht
      // zurueck auf die Sprache, die wirklich gilt, und die Zeile sagt warum.
      // Vorher stand hier der Parserfehler der Offline-Seite im Wortlaut.
      localeSelect.value = appliedLocaleChoice;
      showError(errorElement, t('common.errorOffline'));
    } finally {
      if (localeSelect.isConnected) localeSelect.disabled = false;
    }
  });
}

export function bindDataLanguage(container: HTMLElement): void {
  // Datensprache: anders als der Locale-Picker darüber schreibt sie eine
  // haushaltweite Preference und betitelt serverseitig die bereits gespeicherten
  // Geburtstags-Termine um. Danach neu rendern, damit das Automatik-Label die
  // eventuell veränderte Ableitung zeigt.
  const dataLanguageSelect = container.querySelector<HTMLSelectElement>('#data-language-select')!;
  let persistedDataLanguage = dataLanguageSelect?.value ?? '';
  dataLanguageSelect?.addEventListener('change', async () => {
    const errorElement = container.querySelector<HTMLElement>('#data-language-error');
    clearError(errorElement);
    dataLanguageSelect.disabled = true;
    try {
      await savePreferences({ language: dataLanguageSelect.value || null });
      persistedDataLanguage = dataLanguageSelect.value;
      // Nur die Optionen neu aufbauen statt die Seite: ein voller Re-Render nähme
      // dem gerade bedienten Select den Fokus und würde eine noch nicht
      // gespeicherte "Benutzerdefiniert"-Wahl im Region-Block wieder zuklappen.
      await refreshDataLanguageOptions(container);
      showToast(t('settings.dataLanguageSaved'), 'success');
    } catch (error) {
      // Zurück auf den gespeicherten Wert: sonst zeigt die Seite eine
      // Datensprache an, die nie geschrieben wurde.
      dataLanguageSelect.value = persistedDataLanguage;
      showError(errorElement, errorSentence(error, 'settings.preferenceSaveFailed'));
    } finally {
      if (dataLanguageSelect.isConnected) dataLanguageSelect.disabled = false;
    }
  });
}
