export default {
  version: 297,
  description: 'pantry: batch version column for optimistic concurrency (#3388)',
  // OPTIMISTIC CONCURRENCY FOR PATCH /api/v1/pantry/:id (#3388).
  // The stepper writes an absolute quantity; a late PATCH arriving after a
  // timeout or a parked outbox step facing an ABA sequence on another device
  // cannot be caught by the client alone. Every write to a batch (PUT, PATCH,
  // take, take/undo, shopping import merge/undo, recipe take/undo) increments
  // `version` by 1 in SQL so `PATCH` with `expected_version` refuses stale
  // writes with 409 and the current batch.
  up(db: import('../authorize/index.ts').Database) {
    const cols = db.prepare('PRAGMA table_info(pantry_items)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'version')) {
      db.exec('ALTER TABLE pantry_items ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    }
  },
};
