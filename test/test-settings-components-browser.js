/**
 * Module: settings components, browser suite (Phase 4 R1, step 2c-3)
 * Purpose: what the builders of public/settings/components.ts, the assignee menu and the
 *          place search of the weather sheets promise the sheets that use them, read from
 *          the drawn DOM: names, descriptions, states, and what a press does.
 * Run: npm run test:settings-components-browser (builds the test layout first, hangs in
 *      test:document-guards and in the CI job `renderer-browser`).
 *
 * Replaces the text readers of these files (test-frontend-audit.js, test-settings-navigation.js,
 * test-reminder-list-row-browser.js) and the two cases that drew them on a stand-in `document`,
 * where lit-html does not run.
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';

// The page-side `import(path)` calls are browser URLs (see test/test-component-harness.js).
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const BUILDERS = '/settings/components.js';
const HOOK = { timeout: 60_000 };

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness, { locale: 'de' });
}, { timeout: 120_000 });

afterEach(async () => {
  await components.clear();
  assert.deepEqual(components.takeErrors(), [], 'the page reported errors');
}, HOOK);

after(async () => { await harness?.close(); }, HOOK);

/** Waits for an expression in the page, up to three seconds; the assertion after it says what is missing. @param {string} expression */
const until = (expression) => components.page.waitForFunction(expression, { polling: 50, timeout: 3000 }).catch(() => {});

test('a disclosure says whether it is open and what it opens, and a press on it changes both', async () => {
  const read = () => components.page.evaluate(() => {
    const button = /** @type {HTMLButtonElement} */ (document.querySelector('#component-root button'));
    const panel = /** @type {HTMLElement} */ (document.getElementById(button.getAttribute('aria-controls') ?? ''));
    return { type: button.type, name: button.textContent?.trim(), open: button.getAttribute('aria-expanded'), shows: !panel.hidden,
      named: document.getElementById(panel.getAttribute('aria-labelledby') ?? '') === button, says: panel.textContent, sign: button.querySelectorAll('[data-lucide="chevron-down"][aria-hidden="true"], svg').length };
  });
  await components.render(BUILDERS, (root, mod) => {
    const line = document.createElement('p');
    line.textContent = 'Inhalt';
    root.append(mod.createDisclosure({ id: 'probe', summary: 'Konto <b>1</b>', content: line }));
  });
  const closed = { type: 'button', name: 'Konto <b>1</b>', open: 'false', shows: false, named: true, says: 'Inhalt', sign: 1 };
  assert.deepEqual(await read(), closed);
  await components.page.click('#component-root button');
  assert.deepEqual(await read(), { ...closed, open: 'true', shows: true });
  await components.page.click('#component-root button');
  assert.deepEqual(await read(), closed, 'and back');

  await components.render(BUILDERS, (root, mod) => { root.append(mod.createDisclosure({ id: 'probe', summary: 'x', content: 'y', expanded: true })); });
  assert.deepEqual([(await read()).open, (await read()).shows], ['true', true], 'open from the start where asked');
});

