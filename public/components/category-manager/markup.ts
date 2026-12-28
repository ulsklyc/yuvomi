/**
 * Module: category manager - the markup of its groups, rows and forms (phase 4, R3)
 * Purpose: lit-html templates; every function reads the state of the element (index.ts) and
 *          changes nothing. The more menu and the colour row are markup of shared helpers.
 * Dependencies: lit-html, /i18n.js, /utils/lit-draw.ts, /utils/color-picker.ts, /utils/row-action.ts.
 */
import { html, nothing } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { colorPickerHtml } from '/utils/color-picker.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import type { CategoryManagerElement } from './index.ts';
import { addIcon, iconGlyph, shownIcon } from './icons.ts';
import type { CategoryGroup, CategoryItem } from './types.ts';

/**
 * Die Beschriftungen der Palette, in der Reihenfolge der Toene, die der Server
 * unter `categoryColors` ausliefert. Eine Farbe ohne Namen ist fuer einen
 * Screenreader ein Knopf ohne Aussage - und `aria-label` ist hier der EINZIGE
 * Traeger, weil ein Farbfeld keinen Text hat.
 */
const COLOR_LABEL_KEYS = [
  'category.colorGreen',
  'category.colorOcher',
  'category.colorViolet',
  'category.colorTeal',
  'category.colorOrange',
  'category.colorRed',
  'category.colorGrey',
];

// Markup einer Gruppen-Sektion (cat-list + Add-Form; Sublists stecken in den
// Zeilen via categoryRow→subList). Geteilt von Voll- und Teil-Render.
export function groupSection(m: CategoryManagerElement, g: CategoryGroup): TemplateResult {
  const items = m._inGroup(g.key);
  return html`<section class="cat-group" data-group="${g.key}">
      ${g.labelKey ? html`<h3 class="cat-group__title">${t(g.labelKey)}</h3>` : nothing}
      <ul class="cat-list">
        ${items.map((c, i) => categoryRow(m, c, g, i + 1, items.length))}
      </ul>
      ${m._unifiedAdd ? nothing : html`<form class="cat-add-form" data-group="${g.key}" novalidate autocomplete="off">
        ${m._iconFallback ? html`<button type="button" class="btn btn--ghost btn--icon cat-row__icon-button" data-action="add-icon"
                aria-label="${t('category.iconNew')}" title="${t('category.iconNew')}"><span data-icon-slot>${iconGlyph(addIcon(m, g.key))}</span></button>` : nothing}
        <input class="form-input" type="text" maxlength="${m._addMaxLength}"
               placeholder="${t(m._addPlaceholderKey)}"
               aria-label="${t(m._addPlaceholderKey)}" />
        <button type="submit" class="btn btn--primary">${t(g.addLabelKey || 'common.add')}</button>
      </form>`}
    </section>`;
}

export function unifiedAddForm(m: CategoryManagerElement): Markup {
  if (!m._unifiedAdd) return nothing;
  const hasScopeChoice = m._groups.length > 1;
  const help = hasScopeChoice && m._addScopeHelpKey
    ? html`<button type="button" class="category-scope-help" aria-expanded="false" aria-label="${t(m._addScopeHelpKey)}">
        <i data-lucide="info" aria-hidden="true"></i>
        <span class="category-scope-help__tooltip u-meta" id="cat-manager-scope-help" role="tooltip">${t(m._addScopeHelpKey)}</span>
      </button>`
    : nothing;
  return html`<form class="cat-add-form cat-add-form--unified" data-group="${m._groups[0]?.key ?? ''}"
                novalidate autocomplete="off">
    <input class="form-input" type="text" maxlength="${m._addMaxLength}"
           placeholder="${t(m._addPlaceholderKey)}"
           aria-label="${t(m._addPlaceholderKey)}" />
    ${hasScopeChoice ? html`<div class="cat-add-form__scope">
      <select class="form-input" name="category-scope" aria-label="${t(m._addScopeLabelKey)}"
              aria-describedby=${help === nothing ? nothing : 'cat-manager-scope-help'}>
        ${m._groups.map((group) => html`<option value="${group.key}">${t(group.labelKey!)}</option>`)}
      </select>${help}
    </div>` : nothing}
    <button type="submit" class="btn btn--primary">${t(m._groups[0]?.addLabelKey || 'common.add')}</button>
  </form>`;
}

function categoryRow(m: CategoryManagerElement, cat: CategoryItem, group: CategoryGroup, position: number, total: number): TemplateResult {
  const isFirst = position === 1;
  const isLast = position === total;
  return html`
    <li class="cat-row" data-key="${m._keyOf(cat)}">
      ${rowMark(m, cat)}
      <button type="button" class="cat-row__name" data-action="rename"
            title="${t('category.renameHint')}">${m._labelResolver(cat)}</button>
      <div class="cat-row__actions row-actions">
        ${foreign(rowActionsHtml(m, m._labelResolver(cat), { isFirst, isLast }))}
        ${rowHandle(m._labelResolver(cat), 'cat-row__handle', position, total)}
      </div>
      ${colorStrip(m, cat)}
      ${subList(m, cat, group)}
    </li>`;
}

