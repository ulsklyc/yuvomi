/**
 * Modul: Category-Manager-Test
 * Zweck: Wie Budget und Notizen den geteilten Kategorien-Verwalter einrichten - an der gezeichneten
 *        Seite: der Menue-Eintrag oeffnet den Dialog, die Seite reicht dem Element ihre Konfiguration,
 *        und was sie bewirkt, steht im Markup und in den Anfragen der ECHTEN Komponente. Dazu, dass
 *        eine Loeschung nach dem Schliessen noch ankommt und dass Tooltip und Einzug in RTL stimmen.
 *        Was die Komponente selbst tut, messen test:managers-browser und test-category-manager-lifecycle.js;
 *        dass ihre Konfiguration jeden Aufrufer erreicht, der Einkauf in test-shopping-page.js.
 * Ausführen: npm run test:category-manager
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { withBudget } from './budget-harness.js';
import { DESKTOP, PHONE, declarations, parseHtml, px, token } from './css-cascade.js';
import { appCss, live, masters, one, within } from './drawn-app.js';
import { matchesComplex } from './fake-dom.js';
import { markupOf } from './lit-markup.js';
import { noteRow, withNotes } from './notes-harness.js';

/** @typedef {Record<string, any>} Config */

// Die Komponente erbt von HTMLElement und meldet sich beim Laden an; beides muss vor der ersten Seite stehen.
/** @type {Map<string, any>} */
const defined = new Map();
const g = /** @type {any} */ (globalThis);
g.HTMLElement = class extends EventTarget { setAttribute() {} removeAttribute() {} };
g.customElements = { define: (/** @type {string} */ name, /** @type {any} */ C) => { defined.set(name, C); }, get: (/** @type {string} */ name) => defined.get(name) };

await import('../public/components/category-manager/index.ts');
const { groupSection, rowMark, unifiedAddForm } = await import('../public/components/category-manager/markup.ts');
const { NOTE_CATEGORY_NAME_MAX_LENGTH } = await import('../public/shared/note-category-name.ts');

/**
 * Zeichnet den zuletzt geoeffneten Dialog und verdrahtet ihn wie das Modal; das Element im Panel
 * nimmt die Konfiguration entgegen.
 * @param {{ doc: any, opened: any[] }} page
 * @returns {Promise<{ element: any, config: Config, close: () => void }>}
 */
async function openManager({ doc, opened }) {
  const dialog = opened.at(-1);
  assert.ok(dialog, 'der Menue-Eintrag oeffnet einen Dialog');
  const panel = doc.createElement('div');
  panel.className = 'modal-panel';
  doc.body.append(panel);
  if (dialog.mount) dialog.mount(panel, { signal: new AbortController().signal });
  else panel.insertAdjacentHTML('beforeend', dialog.content);
  const element = one(panel, 'yuvomi-category-manager');
  /** @type {Config[]} */
  const configs = [];
  Object.assign(element, { configure: (/** @type {Config} */ o) => { configs.push(o); } });
  await dialog.onSave(panel);
  assert.equal(configs.length, 1, 'einmal eingerichtet');
  return { element, config: configs[0], close: () => { dialog.onClose?.(); panel.remove(); } };
}

/** Die echte Komponente mit der Konfiguration einer Seite und diesen Kategorien. @param {Config} config @param {Record<string, unknown>[]} [cats] */
function manager(config, cats = []) {
  const m = new (defined.get('yuvomi-category-manager'))();
  m._renderShell = () => {};
  m._load = async () => {};
  m.configure(config);
  m._cats = cats;
  return m;
}
/** Meldet eine Aenderung wie `_notifyChanged()` der Komponente. @param {any} element @param {object} detail */
const report = (element, detail) => element.dispatchEvent({ type: 'category-manager-changed', bubbles: true, detail });
const wait = () => new Promise((resolve) => { setTimeout(resolve, 30); });

const HAUS = { id: 1, name: 'Haus', scope: 'household' };
const MEINS = { id: 2, name: 'Meins', scope: 'personal' };
const NOTES = { notes: [noteRow({ categories: [HAUS] })], categories: [HAUS, MEINS], canManageHousehold: true };
/** `fn` mit dem Verwalter, den die Notizen geoeffnet haben. @param {(page: any, manager: Awaited<ReturnType<typeof openManager>>) => unknown} fn */
const withNoteManager = (fn) => withNotes(NOTES, async (page) => {
  await page.tap('[data-action="manage-categories"]');
  await fn(page, await openManager(page));
});
/** `fn` mit dem Verwalter, den das Budget geoeffnet hat. @param {(page: any, manager: Awaited<ReturnType<typeof openManager>>) => unknown} fn */
const withBudgetManager = (fn) => withBudget({}, async (page) => {
  for (const tpl of page.container.querySelectorAll('template[data-popover-entries]')) /** @type {any} */ (tpl).replaceWith(/** @type {any} */ (tpl).content);
  await page.tap('#budget-manage-categories');
  await fn(page, await openManager(page));
});

