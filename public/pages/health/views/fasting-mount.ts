/**
 * Mounts the fasting area (views/fasting.ts, loaded on demand).
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { healthState } from '../state.ts';
import { vitals } from '../vitals-state.ts';
import { refreshHealthFab } from '../fab.ts';

export function maybeMountFasting(activeRoute: string) {
  if (activeRoute !== '/health/fasting' || !healthState.fastingEnabled) return;
  const root = healthState._container?.querySelector<HTMLElement>('[data-fasting-root]');
  if (!root) return;
  root.dataset.fastingMounted = 'true';
  import('/pages/health/views/fasting.ts').then(({ mountFasting }) => mountFasting(root, {
    userId: vitals.meId,
    onIntent: (intent) => { healthState.fastingIntent = intent; refreshHealthFab(); },
  })).catch((error) => {
    // Die Ueberschrift ist der Satz. `error.message` ist der Text des Browsers
    // oder des Servers, unuebersetzt (#1909) - er gehoert in die Konsole.
    console.error('[Health] fasting mount error:', error);
    root.replaceChildren();
    root.insertAdjacentHTML('beforeend', `<div class="fasting-panel__error" role="alert"><h3>${esc(t('health.fasting.loadError'))}</h3></div>`);
  });
}
