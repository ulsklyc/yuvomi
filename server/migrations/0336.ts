export default {
  version: 336,
  description: 'ICS subscriptions: ETag cleared so garbled umlauts are read again (#4232)',
  // Rows stored from a wrongly decoded feed are only corrected by a full read.
  // A server answering 304 would never send one while its feed stays the same.
  up: `
    UPDATE ics_subscriptions SET etag = NULL, last_modified = NULL;
  `,
};
