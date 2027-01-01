// CardDAV write-back, first step: edits only (#1760).
//
// `write_back` switches writing on for one address book; off unless an admin says
// otherwise. `carddav_dirty` holds the contact as it stood before the first edit
// that has not been written yet, so that only what a person changed is sent.
// `carddav_write_error` is the reason the last write of this contact failed, a
// code and never a server's text.
export default {
    version: 336,
    description: 'CardDAV write-back: switch per address book, pending edit and failure per contact (#1760)',
    up: `
      ALTER TABLE carddav_addressbook_selection ADD COLUMN write_back INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE contacts ADD COLUMN carddav_dirty TEXT;
      ALTER TABLE contacts ADD COLUMN carddav_write_attempts INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE contacts ADD COLUMN carddav_write_error TEXT;
    `,
  };
