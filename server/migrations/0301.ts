export default {
  version: 301,
  description: 'Meal plan: revocable read-only ICS feed (#1759)',
  // The personal-token pattern of the other feeds (migrations 61, 144, 176, 205):
  // the meal plan belongs to the household, so the feed content is household-wide,
  // but the token is per user - a revoke costs exactly one subscription.
  up: `
    ALTER TABLE users ADD COLUMN meal_feed_token TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_meal_feed_token
      ON users(meal_feed_token)
      WHERE meal_feed_token IS NOT NULL;
  `,
};
