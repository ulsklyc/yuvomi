/**
 * Modul: Kontakte als Programm (Phase 4, Kontakte PR 3).
 * Zweck: Die echte `render()` aus public/pages/contacts/index.ts zeichnet in den
 *        Baum aus test/fake-dom.js (test/contacts-harness.js), mit dem ECHTEN
 *        Baustein utils/master-detail.ts. Gemessen wird, was die Seite tut:
 *        welche Zeile die Spalte fuellt und was ein Neuaufbau der Liste mit
 *        ihr macht, was ein Deep-Link mit einem gemerkten Filter macht, wann die
 *        Chipreihe zum Filterknopf wird, was ein Speichern an den Server schickt
 *        (Namensteile, fremde Kategorie), was der Import als vorhanden erkennt.
 *        Die Regeln aus contacts.css rechnet test/css-cascade.js am gezeichneten
 *        Element aus, nicht an ihrer Schreibweise.
 * Ausfuehren: npm run test:contacts-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withContacts, contactRow, CATEGORIES, settle } from './contacts-harness.js';
import { clearResourceStore, invalidateResourcesForWrite } from '../public/utils/resource-store.ts';
import { stylesheet, elementOf, token, px, DESKTOP } from './css-cascade.js';
import { PlainEvent } from './overview-harness/stage.js';
import { markupOf } from './lit-markup.js';

const CONTACTS_CSS = stylesheet('../public/styles/contacts.css');
const SEARCH_CSS = stylesheet('../public/styles/page-search.css');

/**
 * Das erste Element unter `root`, das `selector` trifft - Pflicht.
 * @param {any} root
 * @param {string} selector
 * @returns {any}
 */
const at = (root, selector) => {
  const el = root.querySelector(selector);
  assert.ok(el, `${selector} steht`);
  return el;
};

/** Die Kontakt-Ids der gezeichneten Zeilen, in Reihenfolge. @param {any} container */
const rowIds = (container) => [...container.querySelectorAll('#contacts-rows [data-md-id]')].map((el) => el.getAttribute('data-md-id'));

/**
 * Tippt in die Kopfsuche und wartet ihre Entprellung ab.
 * @param {any} container
 * @param {string} value
 */
