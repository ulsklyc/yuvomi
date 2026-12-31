/**
 * Modul: HTML Utilities
 * Zweck: XSS-Schutz fuer innerHTML-basiertes Rendering
 * Abhaengigkeiten: /utils/markdown-checklist.js
 */

import { matchChecklistLine } from '../shared/markdown-checklist.ts';
import { esc } from '../shared/html-escape.ts';

// esc() wohnt seit #944 nebenan und wird hier weiter angeboten: die rund
// siebzig Aufrufer im Frontend importieren es unveraendert von hier, waehrend
// der Mail-Versand im Backend nur das schmale Modul zieht statt dieser Datei
// samt Notiz-Renderer. Eine Funktion, zwei Adressen - keine zweite Fassung.
export { esc };

/**
 * DER PFLICHTSTERN, EIN MUSTER (Critique 2026-10-05, R16). Er stand auf zwei
 * Arten da: als Element hinter dem Label (elf Stellen) und als " *" im
 * Locale-Text selbst (13 Schluessel in jeder Sprache) - dort las ihn der
 * Screenreader als "Name Stern" mit, er trug kein Warnrot, und derselbe
 * Schluessel stand in einer Leseansicht als "Gesamtbetrag *" da. Jetzt: der
 * Locale-Text nennt nur das Feld, der Stern ist dieses Element
 * (`.required-marker`, layout.css), aus dem Baum genommen - die Pflicht selbst
 * sagt das Feld (`required`/`aria-required`). Guard: test-frontend-audit.
 */
export const REQUIRED_MARK = '<span class="required-marker" aria-hidden="true"> *</span>';

/**
 * Linkziel fuer eine Adresse aus fremder Hand (vCard-Website, Rezept-URL):
 * nur http(s), sonst ''. `esc()` schuetzt das Attribut, nicht das Schema -
 * ein `javascript:` bliebe ein klickbarer Link.
 * @returns die Adresse oder '' (dann kein Link)
 */
export function externalHref(value: unknown): string {
  const url = String(value ?? '').trim();
  return /^https?:\/\/\S/i.test(url) ? url : '';
}

/**
 * Normalisiert einen iCalendar LOCATION-String fuer die Anzeige.
 * Entfernt ICS-Backslash-Escapes (RFC 5545 §3.3.11) und fasst
 * mehrzeilige Adressen zu einem einzeiligen String zusammen.
 *
 * @param {string|null|undefined} raw
 * @returns {string}
 */
/**
 * Wendet Inline-Markdown auf ein bereits zeilenweise zerlegtes Segment an.
 * Escapet zuerst vollständig (XSS), führt danach nur vertrauenswürdige Tags ein.
 * Unterstützt: <u>Unterstreichung</u> (vom Editor als Literal eingefügt),
 * `Code`, [Text](url) (nur http/https/mailto), **fett**, ~~durchgestrichen~~, *kursiv*.
 *
 * An underline may span several lines. `underline` carries it from one segment to the next, and
 * each segment closes its own tag: left open, the browser would draw it around the next box, and
 * that box would no longer be a child of its item.
 *
 * @returns HTML-sicheres Inline-Fragment
 */
function inlineMarkdown(segment: string, underline: { open: boolean }): string {
  const before = underline.open ? '<u>' : '';
  // Unterstreichung: der Editor fügt literale <u>…</u> ein → nach esc() reaktivieren
  let out = before + esc(segment).replace(/&lt;(\/?)u&gt;/g, (_tag, end) => {
    if (underline.open === !end) return '';
    underline.open = !end;
    return end ? '</u>' : '<u>';
  }) + (underline.open ? '</u>' : '');
  // Inline-Code zuerst, damit Marker darin nicht als Emphase interpretiert werden
  out = out.replace(/`([^`]+?)`/g, '<code class="note-md-code">$1</code>');
  // Links: nur sichere Schemata, sonst als Literal belassen. url ist bereits escaped.
  out = out.replace(/\[([^\]]+?)\]\(([^)\s]+?)\)/g, (whole, label, url) => {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return whole;
    return `<a class="note-md-link" href="${url}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;
  });
  // Emphase: fett vor kursiv (verbraucht **), durchgestrichen beliebig
  out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/~~(.+?)~~/g, '<s>$1</s>');
  out = out.replace(/\*([^*]+?)\*/g, '<em>$1</em>');
  return out;
}

/**
 * Entfernt die Inline-Marker aus einem Segment und gibt reinen Text zurück.
 *
 * Für Attributwerte, die kein Markup vertragen — namentlich den zugänglichen
 * Namen eines Kästchens. `**Milch** kaufen` soll dort als „Milch kaufen"
 * ankommen und nicht als „Sternchen Sternchen Milch".
 *
 * @returns Klartext (noch nicht HTML-escaped)
 */
