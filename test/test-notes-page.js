/**
 * Modul: Notizen als Programm (Phase 4 Strang C, Notizen PR 2).
 * Zweck: Die echte `render()` aus public/pages/notes/index.ts zeichnet in den Baum
 *        aus test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js,
 *        mit der Netzschicht und den Haken des Loaders (test/test-browser-loader.mjs)
 *        und dem ECHTEN Markdown-Renderer. Gemessen wird der Tipp auf die
 *        gezeichnete Karte, nicht die Schreibweise: ein Haken auf einer eigenen
 *        Notiz schreibt die Zeile zurueck und oeffnet den Zettel nicht; eine
 *        fremde gesperrte Notiz traegt kein bedienbares Kaestchen und schreibt
 *        nichts; Loeschen geht durch die Ruecknahmefrist und schreibt erst an
 *        ihrem Ende; `?open=<id>` oeffnet nach dem Laden genau einen Dialog.
 *        Der Golden Master (test/page-golden/notes.js) haelt das Markup, die
 *        Faelle hier die Delegation im Raster (shell.ts `onGridClick`).
 * Ausfuehren: npm run test:notes-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withNotes, noteRow, OTHER, settle } from './notes-harness.js';
import { stylesheet, elementOf, token, DESKTOP } from './css-cascade.js';

test('Haken auf der eigenen Karte: die Zeile geht zurueck an den Server, der Zettel bleibt zu (#704)', async () => {
  await withNotes({}, async ({ container, asked, opened, tap }) => {
    const box = container.querySelector('.note-card[data-id="5"] .note-md-box[data-md-line="0"]');
    assert.ok(box, 'die eigene Notiz traegt ein bedienbares Kaestchen');
    assert.equal(box.getAttribute('role'), 'checkbox');
    await tap('.note-card[data-id="5"] .note-md-box[data-md-line="0"]');
    assert.deepEqual(asked.filter((a) => a.startsWith('PATCH')), ['PATCH /notes/5/check'], 'genau ein Schreibvorgang, an die Zeile');
    assert.equal(opened.length, 0, 'ein Haken oeffnet die Notiz nicht');
    assert.equal(box.getAttribute('aria-checked'), 'true', 'der Haken steht sofort');
  });
});

test('Fremde gesperrte Notiz: das Kaestchen ist ein Zeichen, ein Tipp schreibt nichts (#1602)', async () => {
  await withNotes({}, async ({ container, asked, tap }) => {
    const card = container.querySelector('.note-card[data-id="6"]');
    assert.ok(card, 'die fremde Notiz steht');
    assert.ok(card.querySelector('.note-md-box'), 'ihr Kaestchen zeigt den Zustand');
    assert.ok(!card.querySelector('.note-md-box[data-md-line]'), 'aber ohne Zeile, die der Handler umschalten koennte');
    assert.ok(!card.querySelector('[data-action="delete"]'), 'und ohne Loeschen');
    await tap('.note-card[data-id="6"] .note-md-box');
    assert.deepEqual(asked.filter((a) => !a.startsWith('/')), [], 'kein Schreibvorgang');
  });
});

test('Loeschen aus der Karte: die Notiz geht sofort, geschrieben wird erst am Ende der Ruecknahmefrist', async () => {
  await withNotes({}, async ({ container, asked, undos, tap }) => {
    assert.ok(container.querySelector('.note-card[data-id="5"] [data-action="delete"]'), 'die eigene Karte fuehrt Loeschen');
    await tap('.note-card[data-id="5"] [data-action="delete"]');
    assert.ok(!container.querySelector('.note-card[data-id="5"]'), 'die Karte ist weg');
    assert.ok(container.querySelector('.note-card[data-id="6"]'), 'die andere bleibt');
    assert.equal(undos.length, 1, 'eine Loeschung in ihrer Ruecknahmefrist');
    assert.deepEqual(asked.filter((a) => a.startsWith('DELETE')), [], 'noch nichts geschrieben');
    await undos.splice(0)[0].commit({ keepalive: false });
    assert.deepEqual(asked.filter((a) => a.startsWith('DELETE')), ['DELETE /notes/5'], 'am Ende der Frist geht sie an den Server');
  });
});

test('`?open=<id>`: nach dem Laden genau ein Dialog, der der genannten Notiz (#1821)', async () => {
  await withNotes({ search: '?open=6' }, ({ opened }) => {
    assert.equal(opened.length, 1, 'genau ein Dialog');
    assert.equal(opened[0].title, 'Fremd', 'der der genannten Notiz, nicht der ersten');
  });
  await withNotes({}, ({ opened }) => {
    assert.equal(opened.length, 0, 'ohne Parameter oeffnet nichts');
  });
});

/* ---------- Der Dialog: Lesen | Bearbeiten (#507, #826, R24) ---------- */

