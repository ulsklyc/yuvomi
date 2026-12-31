// The exception of one contact from `contact_name_order`, the household's choice
// (#3791). NULL, also for every contact already there: the household decides.
export default {
    version: 336,
    description: 'Contacts: name order of a single contact (#3791)',
    up: `
      ALTER TABLE contacts ADD COLUMN name_order TEXT CHECK(name_order IN ('given_first', 'family_first'));
    `,
  };
