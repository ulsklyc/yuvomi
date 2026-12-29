/**
 * Modul: Test-Infrastruktur - die Uebersicht ohne Browser, EIN Einstieg.
 * Zweck: Die Uebersichts-Suiten pruefen Verhalten statt Schreibweise. Dafuer
 *        gibt es genau ein Muster, und Phase 4 baut die naechsten Seiten
 *        danach:
 *        - test/fake-dom.js: der Baum, in den die Seite zeichnet (und den die
 *          Kaskade test/css-cascade.js fragt);
 *        - stage.js: Globals setzen und wiederherstellen, Netz und Rueckfragen
 *          ueber die Haken des Loaders, Rechte;
 *        - session.js: `renderOverview()` (die echte render()) und
 *          `overviewSession()` (einzelne Sitzungsschritte ohne render());
 *        - gestures.js: was ein Nutzer tut (Tipp, Ausblenden, Zeile,
 *          Aufklappen, Rundgang, Blatt ueber der Seite, Umhaengen).
 *        Was nur eine Suite braucht (ihre Daten, ihre Messung), steht in der
 *        Suite oder in test/<suite>-fixtures.js.
 * Ausfuehren: keine eigene Suite - Helfer der Uebersichts-Suiten; sie
 *        registrieren test/test-browser-loader.mjs selbst.
 */
export { FakeDocument, FakeElement, element, parseHtml } from '../fake-dom.js';
export { answerConfirms, answerOptionsModal, apiStub, asAdmin, frozenDate, hooks, installGlobals, memoryStore, settle, stage, withGlobals, withStage } from './stage.js';
export { overviewMarkup, overviewSession, renderOverview, withOverview } from './session.js';
export { awayPage, gestureSession, gestureStyle, hideTile, liveGrid, pressControl, tapRow, toggleFixture, walkTour } from './gestures.js';