const NOTES_CSS = stylesheet('../public/styles/notes.css');
const LAYOUT_CSS = stylesheet('../public/styles/layout.css');
/** Was an einem Element aus `markup` gilt. @param {string} markup @param {string} selector @param {string} prop @param {Record<string, unknown>} [opts] */
const notesValue = (markup, selector, prop, opts = {}) => NOTES_CSS.value(elementOf(markup, selector), prop, { env: DESKTOP, ...opts });

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/**
 * Das Element, das `selector` unter `root` trifft - Pflicht, sonst prueft der Fall Luft.
 * @param {FakeElement} root
 * @param {string} selector
 * @returns {FakeElement}
 */
const at = (root, selector) => {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`nicht gezeichnet: ${selector}`);
  return el;
};
/** @param {FakeElement} panel @param {string} selector */
const shown = (panel, selector) => {
  const el = at(panel, selector);
  if (!el) throw new Error(`nicht gezeichnet: ${selector}`);
  return !el.hidden;
};
/** Ein Tastendruck, wie der Browser ihn fuehrt (mit Aufstieg). @param {FakeElement} el @param {string} key */
const press = (el, key) => {
  const event = { type: 'keydown', key, bubbles: true, defaultPrevented: false, stopped: false };
  el.dispatchEvent(/** @type {any} */ (event));
  return event;
};

const CATEGORIES = [
  { id: 1, name: 'Haus', scope: 'household' },
  { id: 2, name: 'Meins', scope: 'personal' },
  { id: 3, name: 'Leer', scope: 'household' },
];
const WITH_CATEGORIES = [
  noteRow({ categories: [CATEGORIES[0]] }),
  noteRow({ id: 6, title: 'Fremd', created_by: OTHER, creator_name: 'Bea', locked: 1, categories: [CATEGORIES[1]] }),
];

test('Eine bestehende Notiz oeffnet lesend, im breiten Dialog; die Reiter sind eine Tablist ohne Zeichen (#507, #826, R24)', async () => {
  await withNotes({}, async ({ tap, openDialog, opened, doc }) => {
    await tap('.note-card[data-id="5"] .note-card__content');
    assert.equal(opened.length, 1, 'ein Tipp auf die Karte oeffnet sie');
    assert.equal(opened[0].size, 'lg', 'die Breite fuer inhaltsreiche Dialoge, nicht md und nicht xl');
    const { panel } = await openDialog();
    assert.equal(at(panel, '.note-modal').dataset.view, 'read');
    const tablist = at(panel, '.note-mode-switch');
    assert.equal(tablist.getAttribute('role'), 'tablist');
    const tabs = [...tablist.querySelectorAll('button')];
    assert.deepEqual(tabs.map((b) => [b.getAttribute('role'), b.classList.contains('sub-tab'), b.dataset.view]),
      [['tab', true, 'read'], ['tab', true, 'edit']], 'zwei Reiter der geteilten .sub-tab-Grammatik');
    assert.deepEqual(tabs.map((b) => b.textContent.trim()), ['notes.modeRead', 'notes.modeEdit'], 'Lesen, dann Bearbeiten');
    assert.equal(tablist.querySelectorAll('[data-lucide]').length, 0, 'kein Zeichen vor dem Wort');
    assert.equal(at(panel, '[data-pane="read"]').getAttribute('role'), 'tabpanel');
    assert.equal(at(panel, '[data-pane="edit"]').getAttribute('role'), 'tabpanel');
    assert.equal(shown(panel, '[data-pane="read"]'), true, 'lesend offen');
    assert.equal(shown(panel, '[data-pane="edit"]'), false);

    tabs[1].click();
    assert.equal(shown(panel, '[data-pane="edit"]'), true, 'der Reiter fuehrt in den Editor');
    assert.equal(shown(panel, '[data-pane="read"]'), false);
    assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
    press(tabs[1], 'ArrowLeft');
    assert.equal(shown(panel, '[data-pane="read"]'), true, 'Pfeil links fuehrt zurueck zum Lesen');
    assert.equal(doc.activeElement, tabs[0], 'der Fokus bleibt auf der Pille');
    press(tabs[0], 'ArrowRight');
    assert.equal(shown(panel, '[data-pane="edit"]'), true, 'Pfeil rechts in den Editor');
  });
});

