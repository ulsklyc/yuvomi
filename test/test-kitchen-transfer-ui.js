/**
 * Modul: Kreuztransfer der Kueche in der Oberflaeche (#1290)
 * Zweck: Drei Wege schreiben aus einem Kuechen-Tab in ein FREMDES Modul, und
 *        der Server verlangt fuer jeden zwei Schreibrechte:
 *          - Mahlzeit -> Einkauf (`POST /meals/:id/to-shopping-list`) und
 *            Rezept -> Einkauf (`POST /recipes/:id/to-shopping-list`): der
 *            Pfad-Guard misst den Aufruf als `meals` (beide Praefixe gehoeren
 *            dem Scope-Modul `meals`), die Route verlangt dazu `shopping`.
 *          - Einkauf <- Essensplan (`POST /shopping/:listId/import-meal-plan`):
 *            der Pfad-Guard misst `shopping`, die Route verlangt dazu `meals`.
 *        Fehlt EINES der beiden, endet der Knopf im 403. Die Oberflaeche bietet
 *        ihn dann nicht an (Regel 2 in public/utils/module-access.ts: die
 *        Handlung geht weg), und der Handler loest den Aufruf auch nicht aus,
 *        falls ihn doch jemand erreicht.
 *
 *        Gemessen wird am echten Markup und am echten Handler: die Zusage des
 *        Handlers ist das AUSBLEIBEN einer Anfrage, und das sieht kein
 *        Textguard. Jeder Fall prueft die Positivseite mit - erschiene der
 *        Knopf dort nicht, waere der Aufbau des Tests kaputt, nicht die Regel
 *        erfuellt.
 *
 * Ausführen: npm run test:kitchen-transfer-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { litDocument, markupOf, nodesMarkup, miniDomTakesLitNodes } from './lit-markup.js';

/** The meal dialog body as markup (mealFormMarkup returns a template). */
/**
 * @param {any} page the page's `__test` surface
 * @param {any} opts the options of openMealModal()
 * @returns {any} markup; loose like the surface it reads
 */
const modalMarkup = (page, opts) => markupOf(page.mealFormMarkup(opts));

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.window = globalThis.window ?? {};
// Toasts ins Leere: der Einkauf ruft `window.yuvomi.showToast` ohne `?.`.
globalThis.window.yuvomi = { showToast() {}, ...globalThis.window.yuvomi };

const { installMiniDom, MiniElement, MiniText } = await import('./mini-dom.js');
installMiniDom();
// Die Rezepte zeichnen seit PR 2c mit lit-html (utils/lit-draw.ts).
miniDomTakesLitNodes({ MiniElement, MiniText });

const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const { __test: meals } = await import('../public/pages/meals/index.ts');
const { __test: recipes } = await import('../public/pages/recipes/index.ts');
const { __test: shopping } = await import('../public/pages/shopping/index.ts');

/** Rechte setzen, `fn` fahren (auch async) und danach sicher aufraeumen. */
async function withAccess(modules, fn) {
  setPermissions({ admin: false, modules, widgets: {}, capabilities: {} });
  try {
    return await fn();
  } finally {
    clearPermissions();
  }
}

/** Jeden POST mitschreiben, statt ihn zu senden. */
async function recordPosts(fn) {
  const posts = [];
  const zuvor = globalThis.__apiStub;
  globalThis.__apiStub = {
    post: async (path, body) => {
      posts.push(path);
      return { data: { transferred: 0, skipped: 0, added_ids: [] } };
    },
  };
  try {
    await fn();
  } finally {
    globalThis.__apiStub = zuvor;
  }
  return posts;
}

// Die Rechtekombinationen, die der Server abweist, und die eine, die er annimmt.
const BEIDE = { meals: 'write', shopping: 'write' };
const KEIN_TRANSFER_AUS_DER_KUECHE = [
  ['shopping: read', { meals: 'write', shopping: 'read' }],
  ['shopping: none', { meals: 'write', shopping: 'none' }],
  // Der Pfad-Guard: `/meals` gehoert dem Modul `meals`, und die Route kippt
  // `on_shopping_list` im Essensplan - Mahlzeit -> Einkauf braucht `meals: write`.
  ['meals: read', { meals: 'read', shopping: 'write' }],
];
// Rezept -> Einkauf LIEST das Rezept (Entscheidung 22.09.2026, server/scopes.js
// `READ_LEVEL_WRITES`): dort reicht `meals: read`, `none` bleibt zu.
const REZEPT_ERLAUBT = [
  ['beiden Schreibrechten', BEIDE],
  ['meals: read + shopping: write', { meals: 'read', shopping: 'write' }],
];
const KEIN_REZEPT_TRANSFER = [
  ['shopping: read', { meals: 'write', shopping: 'read' }],
  ['shopping: none', { meals: 'write', shopping: 'none' }],
  ['meals: none', { meals: 'none', shopping: 'write' }],
  ['meals: read + shopping: read', { meals: 'read', shopping: 'read' }],
];
const KEIN_IMPORT_IN_DEN_EINKAUF = [
  ['meals: read', { shopping: 'write', meals: 'read' }],
  ['meals: none', { shopping: 'write', meals: 'none' }],
  // Der Pfad-Guard: `/shopping/...` gehoert dem Modul `shopping`.
  ['shopping: read', { shopping: 'read', meals: 'write' }],
];

