/**
 * Modul: Komponenten-Kanon - EIN Dialekt fuer Bedienelemente (DESIGN.md
 *        "Komponenten-Kanon", Critique 2026-09-26 P1 "Bedienelemente sprechen
 *        mehrere Dialekte", Runde 5).
 * Zweck: Haelt fest, dass jede Bedienfrage genau EINE Antwort hat, und dass
 *        die heutigen Abweichler nur weniger werden:
 *          row-action          Zeilenaktion = `.row-action` / `.row-action--danger`
 *          row-action-name     ihr Screenreader-Name nennt das Objekt
 *          search-field        Suchfeld = `.page-search__input` (renderPageSearch)
 *          list-rows           Listentraeger = `.row-carrier`; `.list-rows` laeuft aus
 *          floating-fab        Primaeraktion = `page-fab` MIT Nomen (dockt am Desktop an)
 *          body-actions        Dialogknoepfe = `.modal-panel__footer`, nicht `.modal-actions`
 *          cancel-ghost        Abbrechen im Dialog = `btn--secondary`, nie `btn--ghost`
 *          footer-icon-delete  Loeschen im Dialog = Textknopf `btn--danger-outline`
 *          settings-checkbox   Boolean in den Einstellungen = Schalter
 *          dead-i-rule         keine CSS-Regel zielt nur auf `<i>` (Lucide ersetzt es)
 *        Runde 7 (Re-Critique 2026-09-27, P1 #2 "Kanon halb verteilt"):
 *          toolbar-new-btn     Anlegen = angedockter `page-fab`, kein eigener Kopfknopf
 *          hover-reveal        Aktionen stehen dauerhaft, kein Einblenden per :hover
 *          row-checkbox        Auswahl in Listenzeilen ohne native Checkbox
 *          segment-indicator   jede Segment-/Tab-Leiste gleitet mit dem geteilten Indikator
 *          search-width        Breite und Lage der Kopfsuche gehoeren page-search.css
 *          sheet-drag          ein Blatt zieht ueber utils/sheet-drag.ts, nicht per Eigenbau
 *        Runde 14 (Re-Critique 2026-09-28, A6 P2-5):
 *          native-date         ein Datumsfeld ist `yuvomi-datepicker`, kein `<input type="date">`
 *        R21 (Critique 2026-10-21, D10 Zeilen-Endzone):
 *          row-endzone-order   [eine Handlung][Mehr-Knopf][Griff], der Griff zuletzt
 *          row-primary-count   hoechstens EINE sichtbare Handlung je Zeile
 *          row-chevron-with-menu  Chevron nur an reiner Navigation
 *          form-novalidate     ein Formular mit Feldregeln traegt novalidate
 *        #2119 (2026-10-25, Haken mit Gegenstueck):
 *          action-hook         ein `[data-action="x"]` im Listener hat ein `x` im Markup
 *          cta-hook            eine Leerzustand-Aktion ohne onClick traegt einen gebundenen Haken
 *        R22 bis R24 (seit 2026-12-28 hier, vorher eigene Faelle):
 *          footer-inline-style  der Dialogfuss schiebt und gruppiert ueber Klassen
 *          danger-ghost        Loeschen hat EINE Form, `btn--danger-outline`
 *          toggle-role         ein Schalter im Moduldialog traegt role=switch
 *          group-title-icon    ein Gruppentitel einer Liste traegt kein Zeichen
 *          search-unwired      jedes Feld aus renderPageSearch ist verdrahtet
 *          empty-state-primary  ein Leerzustand neben dem FAB hat keine zweite Primaeraktion
 *          drag-opacity        Ziehplatz und Ziehbild tragen keine eigene Deckung
 *
 * NUR WAS FUER JEDE DATEI GILT, STEHT HIER. Was eine Seite oder ein Element
 * zeigt, misst test-control-pages.js (gezeichnet und bedient) und
 * test-control-cascade.js (der geltende Wert am gezeichneten Element).
 *
 * DAS IST EIN RATCHET, KEINE ALLOWLIST. `PENDING` ist der Bestand vom
 * 2026-09-26 (Datei -> Anzahl), fuer die sechs Regeln der Runde 7 der vom
 * 2026-09-27 - je Regel gegen einen eingefuegten Abweichler rot gesehen.
 * Zwei Tests je Regel:
 *   1. "kein neuer Abweichler": eine Datei darf nicht MEHR Funde haben als ihr
 *      Eintrag (eine nicht gelistete Datei: null). Rot = jemand hat einen neuen
 *      Dialekt gebaut. Das ist der Test, der gruen bleiben muss.
 *   2. "die Ausnahmeliste ist aktuell": eine Datei mit WENIGER Funden als ihr
 *      Eintrag ist rot, bis der Eintrag auf die neue Zahl sinkt bzw. geloescht
 *      wird. Rot heisst hier "dein Fix wirkt" - die Umsetzungsagenten melden
 *      die Zeile an die Integration, statt sie selbst zu streichen.
 * Die Zaehlung ist absichtlich eine ZAHL je Datei, keine Zeilennummer: eine
 * Zeilenliste waere bei jedem Edit oberhalb rot und wuerde "nachgezogen", bis
 * niemand mehr hinsieht.
 *
 * Die Scanner lesen Quelltext (Template-Literals und die DOM-API-Bauart
 * `x.className = '...'`), keinen gerenderten Baum. Sie sind je Regel an einer
 * positiven und einer negativen Probe festgemacht (Abschnitt "Scanner"), damit
 * ein Scanner, der nichts mehr findet, nicht als "alles erledigt" durchgeht.
 * Ausfuehren: node --test test/test-control-dialect.js
 */

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { eachRule } from './css-rules.js';
import { appSources } from './app-sources.js';
import { readFileSync } from './read-source.js';
import { isStylePart } from '../scripts/build/css-parts.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(REPO, 'public');

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'vendor' || entry.name === 'locales' || entry.name === 'icons') continue;
      walk(path, out);
    } else {
      out.push(path);
    }
  }
  return out;
}

const ALL_FILES = walk(PUBLIC);
const JS = appSources().map((f) => ({ file: `public/${f}`, src: readFileSync(join(PUBLIC, f), 'utf8') }));
/**
 * JS with each folder page (public/pages/<module>/, phase 4 E1) as ONE entry `public/pages/<module>/`:
 * the parts joined in path order. For the checks that pair two places of one page ("the bar and its
 * indicator", "the field and its wiring"): a cut puts the two into different parts of the page.
 */
const JS_PAGES = (() => {
  const folder = (/** @type {string} */ file) => /^public\/pages\/[^/]+\//.exec(file)?.[0] ?? null;
  /** @type {Map<string, { file: string, src: string }>} */
  const pages = new Map();
  /** @type {{ file: string, src: string }[]} */
  const out = [];
  for (const entry of JS) {
    const dir = folder(entry.file);
    if (!dir) { out.push(entry); continue; }
    let page = pages.get(dir);
    if (!page) { page = { file: dir, src: '' }; pages.set(dir, page); out.push(page); }
    page.src += `${entry.src}\n`;
  }
  return out;
})();
// Ein geschnittenes Blatt zaehlt einmal, als Ganzes: seine Teile stehen in der Quelle seiner Liste.
const CSS = ALL_FILES
  .filter((f) => f.endsWith('.css') && !isStylePart(relative(PUBLIC, f).split(sep).join('/')))
  .map((f) => ({ file: relative(REPO, f).split(sep).join('/'), src: readFileSync(f, 'utf8') }));

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

