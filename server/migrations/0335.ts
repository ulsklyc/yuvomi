// The authorization server for connected AI apps (#4175, server/oauth/).
//
// `oauth_clients`: apps an administrator registered by hand. Apps that identify
// themselves with a Client ID Metadata Document have no row here. `secret_hash`
// is the SHA-256 of the secret, which is shown once and stored nowhere.
//
// `oauth_connections`: one row per consent. `client_id` is no foreign key,
// because most of them are the address of such a document. `scopes` is NOT NULL
// on purpose: for an API token an empty scope column means full access, and a
// connection must never be able to look like that.
//
// `oauth_records`: the short-lived records of the protocol (codes, tokens,
// grants, running requests). `id_hash` and `grant_hash` are SHA-256, the
// payload carries no key. `consumed_at` and `expires_at` are Unix seconds, the
// unit of the protocol library.
//
// `oauth_signing_key`: one row, written on first use.
export default {
    version: 335,
    description: 'AI app connections: clients, connections, protocol records and signing key (#4175)',
    up: `
      CREATE TABLE oauth_clients (
        id                         INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id                  TEXT    NOT NULL UNIQUE,
        name                       TEXT    NOT NULL,
        secret_hash                TEXT,
        redirect_uris              TEXT    NOT NULL,
        token_endpoint_auth_method TEXT    NOT NULL CHECK(token_endpoint_auth_method IN ('none', 'client_secret_basic', 'client_secret_post')),
        created_by                 INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at                 TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        revoked_at                 TEXT,
        CHECK((token_endpoint_auth_method = 'none') = (secret_hash IS NULL))
      );
      CREATE INDEX idx_oauth_clients_created_by ON oauth_clients(created_by);

      CREATE TABLE oauth_connections (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_id     TEXT    NOT NULL,
        client_name   TEXT    NOT NULL,
        redirect_host TEXT    NOT NULL,
        scopes        TEXT    NOT NULL,
        grant_hash    TEXT    NOT NULL UNIQUE,
        created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        last_used_at  TEXT,
        revoked_at    TEXT
      );
      CREATE INDEX idx_oauth_connections_user ON oauth_connections(user_id);
      CREATE INDEX idx_oauth_connections_client ON oauth_connections(client_id);

      CREATE TABLE oauth_records (
        kind          TEXT    NOT NULL,
        id_hash       TEXT    NOT NULL,
        payload       TEXT    NOT NULL,
        grant_hash    TEXT,
        connection_id INTEGER REFERENCES oauth_connections(id) ON DELETE CASCADE,
        consumed_at   INTEGER,
        expires_at    INTEGER NOT NULL,
        PRIMARY KEY (kind, id_hash)
      );
      CREATE INDEX idx_oauth_records_grant ON oauth_records(grant_hash);
      CREATE INDEX idx_oauth_records_connection ON oauth_records(connection_id);
      CREATE INDEX idx_oauth_records_expires ON oauth_records(expires_at);

      CREATE TABLE oauth_signing_key (
        id          INTEGER PRIMARY KEY CHECK(id = 1),
        private_jwk TEXT    NOT NULL,
        created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
    `,
  };
