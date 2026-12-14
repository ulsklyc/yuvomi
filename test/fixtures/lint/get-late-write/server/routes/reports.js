// GET-LATE-WRITE fixture (F16): every line marked `late-N` must be reported once, every other
// line must stay silent. A GET route that writes after an await (directly, through a function of
// ../services/store.js, or in a token listener) carries refuseWhileRestoring.
import * as store from '../services/store.js';
import { refuseWhileRestoring } from '../middleware/restore-gate.js';

/** @type {{ get: (path: string, ...handlers: any[]) => void }} */
const router = { get: () => {} };
/** @type {{ prepare: (sql: string) => { sql: string, run: () => void, all: () => any[] } }} */
const db = { prepare: (sql) => ({ sql, run: () => {}, all: () => [] }) };

/** @param {string} id @returns {Promise<any[]>} */
async function loadRows(id) {
  return store.read(id);
}

router.get('/reports', async (/** @type {any} */ req, /** @type {any} */ res) => { // late-1
  const rows = await loadRows(req.params.id);
  store.markSeen(rows);
  res.json({ data: rows });
});

router.get('/reports/seen', async (/** @type {any} */ req, /** @type {any} */ res) => { // late-2
  const rows = await loadRows(req.params.id);
  db.prepare('INSERT INTO report_seen (id) VALUES (?)').run();
  res.json({ data: rows });
});

router.get('/reports/tokens', (/** @type {any} */ req, /** @type {any} */ res) => { // late-3
  const client = store.client();
  client.on('tokens', () => {
    store.saveTokens([]);
  });
  res.json({ data: [] });
});

// Silent: the same work behind refuseWhileRestoring, and a route without an await that only reads.
router.get('/reports/guarded', refuseWhileRestoring(), async (/** @type {any} */ req, /** @type {any} */ res) => {
  const rows = await loadRows(req.params.id);
  store.markSeen(rows);
  res.json({ data: rows });
});

router.get('/reports/plain', (/** @type {any} */ req, /** @type {any} */ res) => {
  res.json({ data: store.read(req.params.id) });
});
