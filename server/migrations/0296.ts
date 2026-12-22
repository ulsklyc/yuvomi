// @ts-nocheck - eingefrorene Migration (append-only): Typen nachziehen hiesse den Text aendern.

export default {
  version: 296,
  description: 'rewards: a goal per child (#1359)',
  // The reward a participant saves for. NULL (every existing row) keeps the automatic
  // rule of public/utils/reward-goal.js. Deleting the reward clears the goal.
  up(database) {
    const cols = database.prepare('PRAGMA table_info(reward_participants)').all();
    if (!cols.some((c) => c.name === 'goal_catalog_id')) {
      database.exec('ALTER TABLE reward_participants ADD COLUMN goal_catalog_id INTEGER REFERENCES reward_catalog(id) ON DELETE SET NULL');
    }
  },
};