const LISTE = { id: 5, name: 'Wocheneinkauf', item_total: 0, item_checked: 0 };

// -------------------------------------------------------------------------
// Essensplan: die Kachel und der Dialog
// -------------------------------------------------------------------------

const mahlzeit = () => ({
  id: 11, title: 'Linsensuppe', date: '2026-09-21', meal_type: 'lunch',
  ingredients: [{ id: 1, name: 'Linsen', quantity: '200 g', on_shopping_list: 0 }],
});
const kachel = () => markupOf(meals.renderSlot('2026-09-21', { key: 'lunch', label: 'Mittag' }, [mahlzeit()], 1, 1));
const dialog = () => {
  const zuvor = meals.state.lists;
  meals.state.lists = [LISTE];
  try {
    return modalMarkup(meals, { mode: 'edit', date: '2026-09-21', mealType: 'lunch', meal: mahlzeit() });
  } finally {
    meals.state.lists = zuvor;
  }
};

test('Essensplan mit beiden Schreibrechten: Kachel und Dialog bieten den Transfer an', async () => {
  await withAccess(BEIDE, () => {
    assert.match(kachel(), /data-action="transfer-meal"/);
    assert.match(dialog(), /id="transfer-btn"/);
  });
});

for (const [name, modules] of KEIN_TRANSFER_AUS_DER_KUECHE) {
  test(`Essensplan mit ${name}: weder Kachel noch Dialog bieten den Transfer an`, async () => {
    await withAccess(modules, () => {
      assert.doesNotMatch(kachel(), /data-action="transfer-meal"/,
        'der Einkaufswagen an der Kachel fuehrte ins 403');
      const html = dialog();
      assert.doesNotMatch(html, /id="transfer-btn"/, 'der Transfer-Knopf im Dialog fuehrte ins 403');
      assert.doesNotMatch(html, /shopping-transfer/,
        'der ganze Abschnitt entfaellt - ein Auswahlfeld ohne Knopf verspraeche dasselbe');
    });
  });

  test(`Essensplan mit ${name}: der Handler schickt keinen Transfer`, async () => {
    const zuvor = meals.state.lists;
    meals.state.lists = [LISTE];
    try {
      const posts = await withAccess(modules, () => recordPosts(() => meals.transferMeal(11, null)));
      assert.deepEqual(posts, []);
    } finally {
      meals.state.lists = zuvor;
    }
  });
}

test('Essensplan mit beiden Schreibrechten: der Handler schickt den Transfer', async () => {
  const zuvor = meals.state.lists;
  meals.state.lists = [LISTE];
  try {
    const posts = await withAccess(BEIDE, () => recordPosts(() => meals.transferMeal(11, null)));
    assert.deepEqual(posts, ['/meals/11/to-shopping-list']);
  } finally {
    meals.state.lists = zuvor;
  }
});

// -------------------------------------------------------------------------
// Rezepte: der Knopf im Detail
// -------------------------------------------------------------------------

const rezept = { id: 21, title: 'Pfannkuchen' };
const zutaten = [{ name: 'Mehl', quantity: '250 g' }];

async function mitListe(fn) {
  const zuvor = recipes.state.lists;
  recipes.state.lists = [LISTE];
  try {
    return await fn();
  } finally {
    recipes.state.lists = zuvor;
  }
}

for (const [name, modules] of REZEPT_ERLAUBT) {
  test(`Rezept mit ${name}: Knopf da, Handler schickt den Transfer`, async () => {
    await mitListe(async () => {
      await withAccess(modules, async () => {
        // Seit PR 2c eine Vorlage (lit): gelesen wird ihr Markup.
        const btn = markupOf(recipes.shoppingTransferButton(rezept, zutaten));
        assert.match(btn, /^<button [^>]*data-action="to-shopping"/);
        const posts = await recordPosts(() => recipes.transferRecipe(rezept, null));
        assert.deepEqual(posts, ['/recipes/21/to-shopping-list']);
      });
    });
  });
}

for (const [name, modules] of KEIN_REZEPT_TRANSFER) {
  test(`Rezept mit ${name}: kein Knopf, und der Handler schickt nichts`, async () => {
    await mitListe(async () => {
      await withAccess(modules, async () => {
        assert.equal(markupOf(recipes.shoppingTransferButton(rezept, zutaten)), '',
          '„Auf die Einkaufsliste" fuehrte ins 403');
        const posts = await recordPosts(() => recipes.transferRecipe(rezept, null));
        assert.deepEqual(posts, []);
      });
    });
  });
}

// -------------------------------------------------------------------------
// Einkauf: „Aus dem Essensplan uebernehmen" im Listenmenue
// -------------------------------------------------------------------------

