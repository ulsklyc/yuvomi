export default {
    version: 293,
    description: 'medications: a stock recorded below zero is clamped to 0 (#3313)',
    // THE API DID NOT REFUSE A NEGATIVE stock_qty (#3313): the form's own
    // `min="0"` (public/pages/health/dialogs/med.ts) kept it out of the UI,
    // but an API token or MCP client skipped it, and a later dose then
    // deducted from a negative number, jumping it up to 0 (deductStock()
    // clamps at 0) instead of leaving the shortfall standing. The request
    // schema now refuses a negative `stock_qty` outright
    // (server/openapi/paths/health.js) - this migration only clamps what is
    // already stored, including on a restored older backup, which runs
    // through every migration again.
    up(db: import('../authorize/index.ts').Database) {
      db.exec('UPDATE medications SET stock_qty = 0 WHERE stock_qty < 0');
    },
  };
