/**
 * Modul: Geburtstage als Programm (Phase 4 Strang C, Geburtstage PR 3).
 * Zweck: Die echte Seite laeuft ueber test/birthdays-harness.js (`withBirthdays`,
 *        fake-dom, Loader-Stubs, der echte Baustein utils/master-detail.ts).
 *        Gemessen wird, was bis PR 3 als Schreibweise der Seite gelesen wurde
 *        (`birthdaysSource()`): die Seitenwurzel ist der Container der
 *        Schwelle und faltet ihren Kopf; die Lupe faltet nur mit Werkzeug;
 *        Liste und Detailspalte; ein Tipp geht durch den Baustein (breit die
 *        Spalte, schmal das Blatt), beide mit demselben Kopf und ohne
 *        Farbstreifen; `?open=` loest unter der Schwelle die Seite ein, genau
 *        einmal, und verlaesst die Adresse; nach Anlegen und Loeschen zeichnet die
 *        Liste ueber utils/list-motion.ts und erkennt ihre Zeilen am
 *        `data-swipe-id` wieder.
 * Ausfuehren: npm run test:birthdays-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { birthdayEditor, birthdayRow, settle, withBirthdays } from './birthdays-harness.js';
import { markupOf } from './lit-markup.js';

/** @param {any} el @returns {string[]} */
const classesOf = (el) => String(el?.className ?? '').split(/\s+/).filter(Boolean);

test('Seitenwurzel: Container der Schwelle, der Kopf faltet', async () => {
  await withBirthdays({}, ({ container }) => {
    const page = container.querySelector('.birthdays-page');
    assert.ok(page, 'die Seite steht');
    const classes = classesOf(page);
    assert.ok(classes.includes('app-page--list-detail'), 'die Seitenwurzel ist der Container der Schwelle');
    assert.ok(classes.includes('app-page--fold-head'), 'der Kopf darf falten');
  });
});

test('Kopf: mit Werkzeug faltet die Lupe ins "...", ohne Werkzeug bleibt sie stehen (#2443)', async () => {
  await withBirthdays({}, ({ container }) => {
    const toolbar = container.querySelector('.birthdays-toolbar');
    assert.ok(toolbar, 'der Kopf steht');
    assert.ok(classesOf(toolbar).includes('page-toolbar--fold-search'), 'mit Import faltet die Lupe');
    const fold = container.querySelector('[data-fold-search]');
    assert.ok(fold, 'das Werkzeug fuehrt den Eintrag der Lupe');
    assert.equal(fold.getAttribute('data-fold-search'), 'birthdays-search', 'der Eintrag gibt dem Suchfeld der Seite den Fokus');
    assert.ok(container.querySelector('[data-action="import-contacts"]'), 'und den Import');
  });
  for (const modules of [{ calendar: 'write', contacts: 'none' }, { calendar: 'read', contacts: 'write' }]) {
    await withBirthdays({ modules }, ({ container }) => {
      const toolbar = container.querySelector('.birthdays-toolbar');
      assert.ok(toolbar, 'der Kopf steht');
      assert.ok(!classesOf(toolbar).includes('page-toolbar--fold-search'), `${JSON.stringify(modules)}: kein Werkzeug, also bleibt die Lupe`);
      assert.equal(container.querySelector('[data-fold-search]'), null, `${JSON.stringify(modules)}: kein Eintrag der Lupe`);
      assert.ok(container.querySelector('#birthdays-search'), 'das Suchfeld selbst bleibt');
    });
  }
});

test('Liste + Detail: die Liste steht in der Split-Ansicht, daneben die Spalte der Geburtstage', async () => {
  await withBirthdays({}, ({ container }) => {
    const split = container.querySelector('.split-view.birthdays-split');
    assert.ok(split, 'die Split-Ansicht der Geburtstage');
    assert.ok(split.querySelector('.split-view__list #birthdays-list'), 'links die Liste');
    const detail = split.querySelector('.split-view__detail');
    assert.ok(detail, 'rechts die Detailspalte');
    assert.equal(detail.getAttribute('id'), 'birthdays-detail', 'die Spalte gehoert den Geburtstagen');
    assert.equal(container.querySelectorAll('#birthdays-list [data-open]').length, 2, 'beide Geburtstage stehen in der Liste');
  });
});