function listenMenue() {
  // Zwei Traeger seit der Kopfregel mobil (2026-09-26): die Kapseln in
  // #list-tabs-bar, das Listenmenue im Werkzeug-Slot #shopping-tools des Kopfs.
  const sink = () => {
    const el = { html: '', ownerDocument: litDocument };
    el.replaceChildren = (/** @type {Node[]} */ ...nodes) => { el.html = nodesMarkup(nodes); };
    return el;
  };
  const bar = sink();
  const tools = sink();
  const container = { querySelector: (sel) => ({ '#list-tabs-bar': bar, '#shopping-tools': tools }[sel] ?? null) };
  const zuvor = { lists: shopping.state.lists, activeList: shopping.state.activeList, activeListId: shopping.state.activeListId };
  Object.assign(shopping.state, { lists: [LISTE], activeList: LISTE, activeListId: LISTE.id });
  try {
    shopping.renderTabs(container);
  } finally {
    Object.assign(shopping.state, zuvor);
  }
  return bar.html + tools.html;
}

async function importOeffnetDialog() {
  let geoeffnet = false;
  const zuvorModal = globalThis.__openModal;
  const zuvorId = shopping.state.activeListId;
  globalThis.__openModal = () => { geoeffnet = true; };
  shopping.state.activeListId = LISTE.id;
  try {
    shopping.openMealPlanImport({});
  } finally {
    globalThis.__openModal = zuvorModal;
    shopping.state.activeListId = zuvorId;
  }
  return geoeffnet;
}

test('Einkauf mit beiden Schreibrechten: das Menue fuehrt die Uebernahme, der Dialog geht auf', async () => {
  await withAccess(BEIDE, async () => {
    const html = listenMenue();
    assert.match(html, /data-action="import-meals"/);
    assert.match(html, /data-action="rename-list"/, 'Gegenprobe: das Menue selbst wurde gezeichnet');
    assert.equal(await importOeffnetDialog(), true);
  });
});

for (const [name, modules] of KEIN_IMPORT_IN_DEN_EINKAUF) {
  test(`Einkauf mit ${name}: keine Uebernahme aus dem Essensplan`, async () => {
    await withAccess(modules, async () => {
      assert.doesNotMatch(listenMenue(), /data-action="import-meals"/,
        'die Uebernahme endete im 403 - schon ihre Vorschau');
      assert.equal(await importOeffnetDialog(), false,
        'der Einstieg oeffnet keinen Dialog, dessen Vorschau der Server abweist');
    });
  });
}

// -------------------------------------------------------------------------
// Die Dialoge als Programm: Rechte aendern sich, WAEHREND sie offen stehen
// -------------------------------------------------------------------------

/**
 * Ein Panel-Stub, der je Selektor EIN Element liefert und dessen Listener
 * mitschreibt - genug fuer die Verdrahtung eines Dialogs. Gemessen wird davon
 * nur der eine Handler, den der Test herausgreift.
 */
function stubPanel(werte = {}) {
  const elemente = new Map();
  const element = (sel) => {
    if (!elemente.has(sel)) {
      const listeners = {};
      elemente.set(sel, {
        listeners, value: werte[sel] ?? '', hidden: false, disabled: false, checked: false,
        addEventListener(typ, fn) { listeners[typ] = fn; },
        replaceChildren() {}, appendChild() {}, querySelectorAll: () => [],
      });
    }
    return elemente.get(sel);
  };
  return { querySelector: element, querySelectorAll: () => [], element };
}

/** Einen Dialog mit dem echten `onSave` oeffnen und das Panel zurueckgeben. */
function oeffne(openFn, werte) {
  const panel = stubPanel(werte);
  const zuvor = globalThis.__openModal;
  globalThis.__openModal = (opts) => opts.onSave(panel);
  try {
    openFn();
  } finally {
    globalThis.__openModal = zuvor;
  }
  return panel;
}

test('Mahlzeit-Dialog: gehen die Rechte verloren, waehrend er offen steht, schickt der Transfer-Knopf nichts', async () => {
  const zuvor = meals.state.lists;
  meals.state.lists = [LISTE];
  try {
    const panel = await withAccess(BEIDE, () => oeffne(
      () => meals.openMealModal({ mode: 'edit', date: '2026-09-21', mealType: 'lunch', meal: mahlzeit() }),
      { '#transfer-list-select': String(LISTE.id) },
    ));
    const klick = panel.element('#transfer-btn').listeners.click;
    assert.equal(typeof klick, 'function', 'Gegenprobe: der Dialog hat den Transfer-Knopf verdrahtet');
    for (const [name, modules] of KEIN_TRANSFER_AUS_DER_KUECHE) {
      const posts = await withAccess(modules, () => recordPosts(() => klick()));
      assert.deepEqual(posts, [], `mit ${name} endete der Klick im 403`);
    }
    const posts = await withAccess(BEIDE, () => recordPosts(() => klick()));
    assert.deepEqual(posts, ['/meals/11/to-shopping-list'], 'Gegenprobe: mit beiden Rechten geht der Transfer raus');
  } finally {
    meals.state.lists = zuvor;
    meals.state.modal = null;
  }
});

