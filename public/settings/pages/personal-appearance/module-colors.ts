/**
 * Module: appearance sheet, section "module colours" (#1115)
 * Purpose: one row per module with its light and dark tone, the pickers behind a toggle, and
 *          saving a choice at once.
 * Dependencies: lit-html, /settings/components.ts, /settings/preferences-cache.ts,
 *          /utils/module-color-overrides.ts, /utils/color-picker.ts, ./common.ts.
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { settingRowTemplate } from '/settings/components.ts';
import { savePreferences } from '/settings/preferences-cache.ts';
import { KITCHEN_CHILD_IDS } from '/shell/module-order.ts';
import { colorPickerHtml, familyColorOptions, sameColor, wireColorPicker } from '/utils/color-picker.ts';
import { foreign, type Markup } from '/utils/lit-draw.ts';
import {
  BUILTIN_COLOR_MODULES,
  applyModuleColorOverrides,
  builtinModuleColors,
  moduleColorReadable,
  oneAfterAnother,
  readThemeDeclarations,
  surfaceColors,
} from '/utils/module-color-overrides.ts';
import { showToast } from '/utils/toast-show.ts';
import type { AppearancePreferences } from './common.ts';

// Die Standardfarben und die Flaechen liest moduleColorTokens() aus tokens.css
// (Uebernahme #2406), keine Hex-Kopie hier; die Kontrastregel steht bei
// moduleColorReadable() in utils/module-color-overrides.ts.

/**
 * Standardfarben je Modul und Flaechen je Theme, frisch aus den Stylesheets.
 * @returns {{ defaults: ReturnType<typeof builtinModuleColors>, surfaces: { light: string[], dark: string[] } }}
 */
function moduleColorTokens() {
  const maps = readThemeDeclarations();
  return { defaults: builtinModuleColors(maps), surfaces: surfaceColors(maps) };
}

/**
 * Ob der Haushalt das Modul anhat (Muster wie modules-navigation.ts und
 * settings/shell.js: die Kueche ist an, solange eines ihrer vier Module an ist).
 * Ein abgeschaltetes Modul ist nirgends zu sehen, seine Farbzeile bewirkte
 * nichts (Koordination #2406); eine gespeicherte Wahl bleibt stehen.
 * @param {string} id
 * @param {{ offModules?: unknown }} preferences
 */
function moduleSwitchedOn(id: string, preferences: AppearancePreferences): boolean {
  const disabled = new Set(Array.isArray(preferences.offModules) ? preferences.offModules : []);
  if (id === 'kitchen') return KITCHEN_CHILD_IDS.some((child) => !disabled.has(child));
  return !disabled.has(id);
}