/**
 * Die vier Zeilenaktionen einer Kategorie oder Unterkategorie.
 *
 * ZEILENAKTION DER SHELL (Komponenten-Kanon 2026-09-26): `.row-action`, das
 * Loeschen `.row-action--danger`, und jeder Knopf nennt sein OBJEKT. Vorher
 * standen hier `btn--icon btn--ghost` und fuer das Loeschen ein roter Ring
 * (`btn--danger-outline`) - fuenfmal untereinander, und alle fuenf hiessen fuer
 * einen Screenreader nur „Loeschen" (Critique A7, Sam), waehrend die Familie
 * nebenan „Alex Johnson loeschen" sagte.
 */
export function rowActionsHtml(m: CategoryManagerElement, name: string | undefined, { isFirst, isLast, sub = false }: { isFirst: boolean; isLast: boolean; sub?: boolean }): string {
  const prefix = sub ? 'sub-' : '';
  // EIN MEHR-KNOPF STATT VIER ICONS (R19, Critique 2026-10-16; Regel R18 in
  // ignore.md und DESIGN.md: hoechstens zwei sichtbare Zeilenaktionen plus
  // Mehr). Vier 48px-Ziele liessen dem Namen bei 390px 5 Zeichen
  // ("Vorrat...", "Kuehls..."). Der Name selbst bleibt das Umbenennen-Ziel,
  // der Griff das Ziehen; im Menue stehen Umbenennen, die zwei Schritte fuer
  // Tastatur und Schalter und das Loeschen - mit denselben `data-action`, auf
  // die `_onClick` hoert.
  m._menuSeq = (m._menuSeq ?? 0) + 1;
  return rowMenuHtml({
    id: `cat-row-menu-${m._menuSeq}`,
    label: t('common.moreActionsNamed', { name }),
    items: [
      { action: `${prefix}rename`, icon: 'pencil', label: t('category.renameNamed', { name }) },
      { action: `${prefix}up`, icon: 'chevron-up', label: t('category.moveUpNamed', { name }), disabled: isFirst },
      { action: `${prefix}down`, icon: 'chevron-down', label: t('category.moveDownNamed', { name }), disabled: isLast },
      {
        action: `${prefix}delete`,
        icon: 'trash-2',
        danger: true,
        label: t(sub ? 'category.deleteSubNamed' : m._deleteNamedKey, { name }),
      },
    ],
  });
}

/**
 * DER GRIFF STEHT GANZ RECHTS (DESIGN.md D10 Zeilen-Endzone, #2152):
 * [Mehr-Knopf][Griff], wie im Einkauf und in den Aufgaben. Bis dahin stand er
 * als `role="img"` VOR der Marke - ein Ziehziel ohne Tastaturweg, das die
 * Zeile von links her anders anfing als jede andere Liste der App.
 *
 * Ein BUTTON wie `.list-row__drag` (list-row.css): die Pfeiltasten am
 * fokussierten Griff sind der Tastaturpfad (`_onKeydown`), derselbe
 * Persistenz-Handler wie das Drag-Ende. Auf und Ab bleiben zusaetzlich im
 * Mehr-Menue - fuer Schalter und Screenreader auf dem Telefon, die keine
 * Pfeiltaste haben. Das Label nennt Objekt und Position.
 */
function rowHandle(name: string | undefined, cls: string, position: number, total: number): TemplateResult {
  const label = `${t('shopping.reorderHandle', { name })}, ${t('shopping.reorderPosition', { index: position, total })}`;
  return html`<button type="button" class="row-action list-row__drag ${cls}" data-reorder-handle
            aria-label="${label}" title="${t('shopping.reorderHandleHint')}">
            <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
          </button>`;
}

/**
 * Das Zeichen der Zeile - als Vollton-Marke, wo eine Palette konfiguriert ist.
 *
 * Die Marke IST die Vorschau: sie zeigt Ton und Glyph genau so, wie die
 * Kategorie danach in der Liste steht (Vollton-Regel, DESIGN.md). Ohne
 * kuratierten Ton bleibt sie neutral - auch das ist die Vorschau, nicht ein
 * Fehlen.
 */
