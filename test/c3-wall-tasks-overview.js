/**
 * Modul: Test-Infrastruktur - was die Uebersicht abruft, als Programm.
 * Zweck: Treiber fuer test-wall-tasks.js auf der echten Uebersicht
 *        (test/c3-first-steps-overview.js). `overviewFetches()` zeichnet sie mit
 *        einem gefilterten Layout (Aufgaben einer Kategorie), an der Wand oder
 *        persoenlich, und loest nach zwei Stunden die Rueckkehr in den Tab aus
 *        (der stille Refresh); geliefert werden die Pfade von /dashboard und
 *        /reminders/pending in ihrer Reihenfolge. `bellAndOverview()` faehrt die
 *        Glocke der Shell und die Uebersicht nacheinander (geteilter Abruf);
 *        `wallNightColours()` rechnet die Nachtfarben der Aufgabenliste aus.
 * Ausfuehren: keine eigene Suite - Helfer von test-wall-tasks.js.
 */
import { mock } from 'node:test';
import { WIDGET_IDS } from '../public/utils/dashboard-widgets.js';
import { FakeEl, overviewPage } from './c3-first-steps-overview.js';
import { parseHtml, select, stylesheet } from './css-cascade.js';

const ADMIN_USER = { id: 1, role: 'admin', display_name: 'Anna' };

/**
 * @param {{ wall: boolean }} setup
 * @returns {Promise<string[]>}
 */
export async function overviewFetches({ wall }) {
  const base = new Date('2026-10-08T10:00:00Z').getTime();
  mock.timers.enable({ apis: ['Date'], now: base });
  try {
    const page = await overviewPage({
      user: ADMIN_USER, local: [['yuvomi-onboarded', '1']], wall,
      preferences: { dashboard_widgets: WIDGET_IDS.map((id, order) => ({
        id, visible: id === 'tasks', order, size: '1x2', ...(id === 'tasks' ? { options: { categories: ['school'] } } : {}),
      })) },
      dashboard: () => ({ users: [] }),
    });
    try {
      await page.loaded();
      mock.timers.setTime(base + 2 * 3600 * 1000);
      page.fire('visibilitychange');
      for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    } finally {
      page.close();
    }
    return page.requests.filter((path) => /^\/(dashboard|reminders\/pending)/.test(path));
  } finally {
    mock.timers.reset();
  }
}

/** Eine faellige Erinnerung, wie GET /reminders/pending sie liefert. */
const DUE = { data: [{ id: 5, entity_type: 'task', entity_id: 9, entity_title: 'Steuer abgeben', remind_at: '2026-10-08T09:00:00Z' }] };

/**
 * Die Glocke der Shell (public/reminders.js) und die Uebersicht nacheinander:
 * die Glocke startet vor der ersten Zeichnung, fragt nach einer eigenen
 * Aenderung frisch (`refresh`), die Erinnerung wird im Toast weggeklickt, dann
 * wird gezeichnet, im Teilfenster noch einmal, und nach dem Abmelden (`stop`).
 * Geliefert wird je Schritt, wie oft /reminders/pending hinausging.
 */
export async function bellAndOverview() {
  const bell = await import('../public/reminders.js');
  const { forgetPendingReminders } = await import('../public/utils/dashboard-widgets.js');
  forgetPendingReminders();
  const surface = new FakeEl('div');
  /** @param {(() => void) | null} [before] */
  const draw = async (before = null) => {
    const page = await overviewPage({
      user: ADMIN_USER, local: [['yuvomi-onboarded', '1']],
      answers: { '/reminders/pending': DUE }, byId: { 'toast-container-polite': surface }, before,
    });
    await page.loaded();
    page.close();
    return page;
  };
  /** @param {{ requests: string[] }} page */
  const asked = (page) => page.requests.filter((path) => path === '/reminders/pending').length;
  const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 2)); };
  try {
    const first = await draw(() => bell.init());
    const atStart = asked(first);
    bell.refresh();
    await settle();
    const afterRefresh = asked(first);
    surface.querySelector('.toast__undo')?.click();
    await settle();
    const dismissed = first.requests.includes('PATCH /reminders/5/dismiss');
    const afterDismiss = asked(await draw());
    const withinWindow = asked(await draw());
    bell.stop();
    const afterLogout = asked(await draw());
    return { atStart, afterRefresh, dismissed, afterDismiss, withinWindow, afterLogout };
  } finally {
    bell.stop();
    forgetPendingReminders();
  }
}

/**
 * Die Farben der Aufgabenliste unter den Gesichtern an der Wand bei Nacht
 * (test/css-cascade.js): Markup in der Gestalt, die wall/program.ts zeichnet,
 * unter `[data-wall-night]`, die gewinnende `color` bis zum Farbwert aufgeloest.
 */
export function wallNightColours() {
  const sheet = stylesheet('../public/styles/dashboard.css');
  const tree = parseHtml(`<div class="wall" data-wall-night=""><section class="wall__who"><ul class="wall-who__tasks">
    <li class="wall-who__task"><span class="wall-who__task-title">Offen</span></li>
    <li class="wall-who__task wall-who__task--done"><i class="wall-who__task-check"></i><span class="wall-who__task-title">Fertig</span></li>
  </ul><span class="wall-who__count wall-who__count--done"></span></section></div>`);
  return {
    /** @param {string} selector */
    colour: (selector) => sheet.value(select(tree, selector)[0], 'color') ?? '',
    /** @param {string} value */
    resolve: (value) => sheet.resolve(value),
  };
}