export function moduleColorsSection(preferences: AppearancePreferences): Markup {
  const { defaults } = moduleColorTokens();
  // EINE ZEILE JE MODUL, AUFGEKLAPPT NUR AUF WUNSCH (Uebernahme #2406, impeccable).
  // Zwei volle Waehler je Modul offen ergaben 414 Knoepfe und 4400 px mobil;
  // die Zeile zeigt jetzt den aktuellen Ton je Design als Punkt, die Waehler
  // stehen darunter im Feld, das der Knopf aufklappt. "Standardfarbe" steht
  // vorn in jedem Waehler (wie die Abo-Farbe): sie IST der Weg zurueck, ein
  // eigener Zuruecksetzen-Knopf waere ein zweiter daneben (DESIGN.md).
  return html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.sectionModuleColors')}</h2>
      <p class="form-hint settings-group__footer">${t('settings.moduleColorsHint')}</p>
      <div class="row-carrier settings-group" id="module-colors-group">
        ${BUILTIN_COLOR_MODULES.filter((id) => moduleSwitchedOn(id, preferences)).map((id) => {
          const saved = preferences.module_colors?.[id];
          const defLight = defaults[id]?.light || '';
          const defDark = defaults[id]?.dark || '';
          const lVal = saved?.light || defLight;
          const dVal = saved?.dark || defDark;
          /** @param {string} def */
          const options = (def: string) => (def ? [{ value: def, label: t('colorPicker.standard') }, ...familyColorOptions()] : undefined);
          return settingRowTemplate({
            label: t(`nav.${id}`),
            labelId: `module-color-label-${id}`,
            control: html`<button type="button" class="settings-module-color__toggle" id="module-color-${id}-toggle"
                aria-expanded="false" aria-controls="module-color-${id}-panel"
                aria-labelledby="module-color-label-${id} module-color-${id}-toggle">
              <span class="settings-module-color__dot" data-side="light" style="--swatch:${lVal}"></span>
              <span class="settings-module-color__dot" data-side="dark" style="--swatch:${dVal}"></span>
              <i data-lucide="chevron-down" class="icon-sm settings-module-color__chevron" aria-hidden="true"></i>
            </button>`,
            extra: html`<div class="settings-module-color" id="module-color-${id}-panel" role="group" aria-labelledby="module-color-label-${id}" hidden>
              <div class="settings-module-color__side">
                <span class="settings-module-color__theme-label" id="module-color-${id}-light-label">${t('settings.moduleColorsLightLabel')}</span>
                ${foreign(colorPickerHtml({ id: `module-color-${id}-light`, value: lVal, labelledBy: `module-color-${id}-light-label`, options: options(defLight) }))}
              </div>
              <div class="settings-module-color__side">
                <span class="settings-module-color__theme-label" id="module-color-${id}-dark-label">${t('settings.moduleColorsDarkLabel')}</span>
                ${foreign(colorPickerHtml({ id: `module-color-${id}-dark`, value: dVal, labelledBy: `module-color-${id}-dark-label`, options: options(defDark) }))}
              </div>
              <div id="module-color-${id}-warn" class="form-hint" role="status" hidden></div>
            </div>`,
          });
        })}
      </div>
    </section>
  `;
}

/**
 * Verdrahtet die Farbwähler im Abschnitt "Modulfarben" (#1115).
 * Jeder Wähler speichert sofort über savePreferences() und wendet die
 * neuen Farben direkt via applyModuleColorOverrides() an.
 * Ein unzureichender Kontrast (< 3:1 auf der jeweiligen Fläche) erzeugt
 * einen Hinweis unterhalb der Zeile, verhindert das Speichern aber nicht.
 * @param {HTMLElement} container
 */
export function bindModuleColors(container: HTMLElement) {
  // Kanon: colorPickerHtml()/wireColorPicker() (utils/color-picker.ts, E6) -
  // eine Verdrahtung fuer alle Waehler im Blatt. Der Wert steht wie zuvor im
  // versteckten Feld mit der `id`, das `input`/`change` bubbelnd meldet.
  wireColorPicker(container);
  const { defaults, surfaces } = moduleColorTokens();
  // Alle Zeilen speichern in EINER Reihe: jede Antwort ersetzt das ganze
  // Override-Blatt, eine spaete aeltere naehme sonst die neuere Wahl zurueck.
  // Gelesen wird der Wert erst beim Start, also immer der aktuelle.
  const enqueueSave = oneAfterAnother();

  for (const id of BUILTIN_COLOR_MODULES) {
    const defLight = defaults[id]?.light ?? null;
    const defDark = defaults[id]?.dark ?? null;
    const lightInput = /** @type {HTMLInputElement | null} */ (container.querySelector<HTMLInputElement>(`#module-color-${id}-light`));
    const darkInput  = /** @type {HTMLInputElement | null} */ (container.querySelector<HTMLInputElement>(`#module-color-${id}-dark`));
    const toggle     = /** @type {HTMLButtonElement | null} */ (container.querySelector<HTMLButtonElement>(`#module-color-${id}-toggle`));
    const panel      = /** @type {HTMLElement | null} */ (container.querySelector<HTMLElement>(`#module-color-${id}-panel`));
    const warnEl     = /** @type {HTMLElement | null} */ (container.querySelector<HTMLElement>(`#module-color-${id}-warn`));
    if (!lightInput || !darkInput) continue;
    // Narrowed, non-null bindings for the closures below - a closure captures
    // the outer `const` itself, so TS cannot carry the `if` check's narrowing
    // into a nested function declaration (it might run later, from anywhere).
    const light = lightInput;
    const dark = darkInput;

    function updateWarn() {
      if (!warnEl) return;
      // 4,5:1 fuer Text auf Grund und Karte, 3:1 fuer Icons auf jeder Flaeche.
      const parts = [];
      if (!moduleColorReadable(light.value, surfaces.light)) parts.push(t('settings.moduleColorsLowContrastLight'));
      if (!moduleColorReadable(dark.value, surfaces.dark)) parts.push(t('settings.moduleColorsLowContrastDark'));
      warnEl.textContent = parts.join(' ');
      warnEl.hidden = parts.length === 0;
    }

    async function saveColors() {
      // Nur ein Ton, der vom Token abweicht, wird gespeichert; der andere bleibt
      // null und folgt dem Token (Uebernahme #2406) - sonst friere die Seite
      // beim Aendern des hellen Tons den dunklen Standard als Literal ein.
      /** @param {string} value @param {string|null} def */
      const own = (value: string, def: string | null) => (def && sameColor(value, def) ? null : value);
      const lightVal = own(light.value, defLight);
      const darkVal = own(dark.value, defDark);
      const entry = lightVal || darkVal ? { light: lightVal, dark: darkVal } : null;
      try {
        const saved = await savePreferences({ module_colors: { [id]: entry } });
        // Die Punkte in der Zeile zeigen, was jetzt gilt.
        toggle?.querySelector('[data-side="light"]')?.setAttribute('style', `--swatch:${light.value}`);
        toggle?.querySelector('[data-side="dark"]')?.setAttribute('style', `--swatch:${dark.value}`);
        // Apply immediately so the sidebar and widgets reflect the new colour.
        applyModuleColorOverrides(saved?.data?.module_colors);
        updateWarn();
        showToast(t('settings.moduleColorsSaved'), 'success');
      } catch {
        showToast(t('settings.preferenceSaveFailed'), 'danger');
      }
    }

    light.addEventListener('change', () => enqueueSave(saveColors));
    dark.addEventListener('change', () => enqueueSave(saveColors));

    light.addEventListener('input', updateWarn);
    dark.addEventListener('input', updateWarn);

    toggle?.addEventListener('click', () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open));
      if (panel) panel.hidden = !open;
    });

    // Der Hinweis gilt auch fuer eine schon gespeicherte Farbe.
    updateWarn();
  }
}
