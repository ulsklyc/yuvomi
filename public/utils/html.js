/**
 * Modul: Fassade /utils/html.js (Drittmodul-Vertrag, docs/SPEC.md)
 * Zweck: Der Code liegt in html.ts. Diese Datei bleibt, weil Drittmodule
 *        `/utils/html.js` beim Namen laden: der Build emittiert sie aus dieser
 *        Quelle ungehasht mit allen Exporten (scripts/build/static-files.ts,
 *        FACADES), und der Dev-Server liefert dieselbe URL. Ein Shim statt einer
 *        Umleitung im Build haelt Pfad, Build und Dev-Server unveraendert.
 */
export { esc, REQUIRED_MARK, externalHref, renderMarkdownLight, fmtLocation } from './html.ts';
