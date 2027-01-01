/**
 * Module: appearance sheet, section "design"
 * Purpose: light, dark or system on this device (the segment) and larger text for this member
 *          (the switch), with their events.
 * Dependencies: lit-html, /settings/components.ts, /settings/preferences-cache.ts,
 *          /utils/large-text.ts, /shell/theme.ts, /utils/tablist.ts, /utils/segment-indicator.ts, ./common.ts.
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { bindInstantSwitch, settingSwitchRowTemplate } from '/settings/components.ts';
import { savePreferences } from '/settings/preferences-cache.ts';
import { applyTheme } from '/shell/theme.ts';
import { isLargeTextOn, onLargeTextChange, pendingLargeText, saveLargeText } from '/utils/large-text.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { wireTablist } from '/utils/tablist.ts';
import { syncThemeCookie } from '/utils/theme-cookie.ts';
import { safeStorageGet, safeStorageSet } from './common.ts';

// Der Name jedes Segments ist sein sichtbares Wort - vorher trug es ein
// abweichendes aria-label („Dunkles Design" zu „Dunkel"), und die Gruppe
// selbst heisst schon „Design" (WCAG 2.5.3, Label im Namen).
const THEME_OPTIONS = [
  { value: 'system', icon: 'monitor', labelKey: 'settings.themeSystem' },
  { value: 'light', icon: 'sun', labelKey: 'settings.themeLight' },
  { value: 'dark', icon: 'moon', labelKey: 'settings.themeDark' },
];

function currentTheme(): string {
  return safeStorageGet('yuvomi-theme', 'system') || 'system';
}

export function themeSection(largeText: boolean): Markup {
  const theme = currentTheme();
  return html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.sectionDesign')}</h2>
      ${/* EIN TRAEGER JE ABSCHNITT (R17, E9): bis dahin stand jede dieser
           Einstellungen in ihrer eigenen Karte - zehn Einstellungen in acht
           Karten, drei davon im ersten Bild. */ ''}
      <div class="row-carrier settings-group">
        ${/* Hell / Dunkel / System ist EIN Wert aus drei - das Segment der
             Shell im Well (.segmented, panel.css; DESIGN.md "Segmented
             Controls"). Bis 2026-09-26 standen hier drei getrennte
             Rahmenknoepfe ohne Traeger (Critique A7). radiogroup statt
             aria-pressed: genau einer gilt, und Pfeiltasten gehoeren dazu.
             Die Zeile traegt kein eigenes Label: die Abschnittsueberschrift
             direkt darueber IST es (aria-label am Segment). */ ''}
        <div class="settings-setting-row settings-setting-row--stacked">
          <div class="settings-setting-row__control">
            <div class="segmented settings-segmented" id="theme-toggle" role="radiogroup" aria-label="${t('settings.sectionDesign')}">
              ${THEME_OPTIONS.map(({ value, icon, labelKey }) => {
                const on = theme === value;
                return html`<button type="button" class="segmented__item${on ? ' is-active' : ''}" role="radio"
                  data-tab-id="${value}" aria-checked="${on}" tabindex="${on ? '0' : '-1'}">
                  <i data-lucide="${icon}" class="icon-md" aria-hidden="true"></i>${t(labelKey)}
                </button>`;
              })}
            </div>
          </div>
        </div>
        ${settingSwitchRowTemplate({
          attrs: { id: 'large-text-toggle' },
          label: t('settings.largeTextLabel'),
          checked: largeText,
          icon: 'a-large-small',
          description: t('settings.largeTextHint'),
          descriptionId: 'large-text-hint',
        })}
      </div>
    </section>
  `;
}

function chooseTheme(value: string): void {
  safeStorageSet('yuvomi-theme', value);
  // Nicht nur ueber applyTheme -> applyChosenTheme: wirft applyTheme unten (Router-Slot
  // noch nicht registriert), faellt dieser Aufruf auf data-theme direkt zurueck und riefe
  // applyChosenTheme (und damit seinen syncThemeCookie) nie. Derselbe Cookie hier direkt
  // haelt den Server-Signal (#3571, #3573) auch auf diesem Pfad in Deckung mit localStorage.
  syncThemeCookie(value);
  try {
    applyTheme(value);
    return;
  } catch {
    // Fall back to applying the theme directly when router storage fails.
  }

  if (value === 'dark' || value === 'light') {
    document.documentElement.setAttribute('data-theme', value);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

function syncLargeTextToggle(toggle: HTMLInputElement): void {
  const next = pendingLargeText();
  toggle.checked = next ?? isLargeTextOn();
  toggle.disabled = next !== null;
}

// The sheet that listens now. Leaving a sheet removes it without a word, so the next one lets it go.
let stopLargeText: (() => void) | null = null;

/** The size follows the server's yes, so it never says more than the account holds (#2886). */
function bindLargeText(toggle: HTMLInputElement | null): void {
  if (!toggle) return;
  syncLargeTextToggle(toggle);
  stopLargeText?.();
  stopLargeText = onLargeTextChange(() => syncLargeTextToggle(toggle));
  bindInstantSwitch(toggle, {
    save: (on) => saveLargeText(on, () => savePreferences({ large_text: on })),
  });
}

export function bindTheme(container: HTMLElement): void {
  bindLargeText(container.querySelector<HTMLInputElement>('#large-text-toggle'));
  // Geteilte gleitende Kapsel (Re-Critique 2026-09-27, D8).
  const themeToggle = container.querySelector('#theme-toggle');
  if (themeToggle) attachSegmentIndicator(themeToggle);
  wireTablist(themeToggle, {
    activeId: currentTheme(),
    activeClass: 'is-active',
    mode: 'select',
    onChange: (value: string) => chooseTheme(value),
  } as Parameters<typeof wireTablist>[1]);
}
