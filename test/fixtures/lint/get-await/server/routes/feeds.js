// GET-AWAIT fixture (F16): every line marked `await-N` must be reported once, every other line
// must stay silent. A GET route that awaits without refuseWhileRestoring and whose call graph
// finds no write after the await.
import { refuseWhileRestoring } from '../middleware/restore-gate.js';

/** @type {{ get: (path: string, ...handlers: any[]) => void }} */
const router = { get: () => {} };

/** @param {string} id @returns {Promise<any[]>} */
const loadRows = async (id) => [];

router.get('/feeds', async (/** @type {any} */ req, /** @type {any} */ res) => { // await-1
  const rows = await loadRows(req.params.id);
  res.json({ data: rows });
});

/** @param {any} req @param {any} res */
async function named(req, res) {
  const rows = await loadRows(req.params.id);
  res.json({ data: rows });
}

router.get('/feeds/named', named); // await-2

// Silent: behind refuseWhileRestoring, without an await, and map.get('x') - no route at all.
router.get('/feeds/guarded', refuseWhileRestoring(), async (/** @type {any} */ req, /** @type {any} */ res) => {
  const rows = await loadRows(req.params.id);
  res.json({ data: rows });
});

router.get('/feeds/plain', (/** @type {any} */ req, /** @type {any} */ res) => {
  res.json({ data: req.params.id });
});

/** @type {Map<string, number>} */
const byId = new Map();
router.get('/feeds/local', (/** @type {any} */ req, /** @type {any} */ res) => {
  res.json({ data: byId.get('x') });
});
