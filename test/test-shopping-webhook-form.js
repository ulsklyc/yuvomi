/**
 * Modul: Formular fuer den Einkaufs-Webhook (#2509)
 * Zweck: Das Webhook-Formular haengt nirgends an Push (#2509-Review, Punkt 3):
 *        `setupShoppingWebhookForm` ist eine eigene Funktion, VOR dem fruehen
 *        Rueckgabe von `render()` fuer `!pushSupported()` gerufen - das
 *        Formular muss also auch dann funktionieren, wenn Push ueberhaupt
 *        nicht verfuegbar ist (plaines http://, iOS ohne installierte App),
 *        weil nichts in dieser Funktion `pushSupported()` je liest. Vormals
 *        Teil von test-notification-channel-form.js (bis zur Aufteilung des
 *        Kanal-Formulars in test-settings-modules-browser.js, #3589); diese
 *        Faelle riefen schon zuvor `setupShoppingWebhookForm` ueber einen
 *        eigenen DOM-Ausschnitt auf, unabhaengig vom Sheet-Harness.
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-shopping-webhook-form.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml } from './fake-dom.js';

const { __test } = await import('../public/settings/pages/notifications.ts');
const { setupShoppingWebhookForm } = __test;
// @ts-expect-error der Loader loest absolute Pfade auf (test-browser-loader.mjs); tsc kennt sie nicht (TS2307)
const { api } = await import('/api.js');

function webhookFormRoot() {
  return parseHtml(`
    <form id="shopping-webhook-form" novalidate>
      <input type="url" id="shopping-webhook-url" class="form-input">
      <button type="submit" class="btn btn--primary">Save</button>
      <p id="shopping-webhook-status" role="status" aria-live="polite"></p>
    </form>
  `);
}

test('Webhook-Formular: laedt die Adresse und aktiviert Speichern, unabhaengig von Push', async () => {
  const root = webhookFormRoot();
  const original = api.get;
  try {
    api.get = async (/** @type {string} */ path) => (path === '/shopping/webhook' ? { data: { url: 'https://n8n.example.com/hook' } } : { data: {} });
    await setupShoppingWebhookForm(/** @type {any} */ (root));
    const input = /** @type {any} */ (root.querySelector('#shopping-webhook-url'));
    const saveBtn = /** @type {any} */ (root.querySelector('button[type="submit"]'));
    assert.equal(input.value, 'https://n8n.example.com/hook');
    assert.equal(saveBtn.disabled, false, 'Speichern bleibt nicht gesperrt, sobald die Adresse geladen ist');
  } finally {
    api.get = original;
  }
});

test('Webhook-Formular: ein fehlgeschlagenes Laden nennt seinen Satz, gibt Speichern wieder frei, UND das Formular bleibt bedienbar (sonst liesse sich eine erste Adresse nie eintragen)', async () => {
  const root = webhookFormRoot();
  const originalGet = api.get;
  const originalPut = api.put;
  try {
    api.get = async () => { throw Object.assign(new Error('x'), { data: { error: 'x', code: 500 } }); };
    await setupShoppingWebhookForm(/** @type {any} */ (root));
    const saveBtn = /** @type {any} */ (root.querySelector('button[type="submit"]'));
    const status = /** @type {any} */ (root.querySelector('#shopping-webhook-status'));
    assert.equal(saveBtn.disabled, false);
    assert.equal(status.textContent, 'common.errorGeneric');

    // Der eigentliche Fund: ohne den Zuhoerer unten wirkt ein Tipp auf das
    // (wieder freigegebene) Save nach einem fehlgeschlagenen Laden einfach
    // gar nichts - weder PUT noch Statuswechsel.
    /** @type {any} */
    let put;
    api.put = async (/** @type {string} */ path, /** @type {unknown} */ body) => { put = { path, body }; return { data: {} }; };
    const input = /** @type {any} */ (root.querySelector('#shopping-webhook-url'));
    input.value = 'https://n8n.example.com/hook';
    const form = /** @type {any} */ (root.querySelector('#shopping-webhook-form'));
    form.requestSubmit();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(put, { path: '/shopping/webhook', body: { url: 'https://n8n.example.com/hook' } },
      'das Formular bleibt nach einem fehlgeschlagenen Laden bedienbar');
  } finally {
    api.get = originalGet;
    api.put = originalPut;
  }
});