// Der Loeschdialog schliesst das Modal VOR dem DELETE (#1066): das Element haengt nicht mehr im
// Dokument, wenn das Ereignis kommt. Wer sich beim Schliessen abmeldet, verpasst genau die Loeschung.
test('Notizen: eine Loeschung nach dem Schliessen nimmt die Kategorie sofort weg und laedt nach', async () => {
  await withNoteManager(async (page, { element, close }) => {
    assert.equal(page.container.querySelectorAll('.note-card .note-category-badge').length, 1, 'Reichweite: die Karte traegt die Kategorie');
    close();
    const asked = page.asked.length;
    // Kommt das Nachladen nicht durch, zeigt sich allein, was das `detail` des Ereignisses bewirkt.
    Object.defineProperty(page.answers, '/notes/categories', { get() { throw new Error('offline'); } });
    const quiet = console.error;
    console.error = () => {};
    try {
      report(element, { action: 'delete', key: HAUS.id });
      await wait();
    } finally { console.error = quiet; }
    assert.equal(page.container.querySelectorAll('.note-card .note-category-badge').length, 0, 'das detail nennt die geloeschte Kategorie');
    assert.deepEqual(page.asked.slice(asked).sort(), ['/notes', '/notes/categories'], 'und die Seite gleicht mit dem Server ab');
  });
});

test('Notizen: jede andere Aenderung laedt Kategorien und Notizen neu', async () => {
  await withNoteManager(async (page, { element, close }) => {
    close();
    const renamed = { ...HAUS, name: 'Zuhause' };
    Object.assign(page.answers, { '/notes': { data: [noteRow({ categories: [renamed] })] }, '/notes/categories': { data: [renamed, MEINS], meta: { can_manage_household: true } } });
    report(element, {});
    await wait();
    assert.match(one(page.container, '.note-card .note-category-badge').textContent, /Zuhause/);
  });
});

test('Budget: eine Aenderung nach dem Schliessen laedt die Kategorien neu', async () => {
  await withBudgetManager(async (page, { element, close }) => {
    close();
    const asked = page.asked.length;
    report(element, { action: 'delete', key: 'food' });
    await wait();
    assert.ok(page.asked.slice(asked).some((/** @type {string} */ p) => p.startsWith('/budget/meta')), `nichts nachgeladen: ${page.asked.slice(asked)}`);
  });
});