export function rowMark(m: CategoryManagerElement, cat: CategoryItem): Markup {
  const pick = !!m._iconFallback;
  const icon = pick ? shownIcon(m, cat) : m._rowIconResolver?.(cat) || cat.icon;
  // Ohne Palette bleibt es beim nackten Zeichen - wer seine Kategorien nirgends
  // als farbige Marke zeigt. Mit Symbolwahl ist das Zeichen ihr Knopf (#1991).
  if (!m._colors.length) {
    if (pick) return iconButton(m, cat, 'row-action cat-row__icon-button', nothing);
    return icon
      ? html`<i data-lucide="${icon}" class="cat-row__icon icon-md" aria-hidden="true"></i>`
      : nothing;
  }
  const glyph = icon
    ? html`<i data-lucide="${icon}" class="icon-md" aria-hidden="true"></i>`
    : nothing;
  const vivid = cat.color ? ' vivid-mark' : '';
  const style = cat.color ? `--seal-accent:${cat.color}` : nothing;
  // With the icon choice the strip under the mark holds both, and the mark says so.
  const label = pick ? t('category.iconAndColorNamed', { name: m._labelResolver(cat) }) : t('category.colorPick');
  return html`
    <button type="button" class="cat-row__mark${pick ? ' cat-row__mark--wide' : ''}${vivid}" data-action="color"
            aria-expanded="false" aria-label="${label}"
            title="${label}" style=${style}><span data-icon-slot>${glyph}</span></button>`;
}

function iconButton(m: CategoryManagerElement, cat: CategoryItem, cls: string, text: string | typeof nothing): TemplateResult {
  const label = t('category.iconNamed', { name: m._labelResolver(cat) });
  const busy = m._iconBusy.has(m._keyOf(cat)) ? 'true' : nothing;
  return html`<button type="button" class="${cls}" data-action="icon" aria-label="${label}" title="${label}"
            aria-busy=${busy} aria-disabled=${busy}><span data-icon-slot>${iconGlyph(shownIcon(m, cat))}</span>${text}</button>`;
}

/**
 * Die Palette einer Zeile, eingeklappt bis jemand die Marke drueckt.
 *
 * Immer sichtbar waeren es acht Punkte MAL sieben Zeilen in einem kleinen
 * Dialog; als Aufklapper zeigt die Zeile ihren Ton und die Wahl erscheint
 * dort, wo sie gebraucht wird. `radiogroup`, weil genau einer gilt.
 */
function colorStrip(m: CategoryManagerElement, cat: CategoryItem): Markup {
  if (!m._colors.length) return nothing;
  // EIN FARBWAEHLER (Critique R24, E6; Uebergabe S3): die Kategorietoene
  // sind kuratierte Token-Werte und gehen OHNE "Eigene" durch denselben
  // Baustein wie jede Farbreihe der App (utils/color-picker.ts) - vorher
  // eine eigene Swatch-Klasse mit wireTablist. "Keine Farbe" ist der leere
  // Wert und steht vorn als ruhige Mulde.
  const options = [
    { value: '', paint: 'var(--color-fill-well)', label: t('category.colorNone'), title: t('category.colorNone') },
    ...m._colors.map((c, i) => ({ value: c, label: t(COLOR_LABEL_KEYS[i] ?? 'category.colorPick'), title: t(COLOR_LABEL_KEYS[i] ?? 'category.colorPick') })),
  ];
  return html`
    <div class="cat-row__colors" hidden>
      ${foreign(colorPickerHtml({ value: cat.color ?? '', label: t('category.colorPick'), options, custom: false, inputClass: 'cat-row__color-value' }))}
      ${m._iconFallback ? iconButton(m, cat, 'btn btn--secondary cat-row__icon-choose', t('schedule.chooseIcon')) : nothing}
    </div>`;
}

export function subList(m: CategoryManagerElement, cat: CategoryItem, group: CategoryGroup | undefined): Markup {
  if (!m._supportsSub || !group?.subcategories) return nothing;
  const subs = cat.subcategories || [];
  return html`
    <ul class="cat-sublist" data-parent="${m._keyOf(cat)}">
      ${subs.map((s, j, arr) => html`
        <li class="cat-subrow" data-subkey="${m._keyOf(s)}" data-parent="${m._keyOf(cat)}">
          <button type="button" class="cat-subrow__name" data-action="sub-rename">${m._labelResolver(s)}</button>
          <div class="cat-row__actions row-actions">
            ${foreign(rowActionsHtml(m, m._labelResolver(s), { isFirst: j === 0, isLast: j === arr.length - 1, sub: true }))}
            ${rowHandle(m._labelResolver(s), 'cat-subrow__handle', j + 1, arr.length)}
          </div>
        </li>`)}
      <li><form class="cat-subadd-form" data-parent="${m._keyOf(cat)}" novalidate autocomplete="off">
        <input class="form-input" type="text" maxlength="60" placeholder="${t('category.addSubPlaceholder')}" aria-label="${t('category.addSubPlaceholder')}" />
        <button type="submit" class="btn btn--secondary">${t('common.add')}</button>
      </form></li>
    </ul>`;
}
