/**
 * Loading the page data: the newest load wins, an older one waits for it.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { api } from '/api.js';
import { getLocale } from '/i18n.js';
import { errorSentence } from '/utils/friendly-error.js';
import { showToast } from '/utils/toast-show.js';
import { state, subsState, subsHooks, pageOwner, isCurrentOwner, pendingDeletes } from './state.ts';
import type { PageOwner, Subscription } from './types.ts';

interface LoadOptions {
  refreshRates?: boolean;
}

export function load(options?: LoadOptions) {
  const run = loadOnce(options);
  subsState.latestLoad = run;
  return run;
}

async function loadOnce({ refreshRates = false }: LoadOptions = {}) {
  const params = new URLSearchParams();
  if (state.query) params.set('q', state.query);
  if (state.categoryId) params.set('category_id', state.categoryId);
  if (state.paymentMethodId) params.set('payment_method_id', state.paymentMethodId);
  if (state.status !== 'all') params.set('status', state.status);
  if (refreshRates) params.set('refresh_rates', 'true');

  // Siehe loadTicket: ein ueberholtes Laden uebernimmt nichts, auch keinen
  // Fehler, und meldet das Ergebnis des neuesten (false, wenn das scheitert -
  // dessen Aufrufer sagt es dann).
  const ticket = ++subsState.loadTicket;
  const outdated = () => ticket !== subsState.loadTicket;
  const newest = () => subsState.latestLoad!.then(() => true, () => false);
  let answers;
  try {
    answers = await Promise.all([
      api.get(`/budget/subscriptions?${params}`),
      api.get('/budget/subscriptions/meta'),
      api.get('/budget/subscriptions/settings'),
    ]);
  } catch (err) {
    if (outdated()) return newest();
    throw err;
  }
  if (outdated()) return newest();
  const [list, meta, settings] = answers;
  state.subscriptions = (list.data?.subscriptions || []).filter((entry: Subscription) => !pendingDeletes.has(entry.id));
  state.summary = list.data?.summary || null;
  state.rates = list.data?.rates || null;
  state.meta = meta.data || state.meta;
  state.settings = settings.data || state.settings;
  return true;
}

/**
 * Neu laden und zeichnen - nur, solange die Seite noch dieselbe ist.
 *
 * @returns {Promise<boolean>} ob ein frischer Stand gezeichnet wurde (dann darf
 *   der Aufrufer den Fokus zuruecktragen oder einen Dialog neu aufbauen)
 */
export async function reload(options?: LoadOptions, { motion = false, quiet = false, owner = pageOwner() }: { motion?: boolean; quiet?: boolean; owner?: PageOwner | null } = {}) {
  // Eine Antwort fuer eine andere Instanz laedt nicht: das Laden schriebe den
  // Stand, den die neue Seite gerade zeigt.
  if (!isCurrentOwner(owner)) return false;
  try {
    const applied = await load(options);
    if (!applied || !isCurrentOwner(owner)) return false;
    subsHooks.renderFilters();
    subsHooks.renderContent({ motion });
    return true;
  } catch (err) {
    if (!isCurrentOwner(owner)) return false;
    if (quiet) console.warn('[Subscriptions] reload failed:', err);
    else showToast(errorSentence(err, 'subscriptions.loadError'), 'danger');
    return false;
  }
}

export function sortedSubscriptions(): Subscription[] {
  return [...state.subscriptions].sort((a, b) => {
    if (state.sort === 'cost-desc') return (b.monthly_base ?? -1) - (a.monthly_base ?? -1);
    if (state.sort === 'cost-asc') return (a.monthly_base ?? Infinity) - (b.monthly_base ?? Infinity);
    if (state.sort === 'name') return a.name.localeCompare(b.name, getLocale());
    return a.next_payment_date.localeCompare(b.next_payment_date) || a.name.localeCompare(b.name, getLocale());
  });
}