// Ohne den Import bliebe der Dialog beim direkten Aufruf der Seite leer: das Element ist dann nicht
// angemeldet. In diesem Prozess ist es das schon, deshalb je Seite ein eigener.
test('Budget und Notizen melden das Element auch beim direkten Seitenaufruf an', () => {
  for (const page of ['budget', 'notes']) {
    const probe = `
      const names = [];
      globalThis.HTMLElement = class extends EventTarget {};
      globalThis.customElements = { define: (name) => { names.push(name); }, get() {} };
      globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
      await import('./public/pages/${page}/index.ts');
      console.log(JSON.stringify(names));
      process.exit(0);`;
    const out = execFileSync(process.execPath, ['--no-warnings', '--loader', './test/test-browser-loader.mjs', '--input-type=module', '-e', probe],
      { cwd: new URL('../', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.ok(JSON.parse(out).includes('yuvomi-category-manager'), `${page}: der Dialog bliebe leer (${out.trim()})`);
  }
});

test('Notizen: eine gemeinsame Eingabe mit Wahl des Bereichs, erklaert, und je Bereich ein Zeichen', async () => {
  await withNoteManager((_page, { config }) => {
    assert.equal(config.basePath, '/notes/categories');
    const m = manager(config, [HAUS, MEINS]);
    const form = parseHtml(markupOf(unifiedAddForm(m)));
    assert.equal(form.querySelectorAll('input').length, 1, 'genau eine Eingabe');
    assert.deepEqual(form.querySelectorAll('select[name="category-scope"] option').map((o) => o.getAttribute('value')), ['personal', 'household']);
    assert.equal(one(form, '.category-scope-help [role="tooltip"]').textContent.trim(), 'noteCategories.scopeHelp', 'die Wahl ist erklaert');
    // `scope` ist das Feld, nach dem die Zeilen in ihre Gruppe fallen.
    for (const [group, name] of [['personal', 'Meins'], ['household', 'Haus']]) {
      const section = parseHtml(markupOf(groupSection(m, config.groups.find((/** @type {Config} */ x) => x.key === group))));
      assert.deepEqual(section.querySelectorAll('.cat-row__name').map((el) => el.textContent.trim()), [name], group);
      assert.equal(section.querySelectorAll('.cat-add-form').length, 0, `${group}: keine zweite Eingabe je Gruppe`);
    }
    const icon = (/** @type {any} */ cat) => /data-lucide="([^"]+)"/.exec(markupOf(rowMark(m, cat)))?.[1];
    assert.ok(icon(MEINS) && icon(HAUS), 'beide tragen ein Zeichen');
    assert.notEqual(icon(MEINS), icon(HAUS), 'persoenlich und Haushalt sind zu unterscheiden');
  });
});

test('Notizen: Verwalter und Auswahl im Editor nehmen dieselbe Laenge an wie der Server', async () => {
  await withNoteManager((_page, { config }) => {
    const input = one(parseHtml(markupOf(unifiedAddForm(manager(config)))), 'input');
    assert.equal(Number(input.getAttribute('maxlength')), NOTE_CATEGORY_NAME_MAX_LENGTH, 'im Verwalter');
  });
  await withNotes(NOTES, async (page) => {
    await page.tap('#fab-new-note');
    const { panel } = await page.openDialog();
    assert.equal(Number(one(panel, '#note-category-search').getAttribute('maxlength')), NOTE_CATEGORY_NAME_MAX_LENGTH, 'in der Auswahl');
  });
});

test('Budget: Ausgaben und Einnahmen mit Unterkategorien, die Liste in der Sprache der Oberflaeche (#1859)', async () => {
  await withBudgetManager((_page, { config }) => {
    const cats = [{ key: 'food', type: 'expense', label: 'Essen', subcategories: [{ key: 'bakery', label: 'Baecker' }] }, { key: 'pay', type: 'income', label: 'Gehalt', subcategories: [] }];
    const m = manager(config, cats);
    for (const [group, name] of [['expense', 'Essen'], ['income', 'Gehalt']]) {
      const section = parseHtml(markupOf(groupSection(m, config.groups.find((/** @type {Config} */ x) => x.key === group))));
      assert.equal(one(section, '.cat-row__name').textContent.trim(), name);
      assert.equal(section.querySelectorAll('.cat-subadd-form').length, 1, `${group}: Unterkategorien lassen sich anlegen`);
    }
    // Der Verwalter fragt mit der Sprache dieses Browsers, nicht mit der des Haushalts.
    g.__locale = 'fr';
    try { assert.equal(m._listPath(), '/budget/categories?lang=fr'); } finally { delete g.__locale; }
  });
});

test('Tooltip der Bereichswahl und Einzug der Rechte haengen am Zeilenanfang, nicht an links und rechts (RTL)', async () => {
  /** @type {any} */
  let form;
  await withNoteManager((_page, { config }) => { form = parseHtml(markupOf(unifiedAddForm(manager(config)))); });
  const rights = (await masters()).filter((m) => m.page === 'settings-admin-permissions').flatMap((m) => m.root.querySelectorAll('.perm-modgroup__more'));
  assert.ok(rights.length > 0, 'Reichweite: die Abzuege zeigen eine aufgeklappte Zeile');
  const shell = appCss();
  const settings = appCss('settings.css');
  // Die Kaskade rechnet von links nach rechts und nimmt `padding-left` als denselben Wert: den Unterschied
  // nennt nur, welche Eigenschaft die Regeln setzen, die das Element treffen.
  const sides = settings.rules.filter((r) => r.selectors.some((/** @type {string} */ sel) => !sel.includes('::') && matchesComplex(sel, rights[0], live())))
    .flatMap((r) => declarations(r.body).map((d) => d.prop)).filter((prop) => /^(?:padding|margin)/.test(prop));
  assert.ok(sides.includes('padding-inline-start'), 'Reichweite: die Regel des Einzugs trifft');
  assert.deepEqual(sides.filter((prop) => /-(?:left|right)$/.test(prop)), [], 'kein physischer Einzug');
  for (const env of [PHONE, DESKTOP]) {
    const tip = one(form, '.category-scope-help__tooltip');
    const at = (/** @type {string} */ prop) => shell.value(tip, prop, { env: within(shell, env), state: live() });
    assert.equal(at('position'), 'absolute');
    assert.equal(at('inset-inline-end'), '0', 'am Ende der Zeile verankert');
    assert.deepEqual([at('left'), at('right')], [null, null], 'keine feste Seite');
    // Seit R24 (E11) ruecken Widgets und Zusatzrechte gemeinsam in der aufgeklappten Zeile ein.
    for (const more of rights) {
      const inset = (/** @type {string} */ prop) => settings.value(more, prop, { env: within(settings, env), state: live() });
      assert.equal(px(inset('padding-inline-start')), px(token('--space-4')));
    }
  }
});
