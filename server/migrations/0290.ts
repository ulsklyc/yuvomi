export default {
    version: 290,
    description: 'Recent sign-in method changes for the account holder',
    up: `
    CREATE TABLE IF NOT EXISTS sign_in_changes (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN (
        'passkey_added', 'passkey_removed', 'passkeys_removed', 'password_changed', 'password_set', 'password_removed',
        'two_factor_enabled', 'two_factor_disabled', 'recovery_codes_regenerated', 'oidc_linked', 'oidc_unlinked'
      )),
      actor TEXT NOT NULL DEFAULT 'self' CHECK (actor IN ('self', 'admin')),
      device TEXT,
      changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sign_in_changes_user ON sign_in_changes(user_id, id);
`,
};
