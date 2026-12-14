import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { renderMarkdownLight } from '/utils/html.js';
import { TILE_PARTS, fillRows, isTallSize, listMoreLine, listRowCap, listTotal, tileColumns, tileSpan } from '../tile-grid.ts';
import { widgetEmpty, widgetHeader } from '../tile-parts.ts';
import { foreign } from '../markup.ts';

interface NoteCategory {
  name?: string | null;
  scope?: string | null;
}

export interface Note {
  id: number;
  title?: string | null;
  content?: string | null;
  color?: string | null;
  pinned?: boolean;
  categories?: NoteCategory[] | null;
}

export const noteCategoryName = (category: NoteCategory | null | undefined) => String(category?.name || '');
export const noteCategoryScope = (category: NoteCategory | null | undefined) => t(
  category?.scope === 'personal' ? 'noteCategories.personal' : 'noteCategories.household',
);

export function renderPinnedNotes(allNotes: Note[], size: string, total: number | null = null) {
  /* WIE VIELE ZEILEN, ENTSCHEIDET DIE KACHEL - wie bei jeder anderen
   * Listenkachel (`listRowCap`). Die Notizen waren die einzige, die ihre Groesse
   * gar nicht las: der Server schnitt bei drei, und drei war damit die
   * Obergrenze fuer jede Fassung. Ab Werk steht die Kachel auf 1x2, also hoch -
   * unter drei Zeilen blieb rund ein Drittel der Karte leer, und wer fuenf
   * Notizen angepinnt hatte, sah drei davon und keinen Hinweis auf die
   * uebrigen (#928). Dieselbe Korrektur haben die Geburtstage schon bekommen;
   * die Notizen wurden dabei uebersehen. */
  const cap = listRowCap(size);
  const fill = fillRows(allNotes.length, cap);
  const notes = allNotes.slice(0, cap + fill);
  /* Notizkarten in Reihen (U1 b): schmal eine Spalte, breit drei (dashboard.css
   * "MIT SPALTEN"), jede Reihe so hoch wie ihre hoechste Karte - Titel und
   * Kategorien sind Daten, die Vorschau steht in genau zwei Zeilen.
   * KATEGORIEN NUR, WO SIE STEHEN (Review p11): dashboard.css blendet sie in
   * jeder einspaltigen und jeder einzeiligen Groesse aus; mitgezaehlt standen
   * fuenf Notizen in 1x2 auf 177 statt 145 Spuren, rund 128px leer. */
  const notesTotal = listTotal(total, allNotes.length);
  const span = tileSpan((s: string, k = 0) => {
    const shown = allNotes.slice(0, listRowCap(s) + k);
    if (!shown.length) return { items: 0 };
    const cols = tileColumns(s) >= 2 ? 3 : 1;
    const categoryRow = tileColumns(s) >= 2 && isTallSize(s) ? TILE_PARTS.noteCategories : 0;
    const card = (n: Note) => TILE_PARTS.noteCard + (n.title ? TILE_PARTS.noteTitle : 0) + TILE_PARTS.noteContent
      + ((n.categories || []).length ? categoryRow : 0);
    let body = TILE_PARTS.notesPad;
    for (let i = 0; i < shown.length; i += cols) {
      body += Math.max(...shown.slice(i, i + cols).map(card)) + (i ? TILE_PARTS.notesGap : 0);
    }
    return { body: body + (notesTotal > shown.length ? TILE_PARTS.notesMore : 0) };
  }, size, fill);
  if (!notes.length) {
    return html`<div class="widget widget--notes" ${span}>
      ${widgetHeader('notes', t('nav.notes'), 0, '/notes')}
      ${widgetEmpty(t('dashboard.noPinnedNotes'))}
    </div>`;
  }

  // Nur der sichtbare Auszug gehört ins DOM: line-clamp kürzt rein visuell,
  // Screenreader lasen die KOMPLETTE Notiz vor - WLAN-Daten, Schulinfos
  // (Critique P5). 200 Zeichen decken die zwei sichtbaren Zeilen reichlich;
  // der Volltext wohnt auf /notes. Schnitt an der Wortgrenze, damit kein
  // halbes Wort vor der Ellipse steht.
  const excerpt = (text: unknown) => {
    const s = String(text ?? '');
    if (s.length <= 200) return s;
    const cut = s.slice(0, 200);
    return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 120))}…`;
  };
  // EINE LEERE FARBE IST KEINE FARBE, SIE IST EIN KAPUTTES REZEPT. Der Stil
  // stand unbedingt da, also trugen farblose Notizen `--note-color:;` - ein
  // gueltiger LEERER Wert, der `var(--note-color, …)` seinen Fallback nimmt und
  // damit das ganze color-mix ungueltig macht. Uebrig blieb der nackte
  // Traegergrund: drei graubeige Kaesten, die wie deaktiviert aussahen. Ohne die
  // Deklaration greift der Fallback im Stylesheet (der Notizen-Ton).
  // Die Vorschau rendert utils/html.js als Markdown-Markup: fremdes Markup (foreign).
  const items = notes.map((n, index) => html`
    <div class="note-item" data-route=${`/notes?open=${encodeURIComponent(String(n.id))}`}
         style=${n.color ? `--note-color:${n.color};` : nothing} ?data-fill-row=${index >= cap}>
      <div class="note-item__body" role="link" tabindex="0">
      ${n.title ? html`<div class="note-item__title">${n.title}</div>` : nothing}
      <div class="note-item__content">${foreign(renderMarkdownLight(excerpt(n.content)))}</div>
      </div>
      ${(n.categories || []).length ? html`<div class="note-item__categories" role="group" aria-label=${t('noteCategories.categories')}>
        ${n.categories!.map((category) => html`<span class="tag note-item__category">${noteCategoryName(category)}<span class="sr-only"> (${noteCategoryScope(category)})</span></span>`)}
        <button type="button" class="tag note-item__categories-more" aria-label=${t('noteCategories.categories')} hidden></button>
      </div>` : nothing}
    </div>
  `);

  // Breite kommt aus dem Größenklassen-System am .widget-wrapper (widget-size--2x1);
  // die frühere .widget--wide war in keinem CSS definiert und damit tot — entfernt,
  // damit Notizen wie jedes andere Widget genau ein Größen-Vokabular trägt (Critique P2).
  // „Notizen 3" stand hier auch bei fuenf angehefteten: die Badge zaehlte die
  // gezeigten Karten. Die Vorschau ist Angeheftetes zuerst, dann Neuestes -
  // gezaehlt wird deshalb die Menge, aus der sie schoepft (`notesTotal`, mit
  // demselben Kategoriefilter), nicht nur die angehefteten (listTotal).
  const gesamt = listTotal(total, allNotes.length);
  return html`<div class="widget widget--notes" ${span}>
    ${widgetHeader('notes', t('nav.notes'), gesamt, '/notes')}
    <div class="notes-grid-widget">${items}</div>
    ${listMoreLine('dashboard.notesMore', gesamt - Math.min(notes.length, cap), fill)}
  </div>`;
}
