/**
 * Module: the Google card as long as the OAuth credentials are missing (#2221; phase 4, R2)
 * Purpose: was fehlt, welche Rueckrufadresse bei Google hingehoert, die vier Schritte, und daneben
 *          die Wege ganz ohne Google-Einrichtung. Nur Namen von Variablen, nie Werte.
 * Dependencies: lit-html, /shell/navigation.ts
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { type Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { showToast } from '/utils/toast-show.ts';
import { navigate } from '/shell/navigation.ts';
import { hintLine } from './common.ts';

const GOOGLE_CALLBACK_PATH = '/api/v1/calendar/google/callback';
const CALENDAR_SUBSCRIPTIONS_HREF = '/settings/modules/calendar?section=personal-calendar-subscriptions';
const GOOGLE_ENV_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'];

/**
 * Nimmt Google diese Rueckrufadresse an? Google verlangt HTTPS und einen
 * Hostnamen, `localhost` ist ausgenommen (docs/installation.md, "Setting it up
 * at Google"). Eine IP-Adresse oder http faellt dort erst nach dem Eintragen
 * auf - hier soll es vorher auffallen.
 */
export function googleAcceptsRedirect(uri: string) {
  let url;
  try { url = new URL(uri); } catch { return false; }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost') return true;
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
  return url.protocol === 'https:' && !isIp;
}

/**
 * Kopiert den Wert eines Feldes und sagt, ob es wirklich geklappt hat. Ueber
 * http im Heimnetz - genau dort, wo die Einrichtung meist passiert - gibt es
 * `navigator.clipboard` nicht; dann bleibt der Auswahl-Weg, und das Feld steht
 * markiert, falls auch der scheitert. Dasselbe Muster wie `copyLink`
 * (admin-family/invites.ts).
 */
export async function copyFieldValue(input: HTMLInputElement) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(input.value);
      return true;
    } catch { /* auf den Auswahl-Weg zurueckfallen */ }
  }
  try {
    input.focus();
    input.select();
    return document.execCommand('copy') === true;
  } catch {
    return false;
  }
}

const iconNote = (icon: string, content: Markup): Markup => html`<p class="settings-provider-note settings-provider-note--hint"
  ><i data-lucide="${icon}" aria-hidden="true"></i><span>${content}</span></p>`;

/** The names of variables, each as code, with commas between them. */
const envNames = (names: string[]): Markup => html`${names.map((name, i) => html`${i ? ', ' : nothing}<code>${name}</code>`)}`;

async function copyRedirect(event: Event) {
  const input = (event.currentTarget as HTMLElement).previousElementSibling as HTMLInputElement;
  const copied = await copyFieldValue(input);
  showToast(t(copied ? 'settings.googleSetupCopied' : 'settings.googleSetupCopyFailed'), copied ? 'success' : 'danger');
}

function toSubscriptions(event: Event) {
  event.preventDefault();
  navigate(CALENDAR_SUBSCRIPTIONS_HREF);
}

export function googleSetupGuide(status: { missingEnv?: string[]; redirectUri?: string | null } | null | undefined): Markup {
  const missing = Array.isArray(status?.missingEnv) && status!.missingEnv!.length ? status!.missingEnv! : GOOGLE_ENV_KEYS;
  const redirectUri = status?.redirectUri || `${window.location.origin}${GOOGLE_CALLBACK_PATH}`;
  return html`<div class="settings-provider__setup"
    >${iconNote('key-round', html`${`${t('settings.googleSetupMissing')} `}${envNames(missing)}`)
    }<ol class="settings-provider__steps"
      ><li>${t('settings.googleSetupStepApi')}</li
      ><li>${t('settings.googleSetupStepConsent')}</li
      ><li>${t('settings.googleSetupStepClient')}<div class="settings-provider__copy-row"
        ><input id="google-setup-redirect-uri" class="form-input" type="text" readonly aria-label="${t('settings.googleSetupRedirectLabel')}" .value=${redirectUri}
        ><button type="button" class="btn btn--secondary" @click=${copyRedirect}>${t('settings.googleSetupCopy')}</button></div
        >${googleAcceptsRedirect(redirectUri) ? nothing : hintLine(t('settings.googleSetupRedirectHttps'))}</li
      ><li>${t('settings.googleSetupStepEnv')} ${envNames(GOOGLE_ENV_KEYS)}</li
    ></ol
    ><p class="settings-provider-note"
      ><a href="https://github.com/ulsklyc/yuvomi/blob/main/docs/installation.md#google-calendar-sync-optional" target="_blank" rel="noopener noreferrer">${t('settings.googleSetupGuideLink')}</a></p
    >${iconNote('calendar-plus', html`${t('settings.googleSetupWithout')}`)
    }<div class="settings-sync-actions"
      ><a class="btn btn--secondary" href=${safeUrl(CALENDAR_SUBSCRIPTIONS_HREF)} @click=${toSubscriptions}>${t('settings.googleSetupWithoutAction')}</a></div
  ></div>`;
}