test('Eine neue Notiz oeffnet im Editor (#507)', async () => {
  await withNotes({}, async ({ tap, openDialog, opened }) => {
    await tap('#fab-new-note');
    assert.equal(opened.length, 1);
    assert.equal(opened[0].size, 'lg');
    const { panel } = await openDialog();
    assert.equal(at(panel, '.note-modal').dataset.view, 'edit');
    assert.equal(shown(panel, '[data-pane="edit"]'), true);
    assert.equal(shown(panel, '[data-pane="read"]'), false);
  });
});

test('Der Lesemodus ist nur am gespeicherten Stand bedienbar (#704)', async () => {
  await withNotes({}, async ({ tap, openDialog }) => {
    await tap('.note-card[data-id="5"] .note-card__content');
    const { panel } = await openDialog();
    const boxes = () => panel.querySelectorAll('[data-pane="read"] .note-md-box[data-md-line]').length;
    assert.equal(boxes(), 2, 'gespeichert: die Kaestchen sind bedienbar');
    const [read, edit] = panel.querySelectorAll('.note-mode-switch button');
    edit.click();
    at(panel, '#note-content').value = '- [ ] Milch\n- [x] Brot\n- [ ] Eier';
    read.click();
    assert.equal(panel.querySelectorAll('[data-pane="read"] .note-md-box').length, 3, 'die Leseansicht zeigt den ungespeicherten Text');
    assert.equal(boxes(), 0, 'ungespeichert: nur Zeichen, keine Zeilen zum Umschalten');
    edit.click();
    at(panel, '#note-content').value = '- [ ] Milch\n- [x] Brot';
    read.click();
    assert.equal(boxes(), 2, 'wieder am gespeicherten Stand: bedienbar');
  });
});

test('Fremde Notizen aendern folgt notes_edit_others: ohne das Recht kein Anheften, kein Menue, nur die Leseansicht', async () => {
  const notes = [noteRow(), noteRow({ id: 6, title: 'Fremd', created_by: OTHER, creator_name: 'Bea' })];
  await withNotes({ notes }, async ({ container, tap, openDialog }) => {
    const card = at(container, '.note-card[data-id="6"]');
    assert.ok(card.querySelector('button[data-action="pin"]'), 'mit dem Standardrecht: Anheften');
    assert.ok(card.querySelector('[data-action="delete"]'), 'und Loeschen');
    await tap('.note-card[data-id="6"] .note-card__content');
    const { panel } = await openDialog();
    assert.ok(panel.querySelector('.note-mode-switch'), 'und der Editor');
  });
  await withNotes({ notes, capabilities: { notes_edit_others: 'none' } }, async ({ container, tap, openDialog, asked }) => {
    const own = at(container, '.note-card[data-id="5"]');
    assert.ok(own.querySelector('button[data-action="pin"]'), 'die eigene bleibt aenderbar');
    const card = at(container, '.note-card[data-id="6"]');
    assert.ok(!card.querySelector('button[data-action="pin"]'), 'kein Anheften an der fremden');
    assert.ok(!card.querySelector('[data-action="delete"]') && !card.querySelector('.note-card__more'), 'kein Menue');
    await tap('.note-card[data-id="6"] .note-card__content');
    const { panel } = await openDialog();
    assert.ok(panel.querySelector('[data-pane="read"]'), 'sie geht lesend auf');
    assert.ok(!panel.querySelector('.note-mode-switch, #note-content, #note-modal-save'), 'ohne Weg in den Editor');
    assert.deepEqual(asked.filter((a) => !a.startsWith('/')), [], 'nichts geschrieben');
  });
  await withNotes({ access: 'read' }, async ({ tap, openDialog }) => {
    await tap('.note-card[data-id="5"] .note-card__content');
    const { panel } = await openDialog();
    assert.ok(!panel.querySelector('.note-mode-switch'), 'Nur-lesen: auch die eigene nur lesend');
  });
});

