/**
 * Module: Settings - what the two places for AI apps share
 * Purpose: the name of an app and where it comes from, and the read-only field with its copy
 *          button. Used by pages/personal-ai.ts and pages/admin-ai-apps.ts.
 * Dependencies: lit-html, /utils/clipboard.ts, /settings/preferences-cache.ts
 *
 * THE NAME IS THE APP'S OWN CLAIM: any app may call itself "Claude". So the address it describes
 * itself under stands in every row beside the name; an app without one was registered by hand.
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { copyText } from '/utils/clipboard.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { getPreferences, resetPreferencesCache } from '/settings/preferences-cache.ts';

export type AiApp = { name: string; host: string | null };

/** One app: its name, where it comes from, and a line per fact. */
export function appRowTemplate({ id, app, facts, action = nothing }: {
  id: number | string; app: AiApp; facts: string[]; action?: unknown;
}): Markup {
  return html`
    <li class="settings-member ai-app" data-ai-app="${id}">
      <div class="settings-member__info">
        <span class="settings-member__name"><bdi>${app.name}</bdi></span>
        <span class="settings-member__meta"><bdi>${app.host ?? t('settings.aiApps.registeredByHand')}</bdi></span>
        ${facts.filter(Boolean).map((fact) => html`<span class="settings-member__meta">${fact}</span>`)}
      </div>
      ${action}
    </li>`;
}

/** A value to take over into the app: read-only, to select, with a button that copies it. */
export function copyFieldTemplate({ id, value, copyLabel, hintId = null }: {
  id: string; value: string; copyLabel: string; hintId?: string | null;
}): Markup {
  return html`
    <div class="settings-token-output__row">
      <input class="form-input" id="${id}" type="text" readonly .value=${value} autocomplete="off" aria-describedby=${hintId ?? nothing}>
      <button type="button" class="btn btn--secondary btn--sm" data-ai-copy="${id}">
        <i data-lucide="copy" class="icon-sm" aria-hidden="true"></i>${copyLabel}
      </button>
    </div>`;
}

/** One listener for every copy button below `container`; `labels` names each field for the fallback. */
export function wireCopyFields(container: HTMLElement, labels: Record<string, { toast: string; label: string }>): void {
  container.addEventListener('click', (event) => {
    const id = (event.target as Element | null)?.closest<HTMLElement>('[data-ai-copy]')?.dataset.aiCopy;
    const field = id ? container.querySelector<HTMLInputElement>(`#${id}`) : null;
    if (field) void copyText(field.value, labels[id!].toast, labels[id!].label);
  });
}

/** The row took its button along: the focus goes to the next row, else to the heading above. */
export function focusAfterRow(list: Element | null, at: number, heading: HTMLElement | null): void {
  const buttons = list?.querySelectorAll<HTMLElement>('.ai-app button') ?? [];
  const next = buttons[Math.min(at, buttons.length - 1)];
  if (!next && heading) heading.tabIndex = -1;
  (next ?? heading)?.focus({ preventScroll: Boolean(next) });
}

/** Asks the server again whether the sheet belongs into the sidebar. */
export async function refreshAiAppsVisible(): Promise<void> {
  resetPreferencesCache();
  // The change itself is saved; the sidebar catches up with the next answer.
  await getPreferences().catch(() => {});
}
