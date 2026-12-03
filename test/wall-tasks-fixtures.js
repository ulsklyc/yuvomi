/**
 * Modul: Test-Infrastruktur - die Messungen von test-wall-tasks.js an der Uebersicht.
 * Zweck: Was nur diese Suite an der laufenden Uebersicht misst, auf dem
 *        gemeinsamen Treiber (test/overview-harness/):
 *        - `overviewFetches()` zeichnet sie mit einem gefilterten Layout
 *          (Aufgaben einer Kategorie), an der Wand oder persoenlich, und loest
 *          nach zwei Stunden die Rueckkehr in den Tab aus (der stille Refresh);
 *          geliefert werden die Pfade von /dashboard und /reminders/pending in
 *          ihrer Reihenfolge;
 *        - `bellAndOverview()` faehrt die Glocke der Shell und die Uebersicht
 *          nacheinander (geteilter Abruf);
 *        - `wallNightColours()` rechnet die Nachtfarben der Aufgabenliste aus
 *          (test/css-cascade.js, liest dashboard.css als Stylesheet).
 * WARUM eine eigene Datei: die Suite steht ueber der Zeilengrenze und darf
 *        nicht wachsen; die Treiber sind zu lang, um in ihr zu stehen.
 * Ausfuehren: keine eigene Suite - Helfer von test-wall-tasks.js.
 */
import { mock } from 'node:test';
import { WIDGET_IDS } from '../public/utils/dashboard-widgets.js';
import { elementOf, parseHtml, sheet } from './css-cascade.js';
import { renderOverview, settle, withStage } from './overview-harness/index.js';

const ADMIN_USER = { id: 1, role: 'admin', display_name: 'Anna' };

/**
 * @param {{ wall: boolean }} setup
 * @returns {Promise<string[]>}
 */
export async function overviewFetches({ wall }) {
  const base = new Date('2026-10-08T10:00:00Z').getTime();
  mock.timers.enable({ apis: ['Date'], now: base });
  try {
    const page = await renderOverview({
      user: ADMIN_USER, wall,
      prefs: { dashboard_widgets: WIDGET_IDS.map((id, order) => ({
        id, visible: id === 'tasks', order, size: '1x2', ...(id === 'tasks' ? { options: { categories: ['school'] } } : {}),
      })) },
      dashboard: () => ({ users: [] }),
    });
    try {
      mock.timers.setTime(base + 2 * 3600 * 1000);
      page.fire('visibilitychange');
      for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    } finally {
      page.restore();
    }
    return page.asked.filter((path) => /^\/(dashboard|reminders\/pending)/.test(path));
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
  /** @param {(() => void) | null} [before] */
  const draw = (before = null) => renderOverview({ user: ADMIN_USER, answers: { '/reminders/pending': DUE }, before });
  /** @param {{ asked: string[] }} page */
  const asked = (page) => page.asked.filter((path) => path === '/reminders/pending').length;
  /** Zeichnen, zaehlen, abraeumen. */
  const countDraw = async () => { const page = await draw(); page.restore(); return asked(page); };
  try {
    const first = await draw(() => bell.init());
    const atStart = asked(first);
    bell.refresh();
    await settle();
    const afterRefresh = asked(first);
    first.doc.getElementById('toast-container-polite')?.querySelector('.toast__undo')?.click();
    await settle();
    const dismissed = first.asked.includes('PATCH /reminders/5/dismiss');
    first.restore();
    const afterDismiss = await countDraw();
    const withinWindow = await countDraw();
    // Abmelden zwischen zwei Seiten: die Glocke raeumt ihr Abzeichen in einem Dokument ab.
    const stop = () => withStage({}, () => bell.stop());
    await stop();
    const afterLogout = await countDraw();
    return { atStart, afterRefresh, dismissed, afterDismiss, withinWindow, afterLogout };
  } finally {
    await withStage({}, () => bell.stop());
    forgetPendingReminders();
  }
}

/**
 * Die Farben der Aufgabenliste unter den Gesichtern an der Wand bei Nacht:
 * Markup in der Gestalt, die wall/program.ts zeichnet, unter
 * `[data-wall-night]`, die gewinnende `color` bis zum Farbwert aufgeloest.
 */
export function wallNightColours() {
  const css = sheet('dashboard.css');
  const tree = parseHtml(`<div class="wall" data-wall-night=""><section class="wall__who"><ul class="wall-who__tasks">
    <li class="wall-who__task"><span class="wall-who__task-title">Offen</span></li>
    <li class="wall-who__task wall-who__task--done"><i class="wall-who__task-check"></i><span class="wall-who__task-title">Fertig</span></li>
  </ul><span class="wall-who__count wall-who__count--done"></span></section></div>`);
  return {
    /** @param {string} selector */
    colour: (selector) => css.value(elementOf(tree, selector), 'color') ?? '',
    /** @param {string} value */
    resolve: (value) => css.resolve(value),
  };
}