function stripInlineMarkdown(segment: string): string {
  return String(segment ?? '')
    .replace(/<\/?u>/g, '')
    .replace(/`([^`]+?)`/g, '$1')
    .replace(/\[([^\]]+?)\]\(([^)\s]+?)\)/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\*([^*]+?)\*/g, '$1')
    .trim();
}

/** Deepest list level; an item indented further stays on it (#3794). */
const MAX_LIST_LEVELS = 4;

/** An open list. `col` is the indent of its items in columns. */
type ListLevel = { kind: 'ul' | 'ol' | 'check'; col: number };

const LIST_OPEN = {
  ul:    '<ul class="note-md-ul">',
  ol:    '<ol class="note-md-ol">',
  check: '<ul class="note-md-ul note-md-checklist">',
};

/** Width of a line's indent in columns: a tab reaches the next multiple of four. */
function indentColumns(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === ' ') col += 1;
    else if (ch === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

/** Does this line close a fence of `length` backticks? */
function closesFence(line: string, length: number): boolean {
  const run = line.trim();
  return run.length >= length && /^`+$/.test(run);
}

/** Takes up to `max` characters of indent off a line: what the fence itself was indented by. */
function dropIndent(line: string, max: number): string {
  let at = 0;
  while (at < max && (line[at] === ' ' || line[at] === '\t')) at += 1;
  return line.slice(at);
}

/**
 * Rendert die Markdown-Teilmenge des Notiz-Editors zu sicherem HTML — in
 * voller Parität mit der Editor-Toolbar: Überschriften (#–###), ungeordnete
 * und geordnete Listen, Checklisten (- [ ] / - [x]), Zitate (>), Trennlinien
 * (---), Inline-Code, Links sowie **fett** / *kursiv* / ~~strike~~ / <u>.
 * Beyond the toolbar (#3794): lists nested up to four levels and code blocks
 * between ``` lines.
 *
 * Alle Nutzertexte werden über esc()/inlineMarkdown() escaped; nur statische,
 * vertrauenswürdige Block-Tags werden eingeführt. Rückgabe ist für
 * insertAdjacentHTML bestimmt.
 *
 * Checklisten-Kästchen sind standardmäßig Dekoration (`aria-hidden`), weil der
 * Renderer nicht wissen kann, ob sein Aufrufer den Text auch zurückschreiben
 * kann. Wer das kann, setzt `checklist.interactive` und bekommt echte
 * Bedienelemente mit der Quellzeilennummer am Element — der Aufrufer schaltet
 * dann über den Index um, nicht über den Text. Das Dashboard darf das
 * ausdrücklich nicht: es zeigt einen gekürzten Auszug, dessen Zeilennummern
 * nicht die der Notiz sind.
 *
 * DIE DRITTE FORM IST FÜR DEN, DER DEN GANZEN TEXT SIEHT UND TROTZDEM NICHT
 * SCHREIBEN DARF (#467): `checklist.stateLabels` macht aus dem Kästchen ein
 * Zustandszeichen statt eines Bedienelements. Die Dekorationsform wäre dort zu
 * wenig - sie ist `aria-hidden`, und damit verlöre ein Nur-lesen-Nutzer genau
 * die Auskunft, die diese Zeile trägt: ob der Punkt erledigt ist. Dieselbe
 * Bauart wie die `--static`-Zeichen in den Aufgaben (public/styles/tasks.css):
 * was Zustand ANZEIGT, bleibt lesbar; was nur handelt, verschwindet.
 *
 * @returns HTML string
 */
export type MarkdownLightOptions = {
  checklist?: { interactive?: boolean; toggleLabel?: string; stateLabels?: { checked: string; unchecked: string } };
};