test('Import-Dialog im Einkauf: gehen die Rechte verloren, waehrend er offen steht, schicken Vorschau und Uebernehmen nichts', async () => {
  const zuvorId = shopping.state.activeListId;
  shopping.state.activeListId = LISTE.id;
  try {
    const panel = await withAccess(BEIDE, () => oeffne(
      () => shopping.openMealPlanImport({}),
      { '#shopping-import-from': '2026-09-21', '#shopping-import-to': '2026-09-27' },
    ));
    const vorschau = panel.element('#shopping-import-from').listeners.change;
    const absenden = () => panel.element('#shopping-import-meals-form').listeners.submit({ preventDefault() {} });
    assert.equal(typeof vorschau, 'function', 'Gegenprobe: der Dialog hat die Vorschau verdrahtet');
    for (const [name, modules] of KEIN_IMPORT_IN_DEN_EINKAUF) {
      const posts = await withAccess(modules, () => recordPosts(async () => { await vorschau(); await absenden(); }));
      assert.deepEqual(posts, [], `mit ${name} endeten Vorschau und Uebernehmen im 403`);
    }
    const posts = await withAccess(BEIDE, () => recordPosts(async () => { await vorschau(); await absenden(); }));
    assert.deepEqual(posts, [`/shopping/${LISTE.id}/import-meal-plan`, `/shopping/${LISTE.id}/import-meal-plan`],
      'Gegenprobe: mit beiden Rechten rechnet die Vorschau, und Uebernehmen schickt den Import');
  } finally {
    shopping.state.activeListId = zuvorId;
  }
});

test('#2877: the import preview says what will happen to the amounts, not that it has', async () => {
  const stubs = /** @type {any} */ (globalThis);
  const api = stubs.__apiStub;
  const zuvorId = shopping.state.activeListId;
  shopping.state.activeListId = LISTE.id;
  stubs.__apiStub = { get: async () => ({ data: [] }), post: async () => ({ data: { transferred: 1, added: 0, updated: 1, skipped: 0, meals: 1 } }) };
  try {
    await withAccess(BEIDE, async () => {
      const panel = await oeffne(() => shopping.openMealPlanImport({}), { '#shopping-import-from': '2026-09-21', '#shopping-import-to': '2026-09-27' });
      await panel.element('#shopping-import-from').listeners.change();
      assert.equal(panel.element('#shopping-import-preview').textContent, 'shopping.importMealsPreviewUpdated{"number":1}');
    });
  } finally {
    stubs.__apiStub = api;
    shopping.state.activeListId = zuvorId;
  }
});

// -------------------------------------------------------------------------
// Dialogfuss nach dem Kanon (R8 H10): [Loeschen links] ... [Abbrechen] [Primaer]
// -------------------------------------------------------------------------

/** Den Fuss eines Dialog-Markups herausloesen. */
function fussVon(html) {
  const treffer = /<div class="modal-panel__footer[^"]*">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(treffer, 'der Dialog hat einen Fuss');
  return treffer[1];
}

