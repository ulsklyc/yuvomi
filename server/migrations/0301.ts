export default {
  version: 301,
  description: 'ICS and waste URL sources: ETag cleared so wrongly dated series are read again (#3145)',
  // Der Fix sitzt im Abruf: die Serie wird beim Sync in Einzeltermine zerlegt,
  // und was falsch datiert in der Datenbank steht, rueckt erst mit dem
  // naechsten vollen Lesen an seine Stelle. Ein Server, der 304 antwortet,
  // braechte es nie, solange sich sein Feed nicht aendert. Die Abfuhrkalender
  // lesen mit demselben Parser und fuehren ihre Validatoren selbst.
  up: `
    UPDATE ics_subscriptions SET etag = NULL, last_modified = NULL;
    UPDATE waste_sources SET etag = NULL, last_modified = NULL;
  `,
};
