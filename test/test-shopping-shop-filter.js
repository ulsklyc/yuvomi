/**
 * Modul: Laden-Filter-Test
 * Zweck: Der gemerkte Laden-Filter einer Liste, wenn der Laden auf einem anderen
 *        Geraet geloescht wurde (#4148)
 * Ausfuehren: npm run test:shopping-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withShopping, listRow, itemRow } from './shopping-harness.js';

const BEIM_BAECKER = itemRow({ id: 5, name: 'Brot', planned_store_id: 10 });

/** Die Ids der gezeichneten Zeilen. @param {any} c */
const rowIds = (c) => [...c.querySelectorAll('.shopping-item[data-item-id]')].map((/** @type {any} */ el) => Number(el.getAttribute('data-item-id')));

test('Laden-Filter (#4148): ein anderswo geloeschter Laden laesst die gefilterte Liste nicht leer', async () => {
  const stores = [{ id: 10, name: 'Bäcker' }, { id: 30, name: 'Eisenwaren' }];
  /** @type {any} */
  const schrauben = itemRow({ id: 8, list_id: 2, name: 'Schrauben', planned_store_id: 30 });
  let fails = false;
  await withShopping({
    lists: [listRow(), listRow({ id: 2, name: 'Baumarkt' })],
    items: [BEIM_BAECKER, schrauben],
    answers: { '/shopping/stores': async () => {
      if (fails) throw new Error('kein Netz');
      return { data: structuredClone(stores) };
    } },
  }, async (page) => {
    const c = page.container;
    const asked = () => page.asked.filter((/** @type {string} */ p) => p === '/shopping/stores').length;
    const filterThenLeave = async () => {
      await page.shop.switchList(2, c);
      await page.quiet();
      await page.tap('[data-shop-filter="30"]');
      await page.shop.switchList(1, c);
      await page.quiet();
    };

    await filterThenLeave();
    const before = asked();
    await page.shop.switchList(2, c);
    await page.quiet();
    assert.equal(page.state.shopFilter, 30, 'Reichweite: der Filter der Liste ist gemerkt');
    assert.equal(asked(), before, 'ein Filter, der etwas trifft, kostet keine Anfrage');

    // Der Laden faellt anderswo weg: der Server nimmt dem Artikel seinen Plan.
    await page.shop.switchList(1, c);
    await page.quiet();
    stores.pop();
    schrauben.planned_store_id = null;
    fails = true;
    await page.shop.switchList(2, c);
    await page.quiet();
    assert.deepEqual(rowIds(c), [], 'Reichweite: ohne frische Laeden bleibt der Filter stehen');

    fails = false;
    await page.shop.refreshFromFeed(c, 2, new AbortController().signal);
    await page.quiet();
    assert.deepEqual(rowIds(c), [8], 'die naechste Auffrischung holt es nach');
    assert.equal(page.state.shopFilter, 'all');

    stores.push({ id: 30, name: 'Eisenwaren' });
    schrauben.planned_store_id = 30;
    await page.shop.refreshFromFeed(c, 2, new AbortController().signal);
    await page.quiet();
    await filterThenLeave();
    stores.pop();
    schrauben.planned_store_id = null;
    await page.shop.switchList(2, c);
    await page.quiet();
    assert.deepEqual(rowIds(c), [8], 'der Listenwechsel zeigt die Zeilen');
    assert.ok(!c.querySelector('[data-shop-filter="30"]'), 'der geloeschte Laden hat keinen Filter mehr');
  });
});