test('a setting row names its control and describes it, and keeps what described it before', async () => {
  const rows = await components.render(BUILDERS, (root, mod) => {
    const input = document.createElement('input');
    input.setAttribute('aria-describedby', 'before');
    const own = document.createElement('select');
    own.id = 'own';
    const wrapped = document.createElement('div');
    wrapped.append(document.createElement('textarea'));
    const text = document.createElement('span');
    text.textContent = 'nur Text';
    root.append(
      mod.createSettingRow({ label: 'Name <i>', description: 'Hinweis <i>', control: input }),
      mod.createSettingRow({ label: 'Art', control: own }),
      mod.createSettingRow({ label: 'Notiz', description: 'Lang', control: wrapped }),
      mod.createSettingRow({ label: 'Stand', description: 'Steht da', control: text }),
    );
    return [...root.children].map((row) => {
      const control = row.querySelector('input, select, textarea');
      const label = /** @type {HTMLLabelElement} */ (row.querySelector('.settings-setting-row__label'));
      const describes = (control?.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
      return {
        label: label.textContent, names: control ? label.control === control : label.tagName, id: control?.id === 'own' ? 'own' : Boolean(control?.id),
        kept: describes.includes('before'), described: describes.map((id) => document.getElementById(id)?.textContent).filter(Boolean),
        text: row.querySelector('.settings-setting-row__description')?.textContent ?? null,
      };
    });
  });
  assert.deepEqual(rows, [
    { label: 'Name <i>', names: true, id: true, kept: true, described: ['Hinweis <i>'], text: 'Hinweis <i>' },
    { label: 'Art', names: true, id: 'own', kept: false, described: [], text: null },
    { label: 'Notiz', names: true, id: true, kept: false, described: ['Lang'], text: 'Lang' },
    { label: 'Stand', names: 'DIV', id: false, kept: false, described: [], text: 'Steht da' },
  ]);
});

test('a setting row is the form row: label and text beside the control, with the classes both sheets of rules take', async () => {
  const row = await components.render(BUILDERS, (root, mod) => {
    root.append(mod.createSettingRow({ label: 'Name', description: 'Hinweis', control: document.createElement('input') }));
    const read = (/** @type {Element} */ el) => [...el.classList].join(' ');
    const [top] = root.children;
    return { row: read(top), parts: [...top.children].map(read), copy: [...top.children[0].children].map(read) };
  });
  assert.deepEqual(row, {
    row: 'settings-setting-row form-row',
    parts: ['settings-setting-row__copy form-row__copy', 'settings-setting-row__control form-row__control'],
    copy: ['settings-setting-row__label form-row__label', 'settings-setting-row__description form-row__description'],
  });
});

test('a status summary has a heading of the asked level, its state, its details and its action', async () => {
  const [plain, full] = /** @type {unknown[]} */ (await components.render(BUILDERS, (root, mod) => {
    const action = document.createElement('button');
    action.textContent = 'Los';
    root.append(
      mod.createStatusSummary({ title: 'Konto', status: 'Verbunden', tone: 'quatsch' }),
      mod.createStatusSummary({ title: 'T <b>', status: 'S <b>', tone: 'danger', level: 2, details: ['eins <b>', { key: 'sync', text: 'zwei' }], action }),
    );
    return [...root.children].map((el) => ({
      tone: el.className.replace(/.*--/, ''), heading: el.querySelector('h2, h3')?.tagName, title: el.querySelector('h2, h3')?.textContent, status: el.querySelector('p')?.textContent,
      details: [...el.querySelectorAll('li')].map((li) => [li.textContent, li.dataset.key ?? null]), lists: el.querySelectorAll('ul').length,
      action: el.querySelector('.settings-status-summary__action')?.firstElementChild === action,
    }));
  }));
  assert.deepEqual(plain, { tone: 'neutral', heading: 'H3', title: 'Konto', status: 'Verbunden', details: [], lists: 0, action: false }, 'an unknown tone is neutral');
  assert.deepEqual(full, { tone: 'danger', heading: 'H2', title: 'T <b>', status: 'S <b>', details: [['eins <b>', null], ['zwei', 'sync']], lists: 1, action: true });
});

test('an info list draws a line per entry: text, a node, code, a tone, and nothing for an empty entry', async () => {
  const rows = await components.render(BUILDERS, (root, mod) => {
    const node = document.createElement('a');
    node.textContent = 'Weg';
    const own = document.createElement('p');
    own.textContent = 'eigene Zeile';
    root.append(mod.createInfoList([
      { label: 'Stand <b>', value: 'gut <b>', tone: 'success' }, null, { label: 'Ziel', value: node, tone: 'quatsch' },
      { label: 'Adresse', value: 'https://x.example', code: true }, { label: 'Zahl', value: 0 }, own,
    ]));
    return [...(root.firstElementChild?.children ?? [])].map((row) => (row === own ? 'own' : [
      row.children[0].textContent, row.children[1].textContent, row.children[1].firstElementChild?.tagName ?? null,
      [...row.children[1].classList].filter((c) => c.includes('--')).join(),
    ]));
  });
  assert.deepEqual(rows, [
    ['Stand <b>', 'gut <b>', null, 'settings-info-value--success'], ['Ziel', 'Weg', 'A', ''],
    ['Adresse', 'https://x.example', 'CODE', ''], ['Zahl', '0', null, ''], 'own',
  ]);
});

test('a retry state is announced, and its button waits for the attempt, also for one that fails', async () => {
  await components.render(BUILDERS, (root, mod) => {
    const win = /** @type {any} */ (window);
    win.__tries = 0;
    root.append(mod.createRetryState({ message: 'Ging nicht <b>', onRetry: () => { win.__tries += 1; return new Promise((_resolve, reject) => { win.__fail = () => reject(new Error('again')); }); } }));
  });
  const read = () => components.page.evaluate(() => ({
    says: document.querySelector('#component-root [role="alert"]')?.textContent, button: document.querySelector('#component-root button')?.textContent,
    waits: document.querySelector('#component-root button')?.matches(':disabled'), tries: /** @type {any} */ (window).__tries,
  }));
  assert.deepEqual(await read(), { says: 'Ging nicht <b>', button: 'Erneut versuchen', waits: false, tries: 0 });
  await components.page.click('#component-root button');
  assert.deepEqual([(await read()).waits, (await read()).tries], [true, 1]);
  await components.page.evaluate(() => /** @type {any} */ (window).__fail());
  await until('!document.querySelector("#component-root button").disabled');
  assert.equal((await read()).waits, false, 'it can be pressed again');
  const errors = components.takeErrors();
  assert.ok(errors.length === 1 && errors[0].includes('[Settings] Retry failed'), errors.join('\n'));
});

test('the assignee menu names who applies, offers everyone, and saves a press; a failed save takes it back', async () => {
  components.stub('GET', '/api/v1/family/members', { data: [{ id: 1, display_name: 'Anna Muster' }, { id: 2, display_name: 'Ben Muster' }] });
  await components.render('/settings/assignee-menu.js', (root, mod) => {
    const win = /** @type {any} */ (window);
    win.__saves = [];
    const host = document.createElement('div');
    root.append(mod.buildAssigneeMenu({
      currentIds: [2], host, id: 'who', triggerClass: 'probe',
      save: async (/** @type {number[]} */ ids) => { win.__saves.push(ids.join()); if (!ids.includes(2)) throw new Error('no'); },
      onSaved: () => win.__saves.push('saved'), onError: () => win.__saves.push('failed'),
    }), host);
    const button = /** @type {HTMLButtonElement} */ (root.querySelector('#who'));
    win.__before = { ids: button.dataset.assigneeIds, waits: button.disabled };
  });
  await until('!document.querySelector("#who").disabled');
  const read = () => components.page.evaluate(() => {
    const button = /** @type {HTMLButtonElement} */ (document.querySelector('#who'));
    const panel = /** @type {HTMLElement} */ (document.getElementById(button.getAttribute('popovertarget') ?? ''));
    return {
      says: button.textContent?.trim(), name: button.getAttribute('aria-label'), ids: button.dataset.assigneeIds, opens: [button.type, button.getAttribute('aria-haspopup'), panel.getAttribute('role'), panel.hasAttribute('popover')].join(),
      people: [...panel.querySelectorAll('[role="menuitemcheckbox"]')].map((el) => [el.textContent?.trim(), el.getAttribute('aria-checked')].join()),
      signs: [button.querySelectorAll('[data-lucide], svg').length, panel.querySelectorAll('[data-lucide], svg').length],
      ownClass: button.classList.contains('probe'),
    };
  });
  const press = async (/** @type {number} */ id, /** @type {string} */ last) => {
    await components.page.evaluate((who) => /** @type {HTMLElement} */ (document.querySelector(`[data-user-id="${who}"]`)).click(), id);
    await until(`window.__saves.at(-1) === ${JSON.stringify(last)}`);
  };
  assert.deepEqual(await components.page.evaluate('window.__before'), { ids: '2', waits: true }, 'the stored choice stands before the people are there');
  const first = await read();
  assert.match(first.name ?? '', /: Ben Muster$/, 'the name says it in full');
  assert.deepEqual({ ...first, name: null }, {
    says: 'Ben', name: null, ids: '2', opens: 'button,menu,menu,true', people: ['Anna Muster,false', 'Ben Muster,true'], signs: [2, 4], ownClass: true,
  });
  await press(1, 'saved');
  const both = await read();
  assert.deepEqual([both.says, both.ids, both.people], ['Ben, Anna', '2,1', ['Anna Muster,true', 'Ben Muster,true']], 'who comes later stands behind');
  await press(2, 'failed');
  assert.deepEqual([(await read()).ids, (await read()).people], ['2,1', both.people], 'the failed one is taken back');
});

// Replaces: test-weather-settings-ui.js "Ortssuche: ein erfolgreicher neuer Versuch raeumt den alten Feldfehler".
test('a place search that fails says so at its field; the next one clears it and offers its hits, and a press takes one', async () => {
  const GEOCODE = '/api/v1/weather/geocode';
  components.stub('GET', GEOCODE, { data: null, reason: 'upstream_error' });
  await components.render('/settings/weather-location.js', async (root, mod, litDraw) => {
    const { draw } = await import(litDraw);
    draw(root, mod.weatherLocationFields({ scope: 'w', values: {} }));
    mod.bindWeatherLocationEvents(root, 'w');
    /** @type {HTMLInputElement} */ (root.querySelector('#w-place')).value = 'Halle';
  }, '/utils/lit-draw.js');
  const read = () => components.page.evaluate(() => {
    const value = (/** @type {string} */ sel) => /** @type {HTMLInputElement} */ (document.querySelector(sel)).value;
    const list = /** @type {HTMLElement} */ (document.querySelector('#w-place-results'));
    return {
      wrong: document.querySelector('#w-place')?.getAttribute('aria-invalid') === 'true', shows: !list.hidden,
      hits: [...list.querySelectorAll('li > button[type="button"]')].map((el) => [...el.children].map((part) => part.textContent)),
      taken: [value('#w-lat'), value('#w-lon'), value('#w-city')], back: document.activeElement?.id,
    };
  });
  await components.page.click('#w-place-btn');
  await until('document.querySelector("#w-place").getAttribute("aria-invalid") === "true"');
  const failed = await read();
  assert.deepEqual([failed.wrong, failed.shows, failed.hits], [true, false, []]);

  components.stub('GET', GEOCODE, { data: [
    { name: 'Halle <b>', latitude: 51.48, longitude: 11.97, country: 'Deutschland', admin1: 'Sachsen-Anhalt' }, { name: 'Halle', latitude: 50.7333, longitude: 4.2333 },
  ] });
  await components.page.click('#w-place-btn');
  await until('!document.querySelector("#w-place-results").hidden');
  const found = await read();
  assert.deepEqual([found.wrong, found.shows], [false, true], 'the error of the first attempt is gone');
  assert.deepEqual(found.hits, [['Halle <b>', 'Sachsen-Anhalt, Deutschland'], ['Halle']], 'a hit without a place of its own has one line');
  await components.page.click('#w-place-results button');
  const taken = await read();
  assert.deepEqual([taken.taken, taken.shows, taken.hits, taken.back], [['51.4800', '11.9700', 'Halle <b>'], false, [], 'w-place']);
});

test('pairing a device shows its code as a picture with a name, as text and as a link', async () => {
  const PICTURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  components.stub('GET', '/api/v1/auth/devices', { data: [] });
  components.stub('POST', '/api/v1/auth/devices/pair', { data: { code: 'acdefghjk3', link: 'yuvomi://pair?code=ACDEFGHJK3', qr: PICTURE } });
  await components.render('/settings/signed-in-devices.js', (root, mod) => {
    root.insertAdjacentHTML('beforeend', mod.signedInDevicesCardHtml());
    mod.bindSignedInDevices(root);
  });
  assert.deepEqual(await components.query('#device-pairing-qr img'), [], 'no picture before there is a code');
  await components.page.click('#device-pair-btn');
  await until('!document.querySelector("#device-pairing").hidden');
  const shown = await components.page.evaluate(() => {
    const pictures = /** @type {NodeListOf<HTMLImageElement>} */ (document.querySelectorAll('#device-pairing-qr img'));
    return { pictures: [...pictures].map((el) => [el.src, el.alt.length > 10, el.width, el.height]), code: document.querySelector('#device-pairing-code')?.textContent, link: document.querySelector('#device-pairing-open')?.getAttribute('href') };
  });
  assert.deepEqual(shown, { pictures: [[PICTURE, true, 200, 200]], code: 'ACDEF GHJK3', link: 'yuvomi://pair?code=ACDEFGHJK3' });
});

// Replaces the two cases of #1909 in test-settings-navigation.js that drew the card on a stand-in document.
const ACCOUNTS = '/api/v1/recipe-providers/accounts';
const STATUS = '/api/v1/recipe-providers/status'; // the list the card is drawn from
const ACCOUNT = { id: 7, provider: 'mealie', name: 'Kueche', baseUrl: 'https://mealie.example', enabled: 1, lastSync: null, lastError: null, recipeCount: 3 };
/** Draws the kitchen sheet with one recipe service. @param {Record<string, unknown>} [fields] */
const kitchen = async (fields = {}) => {
  components.stub('GET', STATUS, { data: [{ ...ACCOUNT, ...fields }] });
  await components.render('/settings/pages/modules-kitchen.js', async (root, mod) => {
    const win = /** @type {any} */ (window);
    win.__toasts = [];
    for (const id of ['toast-container-polite', 'toast-container-assertive']) {
      document.getElementById(id)?.remove();
      const region = Object.assign(document.createElement('div'), { id });
      document.body.append(region);
      new MutationObserver((records) => records.forEach(({ addedNodes }) => addedNodes.forEach((node) => {
        const el = /** @type {Element} */ (node);
        if (el.classList?.contains('toast')) win.__toasts.push([el.querySelector('span')?.textContent, [...el.classList].find((name) => name.startsWith('toast--'))?.slice('toast--'.length)]);
      }))).observe(region, { childList: true });
    }
    await mod.render(root, { user: { id: 1, role: 'admin' } });
  });
};
const card = () => components.page.evaluate(() => ({
  text: document.querySelector('#recipe-provider-accounts')?.textContent ?? '', toasts: /** @type {any} */ (window).__toasts,
  waits: [...document.querySelectorAll('#recipe-provider-accounts button')].filter((el) => el.matches(':disabled')).length,
}));
/** Presses a button of the card by its words. @param {string} words */
const pressCard = (words) => components.page.evaluate((name) => {
  const button = [...document.querySelectorAll('#recipe-provider-accounts button')].find((el) => el.textContent?.trim() === name);
  if (!button) throw new Error(`no button "${name}"`);
  /** @type {HTMLElement} */ (button).click();
}, words);

test('#1909: the card of a recipe service says a failed sync, switch or removal in the words of the app', async () => {
  const SERVER = { error: 'Server sentence, English' };
  const GONE = { ...SERVER, reason: 'recipe_providers_account_not_found' };
  const FRESH = { data: [{ ...ACCOUNT, name: 'Frisch geladen' }] };
  for (const [words, method, path, general] of [
    ['Jetzt synchronisieren', 'POST', `${ACCOUNTS}/7/sync`, 'Sync fehlgeschlagen.'],
    ['Deaktivieren', 'PATCH', `${ACCOUNTS}/7`, 'Ein Fehler ist aufgetreten.'],
  ]) {
    await kitchen();
    components.stub(method, path, SERVER, 500);
    components.stub('GET', STATUS, FRESH);
    await pressCard(words);
    await until('window.__toasts.length && !document.querySelector("#recipe-provider-accounts button:disabled")');
    const general500 = await card();
    assert.deepEqual([general500.toasts, general500.waits], [[[general, 'danger']], 0], `${words}: the general sentence, and the button works again`);
    assert.ok(general500.text.includes('Kueche'), `${words}: the list is not asked for again without a reason`);

    components.stub(method, path, GONE, 404);
    await pressCard(words);
    await until('document.querySelector("#recipe-provider-accounts").textContent.includes("Frisch geladen")');
    const gone = await card();
    assert.deepEqual(gone.toasts.slice(1), [['Dieses Rezeptdienst-Konto gibt es nicht mehr.', 'danger']], `${words}: the sentence of the case`);
    assert.ok(gone.text.includes('Frisch geladen'), `${words}: the list comes fresh`);
  }

  // Removing what another admin has removed already is done, not failed.
  const remove = async () => {
    await pressCard('Löschen');
    await until('document.querySelector("dialog.modal-overlay .btn--danger")');
    await components.page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('dialog.modal-overlay .btn--danger')).click());
    await until('window.__toasts.length');
    // The next removal asks again: its question must not be mistaken for this one, which fades out.
    await until('!document.querySelector("dialog.modal-overlay")');
  };
  await kitchen();
  components.stub('DELETE', `${ACCOUNTS}/7`, SERVER, 500);
  await remove();
  assert.deepEqual((await card()).toasts, [['Ein Fehler ist aufgetreten.', 'danger']]);
  await kitchen();
  components.stub('DELETE', `${ACCOUNTS}/7`, GONE, 404);
  components.stub('GET', STATUS, FRESH);
  await remove();
  await until('document.querySelector("#recipe-provider-accounts").textContent.includes("Frisch geladen")');
  const removed = await card();
  assert.deepEqual([removed.toasts, removed.text.includes('Frisch geladen')], [[['Rezeptdienst-Konto gelöscht.', 'success']], true]);
  assert.ok(components.takeErrors().every((line) => /status of (404|500)/.test(line)));
});