test('Tipp breit: der Baustein waehlt aus, die Spalte zeigt den Kopf des Geburtstags', async () => {
  await withBirthdays({ split: true }, async (page) => {
    assert.ok(page.state._md, 'der Baustein ist eingehaengt');
    // Breit waehlt der Baustein beim Einhaengen den ersten Eintrag vor.
    const before = page.sheets.length;
    await page.tap('#birthdays-list [data-open="9"]');
    assert.equal(page.opened.length, 0, 'kein Dialog');
    assert.equal(page.sheets.length, before + 1, 'genau eine Detailansicht mehr');
    const pane = page.sheets.at(-1);
    assert.ok(pane.pane, 'in die Spalte, nicht als Blatt');
    assert.equal(pane.title, 'Oma Erna');
    assert.ok(pane.head?.media, 'die Spalte fuehrt den Kopf mit Bild oder Monogramm');
    assert.ok(pane.head?.subtitle, 'und das Datum als Unterzeile');
    assert.equal(pane.accentColor, undefined, 'kein frei stehender Farbstreifen');
  });
});

test('Tipp schmal: das Leseblatt mit demselben Kopf wie die Spalte', async () => {
  await withBirthdays({ split: false }, async (page) => {
    await page.tap('#birthdays-list [data-open="9"]');
    assert.equal(page.opened.length, 0, 'kein Dialog, das Formular kommt erst ueber Bearbeiten');
    assert.equal(page.sheets.length, 1, 'genau ein Blatt');
    const [sheet] = page.sheets;
    assert.equal(sheet.pane, undefined, 'ein Blatt, keine Spalte');
    assert.equal(sheet.title, 'Oma Erna');
    assert.ok(sheet.head?.media, 'das Blatt fuehrt den Kopf mit Bild oder Monogramm');
    assert.ok(sheet.head?.subtitle, 'und das Datum als Unterzeile');
    assert.equal(sheet.accentColor, undefined, 'kein frei stehender Farbstreifen');
  });
});

test('Spalte und Blatt fuehren denselben Kopf', async () => {
  /** @param {boolean} split */
  const headOf = (split) => withBirthdays({ split }, async (page) => {
    await page.tap('#birthdays-list [data-open="9"]');
    const { head, title } = page.sheets.at(-1);
    assert.equal(title, 'Oma Erna');
    return { subtitle: head.subtitle, facts: head.facts, media: Boolean(head.media) };
  });
  const pane = await headOf(true);
  const sheet = await headOf(false);
  assert.deepEqual(sheet, pane);
  assert.equal(pane.facts.length, 2, 'wie alt, wann');
});

test('`?open=` schmal: die Seite oeffnet das Blatt genau einmal und verlaesst die Adresse', async () => {
  await withBirthdays({ split: false, search: '?open=9' }, (page) => {
    assert.equal(page.sheets.length, 1, 'genau ein Blatt - der Baustein loest schmal nicht selbst ein');
    assert.equal(page.sheets[0].title, 'Oma Erna');
    assert.equal(page.sheets[0].pane, undefined, 'ein Blatt, keine Spalte');
    assert.doesNotMatch(String(globalThis.location.search ?? ''), /open=/, 'der Parameter ist aus der Adresse');
  });
  await withBirthdays({ split: false, search: '?open=404' }, (page) => {
    assert.equal(page.sheets.length, 0, 'geloescht oder Unsinn: kein Blatt');
    assert.doesNotMatch(String(globalThis.location.search ?? ''), /open=/, 'der tote Parameter geht trotzdem');
  });
});

test('`?open=` breit: die Auswahl ist die Adresse, der Baustein zeigt die Spalte', async () => {
  await withBirthdays({ split: true, search: '?open=9' }, (page) => {
    assert.ok(page.sheets.length > 0 && page.sheets.every((s) => s.pane), 'kein Blatt, die Spalte');
    assert.equal(page.sheets.at(-1).title, 'Oma Erna', 'die Spalte zeigt den verlinkten Geburtstag');
  });
});