const typeSearch = async (container, value) => {
  const input = at(container, '#contacts-search');
  input.value = value;
  input.dispatchEvent(new PlainEvent('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 260));
  await settle(20);
};

/** Fuenf belegte Kategorien (eine mehr als die Chipreihe traegt). */
const FIVE = ['doctor', 'family', 'school', 'craftsman', 'other'];
const FIVE_CATEGORIES = FIVE.map((key) => ({ key, icon: 'tag', name: key }));
const fiveContacts = (n = 5) => FIVE.slice(0, n).map((category, i) => contactRow({ id: 100 + i, name: `K ${i}`, first_name: 'K', last_name: String(i), category }));

// ── Liste + Detail ──────────────────────────────────────────────────────────

test('Liste + Detail: die Zeile waehlt ueber den Baustein, die Spalte zeigt den Kontakt mit seinem Schluessel', async () => {
  await withContacts({}, async ({ container, sheets, tap, stage }) => {
    const page = at(container, '.contacts-page');
    assert.ok(page.classList.contains('app-page--list-detail'), 'die Wurzel ist der Container der Schwelle');
    const list = at(container, '.contacts-split > #contacts-list');
    assert.ok(list.classList.contains('split-view__list'), 'der Scrollport ist die linke Spalte');
    const pane = at(container, '.contacts-split .split-view__detail');
    assert.equal(pane.getAttribute('aria-label'), 'contacts.detailPaneLabel', 'die Spalte hat einen Namen');
    assert.match(pane.textContent, /contacts\.pickOne(?!Hint)/, 'und einen Leerzustand mit Titel');
    assert.match(pane.textContent, /contacts\.pickOneHint/, 'und Hinweis');
    assert.deepEqual(rowIds(container), ['42', '7', '9'], 'jede Zeile ist fuer den Baustein waehlbar');

    sheets.length = 0;
    await tap('.contact-item[data-id="7"] [data-open]');
    const shown = sheets.at(-1);
    assert.equal(shown?.key, 'contact:7', 'die Leseansicht nennt ihren Eintrag');
    assert.ok(shown?.pane, 'in der Spalte, nicht im Blatt');
    assert.equal(stage.window.location.search, '?open=7', 'die Auswahl steht in der Adresse');
  });
});

test('Name order: list, search and detail show the name the server hands over (#3791)', async () => {
  const contacts = [
    contactRow({ id: 5, name: 'Taro Yamada', display_name: 'Yamada Taro', first_name: 'Taro', last_name: 'Yamada', category: 'family' }),
    contactRow({ id: 6, name: 'Ben Brandt', first_name: 'Ben', last_name: 'Brandt', category: 'family' }),
  ];
  await withContacts({ contacts }, async ({ container, sheets, tap }) => {
    const names = () => [...container.querySelectorAll('#contacts-rows .contact-item__name')].map((el) => el.textContent.trim());
    assert.deepEqual(names(), ['Ben Brandt', 'Yamada Taro'], 'an answer without the field shows the stored name');
    sheets.length = 0;
    await tap('.contact-item[data-id="5"] [data-open]');
    assert.equal(sheets.at(-1)?.title, 'Yamada Taro', 'the detail view carries the same title');
    await typeSearch(container, 'yamada ta');
    assert.deepEqual(names(), ['Yamada Taro'], 'the search finds the name as it reads');
    await typeSearch(container, 'taro ya');
    assert.deepEqual(names(), ['Yamada Taro'], 'and the stored one');
  });
});

test('Liste + Detail: unter der Schwelle oeffnet die Zeile die Leseansicht im Blatt', async () => {
  await withContacts({ split: false }, async ({ sheets, tap }) => {
    sheets.length = 0;
    await tap('.contact-item[data-id="42"] [data-open]');
    assert.equal(sheets.length, 1, 'genau eine Leseansicht');
    assert.equal(sheets[0].key, 'contact:42', 'mit dem Schluessel, den die Spalte beim Befoerdern sucht');
    assert.ok(!sheets[0].pane, 'als Blatt');
  });
});

test('Liste + Detail: jeder Neuaufbau meldet sich beim Baustein - eine weggefilterte Auswahl bleibt nicht stehen', async () => {
  await withContacts({}, async ({ container, sheets, tap, stage }) => {
    await tap('.contact-item[data-id="42"] [data-open]');
    assert.equal(stage.window.location.search, '?open=42');
    sheets.length = 0;
    await typeSearch(container, 'Zander');
    assert.deepEqual(rowIds(container), ['9'], 'die Suche laesst eine Zeile stehen');
    assert.notEqual(stage.window.location.search, '?open=42', 'gefuellte Liste: die verschwundene Auswahl geht');
    assert.ok(!sheets.some((s) => s.key === 'contact:42'), 'rechts steht nicht mehr der weggefilterte Kontakt');

    await tap('.contact-item[data-id="9"] [data-open]');
    assert.equal(stage.window.location.search, '?open=9');
    await typeSearch(container, 'niemand');
    assert.deepEqual(rowIds(container), [], 'keine Treffer');
    assert.equal(stage.window.location.search, '', 'leere Liste: die Auswahl geht auch hier');
  });
});

test('Deep-Link `?open=`: in der Spalte ausgewaehlt, unter der Schwelle die Leseansicht im Blatt', async () => {
  await withContacts({ search: '?open=9' }, ({ sheets, container }) => {
    const shown = sheets.filter((s) => s.key === 'contact:9');
    assert.ok(shown.length > 0 && shown.every((s) => s.pane), 'breit: der Kontakt steht in der Spalte');
    assert.ok(at(container, '.contact-item[data-id="9"]').closest('[data-md-id]'), 'seine Zeile steht');
  });
  await withContacts({ search: '?open=9', split: false }, ({ sheets }) => {
    assert.deepEqual(sheets.map((s) => [s.key, Boolean(s.pane)]), [['contact:9', false]], 'schmal: genau ein Blatt mit dem Kontakt');
  });
});

test('Deep-Link gegen gemerkten Filter: ein benanntes Ziel schlaegt Suche und Kategorie, schon im Suchfeld', async () => {
  const remembered = { searchQuery: 'Weber', activeCategory: 'doctor' };
  await withContacts({ search: '?open=9', preset: remembered }, ({ container, state }) => {
    assert.equal(at(container, '#contacts-search').value, '', 'das Feld zeigt keinen Begriff, nach dem nicht gefiltert wird');
    assert.equal(state.activeCategory, null);
    assert.deepEqual(rowIds(container), ['42', '7', '9'], 'die Liste zeigt das Ziel');
  });
  await withContacts({ preset: remembered }, ({ container }) => {
    assert.equal(at(container, '#contacts-search').value, 'Weber', 'ohne Ziel bleibt der gemerkte Filter');
    assert.deepEqual(rowIds(container), ['42']);
  });
});

test('Die Kopfsuche bleibt in der Listenbahn: Shell-Breite <= schmalste Bahn, Kontakte geben ihr keine eigene', async () => {
  await withContacts({}, ({ container }) => {
    const search = at(container, 'label.page-search');
    assert.ok(search.classList.contains('contacts-toolbar__search'));
    const width = px(SEARCH_CSS.value(search, '--page-search-width', { env: DESKTOP }));
    const lane = px(token('--layout-list-min')) - 2 * 32;
    assert.ok(width > 0 && width <= lane, `Kopfsuche ${width}px, schmalste Listenbahn ${lane}px`);
    for (const prop of ['width', 'max-width', 'inline-size', 'flex-basis']) {
      assert.ok(!CONTACTS_CSS.value(search, prop, { env: DESKTOP }), `contacts.css gibt der Kopfsuche kein ${prop}`);
    }
  });
});

// ── Chipreihe ──────────────────────────────────────────────────────────────

test('Chipreihe: die Gruppe heisst nach ihrer Frage, scrollt mit Fade, und das Rad bewegt sie', async () => {
  await withContacts({}, ({ container, faded }) => {
    const bar = at(container, '#contacts-filters');
    assert.equal(bar.getAttribute('role'), 'group');
    assert.equal(bar.getAttribute('aria-label'), 'contacts.categoryLabel', 'nicht „Alle", der Name des ersten Chips');
    assert.ok(faded.includes(bar), 'Fade an der Kante');
    assert.ok(!['wrap', 'wrap-reverse'].includes(String(CONTACTS_CSS.value(bar, 'flex-wrap', { env: DESKTOP }))), 'am Desktop bricht die Reihe nicht um');
    assert.notEqual(CONTACTS_CSS.value(bar, 'overflow-x', { env: DESKTOP }), 'visible');
    Object.defineProperty(bar, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(bar, 'clientWidth', { value: 400, configurable: true });
    const wheel = Object.assign(new PlainEvent('wheel', { cancelable: true }), { deltaX: 0, deltaY: 100, ctrlKey: false });
    bar.dispatchEvent(wheel);
    assert.equal(bar.scrollLeft, 100, 'das senkrechte Rad bewegt die Reihe');
    assert.equal(/** @type {any} */ (wheel).defaultPrevented, true, 'die Seite scrollt dabei nicht');
  });
});

test('Chipreihe: sie haelt ihren Platz, bis die Kontakte da sind - dann faellt eine leere Reihe weg', async () => {
  /** @param {any} el */
  const empty = (el) => ({ state: (/** @type {any} */ node, /** @type {string} */ name) => name === 'empty' && node === el && el.children.length === 0 });
  await withContacts({ hold: true }, async ({ container, load }) => {
    const bar = at(container, '#contacts-filters');
    assert.ok(bar.hasAttribute('data-pending'), 'die Marke steht im ersten Bild');
    assert.notEqual(CONTACTS_CSS.value(bar, 'display', { env: DESKTOP, ...empty(bar) }), 'none', 'leer heisst waehrend des Ladens nicht weg');
    await load();
    assert.ok(!bar.hasAttribute('data-pending'), 'sie faellt mit dem ersten Zeichnen');
    assert.ok(bar.querySelector('[data-cat]'), 'zwei belegte Kategorien: Chips');
  });
  await withContacts({ contacts: [contactRow()] }, ({ container }) => {
    const bar = at(container, '#contacts-filters');
    assert.equal(bar.children.length, 0, 'eine Kategorie: nichts zu filtern');
    assert.equal(CONTACTS_CSS.value(bar, 'display', { env: DESKTOP, ...empty(bar) }), 'none', 'dann faellt die leere Reihe weg');
  });
});

test('Chipreihe: bis vier Kategorien Chips, ab fuenf ein Filterknopf mit Blatt', async () => {
  await withContacts({ categories: FIVE_CATEGORIES, contacts: fiveContacts(4) }, ({ container }) => {
    assert.equal(container.querySelectorAll('#contacts-filters [data-cat]').length, 5, 'Alle und vier Chips');
    assert.equal(container.querySelector('#contacts-category-filter'), null);
  });
  await withContacts({ categories: FIVE_CATEGORIES, contacts: fiveContacts(5), width: 390 }, async ({ container, doc, tap }) => {
    assert.equal(container.querySelectorAll('#contacts-filters [data-cat]').length, 0, 'keine Chips mehr');
    const button = at(container, '#contacts-filters #contacts-category-filter');
    assert.ok(button.querySelector('.page-filter-btn__label'), 'der Knopf traegt sein Wort');
    assert.ok(at(button, '.page-filter-btn__count').hasAttribute('hidden'), 'ohne Wahl kein Zaehler');
    await tap('#contacts-category-filter');
    const chips = [...doc.querySelectorAll('#shared-modal-overlay .filter-chip[data-filter="contacts-category"]')];
    assert.deepEqual(chips.map((c) => c.getAttribute('data-value')), ['', ...FIVE], 'die Kategorien als Chips im Blatt');
    await tap('#shared-modal-overlay .filter-chip[data-value="school"]');
    assert.deepEqual(rowIds(container), ['102'], 'die Wahl filtert die Liste');
    assert.equal(at(container, '#contacts-category-filter .page-filter-btn__count').textContent.trim(), '1', 'der Knopf zaehlt den aktiven Filter');
  });
});

test('Chipreihe: schneidet sie, wird sie zum Filterknopf', async () => {
  await withContacts({ hold: true }, async ({ container, load }) => {
    const bar = at(container, '#contacts-filters');
    Object.defineProperty(bar, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(bar, 'clientWidth', { value: 300, configurable: true });
    await load();
    assert.ok(container.querySelector('#contacts-category-filter'), 'die gemessene Enge macht den Knopf');
    assert.equal(container.querySelectorAll('#contacts-filters [data-cat]').length, 0);
  });
});

// ── Auswahlmodus ───────────────────────────────────────────────────────────

test('Auswahlmodus: das Menue tritt ab und bekommt beim Verlassen den Fokus - erst ohne Klasse', async () => {
  await withContacts({}, async ({ container, doc, tap }) => {
    await tap('#contacts-tools-menu [data-action="select-mode"]');
    const page = at(container, '.contacts-page');
    assert.ok(page.classList.contains('is-selecting'));
    const tools = at(container, '.contacts-toolbar .page-tools-btn');
    assert.equal(CONTACTS_CSS.value(tools, 'display', { env: DESKTOP }), 'none', 'das Menue weicht');
    const cancel = at(container, '#contacts-select-cancel');
    cancel.focus();
    /** @type {boolean[]} */
    const selectingAtFocus = [];
    const focus = tools.focus.bind(tools);
    tools.focus = () => { selectingAtFocus.push(page.classList.contains('is-selecting')); focus(); };
    await tap('#contacts-select-cancel');
    assert.deepEqual(selectingAtFocus, [false], 'erst die Klasse, dann der Fokus - ein ausgeblendeter Knopf nimmt keinen');
    assert.equal(doc.activeElement, tools);
  });
});

test('Auswahlmodus: Loeschen nennt die Zahl, sieht anders aus als sein Nachbar und fragt vorher', async () => {
  await withContacts({ width: 390, split: false }, async ({ doc, tap, asked }) => {
    doc.body.insertAdjacentHTML('beforeend', '<div id="bulk-pill-layer"></div>');
    await tap('#contacts-tools-menu [data-action="select-mode"]');
    await tap('.select-circle:not([disabled])');
    const layer = at(doc.body, '#bulk-pill-layer');
    const remove = at(layer, '.list-bulkbar__action--danger');
    assert.equal(at(remove, '.list-bulkbar__action-count').textContent, '1');
    remove.click();
    assert.ok(at(layer, '.list-bulkbar').classList.contains('list-bulkbar--confirming'));
    assert.equal(at(layer, '.list-bulkbar__subject').textContent, 'contacts.bulkDeleteConfirm{"count":1}');
    assert.deepEqual(asked.filter((/** @type {string} */ path) => path.startsWith('DELETE')), [], 'geloescht ist noch nichts');
  });
});

test('Loeschen: der Kontakt eines Ehemaligen bietet es ueberall an, der eines aktiven Mitglieds nirgends (#3402)', async () => {
  const contacts = [
    contactRow({ id: 1, name: 'Aktiv', category: 'family', family_user_id: 11, family_active: 1 }),
    contactRow({ id: 2, name: 'Ehemalig', category: 'family', family_user_id: 12, family_active: 0 }),
    contactRow({ id: 3, name: 'Ohne Angabe', category: 'family', family_user_id: 13, family_active: undefined }),
    contactRow({ id: 4, name: 'Ohne Konto', category: 'family' }),
  ];
  const deletable = ['2', '4'];
  await withContacts({ contacts }, async ({ container, sheets, tap }) => {
    const { buildContactForm } = await import('../public/pages/contacts/dialogs/contact-form.ts');
    for (const c of contacts) {
      const may = deletable.includes(String(c.id));
      const row = at(container, `.contact-item[data-id="${c.id}"]`);
      assert.equal(Boolean(row.querySelector('[data-action="delete"]')), may, `Zeilenmenue: ${c.name}`);
      // Die erste Zeile kann schon ausgewaehlt sein, darum ueber den Schluessel.
      await tap(`.contact-item[data-id="${c.id}"] [data-open]`);
      const shown = sheets.findLast((s) => s.key === `contact:${c.id}`);
      const actions = /** @type {{ id: string }[]} */ (shown?.actions ?? []);
      assert.ok(actions.length > 0, 'die Leseansicht hat Aktionen');
      assert.equal(actions.some((a) => a.id === 'contact-detail-delete'), may, `Leseansicht: ${c.name}`);
      const form = markupOf(buildContactForm({ mode: 'edit', contact: /** @type {any} */ (c) }).content);
      assert.equal(form.includes('id="cm-delete"'), may, `Formular: ${c.name}`);
    }
    await tap('#contacts-tools-menu [data-action="select-mode"]');
    const free = [...container.querySelectorAll('[data-select]')].filter((b) => !b.hasAttribute('disabled'));
    assert.deepEqual(free.map((b) => b.getAttribute('data-select')).sort(), deletable, 'waehlbar');
    await tap('.selection-pane__action');
    const on = [...container.querySelectorAll('.select-circle--on')].map((b) => b.getAttribute('data-select')).sort();
    assert.deepEqual(on, deletable, 'Alle auswaehlen');
  });
});

// ── Kontakt-Dialog ─────────────────────────────────────────────────────────

test('Kontakt anlegen ohne Namen: die Meldung steht am Vornamen, nichts geht an den Server', async () => {
  await withContacts({}, async ({ asked, fieldErrors, toasts, tap, openDialog }) => {
    await tap('#fab-new-contact');
    const { panel } = await openDialog();
    at(panel, '#cm-save').click();
    await settle(20);
    assert.equal(fieldErrors.length, 1);
    assert.equal(fieldErrors[0][0], at(panel, '#cm-first-name'), 'am Feld');
    assert.equal(fieldErrors[0][1], 'contacts.nameRequiredHint');
    assert.deepEqual(toasts, [], 'kein Toast');
    assert.ok(!asked.some((a) => a.startsWith('POST')), 'nichts gespeichert');
  });
});

test('Kontakt-Dialog: Abbrechen ist der Rueckweg der Leseansicht, Weitere Angaben nennen ihren Inhalt', async () => {
  await withContacts({}, async ({ contacts, openDialog }) => {
    await contacts.openContactModal({ mode: 'edit', contact: contactRow() });
    const { panel } = await openDialog();
    assert.equal(at(panel, '#cm-cancel').getAttribute('data-action'), 'close-modal', 'daran erkennt die Detailansicht das Abbrechen');
    assert.match(panel.textContent, /contacts\.addressLabel, contacts\.birthdayLabel, contacts\.notesLabel/);
  });
});

test('Kontakt-Dialog: "+ Telefonnummer" ist eine leise Zeilenaktion, "Jahr unbekannt" ein Schalter', async () => {
  await withContacts({}, async ({ contacts, openDialog }) => {
    await contacts.openContactModal({ mode: 'edit', contact: contactRow() });
    const { panel } = await openDialog();
    const add = at(panel, '[data-mv-group="phone"] [data-mv-add]');
    assert.ok(['btn', 'btn--ghost', 'btn--sm', 'contact-mv-add'].every((c) => add.classList.contains(c)), 'ein leiser Knopf');
    assert.equal(CONTACTS_CSS.value(add, 'align-self', { env: DESKTOP }), 'flex-start', 'an der Feldkante');
    at(panel, '#cm-birthday');
    const year = at(panel, '#cm-birthday-year-unknown');
    assert.equal(year.getAttribute('type'), 'checkbox');
    assert.equal(year.getAttribute('role'), 'switch');
  });
});

test('Kontakt-Dialog: Label und Wert stehen dicht, schmal steht das Labelfeld unter dem Wert', async () => {
  await withContacts({}, async ({ contacts, openDialog }) => {
    await contacts.openContactModal({ mode: 'edit', contact: contactRow() });
    const { panel } = await openDialog();
    const list = at(panel, '[data-mv-group="phone"] [data-mv-list]');
    assert.ok(list.classList.contains('contact-mv-list'));
    assert.equal(CONTACTS_CSS.value(list, 'container-name', { env: DESKTOP }), 'contact-mv');
    const label = at(list, '.contact-mv-row > .contact-mv-row__label');
    const narrow = { ...DESKTOP, containers: { 'contact-mv': 400 } };
    const wide = { ...DESKTOP, containers: { 'contact-mv': 500 } };
    assert.equal(CONTACTS_CSS.value(label, 'grid-row-start', { env: narrow }), '2', 'schmal: eigene Zeile');
    assert.notEqual(CONTACTS_CSS.value(label, 'grid-row-start', { env: wide }), '2', 'breit: neben dem Wert');

    const phone = /** @type {any} */ (contacts.renderContactDetail(contactRow()).find((/** @type {any} */ r) => r.icon === 'phone'));
    const link = elementOf(phone.node, '.contact-detail__value:first-child > .contact-detail__link');
    // 1em = die Schrift des Links (16px): (Zeilenhoehe - 44px-Ziel) / 2, ein negativer Rand.
    const pull = px(String(CONTACTS_CSS.value(link, 'margin-block-start', { env: DESKTOP })).replace(/\b1em\b/, '16px'));
    assert.ok(pull < 0, `der erste Wert zieht den Ueberstand seines Ziels zurueck (${pull}px)`);
  });
});

test('Kontakt-Dialog: eine fremde Kategorie steht als Option da und geht unveraendert nicht mit', async () => {
  const fremd = contactRow({ id: 5, name: 'Fremd Kategorie', category: 'legacy-import' });
  await withContacts({ contacts: [contactRow(), fremd] }, async ({ contacts, openDialog, bodies }) => {
    await contacts.openContactModal({ mode: 'edit', contact: fremd });
    let { panel } = await openDialog();
    const select = at(panel, '#cm-category');
    assert.equal(select.value, 'legacy-import', 'das Select faellt nicht auf die erste Option');
    at(panel, '#cm-save').click();
    await settle(20);
    assert.ok(bodies.length === 1 && !('category' in bodies[0]), 'unveraendert nicht mitgeschickt (sonst 400)');

    await contacts.openContactModal({ mode: 'edit', contact: fremd });
    ({ panel } = await openDialog());
    at(panel, '#cm-category').value = 'doctor';
    at(panel, '#cm-save').click();
    await settle(20);
    assert.equal(bodies.at(-1)?.category, 'doctor', 'eine echte Wahl geht mit');
  });
});

test('Kontakt-Dialog: Namensteile gehen nur mit, wenn es sie gab oder jemand sie angefasst hat', async () => {
  const alt = contactRow({ id: 5, name: 'Altbestand Person', first_name: null, last_name: null });
  await withContacts({ contacts: [contactRow(), alt] }, async ({ contacts, openDialog, bodies }) => {
    await contacts.openContactModal({ mode: 'edit', contact: alt });
    let { panel } = await openDialog();
    at(panel, '#cm-save').click();
    await settle(20);
    assert.ok(!('firstName' in (bodies.at(-1) ?? {})), 'geratene Struktur wird nicht gespeichert');
    assert.equal(bodies.at(-1)?.name, 'Altbestand Person', 'der Anzeigename bleibt');

    await contacts.openContactModal({ mode: 'edit', contact: alt });
    ({ panel } = await openDialog());
    const first = at(panel, '#cm-first-name');
    first.value = 'Alt';
    first.dispatchEvent(new PlainEvent('input', { bubbles: true }));
    at(panel, '#cm-save').click();
    await settle(20);
    assert.equal(bodies.at(-1)?.firstName, 'Alt', 'angefasst: die Teile gehen mit');

    await contacts.openContactModal({ mode: 'edit', contact: contactRow() });
    ({ panel } = await openDialog());
    at(panel, '#cm-save').click();
    await settle(20);
    assert.equal(bodies.at(-1)?.firstName, 'Anna', 'gespeicherte Struktur geht immer mit');
  });
});

test('Kontakt-Dialog: das Einzelfeld nimmt die erste E-Mail, die es fasst (#3804)', async () => {
  const long = `${'a'.repeat(210)}@example.com`;
  const mail = (/** @type {string} */ value) => ({ label: 'home', value });
  for (const { emails, email, primary } of [
    { emails: [long, 'anna@example.com'], email: 'anna@example.com', primary: [false, true] },
    { emails: [long, `b${long}`], email: null, primary: [true, false] },
    { emails: ['anna@example.com', 'weber@example.com'], email: 'anna@example.com', primary: [true, false] },
  ]) {
    const contact = contactRow({ emails: emails.map(mail) });
    await withContacts({ answers: { [`/contacts/${contact.id}`]: { data: contact } } }, async ({ contacts, openDialog, bodies }) => {
      await contacts.openContactModal({ mode: 'edit', contact });
      const { panel } = await openDialog();
      at(panel, '#cm-save').click();
      await settle(20);
      const body = /** @type {any} */ (bodies.at(-1));
      assert.equal(body.email, email);
      assert.deepEqual(body.emails.map((/** @type {any} */ e) => e.value), emails, 'die Liste geht ganz mit');
      assert.deepEqual(body.emails.map((/** @type {any} */ e) => e.isPrimary), primary);
    });
  }
});

// ── Laden, Sortierung, Import ──────────────────────────────────────────────

test('Nach dem Laden sortiert die Seite nach Kategorie und Locale, nicht nach der Server-Reihenfolge', async () => {
  const unsorted = [
    contactRow({ id: 1, name: 'Carla Zander', first_name: 'Carla', last_name: 'Zander', category: 'family' }),
    contactRow({ id: 2, name: 'Emre Öztürk', first_name: 'Emre', last_name: 'Öztürk', category: 'family' }),
    contactRow({ id: 3, name: 'Olaf Oberle', first_name: 'Olaf', last_name: 'Oberle', category: 'family' }),
    contactRow({ id: 4, name: 'Dr. Anna Weber', category: 'doctor' }),
  ];
  await withContacts({ contacts: unsorted }, ({ container, state }) => {
    assert.deepEqual(rowIds(container), ['4', '3', '2', '1'], 'Arzt vor Familie, Oberle vor Öztürk vor Zander');
    assert.deepEqual(state.contacts.map((/** @type {any} */ c) => c.id), [4, 3, 2, 1], 'der Zustand selbst ist sortiert (kein Springen nach dem ersten Bearbeiten)');
  });
});

test('vCard-Import: ein umformatierter vorhandener Name steht abgewaehlt, eine fremde Firma nicht', async () => {
  const known = [
    contactRow({ id: 1, name: 'John Doe', first_name: 'John', last_name: 'Doe', category: 'other' }),
    contactRow({ id: 2, name: 'Mustermann Erika', first_name: null, last_name: null, category: 'other' }),
    contactRow({ id: 3, name: 'AutoHaus König', first_name: null, last_name: null, category: 'other' }),
  ];
  await withContacts({ contacts: known, categories: CATEGORIES }, ({ contacts }) => {
    /** @param {{ name: string, firstName?: string, lastName?: string }} c */
    const exists = (c) => /vcard-import-row--exists/.test(markupOf(contacts.importSelectionRowMarkup(c, 0)));
    assert.equal(exists({ name: 'Doe, John' }), true, '"Doe, John" ist "John Doe"');
    assert.equal(exists({ name: 'Erika Mustermann', firstName: 'Erika', lastName: 'Mustermann' }), true, 'Vor- und Nachname gegen einen Anzeigenamen in anderer Reihenfolge');
    assert.equal(exists({ name: 'Malerbetrieb Bunt' }), false, 'eine andere Firma ist keine Dublette');
  });
});

test('vCard-Import: ohne Wahl ist der Knopf bedienbar und sagt am Dialog, was fehlt', async () => {
  await withContacts({}, async ({ contacts, openDialog, asked }) => {
    contacts.openImportSelectionModal([{ name: 'Bea Meier' }], 0);
    const { panel } = await openDialog();
    at(panel, '#vcard-import-toggle').click();
    await settle(10);
    const submit = at(panel, '#vcard-import-submit');
    assert.equal(submit.disabled, false, 'nie gesperrt');
    submit.click();
    await settle(10);
    const reason = at(panel, '[data-import-reason]');
    assert.equal(reason.hidden, false);
    assert.equal(reason.textContent, 'birthdays.importNothingSelected');
    assert.ok(!asked.some((a) => a.startsWith('POST')), 'nichts angelegt');
  });
});

// ── Shared resource store (#1806 Stage 1) ──────────────────────────────────

test('Wiederbesuch: Kategorien, Meta und Region kommen sofort aus dem Cache und frischen still nach', async () => {
  clearResourceStore();
  try {
    // Erster Besuch fuellt den gemeinsamen Speicher.
    await withContacts({
      keepResourceStore: true,
      categories: [
        { key: 'doctor', icon: 'stethoscope', name: 'Arzt' },
        { key: 'family', icon: 'heart', name: 'Familie' },
      ],
      answers: {
        '/contacts/meta': { data: { categoryColors: ['teal'] } },
        '/preferences': { data: { region: 'DE' } },
      },
    }, ({ state }) => {
      assert.deepEqual(state.categories.map((/** @type {any} */ c) => c.key), ['doctor', 'family']);
      assert.deepEqual(state.categoryColors, ['teal']);
      assert.equal(state.defaultCountry, 'DE');
    });

    // Zweiter Besuch: Hintergrund-Antworten warten noch, der Stand steht sofort.
    /** @type {() => void} */
    let releaseCats = () => {};
    /** @type {() => void} */
    let releasePrefs = () => {};
    const catsGate = new Promise((resolve) => { releaseCats = () => resolve(undefined); });
    const prefsGate = new Promise((resolve) => { releasePrefs = () => resolve(undefined); });

    await withContacts({
      keepResourceStore: true,
      preset: { activeCategory: 'family' },
      answers: {
        '/contacts/categories': async () => {
          await catsGate;
          return { data: [{ key: 'doctor', icon: 'stethoscope', name: 'Arzt' }, { key: 'school', icon: 'book', name: 'Schule' }] };
        },
        '/contacts/meta': { data: { categoryColors: ['rose'] } },
        '/preferences': async () => {
          await prefsGate;
          return { data: { region: 'AT' } };
        },
      },
    }, async ({ state, asked }) => {
      // Sofort aus dem Cache (noch bevor catsGate/prefsGate aufloesen):
      assert.deepEqual(state.categories.map((/** @type {any} */ c) => c.key), ['doctor', 'family']);
      assert.equal(state.activeCategory, 'family');
      assert.equal(state.defaultCountry, 'DE');
      assert.ok(asked.includes('/contacts/categories'), 'Hintergrund-Refresh fuer Kategorien gestartet');
      assert.ok(asked.includes('/preferences'), 'Hintergrund-Refresh fuer Praeferenzen gestartet');

      // Hintergrund-Antworten treffen ein: Kategorien, aktiver Filter und Region ziehen still nach.
      releaseCats();
      releasePrefs();
      await settle(40);
      assert.deepEqual(state.categories.map((/** @type {any} */ c) => c.key), ['doctor', 'school']);
      assert.equal(state.activeCategory, null, 'entfernte aktive Kategorie wird geraeumt');
      assert.deepEqual(state.categoryColors, ['rose']);
      assert.equal(state.defaultCountry, 'AT');
    });

    // Nach Abmelden/Kontowechsel startet der naechste Besuch wieder kalt.
    clearResourceStore();
    await withContacts({
      categories: [{ key: 'other', icon: 'tag', name: 'Sonstiges' }],
      answers: {
        '/contacts/meta': { data: { categoryColors: [] } },
        '/preferences': { data: { region: 'CH' } },
      },
    }, ({ state }) => {
      assert.deepEqual(state.categories.map((/** @type {any} */ c) => c.key), ['other']);
      assert.deepEqual(state.categoryColors, []);
      assert.equal(state.defaultCountry, 'CH');
    });
  } finally {
    clearResourceStore();
  }
});
test('a new category icon is drawn on the chips without a reload (#1991)', async () => {
  const categories = CATEGORIES.map((c) => ({ ...c }));
  await withContacts({ categories }, async ({ container }) => {
    const { state } = await import('../public/pages/contacts/state.ts');
    const { renderCategoryFilters } = await import('../public/pages/contacts/views/filters.ts');
    const chip = () => at(container, '#contacts-filters [data-cat="doctor"]').innerHTML;
    assert.match(chip(), /stethoscope/);
    state.categories = categories.map((c) => (c.key === 'doctor' ? { ...c, icon: 'bike' } : c));
    renderCategoryFilters();
    assert.match(chip(), /bike/);
  });
});

test('the contact in the pane draws the new category icon once the manager reports a change (#1991)', async () => {
  const answers = { '/contacts/categories': { data: CATEGORIES.map((c) => (c.key === 'doctor' ? { ...c, icon: 'bike' } : c)) } };
  await withContacts({ answers }, async ({ opened, sheets, tap }) => {
    await tap('.contact-item[data-id="42"] [data-open]');
    const { openContactCategoryManager } = await import('../public/pages/contacts/dialogs/category-manager.ts');
    openContactCategoryManager();
    /** @type {() => Promise<void>} */
    let changed = async () => {};
    const manager = { addEventListener: (/** @type {string} */ _n, /** @type {() => Promise<void>} */ fn) => { changed = fn; }, configure: () => {} };
    opened.at(-1).onSave({ querySelector: () => manager });
    const before = sheets.length;
    await changed();
    await settle(20);
    assert.equal(sheets.length, before + 1, 'the pane is drawn again');
    assert.equal(sheets.at(-1).sections.flatMap((/** @type {any} */ s) => s?.rows ?? [s]).find((/** @type {any} */ row) => row?.label === 'contacts.categoryLabel')?.icon, 'bike');
  });
});

test('the filter sheet chips carry each category icon (#1991)', async () => {
  await withContacts({ contacts: fiveContacts(), categories: FIVE_CATEGORIES.map((c) => ({ ...c, icon: c.key === 'school' ? 'bike' : 'tag' })) }, async ({ opened, tap }) => {
    await tap('#contacts-category-filter');
    assert.match(opened.at(-1).content, /data-lucide="bike"/);
  });
});

test('"/" springt in die Suche, nicht waehrend des Tippens und nicht mehr nach dem Verlassen der Seite', async () => {
  await withContacts({}, async ({ container, doc }) => {
    const search = at(container, '#contacts-search');
    const press = (/** @type {any} */ target) => {
      const e = /** @type {any} */ (Object.assign(new PlainEvent('keydown', { bubbles: true }), { key: '/' }));
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    assert.equal(press(at(container, '#contacts-list')), true);
    assert.equal(doc.activeElement, search);
    assert.equal(press(search), false, 'im Feld ist "/" ein Zeichen');
    doc.activeElement?.blur?.();
    container.remove();
    assert.equal(press(doc.body), false, 'die Seite ist weg, der Lauscher auch');
  });
});

test('die Trefferzahl einer Suche wird angesagt', async () => {
  await withContacts({}, async ({ container }) => {
    const status = at(container, '#contacts-status');
    assert.deepEqual([status.getAttribute('role'), status.getAttribute('aria-live')], ['status', 'polite']);
    const before = status.textContent;
    await typeSearch(container, 'zzz-niemand');
    assert.notEqual(status.textContent, before);
    assert.equal(rowIds(container).length, 0);
  });
});

test('Auswahlmodus: er ist aus, bis ihn jemand waehlt, und Loeschen hat einen Rueckweg', async () => {
  const contacts = [contactRow({ id: 42 }), contactRow({ id: 7, name: 'Mitglied', family_user_id: 3, family_active: 1 })];
  await withContacts({ contacts }, async ({ container, tap, state, asked }) => {
    const cancel = at(container, '#contacts-select-cancel');
    assert.equal(cancel.hidden, true);
    assert.equal(container.querySelector('[data-select]'), null, 'keine Haken in Ruhe');
    await tap('#contacts-tools-menu [data-action="select-mode"]');
    assert.equal(cancel.hidden, false);
    assert.equal(at(container, '[data-select="7"]').hasAttribute('disabled'), true, 'ein aktives Mitglied ist nicht waehlbar');
    await tap('[data-select="42"]');
    assert.deepEqual([...state.selected], [42]);
    const { deleteSelected } = await import('../public/pages/contacts/select-mode.ts');
    await deleteSelected();
    assert.deepEqual(rowIds(container), ['7'], 'sofort weg');
    assert.ok(!asked.some((/** @type {string} */ a) => a.startsWith('DELETE')), 'am Server bis zum Ende der Frist nichts');
    assert.equal(cancel.hidden, true, 'und der Modus ist zu Ende');
  });
});

// --------------------------------------------------------
// Leseansicht eines Kontakts
// --------------------------------------------------------

/** Der volle Kontakt, wie nur GET /contacts/:id ihn liefert: mehrere Werte und die Felder aus CardDAV. */
const FULL = {
  phones: [{ value: '+49 231 1', label: 'work' }, { value: '+49 171 2', label: 'other' }],
  emails: [{ value: 'a@example.org', label: '' }, { value: 'b@example.org', label: 'home' }],
  addresses: [{ street: 'Markt 1', postalCode: '44135', city: 'Dortmund', label: 'home' }, { street: 'Weg 2', city: 'Hagen' }],
  organization: 'Praxis', job_title: 'Aerztin', nickname: 'Anni', website: 'https://weber.example',
};
/** @param {any[]} sections @param {string} icon */
const linksOf = (sections, icon) => [...(sections.find((row) => row?.icon === icon)?.node?.querySelectorAll('.contact-detail__value') ?? [])]
  .map((line) => ({ text: line.firstChild.textContent, href: line.firstChild.href, sub: line.querySelector('.contact-detail__sub')?.textContent }));

test('Leseansicht: sie steht sofort mit dem Einzelwert, dann mit allen Nummern, Mails und Adressen; das Formular wartet', async () => {
  const row = contactRow({ address: 'Markt 1' });
  /** @type {() => void} */
  let arrive = () => {};
  const answer = new Promise((resolve) => { arrive = () => resolve({ data: { ...row, ...FULL } }); });
  await withContacts({ split: false, contacts: [row], answers: { '/contacts/42': () => answer } }, async ({ sheets, updates, opened, tap, doc }) => {
    await tap('.contact-item[data-id="42"] [data-open]');
    const view = sheets.at(-1);
    assert.deepEqual([linksOf(view.sections, 'phone').length, linksOf(view.sections, 'mail').length, linksOf(view.sections, 'map-pin').length], [1, 1, 1],
      'was die Liste traegt, steht vor der Antwort');
    assert.equal(opened.length, 0, 'Antippen liest, es bearbeitet nicht');
    let ready = false;
    view.edit.ready.then(() => { ready = true; });
    await settle(20);
    assert.equal(ready, false, 'ein Formular vor der Antwort schriebe genau eine Nummer zurueck');
    arrive();
    await view.edit.ready;
    const rows = updates.at(-1) ?? [];
    assert.deepEqual(linksOf(rows, 'phone'), [
      { text: '+49 231 1', href: 'tel:+49 231 1', sub: 'work' }, { text: '+49 171 2', href: 'tel:+49 171 2', sub: undefined }]);
    assert.deepEqual(linksOf(rows, 'mail').map((l) => l.href), ['mailto:a@example.org', 'mailto:b@example.org']);
    assert.deepEqual(linksOf(rows, 'map-pin').map((l) => l.text), ['Markt 1, 44135 Dortmund', 'Weg 2, Hagen']);
    const value = (/** @type {string} */ icon) => rows.find((r) => r?.icon === icon)?.value;
    assert.deepEqual([value('quote'), value('building-2')], ['Anni', 'Praxis · Aerztin'], 'die Felder, die das Formular nicht fuehrt');

    doc.body.insertAdjacentHTML('beforeend', '<div class="modal-panel" id="form-panel"><div id="form-pane"></div></div>');
    view.edit.mount(at(doc, '#form-panel'), at(doc, '#form-pane'));
    assert.match(at(doc, '#form-pane').outerHTML, /\+49 171 2/, 'das Formular bekommt den vollen Kontakt, nicht den der Liste');
  });
});

test('Leseansicht: Werte aus CardDAV stehen als Text, und nur eine Web-Adresse wird zum Link', async () => {
  const markup = '<img src=x onerror=alert(1)>';
  for (const [website, href] of [['https://weber.example', 'https://weber.example'], ['javascript:alert(1)', undefined]]) {
    const row = contactRow({ phone: markup, website });
    await withContacts({ split: false, contacts: [row] }, async ({ sheets, tap }) => {
      await tap('.contact-item[data-id="42"] [data-open]');
      const { sections } = sheets.at(-1);
      const phone = sections.find((/** @type {any} */ r) => r?.icon === 'phone').node;
      assert.equal(phone.querySelector('img'), null);
      assert.equal(phone.querySelector('.contact-detail__link').textContent, markup);
      const [site] = linksOf(sections, 'globe');
      assert.equal(site.text, website);
      assert.equal(site.href || undefined, href, website);
    });
  }
});

test('Leseansicht: ihre Aktionen schliessen ohne Verwerfen-Frage, "Neuer Kontakt" geht direkt ins Formular', async () => {
  await withContacts({ split: false }, async ({ sheets, opened, tap, container }) => {
    await tap('.contact-item[data-id="42"] [data-open]');
    /** @type {unknown[]} */
    const closed = [];
    await sheets.at(-1).actions.find((/** @type {any} */ a) => a.id === 'contact-detail-delete').onClick({ close: async (/** @type {unknown} */ how) => { closed.push(how); } });
    assert.deepEqual(closed, [{ force: true }], 'das Formular steckt versteckt dahinter und zaehlte sonst mit');
    const before = sheets.length;
    at(container, '#contacts-add-btn, .page-fab, [data-action="add-contact"]').click();
    await settle(20);
    assert.deepEqual([opened.at(-1)?.title, sheets.length], ['contacts.newContact', before]);
  });
});

// ── Die Liste aus dem letzten Besuch (#1806) ───────────────────────────────

const refused = (/** @type {number} */ status) => () => { throw Object.assign(new Error(`HTTP ${status}`), { status }); };
const gate = () => {
  /** @type {(value?: unknown) => void} */
  let open = () => {};
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
};

/**
 * Ein erster Besuch fuellt den Speicher, `second` misst den zweiten.
 * @param {Parameters<typeof withContacts>[0]} options
 * @param {Parameters<typeof withContacts>[1]} second
 */
async function onSecondVisit(options, second) {
  clearResourceStore();
  try {
    await withContacts({ split: false, keepResourceStore: true }, () => {});
    await withContacts({ split: false, keepResourceStore: true, ...options }, second);
  } finally {
    clearResourceStore();
  }
}

const notice = (/** @type {any} */ container) => container.querySelector('.contacts-notice');

test('Wiederbesuch: die Zeilen stehen, bevor GET /contacts antwortet, und eine gleiche Antwort zeichnet nichts neu', async () => {
  await onSecondVisit({ hold: true }, async ({ container, asked, load }) => {
    assert.deepEqual(rowIds(container), ['42', '7', '9']);
    assert.ok(asked.includes('/contacts'));
    const row = at(container, '.contact-item[data-id="42"]');
    await load();
    assert.equal(at(container, '.contact-item[data-id="42"]'), row, 'dieselbe Zeile, nicht neu gezeichnet');
    assert.equal(notice(container), null);
  });
});

test('Wiederbesuch: ein anderswo geloeschter Kontakt verschwindet, ein neuer kommt dazu', async () => {
  const answer = gate();
  await onSecondVisit({ answers: { '/contacts': () => answer.promise } }, async ({ container }) => {
    assert.deepEqual(rowIds(container), ['42', '7', '9']);
    answer.open({ data: [contactRow({ id: 7, category: 'family' }), contactRow({ id: 11, name: 'Neu', category: 'family' })] });
    await settle(40);
    assert.deepEqual(rowIds(container).sort(), ['11', '7']);
  });
});

test('Wiederbesuch: scheitert das Nachfragen, sagt die Seite es und fragt auf Wunsch erneut', async () => {
  let fail = true;
  const answers = { '/contacts': () => (fail ? refused(500)() : { data: [contactRow({ id: 11 })] }) };
  await onSecondVisit({ answers }, async ({ container }) => {
    await settle(20);
    assert.deepEqual(rowIds(container), ['42', '7', '9'], 'der alte Stand bleibt');
    assert.match(notice(container).textContent, /contacts\.refreshFailed/);
    fail = false;
    at(container, '.contacts-notice button').click();
    await settle(40);
    assert.equal(notice(container), null);
    assert.deepEqual(rowIds(container), ['11']);
  });
});

test('Wiederbesuch: ohne Berechtigung verschwinden die Kontakte, auch beim naechsten Besuch', async () => {
  await onSecondVisit({ answers: { '/contacts': refused(403) } }, async ({ container }) => {
    await settle(20);
    assert.deepEqual(rowIds(container), []);
    assert.ok(notice(container));
    const { lastContacts } = await import('../public/pages/contacts/data.ts');
    assert.equal(lastContacts(), null);
  });
});

test('Wiederbesuch: was hier geloescht wird, bringt die spaetere Antwort nicht zurueck', async () => {
  const answer = gate();
  await onSecondVisit({ answers: { '/contacts': () => answer.promise } }, async ({ container }) => {
    const { deleteContact } = await import('../public/pages/contacts/delete.ts');
    await deleteContact(9);
    answer.open({ data: [contactRow(), contactRow({ id: 9, category: 'family' }), contactRow({ id: 11 })] });
    await settle(40);
    assert.deepEqual(rowIds(container).sort(), ['11', '42']);
  });
});

test('Wiederbesuch: nach einem eigenen Speichern zaehlt eine vorher gestellte Anfrage nicht', async () => {
  const older = gate();
  let calls = 0;
  const answers = { '/contacts': () => ((calls += 1) === 1 ? older.promise : { data: [contactRow({ name: 'Nachher' })] }) };
  await onSecondVisit({ answers }, async ({ container }) => {
    invalidateResourcesForWrite('/contacts/42');
    older.open({ data: [contactRow({ name: 'Vorher' })] });
    await settle(40);
    assert.equal(calls, 2);
    assert.match(at(container, '.contact-item[data-id="42"]').textContent, /Nachher/);
  });
});

test('Wiederbesuch: ein offenes Zeilenmenue bleibt stehen, gezeichnet wird nach dem Schliessen', async () => {
  const answer = gate();
  await onSecondVisit({ answers: { '/contacts': () => answer.promise } }, async ({ container }) => {
    const trigger = at(container, '.contact-item[data-id="42"] [popovertarget]');
    trigger.setAttribute('aria-expanded', 'true');
    answer.open({ data: [contactRow(), contactRow({ id: 11 })] });
    await settle(40);
    assert.deepEqual(rowIds(container), ['42', '7', '9']);
    trigger.setAttribute('aria-expanded', 'false');
    at(container, `#${trigger.getAttribute('popovertarget')}`).dispatchEvent(new PlainEvent('toggle'));
    await settle(40);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(rowIds(container).sort(), ['11', '42']);
  });
});

test('ohne Netz und nach dem Abmelden wartet die Seite wie beim ersten Besuch', async () => {
  await onSecondVisit({ hold: true, globals: { navigator: { onLine: false, language: 'de' } } }, async ({ container, load }) => {
    assert.deepEqual(rowIds(container), []);
    await load();
    assert.deepEqual(rowIds(container), ['42', '7', '9']);
  });
  await onSecondVisit({}, () => {});
  await withContacts({ split: false, keepResourceStore: true }, () => {});
  clearResourceStore();
  await withContacts({ split: false, hold: true }, async ({ container, load }) => {
    assert.deepEqual(rowIds(container), []);
    await load();
  });
});