export function renderMarkdownLight(text: string | null | undefined, options: MarkdownLightOptions = {}): string {
  if (!text) return '';

  const liveChecklist = options.checklist?.interactive === true;
  const toggleLabel   = options.checklist?.toggleLabel ?? '';
  // Nur ohne `interactive` - ein Kästchen ist entweder Bedienelement oder
  // Zeichen, nie beides.
  const stateLabels   = liveChecklist ? null : options.checklist?.stateLabels ?? null;

  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const html: string[] = [];
  // The open lists, outermost first. The last <li> of each is still open, so
  // that a deeper list lands inside the item it belongs to.
  const levels: ListLevel[] = [];
  let para: string[] = [];
  const underline = { open: false };

  const flushPara = () => {
    if (para.length) { html.push(`<p class="note-md-p">${para.join('<br>')}</p>`); para = []; }
  };
  const closeLevel = () => {
    html.push(levels.pop()!.kind === 'ol' ? '</li></ol>' : '</li></ul>');
  };
  const closeList = () => {
    while (levels.length) closeLevel();
  };
  /**
   * Opens the <li> of a list line on the level its indent asks for. Two columns
   * more than the list above are one level deeper; less is the same level, so a
   * stray space does not nest.
   */
  const openItem = (line: string, kind: ListLevel['kind'], open: string) => {
    flushPara();
    let col = indentColumns(line);
    while (levels.length > 1 && col < levels[levels.length - 2].col + 2) closeLevel();
    const level = levels.at(-1);
    if (level && (col < level.col + 2 || levels.length === MAX_LIST_LEVELS)) {
      col = level.col = Math.min(level.col, col);
      if (level.kind === kind) { html.push('</li>', open); return; }
      closeLevel();
    }
    levels.push({ kind, col });
    html.push(LIST_OPEN[kind], open);
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    // Fenced code block: read first, nothing inside it is markdown. The language
    // behind the opening fence is dropped; without a closing one the block runs
    // to the end of the text.
    const fence = line.match(/^([ \t]*)(`{3,})[^`]*$/);
    if (fence) {
      flushPara(); closeList();
      const code: string[] = [];
      while (++index < lines.length && !closesFence(lines[index], fence[2].length)) {
        code.push(dropIndent(lines[index], fence[1].length));
      }
      html.push(`<pre class="note-md-pre"><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }
    // Trennlinie
    if (/^ {0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flushPara(); closeList(); html.push('<hr class="note-md-hr">'); continue;
    }
    // Überschrift (#–###)
    let m = line.match(/^ {0,3}(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (m) {
      flushPara(); closeList();
      html.push(`<div class="note-md-h${m[1].length}">${inlineMarkdown(m[2], underline)}</div>`);
      continue;
    }
    // Zitat
    m = line.match(/^ {0,3}>\s?(.*)$/);
    if (m) {
      flushPara(); closeList();
      html.push(`<blockquote class="note-md-quote">${inlineMarkdown(m[1], underline)}</blockquote>`);
      continue;
    }
    // Checklisten-Eintrag — dieselbe Regel, nach der die Route zurückschreibt
    const item = matchChecklistLine(line);
    if (item) {
      // Das Kästchen trägt seinen Namen selbst statt den Eintragstext zu
      // umschließen: der darf einen Link enthalten, und ein <a> in einem
      // <button> ist kein gültiges HTML. Die Trefferfläche wächst deshalb per
      // CSS über die 1em der Box hinaus, nicht über das Markup.
      const zustandsLabel = stateLabels
        ? `${stripInlineMarkdown(item.text)}: ${item.checked ? stateLabels.checked : stateLabels.unchecked}`
        : '';
      const box = liveChecklist
        ? `<button type="button" class="note-md-box" role="checkbox" aria-checked="${item.checked}"`
          + ` data-md-line="${index}" data-md-checked="${item.checked ? '1' : '0'}"`
          + ` aria-label="${esc(stripInlineMarkdown(item.text) || toggleLabel)}"></button>`
        : stateLabels
          ? `<span class="note-md-box" role="img" aria-label="${esc(zustandsLabel)}"></span>`
          : '<span class="note-md-box" aria-hidden="true"></span>';
      openItem(line, 'check', `<li class="note-md-check${item.checked ? ' is-checked' : ''}">${box}<span>${inlineMarkdown(item.text, underline)}</span>`);
      continue;
    }
    // Ungeordnete Liste
    m = line.match(/^[ \t]*[-*+]\s+(.*)$/);
    if (m) { openItem(line, 'ul', `<li>${inlineMarkdown(m[1], underline)}`); continue; }
    // Geordnete Liste
    m = line.match(/^[ \t]*\d+[.)]\s+(.*)$/);
    if (m) { openItem(line, 'ol', `<li>${inlineMarkdown(m[1], underline)}`); continue; }
    // Leerzeile → Absatz-Grenze
    if (line.trim() === '') { flushPara(); closeList(); continue; }
    // Fließtext
    closeList();
    para.push(inlineMarkdown(line, underline));
  }
  flushPara();
  closeList();
  return html.join('');
}

export function fmtLocation(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/\\[Nn]/g, '\n')   // \n / \N → newline
    .replace(/\\,/g,  ',')      // \, → ,
    .replace(/\\;/g,  ';')      // \; → ;
    .replace(/\\\\/g, '\\')     // \\ → \
    .replace(/[\n\r;]+/g, ', ') // newlines / semicolons → ", "
    .replace(/\s*,\s*/g, ', ')  // normalize spaces around commas
    .replace(/(?:,\s*){2,}/g, ', ') // collapse double commas
    .replace(/  +/g, ' ')
    .replace(/^[,\s]+|[,\s]+$/g, ''); // trim leading/trailing commas
}
