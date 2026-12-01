// TASK-STATUS fixture (F16): every line marked `status-N` must be reported once, every other line
// must stay silent. SQL that writes tasks.status stands in a function that calls
// syncTaskCompletion() (or applySyncedCompletions()) after it.

/** @param {any} db @param {() => void} fn */
const withTx = (db, fn) => { if (db) fn(); };
/** @param {any} db @param {unknown} id */
const syncTaskCompletion = (db, id) => [db, id];
/** @param {any} db @param {unknown[]} ids */
const applySyncedCompletions = (db, ids) => [db, ids];

const QUEUED = 'UPDATE tasks SET status = ? WHERE id = ?'; // status-1

/** @param {any} db @param {number} id @param {string} status */
export function wrong(db, id, status) {
  db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, id); // status-2
}

/** @param {any} db @param {number} id @param {string} status */
export function syncedTooEarly(db, id, status) {
  syncTaskCompletion(db, id);
  db.prepare(`INSERT INTO tasks (title, status) VALUES (?, ?)`).run('t', status); // status-3
}

/** @param {any} db @param {number} id @param {string} status */
export function right(db, id, status) {
  db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, id);
  syncTaskCompletion(db, id);
}

/** @param {any} db @param {any} req @param {any} res */
export function handler(db, req, res) {
  // The write inside withTx(), the sync after it in the handler: the outermost function counts.
  withTx(db, () => {
    db.prepare("UPDATE tasks AS t SET points = 1, status = 'done' WHERE t.id = ?").run(req.params.id);
  });
  applySyncedCompletions(db, [req.params.id]);
  res.json({ queued: QUEUED.length });
}

/** @param {any} db */
export function notStatus(db) {
  db.prepare("INSERT INTO tasks (title, status) VALUES (?, 'open')").run('t');
  db.prepare('UPDATE tasks_new SET status = ?').run('done');
  db.prepare("UPDATE tasks SET title = ? WHERE status = 'done'").run('t');
  return db.prepare('SELECT status FROM tasks WHERE id = ?').get(1);
}
