commit c0517808c1ebd813ecd5bdac825df571912ccbf5
Author: cblly <70096370+cblly@users.noreply.github.com>
Date:   Sun Dec 27 17:47:21 2026 +0000

    fix(shopping): price estimates follow the purchase history
    
    A trigger on the purchase history moves every list holding an unpriced item
    of that name. A write that moves another row's estimate on its own list says so
    in list_change, and the live refresh redraws the line of a repriced row.
    
    Refs #3280
    
    Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>

diff --git a/CHANGELOG.md b/CHANGELOG.md
index 8b95bebb6b..3fd26e5bf9 100644
--- a/CHANGELOG.md
+++ b/CHANGELOG.md
@@ -118,6 +118,9 @@ and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0
   twice on every change.
 
 ### Fixed
+- **Estimated prices follow the purchase history** (#3280). Recording, correcting or taking back a
+  purchase now updates the estimate and the totals on every open shopping list that has an item of
+  the same name without a price, including another row of the list you are editing.
 - **Moving a budget entry to Split Expenses offers the group's members** (#2592). The dialog could
   open before the members were loaded and then tick the whole household. A double tap or a retry in
   it now creates one split expense, and a failed save says so.
diff --git a/public/pages/shopping/live.ts b/public/pages/shopping/live.ts
index cefea35067..e76d58b3f4 100644
--- a/public/pages/shopping/live.ts
+++ b/public/pages/shopping/live.ts
@@ -10,7 +10,8 @@ import { clearItems } from './sync.ts';
 import { renderTabs } from './views/tabs.ts';
 import { updateCheckedActions } from './bulk.ts';
 import { renderListContent } from './views/list.ts';
-import { placeOrHold, updateItemRow, updateItemsList } from './views/placement.ts';
+import { placeOrHold, refreshItemMeta, updateItemRow, updateItemsList } from './views/placement.ts';
+import { renderShoppingSummary } from './views/summary.ts';
 import { loadLists, loadItems, switchList } from './data.ts';
 import type { ShoppingItem } from './types.ts';
 
@@ -35,9 +36,16 @@ const LIVE_POLL_MS = 10_000;
  * `after` das eigene Werk, und die naechste Abfrage laedt die Liste nicht
  * umsonst nach - das waeren sonst zwei Anfragen je Tab und Haken, auch fuer
  * den Tab, der den Haken gesetzt hat.
+ *
+ * Not for a write that moved the estimate of another row (`estimates_moved`,
+ * #3280): the page does not have that value, so it polls and reloads.
  */
 export function acknowledgeOwnChange(response: any) {
-  shopState._liveFeed?.acknowledge(response?.list_change);
+  const change = response?.list_change;
+  const feed = shopState._liveFeed;
+  // Twice: a poll already under way may have been answered before the write.
+  if (change?.estimates_moved) feed?.poll().then(() => feed.poll());
+  else feed?.acknowledge(change);
 }
 
 /**
@@ -60,6 +68,9 @@ export function acknowledgeOwnChange(response: any) {
  * Verglichen wird der SERVERSTAND vor und nach dem Laden, nicht das DOM: die
  * Seite haelt beides ohnehin deckungsgleich, und `updateItemRow` zeichnet die
  * Ueberlagerung mit der eigenen Absicht selbst (`checkedOf`).
+ *
+ * `repriced` (#3280): rows without a price of their own whose estimate moved.
+ * Only their second line is redrawn.
  */
 export function liveRefreshPlan(previous: ShoppingItem[], fresh: ShoppingItem[]) {
   const shape = (i: ShoppingItem) => JSON.stringify([
@@ -69,12 +80,14 @@ export function liveRefreshPlan(previous: ShoppingItem[], fresh: ShoppingItem[])
   const before = previous.map(shape).sort();
   const after  = fresh.map(shape).sort();
   if (before.length !== after.length || before.some((s, idx) => s !== after[idx])) {
-    return { rebuild: true, changed: [] };
+    return { rebuild: true, changed: [], repriced: [] };
   }
-  const checkedBefore = new Map(previous.map((i) => [i.id, i.is_checked]));
+  const old = new Map(previous.map((i) => [i.id, i]));
   return {
     rebuild: false,
-    changed: fresh.filter((i) => checkedBefore.get(i.id) !== i.is_checked),
+    changed: fresh.filter((i) => old.get(i.id)?.is_checked !== i.is_checked),
+    repriced: fresh.filter((i) => i.price_cents == null
+      && (old.get(i.id)?.estimated_price_cents ?? null) !== (i.estimated_price_cents ?? null)),
   };
 }
 
@@ -164,6 +177,8 @@ export async function refreshFromFeed(container: HTMLElement, listId: number | n
     placeOrHold(container, item.id);
   }
   if (plan.changed.length) updateCheckedActions(container);
+  for (const item of plan.repriced) refreshItemMeta(container, item);
+  if (plan.repriced.length) renderShoppingSummary(container);
 }
 
 /**
diff --git a/public/pages/shopping/test-hooks.ts b/public/pages/shopping/test-hooks.ts
index e62bb2bc17..adbb8ccfde 100644
--- a/public/pages/shopping/test-hooks.ts
+++ b/public/pages/shopping/test-hooks.ts
@@ -133,6 +133,7 @@ const testDoor = {
   wireLiveUpdates,
   acknowledgeOwnChange,
   getLiveFeedForTest: () => shopState._liveFeed,
+  setLiveFeedForTest: (feed: any) => { shopState._liveFeed = feed; },
   abortLiveUpdatesForTest: () => { shopState._liveController?.abort(); shopState._liveController = null; shopState._liveFeed = null; },
   // #1290: die Uebernahme aus dem Essensplan braucht auch `meals: write` -
   // Menue und Einstieg werden als Programm gefahren (test-kitchen-transfer-ui.js).
diff --git a/public/pages/shopping/views/placement.ts b/public/pages/shopping/views/placement.ts
index 30216785d4..c0bcad6058 100644
--- a/public/pages/shopping/views/placement.ts
+++ b/public/pages/shopping/views/placement.ts
@@ -294,12 +294,19 @@ export function refreshItemName(container: HTMLElement, item: ShoppingItem) {
 
   const meta = renderItemMeta(item);
   draw(nameEl, html`${item.name}${meta}`);
+  refreshItemMeta(container, item);
+}
+
+/** The second line of a row alone: quantity, price and tags. */
+export function refreshItemMeta(container: HTMLElement, item: ShoppingItem) {
+  const card = container.querySelector<HTMLElement>(`.shopping-item[data-item-id="${item.id}"]`);
+  if (!card) return;
 
   /* Die Metazeile trägt seit dem Zeilenschnitt ZWEI Dinge, Menge und Etiketten.
    * `metaEl.textContent = …` hätte die Etiketten dabei mitgelöscht - deshalb
    * greift die Menge ihren eigenen Knoten. Die Zeile selbst verschwindet nur,
    * wenn beides fehlt. */
-  const main = card!.querySelector<HTMLElement>('.list-row__main');
+  const main = card.querySelector<HTMLElement>('.list-row__main');
   const metaEl = main?.querySelector<HTMLElement>('.list-row__meta');
   const detailsMeta = renderItemDetailsMeta(item);
   const tags = renderItemTags(item.tags);
diff --git a/server/migrations/0307.ts b/server/migrations/0307.ts
new file mode 100644
index 0000000000..86b5fc5ee4
--- /dev/null
+++ b/server/migrations/0307.ts
@@ -0,0 +1,41 @@
+export default {
+    version: 313,
+    description: 'shopping: a changed purchase history moves the lists that estimate from it (#3280)',
+    // The estimate of an unpriced item is read from shopping_purchases by name,
+    // so a purchase recorded on one list changes what other lists show. As in
+    // v196 the rule lives in triggers, not in the routes. The name comparison is
+    // the one of ESTIMATED_PRICE_SQL (routes/shopping/core.ts).
+    //
+    // The UPDATE trigger only fires when a column the estimate reads changed:
+    // every save of a ticked item rewrites its purchase, and clearing checked
+    // items empties shopping_item_id.
+    up: `
+      CREATE INDEX idx_shopping_items_unpriced_name
+        ON shopping_items(name COLLATE NOCASE, list_id) WHERE price_cents IS NULL;
+
+      CREATE TRIGGER trg_shopping_purchases_change_ai AFTER INSERT ON shopping_purchases BEGIN
+        INSERT INTO shopping_list_changes (list_id, version)
+          SELECT DISTINCT list_id, 1 FROM shopping_items
+           WHERE price_cents IS NULL AND name = NEW.item_name COLLATE NOCASE
+          ON CONFLICT(list_id) DO UPDATE SET version = version + 1;
+      END;
+
+      CREATE TRIGGER trg_shopping_purchases_change_au AFTER UPDATE ON shopping_purchases
+        WHEN NEW.item_name IS NOT OLD.item_name OR NEW.price_cents IS NOT OLD.price_cents
+          OR NEW.purchased_at IS NOT OLD.purchased_at
+        BEGIN
+        INSERT INTO shopping_list_changes (list_id, version)
+          SELECT DISTINCT list_id, 1 FROM shopping_items
+           WHERE price_cents IS NULL
+             AND (name = NEW.item_name COLLATE NOCASE OR name = OLD.item_name COLLATE NOCASE)
+          ON CONFLICT(list_id) DO UPDATE SET version = version + 1;
+      END;
+
+      CREATE TRIGGER trg_shopping_purchases_change_ad AFTER DELETE ON shopping_purchases BEGIN
+        INSERT INTO shopping_list_changes (list_id, version)
+          SELECT DISTINCT list_id, 1 FROM shopping_items
+           WHERE price_cents IS NULL AND name = OLD.item_name COLLATE NOCASE
+          ON CONFLICT(list_id) DO UPDATE SET version = version + 1;
+      END;
+    `,
+  };
diff --git a/server/migrations/index.ts b/server/migrations/index.ts
index cfde963904..fc4b30a138 100644
--- a/server/migrations/index.ts
+++ b/server/migrations/index.ts
@@ -310,6 +310,7 @@ import m0303 from './0303.ts';
 import m0304 from './0304.ts';
 import m0305 from './0305.ts';
 import m0306 from './0306.ts';
+import m0307 from './0307.ts';
 
 export const MIGRATIONS = [
   m0001,
@@ -618,4 +619,5 @@ export const MIGRATIONS = [
   m0304,
   m0305,
   m0306,
+  m0307,
 ];
diff --git a/server/openapi/schemas/shopping.ts b/server/openapi/schemas/shopping.ts
index 4b0fbb9cc7..aa6837370d 100644
--- a/server/openapi/schemas/shopping.ts
+++ b/server/openapi/schemas/shopping.ts
@@ -75,6 +75,7 @@ export const shoppingSchemas = {
       list_id: { type: 'integer' },
       before: { type: 'integer', minimum: 0 },
       after: { type: 'integer', minimum: 0 },
+      estimates_moved: { type: 'boolean', description: 'Present when the write changed the estimated price of another unpriced item of this list: reload it.' },
     },
     required: ['list_id', 'before', 'after'],
   },
@@ -257,6 +258,7 @@ export const shoppingSchemas = {
           list_id: { type: 'integer' },
           before: { type: ['integer', 'null'], minimum: 0 },
           after: { type: ['integer', 'null'], minimum: 0 },
+          estimates_moved: { type: 'boolean' },
         },
         required: ['list_id', 'before', 'after'],
       },
diff --git a/server/routes/shopping/items.ts b/server/routes/shopping/items.ts
index 46155c7608..ad3615cbe5 100644
--- a/server/routes/shopping/items.ts
+++ b/server/routes/shopping/items.ts
@@ -50,6 +50,14 @@ function listVersion(listId: number) {
     .get(listId)?.version ?? null;
 }
 
+/** The estimate of every unpriced item of a list, by item id. */
+function unpricedEstimates(listId: number): Map<number, number | null> {
+  const rows = db.get()
+    .prepare(`SELECT id, ${ESTIMATED_PRICE_SQL} FROM shopping_items WHERE list_id = ? AND price_cents IS NULL`)
+    .all(listId) as { id: number; estimated_price_cents: number | null }[];
+  return new Map(rows.map((row) => [row.id, row.estimated_price_cents]));
+}
+
 /**
  * Einen Schreibvorgang mit der Laufnummer VOR und NACH ihm einrahmen.
  *
@@ -63,11 +71,21 @@ function listVersion(listId: number) {
  *
  * Kein Transaktionsrahmen noetig: die Aufrufe hier sind synchron, und ein
  * anderer Request kommt zwischen den beiden Lesungen nicht zum Zug.
+ *
+ * `estimates_moved` (#3280): the write changed what another unpriced row of this
+ * list is estimated at. The writer's page only knows its own row, so it has to
+ * reload instead of treating everything up to `after` as already shown.
  */
 function withListChange(listId: number, write: () => any) {
   const before = listVersion(listId);
+  const estimates = unpricedEstimates(listId);
   const result = write();
-  return { result, list_change: { list_id: Number(listId), before, after: listVersion(listId) } };
+  const moved = [...unpricedEstimates(listId)]
+    .some(([id, cents]) => estimates.has(id) && estimates.get(id) !== cents);
+  return {
+    result,
+    list_change: { list_id: Number(listId), before, after: listVersion(listId), ...(moved && { estimates_moved: true }) },
+  };
 }
 
 // --------------------------------------------------------
diff --git a/test/fixtures/openapi-fingerprint.json b/test/fixtures/openapi-fingerprint.json
index 2fac731e1c..1b946514e5 100644
--- a/test/fixtures/openapi-fingerprint.json
+++ b/test/fixtures/openapi-fingerprint.json
@@ -695,7 +695,7 @@
 ["schemas ShoppingListsResponse","a6e6eedae7d07f1c2ef2e19d103dc6be5f58f2d127d2adf14bc4a4586fd0254b"],
 ["schemas ShoppingListVersion","ca318229517b59cc5c8a3ed763f1db66d912303e69eb965d8bff333f543566f1"],
 ["schemas ShoppingListVersionsResponse","0e557bb022d54512900bd353ee367d7baf381a69ddfaa3d37194180f4f43a1a8"],
-["schemas ShoppingListChange","68131675b588dc203511e305604eeb852d6f339af5fd25bee10062587a1abc55"],
+["schemas ShoppingListChange","b44414b4afdee5b8ff2fbd64cf0bdfddd09da010afa1d71cfc1833fd044b3e1c"],
 ["schemas ShoppingCategory","19c8d2f04596d3f33020b2e1f7e3eba5ced211ee704d825dc4cdcfc0721e5c5a"],
 ["schemas ShoppingCategoriesResponse","88b84e691c1d93c33f2a150c1a39a87c315e77bab367c2b83f89d29b3dbaddc0"],
 ["schemas ShoppingSuggestion","1b1306bb38a2820898517eb2029460e4de97835ea7f0d5a61df1e3ed4731ef6a"],
@@ -708,7 +708,7 @@
 ["schemas ShoppingItemResponse","85cde4490d3f7114292365729ade4eeec0c98ceb6a1586eedbaeae1534cb7754"],
 ["schemas ShoppingItemDeleteResponse","ae9f7fadded70805304647b0a4e779fcdce19ad5b17e9cf56bbac3319767e0e0"],
 ["schemas ShoppingCheckedDeleteInput","de5397199a70e68a6a30f50223a89aedfb614b6d8f9d2049668e17814573e803"],
-["schemas ShoppingCheckedDeleteResponse","c0214eb401c629a326afd70c78d519383c1ca15194fb78d53cff9d3aa7090fc4"],
+["schemas ShoppingCheckedDeleteResponse","c7750fccfed2c48ea83f0ef11d6b41157318cec395db801e324be07e74bacf4f"],
 ["schemas FamilyMember","425913602f88351ba083c18bd9753cd0894b64fed243d6241c47d21d45546159"],
 ["schemas FamilyMemberReorderInput","86f5e15c5cfdad90e653bc834818216d91354b39dd9a3ca417c617f6b4527048"],
 ["schemas FamilyMembersResponse","6303ead3d99e42edeb146a88f0bbd8b2bc7ab2456a325413cf24cb66adfbe9aa"],
diff --git a/test/openapi-client-contract.json b/test/openapi-client-contract.json
index f3928ad86d..086a50ffd6 100644
--- a/test/openapi-client-contract.json
+++ b/test/openapi-client-contract.json
@@ -1671,7 +1671,8 @@
       "response 201.data.outbound_move_attempts",
       "response 201.data.outbound_move_by",
       "response 201.data.outbound_move_since",
-      "response 201.data.seen_on_server"
+      "response 201.data.seen_on_server",
+      "response 201.list_change.estimates_moved"
     ],
     "enums": [
       "response 201.data.is_checked = 0",
@@ -1712,7 +1713,8 @@
       "response 200.data.outbound_move_attempts",
       "response 200.data.outbound_move_by",
       "response 200.data.outbound_move_since",
-      "response 200.data.seen_on_server"
+      "response 200.data.seen_on_server",
+      "response 200.list_change.estimates_moved"
     ],
     "enums": [
       "response 200.data.is_checked = 0",
@@ -1727,7 +1729,9 @@
       "response 200.list_change.list_id",
       "response 200.ok"
     ],
-    "optional": [],
+    "optional": [
+      "response 200.list_change.estimates_moved"
+    ],
     "enums": [
       "response 200.ok = true"
     ]
@@ -1740,7 +1744,9 @@
       "response 200.list_change.before",
       "response 200.list_change.list_id"
     ],
-    "optional": [],
+    "optional": [
+      "response 200.list_change.estimates_moved"
+    ],
     "enums": []
   },
   "GET /api/v1/calendar": {
diff --git a/test/test-shopping-ux.js b/test/test-shopping-ux.js
index 492a4b742e..876a711186 100644
--- a/test/test-shopping-ux.js
+++ b/test/test-shopping-ux.js
@@ -1324,6 +1324,46 @@ test('liveRefreshPlan: ein neuer, fehlender, umbenannter oder umsortierter Artik
   assert.equal(__test.liveRefreshPlan([], []).rebuild, false, 'leer zu leer ist keine Bewegung');
 });
 