test('Loeschen: die Zeile klappt aus, dann zieht die Liste ueber list-motion nach (R17)', async () => {
  await withBirthdays({}, async (page) => {
    const rows = page.container.querySelectorAll('#birthdays-list .swipe-row[data-swipe-id]');
    assert.equal(rows.length, 2, 'jede Zeile traegt das Attribut, an dem die Bewegung sie wiedererkennt');
    const row = page.container.querySelector('#birthdays-list .swipe-row[data-swipe-id="9"]');
    assert.ok(row, 'die Zeile des Geburtstags');
    page.motion.length = 0;
    page.birthdays.deleteBirthday(9);
    await settle(10);
    const names = page.motion.map(([name]) => name);
    assert.deepEqual(names, ['collapseRow', 'redrawList'], 'erst klappt die Zeile aus, dann steht die Liste neu');
    assert.equal(page.motion[0][1], row, 'es klappt genau die geloeschte Zeile aus');
    const [, host, opts] = page.motion[1];
    assert.equal(host?.getAttribute?.('id'), 'birthdays-list', 'die Liste zeichnet neu');
    assert.deepEqual({ selector: opts.selector, keyAttr: opts.keyAttr }, { selector: '.swipe-row[data-swipe-id]', keyAttr: 'data-swipe-id' },
      'und erkennt ihre Zeilen am data-swipe-id');
    assert.equal(page.container.querySelector('#birthdays-list .swipe-row[data-swipe-id="9"]'), null, 'danach ist die Zeile weg');
  });
});

test('Loeschen: ist die Seite inzwischen eine andere, zeichnet die alte Liste nicht nach', async () => {
  await withBirthdays({}, async (page) => {
    page.motion.length = 0;
    page.birthdays.deleteBirthday(9);
    // Die naechste Seite hat wieder eine Liste: zeichnete der alte Weg nach,
    // landete der Bestand in ihr.
    const next = page.doc.createElement('div');
    next.insertAdjacentHTML('beforeend', '<div id="birthdays-list"></div>');
    page.birthdays.setContainerForTest(/** @type {any} */ (next));
    await settle(10);
    assert.deepEqual(page.motion.map(([name]) => name), ['collapseRow'], 'nach dem Ausklappen kein Neuzeichnen in eine fremde Seite');
    assert.equal(next.querySelectorAll('[data-swipe-id]').length, 0, 'die neue Seite bleibt, wie sie ist');
  });
});

// #2124: a deleted contact clears `contact_id` and leaves the marker behind.
test('the dialog hint says "follows" only while a contact is linked', async () => {
  const hint = async (/** @type {Record<string, unknown>} */ over) => (await birthdayEditor({ mode: 'edit', birthday: birthdayRow(over) }))
    ?.root.querySelector('#bd-contact-hint')?.textContent.trim();
  assert.equal(await hint({ contact_id: 5, date_follows_contact: 1 }), 'birthdays.contactLinkHintFollows');
  assert.equal(await hint({ contact_id: null, date_follows_contact: 1 }), 'birthdays.contactLinkHint');
  assert.equal(await hint({ contact_id: 5, date_follows_contact: 0 }), 'birthdays.contactLinkHint');
});

