/**
 * Modul: Test-Infrastruktur - das Dokument, das lit-html in Node sieht.
 * Zweck: lit-html liest `document` EINMAL beim Laden (eine Konstante seines
 *        Moduls) und baut daraus seinen TreeWalker; ohne Dokument zeichnet es
 *        in Node nie. test/test-browser-loader.mjs laedt jedes `lit-html`
 *        deshalb zwischen diesen beiden Schritten: `?setup` setzt fuer die
 *        Dauer des Ladens ein test/fake-dom.js-Dokument als `document`,
 *        `?restore` stellt den vorigen Stand wieder her. Was lit-html danach
 *        baut, entsteht in diesem Dokument; eingefuegt gehoert ein Knoten dem
 *        Dokument der Buehne (fake-dom adoptiert wie der Browser).
 * Ausfuehren: keine eigene Suite - Helfer des Loaders.
 */
import { FakeDocument } from './fake-dom.js';

const KEY = Symbol.for('yuvomi.test.litDocument');
const step = new URL(import.meta.url).searchParams.get('step');
const state = /** @type {any} */ (globalThis)[KEY] ??= { saved: null, doc: new FakeDocument() };

if (step === 'setup') {
  state.saved = Object.getOwnPropertyDescriptor(globalThis, 'document') ?? null;
  Object.defineProperty(globalThis, 'document', { value: state.doc, configurable: true, writable: true, enumerable: true });
} else if (step === 'restore') {
  if (state.saved) Object.defineProperty(globalThis, 'document', state.saved);
  else delete (/** @type {any} */ (globalThis)).document;
}

/** Das Dokument, in dem lit-html seine Vorlagen und Knoten baut. */
export const litDocument = /** @type {FakeDocument} */ (state.doc);