/** Steht die Fundstelle in einem Kommentar (Zeile beginnt mit `//`, `*`, `/*` oder `//` davor)? */
function inComment(src, index) {
  const prefix = src.slice(src.lastIndexOf('\n', index - 1) + 1, index);
  return /^\s*(?:\/\/|\*|\/\*)/.test(prefix) || /(?:^|[^:'"`])\/\//.test(prefix);
}

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

/** Icons, die eine Zeilenaktion tragen: Bearbeiten, Loeschen, Mehr. */
const ROW_ICONS = /^(?:pencil|pen|pen-line|square-pen|edit|edit-2|trash|trash-2|ellipsis|more-horizontal|more-vertical|ellipsis-vertical)$/;
/** data-action-Namen einer Zeilenaktion (`delete`, `edit-task`, `remove-type-field`, `sub-rename`). */
const ROW_VERBS = /(?:^|[-_])(?:edit|delete|remove|rename)(?:[-_]|$)/i;

/**
 * Ein Knopf ohne sichtbaren Text: der Inhalt ist nach Abzug der Tags leer. Eine
 * Interpolation zaehlt als Text, sobald sie nach Text aussieht (`t(`, `esc(`,
 * `label`, `name`, `title`) - `${icon}` oder `${cls}` nicht.
 */
/** Bezeichner aus dem Quelltext, sicher fuer `new RegExp` (Punkte, `$` usw. zaehlen woertlich). */
function reEsc(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Alle Tags weg - wiederholt, bis nichts mehr faellt (`<<b>b>` hinterliesse sonst `<b>`). */
function stripTags(s) {
  let prev;
  do { prev = s; s = s.replace(/<[^>]*>/g, ''); } while (s !== prev);
  return s;
}

function visibleText(body) {
  return stripTags(body)
    .replace(/\$\{([^{}]|\{[^{}]*\})*\}/g, (s) => (/\bt\(|esc\(|label|name|title|text/i.test(s) ? 'T' : ''))
    .replace(/&nbsp;/g, '')
    .trim();
}

/** Alle Template-Knoepfe (`<button>` und `<a>`) einer Quelle. */
function* templateControls(src) {
  const re = /<(button|a)\b((?:[^>`]|`[^`]*`)*)>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = re.exec(src))) {
    const [, tag, attrs, body] = m;
    if (body.length > 900 || inComment(src, m.index)) continue;
    const cls = (attrs.match(/\bclass="([^"]*)"/) || [])[1] ?? '';
    const icon = (body.match(/data-lucide="([^"]+)"/) || [])[1] ?? '';
    const action = (attrs.match(/\bdata-action="([^"]*)"/) || [])[1] ?? '';
    const label = (attrs.match(/\baria-label="((?:[^"$]|\$\{(?:[^{}]|\{[^{}]*\})*\})*)"/) || [])[1];
    yield { tag, attrs, body, cls, icon, action, label, index: m.index, iconOnly: !!icon && !visibleText(body) };
  }
}

/** DOM-API-Knoepfe: `x = document.createElement('button')` ... `x.className = '...'` ... Icon. */
function* domButtons(src) {
  const re = /(?:const|let|var)\s+(\w+)\s*=\s*document\.createElement\(\s*['"]button['"]\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1];
    if (inComment(src, m.index)) continue;
    const rest = src.slice(m.index + m[0].length);
    const next = rest.search(/document\.createElement\(\s*['"]button['"]\s*\)/);
    const scope = next === -1 ? rest.slice(0, 1500) : rest.slice(0, Math.min(next, 1500));
    const cls = (scope.match(new RegExp(`\\b${reEsc(name)}\\.className\\s*=\\s*['"\`]([^'"\`]*)['"\`]`)) || [])[1] ?? '';
    const icon = (scope.match(/(?:dataset\.lucide\s*=\s*|setAttribute\(\s*['"]data-lucide['"]\s*,\s*)['"]([\w-]+)['"]/) || [])[1] ?? '';
    const hasText = new RegExp(`\\b${reEsc(name)}\\.(?:textContent|append\\(\\s*t\\()`).test(scope);
    yield { name, cls, icon, index: m.index, iconOnly: !!icon && !hasText };
  }
}

const isHeadTools = (cls) => /\bpopover-menu__trigger\b/.test(cls) && /-tools\b|tools-btn\b/.test(cls);
const isPhotoOverlay = (cls) => /photo-action|avatar-action/.test(cls);
const isFooterDelete = (cls) => /\bbtn--danger(?![\w-])/.test(cls) && /\bbtn--icon\b/.test(cls);
// Das Mehr-Menue im Fuss eines Leseblatts (R24, detailFooterEl `more: true`):
// eine Blatt-Aktion wie das Kopf-Werkzeug, keine Zeilenaktion.
const isFooterMore = (cls) => /\bdetail-view__more-btn\b/.test(cls) && /\bpopover-menu__trigger\b/.test(cls);

/**
 * Punkt 1: ein Bedienelement, das Bearbeiten/Loeschen/Mehr an einer ZEILE
 * anbietet und nicht `.row-action` traegt.
 * Nicht gemeint (eigene Regeln oder eigene Grammatik, je mit Grund):
 *  - `popover-menu__item`: Eintrag IM Menue, nicht an der Zeile;
 *  - Kopf-Werkzeugmenue (`*-tools popover-menu__trigger`, Vorbild
 *    `documents-tools-btn`): eine Kopfaktion, keine Zeilenaktion;
 *  - Foto-/Avatar-Overlay (`*-photo-action`, `settings-avatar-action`): die
 *    Aktion liegt auf einem Bild, nicht in einer Zeile;
 *  - Loeschen im Dialogfuss (`btn--danger btn--icon`): Regel footer-icon-delete;
 *  - der FAB und das Schliessen-X des Dialogs.
 */
export function scanRowAction(src) {
  const found = [];
  const judge = ({ cls, icon, action, index, iconOnly }) => {
    if (!iconOnly) return;
    if (!ROW_ICONS.test(icon) && !ROW_VERBS.test(action)) return;
    if (/\brow-action\b/.test(cls) || /\bpopover-menu__item\b/.test(cls)) return;
    if (/\bpage-fab\b|\bmodal-panel__close\b/.test(cls)) return;
    // Benannte Ausnahme (meals.css ueber `.meal-card__action-btn`): bis zu drei
    // Aktionen in einem 148px-Slot, 48px-Knoepfe passen dort nicht; die
    // Trefferflaeche spannt ein ::before auf 40px.
    if (/\bmeal-card__action-btn\b/.test(cls)) return;
    if (isHeadTools(cls) || isPhotoOverlay(cls) || isFooterDelete(cls) || isFooterMore(cls)) return;
    found.push({ line: lineOf(src, index), what: `${cls || '(ohne Klasse)'} [${icon}${action ? ` ${action}` : ''}]` });
  };
  for (const c of templateControls(src)) judge(c);
  for (const c of domButtons(src)) judge({ ...c, action: '' });
  return found;
}

/**
 * Zeilenaktionen: HOECHSTENS ZWEI sichtbar, der Rest im Mehr-Knopf
 * (Entscheidung Ulas 2026-10-07, DESIGN.md "Zeilenaktionen"; ersetzt die alte
 * ignore.md-Lesart "alles sichtbar").
 *
 * Gezaehlt wird je AKTIONSZONE: aufeinander folgende Zeilenaktionen im
 * Quelltext, zwischen denen kein Container endet (`</div>`, `</li>`,
 * `</article>`, `</tr>`, `</td>`, Ende eines Template-Literals). Eine Zone ist
 * damit genau das, was in einer Zeile nebeneinander steht.
 * NICHT gezaehlt, je mit Grund:
 *  - der Mehr-Knopf selbst (`rowMenuHtml`, `row-action--more`,
 *    `popover-menu__trigger`, `aria-haspopup`, Icon ellipsis/more-*): er ist
 *    der eine Ort fuer alles Weitere;
 *  - der Zieh-Griff (`list-row__drag`, `__handle`, Icon grip-*) und sein
 *    Tastaturpfad, das Auf/Ab-Paar der Verwalter (Icon chevron-up/-down,
 *    arrow-up/-down): Umsortieren ist eine Geste an der Zeile, keine Aktion
 *    ueber ihren Inhalt.
 */
const MORE_ICONS = /^(?:ellipsis|ellipsis-vertical|more-horizontal|more-vertical)$/;
const REORDER_ICONS = /^(?:grip-vertical|grip-horizontal|grip|chevron-up|chevron-down|arrow-up|arrow-down)$/;
const ZONE_END = /<\/(?:div|li|article|tr|td|header|section|ul)>|`\s*[;,)]/g;

/** Der Text eines Aufrufs `name({ ... })` ab `openIdx` (Index der Klammer), klammerbalanciert. */
function callText(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length && i < openIdx + 2500; i += 1) {
    if (src[i] === '(') depth += 1;
    else if (src[i] === ')') { depth -= 1; if (depth === 0) return src.slice(openIdx, i + 1); }
  }
  return src.slice(openIdx, openIdx + 400);
}

function rowActionsOf(src) {
  const out = [];
  for (const c of templateControls(src)) {
    if (!/\brow-action\b/.test(c.cls)) continue;
    const more = /\brow-action--more\b|\bpopover-menu__trigger\b/.test(c.cls) || /aria-haspopup/.test(c.attrs) || MORE_ICONS.test(c.icon);
    const reorder = /\blist-row__drag\b|__handle\b/.test(c.cls) || REORDER_ICONS.test(c.icon);
    out.push({ index: c.index, kind: more ? 'more' : reorder ? 'reorder' : 'action', what: c.icon || c.cls,
      danger: /\brow-action--danger\b/.test(c.cls) || /^trash/.test(c.icon) });
  }
  const call = /\b(rowActionHtml|rowActionEl|rowMenuHtml)\(/g;
  let m;
  while ((m = call.exec(src))) {
    if (inComment(src, m.index)) continue;
    if (/(?:function|import)\s+$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
    const text = callText(src, m.index + m[1].length);
    const icon = (text.match(/\bicon:\s*['"]([\w-]+)['"]/) || [])[1] ?? '';
    const more = m[1] === 'rowMenuHtml' || MORE_ICONS.test(icon) || /aria-haspopup|__menu\b|menu__trigger/.test(text);
    const reorder = REORDER_ICONS.test(icon) || /list-row__drag|__handle\b/.test(text);
    out.push({ index: m.index, kind: more ? 'more' : reorder ? 'reorder' : 'action', what: icon || m[1],
      danger: m[1] !== 'rowMenuHtml' && (/\btone:\s*['"]danger['"]/.test(text) || /^trash/.test(icon)) });
  }
  out.push(...domRowActions(src));
  return out.sort((a, b) => a.index - b.index);
}

/**
 * ZEILENAKTIONEN AUS DER DOM-API (R21, Critique 2026-10-21). Die Scanner oben
 * lesen Markup in Template-Strings und die Helfer-Aufrufe - ein Knopf, den
 * `document.createElement('button')` baut und dem erst eine Zuweisung die
 * Klasse gibt, sahen sie nicht. So stand die Rezeptzeile mit Stift,
 * Duplizieren und Papierkorb ab 30rem sichtbar da (recipes.js), waehrend
 * row-danger-visible gruen meldete: ein blinder Guard. Erfasst werden hier
 * `el.className = ...`, `el.classList.add(...)` und `setAttribute('class', ...)`
 * mit `row-action`; destruktiv ist die Zuweisung, sobald `row-action--danger`
 * in ihr steht - auch als Zweig einer Bedingung, denn welche Aktion den Zweig
 * nimmt, entscheidet erst die Laufzeit.
 */
function domRowActions(src) {
  const out = [];
  const assign = /\.className\s*=\s*(`[^`]*`|'[^']*'|"[^"]*")|\.classList\.add\(([^)]*)\)|\.setAttribute\(\s*['"]class['"]\s*,\s*(`[^`]*`|'[^']*'|"[^"]*")/g;
  let m;
  while ((m = assign.exec(src))) {
    if (inComment(src, m.index)) continue;
    const cls = m[1] ?? m[2] ?? m[3] ?? '';
    // `row-action` oder `row-action--x`, nicht der Traeger `row-actions`.
    if (!/\brow-action(?:--[\w-]+)?(?![\w-])/.test(cls)) continue;
    const more = /\brow-action--more\b|\bpopover-menu__trigger\b/.test(cls);
    const reorder = /\blist-row__drag\b|__handle\b/.test(cls);
    out.push({ index: m.index, kind: more ? 'more' : reorder ? 'reorder' : 'action', what: 'createElement',
      danger: /\brow-action--danger\b/.test(cls) });
  }
  return out;
}

export function scanRowActionCount(src) {
  const ends = [...src.matchAll(ZONE_END)].map((m) => m.index);
  const found = [];
  let zone = [];
  let e = 0;
  const flush = () => {
    const visible = zone.filter((a) => a.kind === 'action');
    if (visible.length > 2) {
      found.push({ line: lineOf(src, zone[0].index), what: `${visible.length} sichtbare Zeilenaktionen (${visible.map((a) => a.what).join(', ')})` });
    }
    zone = [];
  };
  for (const action of rowActionsOf(src)) {
    let crossed = false;
    while (e < ends.length && ends[e] < action.index) { e += 1; crossed = true; }
    if (crossed) flush();
    zone.push(action);
  }
  flush();
  return found;
}

/**
 * Der zweite Satz der Regel: ALLES DESTRUKTIVE steht im Mehr-Knopf. Ein
 * dauerhaft sichtbarer Papierkorb (`row-action--danger`, `tone: 'danger'`,
 * Icon trash*) ist ein Fund. Das ist ein RATCHET mit Bestand: die Kette vom
 * 2026-10-07 hat die im Auftrag genannten Listen umgestellt, die uebrigen
 * Zeilen mit Stift + Papierkorb stehen in PENDING und werden nur weniger.
 */
export function scanRowDangerVisible(src) {
  return rowActionsOf(src)
    .filter((a) => a.kind === 'action' && a.danger)
    .map((a) => ({ line: lineOf(src, a.index), what: `sichtbar destruktiv (${a.what})` }));
}

/**
 * D10 ZEILEN-ENDZONE (Critique R21, DESIGN.md "D10 Zeilen-Endzone"): EINE
 * Reihenfolge am Zeilenende fuer alle Module -
 * [hoechstens eine sichtbare Primaeraktion] [Mehr-Knopf] [Griff].
 * Gemessen vor R21: der Einkauf trug den Griff VOR dem Mehr-Knopf (die
 * Aufgaben dahinter), die Konten der Belohnungen Buchen + Plan + Schliessen,
 * die Dokumentzeile Auge + Herunterladen + Mehr.
 *
 * `row-endzone-order` liest je Aktionszone (wie row-action-count) die Folge:
 * hinter dem Griff steht nichts mehr, hinter dem Mehr-Knopf keine Aktion.
 * `row-primary-count` zaehlt die sichtbaren Aktionen ohne Mehr und Griff:
 * hoechstens EINE (vorher zwei, R18).
 */
/**
 * Zonen-Enden OHNE die, die in einem Helfer-Aufruf stehen: ein Name als
 * Template-Literal (`label: \`${t('x')}: ${name}\``) endet mit Backtick und
 * Komma - das las ZONE_END als Ende der Zone, und zwei Aufrufe nebeneinander
 * standen in zwei Zonen (so blieben Plan und Schliessen der Belohnungskonten
 * unsichtbar).
 */
function zoneEnds(src) {
  const calls = [];
  const call = /\b(rowActionHtml|rowActionEl|rowMenuHtml)\(/g;
  let m;
  while ((m = call.exec(src))) {
    const open = m.index + m[1].length;
    calls.push([open, open + callText(src, open).length]);
  }
  return [...src.matchAll(ZONE_END)].map((x) => x.index).filter((i) => !calls.some(([a, b]) => i > a && i < b));
}

/**
 * Ein Mehr-Knopf, der VOR dem Markup gebaut wird (`const menu = rowMenuHtml(...)`
 * ... `${menu}`), steht dort, wo er eingesetzt wird - nicht dort, wo der Aufruf
 * steht. Sonst laese sich [Speichern][Mehr] (Kalender verwalten) als
 * "Aktion hinter dem Mehr-Knopf".
 */
function placedRowActions(src) {
  const moved = new Map();
  const decl = /(?:const|let)\s+(\w+)\s*=\s*rowMenuHtml\(/g;
  let m;
  while ((m = decl.exec(src))) {
    const use = src.indexOf(`\${${m[1]}}`, m.index + m[0].length);
    if (use !== -1) moved.set(m.index + m[0].length - 'rowMenuHtml('.length, use);
  }
  return rowActionsOf(src)
    .map((a) => (moved.has(a.index) ? { ...a, index: moved.get(a.index) } : a))
    .sort((a, b) => a.index - b.index);
}

export function scanRowEndzoneOrder(src) {
  const ends = zoneEnds(src);
  const found = [];
  let zone = [];
  let e = 0;
  const flush = () => {
    const kinds = zone.map((a) => a.kind);
    const grip = kinds.indexOf('reorder');
    if (grip >= 0 && kinds.slice(grip + 1).some((k) => k !== 'reorder')) {
      found.push({ line: lineOf(src, zone[grip].index), what: `Griff vor ${zone.slice(grip + 1).map((a) => a.what).join(', ')} - der Griff steht zuletzt` });
    }
    const more = kinds.indexOf('more');
    if (more >= 0 && kinds.slice(more + 1).includes('action')) {
      found.push({ line: lineOf(src, zone[more].index), what: `Aktion hinter dem Mehr-Knopf (${zone.slice(more + 1).filter((a) => a.kind === 'action').map((a) => a.what).join(', ')})` });
    }
    zone = [];
  };
  for (const action of placedRowActions(src)) {
    let crossed = false;
    while (e < ends.length && ends[e] < action.index) { e += 1; crossed = true; }
    if (crossed) flush();
    zone.push(action);
  }
  flush();
  return found;
}

export function scanRowPrimaryCount(src) {
  const ends = zoneEnds(src);
  const found = [];
  let zone = [];
  let e = 0;
  const flush = () => {
    const visible = zone.filter((a) => a.kind === 'action');
    if (visible.length > 1) {
      found.push({ line: lineOf(src, zone[0].index), what: `${visible.length} sichtbare Handlungen (${visible.map((a) => a.what).join(', ')}) - eine, der Rest in rowMenuHtml()` });
    }
    zone = [];
  };
  for (const action of rowActionsOf(src)) {
    let crossed = false;
    while (e < ends.length && ends[e] < action.index) { e += 1; crossed = true; }
    if (crossed) flush();
    zone.push(action);
  }
  flush();
  return found;
}

/**
 * D10, zweiter Satz: "Chevron nur bei reiner Navigation". Ein Wegweiser
 * (chevron-right/-left) im OEFFNER einer Zeile (`.list-row__main--interactive`,
 * `.u-row-title`), deren Baustein auch einen Mehr-Knopf baut, ist ein Fund: die
 * Zeile oeffnet ein Objekt und traegt Handlungen, sie ist keine Navigation.
 * So stand die Rezeptzeile mobil [Name ... >][...] - der Chevron 12px versetzt
 * neben dem Mehr-Knopf. Der Baustein ist die umschliessende Funktion
 * (Spalte 0 bis zur schliessenden Klammer in Spalte 0).
 */
export function scanRowChevronWithMenu(src) {
  const found = [];
  const re = /data-lucide="(chevron-(?:right|left))"|dataset\.lucide\s*=\s*['"](chevron-(?:right|left))['"]/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    const start = Math.max(src.lastIndexOf('\nfunction ', m.index), src.lastIndexOf('\nexport function ', m.index),
      src.lastIndexOf('\nasync function ', m.index), src.lastIndexOf('\nexport async function ', m.index));
    const endRel = src.slice(m.index).search(/\n\}\n/);
    const body = src.slice(start < 0 ? 0 : start, endRel === -1 ? src.length : m.index + endRel);
    if (!/list-row__main--interactive|u-row-title/.test(body)) continue;
    if (!/rowMenuHtml\(|popoverMenuHtml\(|row-action--more|popover-menu__trigger/.test(body)) continue;
    // Der Chevron haengt am Oeffner: dieselbe Funktion weist ihn dem Oeffner zu
    // (insertAdjacentHTML/appendChild am Element mit der Oeffner-Klasse) oder
    // er steht im Markup des Oeffners.
    const before = src.slice(Math.max(0, m.index - 400), m.index);
    const opener = /(\w+)\.className\s*=\s*['"`][^'"`]*list-row__main--interactive/.exec(body)?.[1];
    const onOpener = (opener && new RegExp(`\\b${reEsc(opener)}\\.insertAdjacentHTML\\([^)]*$`).test(before))
      || /class="[^"]*(?:list-row__main--interactive|u-row-title)[^"]*"[^<]*>(?:(?!<\/button>)[\s\S])*$/.test(before);
    if (!onOpener) continue;
    found.push({ line: lineOf(src, m.index), what: `${m[1] || m[2]} am Oeffner einer Zeile mit Mehr-Knopf` });
  }
  return found;
}

/**
 * KEINE BROWSER-BLASEN (DESIGN.md "Keine Browser-Blasen", Critique R21 a5 und
 * S9a): ein Formular, dessen Felder Regeln tragen (required, min, max, step,
 * minlength, pattern, Zahl-/Mail-/URL-Typ), traegt `novalidate` - sonst zeigt
 * der Browser seine Blase in seiner Sprache und Gestalt, statt dass die
 * Meldung am Feld steht (`constraintErrors()` + `reportFieldErrors()` aus
 * components/modal/). Gemessen vor S9a: 28 von 59 solchen Formularen ohne,
 * in Schichtplan (5), Aufteilung (5), Haushaltshilfe (4), Abos, Dokumenten,
 * Fasten, den Einstellungen und der Tablet-Kopplung. `maxlength` zaehlt
 * nicht: es laesst sich nicht verletzen.
 * Template: `<form ...>` bis `</form>`; DOM: `createElement('form')` mit
 * Regel-Feldern in derselben Funktion verlangt `form.noValidate = true`.
 */
const FORM_CONSTRAINT = /\brequired\b|\bminlength=|\bmin=|\bmax=|\bstep=|type="(?:number|email|url|tel)"|\bpattern=|required:\s*true|type:\s*'number'/;
export function scanFormNovalidate(src) {
  const found = [];
  const re = /<form\b[^>]*>/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    const end = src.indexOf('</form>', m.index);
    const body = src.slice(m.index, end < 0 ? m.index + 4000 : end);
    if (!FORM_CONSTRAINT.test(body) || /\bnovalidate\b/i.test(m[0])) continue;
    found.push({ line: lineOf(src, m.index), what: (m[0].match(/\b(?:id|class)="[^"]*"/) || [m[0].slice(0, 40)])[0] });
  }
  const dom = /(?:const|let)\s+(\w+)\s*=\s*document\.createElement\(\s*['"]form['"]\s*\)/g;
  while ((m = dom.exec(src))) {
    if (inComment(src, m.index)) continue;
    const endRel = src.slice(m.index).search(/\n\}\n/);
    const body = src.slice(m.index, endRel === -1 ? src.length : m.index + endRel);
    if (!FORM_CONSTRAINT.test(body)) continue;
    if (new RegExp(`\\b${reEsc(m[1])}\\.noValidate\\s*=\\s*true`).test(body)) continue;
    found.push({ line: lineOf(src, m.index), what: `${m[1]} = createElement('form') ohne noValidate` });
  }
  return found;
}

/**
 * Keine Textkapsel als Zeilenaktion: ein beschrifteter `.btn`, der in einer
 * LISTENZEILE Bearbeiten/Loeschen anbietet (der Schichtplan trug fuenf Listen
 * mit "Bearbeiten" und einem rot umrandeten "Loeschen" je Zeile). Die Zeile
 * erkennt der Scanner am Markup daneben: steht im selben Baustein (bis 300
 * Zeichen davor, 1500 danach und hoechstens bis zum Ende der Funktion - die
 * Aktionen werden vor der Zeile gebaut, in die sie eingesetzt werden) ein
 * Element mit der Klasse `list-row`, ist der Knopf eine Zeilenaktion. Ein
 * Knopf in einem Dialogfuss oder einer Formular-Aktionszeile bleibt, was er ist.
 */
export function scanRowTextCapsule(src) {
  const found = [];
  for (const c of templateControls(src)) {
    if (!/\bbtn\b/.test(c.cls) || c.iconOnly) continue;
    if (!ROW_VERBS.test(c.action)) continue;
    // Der Baustein endet am Ende seiner Funktion (schliessende Klammer in
    // Spalte 0) - eine Zeile der NAECHSTEN Funktion macht den Knopf nicht zur
    // Zeilenaktion.
    const before = src.slice(Math.max(0, c.index - 300), c.index);
    const fnEnd = src.slice(c.index, c.index + 1500).search(/\n\}\n/);
    const after = src.slice(c.index, c.index + (fnEnd === -1 ? 1500 : fnEnd));
    // Ein Knopf, dessen naechster Behaelter davor ein Dialogfuss oder eine
    // Formular-Aktionszeile ist, gehoert dem Dialog.
    const holder = [...before.matchAll(/<(?:div|span|footer)\b[^>]*class="([^"]*)"/g)].pop()?.[1] ?? '';
    if (/footer|form-actions/.test(holder)) continue;
    if (!/class="list-row(?:"|\s)/.test(before + after)) continue;
    found.push({ line: lineOf(src, c.index), what: `${c.cls} [${c.action}]` });
  }
  return found;
}

/**
 * Punkt 1b: eine `.row-action`, deren Name das Objekt nicht nennt - `aria-label`
 * ist genau EIN `t('key')` ohne Parameter und sonst nichts. Zwoelf Zeilen, die
 * alle "Anrufen" heissen, sind fuer einen Screenreader eine Zeile (Persona Sam).
 */
export function scanRowActionName(src) {
  const found = [];
  const BARE = /^\s*\$\{\s*(?:esc\(\s*)?t\(\s*(['"])[\w.]+\1\s*\)\s*\)?\s*\}\s*$/;
  for (const c of templateControls(src)) {
    if (!/\brow-action\b/.test(c.cls)) continue;
    if (c.label === undefined) {
      found.push({ line: lineOf(src, c.index), what: `${c.cls} ohne aria-label` });
    } else if (BARE.test(c.label)) {
      found.push({ line: lineOf(src, c.index), what: `${c.cls} aria-label=${c.label.trim()}` });
    }
  }
  return found;
}

/**
 * Punkt 2: ein Suchfeld, das nicht die geteilte Komponente ist. Die globale
 * Suche (`search-overlay__input`, shell/router/app-shell.ts) zaehlt als Kanon: sie teilt die
 * Regel in page-search.css per Selektorliste, nur ohne Lupe. Template:
 * `<input ... type="search">` ohne `page-search__input`; DOM-API:
 * `x.type = 'search'` ohne `x.className = '...page-search__input...'`.
 */
const CANON_SEARCH = /\b(?:page-search__input|search-overlay__input)\b/;
export function scanSearchField(src) {
  const found = [];
  const re = /<input\b[^>]*\btype="search"[^>]*>/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    if (!CANON_SEARCH.test(m[0])) {
      found.push({ line: lineOf(src, m.index), what: (m[0].match(/\b(?:id|class)="[^"]*"/) || ['<input type=search>'])[0] });
    }
  }
  const dom = /\b(\w+)\.type\s*=\s*['"]search['"]/g;
  while ((m = dom.exec(src))) {
    if (inComment(src, m.index)) continue;
    const name = m[1];
    const cls = src.match(new RegExp(`\\b${reEsc(name)}\\.className\\s*=\\s*['"\`]([^'"\`]*)['"\`]`));
    if (!cls || !CANON_SEARCH.test(cls[1])) {
      found.push({ line: lineOf(src, m.index), what: `${name}.type = 'search'${cls ? ` (${cls[1]})` : ''}` });
    }
  }
  return found;
}

/**
 * Punkt 3: `.list-rows` im Markup oder als Selektor im JS (Kommentarzeilen
 * zaehlen nicht). Der Container-NAME `list-rows` (`@container list-rows`)
 * bleibt - `.row-carrier` oeffnet denselben.
 */
export function scanListRowsJs(src) {
  const found = [];
  const lines = src.split('\n');
  lines.forEach((text, i) => {
    if (/^\s*(?:\/\/|\*|\/\*)/.test(text)) return;
    const hits = text.match(/(?:["'`\s.])list-rows(?![\w-])/g);
    if (hits) for (let k = 0; k < hits.length; k += 1) found.push({ line: i + 1, what: text.trim().slice(0, 90) });
  });
  return found;
}

export function scanListRowsCss(src) {
  const found = [];
  for (const rule of eachRule(src)) {
    if (/\.list-rows(?![\w-])/.test(rule.selector)) found.push({ line: 0, what: rule.selector });
  }
  return found;
}

/** Den Argumenttext eines Aufrufs `name(` bis zur passenden Klammer. */
function callArgs(src, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < src.length; i += 1) {
    if (src[i] === '(') depth += 1;
    else if (src[i] === ')') {
      depth -= 1;
      if (depth === 0) return src.slice(openIndex + 1, i);
    }
  }
  return src.slice(openIndex + 1);
}

/**
 * Punkt 4: eine Primaeraktion ohne Nomen. Ohne `dockLabel` dockt der FAB am
 * Desktop nicht an und schwebt unten rechts - bei Kontext-FABs mit einer
 * Bedeutung, die mit dem Tab wechselt, ohne dass der Knopf es sagt.
 *  - `setPageFabAction(fab, {...})` ohne `dockLabel` (ausser reinem `hidden: true`);
 *  - `createPageFab({...})`/`pageFabHtml({...})` ohne `dockLabel`, wenn die Datei
 *    ihn nicht per `setPageFabAction(..., { dockLabel })` nachreicht;
 *  - `class="page-fab"` ohne `data-dock-label`, DOM `x.className = 'page-fab'`
 *    ohne `x.dataset.dockLabel`.
 * Ausnahme mit Grund: die Schnellaktionen des Dashboards (`page-fab-group`,
 * `fab-main`) sind ein Aufklapp-Menue ueber alle Module, keine Primaeraktion
 * EINES Moduls - es gibt kein Nomen, das sie benennt.
 */
export function scanFloatingFab(src) {
  const found = [];
  let m;
  const setters = [];
  const setRe = /\bsetPageFabAction\s*\(/g;
  while ((m = setRe.exec(src))) {
    if (inComment(src, m.index)) continue;
    const args = callArgs(src, m.index + m[0].length - 1);
    if (/export\s+function\s*$/.test(src.slice(src.lastIndexOf('\n', m.index) + 1, m.index))) continue;
    setters.push(args);
    const onlyHidden = /\bhidden\s*:\s*true\b/.test(args) && !/\bonClick\b/.test(args);
    if (!/\bdockLabel\b/.test(args) && !onlyHidden) {
      found.push({ line: lineOf(src, m.index), what: `setPageFabAction ohne dockLabel` });
    }
  }
  const namedLater = setters.some((a) => /\bdockLabel\s*:/.test(a));
  const makeRe = /\b(createPageFab|pageFabHtml)\s*\(/g;
  while ((m = makeRe.exec(src))) {
    const before = src.slice(src.lastIndexOf('\n', m.index) + 1, m.index);
    if (/export\s+function\s*$/.test(before) || inComment(src, m.index)) continue;
    const args = callArgs(src, m.index + m[0].length - 1);
    if (!/\bdockLabel\b/.test(args) && !namedLater) {
      found.push({ line: lineOf(src, m.index), what: `${m[1]} ohne dockLabel` });
    }
  }
  const markupRe = /<button\b[^>]*\bclass="page-fab"[^>]*>/g;
  while ((m = markupRe.exec(src))) {
    if (/\bid="fab-main"/.test(m[0]) || inComment(src, m.index)) continue;
    if (!/\bdata-dock-label=/.test(m[0])) found.push({ line: lineOf(src, m.index), what: 'class="page-fab" ohne data-dock-label' });
  }
  const domRe = /\b(\w+)\.className\s*=\s*['"]page-fab['"]/g;
  while ((m = domRe.exec(src))) {
    if (inComment(src, m.index)) continue;
    if (!new RegExp(`\\b${reEsc(m[1])}\\.dataset\\.dockLabel\\s*=`).test(src)) {
      found.push({ line: lineOf(src, m.index), what: `${m[1]}.className = 'page-fab' ohne dataset.dockLabel` });
    }
  }
  return found;
}

/**
 * Punkt 5a: Dialogknoepfe in `.modal-actions` im scrollenden Koerper. Nur
 * `.modal-panel__footer` hebt `mountFooter()` (modal.js) an den Rand des
 * Blatts - sonst liegt "Speichern" mobil unter der Falz (Schichtplan y=871).
 * `modal-actions--stack` ist eine Auswahlliste (Serien-Umfang, Ordner-Loeschen),
 * kein Fuss, und zaehlt nicht.
 */
export function scanBodyActions(src) {
  const found = [];
  const re = /class="modal-actions(?:\s[^"]*)?"/g;
  let m;
  while ((m = re.exec(src))) {
    if (/modal-actions--stack/.test(m[0]) || inComment(src, m.index)) continue;
    found.push({ line: lineOf(src, m.index), what: m[0] });
  }
  return found;
}

/**
 * Punkt 5b: "Abbrechen" (`common.cancel`) als `btn--ghost`.
 * ENTSCHIEDEN (2026-09-26, Runde 5): Abbrechen ist `btn--secondary`. Der Brief
 * der Runde nannte ghost; test:frontend-audit haelt seit der Critique
 * 2026-07-30 fuer die drei geteilten Dialoge in modal.js das Gegenteil ("kein
 * Abbrechen darf als Ghost zurueckkommen" - im Loeschen-Confirm am
 * wichtigsten: ein Ghost-Abbrechen neben dem roten Loeschen liest sich wie
 * Text, nicht wie der sichere Ausweg). Der Code schlug den Brief; Abweichler
 * ist deshalb der ghost-Abbrechen.
 */
export function scanCancelGhost(src) {
  const found = [];
  for (const c of templateControls(src)) {
    if (c.tag !== 'button' || !/common\.cancel/.test(c.body)) continue;
    if (/\bbtn--ghost\b/.test(c.cls)) found.push({ line: lineOf(src, c.index), what: c.cls });
  }
  return found;
}

/** Punkt 5c: Loeschen im Dialog als reines Icon (`btn--danger btn--icon`). */
export function scanFooterIconDelete(src) {
  const found = [];
  for (const c of templateControls(src)) {
    if (c.iconOnly && isFooterDelete(c.cls)) found.push({ line: lineOf(src, c.index), what: `${c.cls} [${c.icon}]` });
  }
  for (const c of domButtons(src)) {
    if (c.iconOnly && isFooterDelete(c.cls)) found.push({ line: lineOf(src, c.index), what: `${c.cls} [${c.icon}]` });
  }
  return found;
}

/**
 * Punkt 6: eine Boolean-Einstellung als native Checkbox. In `public/settings/`
 * rendert jede Schalterzeile `toggleRowHtml({ ..., control: 'switch' })`; eine
 * rohe `type="checkbox"` ausserhalb von `.toggle` zaehlt ebenso. Nur fuer die
 * Einstellungen - Filterblaetter (Kalender, Aufgaben) behalten die Haken-Zeile.
 * Benannte Ausnahmen (AUSWAHL aus einer Menge, keine Einstellung - dieselbe
 * Grenze wie bei den Filterblaettern, Entscheidung 2026-09-26):
 *  - `api-token-scopes__cell`: Lesen/Schreiben je Modul in der Scope-Matrix
 *    eines API-Tokens (admin-api.ts);
 *  - (bis R17 auch `reminder-preset`: die Standard-Erinnerungen sind seit E9
 *    `.filter-chip` mit `aria-pressed` und brauchen keine Ausnahme mehr - eine
 *    16px-Checkbox in einer Pille faellt wieder auf;)
 *  - `backfill-moved__`: Auswahl der verschobenen Termine im Nachtrag-Dialog
 *    samt "alle" (sync-calendar.ts);
 *  - `caldav-calendar-item`, `caldav-reminder-checkbox`: welche Adressbuecher und
 *    Listen eines verbundenen Kontos abgeglichen werden (sync-contacts.ts,
 *    sync-reminders.ts). Bis zum Umbau auf lit-html baute sie `createElement`, das
 *    sah der Scanner nicht.
 */
const SETTINGS_SELECTION = /class="(?:[^"]*['\s])?(?:api-token-scopes__cell|caldav-calendar-item|backfill-moved__[\w-]+)(?:['\s][^"]*)?"[^<]*$/;
export function scanSettingsCheckbox(src, file) {
  const found = [];
  if (!file.startsWith('public/settings/') || file === 'public/settings/components.ts') return found;
  let m;
  const callRe = /\btoggleRowHtml\s*\(/g;
  while ((m = callRe.exec(src))) {
    const before = src.slice(src.lastIndexOf('\n', m.index) + 1, m.index);
    if (inComment(src, m.index) || /import\s*\{/.test(before)) continue;
    const args = callArgs(src, m.index + m[0].length - 1);
    if (!/\bcontrol\s*:\s*['"]switch['"]/.test(args)) found.push({ line: lineOf(src, m.index), what: 'toggleRowHtml ohne control: \'switch\'' });
  }
  const rawRe = /<input\b[^>]*\btype="checkbox"[^>]*>/g;
  while ((m = rawRe.exec(src))) {
    if (inComment(src, m.index)) continue;
    const before = src.slice(Math.max(0, m.index - 160), m.index);
    if (/class="toggle"|class="toggle /.test(before) || /role="switch"/.test(m[0])) continue;
    if (SETTINGS_SELECTION.test(before) || /class="caldav-reminder-checkbox"/.test(m[0])) continue;
    found.push({ line: lineOf(src, m.index), what: (m[0].match(/\b(?:id|name|class)="[^"]*"/) || ['<input type=checkbox>'])[0] });
  }
  return found;
}

/**
 * Beifang (Punkt 7): eine CSS-Regel, deren JEDER Selektor auf ein `<i>` zielt.
 * Lucide ersetzt `<i data-lucide>` durch `<svg>` (lucide-scope.js
 * `node.replaceWith(svg)`), die Regel trifft also nie. Regeln mit einem
 * `svg`-Zweig daneben (`.x i, .x svg`) sind keine toten Regeln - der `i`-Zweig
 * deckt den Frame vor `createIcons()` ab.
 * Lebendig und deshalb ausgenommen: `<i>` OHNE data-lucide, das die App selbst
 * als Balken bzw. Farbscheibe rendert (subscriptions.js).
 */
// Der Abo-Balken (`.subscriptions-chart-row__track i`) stand hier bis R23; seit
// er die Fuellung der Kategoriezeile ist (`.budget-bar-row__fill`), gibt es
// die Regel nicht mehr.
const LIVE_I_RULES = new Map([
  ['.subscriptions-metadata-row__view > i', 'Farbscheibe: <i style="background:..."> in subscriptions.js (Kategorie)'],
]);
const TYPE_I = /(?:^|[\s>+~(])i(?=$|[.:[\s>+~,)])/;
export function scanDeadIRules(css) {
  const found = [];
  for (const rule of eachRule(css)) {
    const parts = rule.selector.split(',').map((s) => s.trim());
    if (!parts.every((p) => TYPE_I.test(p))) continue;
    if (LIVE_I_RULES.has(rule.selector)) continue;
    found.push({ line: 0, what: rule.selector });
  }
  return found;
}

// ---------------------------------------------------------------------------
// Scanner der Runde 7 (Re-Critique 2026-09-27, P1 #2 "Kanon halb verteilt")
// ---------------------------------------------------------------------------

/** Zeilen ausserhalb von Kommentaren, mit Nummer. */
function codeLines(src) {
  const out = [];
  let inBlock = false;
  src.split('\n').forEach((text, i) => {
    let t = text;
    if (inBlock) {
      const end = t.indexOf('*/');
      if (end === -1) return;
      t = t.slice(end + 2);
      inBlock = false;
    }
    t = t.replace(/\/\*[\s\S]*?\*\//g, '');
    const open = t.indexOf('/*');
    if (open !== -1) { t = t.slice(0, open); inBlock = true; }
    if (/^\s*(?:\/\/|\*)/.test(t)) return;
    out.push({ line: i + 1, text: t.replace(/(?:^|[^:'"`])\/\/.*$/, '') });
  });
  return out;
}

/**
 * Punkt D3: der eigene Kopfknopf `.toolbar-new-btn` (Klasse im Markup, als
 * Selektor im JS oder im CSS). `toolbar-new-btn__label` ist die Beschriftung
 * des ANGEDOCKTEN FAB (shell/router/fab-dock.ts `dockFabIntoToolbar`) und zaehlt nicht.
 * Kanon: `createPageFab({ dockLabel })` - die Shell dockt ihn am Desktop an.
 */
export function scanToolbarNewBtn(src) {
  const found = [];
  for (const { line, text } of codeLines(src)) {
    const hits = text.match(/toolbar-new-btn(?![\w-])/g);
    if (hits) for (let k = 0; k < hits.length; k += 1) found.push({ line, what: text.trim().slice(0, 90) });
  }
  return found;
}

/**
 * Punkt D7: eine Aktion, die erst beim Ueberfahren erscheint - eine Regel,
 * die ein Aktions-Element unter `:hover`/`:focus-within` eines VORFAHREN auf
 * `opacity: 1` bzw. `visibility: visible` stellt. ignore.md (2026-08-17):
 * Zeilenaktionen sind dauerhaft sichtbar; Tablet und Trackpad haben kein
 * verlaessliches hover. Aktion heisst: das Ziel traegt eine Klasse mit
 * `action`, `-btn`, `__open`, `__delete`, `__pin` oder `add-more`.
 * Nicht gemeint: Beschriftungen (die ausklappende Seitenleiste zeigt ihre
 * Labels, keine Aktionen).
 */
const REVEALED_ACTION = /(?:action|-btn\b|__open\b|__delete\b|__pin\b|add-more)/;
export function scanHoverReveal(css) {
  const found = [];
  for (const rule of eachRule(css)) {
    if (!/(?:^|[;\s{])(?:opacity\s*:\s*1(?![.\d])|visibility\s*:\s*visible)/.test(rule.body)) continue;
    for (const part of rule.selector.split(',').map((x) => x.trim().replace(/\s+/g, ' '))) {
      const m = part.match(/:(?:hover|focus-within)\)?\s*(?:>\s*)?(.+)$/);
      if (!m) continue;
      const target = m[1].trim().split(/\s|>/).filter(Boolean).pop() ?? '';
      if (!target || !REVEALED_ACTION.test(target)) continue;
      found.push({ line: 0, what: part });
    }
  }
  return found;
}

/**
 * Punkt D5: eine native Checkbox als Auswahl in einer Listenzeile
 * (Mehrfachauswahl). Erkannt am Zweck, nicht an der Form: die Checkbox oder
 * ihr Label traegt `bulk`/`select` in der Klasse oder `data-select(-id)`.
 * Formularfelder ("Wiederkehrend", "Gesperrt") und Auswahllisten in Dialogen
 * sind keine Listenzeilen und zaehlen nicht; ein Schalter (`role="switch"`)
 * auch nicht. Kanon: Auswahlkreis statt Statuskreis + `utils/bulk-pill.ts`.
 */
export function scanRowCheckbox(src) {
  const found = [];
  const re = /<input\b[^>]*\btype="checkbox"[^>]*>/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index) || /role="switch"/.test(m[0])) continue;
    const before = src.slice(Math.max(0, m.index - 200), m.index);
    const label = (before.match(/<label\b[^>]*class="([^"]*)"[^<]*$/) || [])[1] ?? '';
    const cls = (m[0].match(/\bclass="([^"]*)"/) || [])[1] ?? '';
    if (/bulk|select/i.test(cls) || /\bdata-select(?:-id)?=/.test(m[0]) || /bulk|select/i.test(label)) {
      found.push({ line: lineOf(src, m.index), what: (m[0].match(/\b(?:class|data-select(?:-id)?)="[^"]*"/) || ['<input type=checkbox>'])[0] });
    }
  }
  return found;
}

/**
 * Punkt D8: eine Segment- oder Tab-Leiste ohne den geteilten Indikator.
 * Gezaehlt wird je Datei: Leisten (oeffnende Tags mit `role="tablist"` oder
 * der Klasse `segmented`, `sub-tabs-bar`, `group-toggle`,
 * `documents-view-toggle`; dazu `renderSubTabs(`-Aufrufe) minus
 * Anschluesse (`attachSegmentIndicator(` und `renderSubTabs(` mit
 * `indicator`). Die Bausteine selbst (sub-tabs.js, tablist.js, der Indikator)
 * zaehlen nicht. Kanon: utils/segment-indicator.ts.
 */
const SEGMENT_KIT = new Set(['public/utils/sub-tabs.ts', 'public/utils/tablist.ts', 'public/utils/segment-indicator.ts']);
const SEGMENT_CLASS = /(?:^|\s)(?:segmented|sub-tabs-bar|group-toggle|documents-view-toggle)(?=\s|$)/;
export function scanSegmentIndicator(src, file = '') {
  if (SEGMENT_KIT.has(file)) return [];
  const bars = [];
  const tagRe = /<(?:div|nav|ul|section|span)\b([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(src))) {
    if (inComment(src, m.index)) continue;
    const cls = (m[1].match(/\bclass="([^"]*)"/) || [])[1] ?? '';
    if (/\brole="tablist"/.test(m[1]) || SEGMENT_CLASS.test(cls)) {
      bars.push({ line: lineOf(src, m.index), what: cls ? `class="${cls.trim()}"` : 'role="tablist"' });
    }
  }
  let attached = 0;
  const subRe = /\brenderSubTabs\s*\(/g;
  while ((m = subRe.exec(src))) {
    if (inComment(src, m.index) || /import\s*\{/.test(src.slice(src.lastIndexOf('\n', m.index) + 1, m.index))) continue;
    const args = callArgs(src, m.index + m[0].length - 1);
    if (/\bindicator\s*:/.test(args)) attached += 1;
    else bars.push({ line: lineOf(src, m.index), what: 'renderSubTabs ohne indicator' });
  }
  const attRe = /\battachSegmentIndicator\s*\(/g;
  while ((m = attRe.exec(src))) {
    const before = src.slice(src.lastIndexOf('\n', m.index) + 1, m.index);
    if (inComment(src, m.index) || /import\s*\{|export\s+function\s*$/.test(before)) continue;
    attached += 1;
  }
  return bars.slice(0, Math.max(0, bars.length - attached));
}

/**
 * Punkt D4: eine Modulregel, die der Kopfsuche Breite oder Lage gibt. Die
 * Klassen stammen aus den `className`-Argumenten von `renderPageSearch()`;
 * Suchen, die NICHT im Modulkopf stehen, sind mit Grund ausgenommen (eine
 * neue, unbekannte Klasse zaehlt also - die sichere Richtung). Kanon:
 * `--page-search-width` und der Center-Slot in page-search.css.
 */
const NOT_HEAD_SEARCH = new Map([
  ['split-search', 'Gruppenkopf der Aufteilung (.section-toolbar), ab 976px Container eigene Zeile'],
  ['cal-search__field', 'Suchzeile unter dem Kalenderkopf (eigene Ergebnisansicht)'],
  ['event-icon-picker__search', 'Icon-Dialog im Kalender'],
  ['doc-attach-picker__search', 'Dokument-Auswahldialog'],
  ['settings-shell__navigation-search', 'Seitenleiste der Einstellungen'],
  ['page-toolbar__center', 'der Slot der Shell selbst'],
  ['page-search--field', 'Modifier der Shell (R19): die Kopfsuche bleibt mobil ein Feld; Geometrie EINMAL in layout.css'],
]);
export function headSearchClasses(jsFiles) {
  const out = new Set();
  for (const { src } of jsFiles) {
    for (const m of src.matchAll(/renderPageSearch\(\{([\s\S]*?)\}\)/g)) {
      const cls = (m[1].match(/\bclassName:\s*['"`]([^'"`]*)['"`]/) || [])[1];
      if (!cls) continue;
      for (const c of cls.split(/\s+/).filter(Boolean)) if (!NOT_HEAD_SEARCH.has(c)) out.add(c);
    }
  }
  return out;
}
const SEARCH_GEOMETRY = /(?:^|[;\s{])(?:width|max-width|min-width|inline-size|max-inline-size|min-inline-size|flex|flex-basis|flex-grow|flex-shrink|margin-inline-start|margin-left)\s*:/;
export function scanSearchWidth(css, classes) {
  const found = [];
  for (const rule of eachRule(css)) {
    if (!SEARCH_GEOMETRY.test(rule.body)) continue;
    for (const part of rule.selector.split(',').map((x) => x.trim())) {
      const last = part.split(/\s|>|\+|~/).filter(Boolean).pop() ?? '';
      const hit = [...classes].find((c) => new RegExp(`\\.${reEsc(c)}(?![\\w-])`).test(last));
      if (hit) found.push({ line: 0, what: `${part}${rule.at.length ? `  [${rule.at.join(' ')}]` : ''}` });
    }
  }
  return found;
}

/**
 * Punkt D2: ein Blatt mit eigener Zieh-Geste - Touch-Listener an einem
 * Element, das `sheet` oder `panel` heisst, ausserhalb des geteilten Helfers.
 * Vorher gab es zwei Grammatiken (Mehr-Blatt: erst bei touchend ab 60px;
 * Dialog: Faktor 0.6, ohne Tempo). Kanon: `wireSheetDrag()` aus
 * utils/sheet-drag.ts.
 */
export function scanSheetDrag(src, file = '') {
  if (file === 'public/utils/sheet-drag.ts') return [];
  const found = [];
  const re = /\b(\w*(?:[Ss]heet|[Pp]anel))\.addEventListener\(\s*['"](touch(?:start|move|end|cancel))['"]/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    found.push({ line: lineOf(src, m.index), what: `${m[1]} ${m[2]}` });
  }
  return found;
}

/**
 * Punkt D9 (Runde 14, Re-Critique 2026-09-28, A6 P2-5): ein natives
 * Datumsfeld. Fuenf standen noch da (Dokumente-Ablauf, Vorsorge zweimal,
 * Fasten-Filter zweimal) - sie zeigten "tt.mm.jjjj" des Browsers, oeffneten
 * den System-Kalender statt des Kanon-Pickers und folgten weder Wochenstart
 * noch Datumsformat der Einstellungen. Gezaehlt wird das Template
 * (`<input ... type="date">`) und die DOM-API (`.type = 'date'`,
 * `setAttribute('type', 'date')`). Kanon: `<yuvomi-datepicker type="date">`
 * (components/datepicker/), der das native Feld intern selbst verwaltet.
 */
export function scanNativeDate(src, file = '') {
  if (file.startsWith('public/components/datepicker/')) return [];
  const found = [];
  const re = /<input\b[^>]*\btype=(["'])date\1[^>]*>|\.type\s*=\s*(["'])date\2|setAttribute\(\s*(["'])type\3\s*,\s*(["'])date\4\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    found.push({ line: lineOf(src, m.index), what: m[0].slice(0, 80) });
  }
  return found;
}

/**
 * EIN FARBWAEHLER (Critique R24, E6): ein natives Farbfeld gibt es nur noch
 * als "Eigene" im Baustein utils/color-picker.ts - sonst stand es als
 * violetter Balken (Schichtplan, Haushaltshilfe, Abos) oder als runder Knopf
 * (Konto, Kalender-Import) neben fuenf Swatch-Reihen.
 */
export function scanNativeColor(src, file = '') {
  if (file === 'public/utils/color-picker.ts') return [];
  const found = [];
  const re = /<input\b[^>]*\btype=(["'])color\1[^>]*>|\.type\s*=\s*(["'])color\2|setAttribute\(\s*(["'])type\3\s*,\s*(["'])color\4\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    found.push({ line: lineOf(src, m.index), what: m[0].slice(0, 80) });
  }
  return found;
}

/**
 * Eine Swatch-Reihe mit eigener Klasse (`.waste-color-swatch`,
 * `.note-color-swatch`, `.budget-color-swatch` ...) statt `.color-swatch` aus
 * colorPickerHtml(): jede Abschrift hatte eigene Geometrie, eigene Tasten und
 * eigenen Ring. Gezaehlt wird jede Klasse auf `-swatch`, die als Radio waehlt.
 */
export function scanSwatchDialect(src, file = '') {
  if (file === 'public/utils/color-picker.ts') return [];
  const found = [];
  const re = /<(?:div|button|span)\b[^>]*>/g;
  let m;
  while ((m = re.exec(src))) {
    const tag = m[0];
    if (!/role=(["'])radio\1/.test(tag)) continue;
    const hit = /class="([^"]*)"|class='([^']*)'/.exec(tag);
    const cls = (hit?.[1] ?? hit?.[2] ?? '').replace(/\$\{[^}]*\}/g, ' ');
    const own = cls.split(/\s+/).find((c) => /-swatch$/.test(c) && c !== 'color-swatch');
    if (!own || inComment(src, m.index)) continue;
    found.push({ line: lineOf(src, m.index), what: own });
  }
  return found;
}

/**
 * DIALOGREGELN (Critique R24 S3; DESIGN.md D4 "Formulare"). Drei Regeln, die
 * in jedem Moduldialog gelten, die Anwendung je Modul in S7-S11 - die
 * Ausnahmelisten unten sinken mit jedem Modul:
 *
 * edit-autofocus: ein Dialog, der auch BEARBEITET (Titel nach isEdit/edit/
 * mode), oeffnet mit `initialFocus: 'edit'` - am Finger nimmt dann der Titel
 * den Fokus, keine Tastatur ueber dem halben Blatt (R23 D13, modal.js).
 */
export function scanEditAutofocus(src) {
  const found = [];
  const re = /\bopen(?:Shared)?Modal\(\{/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    const args = callArgs(src, m.index + m[0].length - 2);
    const title = /\btitle:\s*([^,\n]+)/.exec(args)?.[1] ?? '';
    const editable = /\b(?:isEdit|edit|editing|existing)\s*\?|mode\s*===\s*'edit'\s*\?|\.id\s*\?/.test(title);
    if (!editable || /\binitialFocus\s*:/.test(args)) continue;
    found.push({ line: lineOf(src, m.index), what: title.trim().slice(0, 70) });
  }
  return found;
}

/**
 * advanced-hint: "Weitere Angaben" nennt, was dahinter liegt ("Weitere
 * Angaben - Kontakt, Notizen und Erinnerung", Inventar-Muster). Ohne Hinweis
 * findet ein Feld dort nur, wer schon weiss, dass es existiert.
 */
export function scanAdvancedHint(src, file = '') {
  if (file.startsWith('public/components/modal/')) return [];
  const found = [];
  // Seit 2c auch die lit-Zwillinge advancedSectionMarkup (utils/fold-markup.ts)
  // und advancedSectionTemplate (pages/health/ui-parts.ts), #3251.
  const re = /\badvancedSection(?:Markup|Template)?\(/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    const before = src.slice(Math.max(0, m.index - 30), m.index);
    if (/\bfunction\s+$/.test(before)) continue;
    if (/import\s*\{[^}]*$|,\s*$/.test(before) && !/\$\{\s*$/.test(before)) continue;
    const args = callArgs(src, m.index + m[0].length - 1);
    if (/\b(?:hint|label)\s*:/.test(args)) continue;
    found.push({ line: lineOf(src, m.index), what: `${m[0].slice(0, -1)} ohne hint` });
  }
  return found;
}

/**
 * primary-disabled: der Primaerknopf eines Dialogs ist immer bedienbar, die
 * Pruefung meldet sich beim Absenden am Feld (`reportFieldErrors`). Ein bis
 * zur Gueltigkeit gesperrter Knopf sagt nicht, WAS fehlt (Aufteilung bis R24).
 */
export function scanPrimaryDisabled(src) {
  const found = [];
  const re = /\b(?:save|submit|primary|confirm)\w*\.disabled\s*=(?!\s*(?:true|false)\b)\s*[^;\n]+/gi;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    found.push({ line: lineOf(src, m.index), what: m[0].slice(0, 80) });
  }
  return found;
}

/**
 * people-checkbox: Personen waehlt man mit `renderUserMultiSelect` (Scheibe,
 * Name, eine Trefferflaeche je Person) - nicht mit nativen 13px-Kaestchen in
 * einem rohen `<fieldset>` (Aufteilung-Teilnehmende bis R24).
 */
export function scanPeopleCheckbox(src, file = '') {
  if (file === 'public/components/user-multi-select.ts') return [];
  const found = [];
  const re = /<input\b[^>]*\btype="checkbox"[^>]*>/g;
  let m;
  while ((m = re.exec(src))) {
    const tag = m[0];
    if (/role="switch"|user-ms__checkbox/.test(tag) || inComment(src, m.index)) continue;
    if (!/(?:particip|member|person|people|assignee|user)/i.test(tag)) continue;
    found.push({ line: lineOf(src, m.index), what: tag.slice(0, 80) });
  }
  return found;
}

/** Ende des Elements, dessen Tag bei `openIdx` beginnt (balancierte div-Tiefe); ohne Schluss +800. */
function elementEnd(src, openIdx) {
  const re = /<div\b|<\/div>/g;
  re.lastIndex = openIdx;
  let depth = 0;
  let m;
  while ((m = re.exec(src))) {
    depth += m[0] === '</div>' ? -1 : 1;
    if (depth === 0) return m.index + m[0].length;
    if (m.index - openIdx > 6000) break;
  }
  return Math.min(src.length, openIdx + 800);
}

/**
 * Der Initialisierer von `const name = ...` bis zum `;` auf oberster Ebene
 * (Template-Literals und `${}` zaehlen nicht mit) - Start-Index und Text.
 */
function constInitializer(src, name) {
  const re = new RegExp(`\\b(?:const|let)\\s+${reEsc(name)}\\s*=`, 'g');
  const m = re.exec(src);
  if (!m) return null;
  const from = m.index + m[0].length;
  const stack = [];
  for (let i = from; i < src.length && i - from < 4000; i++) {
    const c = src[i];
    const top = stack[stack.length - 1];
    if (top === '`') {
      if (c === '\\') i++;
      else if (c === '`') stack.pop();
      else if (c === '$' && src[i + 1] === '{') { stack.push('{'); i++; }
    } else if (c === '`') stack.push('`');
    else if (c === '{' || c === '(' || c === '[') stack.push(c);
    else if (c === '}' || c === ')' || c === ']') stack.pop();
    else if (c === ';' && !stack.length) return { index: from, text: src.slice(from, i) };
  }
  return null;
}

/**
 * Die Knoepfe eines Kopf-Ausschnitts - inline UND hinter `${name}`: ein Kopf,
 * der seinen Knopf vorher als Konstante baut (`${setUp}`, `${adminBar}`,
 * `${balanceActions}`), traegt ihn genauso (#2119). Index absolut zur Quelle.
 */
function headControls(src, from, to) {
  const out = [];
  const segment = src.slice(from, to);
  for (const c of templateControls(segment)) out.push({ ...c, at: from + c.index });
  const seen = new Set();
  for (const ref of segment.matchAll(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g)) {
    const name = ref[1];
    if (seen.has(name)) continue;
    seen.add(name);
    const init = constInitializer(src, name);
    if (!init) continue;
    for (const c of templateControls(init.text)) out.push({ ...c, at: init.index + c.index });
  }
  return out;
}

/**
 * D5 Abschnittsaktion: im Abschnittskopf (`<modul>-section-head`,
 * `<modul>-section__head`) und seinem Aktions-Container
 * (`split-section-actions`, `rw-section__actions`) darf nur `btn--secondary`
 * mit `btn--sm` stehen - kein `btn--secondary` ohne `btn--sm`, kein
 * `btn--ghost`. Genau EINE `btn--secondary btn--sm` (Icon + Wort), seltene
 * Nebenaktionen hinter `popover-menu__trigger` (`<modul>-section-tools`).
 * Der Kopf zaehlt mit, seit #2119: `split-recurring-add` stand direkt im
 * `split-section-head`, `rw-money-setup` hinter `${setUp}` im
 * `rw-section__head` - beide durften unbemerkt zurueck auf `btn--ghost`.
 * Guard: `test:control-dialect` `section-action`
 */
export function scanSectionAction(src) {
  const found = [];
  const reported = new Set();
  const counted = new Set();
  const re = /class="(?:[^"]*\s)?(?:split-section-actions|rw-section__actions|[a-z][a-z-]*-section-head|[a-z][a-z-]*-section__head)(?![\w-])[^"]*"/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    // Ein Kopf, der zugleich `section-toolbar` ist (Suche + Filter in der
    // Hoehe des Suchfelds, Abo-Liste), ist eine Werkzeugleiste, kein
    // D5-Abschnittskopf - dort gilt `section-toolbar-create`.
    if (/\bsection-toolbar\b/.test(m[0])) continue;
    const open = src.lastIndexOf('<', m.index);
    const labelled = [];
    for (const c of headControls(src, m.index, elementEnd(src, open))) {
      const item = /\bpopover-menu__item\b/.test(c.cls);
      const line = lineOf(src, c.at);
      if (/\bbtn--ghost\b/.test(c.cls)) {
        if (!reported.has(c.at)) found.push({ line, what: `btn--ghost in Abschnittsaktion: ${c.cls}` });
        reported.add(c.at);
      } else if (/\bbtn--secondary\b/.test(c.cls) && !/\bbtn--sm\b/.test(c.cls) && !item) {
        if (!reported.has(c.at)) found.push({ line, what: `btn--secondary ohne --sm in Abschnittsaktion: ${c.cls}` });
        reported.add(c.at);
      } else if (/\bbtn--secondary\b/.test(c.cls) && /\bbtn--sm\b/.test(c.cls) && !/\bbtn--icon\b/.test(c.cls) && !item) {
        labelled.push(c.at);
      }
    }
    const key = [...new Set(labelled)].sort((a, b) => a - b).join(',');
    if (new Set(labelled).size > 1 && !counted.has(key)) {
      counted.add(key);
      found.push({ line: lineOf(src, m.index), what: `mehr als eine beschriftete btn--secondary btn--sm im Abschnittskopf (${new Set(labelled).size})` });
    }
  }
  return found;
}

export function scanSectionToolbarCreate(src) {
  const found = [];
  const seen = new Set();
  const re = /\b(?:section-toolbar|[a-z-]+-section-head|[a-z-]+-section__head|[a-z-]+-section-actions|[a-z-]+-section__actions)\b/g;
  let m;
  while ((m = re.exec(src))) {
    if (inComment(src, m.index)) continue;
    // Auch hinter `${name}` (#2119): ein vorher gebauter Knopf steht genauso im Kopf.
    for (const c of headControls(src, m.index, m.index + 800)) {
      if (/\bbtn--icon\b/.test(c.cls) && c.icon === 'plus' && !/\bpopover-menu__trigger\b/.test(c.cls) && !seen.has(c.at)) {
        seen.add(c.at);
        found.push({ line: lineOf(src, c.at), what: `nackter Erstell-Knopf (btn--icon plus) im Abschnittskopf: ${c.cls}` });
      }
    }
  }
  return found;
}

/**
 * Haken ohne Gegenstueck, Richtung Listener -> Markup (#2119, #2210): ein
 * `[data-action="x"]` im Selektor einer Datei braucht ein `x`, das dort (oder
 * in einem Modul, das sie importiert) als Markup oder String-Literal steht -
 * `data-action="x"`, `action: 'x'` (Menueeintrag), `'data-action': 'x'`,
 * `id: 'x'` (Leerzustand-Helfer der Gesundheit). Faellt das Gegenstueck weg
 * (`action: 'add-group'` umbenannt, `items: []`), bindet der Listener ins
 * Leere, und der Knopf ist weg oder tot. `close-modal` ist Kanon des Dialogs
 * (components/modal/) und gilt in jeder Datei als gesendet.
 * Guard: `test:control-dialect` `action-hook`
 */
const SHARED_ACTIONS = new Set(['close-modal']);
const SELECTOR_ACTION = /\[data-action=(["'])([\w-]+)\1\]/g;

export function scanActionHook(src, imported = []) {
  const found = [];
  const strip = (s) => s.replace(SELECTOR_ACTION, '');
  const pool = [strip(src), ...imported.map(strip)].join('\n');
  const reported = new Set();
  let m;
  SELECTOR_ACTION.lastIndex = 0;
  while ((m = SELECTOR_ACTION.exec(src))) {
    const name = m[2];
    if (reported.has(name) || SHARED_ACTIONS.has(name) || inComment(src, m.index)) continue;
    const esc = reEsc(name);
    if (new RegExp(`(['"\`])${esc}\\1|data-action="${esc}"`).test(pool)) continue;
    reported.add(name);
    found.push({ line: lineOf(src, m.index), what: `[data-action="${name}"] bindet, aber nichts traegt "${name}"` });
  }
  return found;
}

/** Die Quellen der Module, die `src` per absolutem (`/utils/x.js`) oder relativem Pfad (auch `./x.ts`) importiert. */
function importedSources(src, file, byFile) {
  const out = [];
  for (const m of src.matchAll(/\bfrom\s+['"]([^'"]+\.(?:js|ts))['"]/g)) {
    const spec = m[1];
    let target;
    if (spec.startsWith('/')) target = `public${spec}`;
    else if (spec.startsWith('.')) target = join(file, '..', spec).split(sep).join('/');
    if (target && byFile.has(target)) out.push(byFile.get(target));
  }
  // A folder page (public/pages/<module>/, phase 4 E1) is one page cut into parts: the listener in the
  // shell and the markup in a view were one file before the cut, so the siblings count as imported.
  const dir = /^public\/pages\/[^/]+\//.exec(file)?.[0];
  if (dir) for (const [other, src2] of byFile) if (other !== file && other.startsWith(dir)) out.push(src2);
  return out;
}

/**
 * Haken ohne Gegenstueck, Richtung Markup -> Listener (#2210): die Aktion
 * eines Leerzustands (`action: {...}`, `actions: [...]`, `const action = ...`)
 * ohne `onClick` lebt nur ueber ihren Haken - eine Klasse, ein `data-action`,
 * eine `id` oder ein `data-*` aus `attrs`. Mindestens einer davon muss in der
 * Datei wieder vorkommen (Selektor, Delegation, Helfer). Der Knopf im
 * Rewards-Leerzustand trug nur `className: 'rw-manage-participants'`, die
 * niemand band: er sah aus wie der einzige Weg zur ersten Teilnehmenden und
 * tat nichts. Menueeintraege (`action: 'x'`), Menues (`items`), Links und
 * Werte, die erst zur Laufzeit feststehen, laufen durch.
 * Guard: `test:control-dialect` `cta-hook`
 */
export function scanCtaHook(src) {
  const found = [];
  const seen = new Set();
  const ctx = /\baction\s*:|\bactions\s*:\s*\[|\b(?:const|let)\s+\w*(?:[aA]ction|[cC]ta)\w*\s*=/g;
  let m;
  while ((m = ctx.exec(src))) {
    if (inComment(src, m.index)) continue;
    const from = m.index + m[0].length;
    let depth = 0;
    for (let i = from; i < src.length && i - from < 600; i++) {
      const c = src[i];
      if (c === ';' && depth === 0) break;
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']' || c === '}') { depth--; if (depth < 0) break; }
      else if (c === '{') {
        let d = 0;
        let e = i;
        for (; e < src.length; e++) {
          if (src[e] === '{') d++;
          else if (src[e] === '}') { d--; if (!d) break; }
        }
        const obj = src.slice(i, e + 1);
        const at = i;
        i = e;
        if (seen.has(at) || !/(?:^|[?:,[=(])\s*$/.test(src.slice(from, at))) continue;
        seen.add(at);
        if (!/\blabel\s*:/.test(obj) || /\b(?:action|items|onClick|href|route|key)\s*:/.test(obj)) continue;
        const hooks = [];
        let dynamic = false;
        const cls = obj.match(/\bclassName\s*:\s*(?:(['"])([^'"]*)\1|(\S))/);
        if (cls?.[3]) dynamic = true;
        for (const tok of (cls?.[2] ?? '').split(/\s+/).filter((x) => x && !/^btn(?:--|$)/.test(x))) {
          hooks.push(src.includes(`.${tok}`));
        }
        const attrs = obj.match(/\battrs\s*:\s*\{([^{}]*)\}/)?.[1] ?? '';
        const own = obj.replace(/\battrs\s*:\s*\{[^{}]*\}/, '');
        const entries = [...attrs.matchAll(/(['"]?)([\w-]+)\1\s*:\s*([^,]+)/g)];
        const topId = own.match(/(?:^|[\s{,])id\s*:\s*([^,}]+)/);
        if (topId) entries.push([null, null, 'id', topId[1]]);
        for (const [, , name, rawValue] of entries) {
          const lit = rawValue.trim().match(/^(['"])([\w-]*)\1$/);
          if (!lit) { if (name === 'data-action' || name === 'id' || name.startsWith('data-')) dynamic = true; continue; }
          const value = lit[2];
          if (name === 'data-action' || name === 'id') hooks.push(src.split(value).length - 1 > 1);
          else if (name.startsWith('data-')) {
            const camel = name.slice(5).replace(/-(\w)/g, (_, x) => x.toUpperCase());
            hooks.push(src.split(name).length - 1 > 1 || src.includes(`dataset.${camel}`));
          }
        }
        if (dynamic || hooks.some(Boolean)) continue;
        found.push({
          line: lineOf(src, at),
          what: hooks.length
            ? `Aktion ohne Listener: kein Haken aus ${obj.replace(/\s+/g, ' ').slice(0, 90)} wird in der Datei gebunden`
            : `Aktion ohne Haken (weder onClick noch Klasse, data-action oder id): ${obj.replace(/\s+/g, ' ').slice(0, 90)}`,
        });
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Scanner-Proben: jede Regel faengt ihr Beispiel und laesst die Kanonform durch
// ---------------------------------------------------------------------------

test('Scanner: row-action faengt Eigenbau-Zeilenaktionen (Template und DOM) und laesst Kanon, Menue, Kopfwerkzeug und Foto durch', () => {
  const bad = `
    <button class="btn btn--secondary btn--icon" data-action="loan-edit" aria-label="\${t('x')}"><i data-lucide="pencil"></i></button>
    <button class="btn btn--icon btn--danger-outline" data-action="delete" aria-label="\${t('y')}">
      <i data-lucide="trash-2" class="icon-sm" aria-hidden="true"></i>
    </button>
    <button class="budget-account__edit"><i data-lucide="pencil"></i></button>
    <button class="btn btn--secondary btn--icon" data-action="remove-type-field"><i data-lucide="x"></i></button>`;
  const dom = `
    const del = document.createElement('button');
    del.className = 'task-comment__action task-comment__action--danger';
    const i = document.createElement('i');
    i.dataset.lucide = 'trash-2';`;
  assert.equal(scanRowAction(bad).length, 4);
  assert.equal(scanRowAction(dom).length, 1);
  const good = `
    <button type="button" class="row-action row-action--danger" data-action="delete" aria-label="\${t('a', { name })}"><i data-lucide="trash-2"></i></button>
    <button role="menuitem" class="popover-menu__item" data-action="edit-pickup"><i data-lucide="pencil"></i>\${t('common.edit')}</button>
    <button role="menuitem" class="popover-menu__item popover-menu__item--danger" data-action="delete"><i data-lucide="trash-2"></i></button>
    <button class="btn btn--secondary btn--icon documents-tools-btn popover-menu__trigger"><i data-lucide="ellipsis"></i></button>
    <button class="settings-avatar-action settings-avatar-action--danger"><i data-lucide="trash-2"></i></button>
    <button class="btn btn--danger-outline" id="modal-delete"><i data-lucide="trash-2"></i>\${t('common.delete')}</button>
    <button class="page-fab"><i data-lucide="plus"></i></button>`;
  assert.deepEqual(scanRowAction(good), []);
});

test('Scanner: row-action-count zaehlt je Zone und laesst Mehr-Knopf, Griff und Auf/Ab aus', () => {
  const bad = `
    <div class="list-row__actions">
      <button class="row-action list-row__drag" aria-label="\${a}"><i data-lucide="grip-vertical"></i></button>
      <button class="row-action" data-action="copy" aria-label="\${a}"><i data-lucide="copy"></i></button>
      <button class="row-action" data-action="item-details" aria-label="\${a}"><i data-lucide="pencil"></i></button>
      <button class="row-action row-action--danger" data-action="delete-item" aria-label="\${a}"><i data-lucide="trash-2"></i></button>
    </div>
    <div class="row-actions">
      \${rowActionHtml({ icon: 'eye', label: a })}
      \${rowActionHtml({ icon: 'download', label: a })}
      \${rowActionHtml({ icon: 'share-2', label: a })}
    </div>`;
  assert.equal(scanRowActionCount(bad).length, 2);
  const good = `
    <div class="list-row__actions">
      <button class="row-action list-row__drag" aria-label="\${a}"><i data-lucide="grip-vertical"></i></button>
      \${rowMenuHtml({ id, label, items: [{ action: 'edit' }, { action: 'delete' }] })}
    </div>
    <div class="row-actions">
      \${rowActionHtml({ icon: 'chevron-up', label: a })}
      \${rowActionHtml({ icon: 'chevron-down', label: a })}
      \${rowActionHtml({ icon: 'pencil', label: a })}
      \${rowActionHtml({ icon: 'trash-2', label: a })}
    </div>
    <div class="row-actions">
      \${rowActionHtml({ icon: 'eye', label: a })}
      \${rowActionHtml({ icon: 'download', label: a })}
      \${rowActionHtml({ icon: 'more-vertical', label: a, attrs: { 'aria-haspopup': 'menu' } })}
    </div>
    <div class="row-actions">\${rowActionHtml({ icon: 'pencil', label: a })}\${rowActionHtml({ icon: 'trash-2', label: a })}</div>
    <div class="row-actions">\${rowActionHtml({ icon: 'phone', label: a })}</div>`;
  assert.deepEqual(scanRowActionCount(good), []);
});

test('Scanner: row-danger-visible faengt den sichtbaren Papierkorb und laesst den Menue-Eintrag durch', () => {
  const bad = `
    <button class="row-action row-action--danger" data-action="delete-item" aria-label="\${a}"><i data-lucide="trash-2"></i></button>
    \${rowActionHtml({ icon: 'trash-2', tone: 'danger', label: a })}`;
  assert.equal(scanRowDangerVisible(bad).length, 2);
  const good = `
    \${rowActionHtml({ icon: 'pencil', label: a })}
    \${rowMenuHtml({ id, label, items: [{ action: 'delete', icon: 'trash-2', danger: true }] })}`;
  assert.deepEqual(scanRowDangerVisible(good), []);
});

// R21 (Critique 2026-10-21): die Rezeptzeile baute Stift, Duplizieren und
// Papierkorb per createElement - der Scanner las nur Markup und Helfer und
// meldete die Datei sauber.
test('Scanner: row-danger-visible sieht auch den per DOM-API gebauten Papierkorb', () => {
  const bad = `
    for (const a of ROW_ACTIONS) {
      const btn = document.createElement('button');
      btn.className = \`row-action\${a.danger ? ' row-action--danger' : ''}\`;
      inline.appendChild(btn);
    }
    del.classList.add('row-action', 'row-action--danger');
    other.setAttribute('class', 'row-action row-action--danger');`;
  assert.equal(scanRowDangerVisible(bad).length, 3);
  const good = `
    cart.className = 'row-action pantry-row__cart';
    actions.className = 'row-actions';
    more.className = 'row-action row-action--more';`;
  assert.deepEqual(scanRowDangerVisible(good), []);
});

test('Scanner: row-text-capsule faengt die beschriftete Kapsel in einer Listenzeile und laesst den Dialogfuss durch', () => {
  const bad = `
    const actions = '<span><button type="button" class="btn btn--secondary" data-action="edit-shift-type">' + esc(t('common.edit')) + '</button>'
      + '<button type="button" class="btn btn--danger-outline" data-action="delete-shift">' + esc(t('schedule.delete')) + '</button></span>';
    return '<div class="list-row schedule-type-row">' + actions + '</div>';`;
  assert.equal(scanRowTextCapsule(bad).length, 2);
  const good = `
    <div class="modal-panel__footer">
      <button type="button" class="btn btn--danger-outline" data-action="delete-entry"><i data-lucide="trash-2"></i>\${t('common.delete')}</button>
    </div>
    <div class="list-row x">\${rowMenuHtml({ id, label, items })}</div>
    <div class="list-row y"><button class="btn btn--secondary" data-action="quick-start">\${t('a')}</button></div>`;
  assert.deepEqual(scanRowTextCapsule(good), []);
});

test('Scanner: row-action-name faengt den nackten Namen und laesst den Namen mit Objekt durch', () => {
  const bad = `
    <a class="row-action" href="tel:1" aria-label="\${t('contacts.call')}"><i data-lucide="phone"></i></a>
    <button class="row-action row-action--danger" aria-label="\${esc(t('common.delete'))}"><i data-lucide="trash-2"></i></button>
    <button class="row-action"><i data-lucide="pencil"></i></button>`;
  assert.equal(scanRowActionName(bad).length, 3);
  const good = `
    <button class="row-action" aria-label="\${esc(t('common.editNamed', { name: row.name }))}"><i data-lucide="pencil"></i></button>
    <button class="row-action" aria-label="\${esc(u.display_name)} \${t('settings.editMemberLabel')}"><i data-lucide="pencil"></i></button>`;
  assert.deepEqual(scanRowActionName(good), []);
});

test('Scanner: search-field faengt eigene Suchfelder und laesst renderPageSearch durch', () => {
  const bad = `
    <input id="subscriptions-search" type="search" placeholder="x">
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'settings-nav__search';`;
  assert.equal(scanSearchField(bad).length, 2);
  const good = `
    <input type="search" id="\${esc(id)}" class="page-search__input" placeholder="x">
    const q = document.createElement('input');
    q.type = 'search';
    q.className = 'page-search__input';`;
  assert.deepEqual(scanSearchField(good), []);
});

test('Scanner: list-rows zaehlt Markup und Selektor, nicht Kommentar und nicht den Container-Namen', () => {
  const bad = `
    rows.className = 'list-rows pantry-rows';
    const el = group.querySelector('.list-rows');
    return \`<div class="list-rows">\${x}</div>\`;`;
  assert.equal(scanListRowsJs(bad).length, 3);
  assert.deepEqual(scanListRowsJs(`  // .list-rows traegt die Flaeche\n  <div class="row-carrier">`), []);
  assert.equal(scanListRowsCss('.list-rows > * + * { border-top: 0; } @container list-rows (min-width: 1px) { .x { color: red; } }').length, 1);
});

test('Scanner: floating-fab faengt die Primaeraktion ohne Nomen und laesst den Kontext-FAB mit Nomen durch', () => {
  const bad = `
    _fab = createPageFab({ id: 'health-fab' });
    setPageFabAction(_fab, { label: t('a'), onClick: () => open() });
    <button class="page-fab" id="fab-x" aria-label="y">`;
  assert.equal(scanFloatingFab(bad).length, 3);
  const good = `
    fab = createPageFab({ id: 'x-fab' });
    setPageFabAction(fab, { label: t('a'), dockLabel: t('newLabel.a'), onClick: () => open() });
    setPageFabAction(fab, { hidden: true });
    <button class="page-fab" id="fab-y" aria-label="y" data-dock-label="\${t('newLabel.y')}">
    <button type="button" class="page-fab" id="fab-main" aria-label="q">`;
  assert.deepEqual(scanFloatingFab(good), []);
});

test('Scanner: Dialogregeln faengen Koerper-Knopfzeile, Abbrechen als ghost und Icon-Loeschen', () => {
  const src = `
    <div class="modal-actions"><button type="submit" class="btn btn--primary">\${t('common.save')}</button></div>
    <div class="modal-actions modal-actions--stack"></div>
    <button type="button" class="btn btn--secondary" data-action="close-modal">\${t('common.cancel')}</button>
    <button type="button" class="btn btn--ghost" data-action="close-modal">\${t('common.cancel')}</button>
    <button class="btn btn--danger btn--icon" id="wtm-delete" aria-label="\${t('x')}"><i data-lucide="trash-2"></i></button>
    <button class="btn btn--danger-outline" id="modal-delete"><i data-lucide="trash-2"></i>\${t('common.delete')}</button>`;
  assert.equal(scanBodyActions(src).length, 1);
  assert.deepEqual(scanCancelGhost(src).map((f) => f.what), ['btn btn--ghost']);
  assert.equal(scanFooterIconDelete(src).length, 1);
});

test('Scanner: settings-checkbox gilt nur in den Einstellungen und laesst den Schalter durch', () => {
  const src = `
    \${toggleRowHtml({ label: t('a'), checked: true })}
    \${toggleRowHtml({ label: t('b'), control: 'switch' })}
    <input type="checkbox" id="raw">
    <label class="toggle"><input type="checkbox" id="ok"><span class="toggle__track"></span></label>
    <label class="api-token-scopes__cell"><input type="checkbox" data-scope="x:read" /></label>
    <label class="reminder-preset">
      <input type="checkbox" class="js-default-reminder" value="10">
    </label>
    <label class="form-check backfill-moved__all">
      <input type="checkbox" id="backfill-moved-all" checked>
    </label>
    <label class="backfill-moved__item"><span>x</span></label>
    <label class="caldav-calendar-item"><input type="checkbox" class="cardav-addressbook-checkbox"></label>
    <input type="checkbox" class="caldav-reminder-checkbox">
    <input type="checkbox" id="raw-after-selection">`;
  // Die Auswahl-Ausnahme gilt nur fuer die Checkbox IN ihrem Label - die rohe
  // Checkbox danach zaehlt wieder.
  assert.deepEqual(scanSettingsCheckbox(src, 'public/settings/pages/x.ts').map((f) => f.what),
    ["toggleRowHtml ohne control: 'switch'", 'id="raw"', 'class="js-default-reminder"', 'id="raw-after-selection"']);
  assert.deepEqual(scanSettingsCheckbox(src, 'public/pages/calendar.js'), []);
});

test('Scanner: dead-i-rule faengt die reine i-Regel und laesst den svg-Zweig und die lebendigen Balken durch', () => {
  const css = `
    .a i { color: red; }
    .b > i { width: 1px; }
    .c i, .c svg { width: 2px; }
    .subscriptions-metadata-row__view > i { background: red; }
    .d .icon { color: blue; }
    @media (min-width: 1px) { .e i[data-lucide] { margin: 0; } }`;
  assert.deepEqual(scanDeadIRules(css).map((f) => f.what), ['.a i', '.b > i', '.e i[data-lucide]']);
});

test('Scanner: toolbar-new-btn faengt Markup, Selektor und CSS, nicht Kommentar und nicht die Dock-Beschriftung', () => {
  const bad = `
    <button class="btn btn--primary toolbar-new-btn" id="x-add">\${t('newLabel.x')}</button>
    if (main?.querySelector('.toolbar-new-btn')) return false;`;
  assert.equal(scanToolbarNewBtn(bad).length, 2);
  assert.equal(scanToolbarNewBtn('.toolbar-new-btn { display: none; }\n/* .toolbar-new-btn stand hier */').length, 1);
  const good = `
    // .toolbar-new-btn gab es bis Runde 7
    label.className = 'toolbar-new-btn__label';
    fab = createPageFab({ id: 'x-fab', dockLabel: t('newLabel.x') });`;
  assert.deepEqual(scanToolbarNewBtn(good), []);
});

test('Scanner: hover-reveal faengt die Aktion, die ein Vorfahr per :hover einblendet, und laesst Labels und Eigen-Hover durch', () => {
  const bad = `
    .note-card__delete { opacity: 0; }
    .note-card:hover .note-card__delete, .note-card:focus-within .note-card__open { opacity: 1; }
    .meal-slot:hover .meal-card__actions { opacity: 1; pointer-events: auto; }
    .row:hover > .row__edit-btn { visibility: visible; }`;
  assert.deepEqual(scanHoverReveal(bad).map((f) => f.what), [
    '.note-card:hover .note-card__delete', '.note-card:focus-within .note-card__open',
    '.meal-slot:hover .meal-card__actions', '.row:hover > .row__edit-btn']);
  const good = `
    .nav-sidebar:hover .nav-item__label { opacity: 1; }
    .row-action:hover { color: red; }
    .note-card:hover .note-card__title { opacity: 1; }
    .meal-card__actions { opacity: 1; }`;
  assert.deepEqual(scanHoverReveal(good), []);
});

test('Scanner: row-checkbox faengt die Auswahl-Checkbox in Zeilen und laesst Formularfelder und Schalter durch', () => {
  const bad = `
    <input type="checkbox" class="task-bulk-checkbox" data-task-id="1">
    <label class="contact-item__select"><input type="checkbox" class="contact-item__checkbox"></label>
    <label class="document-select"><input type="checkbox" data-select-id="7"></label>`;
  assert.equal(scanRowCheckbox(bad).length, 3);
  const good = `
    <input type="checkbox" id="bm-recurring" checked>
    <label class="form-check"><input type="checkbox" id="task-locked"></label>
    <input type="checkbox" role="switch" class="select-all-switch">`;
  assert.deepEqual(scanRowCheckbox(good), []);
});

test('Scanner: segment-indicator zaehlt Leisten minus Anschluesse und laesst die Bausteine aus', () => {
  const bad = `
    <div class="segmented x-filter" role="radiogroup"></div>
    <div class="budget-tabs page-toolbar__bar" role="tablist"></div>
    <div class="group-toggle group-toggle--icons"></div>
    renderSubTabs(toolbar, { semantics: 'tabs', tabs });`;
  assert.equal(scanSegmentIndicator(bad, 'public/pages/x.js').length, 4);
  const partly = `${bad}
    attachSegmentIndicator(el.querySelector('.budget-tabs'));`;
  assert.equal(scanSegmentIndicator(partly, 'public/pages/x.js').length, 3, 'jeder Anschluss nimmt eine Leiste');
  const good = `
    <div class="segmented__item is-active"></div>
    <div class="fasting-dial fasting-dial--segmented"></div>
    renderSubTabs(container, { semantics: 'nav', tabs, indicator: { key: 'health' } });
    import { attachSegmentIndicator } from '/utils/segment-indicator.ts';`;
  assert.deepEqual(scanSegmentIndicator(good, 'public/pages/x.js'), []);
  assert.deepEqual(scanSegmentIndicator(bad, 'public/utils/sub-tabs.ts'), [], 'der Baustein selbst zaehlt nicht');
});

test('Scanner: search-width faengt Modulbreiten der Kopfsuche, nicht Aussehen und nicht Suchen ausserhalb des Kopfes', () => {
  const classes = headSearchClasses([{ src: `
    renderPageSearch({ id: 'a', className: 'x-toolbar__search page-toolbar__center' })
    renderPageSearch({ id: 'b', className: 'split-search' })` }]);
  assert.deepEqual([...classes], ['x-toolbar__search'], 'Center-Slot und die benannten Nicht-Kopf-Suchen fallen weg');
  const bad = `
    .x-toolbar__search { flex: 1 1 0; max-width: 280px; margin-inline-start: auto; }
    @media (min-width: 1024px) { .x-toolbar > .x-toolbar__search { flex-basis: 0; } }`;
  assert.equal(scanSearchWidth(bad, classes).length, 2);
  const good = `
    .x-toolbar__search .page-search__input { color: red; }
    .x-toolbar__search[hidden] { display: none; }
    .split-search { max-width: 28rem; }`;
  assert.deepEqual(scanSearchWidth(good, classes), []);
});

test('Scanner: native-date faengt das native Datumsfeld (Template und DOM) und laesst den Kanon-Picker durch', () => {
  const bad = `
    <input class="input" id="document-expires-at" type="date" value="\${esc(x)}">
    <label>\${t('a')}<input type='date' name="from"></label>
    field.type = 'date';
    input.setAttribute("type", "date");`;
  assert.equal(scanNativeDate(bad, 'public/pages/x.js').length, 4);
  const good = `
    <yuvomi-datepicker id="document-expires-at" type="date" label="\${esc(l)}"></yuvomi-datepicker>
    <input type="month" class="form-input" id="lm-start">
    <input type="time" class="form-input">
    // <input type="date"> stand hier bis R14
    el.dataset.type = 'dates';`;
  assert.deepEqual(scanNativeDate(good, 'public/pages/x.js'), []);
  assert.deepEqual(scanNativeDate(bad, 'public/components/datepicker/index.ts'), [], 'der Baustein selbst zaehlt nicht');
});

test('Scanner: native-color faengt das native Farbfeld (Template und DOM) und laesst den Baustein durch', () => {
  const bad = `
    <input class="form-input form-input--color" name="color" type="color" value="\${esc(c)}">
    <input class="settings-color-button" type='color' id="x">
    field.type = 'color';
    input.setAttribute("type", "color");`;
  assert.equal(scanNativeColor(bad, 'public/pages/x.js').length, 4);
  const good = `
    \${colorPickerHtml({ name: 'color', value, labelledBy: 'l' })}
    // <input type="color"> stand hier bis R24
    <input type="text" class="form-input">`;
  assert.deepEqual(scanNativeColor(good, 'public/pages/x.js'), []);
  assert.deepEqual(scanNativeColor(bad, 'public/utils/color-picker.ts'), [], 'der Baustein selbst zaehlt nicht');
});

test('Scanner: swatch-dialect faengt die eigene Swatch-Klasse als Radio und laesst .color-swatch und Schmuck durch', () => {
  const bad = `
    <div class="note-color-swatch \${on ? 'note-color-swatch--active' : ''}" data-color="x"
         role="radio" tabindex="0"></div>
    <button type="button" role="radio" class="budget-color-swatch is-active" style="--swatch:x"></button>`;
  assert.deepEqual(scanSwatchDialect(bad, 'public/pages/x.js').map((h) => h.what), ['note-color-swatch', 'budget-color-swatch']);
  const good = `
    <button type="button" class="color-swatch color-swatch--active" role="radio" aria-checked="true"></button>
    <span class="filter-chip__swatch" aria-hidden="true"></span>
    <span class="cal-calendar-row__swatch" style="background-color:x" aria-hidden="true"></span>`;
  assert.deepEqual(scanSwatchDialect(good, 'public/pages/x.js'), []);
});

test('Scanner: Dialogregeln - edit-autofocus, advanced-hint, primary-disabled, people-checkbox fangen ihr Muster und lassen den Kanon durch', () => {
  const edit = `openModal({ title: isEdit ? t('a.edit') : t('a.new'), content });
    openSharedModal({ title: t('a.only'), content });
    openModal({ title: isEdit ? t('b.edit') : t('b.new'), initialFocus: isEdit ? 'edit' : 'first-field', content });`;
  assert.deepEqual(scanEditAutofocus(edit).map((h) => h.line), [1], 'nur der bearbeitende Dialog ohne initialFocus');
  const adv = `import { advancedSection } from '/components/modal/advanced-section.ts';
    \${advancedSection(fieldsHtml, { open })}
    \${advancedSection(fieldsHtml, { hint: t('x.topics'), open })}
    \${advancedSection(list, { label: t('x.fold') })}`;
  assert.deepEqual(scanAdvancedHint(adv, 'public/pages/x.js').map((h) => h.line), [2]);
  // Die lit-Zwillinge seit 2c (#3251): fold-markup und health/ui-parts zeichnen
  // denselben Falz als Vorlage. Ihre Definitionen sind kein Aufruf.
  const lit = `import { advancedSectionMarkup } from '/utils/fold-markup.ts';
    \${advancedSectionMarkup(html\`<p></p>\`, { open })}
    \${advancedSectionMarkup(fields, { hint: t('x.topics') })}
    cond ? advancedSectionTemplate(inner, { open: true }) : nothing
    \${advancedSectionTemplate(inner, { label: t('x.fold') })}
    export function advancedSectionMarkup(inner: unknown, { label, open = false, hint = '' }: { label?: string } = {}) {}
    export function advancedSectionTemplate(inner: unknown, { label, open = false, hint = '' }: { label?: string } = {}) {}`;
  assert.deepEqual(scanAdvancedHint(lit, 'public/pages/x/dialogs/y.ts').map((h) => h.line), [2, 4], 'beide Zwillinge, ohne ihre Definitionen');
  const prim = `saveBtn.disabled = true;
    saveBtn.disabled = false;
    save.disabled = !valid;
    submitBtn.disabled = n === 0;
    other.disabled = !ok;`;
  assert.deepEqual(scanPrimaryDisabled(prim).map((h) => h.line), [3, 4], 'Laden-Sperre ja, Gueltigkeits-Sperre nein');
  const ppl = `<input type="checkbox" name="participants" value="\${id}">
    <input type="checkbox" class="user-ms__checkbox" value="\${u.id}">
    <input type="checkbox" role="switch" id="member-active">
    <input type="checkbox" name="done">`;
  assert.deepEqual(scanPeopleCheckbox(ppl, 'public/pages/x.js').map((h) => h.line), [1]);
});

test('Scanner: section-action faengt btn--ghost und btn--secondary ohne --sm im Abschnittskopf und laesst Kanon durch', () => {
  const bad = `
    <div class="split-section-actions">
      <button class="btn btn--ghost btn--sm x-manage" type="button"><i data-lucide="users-round" aria-hidden="true"></i>\${t('a')}</button>
      <button class="btn btn--secondary x-create" type="button"><i data-lucide="plus" aria-hidden="true"></i>\${t('b')}</button>
    </div>`;
  assert.equal(scanSectionAction(bad).length, 2);
  const twoLabelled = `
    <div class="rw-section__actions">
      <button class="btn btn--secondary btn--sm rw-action-a" type="button"><i data-lucide="users-round" aria-hidden="true"></i>\${t('a')}</button>
      <button class="btn btn--secondary btn--sm rw-action-b" type="button"><i data-lucide="plus" aria-hidden="true"></i>\${t('b')}</button>
    </div>`;
  assert.equal(scanSectionAction(twoLabelled).length, 1, 'zwei beschriftete Aktionen werden als Fehler gemeldet');
  const good = `
    <div class="rw-section__actions">
      <button class="btn btn--secondary btn--icon btn--sm rw-section-tools popover-menu__trigger" type="button" aria-label="\${t('a')}"><i data-lucide="ellipsis" aria-hidden="true"></i></button>
      <button class="btn btn--secondary btn--sm rw-grant-bonus" type="button"><i data-lucide="plus" aria-hidden="true"></i>\${t('b')}</button>
    </div>`;
  assert.deepEqual(scanSectionAction(good), []);
});

test('Scanner: section-toolbar-create faengt nackten Erstell-Knopf im Abschnittskopf', () => {
  const bad = `
    <div class="split-panel-head section-toolbar">
      <h2>Gruppen</h2>
      <button class="btn btn--icon" id="split-add-group" aria-label="\${t('x')}">
        <i data-lucide="plus" aria-hidden="true"></i>
      </button>
    </div>`;
  assert.equal(scanSectionToolbarCreate(bad).length, 1);
  const badSectionHead = `
    <div class="split-section-head">
      <h3>Serien</h3>
      <button class="btn btn--icon x-recurring-add" aria-label="\${t('y')}">
        <i data-lucide="plus" aria-hidden="true"></i>
      </button>
    </div>`;
  assert.equal(scanSectionToolbarCreate(badSectionHead).length, 1, 'nackter Plus-Knopf in *-section-head wird gefangen');
  const good = `
    <div class="split-panel-head section-toolbar">
      <h2>Gruppen</h2>
      <button type="button" class="btn btn--secondary btn--icon btn--sm split-section-tools popover-menu__trigger"
              aria-label="\${t('common.moreActions')}">
        <i data-lucide="ellipsis" class="icon-md" aria-hidden="true"></i>
      </button>
    </div>`;
  assert.deepEqual(scanSectionToolbarCreate(good), []);
});

test('Scanner: section-action sieht den Abschnittskopf selbst und den Knopf hinter ${name} (#2119)', () => {
  const inline = `
    <div class="split-section-head">
      <h3 class="split-section-title">\${t('a')}</h3>
      \${canAct ? \`<button type="button" class="btn btn--ghost btn--sm split-recurring-add" data-recurring-add>
        <i data-lucide="plus" aria-hidden="true"></i>\${t('b')}
      </button>\` : ''}
    </div>`;
  assert.equal(scanSectionAction(inline).length, 1, 'btn--ghost direkt im *-section-head');
  const viaConst = `
  const setUp = canOpen ? \`
          <button class="btn btn--ghost btn--sm rw-money-setup" type="button">\${t('x')}</button>\` : '';
  return \`
      <section class="rw-section">
        <div class="rw-section__head">
          <h2 class="rw-section__title">\${t('y')}</h2>
          \${setUp}
        </div>
        <ul class="row-carrier"><li><button class="btn btn--ghost row-x">\${t('z')}</button></li></ul>
      </section>\`;`;
  const hits = scanSectionAction(viaConst);
  assert.equal(hits.length, 1, 'btn--ghost hinter ${setUp} im *__head - und nichts aus der Liste darunter');
  assert.match(hits[0].what, /rw-money-setup/);
  const nested = `
  const bar = \`
          <div class="split-section-actions">
            <button class="btn btn--secondary btn--sm" id="a">\${t('a')}</button>
            <button class="btn btn--secondary btn--sm" id="b">\${t('b')}</button>
          </div>\`;
  html(\`<div class="split-section-head"><div class="split-section-head__lead"><h3>\${t('c')}</h3></div>\${bar}</div>\`);`;
  assert.equal(scanSectionAction(nested).length, 1, 'zwei beschriftete Aktionen, einmal gemeldet, obwohl Kopf und Container sie beide sehen');
  const good = viaConst.replace('btn btn--ghost btn--sm rw-money-setup', 'btn btn--secondary btn--sm rw-money-setup');
  assert.deepEqual(scanSectionAction(good), []);
  const toolbar = `<div class="x-section-head section-toolbar"><button class="btn btn--secondary x-filter">\${t('f')}</button></div>`;
  assert.deepEqual(scanSectionAction(toolbar), [], 'ein Kopf, der section-toolbar ist, ist Werkzeugleiste (Suche + Filter)');
});

test('Scanner: action-hook faengt den Listener ohne Markup und laesst Menueeintrag, Helfer-id, Import und Dialog-Kanon durch (#2119)', () => {
  const bad = `
    const menu = popoverMenuHtml({ items: [{ icon: 'plus', label: t('a'), action: 'add-groupx' }] });
    root.querySelector('[data-action="add-group"]')?.addEventListener('click', open);`;
  assert.equal(scanActionHook(bad).length, 1);
  const empty = `const menu = popoverMenuHtml({ items: [] });\nroot.querySelector('[data-action="add-group"]')?.addEventListener('click', open);`;
  assert.equal(scanActionHook(empty).length, 1, 'ein leeres Menue traegt nichts');
  const good = bad.replace("'add-groupx'", "'add-group'");
  assert.deepEqual(scanActionHook(good), []);
  assert.deepEqual(scanActionHook(`x = \`<button data-action="go">\`;\ny.querySelector('[data-action="go"]');`), []);
  assert.deepEqual(scanActionHook(`areaEmptyHtml('/r', { action: { id: 'go-first', label } });\ny.querySelector('[data-action="go-first"]');`), []);
  assert.deepEqual(scanActionHook(`y.querySelector('[data-action="remove-x"]');`, [`({ action: 'remove-x' })`]), [], 'Gegenstueck im importierten Modul');
  assert.deepEqual(scanActionHook(`y.querySelector('[data-action="close-modal"]');`), []);
  assert.deepEqual(scanActionHook(`// '[data-action="old"]' war frueher hier`), [], 'Kommentar zaehlt nicht');
});

test('Scanner: cta-hook faengt die Leerzustand-Aktion mit ungebundenem Haken und laesst gebundene, onClick und Menues durch (#2210)', () => {
  const bad = `
    const action = isAdmin() ? { label: t('a'), icon: 'user-plus', className: 'rw-manage-participants' } : null;
    el.insertAdjacentHTML('beforeend', emptyState('trophy', t('b'), t('c'), action));
    el.querySelectorAll('[data-action="manage-participants"]').forEach(bind);`;
  assert.equal(scanCtaHook(bad).length, 1);
  const noHook = `mountEmptyState(el, { title: t('a'), action: { label: t('b'), icon: 'plus' } });`;
  assert.equal(scanCtaHook(noHook).length, 1, 'ohne onClick und ohne Haken');
  const good = bad.replace("className: 'rw-manage-participants'", "attrs: { 'data-action': 'manage-participants' }");
  assert.deepEqual(scanCtaHook(good), []);
  const byClass = `const action = { label: t('a'), className: 'rw-add-reward' };\nel.querySelector('.rw-add-reward')?.addEventListener('click', go);`;
  assert.deepEqual(scanCtaHook(byClass), []);
  const byData = `x({ action: { label: t('a'), attrs: { 'data-fasting-backfill': '' } } });\nel.querySelector('[data-fasting-backfill]');`;
  assert.deepEqual(scanCtaHook(byData), []);
  assert.deepEqual(scanCtaHook(`mountEmptyState(el, { action: { label: t('a'), onClick: go } });`), []);
  assert.deepEqual(scanCtaHook(`popoverMenuHtml({ items: [{ action: 'x', label: t('a'), icon: 'plus' }] });`), []);
  assert.deepEqual(scanCtaHook(`f({ action: { label: a.label, attrs: { 'data-action': a.id } } });`), [], 'Laufzeit-Wert: nicht beurteilbar');
});

test('Scanner: sheet-drag faengt Touch-Gesten an Blatt und Tafel ausserhalb des Helfers', () => {
  const bad = `
    panel.addEventListener('touchstart', (e) => {}, { passive: true });
    sheet.addEventListener("touchend", (e) => {});`;
  assert.equal(scanSheetDrag(bad, 'public/router.ts').length, 2);
  assert.deepEqual(scanSheetDrag(bad, 'public/utils/sheet-drag.ts'), [], 'der Helfer selbst zaehlt nicht');
  assert.deepEqual(scanSheetDrag(`rows.addEventListener('touchstart', f);\n// panel.addEventListener('touchmove', g)`, 'public/pages/x.js'), []);
});

// ---------------------------------------------------------------------------
// Der Helfer der Zeilenaktion (utils/row-action.ts)
// ---------------------------------------------------------------------------

const { rowActionHtml } = await import('../public/utils/row-action.ts');

test('Scanner: row-endzone-order faengt den Griff vor dem Mehr-Knopf und die Aktion dahinter, laesst [Aktion][Mehr][Griff] durch', () => {
  const griffZuerst = '<div class="list-row__actions"><button class="row-action list-row__drag" aria-label="x"><i data-lucide="grip-vertical"></i></button>${rowMenuHtml({ id: \'m\', label: l, items })}</div>';
  assert.equal(scanRowEndzoneOrder(griffZuerst).length, 1);
  const aktionDahinter = '<div>${rowMenuHtml({ id: \'m\', label: l, items })}${rowActionHtml({ icon: \'phone\', label: l })}</div>';
  assert.equal(scanRowEndzoneOrder(aktionDahinter).length, 1);
  const kanon = '<div>${rowActionHtml({ icon: \'phone\', label: l })}${rowMenuHtml({ id: \'m\', label: l, items })}<button class="row-action list-row__drag" aria-label="x"><i data-lucide="grip-vertical"></i></button></div>';
  assert.deepEqual(scanRowEndzoneOrder(kanon), []);
});

test('Scanner: row-primary-count faengt zwei sichtbare Handlungen und laesst eine plus Mehr-Knopf durch', () => {
  const zwei = '<div>${rowActionHtml({ icon: \'calendar-clock\', label: l })}${rowActionHtml({ icon: \'x\', label: l })}</div>';
  assert.equal(scanRowPrimaryCount(zwei).length, 1);
  const eine = '<div>${rowActionHtml({ icon: \'phone\', label: l })}${rowMenuHtml({ id: \'m\', label: l, items })}</div>';
  assert.deepEqual(scanRowPrimaryCount(eine), []);
});

test('Scanner: row-chevron-with-menu faengt den Wegweiser am Oeffner einer Zeile mit Mehr-Knopf, laesst reine Navigation durch', () => {
  const rezept = `
function rowEl(r) {
  const toggle = document.createElement('button');
  toggle.className = 'list-row__main--interactive recipe-row__toggle';
  toggle.insertAdjacentHTML('beforeend',
    '<i data-lucide="chevron-right" class="icon-sm" aria-hidden="true"></i>');
  more.className = 'row-action popover-menu__trigger';
}
`;
  assert.equal(scanRowChevronWithMenu(rezept).length, 1);
  const navigation = `
function areaRow(a) {
  return \`<a class="list-row" href="/x"><span class="list-row__main">\${a}</span><i data-lucide="chevron-right" aria-hidden="true"></i></a>\`;
}
`;
  assert.deepEqual(scanRowChevronWithMenu(navigation), []);
});

test('Scanner: form-novalidate faengt das Formular mit Feldregeln ohne novalidate, laesst maxlength und novalidate durch', () => {
  assert.equal(scanFormNovalidate('<form id="a"><input required></form>').length, 1);
  assert.equal(scanFormNovalidate('<form id="a" novalidate><input required></form>').length, 0);
  assert.equal(scanFormNovalidate('<form id="a"><input maxlength="64"></form>').length, 0);
  const dom = "function f() {\n  const form = document.createElement('form');\n  form.insertAdjacentHTML('beforeend', '<input type=\"url\" required>');\n}\n";
  assert.equal(scanFormNovalidate(dom).length, 1);
  assert.equal(scanFormNovalidate(dom.replace("('form');", "('form');\n  form.noValidate = true;")).length, 0);
});

test('rowActionHtml: type=button, Name mit Objekt escaped, Ton als Modifier, Icon stumm', () => {
  const html = rowActionHtml({ icon: 'trash-2', label: 'Kategorie "Obst" <loeschen>', action: 'delete', tone: 'danger', attrs: { 'data-id': 7 } });
  assert.match(html, /^<button type="button" class="row-action row-action--danger"/);
  assert.match(html, /data-action="delete"/);
  assert.match(html, /aria-label="Kategorie &quot;Obst&quot; &lt;loeschen&gt;"/);
  assert.match(html, /data-id="7"/);
  assert.match(html, /<i data-lucide="trash-2" aria-hidden="true"><\/i><\/button>$/);
  // Der Helfer faellt nicht selbst unter die Regeln, die er erfuellt.
  assert.deepEqual(scanRowAction(html), []);
  assert.deepEqual(scanRowActionName(html), []);
});

test('rowActionHtml: Anrufen als Link, ohne data-action, unbekannter Ton faellt weg', () => {
  const html = rowActionHtml({ icon: 'phone', label: 'Anna anrufen', href: 'tel:+49 1', tone: 'loud' });
  assert.match(html, /^<a class="row-action" aria-label="Anna anrufen" href="tel:\+49 1">/);
  assert.doesNotMatch(html, /data-action|type=/);
});

const { toggleRowHtml } = await import('../public/components/toggle-row.ts');

test('toggleRowHtml({ control: \'switch\' }): Label links, geteilte .toggle-Bahn rechts, role=switch; ohne Option bleibt die Haken-Zeile', () => {
  const sw = toggleRowHtml({ label: 'Push <an>', checked: true, control: 'switch', attrs: { id: 'push-on' } });
  assert.match(sw, /^<label class="toggle-row toggle-row--switch">/);
  assert.match(sw, /<span class="toggle-row__label">Push &lt;an&gt;<\/span><span class="toggle"><input type="checkbox" role="switch" id="push-on" checked><span class="toggle__track" aria-hidden="true"><\/span><\/span><\/label>$/);
  const hidden = toggleRowHtml({ label: 'Modul', control: 'switch', labelVisible: false });
  assert.match(hidden, /<span class="toggle-row__label sr-only">Modul<\/span>/);
  const check = toggleRowHtml({ label: 'Filter' });
  assert.match(check, /^<label class="toggle-row"><input type="checkbox">/);
  assert.doesNotMatch(check, /role="switch"|toggle__track/);
  // Dass die Bahn in der Shell gezeichnet ist: test-control-cascade.js.
});

// ---------------------------------------------------------------------------
// R22 bis R24: Verbote ueber den ganzen Baum. Sie standen als neun eigene Faelle
// mit je eigener Dateiliste am Ende dieser Datei (die Dialogfuesse allein als
// fuenf, einer je Runde); hier sind es Regeln des Ratchets wie jede andere.
// Was sich an der Seite zeigt, messen test-control-pages.js und
// test-control-cascade.js.
// ---------------------------------------------------------------------------

/**
 * R22 S10/D9/D12/D20: den Anfangsrand geben `.modal-panel__delete` und
 * `.modal-panel__footer-start`, die Gruppe `.modal-panel__footer-group`
 * (layout.css). `margin-right: auto` ist in ar/fa der Rand VOR dem Knopf - er
 * klebte dort neben der Primaeraktion (Codex an #1478). Ein `<span>` um das
 * Wort am Loeschen-Knopf blieb mobil sichtbar, weil decorateFooterDelete nur
 * loses Wort und `.btn__label` zur Wortspanne macht.
 * @param {string} src
 */
function scanFooterInlineStyle(src) {
  const hits = [];
  src.split('\n').forEach((line, i) => {
    if (/style="[^"]*margin-(?:left|right|inline-end)\s*:\s*auto/.test(line)) hits.push({ line: i + 1, what: 'Auto-Rand als Inline-Stil' });
    else if (/style="display:flex;gap:var\(--space-\d\)/.test(line)) hits.push({ line: i + 1, what: 'Knopfgruppe als Inline-Stil' });
    else if (/btn--danger-outline"[^>]*style="/.test(line)
      || /<button[^>]*(?:modal-delete|cm-delete|bd-delete)[^>]*style="/.test(line)) hits.push({ line: i + 1, what: 'Loeschen-Knopf mit Inline-Stil' });
  });
  for (const m of src.matchAll(/btn--danger-outline"[^>]*>\s*<i data-lucide="trash-2"[^>]*><\/i><span>/g)) hits.push({ line: lineOf(src, m.index), what: '<span> am Loeschen-Wort' });
  return hits;
}

/**
 * R24 G0-Shell-P3-1: Loeschen hat EINE Form. Bis dahin stand es in Leseblatt,
 * Detailspalte, Popover und Notiz-Lesedialog als roter Text ohne Kante.
 * @param {string} src
 * @param {string} file
 */
function scanDangerGhost(src, file) {
  if (file.endsWith('.css')) return [...eachRule(src)].filter((r) => /\.btn--danger-ghost\b/.test(r.selector)).map((r) => ({ what: r.selector.trim() }));
  return src.split('\n').flatMap((line, i) => (/danger-ghost/.test(line) && !/^\s*(?:\/\/|\*)/.test(line) ? [{ line: i + 1, what: line.trim() }] : []));
}

const BARE_TOGGLE = /<label class="toggle\b[^"]*"[^>]*>\s*(?:'\s*\+\s*')?<input\b([^>]*)>/g;

/**
 * R23 D8: Moduldialoge bauen ihren Schalter mit formSwitchRowHtml
 * (settings/components.ts). Eine freistehende `.toggle`-Bahn bleibt nur, wo eine
 * Zeile ihren Namen schon traegt - dann mit role=switch.
 * @param {string} src
 */
function scanToggleRole(src) {
  const hits = [];
  for (const m of src.matchAll(BARE_TOGGLE)) {
    if (!/role="switch"/.test(m[1])) hits.push({ line: lineOf(src, m.index), what: '.toggle ohne role=switch' });
  }
  for (const m of src.matchAll(/class="(form-check|rw-switch)\b/g)) hits.push({ line: lineOf(src, m.index), what: m[1] });
  return hits;
}

/**
 * R23 D10: ein Gruppentitel IN einer Liste ist Wort plus Zaehlstand, ohne
 * Zeichen (DESIGN.md, Icon vor dem Titel). Gelesen wird je Fundstelle bis zum
 * Zaehlstand; nur der Auf/Zu-Winkel darf darin stehen.
 * @param {string} src
 */
function scanGroupTitleIcon(src) {
  return groupTitles(src).flatMap(({ index, head }) => [...head.matchAll(/data-lucide="([^"]+)"/g)]
    .filter((icon) => icon[1] !== 'chevron-down').map((icon) => ({ line: lineOf(src, index), what: icon[1] })));
}

/** Die Gruppentitel mit Zaehlstand, je bis zu ihm: was die Regel wirklich liest. @param {string} src */
function groupTitles(src) {
  return [...src.matchAll(/list-group__title/g)].map((m) => {
    const rest = src.slice(m.index, m.index + 700);
    return { index: m.index, head: rest.slice(0, Math.max(rest.indexOf('list-group__count'), 0)) };
  }).filter(({ head }) => head);
}

/**
 * Jedes Suchfeld aus renderPageSearch ist mit derselben id verdrahtet. Die
 * Kapsel bringt einen Loeschen-Knopf mit, der `hidden` startet; nur
 * wirePageSearch blendet ihn beim Tippen ein, und page-search.css unterdrueckt
 * das native Kreuz (Kalender-Suche, Codex an #1478).
 * @param {string} src
 * @param {string} file
 */
function scanSearchUnwired(src, file) {
  if (file.endsWith('page-search.ts')) return [];
  const ids = (/** @type {RegExp} */ re) => [...src.matchAll(re)].map((m) => m[1].trim());
  const wired = new Set(ids(/wirePageSearch\([^,]+,\s*\{[\s\S]*?\bid:\s*([^,\n}]+)/g));
  return ids(/renderPageSearch\(\{[\s\S]*?\bid:\s*([^,\n}]+)/g).filter((id) => !wired.has(id)).map((id) => ({ what: id }));
}

/**
 * R23 D14 (Kanon D5): "Ein Leerzustand neben dem FAB hat keine zweite
 * Primaeraktion." Gescannt wird jeder Aufruf von
 * emptyStateHTML/emptyStateEl/mountEmptyState in einer Seite mit FAB, dessen
 * Aktion als Objekt-Literal mit `label:` im Aufruf steht: die Aktion traegt
 * `tone: 'secondary'`. Ausgenommen sind Fehler/kein Treffer (eigener Ton) und
 * Stellen, deren Kommentar im Aufruf sagt, dass dort KEIN FAB steht. Die
 * Dokumente bauen ihre Aktionen als Liste: test-control-pages.js.
 * Gelesen wird die Ordnerseite als Ganzes: FAB und Leerzustand stehen seit dem
 * Ordnerschnitt in zwei Dateien, je Datei traf die Regel nichts mehr.
 * @param {string} src
 */
function scanEmptyStatePrimary(src) {
  return emptyStateActions(src).filter(({ body }) => !/tone:\s*'secondary'/.test(body))
    .map(({ line }) => ({ line, what: 'Primaeraktion im Leerzustand neben dem FAB' }));
}

/** Die Leerzustand-Aktionen einer Seite mit FAB, die die Regel liest. @param {string} src */
function emptyStateActions(src) {
  /** @type {{ line: number, body: string }[]} */
  const out = [];
  if (!/createPageFab|pageFabHtml|setPageFabAction|class="page-fab"/.test(src)) return out;
  for (const m of src.matchAll(/(?:emptyState(?:HTML|El)|mountEmptyState)\((?:[^,()]*,\s*)?\{/g)) {
    let depth = 0;
    let j = m.index + m[0].length - 1;
    for (; j < src.length; j++) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}' && --depth === 0) break;
    }
    const call = src.slice(m.index, j + 1);
    if (/variant:\s*'(?:error|no-results)'/.test(call) || /kein FAB/.test(call)) continue;
    const action = /\baction:\s*[^{}]*?(\{[^{}]*?\blabel:[^}]*\})/.exec(call);
    if (action) out.push({ line: lineOf(src, m.index), body: action[1] });
  }
  // Die Aktion als eigene Konstante, die ein Helfer der Seite an den Leerzustand reicht (Belohnungen).
  for (const m of src.matchAll(/\bconst action = [^;{]*(\{[^{}]*?\blabel:[^}]*\})/g)) {
    if (/emptyState/.test(src.slice(m.index, m.index + 600))) out.push({ line: lineOf(src, m.index), body: m[1] });
  }
  return out;
}

/**
 * R23 N3: der Ziehplatz ist EIN leerer Schlitz (layout.css, `opacity: 1`), das Ziehbild deckend. Eine zweite
 * Deckung am gezogenen Element machte aus dem Platz wieder ein blasses Duplikat.
 * @param {string} css
 */
function scanDragOpacity(css) {
  return [...eachRule(css)].filter((r) => /\.sortable-(?:ghost|drag)(?![\w-])(?!\))/.test(r.selector) && /(?:^|[;\s])opacity\s*:(?!\s*1\s*(?:;|$))/.test(r.body))
    .map((r) => ({ what: r.selector.trim() }));
}

test('Scanner: footer-inline-style faengt Auto-Rand, Gruppe und Stil am Loeschen-Knopf und laesst die Klassen durch', () => {
  for (const bad of [
    '<button style="margin-right:auto">', '<button style="color:red;margin-left: auto">', '<button style="margin-inline-end:auto">',
    '<div style="display:flex;gap:var(--space-3)">', '<button class="btn btn--danger-outline" id="x" style="color:red">',
    '<button class="btn" id="bd-delete" style="order:1">', '<button class="btn btn--danger-outline"><i data-lucide="trash-2" aria-hidden="true"></i><span>Weg</span>',
  ]) assert.equal(scanFooterInlineStyle(bad).length, 1, bad);
  assert.deepEqual(scanFooterInlineStyle('<div class="modal-panel__footer-group"><button class="btn btn--danger-outline modal-panel__delete"><i data-lucide="trash-2"></i>Weg</button><i style="margin-top:4px"></i></div>'), []);
});

test('Scanner: danger-ghost faengt Klasse und Regel, laesst Kommentar und danger-outline durch', () => {
  assert.equal(scanDangerGhost("  variant: 'danger-ghost',", 'a.ts').length, 1);
  assert.equal(scanDangerGhost('.x .btn--danger-ghost { color: red; }', 'a.css').length, 1);
  assert.deepEqual(scanDangerGhost("  // danger-ghost gab es bis R24\n variant: 'danger-outline',", 'a.ts'), []);
});

test('Scanner: toggle-role faengt die Bahn ohne role=switch und die System-Checkbox als Schalter', () => {
  assert.equal(scanToggleRole('<label class="toggle"><input type="checkbox"></label>').length, 1);
  assert.equal(scanToggleRole('<div class="form-check"></div><div class="rw-switch"></div>').length, 2);
  assert.deepEqual(scanToggleRole('<label class="toggle"><input type="checkbox" role="switch"></label>'), []);
});

test('Scanner: group-title-icon faengt das Zeichen vor dem Zaehlstand und laesst den Winkel durch', () => {
  const title = (/** @type {string} */ icon) => `<h3 class="list-group__title"><i data-lucide="${icon}"></i>Obst<span class="list-group__count">3</span></h3><i data-lucide="trash-2"></i>`;
  assert.deepEqual(scanGroupTitleIcon(title('apple')).map((h) => h.what), ['apple']);
  assert.deepEqual(scanGroupTitleIcon(title('chevron-down')), []);
});

test('Scanner: search-unwired faengt das Feld ohne Verdrahtung und laesst das verdrahtete durch', () => {
  const field = "renderPageSearch({\n  id: 'a-search',\n})";
  assert.deepEqual(scanSearchUnwired(field, 'a.ts').map((h) => h.what), ["'a-search'"]);
  assert.equal(scanSearchUnwired(`${field}; wirePageSearch(root, { id: 'b-search' })`, 'a.ts').length, 1, 'eine andere id verdrahtet es nicht');
  assert.deepEqual(scanSearchUnwired(`${field}; wirePageSearch(root, { id: 'a-search' })`, 'a.ts'), []);
});

test('Scanner: empty-state-primary faengt die Primaeraktion neben dem FAB, laesst secondary, Fehler und Seiten ohne FAB durch', () => {
  const fab = 'createPageFab(); ';
  assert.equal(scanEmptyStatePrimary(`${fab}emptyStateHTML({ title: 'x', action: { label: 'y', icon: 'plus' } })`).length, 1);
  assert.equal(scanEmptyStatePrimary(`${fab}mountEmptyState(el, { title: 'x', action: ro ? null : {\n label: 'y' } })`).length, 1);
  assert.deepEqual(scanEmptyStatePrimary(`${fab}emptyStateHTML({ title: 'x', action: { label: 'y', tone: 'secondary' } })`), []);
  assert.deepEqual(scanEmptyStatePrimary(`${fab}emptyStateHTML({ variant: 'error', action: { label: 'y' } })`), []);
  assert.equal(scanEmptyStatePrimary(`${fab}emptyStateHTML({ title: 'x', action: { icon: 'plus', label: 'y' } })`).length, 1, 'auch wenn label nicht vorn steht');
  assert.equal(scanEmptyStatePrimary(`${fab}const action = ok ? { label: 'y' } : null;\nemptyState('gift', 'x', action);`).length, 1, 'als Konstante gereicht');
  assert.deepEqual(scanEmptyStatePrimary("emptyStateHTML({ title: 'x', action: { label: 'y' } })"), [], 'ohne FAB ist die Aktion die primaere');
});

test('Scanner: drag-opacity faengt eine Deckung an Ziehplatz und Ziehbild und laesst den geteilten Schlitz durch', () => {
  assert.equal(scanDragOpacity('.kanban-card.sortable-ghost { opacity: 0.4; }').length, 1);
  assert.equal(scanDragOpacity('.x.sortable-drag { color: red; opacity: .8 }').length, 1);
  assert.deepEqual(scanDragOpacity('.sortable-ghost { opacity: 1; } .sortable-ghost > * { visibility: hidden; } .w:not(.sortable-ghost) { opacity: 0.5; }'), []);
});

// ---------------------------------------------------------------------------
// Ratchet
// ---------------------------------------------------------------------------

/**
 * Bestand vom 2026-09-26 (Runde 5, Schritt 1), nachgezogen nach Schritt 2
 * (Integration i5): die Module sind umgestellt, jede Regel steht auf null.
 * Nur nach UNTEN aendern; waechst eine Zahl, ist das ein neuer Dialekt und
 * kein Grund, sie zu erhoehen.
 */
const PENDING = {
  'row-action': {},
  'row-action-name': {},
  // R18 (2026-10-07): Einkauf, Geburtstage, Schichtplan (fuenf Listen),
  // Darlehenstilgungen und Aufgaben sind umgestellt; der Essensplan traegt
  // keinen Papierkorb mehr. Ab hier ist jede neue Zone mit mehr als zwei
  // sichtbaren Zeilenaktionen und jede Textkapsel in einer Zeile rot.
  // Leer seit R24 S10: die Leiste des Dokumentbetrachters traegt Knoepfe mit
  // Wort (G4-Dokumente-P3-3), keine geliehenen `.row-action` mehr.
  'row-action-count': {},
  'row-text-capsule': {},
  // --- R21 (Critique 2026-10-21), D10 Zeilen-Endzone, nur nach UNTEN. ---
  // Leer seit #2152: die Verwalter (Abo-Kategorien und Zahlungsarten, Familie)
  // stellen den Griff ans Ende. Kategorien- und Schnelllinks-Verwalter trugen
  // den Griff als Span VOR der Zeile - fuer diesen Scanner unsichtbar, seit
  // #2152 ist er dort ein `.row-action.list-row__drag` und damit gezaehlt.
  // Gegen den Stand vor R21 rot gesehen: Einkauf (Griff vor dem Mehr-Knopf).
  'row-endzone-order': {},
  // Was bleibt, ist keine Zeile mit zwei Handlungen: zwei benannte Ausnahmen in
  // documents.js - die Leiste der KARTE (renderActions: Auge, Herunterladen;
  // in der Zeile blendet documents.css das Auge aus) und die Werkzeugleiste
  // des Betrachters (wie row-action-count) - und housekeeping.js, wo zwei
  // Zweige einer Bedingung stehen (Profil ODER Bearbeiten, nie beide). Gegen
  // den Stand vor R21 rot gesehen: die Konten der Belohnungen (Plan + Schliessen).
  // #2152: Tag-Verwalter und Abo-Verwalter fuehren Umbenennen und Loeschen im
  // Mehr-Knopf.
  'row-primary-count': {
    'public/pages/documents/dialogs/viewer.ts': 1,
    'public/pages/documents/views/card.ts': 1,
    'public/pages/housekeeping/views/staff.ts': 1,
  },
  // Leer seit R21: gegen den Stand davor rot gesehen (Rezeptzeile).
  'row-chevron-with-menu': {},
  // Leer seit R21 S9a (28 Formulare umgestellt): gegen den Stand davor rot gesehen.
  'form-novalidate': {},
  // BESTAND 2026-10-07 (R18), nur nach UNTEN: Zeilen, die ihren Papierkorb
  // noch dauerhaft zeigen. Die Kette hat die im Auftrag genannten Listen
  // umgestellt (Einkauf, Geburtstage, Schichtplan, Darlehen, Aufgaben,
  // Essensplan); diese hier sind die uebrigen - Verwalter-Dialoge
  // (Kategorien, Etiketten, Abo-Kategorien), Formularzeilen (Zutat entfernen),
  // Kommentare, Einstellungslisten. Wer eine anfasst, zieht sie auf
  // `rowMenuHtml()` um und senkt die Zahl.
  // 2026-10-16 (Critique D6): Notizen und Haushaltshilfe-Besuche loeschen
  // ueber ihren Mehr-Knopf. R19 Schritt 4: der Kategorien-Verwalter auch.
  // #2152: Tag-Verwalter, Abo-Verwalter, Familie (Mitglied entfernen,
  // Einladung widerrufen) ebenso.
  // #1800: Kommentare, Fasten-Verlauf, Abos, API-Tokens, Laborwerte und
  // Einnahmeplan loeschen ueber den Mehr-Knopf. Leer seit der Entscheidung zu
  // den Eingabezeilen (EXCEPTIONS unten): ab hier ist jede neue rot.
  'row-danger-visible': {},
  'search-field': {},
  'list-rows': {
    // Die drei Selektoren von `.list-rows` selbst. Kein Markup rendert die
    // Klasse mehr (JS-Zaehler null); die Regeln bleiben, bis
    // test:frontend-audit seine Zusagen (Flaeche, Lesemass, Container,
    // align-self) vom alten Traeger auf `.row-carrier` umgezogen hat.
    'public/styles/list-row.css': 3,
  },
  'floating-fab': {},
  'body-actions': {},
  'cancel-ghost': {},
  'footer-icon-delete': {},
  // Welche Schlagwoerter in den Live-Ordnern frei sind: Auswahl aus einer Menge in der
  // Haken-Zeile (`toggleRowHtml` ohne Schalter), bis zum Umbau auf lit-html von Hand gebaut.
  'settings-checkbox': { 'public/settings/pages/documents-live-folders.ts': 1 },
  // Leer seit Runde 5, Schritt 1: die 38 Regeln sind entfernt (je belegt,
  // dass dort kein <i> gerendert wird). Ab hier ist jede neue rot.
  'dead-i-rule': {},
  // --- Runde 7, Bestand 2026-09-27 (k7), nach der Integration (i7). Nur nach
  // UNTEN. ---
  // D3: leer - kein Modul baut den Kopfknopf selbst, die Weiche in
  // dockFabIntoToolbar (router.js) und die Regeln in layout.css sind weg.
  'toolbar-new-btn': {},
  // D7: leer seit Runde 8 (H14) - Notizen, Essensplan und der DMS-Treffer
  // "oeffnen" in Dokumenten zeigen ihre Aktionen dauerhaft.
  'hover-reveal': {},
  // D5: leer seit Runde 8 (H14) - Aufgaben, Kontakte und Dokumente waehlen
  // per Auswahlkreis und Pille.
  'row-checkbox': {},
  // D8: leer - jede Segment-/Tab-Leiste gleitet mit dem geteilten Indikator.
  'segment-indicator': {},
  // D4: leer - Breite und Lage der Kopfsuche traegt page-search.css allein.
  'search-width': {},
  // D2: leer seit Runde 7, Schritt 1 - Dialog-Sheet und Mehr-Blatt ziehen
  // ueber utils/sheet-drag.ts.
  'sheet-drag': {},
  // --- Runde 14, Bestand 2026-09-28 (g14, z14), nach der Integration (i14). ---
  // D9: leer - die letzten fuenf (documents.js 1, health.js 2,
  // health-fasting.js 2) sind yuvomi-datepicker. Ab hier ist jedes neue rot.
  'native-date': {},
  // --- Issue #2042 (2026-10-17): D5 Abschnittsaktion - leer ab Beginn. ---
  // Genau EINE btn--secondary btn--sm im Abschnittskopf; kein btn--ghost.
  'section-action': {},
  // Kein nackter btn--icon mit Plus-Icon in einer section-toolbar (#2042).
  'section-toolbar-create': {},
  // --- Issue #2119 (2026-10-25): Haken mit Gegenstueck - leer ab Beginn. ---
  'action-hook': {},
  'cta-hook': {},
  // --- Critique R24 S3 (2026-10-28), E6: EIN Farbwaehler. ---
  // "Kalender verwalten" ist seit S7 eine Zeilenliste mit Bearbeiten-Blatt
  // (colorPickerHtml) - kein natives Farbfeld mehr ausserhalb des Bausteins.
  'native-color': {},
  // Kuratierte TOKEN-Toene (Kontofarben, Kategorietoene) gehen seit S10 durch
  // colorPickerHtml({ options, custom: false }) - der Baustein nimmt
  // Token-Ausdruecke als `paint`.
  'swatch-dialect': {},
  // --- Critique R24 S3: Dialogregeln (DESIGN.md D4). Gebaut sind Regel und
  // Helfer, angewendet wird je Modul in S7-S11; die Listen sinken dort.
  // S7 Zeit (Kalender, Schichtplan, Geburtstage), S8 (Aufgaben, Belohnungen,
  // Haushaltshilfe, Entsorgung), S9 Kueche, S10 Geld & Ablage, S11
  // Gesundheit/Kontakte/Familie; Schnellzugriffe und Einstellungen S6.
  // R24 S11: Gesundheit, Kontakte, Geburtstage, Schnellzugriffe und die
  // Einstellungsblaetter der Gesundheit und der Adressbuch-Synchronisation
  // sind umgestellt. R24 S12: Termin, Notiz und eigenes Schichtplan-Feld
  // ebenso - die Liste ist leer.
  'edit-autofocus': {},
  'advanced-hint': {},
  // Die Rechte-Matrix hat seit R24 S11 (E11) keinen Speichern-Knopf mehr; der
  // Schichtplan meldet "Extra ohne Schichttyp" seit R24 S12 beim Absenden.
  'primary-disabled': {},
  'people-checkbox': {},
  // --- R22 bis R24, seit R8 (2026-12-28) hier: leer ab Beginn. ---
  'footer-inline-style': {},
  'danger-ghost': {},
  'toggle-role': {},
  'group-title-icon': {},
  'search-unwired': {},
  'empty-state-primary': {},
  'drag-opacity': {},
};

const HEAD_SEARCH = headSearchClasses(JS);
const JS_BY_FILE = new Map(JS.map(({ file, src }) => [file, src]));

const RULES = {
  'row-action': { files: JS, scan: (s) => scanRowAction(s), canon: '`.row-action` / `.row-action--danger` (utils/row-action.ts `rowActionHtml`)' },
  'row-action-name': { files: JS, scan: (s) => scanRowActionName(s), canon: 'aria-label mit Objekt, z. B. `t(\'common.deleteNamed\', { name })`' },
  'row-action-count': { files: JS, scan: (s) => scanRowActionCount(s), canon: 'hoechstens zwei sichtbare `.row-action` je Zeile, der Rest in `rowMenuHtml()` (utils/row-action.ts)' },
  'row-endzone-order': { files: JS, scan: (s) => scanRowEndzoneOrder(s), canon: 'Endzone [eine Handlung][Mehr-Knopf][Griff] - der Griff zuletzt, keine Aktion hinter dem Mehr-Knopf (DESIGN.md D10)' },
  'row-primary-count': { files: JS, scan: (s) => scanRowPrimaryCount(s), canon: 'hoechstens EINE sichtbare Handlung je Zeile, der Rest in `rowMenuHtml()` (DESIGN.md D10)' },
  'form-novalidate': { files: JS, scan: (s) => scanFormNovalidate(s), canon: '`<form novalidate>` + `reportFieldErrors(constraintErrors(form))` (components/form-feedback.ts) - keine Browser-Blase' },
  'row-chevron-with-menu': { files: JS, scan: (s) => scanRowChevronWithMenu(s), canon: 'Chevron nur an reiner Navigation; eine Zeile mit Mehr-Knopf traegt keinen (DESIGN.md D10)' },
  'row-text-capsule': { files: JS, scan: (s) => scanRowTextCapsule(s), canon: 'Bearbeiten/Loeschen einer Listenzeile = `rowMenuHtml()`, keine beschriftete `.btn`-Kapsel' },
  'row-danger-visible': { files: JS, scan: (s) => scanRowDangerVisible(s), canon: 'Loeschen einer Zeile = Eintrag in `rowMenuHtml()` (`danger: true`), kein sichtbarer Papierkorb' },
  'search-field': { files: JS, scan: (s) => scanSearchField(s), canon: '`renderPageSearch()` aus utils/page-search.ts (gefuellte Kapsel)' },
  'list-rows': { files: [...JS, ...CSS], scan: (s, f) => (f.endsWith('.css') ? scanListRowsCss(s) : scanListRowsJs(s)), canon: '`.row-carrier` (list-row.css)' },
  'floating-fab': { files: JS, scan: (s) => scanFloatingFab(s), canon: '`page-fab` mit `dockLabel` (utils/fab.ts)' },
  'body-actions': { files: JS, scan: (s) => scanBodyActions(s), canon: '`.modal-panel__footer` (mountFooter hebt sie an den Blattrand)' },
  'cancel-ghost': { files: JS, scan: (s) => scanCancelGhost(s), canon: 'Abbrechen = `btn btn--secondary` (nie ghost)' },
  'footer-icon-delete': { files: JS, scan: (s) => scanFooterIconDelete(s), canon: 'Loeschen im Dialogfuss = `btn btn--danger-outline` mit Text, links' },
  'settings-checkbox': { files: JS, scan: (s, f) => scanSettingsCheckbox(s, f), canon: '`toggleRowHtml({ ..., control: \'switch\' })`' },
  'dead-i-rule': { files: CSS, scan: (s) => scanDeadIRules(s), canon: 'keine Regel auf `<i>` - Lucide rendert `<svg>`; auf `svg` zielen' },
  'toolbar-new-btn': { files: [...JS, ...CSS], scan: (s) => scanToolbarNewBtn(s), canon: '`createPageFab({ dockLabel })` (utils/fab.ts) - die Shell dockt ihn an' },
  'hover-reveal': { files: CSS, scan: (s) => scanHoverReveal(s), canon: 'Aktionen dauerhaft sichtbar, ruhig per Tertiaerfarbe (ignore.md)' },
  'row-checkbox': { files: JS, scan: (s) => scanRowCheckbox(s), canon: 'Auswahlkreis ersetzt den Statuskreis, Leiste = `setBulkPill()` (utils/bulk-pill.ts)' },
  'segment-indicator': { files: JS_PAGES, scan: (s, f) => scanSegmentIndicator(s, f), canon: '`attachSegmentIndicator(bar)` bzw. `renderSubTabs({ indicator })` (utils/segment-indicator.ts)' },
  'search-width': { files: CSS.filter((f) => f.file !== 'public/styles/page-search.css'), scan: (s) => scanSearchWidth(s, HEAD_SEARCH), canon: '`--page-search-width` + Center-Slot (page-search.css), keine Modulbreite' },
  'sheet-drag': { files: JS, scan: (s, f) => scanSheetDrag(s, f), canon: '`wireSheetDrag()` (utils/sheet-drag.ts)' },
  'native-date': { files: JS, scan: (s, f) => scanNativeDate(s, f), canon: '`<yuvomi-datepicker type="date">` (components/datepicker/)' },
  'section-action': { files: JS, scan: (s) => scanSectionAction(s), canon: 'genau EINE `btn--secondary btn--sm` (Icon + Wort) im Abschnittskopf; Nebenaktionen hinter `popover-menu__trigger` mit `<modul>-section-tools` (DESIGN.md D5)' },
  'section-toolbar-create': { files: JS, scan: (s) => scanSectionToolbarCreate(s), canon: 'Erstell-Aktion im Abschnittskopf hinter `popover-menu__trigger`, kein nackter `btn--icon` mit Plus-Icon (DESIGN.md D5)' },
  'action-hook': { files: JS, scan: (s, f) => scanActionHook(s, importedSources(s, f, JS_BY_FILE)), canon: 'jedes `[data-action="x"]` im Listener hat ein `x` im Markup derselben Datei oder eines importierten Moduls (#2119)' },
  'native-color': { files: JS, scan: (s, f) => scanNativeColor(s, f), canon: '`colorPickerHtml()` + `wireColorPicker()` (utils/color-picker.ts) - Familientoene, "Eigene" dahinter (E6)' },
  'edit-autofocus': { files: JS, scan: (s) => scanEditAutofocus(s), canon: '`initialFocus: \'edit\'` an jedem Dialog, der auch bearbeitet (components/modal/, R23 D13)' },
  'advanced-hint': { files: JS, scan: (s, f) => scanAdvancedHint(s, f), canon: '`advancedSection(html, { hint })` - "Weitere Angaben" nennt, was dahinter liegt (Inventar-Muster)' },
  'primary-disabled': { files: JS, scan: (s) => scanPrimaryDisabled(s), canon: 'Primaerknopf immer aktiv, Pruefung beim Absenden (`reportFieldErrors(constraintErrors(form))`)' },
  'people-checkbox': { files: JS, scan: (s, f) => scanPeopleCheckbox(s, f), canon: '`renderUserMultiSelect()` (components/user-multi-select.ts) statt nativer Kaestchen je Person' },
  'swatch-dialect': { files: JS, scan: (s, f) => scanSwatchDialect(s, f), canon: '`.color-swatch` aus `colorPickerHtml()` (utils/color-picker.ts), keine eigene Swatch-Klasse je Modul' },
  // JS_PAGES: the action and its binding can stand in two parts of a folder page.
  'cta-hook': { files: JS_PAGES, scan: (s) => scanCtaHook(s), canon: 'eine Leerzustand-Aktion ohne `onClick` traegt einen Haken (`attrs: { \'data-action\' }`, `id`, Klasse), den die Datei bindet (#2210)' },
  'footer-inline-style': { files: JS, scan: (s) => scanFooterInlineStyle(s), reach: { of: (s) => s.split('btn--danger-outline').length - 1, min: 10 }, canon: '`.modal-panel__delete` / `.modal-panel__footer-start` / `.modal-panel__footer-group` (layout.css), kein Inline-Stil am Dialogfuss' },
  'danger-ghost': { files: [...JS, ...CSS], scan: (s, f) => scanDangerGhost(s, f), canon: 'Loeschen = `btn--danger-outline` mit Wort' },
  // settings/ steht mit Absicht draussen: components.ts dort IST der Schalter, den die Dialoge nehmen.
  'toggle-role': { files: JS.filter(({ file }) => /^public\/(?:(?:pages|components|utils)\/|[^/]+$)/.test(file)), scan: (s) => scanToggleRole(s), reach: { of: (s) => [...s.matchAll(BARE_TOGGLE)].length, min: 3 }, canon: '`formSwitchRowHtml()` (settings/components.ts), eine freistehende Bahn mit role=switch' },
  'group-title-icon': { files: JS.filter(({ file }) => file.startsWith('public/pages/')), scan: (s) => scanGroupTitleIcon(s), reach: { of: (s) => groupTitles(s).length, min: 5 }, canon: 'ein Gruppentitel ist Wort plus Zaehlstand, hoechstens mit Auf/Zu-Winkel (DESIGN.md)' },
  // JS_PAGES: Feld und Verdrahtung duerfen in zwei Teilen einer Ordnerseite stehen.
  'search-unwired': { files: JS_PAGES, scan: (s, f) => scanSearchUnwired(s, f), reach: { of: (s) => s.split('renderPageSearch({').length - 1, min: 10 }, canon: '`wirePageSearch()` mit der id aus `renderPageSearch()` (utils/page-search.ts)' },
  'empty-state-primary': { files: JS_PAGES.filter(({ file }) => file.startsWith('public/pages/')), scan: (s) => scanEmptyStatePrimary(s), reach: { of: (s) => emptyStateActions(s).length, min: 10 }, canon: 'Leerzustand neben dem FAB: `tone: \'secondary\'`, oder im Aufruf begruenden, dass dort kein FAB steht' },
  'drag-opacity': { files: CSS, scan: (s) => scanDragOpacity(s), reach: { of: (s) => [...eachRule(s)].filter((r) => /\.sortable-(?:ghost|drag)/.test(r.selector)).length, min: 5 }, canon: '`.sortable-ghost` in layout.css; die Deckung des Ziehbilds gibt utils/sortable.ts zurueck' },
};

/**
 * Benannte Ausnahmen, kein Bestand: sie bleiben, weil DESIGN.md sie nennt.
 * Eine neue Zeile hier braucht dort einen Satz.
 * @type {Record<string, Record<string, number>>}
 */
const EXCEPTIONS = {
  // D5 gilt neben dem FAB: im Reiter Berichte versteckt syncAddAction() ihn (TAB_CAPS ohne `add`), der
  // Leerzustand der Statistik ist dort der einzige Weg zum Eintrag. Die Regel liest die Ordnerseite, nicht den Reiter.
  'empty-state-primary': { 'public/pages/budget/': 1 },
  // D10: Eingabezeilen im offenen Formular (Telefon und E-Mail am Kontakt, Zutat) behalten ihr
  // sichtbares x, es nimmt nur eine noch nicht gespeicherte Eingabe weg (Ulas 2026-12-25, #1800).
  'row-danger-visible': {
    'public/pages/contacts/dialogs/form-parts.ts': 1,
    'public/utils/ingredient-row.ts': 1,
  },
};

function census(rule) {
  const { files, scan } = RULES[rule];
  const out = {};
  for (const { file, src } of files) {
    const hits = scan(src, file);
    if (hits.length) out[file] = hits;
  }
  return out;
}

if (process.env.CONTROL_DIALECT_DUMP) {
  const dump = {};
  for (const rule of Object.keys(RULES)) {
    dump[rule] = Object.fromEntries(Object.entries(census(rule)).map(([f, h]) => [f, h.length]));
  }
  const detail = {};
  for (const rule of Object.keys(RULES)) detail[rule] = census(rule);
  process.stdout.write(`${JSON.stringify(process.env.CONTROL_DIALECT_DUMP === 'detail' ? detail : dump, null, 2)}\n`);
}

test('Reichweite: die Scanner laufen ueber die ganze App (JS und CSS)', () => {
  assert.ok(JS.length >= 150, `nur ${JS.length} JS-Dateien gelesen - der Walker ist kaputt`);
  assert.ok(CSS.length >= 40, `nur ${CSS.length} CSS-Dateien gelesen`);
  assert.ok(JS.some((f) => f.file === 'public/pages/budget/index.ts'));
  assert.ok(JS.some((f) => f.file.startsWith('public/settings/pages/')));
  assert.deepEqual(Object.keys(PENDING).sort(), Object.keys(RULES).sort());
  for (const rule of ['toggle-role', 'group-title-icon']) assert.ok(RULES[/** @type {keyof typeof RULES} */ (rule)].files.length > 50, `${rule}: die Suche sieht die Module`);
});

for (const rule of Object.keys(RULES)) {
  test(`${rule}: kein neuer Abweichler (Kanon: ${RULES[rule].canon})`, () => {
    const pending = PENDING[rule];
    // Ein Muster, das nichts mehr trifft, ist kein "alles erledigt": was die Regel mustert, muss es geben.
    const { reach, files } = /** @type {{ files: { src: string }[], reach?: { of: (src: string) => number, min: number } }} */ (RULES[/** @type {keyof typeof RULES} */ (rule)]);
    const seen = reach ? files.reduce((n, { src }) => n + reach.of(src), 0) : 0;
    assert.ok(!reach || seen >= reach.min, `Reichweite: die Regel liest nur ${seen} Stellen (mindestens ${reach?.min})`);
    const problems = [];
    for (const [file, hits] of Object.entries(census(rule))) {
      const allowed = (pending[file] ?? 0) + (EXCEPTIONS[rule]?.[file] ?? 0);
      if (hits.length > allowed) {
        problems.push(`${file}: ${hits.length} Funde, erlaubt ${allowed}\n    `
          + hits.map((h) => `${h.line ? `:${h.line} ` : ''}${h.what}`).join('\n    '));
      }
    }
    assert.deepEqual(problems, [], `Neuer Dialekt - Kanon ist ${RULES[rule].canon} (DESIGN.md "Komponenten-Kanon"):\n  ${problems.join('\n  ')}`);
  });

  test(`${rule}: die Ausnahmeliste ist aktuell (sinkt nur; rot = ein Fix wirkt, Integration streicht)`, () => {
    const now = census(rule);
    const stale = [];
    for (const [file, allowed] of [...Object.entries(PENDING[rule]), ...Object.entries(EXCEPTIONS[rule] ?? {})]) {
      const count = now[file]?.length ?? 0;
      if (count < allowed) stale.push(`${file}: ${allowed} -> ${count}${count === 0 ? ' (Zeile loeschen)' : ''}`);
    }
    assert.deepEqual(stale, [], `PENDING/EXCEPTIONS['${rule}'] nachziehen:\n  ${stale.join('\n  ')}`);
  });
}

// ---------------------------------------------------------------------------
// Die Rueckfrage der Sammelaktions-Pille (utils/bulk-pill.ts) als Programm
//
// ANLASS (R11, 2026-09-27): die Dokumente-Auswahl zog in die Pille, und dabei
// ging der Satz verloren, der vor dem Sammel-Loeschen stand - einen Papierkorb
// gibt es nicht. Die Frage selbst kann ihn nicht tragen: gemessen bei 390px
// passte "12 Dokumente endgueltig loeschen? Kein Papierkorb." in 15 von 24
// Sprachen nicht in eine Zeile (die Frage bricht bewusst nicht innen um).
// Also traegt die Rueckfrage eine optionale Detailzeile - eigene Zeile unter
// Frage und Wahl, im Gruppennamen mitgelesen, und wer sie nicht setzt, bekommt
// die Pille wie bisher.
// ---------------------------------------------------------------------------

class PillEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attrs = {};
    this.classes = new Set();
    this.listeners = {};
    this.textContent = '';
    this.disabled = false;
    this.id = '';
    this.classList = { add: (c) => this.classes.add(c), contains: (c) => this.classes.has(c) };
  }
  set className(v) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classes].join(' '); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) { return this.all().filter((c) => c.classes.has(sel.replace(/^\./, ''))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  contains() { return false; }
  focus() {}
}

async function withPillDom(run) {
  const layer = { bar: null, replaceChildren(...n) { this.bar = n[0] ?? null; }, querySelector() { return this.bar; } };
  const saved = globalThis.document;
  globalThis.document = {
    activeElement: null,
    getElementById: (id) => (id === 'bulk-pill-layer' ? layer : null),
    createElement: (tag) => new PillEl(tag),
  };
  try {
    const { setBulkPill } = await import('../public/utils/bulk-pill.ts');
    await run({ setBulkPill, layer });
  } finally {
    globalThis.document = saved;
  }
}

/** Oeffnet die Rueckfrage der ersten Kapsel und liefert die Pille danach. */
function openConfirm(layer) {
  layer.bar.querySelector('.list-bulkbar__action').listeners.click();
  return layer.bar;
}

test('Pillen-Rueckfrage: confirm.detail steht als eigene Zeile unter Frage und Wahl und im Gruppennamen', async () => {
  await withPillDom(async ({ setBulkPill, layer }) => {
    setBulkPill({ label: '3 ausgewaehlt', actions: [
      { label: 'Loeschen', count: 3, danger: true, confirm: { question: '3 Dokumente loeschen?', detail: 'Kein Papierkorb.' }, onClick() {} },
    ] });
    // Im Ruhezustand steht die Detailzeile nicht - sie gehoert zur Frage.
    assert.equal(layer.bar.querySelector('.list-bulkbar__detail'), null);

    const bar = openConfirm(layer);
    assert.ok(bar.classes.has('list-bulkbar--confirming'));
    const detail = bar.querySelector('.list-bulkbar__detail');
    assert.ok(detail, 'die Rueckfrage zeigt ihre Detailzeile');
    assert.equal(detail.textContent, 'Kein Papierkorb.');
    // Direktes Kind der Pille NACH dem Paar: eine eigene Zeile unter Frage und
    // Wahl, nicht zwischen Abbrechen und Bestaetigen.
    const kinder = bar.children.map((c) => c.className);
    assert.deepEqual(kinder, ['list-bulkbar__subject', 'list-bulkbar__choices', 'list-bulkbar__detail']);
    // Der Fokuswechsel in die Gruppe liest ihren Namen - der Satz muss darin
    // stehen, sonst hoert ihn niemand (die Rueckfrage hat keine Live-Region).
    const ids = bar.getAttribute('aria-labelledby').split(/\s+/);
    assert.deepEqual(ids, [bar.children[0].id, detail.id]);
    assert.ok(detail.id && detail.id !== bar.children[0].id);
  });
});

test('Pillen-Rueckfrage: ohne confirm.detail bleibt die Pille, wie sie war', async () => {
  await withPillDom(async ({ setBulkPill, layer }) => {
    setBulkPill({ label: '2 ausgewaehlt', actions: [
      { label: 'Loeschen', danger: true, confirm: { question: '2 Aufgaben loeschen?' }, onClick() {} },
    ] });
    const bar = openConfirm(layer);
    assert.equal(bar.querySelector('.list-bulkbar__detail'), null);
    assert.deepEqual(bar.children.map((c) => c.className), ['list-bulkbar__subject', 'list-bulkbar__choices']);
    assert.equal(bar.getAttribute('aria-labelledby'), bar.children[0].id);
  });
});

test('Pillen-Rueckfrage: die Bestaetigung wartet laenger als ein Doppeltipp, Abbrechen nicht', async () => {
  await withPillDom(async (/** @type {any} */ { setBulkPill, layer }) => {
    setBulkPill({ label: '2 ausgewaehlt', actions: [
      { label: 'Loeschen', danger: true, confirm: { question: '2 Aufgaben loeschen?' }, onClick() {} },
    ] });
    // Beide Kapseln liegen bei 390 und 414px auf derselben Stelle: der zweite Tipp traefe die Bestaetigung.
    /** @type {[() => void, number][]} */
    const waits = [];
    const { setTimeout: later } = globalThis;
    globalThis.setTimeout = /** @type {any} */ ((/** @type {any} */ fn, /** @type {any} */ ms) => { waits.push([fn, ms]); return 0; });
    /** @type {any} */
    let bar;
    try { bar = openConfirm(layer); } finally { globalThis.setTimeout = later; }
    const [cancel, confirm] = bar.querySelector('.list-bulkbar__choices').children;
    assert.deepEqual([Boolean(cancel.disabled), confirm.disabled], [false, true]);
    assert.equal(waits.length, 1);
    assert.ok(waits[0][1] >= 250 && waits[0][1] <= 500, `zwischen Doppeltipp und gelesener Antwort: ${waits[0][1]}ms`);
    waits[0][0]();
    assert.equal(confirm.disabled, false);
  });
});
