export default {
    version: 336,
    description: 'rewards: a picture on a reward, kept with each redemption (#1755)',
    // One row per uploaded picture, written once: the catalog entry and every
    // redemption made with it point at the same row, a new upload is a new row.
    // The triggers drop a picture when its last pointer goes - also when the
    // redemption goes with a removed account. AUTOINCREMENT: an id is the
    // address of the picture and is never handed out twice.
    //
    // The update triggers of migration 311 list the columns they compare: without
    // this one more, a picture changed alone would not reach the other devices.
    up(db: import('../authorize/index.ts').Database) {
      db.exec(`
      CREATE TABLE reward_pictures (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        data TEXT    NOT NULL
      );
      ALTER TABLE reward_catalog ADD COLUMN picture_id INTEGER REFERENCES reward_pictures(id);
      ALTER TABLE reward_redemptions ADD COLUMN picture_id INTEGER REFERENCES reward_pictures(id);
      CREATE INDEX idx_reward_catalog_picture ON reward_catalog(picture_id);
      CREATE INDEX idx_reward_redemptions_picture ON reward_redemptions(picture_id);
      CREATE TRIGGER reward_picture_after_catalog_update AFTER UPDATE OF picture_id ON reward_catalog
      WHEN OLD.picture_id IS NOT NEW.picture_id
      BEGIN
        DELETE FROM reward_pictures WHERE id = OLD.picture_id
          AND NOT EXISTS (SELECT 1 FROM reward_catalog WHERE picture_id = OLD.picture_id)
          AND NOT EXISTS (SELECT 1 FROM reward_redemptions WHERE picture_id = OLD.picture_id);
      END;
      CREATE TRIGGER reward_picture_after_catalog_delete AFTER DELETE ON reward_catalog
      BEGIN
        DELETE FROM reward_pictures WHERE id = OLD.picture_id
          AND NOT EXISTS (SELECT 1 FROM reward_catalog WHERE picture_id = OLD.picture_id)
          AND NOT EXISTS (SELECT 1 FROM reward_redemptions WHERE picture_id = OLD.picture_id);
      END;
      CREATE TRIGGER reward_picture_after_redemption_delete AFTER DELETE ON reward_redemptions
      BEGIN
        DELETE FROM reward_pictures WHERE id = OLD.picture_id
          AND NOT EXISTS (SELECT 1 FROM reward_catalog WHERE picture_id = OLD.picture_id)
          AND NOT EXISTS (SELECT 1 FROM reward_redemptions WHERE picture_id = OLD.picture_id);
      END;
      `);
      for (const [table, column] of [['reward_catalog', 'quantity'], ['reward_redemptions', 'currency']]) {
        const name = `trg_live_${table}_au`;
        const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as { sql: string };
        const last = `NEW.${column} IS NOT OLD.${column}`;
        if (sql.split(last).length !== 2) throw new Error(`${name} does not compare the columns of migration 311.`);
        db.exec(`DROP TRIGGER ${name}`);
        db.exec(sql.replace(last, `${last} OR NEW.picture_id IS NOT OLD.picture_id`));
      }
    },
  };
