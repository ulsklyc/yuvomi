/**
 * The real server for test-calendar-reauth-notice.js, started as a process of its own on a
 * database file, so a second start is a real restart. A Google connection already refused is
 * stored on the first start. Prints one PUSH line per notice and TICK once the first scheduler
 * tick has had its turn; the ten seconds before that tick are cut short. Nothing leaves the machine.
 */
globalThis.fetch = async (url) => { throw new Error(`network call in a test: ${url}`); };
const db = (await import('../../server/db.js')).get();
const { pushService } = await import('../../server/services/push.js');

if (!db.prepare("SELECT 1 FROM users WHERE username = 'admin'").get()) {
  db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin', 'admin', 'x', 'admin')").run();
  const cfg = db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?)');
  cfg.run('google_access_token', 'access');
  cfg.run('google_refresh_token', 'refresh-1');
  cfg.run('google_needs_reauth', '1');
}

pushService.sendPushToUser = async (_db, _userId, payload) => {
  console.log(`PUSH ${payload.tag}`);
  return 1;
};

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = /** @type {any} */ ((/** @type {any} */ run, /** @type {number} */ ms, /** @type {any[]} */ ...args) => {
  // The first sync tick waits ten seconds (server/index.js), and it is the one that starts the interval.
  if (ms !== 10_000 || !String(new Error().stack).includes('server/index.js')) return realSetTimeout(run, ms, ...args);
  return realSetTimeout(() => {
    run(...args);
    realSetTimeout(() => console.log('TICK'), 200);
  }, 20);
});

await import('../../server/index.js');
