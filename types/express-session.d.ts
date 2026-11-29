// express-session bringt keine Typen mit, und @types/express-session waere neuer
// Fremdcode (CONTRIBUTING.md, Hard Constraints). Die Kurzform haelt den Import
// so untypisiert wie bisher in den .js-Dateien, ohne in jeder .ts-Datei unter
// server/ einen TS7016 zu erzeugen (zuerst server/auth/session.ts).
declare module 'express-session';
