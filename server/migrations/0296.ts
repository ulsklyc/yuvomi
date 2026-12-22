export default {
  version: 296,
  description: 'ICS subscriptions: ETag cleared so wrongly dated series are read again (#3145)',
  // Der Fix sitzt im Abruf: die Serie wird beim Sync in Einzeltermine zerlegt,
  // und was falsch datiert in der Datenbank steht, rueckt erst mit dem
  // naechsten vollen Lesen an seine Stelle. Ein Server, der 304 antwortet,
  // braechte es nie, solange sich sein Feed nicht aendert.
  up: 'UPDATE ics_subscriptions SET etag = NULL, last_modified = NULL;',
};