test('Only mine filter narrows to birthdays naming the current user (#2233)', async () => {
  const birthdays = [
    birthdayRow({ id: 1, name: 'Mine', days_until: 5, people: [{ id: 7, display_name: 'Alice', color: '#112233', avatar_data: null }], person_ids: [7] }),
    birthdayRow({ id: 2, name: 'Other', days_until: 6, people: [{ id: 8, display_name: 'Bob', color: '#445566', avatar_data: null }], person_ids: [8] }),
    birthdayRow({ id: 3, name: 'Everyone', days_until: 7, people: [], person_ids: [] }),
  ];
  await withBirthdays({ birthdays, userId: 7 }, async (page) => {
    const toggle = page.container.querySelector('#birthdays-only-mine');
    assert.ok(toggle, 'Only mine filter chip renders');
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(page.container.querySelectorAll('#birthdays-list [data-open]').length, 3);
    assert.ok(page.container.querySelector('#birthdays-list [data-id="1"] .birthday-item__people'), 'named people avatar stack shown on row');
    assert.equal(page.container.querySelector('#birthdays-list [data-id="3"] .birthday-item__people'), null, 'no avatar stack when nobody named');

    await page.tap('#birthdays-only-mine');
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    const shownIds = [...page.container.querySelectorAll('#birthdays-list .birthday-item')].map((el) => el.getAttribute('data-id'));
    assert.deepEqual(shownIds, ['1'], 'Only mine excludes both other-person and unassigned birthdays');
  });

  // Empty state when "Only mine" matches nothing offers a reset button.
  await withBirthdays({ birthdays: [birthdayRow({ id: 2, name: 'Other', days_until: 6, people: [{ id: 8, display_name: 'Bob', color: '#445566', avatar_data: null }], person_ids: [8] })], userId: 7 }, async (page) => {
    await page.tap('#birthdays-only-mine');
    assert.ok(page.container.querySelector('#birthdays-reset-only-mine'), 'reset button shown in empty state');
    await page.tap('#birthdays-reset-only-mine');
    assert.equal(page.container.querySelectorAll('#birthdays-list [data-open]').length, 1);
    assert.equal(page.container.querySelector('#birthdays-only-mine')?.getAttribute('aria-pressed'), 'false');
  });
});

test('Birthday editor shows multi-person selector with saved people selected (#2233)', async () => {
  const realUserMultiSelect = await import('../public/components/user-multi-select.ts');
  const globals = /** @type {any} */ (globalThis);
  const prevRender = globals.__renderUserMultiSelect;
  const prevStack = globals.__renderAvatarStack;
  const prevAssignedRow = globals.__assignedRow;
  globals.__renderUserMultiSelect = realUserMultiSelect.renderUserMultiSelect;
  globals.__renderAvatarStack = realUserMultiSelect.renderAvatarStack;
  globals.__assignedRow = (/** @type {Array<{ display_name?: string | null }> | null | undefined} */ users, /** @type {string} */ label) => {
    const names = (users ?? []).map((u) => u.display_name).filter(Boolean);
    return { icon: names.length > 1 ? 'users' : 'user', label, value: names.join(', ') };
  };
  try {
    const members = [
      { id: 7, display_name: 'Alice', avatar_color: '#112233', avatar_data: null },
      { id: 8, display_name: 'Bob', avatar_color: '#445566', avatar_data: null },
    ];
    const birthday = birthdayRow({
      people: [{ id: 7, display_name: 'Alice', color: '#112233', avatar_data: null }],
      person_ids: [7],
    });
    const editor = await birthdayEditor({ mode: 'edit', birthday, members });
    assert.ok(editor, 'editor opens');
    const boxes = editor.root.querySelectorAll('[data-ms-input="bd_people"]');
    assert.equal(boxes.length, 2, 'one checkbox per household member');
    const checked = [...boxes].filter((cb) => cb.hasAttribute('checked')).map((cb) => cb.getAttribute('value'));
    assert.deepEqual(checked, ['7'], 'saved person is pre-selected');

    await withBirthdays({ birthdays: [birthday], members, userId: 7, split: true }, async (page) => {
      const stack = page.container.querySelector('#birthdays-list .birthday-item__people .avatar-stack');
      assert.ok(stack, 'row renders avatar stack for named people');
      await page.tap('#birthdays-list [data-open="9"]');
      const pane = page.sheets.at(-1);
      const peopleSection = (pane?.sections ?? []).find((/** @type {any} */ s) => s?.label === 'birthdays.peopleForLabel');
      assert.equal(peopleSection?.value, 'Alice', 'detail pane lists named people');
    });
  } finally {
    if (prevRender === undefined) delete globals.__renderUserMultiSelect;
    else globals.__renderUserMultiSelect = prevRender;
    if (prevStack === undefined) delete globals.__renderAvatarStack;
    else globals.__renderAvatarStack = prevStack;
    if (prevAssignedRow === undefined) delete globals.__assignedRow;
    else globals.__assignedRow = prevAssignedRow;
  }
});