test('Die Leseansicht traegt die Farbe der Notiz, der Moduswechsel ruht bei reduzierter Bewegung', () => {
  const modal = '<div class="note-modal" data-view="edit" style="--note-color:#EFE3BE;"><div class="note-mode-switch"></div>'
    + '<div class="note-read-view"><div class="note-read__body"><p class="note-read__empty"></p></div></div>'
    + '<div class="note-edit-view note-pane--enter"><textarea class="form-input note-editor__text"></textarea></div></div>';
  assert.match(String(notesValue(modal, '.note-read-view', 'background-color')), /#EFE3BE/i, 'der Lesegrund ist in der Zettelfarbe getoent');
  assert.equal(notesValue(modal, '.note-mode-switch', 'display'), 'inline-flex', 'im Editor steht der Umschalter');
  assert.equal(notesValue(modal.replace('data-view="edit"', 'data-view="read"'), '.note-mode-switch', 'display'), 'none',
    'lesend fuehrt EIN Weg in den Editor: der Knopf im Fuss');
  assert.equal(notesValue(modal, '.note-read__body', 'font-size'), token('--type-body'));
  assert.equal(notesValue(modal, '.note-read__empty', 'font-style'), 'italic', 'der leere Zettel sagt es leise');
  assert.notEqual(notesValue(modal, '.note-pane--enter', 'animation'), 'none', 'der Wechsel gleitet');
  const reduced = { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-reduced-motion': 'reduce' } };
  assert.equal(notesValue(modal, '.note-pane--enter', 'animation', { env: reduced }), 'none', 'ausser bei reduzierter Bewegung');
  assert.equal(notesValue(modal, '.note-editor__text', 'resize'), 'none', 'das Textfeld ohne Ziehgriff');
});

/* ---------- Filterreihe: Verfasser und Kategorien ---------- */

test('R20: die Filterreihe haelt ihren Platz, bis die Daten da sind', async () => {
  await withNotes({ holdLoad: true }, async ({ container, load }) => {
    const row = at(container, '#notes-filters');
    assert.equal(row.hidden, false, 'nicht verborgen im ersten Bild');
    assert.equal(row.getAttribute('aria-hidden'), 'true', 'ein stummer Platzhalter');
    assert.ok(row.hasAttribute('data-pending'));
    assert.equal(row.querySelectorAll('.notes-filters__skeleton').length, 3, 'drei Pillen');
    await load();
    assert.equal(row.hidden, false, 'zwei Verfasser: die Reihe steht');
    assert.equal(row.hasAttribute('aria-hidden'), false, 'und spricht wieder');
    assert.equal(row.hasAttribute('data-pending'), false);
  });
  await withNotes({ notes: [noteRow()] }, ({ container }) => {
    assert.equal(at(container, '#notes-filters').hidden, true, 'ein Verfasser, keine Kategorie: keine Reihe');
  });
  const pill = '<div class="notes-filters"><span class="skeleton notes-filters__skeleton"></span></div>';
  assert.equal(notesValue(pill, '.notes-filters__skeleton', 'block-size'), token('--target-md'), 'in Chiphoehe');
});

test('R24: der Verfasserfilter ist die geteilte Personenzeile, ein Tipp filtert, ein zweiter hebt auf', async () => {
  await withNotes({}, async ({ container, tap }) => {
    const group = at(container, '#notes-filters [data-person-chips="creator"]');
    assert.ok(group, 'personChipsHtml mit filter: creator');
    assert.ok(group.classList.contains('notes-filter-group'));
    assert.equal(group.querySelectorAll('.filter-chip__swatch').length, 2, 'je Person eine Scheibe');
    const cards = () => container.querySelectorAll('.note-card').length;
    assert.equal(cards(), 2);
    await tap('#notes-filters [data-filter="creator"][data-value="Bea"]');
    assert.equal(cards(), 1, 'nur Beas Notiz');
    assert.ok(container.querySelector('.note-card[data-id="6"]'));
    await tap('#notes-filters [data-filter="creator"][data-value="Bea"]');
    assert.equal(cards(), 2, 'der zweite Tipp hebt auf');
  });
});

test('Kategorienfilter: nur belegte Kategorien, Alle hebt auf, ein geloeschter Filter faellt beim Laden weg', async () => {
  await withNotes({ notes: WITH_CATEGORIES, categories: CATEGORIES, filterCategoryIds: [1, 42] }, async ({ container, tap, state }) => {
    assert.deepEqual(state.filterCategoryIds, [1], 'eine Kategorie aus einer anderen Sitzung ist weg');
    const row = at(container, '#notes-filters');
    const chips = [...row.querySelectorAll('[data-category-id]')];
    assert.deepEqual(chips.map((c) => c.dataset.categoryId), ['1', '2'], 'die unbelegte "Leer" steht nicht');
    assert.equal(chips[0].getAttribute('aria-pressed'), 'true');
    assert.match(at(chips[1], '.sr-only').textContent, /noteCategories\.personal/, 'die Art steht fuer die Vorlesehilfe');
    const clear = at(row, '[data-clear-categories]');
    assert.equal(clear.getAttribute('aria-pressed'), 'false');
    assert.equal(container.querySelectorAll('.note-card').length, 1, 'gefiltert');
    await tap('#notes-filters [data-clear-categories]');
    assert.equal(container.querySelectorAll('.note-card').length, 2, 'Alle hebt auf');
    assert.equal(at(container, '#notes-filters [data-clear-categories]').getAttribute('aria-pressed'), 'true');
    await tap('#notes-filters [data-category-id="2"]');
    assert.deepEqual([...container.querySelectorAll('.note-card')].map((c) => c.dataset.id), ['6']);
  });
});

test('Speichern und Loeschen ziehen die belegten Kategorien in der Filterreihe nach', async () => {
  await withNotes({ notes: WITH_CATEGORIES, categories: CATEGORIES }, async ({ container, tap, openDialog, bodies, undos }) => {
    const chipIds = () => [...container.querySelectorAll('#notes-filters [data-category-id]')].map((c) => c.dataset.categoryId);
    assert.deepEqual(chipIds(), ['1', '2']);
    await tap('#fab-new-note');
    const { panel } = await openDialog();
    at(panel, '#note-content').value = 'neu';
    const search = at(panel, '#note-category-search');
    search.focus();
    search.dispatchEvent(/** @type {any} */ ({ type: 'focus' }));
    at(panel, '[data-category-option="3"]').click();
    at(panel, '#note-modal-save').click();
    await settle(20);
    assert.deepEqual(bodies.at(-1)?.category_ids, [3], 'die gewaehlte Kategorie geht mit');
    assert.deepEqual(chipIds(), ['1', '2', '3'], 'nach dem Speichern steht "Leer" in der Reihe');
    await tap('.note-card[data-id="5"] [data-action="delete"]');
    assert.equal(undos.length, 1);
    assert.deepEqual(chipIds(), ['2', '3'], 'nach dem Loeschen ist "Haus" unbelegt');
  });
});

test('Ruecknahme und Neuladen nach einem Konflikt ziehen die Filterreihe nach; sie steht vor dem Raster', async () => {
  await withNotes({ notes: WITH_CATEGORIES, categories: CATEGORIES }, async ({ container, tap, undos, answers, refusals }) => {
    const chipIds = () => [...container.querySelectorAll('#notes-filters [data-category-id]')].map((c) => c.dataset.categoryId);
    await tap('.note-card[data-id="5"] [data-action="delete"]');
    assert.deepEqual(chipIds(), ['2']);
    /** @type {any} */ (undos.splice(0)[0]).restore();
    await settle(5);
    assert.deepEqual(chipIds(), ['1', '2'], 'zurueckgenommen: "Haus" ist wieder belegt');

    // Der Server kennt inzwischen eine Notiz in "Leer"; ein Haken laeuft in den Konflikt.
    answers['/notes'] = { data: [...WITH_CATEGORIES, noteRow({ id: 7, title: 'Neu', categories: [CATEGORIES[2]] })] };
    refusals['PATCH /notes/5/check'] = Object.assign(new Error('conflict'), { status: 409 });
    await tap('.note-card[data-id="5"] .note-md-box[data-md-line="0"]');
    await settle(20);
    assert.deepEqual(chipIds(), ['1', '2', '3'], 'nach dem Neuladen steht die Reihe zum frischen Stand');
    assert.ok(container.querySelector('.note-card[data-id="7"]'), 'und das Raster auch');
    const port = at(container, '.notes-scroll');
    assert.deepEqual([...port.children].map((c) => c.id), ['notes-filters', 'notes-grid'], 'die Reihe steht vor dem Raster');
  });
});

test('Die Filterreihe scrollt als EINE Reihe mit Leiste und Blende; die Gruppen behalten ihre Breite', async () => {
  /** @type {Array<{ el: unknown, destroyed: boolean }>} */
  let fades = [];
  await withNotes({ notes: WITH_CATEGORIES, categories: CATEGORIES }, async ({ container, faded }) => {
    fades = faded;
    const row = at(container, '#notes-filters');
    assert.deepEqual(faded.map((f) => f.el), [row], 'die geteilte Scroll-Blende haengt an der Reihe');
    assert.equal(faded[0].destroyed, false);
    const markup = row.outerHTML;
    assert.equal(notesValue(markup, '.notes-filters', 'overflow-x'), 'auto');
    assert.equal(notesValue(markup, '.notes-filters', 'scrollbar-width'), 'thin');
    assert.match(String(notesValue(markup, '.notes-filters', 'scrollbar-color')), /transparent$/);
    for (const sel of ['.notes-filter-group:not(.notes-filter-group--categories)', '.notes-filter-group--categories']) {
      assert.equal(notesValue(markup, sel, 'flex-grow'), '0', `${sel}: waechst nicht`);
      assert.equal(notesValue(markup, sel, 'flex-shrink'), '0', `${sel}: schrumpft nicht`);
      assert.notEqual(notesValue(markup, sel, 'overflow-x'), 'auto', `${sel}: kein eigener Scroller`);
    }
  });
  assert.equal(fades[0].destroyed, true, 'verlaesst man die Seite, raeumt die Blende ab');
  const badge = '<span class="tag note-category-badge"><span class="note-category-badge__name"></span></span>';
  assert.equal(notesValue(badge, '.note-category-badge__name', 'min-width'), '0');
  assert.equal(notesValue(badge, '.note-category-badge__name', 'overflow-wrap'), 'anywhere');
});

test('Nur-lesen: kein Verwaltungsweg fuer Kategorien, und die Shell blendet seinen Traeger aus', async () => {
  await withNotes({ access: 'read' }, ({ container }) => {
    assert.equal(container.querySelector('.notes-manage-categories'), null);
  });
  await withNotes({}, ({ container }) => {
    assert.ok(container.querySelector('.notes-manage-categories'), 'mit Schreibrecht steht er');
  });
  const tools = '<html data-module-readonly><body><div class="notes-manage-categories"></div></body></html>';
  assert.equal(LAYOUT_CSS.value(elementOf(tools, '.notes-manage-categories'), 'display', { env: DESKTOP }), 'none');
});

test('Der Titel einer Karte oeffnet sie, die Filterreihe scrollt mit den Notizen weg, Kategorien verwaltet ein Eintrag im Menue', async () => {
  await withNotes({}, async ({ container, doc, opened }) => {
    at(container, '.note-card__open').click();
    await settle();
    assert.equal(opened.length, 1, 'der einzige Weg der Tastatur in die Notiz');
    // Fest zwischen Kopf und Liste kostete sie dauerhaft 65px.
    const row = at(container, '#notes-filters');
    assert.equal(row.parentElement, at(container, '.page-scrollport'));
    assert.equal(LAYOUT_CSS.value(row, 'overflow-x', { env: DESKTOP }), 'auto', 'eine Reihe, die selbst quer scrollt');
    at(doc.documentElement, '.popover-menu__item[data-action="manage-categories"]').click();
    await settle();
    assert.equal(opened.length, 2, 'er oeffnet die Verwaltung');
  });
});

/* ---------- Kategorien im Editor ---------- */

test('Kategorien im Editor: Kombobox mit Liste, Haushaltskategorien auch ohne Verwaltungsrecht, Auswahl mit Entfernen', async () => {
  await withNotes({ notes: WITH_CATEGORIES, categories: CATEGORIES }, async ({ tap, openDialog }) => {
    await tap('.note-card[data-id="5"] .note-card__content');
    const { panel } = await openDialog();
    const badges = [...panel.querySelectorAll('[data-pane="read"] .note-category-badge')];
    assert.deepEqual(badges.map((b) => at(b, '.note-category-badge__name').textContent), ['Haus'], 'die Leseansicht nennt die Kategorie');
    assert.match(at(badges[0], '.sr-only').textContent, /noteCategories\.household/);
    const search = at(panel, '#note-category-search');
    assert.equal(search.getAttribute('role'), 'combobox');
    assert.equal(at(panel, '#note-category-suggestions').getAttribute('role'), 'listbox');
    const chosen = at(panel, '[data-selected-category-id="1"]');
    assert.ok(chosen.querySelector('[data-category-remove="1"]'), 'die gewaehlte traegt ihr Entfernen');
    search.dispatchEvent(/** @type {any} */ ({ type: 'focus' }));
    const offered = [...panel.querySelectorAll('[data-category-option]')].map((o) => o.dataset.categoryOption);
    assert.deepEqual(offered, ['2', '3'], 'ohne Verwaltungsrecht stehen auch die Haushaltskategorien zur Wahl');
    assert.equal(panel.querySelector('#note-category-new-scope'), null, 'aber keine Wahl der Art zum Anlegen');
    at(chosen, '[data-category-remove="1"]').click();
    assert.equal(panel.querySelector('[data-selected-category-id="1"]'), null, 'Entfernen nimmt sie heraus');
  });
});

test('Mit Verwaltungsrecht: die Art der neuen Kategorie hat ihr Label, die Erklaerung steht hinter "Mehr dazu"', async () => {
  await withNotes({ categories: CATEGORIES, canManageHousehold: true }, async ({ tap, openDialog }) => {
    await tap('#fab-new-note');
    const { panel } = await openDialog();
    const select = at(panel, '#note-category-new-scope');
    assert.ok(select, 'die Wahl der Art');
    const label = at(panel, 'label[for="note-category-new-scope"]');
    assert.equal(label?.textContent.trim(), 'noteCategories.scopeLabel');
    const fold = at(/** @type {FakeElement} */ (select.closest('.note-category-editor__scope')), '.settings-hint-fold');
    assert.ok(fold, 'die Erklaerung ist gefaltet');
    assert.match(fold.textContent, /noteCategories\.scopeHelp/);
    assert.equal(panel.querySelector('.note-category-scope-help'), null, 'kein Info-Tooltip mehr');
  });
  const scope = '<div class="note-category-editor__create"><div class="form-field note-category-editor__scope"></div></div>';
  assert.equal(notesValue(scope, '.note-category-editor__scope', 'flex-grow'), '1', 'die Wahl fuellt die Zeile');
  assert.equal(notesValue(scope, '.note-category-editor__scope', 'flex-basis'), '0');
  assert.equal(notesValue(scope, '.note-category-editor__scope', 'min-width'), '0');
  assert.equal(notesValue(scope, '.note-category-editor__scope', 'flex-direction'), 'column', 'das Label steht ueber der Wahl');
  assert.equal(notesValue(scope, '.note-category-editor__scope', 'align-items') ?? 'normal', 'normal', 'die Wahl nimmt die volle Breite (stretch)');
});

test('Die Kombobox behaelt ihre Tasten, fuehrt den virtuellen Fokus und haelt ihn beim Zeigen auf der Eingabe', async () => {
  await withNotes({ categories: CATEGORIES }, async ({ tap, openDialog }) => {
    await tap('#fab-new-note');
    const { panel } = await openDialog();
    /** @type {string[]} */
    const reached = [];
    panel.addEventListener('keydown', (/** @type {any} */ e) => { reached.push(e.key); });
    const search = at(panel, '#note-category-search');
    search.focus();
    search.dispatchEvent(/** @type {any} */ ({ type: 'focus' }));
    const options = [...panel.querySelectorAll('[data-category-option]')];
    assert.equal(options.length, 3);
    assert.ok(options.every((o) => o.getAttribute('tabindex') === '-1'), 'die Optionen bleiben aus der Tab-Folge');

    const down = press(search, 'ArrowDown');
    assert.ok(down.defaultPrevented);
    assert.equal(search.getAttribute('aria-activedescendant'), 'note-category-option-1');
    const pointer = { type: 'pointerdown', button: 0, bubbles: true, defaultPrevented: false };
    at(panel, '[data-category-option="2"] span').dispatchEvent(/** @type {any} */ (pointer));
    assert.equal(pointer.defaultPrevented, true, 'pointerdown auf eine Option haelt den Fokus in der Eingabe');
    const elsewhere = { type: 'pointerdown', button: 0, bubbles: true, defaultPrevented: false };
    at(panel, '#note-category-suggestions').dispatchEvent(/** @type {any} */ (elsewhere));
    assert.equal(elsewhere.defaultPrevented, false, 'nur auf eine Option');

    press(search, 'Enter');
    assert.ok(panel.querySelector('[data-selected-category-id="1"]'), 'Enter waehlt die aktive Option');
    assert.equal(search.hasAttribute('aria-activedescendant'), false, 'die Wahl loescht den virtuellen Fokus');
    press(search, 'ArrowDown');
    assert.equal(at(panel, '#note-category-suggestions').hidden, false);
    press(search, 'Escape');
    assert.equal(at(panel, '#note-category-suggestions').hidden, true, 'Escape schliesst die Liste');
    assert.deepEqual(reached, [], 'keine verbrauchte Taste erreicht den Dialog (Speichern/Schliessen)');
    press(search, 'Escape');
    assert.deepEqual(reached, ['Escape'], 'bei geschlossener Liste gehoert Escape wieder dem Dialog');
  });
});

test('#1506: die Nadel nennt die Notiz, die sie anpinnt oder loest', async () => {
  await withNotes({ notes: [noteRow({ id: 5, title: 'Einkauf', pinned: 0 }), noteRow({ id: 6, title: 'WLAN', pinned: 1 })] }, async ({ container }) => {
    assert.equal(at(container, '.note-card[data-id="5"] [data-action="pin"]').getAttribute('aria-label'), 'notes.pinNamed{"name":"Einkauf"}');
    assert.equal(at(container, '.note-card[data-id="6"] [data-action="pin"]').getAttribute('aria-label'), 'notes.unpinNamed{"name":"WLAN"}');
  });
});

test('Zurueck ins Lesen: mit dem Reiter verschwindet der Umschalter, der Fokus geht an den Knopf Bearbeiten', async () => {
  await withNotes({}, async ({ tap, openDialog, doc }) => {
    await tap('.note-card[data-id="5"] .note-card__content');
    const { panel } = await openDialog();
    const [read, edit] = panel.querySelectorAll('.note-mode-switch button');
    edit.click();
    read.focus();
    read.click();
    assert.equal(at(panel, '.note-modal').dataset.view, 'read');
    assert.ok(doc.activeElement === at(panel, '#note-modal-edit'), 'auf dem Reiter fiele er auf <body>');
  });
});