test('#1909: the card of a recipe service names the cause of the last failure, never the raw text', async () => {
  const RAW = 'getaddrinfo ENOTFOUND mealie.internal';
  const UNKNOWN = 'Der Abgleich ist gescheitert. Die Ursache steht im Server-Log.';
  for (const [fields, sentence] of /** @type {Array<[Record<string, unknown>, string]>} */ ([
    [{ lastErrorReason: 'recipe_providers_sync_auth_failed' }, 'Der Rezeptdienst lehnt den API-Token ab.'],
    [{ lastErrorReason: 'recipe_providers_sync_wrong_url' }, 'Unter der Server-URL antwortet kein Rezeptdienst.'],
    [{ lastErrorReason: 'recipe_providers_sync_http_status', lastErrorParams: { status: 502 } }, 'mit einem Fehler geantwortet (Status 502).'],
    [{ lastErrorReason: 'recipe_providers_sync_timeout' }, 'nicht rechtzeitig geantwortet.'],
    [{ lastErrorReason: 'recipe_providers_sync_unreachable' }, 'Der Rezeptdienst ist nicht erreichbar.'],
    [{ lastErrorReason: 'recipe_providers_sync_certificate' }, 'Das Zertifikat des Rezeptdienstes wird nicht anerkannt'],
    [{ lastErrorReason: 'recipe_providers_sync_bad_response' }, 'ließ sich nicht lesen oder war zu groß.'],
    [{ lastErrorReason: 'recipe_providers_private_network' }, 'Die Server-URL zeigt auf ein privates oder lokales Netz.'],
    // No stored case, an unknown one, or one without its number: the general sentence.
    [{}, UNKNOWN], [{ lastErrorReason: null, lastErrorParams: null }, UNKNOWN], [{ lastErrorReason: 'recipe_providers_sync_mystery' }, UNKNOWN],
    [{ lastErrorReason: 'recipe_providers_sync_http_status' }, UNKNOWN],
    [{ lastErrorReason: 'recipe_providers_sync_http_status', lastErrorParams: { status: '502' } }, UNKNOWN],
  ])) {
    await kitchen({ lastSync: '2026-10-19T08:00:00Z', lastError: RAW, ...fields });
    const { text } = await card();
    const name = JSON.stringify(fields);
    assert.ok(text.includes('Letzter Sync-Fehler: ') && text.includes(sentence), `${name}: the card says "${sentence}", saw: ${text}`);
    assert.ok(!text.includes(RAW), `${name}: the raw text stays off the card`);
    assert.ok(text.includes('Nicht verbunden'), `${name}: the state stays "not connected"`);
  }
  await kitchen({ lastSync: '2026-10-19T08:00:00Z' });
  const { text } = await card();
  assert.deepEqual([text.includes('Letzter Sync-Fehler'), text.includes('Nicht verbunden'), text.includes('Verbunden')], [false, false, true], 'without a failure there is no such line');
});