// Ohne `calendar_edit_others` gehoert ein Geburtstag dem, der ihn angelegt hat,
// und dem Mitglied, dessen Geburtstag er ist - dieselbe Regel wie am Server
// (test:household-visibility).
const OF_OTHERS = [
  birthdayRow({ id: 1, name: 'Fremd', created_by: 2, suggested_contact_id: 5 }),
  birthdayRow({ id: 2, name: 'Angelegt', created_by: 7 }),
  birthdayRow({ id: 3, name: 'Ich', created_by: 2, family_user_id: 7 }),
];
const LIMITED = { birthdays: OF_OTHERS, userId: 7, capabilities: { calendar_edit_others: 'none' } };

test('ohne das Recht an Fremdem steht ein fremder Geburtstag ohne Bearbeiten und Loeschen da, der eigene mit', async () => {
  await withBirthdays(LIMITED, async ({ container, sheets, opened, asked, birthdays, state }) => {
    const row = (/** @type {number} */ id) => /** @type {any} */ (container.querySelector(`.swipe-row[data-swipe-id="${id}"]`));
    assert.deepEqual([1, 2, 3].map((id) => row(id).classList.contains('swipe-row--static')), [true, false, false]);
    assert.deepEqual([1, 2, 3].map((id) => Boolean(row(id).querySelector('.birthday-item__actions'))), [false, true, true]);
    assert.deepEqual([1, 2, 3].map((id) => Boolean(row(id).querySelector('.swipe-reveal'))), [false, true, true]);
    assert.deepEqual([1, 2, 3].map((id) => row(id).listeners.has('touchstart')), [false, true, true], 'die Wischgeste');
    for (const [id, own] of /** @type {[string, boolean][]} */ ([['1', false], ['2', true], ['3', true]])) {
      birthdays.renderBirthdayPane(id, /** @type {any} */ (container));
      const pane = sheets.at(-1);
      assert.deepEqual([pane.actions.length > 0, Boolean(pane.edit)], [own, own], `Spalte ${id}`);
      assert.equal(pane.sections.some((/** @type {any} */ s) => s.action?.id === 'birthday-detail-link'), false, `Verknuepfen ${id}`);
    }
    // Im Import: zum fremden gibt es nichts zu verknuepfen, die Person steht schon da.
    const candidate = { id: 5, name: 'Tante', already_imported: false, suggested_birthday_name: 'X' };
    const importRow = (/** @type {number} */ id) => markupOf(birthdays.importCandidateRowHtml({ ...candidate, suggested_birthday_id: id }));
    assert.match(importRow(1), /birthdays\.importAlreadyAdded/);
    assert.doesNotMatch(importRow(1), /data-import-link|type="checkbox"/);
    assert.match(importRow(2), /data-import-link="2"/);
    // Schmal: kein Leseblatt mit Bearbeiten, sondern die Leseansicht.
    const sheetsBefore = sheets.length;
    birthdays.openBirthdaySheet(OF_OTHERS[0]);
    assert.equal(sheets.length, sheetsBefore);
    const before = opened.length;
    birthdays.openBirthdayModal({ mode: 'edit', birthday: OF_OTHERS[0] });
    assert.equal(opened.length, before + 1);
    assert.equal(opened.at(-1).title, 'Fremd', 'die Leseansicht statt des Editors');
    birthdays.deleteBirthday(1);
    assert.deepEqual(state.birthdays.map((/** @type {any} */ b) => b.id).sort(), [1, 2, 3], 'nichts ist geloescht');
    await birthdays.linkBirthdayToContact(OF_OTHERS[0], 5);
    assert.deepEqual(asked.filter((path) => /^(PUT|DELETE)/.test(path)), []);
  });
});

test('mit dem Recht bleibt ein fremder Geburtstag bearbeitbar', async () => {
  await withBirthdays({ ...LIMITED, capabilities: {} }, async ({ container, sheets, birthdays }) => {
    assert.equal(container.querySelector('.swipe-row--static'), null);
    birthdays.renderBirthdayPane('1', /** @type {any} */ (container));
    assert.ok(sheets.at(-1).edit);
    assert.ok(sheets.at(-1).sections.some((/** @type {any} */ s) => s.action?.id === 'birthday-detail-link'));
  });
});