function loeschenStehtLinks(fuss, id, abbrechenId) {
  const loeschen = fuss.indexOf(`id="${id}"`);
  assert.ok(loeschen >= 0, 'Loeschen steht im Dialogfuss');
  assert.ok(loeschen < fuss.indexOf(`id="${abbrechenId}"`), 'links vor Abbrechen und Primaer');
  // Weitere Attribute dazwischen sind erlaubt (R9: `data-delete-name` nennt
  // dem mobilen Icon-Knopf sein Objekt). Den Schub nach links gibt seit R22
  // (S10) die Regel an `.modal-panel__delete` (layout.css, decorateFooterDelete),
  // kein Inline-Stil mehr.
  assert.match(fuss, new RegExp(`class="btn btn--danger-outline" id="${id}"`), 'als danger-outline');
  assert.doesNotMatch(fuss, /style="/, 'ohne Inline-Stil');
}

test('Mahlzeit bearbeiten: Loeschen steht links im Dialogfuss, beim Anlegen nicht (R8 H10)', async () => {
  await withAccess(BEIDE, () => {
    loeschenStehtLinks(fussVon(dialog()), 'modal-delete', 'modal-cancel');
    const neu = modalMarkup(meals, { mode: 'create', date: '2026-09-21', mealType: 'lunch', meal: null });
    assert.doesNotMatch(fussVon(neu), /modal-delete/, 'ohne Bestand gibt es nichts zu loeschen');
  });
});

test('Rezept bearbeiten: Loeschen steht links im Dialogfuss - nicht beim Anlegen, nicht beim Spiegel (R8 H10)', () => {
  loeschenStehtLinks(fussVon(markupOf(recipes.recipeModalFooter(true, { id: 4, source: 'native' }))), 'recipe-delete', 'recipe-cancel');
  assert.doesNotMatch(markupOf(recipes.recipeModalFooter(false, null)), /recipe-delete/);
  assert.doesNotMatch(markupOf(recipes.recipeModalFooter(true, { id: 5, source: 'mealie' })), /recipe-delete/,
    'gespiegelte Rezepte gehoeren dem Provider - dieselbe Regel wie die Zeilenaktionen');
});

test('Serien-Mahlzeit: Loeschen im Fuss fragt den Umfang UEBER dem Editor - ein Abbruch laesst ihn offen (Codex an #1485)', async () => {
  const serie = { ...mahlzeit(), recurrence_template_id: 7 };
  const zuvor = { meals: meals.state.meals, lists: meals.state.lists, close: globalThis.__closeModal,
    ask: globalThis.__askOverModal, api: globalThis.__apiStub };
  const ablauf = [];
  meals.state.meals = [serie];
  meals.state.lists = [LISTE];
  globalThis.__closeModal = () => { ablauf.push('schliessen'); };
  globalThis.__apiStub = {
    get: async () => ({ data: [] }),
    delete: async (path) => { ablauf.push(`DELETE ${path}`); return { data: {} }; },
  };
  let antwort = null;
  globalThis.__askOverModal = async () => { ablauf.push('frage'); return antwort; };
  try {
    const panel = await withAccess(BEIDE, () => oeffne(
      () => meals.openMealModal({ mode: 'edit', date: serie.date, mealType: serie.meal_type, meal: serie }),
    ));
    const klick = panel.element('#modal-delete').listeners.click;
    assert.equal(typeof klick, 'function', 'Gegenprobe: der Dialog hat Loeschen verdrahtet');

    await klick();
    assert.deepEqual(ablauf, ['frage'],
      'abgebrochen: nichts geloescht, und der Editor mit seinen Aenderungen bleibt offen');

    ablauf.length = 0;
    antwort = 'series';
    await klick();
    assert.deepEqual(ablauf.slice(0, 3), ['frage', 'schliessen', 'DELETE /meals/11?scope=series'],
      'erst mit gewaehltem Umfang geht der Editor zu - und der Umfang wird nicht ein zweites Mal erfragt');
  } finally {
    meals.state.meals = zuvor.meals;
    meals.state.lists = zuvor.lists;
    meals.state.modal = null;
    globalThis.__closeModal = zuvor.close;
    globalThis.__askOverModal = zuvor.ask;
    globalThis.__apiStub = zuvor.api;
  }
});

// #1997: Transfer und Loeschen im Mahlzeit-Dialog schliessen nur den Dialog,
// aus dem sie kamen. Kommt die Antwort des Transfers erst, nachdem der Nutzer
// den Dialog zugemacht und einen anderen geoeffnet hat, geht der Kontext von
// VOR der Anfrage an closeModal (die Regel selbst: components/modal/,
// test-modal-dead-time.js) - und `state.modal`, das dann dem anderen
// Mahlzeit-Dialog gehoert, bleibt stehen. Beim Loeschen parkt die Umfangsfrage
// den Editor und gibt ihn zurueck: geschlossen wird mit dem Kontext von davor.
test('#1997: Mahlzeit-Dialog - Transfer und Loeschen schliessen nur mit dem Kontext ihres eigenen Dialogs', async () => {
  const serie = { ...mahlzeit(), recurrence_template_id: 7 };
  const ANDERER = { mode: 'edit', meal: { id: 77 } };
  const zuvor = { meals: meals.state.meals, lists: meals.state.lists, close: globalThis.__closeModal,
    ask: globalThis.__askOverModal, api: globalThis.__apiStub };
  let kontext = 'eigener-dialog';
  const geschlossen = [];
  meals.state.meals = [serie];
  meals.state.lists = [LISTE];
  globalThis.__modalContextId = () => kontext;
  globalThis.__isOwnModalOpen = (ctx) => ctx === kontext;
  globalThis.__closeModal = (opts) => { geschlossen.push(opts ?? {}); return true; };
  globalThis.__askOverModal = async () => 'series';
  globalThis.__apiStub = {
    get: async () => ({ data: [] }),
    delete: async () => ({ data: {} }),
    post: async () => {
      // Waehrend der Transfer laeuft: Dialog zu, ein anderer Mahlzeit-Dialog auf.
      kontext = 'ein-anderer-dialog';
      meals.state.modal = ANDERER;
      return { data: { transferred: 1, skipped: 0, added_ids: [3] } };
    },
  };
  try {
    const panel = await withAccess(BEIDE, () => oeffne(
      () => meals.openMealModal({ mode: 'edit', date: serie.date, mealType: serie.meal_type, meal: serie }),
      { '#transfer-list-select': String(LISTE.id) },
    ));
    await withAccess(BEIDE, () => panel.element('#transfer-btn').listeners.click());
    assert.equal(geschlossen.length, 1, `Transfer: genau ein Schliessen (${JSON.stringify(geschlossen)})`);
    assert.equal(geschlossen[0].force, true, 'Transfer: force wie bisher');
    assert.equal(geschlossen[0].context, 'eigener-dialog',
      'Transfer: geschlossen wird ohne den Kontext von vor der Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist');
    assert.equal(meals.state.modal, ANDERER, 'Transfer: die Absicht des anderen Mahlzeit-Dialogs bleibt stehen');

    kontext = 'eigener-dialog';
    geschlossen.length = 0;
    // Das Nachladen nach dem Transfer hat die Woche geleert; die Mahlzeit steht wieder da.
    meals.state.meals = [serie];
    await withAccess(BEIDE, () => panel.element('#modal-delete').listeners.click());
    assert.equal(geschlossen.length, 1, 'Loeschen: genau ein Schliessen');
    assert.equal(geschlossen[0].context, 'eigener-dialog', 'Loeschen: mit dem Kontext von vor der Umfangsfrage');
  } finally {
    meals.state.meals = zuvor.meals;
    meals.state.lists = zuvor.lists;
    meals.state.modal = null;
    globalThis.__closeModal = zuvor.close;
    globalThis.__askOverModal = zuvor.ask;
    globalThis.__apiStub = zuvor.api;
    delete globalThis.__modalContextId;
    delete globalThis.__isOwnModalOpen;
  }
});

// ---------------------------------------------------------------------------
// Eigene Rezepte zeigen ihr Bild (Critique 2026-10-05, R16)
// ---------------------------------------------------------------------------
// Das Vorschaubild hing an `isMirrored`: ein eigenes Rezept bekam im Editor ein
// Bild, der Wochenplan zeigte es - die Rezeptliste nicht, und das Detail hatte
// gar keins. Die Frage ist "hat es ein Bild", nicht "woher kommt das Rezept".

const NATIVE_MIT_BILD = { id: 11, title: 'Lachs', source: 'native', has_own_image: true, provider_has_image: false, ingredients: [], meal_types: ['dinner'] };
const NATIVE_OHNE_BILD = { ...NATIVE_MIT_BILD, id: 12, has_own_image: false };

test('R16: ein eigenes Rezept mit Bild traegt das Vorschaubild in der Liste, eines ohne Bild keinen Platzhalter', () => {
  assert.equal(recipes.rowShowsThumb(NATIVE_MIT_BILD), true);
  assert.equal(recipes.rowShowsThumb(NATIVE_OHNE_BILD), false, 'ein eigenes Rezept ohne Bild bleibt eine Textzeile');
  // Gespiegelte Rezepte behalten ihre Regel (#1059): Bild oder Platzhalter.
  assert.equal(recipes.rowShowsThumb({ id: 13, source: 'mealie', provider_has_image: false }), true);
});

test('R16: das Detail traegt ein Kopfbild, wenn es ein eigenes Bild gibt - und nur dann', () => {
  // Das Mini-DOM kennt keine Selektoren: gelesen werden die Kinder selbst.
  const isHero = (node) => node?.className === 'recipe-detail__hero';
  const mit = document.createElement('div');
  recipes.fillRecipeDetail(mit, NATIVE_MIT_BILD);
  const [hero] = mit.childNodes;
  assert.ok(isHero(hero), 'das Kopfbild steht im Detail, und zwar zuerst');
  const [img] = hero.childNodes;
  assert.equal(img.tagName, 'img');
  assert.equal(img.src, '/api/v1/recipes/11/image');
  assert.equal(img.alt, '', 'dekorativ: der Name steht in der Zeile');
  assert.equal(img.loading, 'lazy');
  assert.equal(img.listener, 'error', 'ein Bild, das nicht laedt, nimmt seinen Rahmen mit');

  const ohne = document.createElement('div');
  recipes.fillRecipeDetail(ohne, NATIVE_OHNE_BILD);
  assert.equal(ohne.childNodes.some(isHero), false, 'ohne Bild kein Platzhalterblock');
  assert.ok(ohne.childNodes.length > 0, 'das Detail selbst ist da');
});

/* REZEPT OHNE BILD (R20, Entscheidung Ulas 2026-10-17): das flache Band im
 * Kuechenton aus R18 ist weg. Ohne Bild beginnt das Detail mit seinem Inhalt
 * (Mahlzeit-Chips, Zutaten), den Titel traegt der Kopf des Rahmens. Am Desktop
 * stand das Band als 480px breiter Stummel ueber den Zutaten. */
test('R20: ohne Bild beginnt das Detail mit seinem Inhalt - kein Band, kein Platzhalter', async () => {
  const ohne = document.createElement('div');
  recipes.fillRecipeDetail(ohne, NATIVE_OHNE_BILD);
  // Seit PR 2c (lit) kommt der Inhalt als Markup an: gelesen wird es, nicht die Kinder.
  assert.match(ohne.outerHTML, /^<div><div class="recipe-card__meal-types">/, 'das Detail beginnt mit den Mahlzeiten, nicht mit einem Band');
  assert.doesNotMatch(ohne.outerHTML, /recipe-detail__(?:band|hero)/);

  // Mit Bild bleibt der Hero vorn.
  const mit = document.createElement('div');
  recipes.fillRecipeDetail(mit, NATIVE_MIT_BILD);
  assert.equal(mit.childNodes[0].className, 'recipe-detail__hero');

  const { readFileSync } = await import('./read-source.js');
  const thumb = readFileSync(new URL('../public/utils/recipe-thumb.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(thumb, /recipeBandEl|recipe-detail__band/, 'der Baustein des Bands ist weg');
  // Scheitert das Bild beim Laden, geht der Rahmen mit - ohne Ersatz.
  const fn = thumb.slice(thumb.indexOf('export function recipeHeroEl('), thumb.indexOf('/**', thumb.indexOf('export function recipeHeroEl(')));
  assert.match(fn, /addEventListener\('error', \(\) => frame\.remove\(\)/);
  const css = readFileSync(new URL('../public/styles/recipes.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /\.recipe-detail__band/, 'keine Regeln fuer ein Band, das niemand baut');
});


test('R16: das Kopfbild beschneidet (3:2, cover) und verzerrt nicht', async () => {
  const { readFileSync } = await import('./read-source.js');
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/recipes.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)];
  const frame = rules.find((r) => r.selector.trim() === '.recipe-detail__hero');
  const image = rules.find((r) => r.selector.trim() === '.recipe-detail__hero-img');
  assert.match(frame?.body ?? '', /aspect-ratio:\s*3\s*\/\s*2/);
  assert.match(frame?.body ?? '', /overflow:\s*hidden/);
  assert.match(image?.body ?? '', /object-fit:\s*cover/, 'das Bild wird beschnitten, nicht gestaucht');
});

test('#3792: a transfer names what is usually at home, also when nothing was added', async () => {
  const { transferMessage, nothingTransferredMessage } = await import('../public/utils/kitchen-transfer.ts');
  assert.equal(transferMessage('meals.transferSuccess', { added: 1, usual: 2, list: 'Woche' }),
    'meals.transferSuccess{"count":1,"list":"Woche"} kitchen.transferUsualSkipped{"count":2}');
  assert.equal(nothingTransferredMessage({ usual: 2 }), 'kitchen.transferAllUsual');
  assert.equal(nothingTransferredMessage({ skipped: 1 }), 'kitchen.transferAllPresent');
  assert.equal(nothingTransferredMessage({}), 'kitchen.transferAllPresent');
  assert.equal(nothingTransferredMessage({ skipped: 1, usual: 2 }),
    'kitchen.transferSkipped{"count":1} kitchen.transferUsualSkipped{"count":2}');
});

test('#2877: a raised amount is told and can be undone, also when nothing new was added', async () => {
  const { transferMessage, announceTransfer } = await import('../public/utils/kitchen-transfer.ts');
  assert.equal(transferMessage('meals.transferSuccess', { added: 0, updated: 2, skipped: 0, list: 'Woche' }),
    'kitchen.transferUpdated{"number":2}', 'no "0 ingredients added" in front of it');
  assert.equal(transferMessage('meals.transferSuccess', { added: 1, updated: 2, skipped: 3, list: 'Woche' }),
    'meals.transferSuccess{"count":1,"list":"Woche"} kitchen.transferUpdated{"number":2} kitchen.transferSkipped{"count":3}');

  /** @type {any[]} */
  const toasts = [];
  /** @type {any[]} */
  const sent = [];
  const stubs = /** @type {any} */ (globalThis);
  const { yuvomi } = globalThis.window;
  const api = stubs.__apiStub;
  globalThis.window.yuvomi = { ...yuvomi, showToast: (/** @type {any[]} */ ...args) => toasts.push(args) };
  stubs.__apiStub = { get: async () => ({ data: {} }), post: async (/** @type {any[]} */ ...args) => { sent.push(args); return { data: {} }; } };
  try {
    await withAccess(BEIDE, async () => {
      const updatedItems = [{ id: 7, before: '200 g', after: '500 g' }];
      announceTransfer({ message: 'm', updatedItems, ingredientIds: [3] });
      assert.equal(typeof toasts[0][3], 'function', 'the toast offers the undo');
      await toasts[0][3]();
      assert.deepEqual(sent, [['/shopping/items/undo-transfer', { ids: [], ingredient_ids: [3], updated_items: updatedItems }]]);
      assert.equal(toasts[1][0], 'kitchen.transferAmountsUndone', 'nothing was removed, so the message does not say so');
      announceTransfer({ message: 'm', ingredientIds: [3] });
      assert.equal(toasts[2][3], null, 'nothing added and nothing raised: no undo');
      const reopenedItems = [{ id: 9, before: '1 l', after: '2 l', purchase_id: 4 }];
      announceTransfer({ message: 'm', reopenedItems, ingredientIds: [5] });
      await toasts[3][3]();
      assert.deepEqual(sent[1], ['/shopping/items/undo-transfer', { ids: [], ingredient_ids: [5], reopened_items: reopenedItems }]);
      assert.equal(toasts[4][0], 'kitchen.transferUndone', 'a reopened item leaves the open ones again');
    });
  } finally {
    globalThis.window.yuvomi = yuvomi;
    stubs.__apiStub = api;
  }
});

test('no shopping list: every transfer gives the one answer, a warning with a way out, and none into a module that is off', async () => {
  const { resolveShoppingTarget } = await import('../public/utils/kitchen-transfer.ts');
  /** @type {any[][]} */
  const toasts = [];
  /** @type {string[]} */
  const went = [];
  const { yuvomi } = globalThis.window;
  const ask = async (/** @type {boolean} */ off) => {
    toasts.length = 0;
    globalThis.window.yuvomi = { ...yuvomi, navigate: (/** @type {string} */ to) => { went.push(to); }, isModuleDisabled: () => off, showToast: (/** @type {any[]} */ ...args) => toasts.push(args) };
    assert.equal(await resolveShoppingTarget([]), null);
    assert.equal(toasts.length, 1);
    return toasts[0];
  };
  try {
    await withAccess(BEIDE, async () => {
      const [message, tone, ms, action] = await ask(false);
      assert.deepEqual([message, tone, ms], ['kitchen.noShoppingLists', 'warning', 5000], 'a missing list is no failure, and the toast stays long enough to read and choose');
      assert.equal(action.label, 'kitchen.createShoppingList');
      action.onClick();
      assert.deepEqual(went, ['/shopping']);
      assert.equal((await ask(true))[3], null, 'shopping switched off: the way out would be a dead end');
    });
  } finally {
    globalThis.window.yuvomi = yuvomi;
  }
});

test('every transfer into the shopping list asks for the target, locks its button, tells the kitchen bar, and can be undone', async () => {
  const { __test: pantry } = await import('../public/pages/pantry/index.ts');
  const stock = /** @type {any} */ ({ id: 41, name: 'Mehl', quantity: 0, min_quantity: 1, unit: 'kg' });
  const inDialog = async (/** @type {any} */ btn) => {
    const meal = mahlzeit();
    meals.state.meals = [meal];
    const panel = oeffne(() => meals.openMealModal({ mode: 'edit', date: meal.date, mealType: meal.meal_type, meal }), { '#transfer-list-select': String(LISTE.id) });
    Object.defineProperty(panel.element('#transfer-btn'), 'disabled', { get: () => btn.disabled, set: (v) => { btn.disabled = v; } });
    await panel.element('#transfer-btn').listeners.click();
  };
  /** Der Dialog nennt fehlende Listen selbst und geht nach dem Transfer zu: sein Knopf bleibt gesperrt. */
  const DIALOG = 'the meal dialog';
  /** @type {[string, (lists: any[]) => void, (btn: any) => Promise<void>][]} */
  const senders = [
    [DIALOG, (lists) => { meals.state.lists = lists; }, inDialog],
    ['meals', (lists) => { meals.state.lists = lists; }, (btn) => meals.transferMeal(11, btn)],
    ['recipes', (lists) => { recipes.state.lists = lists; }, (btn) => recipes.transferRecipe(rezept, btn)],
    ['pantry', (lists) => { /** @type {any} */ (pantry.state).lists = lists; }, (btn) => pantry.sendToShopping([stock], btn)],
  ];
  const stubs = /** @type {any} */ (globalThis);
  const [api, { yuvomi }, week] = [stubs.__apiStub, globalThis.window, meals.state.currentWeek];
  meals.state.currentWeek = '2026-09-21';
  meals.setContainerForTest({ querySelector: () => null, querySelectorAll: () => [] });
  try {
    for (const [name, setLists, send] of senders) {
      await withAccess({ ...BEIDE, pantry: 'write' }, async () => {
        /** @type {any[][]} */
        const toasts = [];
        /** @type {any[][]} */
        const posts = [];
        let refreshed = 0;
        stubs.__refreshKitchenBadges = () => { refreshed += 1; };
        /** @type {any} */
        let lists = [];
        const btn = { disabled: false, isConnected: true };
        const locked = /** @type {boolean[]} */ ([]);
        globalThis.window.yuvomi = { ...yuvomi, navigate() {}, isModuleDisabled: () => false, showToast: (/** @type {any[]} */ ...args) => toasts.push(args) };
        stubs.__apiStub = {
          get: async (/** @type {string} */ path) => ({ data: path === '/shopping' ? lists : [] }),
          post: async (/** @type {string} */ path, /** @type {any} */ body) => {
            posts.push([path, body]);
            locked.push(btn.disabled);
            return { data: { transferred: 2, added: 2, skipped: 0, added_ids: [31, 32], ingredient_ids: [] } };
          },
        };
        setLists(lists);
        if (name !== DIALOG) {
          await send(btn);
          assert.deepEqual([posts, toasts.map((x) => x[0])], [[], ['kitchen.noShoppingLists']], `${name}: without a list the shared answer, and nothing is sent`);
        }

        toasts.length = 0;
        lists = [LISTE];
        setLists(lists);
        await send(btn);
        assert.equal(posts.length, 1, name);
        assert.deepEqual([locked, btn.disabled], [[true], name === DIALOG], `${name}: locked while it runs, then free again`);
        assert.equal(refreshed, 1, `${name}: the number on the shopping tab is asked again`);
        assert.equal(toasts.length, 1, name);
        assert.match(toasts[0][0], /"list":"Wocheneinkauf"/, `${name}: the toast names the target`);
        assert.equal(typeof toasts[0][3], 'function', `${name}: and offers the undo`);
        await toasts[0][3]();
        assert.deepEqual(posts[1], ['/shopping/items/undo-transfer', { ids: [31, 32] }], `${name}: exactly what was added goes back`);
        assert.equal(refreshed, 2, `${name}: after the undo as well`);
      });
    }
  } finally {
    delete stubs.__refreshKitchenBadges;
    stubs.__apiStub = api;
    globalThis.window.yuvomi = yuvomi;
    Object.assign(meals.state, { lists: [], currentWeek: week, meals: [] });
    meals.setContainerForTest(null);
    recipes.state.lists = [];
    /** @type {any} */ (pantry.state).lists = [];
  }
});