+test('liveRefreshPlan: a moved estimate of an unpriced row is redrawn, not rebuilt (#3280)', () => {
+  const row = (/** @type {object} */ extra = {}) => ({ ...milk(0), price_cents: null, estimated_price_cents: 199, ...extra });
+  const plan = __test.liveRefreshPlan([row(), bread(0)], [row({ estimated_price_cents: 299 }), bread(0)]);
+  assert.equal(plan.rebuild, false);
+  assert.deepEqual(plan.changed, []);
+  assert.deepEqual(plan.repriced.map((/** @type {{ id: number }} */ i) => i.id), [10]);
+  const gone = __test.liveRefreshPlan([row()], [row({ estimated_price_cents: null })]);
+  assert.deepEqual(gone.repriced.map((/** @type {{ id: number }} */ i) => i.id), [10], 'no purchase left');
+  const own = __test.liveRefreshPlan([row({ price_cents: 500 })], [row({ price_cents: 500, estimated_price_cents: 299 })]);
+  assert.deepEqual(own.repriced, [], 'a row with its own price shows that price');
+});
+
+test('refreshFromFeed: a moved estimate redraws the line of that row and the sum (#3280)', async () => {
+  resetShoppingState();
+  __test.state.lists = [listRow(0)];
+  __test.state.items = [{ ...milk(0), price_cents: null, estimated_price_cents: 199 }];
+  /** @type {any} */ (globalThis).__apiStub = {
+    get: async () => ({ data: [listRow(0)] }),
+    getWithSource: async () => ({ data: { data: [{ ...milk(0), price_cents: null, estimated_price_cents: 299 }] }, fromCache: false }),
+  };
+  /** @type {string[]} */
+  const asked = [];
+  const container = { querySelector: (/** @type {string} */ sel) => { asked.push(sel); return null; }, querySelectorAll: () => [] };
+  await __test.refreshFromFeed(container, 1, new AbortController().signal);
+  assert.ok(asked.includes('.shopping-item[data-item-id="10"]'), 'the row is looked up to be redrawn');
+  assert.ok(!asked.includes('#items-list'), 'no rebuild');
+  delete /** @type {any} */ (globalThis).__apiStub;
+});
+
+test('acknowledgeOwnChange: a write that moved other estimates is polled, not acknowledged (#3280)', async () => {
+  /** @type {string[]} */
+  const calls = [];
+  __test.setLiveFeedForTest({ acknowledge: () => calls.push('ack'), poll: async () => { calls.push('poll'); } });
+  __test.acknowledgeOwnChange({ list_change: { list_id: 1, before: 1, after: 3 } });
+  __test.acknowledgeOwnChange({ list_change: { list_id: 1, before: 3, after: 5, estimates_moved: true } });
+  await new Promise((r) => setTimeout(r, 0));
+  __test.setLiveFeedForTest(null);
+  assert.deepEqual(calls, ['ack', 'poll', 'poll']);
+});
+
 test('refreshFromFeed: die aktive Liste laedt Listen UND Artikel, eine andere nur die Listenzeile', async () => {
   resetShoppingState();
   __test.state.lists = [listRow(0), { id: 2, name: 'Baumarkt', item_total: 0, item_checked: 0 }];
diff --git a/test/test-shopping-versions.js b/test/test-shopping-versions.js
index 344c129324..c136e4af41 100644
--- a/test/test-shopping-versions.js
+++ b/test/test-shopping-versions.js
@@ -312,6 +312,100 @@ test('DELETE /shopping/items/:id: unbekannter Artikel bleibt 404', async () => {
   assert.equal(r.status, 404);
 });
 
+// --------------------------------------------------------------------------
+// The price estimate is read from the purchase history (#3280)
+// --------------------------------------------------------------------------
+const patch = async (/** @type {number} */ id, /** @type {object} */ body) => {
+  const r = await call('PATCH', `/shopping/items/${id}`, body);
+  assert.equal(r.status, 200);
+  return r.body;
+};
+const estimateOf = async (/** @type {number} */ listId, /** @type {number} */ itemId) => (await call('GET', `/shopping/${listId}/items`))
+  .body.data.find((/** @type {{ id: number }} */ i) => i.id === itemId).estimated_price_cents;
+/** Purchases of one second order by id; an older timestamp is not needed. */
+async function buy(/** @type {number} */ listId, /** @type {string} */ name, /** @type {number} */ cents) {
+  const { data } = await addItem(listId, name);
+  const answer = await patch(data.id, { is_checked: true, price_cents: cents });
+  return { id: data.id, answer };
+}
+
+test('a recorded, corrected, reopened or deleted purchase moves every list with an unpriced item of that name (#3280)', async () => {
+  const shop = await newList('Buy');
+  const other = await newList('Other');
+  const priced = await newList('Own price');
+  const unrelated = await newList('Unrelated');
+  const waiting = (await addItem(other, 'quark')).data;
+  const own = (await addItem(priced, 'Quark')).data;
+  await patch(own.id, { price_cents: 500 });
+  await addItem(unrelated, 'Quarkspeise');
+  const still = () => [versionOf(priced), versionOf(unrelated)];
+  const untouched = still();
+  const moves = async (/** @type {string} */ why, /** @type {number | null} */ expected, /** @type {() => Promise<unknown>} */ write) => {
+    const before = versionOf(other);
+    await write();
+    assert.ok(versionOf(other) > before, why);
+    assert.equal(await estimateOf(other, waiting.id), expected, why);
+  };
+
+  /** @type {any} */
+  let first;
+  /** @type {any} */
+  let second;
+  await moves('recorded', 199, async () => { first = await buy(shop, 'QUARK', 199); });
+  await moves('a later one', 249, async () => { second = await buy(shop, 'Quark', 249); });
+  await moves('corrected', 299, () => patch(second.id, { price_cents: 299 }));
+  await moves('reopened: the one before', 199, () => patch(second.id, { is_checked: false }));
+  await moves('ticked again', 299, () => patch(second.id, { is_checked: true }));
+  await moves('item deleted: the one before', 199, () => call('DELETE', `/shopping/items/${second.id}`));
+  await moves('price removed: none left', null, () => patch(first.id, { price_cents: null }));
+
+  assert.deepEqual(still(), untouched, 'an item with its own price or another name is not concerned');
+});
+
+test('a write that leaves the history as it was moves no other list (#3280)', async () => {
+  const shop = await newList('Same');
+  const other = await newList('Waits');
+  await addItem(other, 'Reis');
+  const { id } = await buy(shop, 'Reis', 120);
+  const before = versionOf(other);
+  await patch(id, { notes: 'only a note' });
+  assert.equal((await call('DELETE', `/shopping/${shop}/items/checked`)).body.deleted, 1);
+  await call('GET', `/shopping/${other}/items`);
+  await call('GET', '/shopping/versions');
+  assert.equal(versionOf(other), before, 'no reload for an unchanged history, none for reading');
+});
+
+test('the name is compared as the estimate compares it: ASCII case only (#3280)', async () => {
+  const shop = await newList('Umlaut');
+  const other = await newList('Umlaut 2');
+  const lower = (await addItem(other, 'öl')).data;
+  const before = versionOf(other);
+  await buy(shop, 'Öl', 300);
+  assert.equal(await estimateOf(other, lower.id), null);
+  assert.equal(versionOf(other), before);
+});
+
+test('list_change says when the write moved the estimate of another row of the same list (#3280)', async () => {
+  const list = await newList('Twice');
+  const waiting = (await addItem(list, 'Tofu')).data;
+  const { id, answer } = await buy(list, 'Tofu', 199);
+  assert.equal(answer.list_change.estimates_moved, true, 'the first purchase');
+  assert.equal((await patch(id, { price_cents: 299 })).list_change.estimates_moved, true, 'repriced');
+  assert.equal((await patch(id, { notes: 'x' })).list_change.estimates_moved, undefined, 'nothing moved');
+  assert.equal((await patch(waiting.id, { quantity: '2' })).list_change.estimates_moved, undefined);
+  assert.equal((await call('DELETE', `/shopping/items/${id}`)).body.list_change.estimates_moved, true, 'deleted');
+});
+
+test('clearing checked items says so when it records a purchase another row waits for (#3280)', async () => {
+  const list = await newList('Clear');
+  await addItem(list, 'Senf');
+  const { data } = await addItem(list, 'Senf');
+  // Priced and ticked past the route, so the clear is what records it (import, sync).
+  db.prepare('UPDATE shopping_items SET is_checked = 1, price_cents = 89 WHERE id = ?').run(data.id);
+  const r = await call('DELETE', `/shopping/${list}/items/checked`);
+  assert.equal(r.body.list_change.estimates_moved, true);
+});
+
 // --------------------------------------------------------------------------
 // 4. Der Backfill der Migration
 // --------------------------------------------------------------------------