test('Webhook-Formular: Absenden schickt PUT mit der getrimmten Adresse und meldet den Erfolg', async () => {
  const root = webhookFormRoot();
  const originalGet = api.get;
  const originalPut = api.put;
  /** @type {any} */
  let put;
  try {
    api.get = async () => ({ data: { url: '' } });
    api.put = async (/** @type {string} */ path, /** @type {unknown} */ body) => { put = { path, body }; return { data: {} }; };
    await setupShoppingWebhookForm(/** @type {any} */ (root));
    const input = /** @type {any} */ (root.querySelector('#shopping-webhook-url'));
    const status = /** @type {any} */ (root.querySelector('#shopping-webhook-status'));
    input.value = '  https://n8n.example.com/hook  ';
    const form = /** @type {any} */ (root.querySelector('#shopping-webhook-form'));
    form.requestSubmit();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(put, { path: '/shopping/webhook', body: { url: 'https://n8n.example.com/hook' } });
    assert.equal(status.textContent, 'settings.shoppingWebhookSaved');
  } finally {
    api.get = originalGet;
    api.put = originalPut;
  }
});

test('Webhook-Formular: ein leeres Feld beim Speichern schickt null (loeschen), nicht einen leeren String', async () => {
  const root = webhookFormRoot();
  const originalGet = api.get;
  const originalPut = api.put;
  /** @type {any} */
  let put;
  try {
    api.get = async () => ({ data: { url: 'https://n8n.example.com/hook' } });
    api.put = async (/** @type {string} */ path, /** @type {unknown} */ body) => { put = { path, body }; return { data: {} }; };
    await setupShoppingWebhookForm(/** @type {any} */ (root));
    const input = /** @type {any} */ (root.querySelector('#shopping-webhook-url'));
    input.value = '   ';
    const form = /** @type {any} */ (root.querySelector('#shopping-webhook-form'));
    form.requestSubmit();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(put, { path: '/shopping/webhook', body: { url: null } });
  } finally {
    api.get = originalGet;
    api.put = originalPut;
  }
});

test('Webhook-Formular: eine ungueltige Adresse bekommt ihren eigenen Satz, nicht den Servertext direkt (#1909)', async () => {
  const root = webhookFormRoot();
  const originalGet = api.get;
  const originalPut = api.put;
  try {
    api.get = async () => ({ data: { url: '' } });
    api.put = async () => { throw Object.assign(new Error('Server sentence.'), { data: { error: 'Server sentence.', code: 400, reason: 'shopping_webhook_url_invalid' } }); };
    await setupShoppingWebhookForm(/** @type {any} */ (root));
    const input = /** @type {any} */ (root.querySelector('#shopping-webhook-url'));
    input.value = 'not-a-url';
    const form = /** @type {any} */ (root.querySelector('#shopping-webhook-form'));
    form.requestSubmit();
    await Promise.resolve();
    await Promise.resolve();
    const status = /** @type {any} */ (root.querySelector('#shopping-webhook-status'));
    assert.notEqual(status.textContent, 'Server sentence.', 'der Servertext landet nicht direkt in der Oberflaeche (#1909)');
    assert.equal(status.textContent, 'settings.shoppingWebhookUrlInvalid');
  } finally {
    api.get = originalGet;
    api.put = originalPut;
  }
});

test('Webhook-Formular: ein unbekannter Ablehnungsgrund faellt auf den allgemeinen Satz zurueck', async () => {
  const root = webhookFormRoot();
  const originalGet = api.get;
  const originalPut = api.put;
  try {
    api.get = async () => ({ data: { url: '' } });
    api.put = async () => { throw Object.assign(new Error('Server sentence.'), { data: { error: 'Server sentence.', code: 502 } }); };
    await setupShoppingWebhookForm(/** @type {any} */ (root));
    const input = /** @type {any} */ (root.querySelector('#shopping-webhook-url'));
    input.value = 'https://n8n.example.com/hook';
    const form = /** @type {any} */ (root.querySelector('#shopping-webhook-form'));
    form.requestSubmit();
    await Promise.resolve();
    await Promise.resolve();
    const status = /** @type {any} */ (root.querySelector('#shopping-webhook-status'));
    assert.equal(status.textContent, 'common.errorGeneric');
  } finally {
    api.get = originalGet;
    api.put = originalPut;
  }
});
