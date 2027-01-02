// A small settings storage for third-party modules (#4279, D#2452): values a
// module keeps for one account, written by its page through /api/v1/extensions.
//
// `module_id` is no foreign key: modules live in the folder modules/, not in the
// database. Deleting a module under Settings deletes its rows
// (server/services/module-install.js), deleting the account does by the cascade.
// `value` is JSON text. The limits are in server/services/module-storage.ts.
export default {
    version: 336,
    description: 'Settings storage for third-party modules, per account (#4279)',
    up: `
      CREATE TABLE module_storage (
        module_id  TEXT    NOT NULL,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key        TEXT    NOT NULL,
        value      TEXT    NOT NULL,
        updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        PRIMARY KEY (module_id, user_id, key)
      );
      CREATE INDEX idx_module_storage_user ON module_storage(user_id);
    `,
  };
