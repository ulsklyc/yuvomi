/**
 * Tests: "Offene Artikel senden" im Listenmenue der Einkaufsseite (#2502).
 * Modul: public/pages/shopping/ (die echte render() ueber test/shopping-harness.js)
 *
 * Eigene Datei statt Teil von test-shopping-page.js (oxlint/max-lines, #2509-
 * Rebase): diese beiden Faelle sind die einzige Beruehrung der Seite mit dem
 * Webhook-Menueeintrag, unabhaengig vom Rest der Seite.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-shopping-webhook-page.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withShopping, itemRow } from './shopping-harness.js';

const BROT = itemRow({ id: 5, name: 'Brot', category: 'Backwaren', quantity: '2' });
const MILCH = itemRow({ id: 6, name: 'Milch', category: 'Milchprodukte' });

/** @param {Array<[string, string, unknown]>} bodies @param {string} method @param {string} path */
const sent = (bodies, method, path) => bodies.filter(([m, p]) => m === method && p === path).map(([, , b]) => b);

test('Listenmenue: "Offene Artikel senden" steht nur mit eingerichteter Adresse, schickt POST send-webhook und meldet die Anzahl (#2502)', async () => {
  await withShopping({
    items: [BROT, MILCH],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: false } } },
  }, async (page) => {
    page.menu('list-actions-menu');
    assert.equal(page.container.querySelector('[data-action="send-webhook"]'), null,
      'ohne eingerichtete Adresse bietet das Menue den Eintrag gar nicht an');
  });

  await withShopping({
    items: [BROT, MILCH],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => (path === '/shopping/1/send-webhook' ? { data: { items: 2 } } : { data: {} }),
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="send-webhook"]');
    assert.deepEqual(sent(page.bodies, 'POST', '/shopping/1/send-webhook'), [{}], 'genau eine Anfrage, ohne Koerper');
    assert.deepEqual(page.toasts.at(-1), ['shopping.sendWebhookSent{"count":2}', 'default']);
  });
});

test('Listenmenue: "Offene Artikel senden" uebersetzt den Ablehnungsgrund, nicht einen generischen Fehler; ein zweiter Tipp waehrend des Versands bleibt stumm (#2502)', async () => {
  const fehler = (/** @type {string | undefined} */ reason) => Object.assign(new Error('Server sentence.'), { data: { error: 'x', code: 422, reason } });

  await withShopping({
    items: [BROT],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => { if (path === '/shopping/1/send-webhook') throw fehler('shopping_webhook_unconfigured'); return { data: {} }; },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="send-webhook"]');
    assert.deepEqual(page.toasts.at(-1), ['shopping.sendWebhookUnconfigured', 'warning']);
  });

  await withShopping({
    items: [BROT],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => { if (path === '/shopping/1/send-webhook') throw fehler('shopping_webhook_private_network'); return { data: {} }; },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="send-webhook"]');
    assert.deepEqual(page.toasts.at(-1), ['shopping.sendWebhookPrivateNetwork', 'warning']);
  });

  // Ein unbekannter oder fehlender Grund (z.B. ein 502 "nicht erreichbar") faellt auf den allgemeinen Satz zurueck.
  await withShopping({
    items: [BROT],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => { if (path === '/shopping/1/send-webhook') throw fehler(undefined); return { data: {} }; },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="send-webhook"]');
    assert.deepEqual(page.toasts.at(-1), ['shopping.sendWebhookError', 'warning']);
  });

  // Waehrend eine Anfrage noch unterwegs ist, bleibt ein zweiter Tipp stumm (sendingWebhookListIds, events.ts).
  /** @type {(value: unknown) => void} */
  let resolvePending = () => {};
  const pending = new Promise((r) => { resolvePending = r; });
  await withShopping({
    items: [BROT],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => (path === '/shopping/1/send-webhook' ? pending : { data: {} }),
  }, async (page) => {
    page.menu('list-actions-menu');
    const el = /** @type {any} */ (page.container.querySelector('[data-action="send-webhook"]'));
    assert.ok(el, 'der Menueeintrag steht');
    el.click();
    el.click();
    resolvePending({ data: { items: 1 } });
    await page.quiet();
    assert.equal(sent(page.bodies, 'POST', '/shopping/1/send-webhook').length, 1, 'der zweite Tipp waehrend des Versands loest keine zweite Anfrage aus');
  });
});
