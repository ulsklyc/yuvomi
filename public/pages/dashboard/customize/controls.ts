import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { nearestPreset, WIDGET_SIZE_PRESETS } from '/utils/dashboard-widgets.js';
import { allWidgetIds } from '/utils/extension-widgets.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { popoverMenuHtml } from '/utils/popover-menu.js';
import { renderSizeMiniGrid } from './options-data.ts';
import { isWidgetModuleEnabled, widgetHasOptions, widgetIcon, widgetLabel } from '../widgets.ts';
import type { WidgetConfig } from '../widgets.ts';

/* DIE GROESSE GLEITET WIE JEDES SEGMENT (Kanon D1, utils/segment-indicator.js).
 * Die Kapsel misst ihren Eintrag; je Kachel einmal Layout lesen, darum erst
 * nach dem naechsten Bild - der Moduswechsel und die Geste stehen dann schon,
 * und bis dahin traegt das aktive Segment seine eigene Flaeche (`.is-active`).
 * Unter 768px ist das Segment aus (dort waehlt das Menue), also auch keine
 * Kapsel. Eine Leiste, die mit ihrer Kachel geht, raeumt sich selbst ab. */
export function attachSizeIndicators(root: Element | null | undefined, signal: AbortSignal | null | undefined) {
  if (!root || typeof requestAnimationFrame !== 'function') return;
  if (!globalThis.matchMedia?.('(min-width: 768px)').matches) return;
  requestAnimationFrame(() => setTimeout(() => {
    if (signal?.aborted || !root.isConnected) return;
    for (const bar of root.querySelectorAll<HTMLElement>('.widget-edit-controls__size:not(.has-seg-indicator)')) {
      attachSegmentIndicator(bar);
    }
  }, 0));
}

/** Name und Massangabe einer Groesse: „Breit (2×1)" -> „Breit" + „(2×1)".
 *  Jede Sprache fuehrt ihre Groessen so (test:dashboard-clarity haelt das
 *  Format); ohne Klammer bleibt der ganze Text der Name. */
function sizeLabelParts(label: string) {
  const match = /^(.*\S)\s*(\([^()]*\))$/u.exec(label);
  return match ? { name: match[1], dims: match[2] } : { name: label, dims: '' };

function renderWidgetSizeControls(w: WidgetConfig, sizeButtons: string) {
  return `<div class="widget-edit-controls__size" role="group" aria-label="${esc(t('dashboard.customizeSizeFor', { widget: widgetLabel(w.id) }))}">
        ${sizeButtons}
      </div>
      ${renderWidgetSizeMenu(w.id, nearestPreset(w.size))}`;
}

function renderWidgetOptionsButton(w: WidgetConfig) {
  return `<button type="button" class="widget-edit-controls__options" data-widget-options="${esc(w.id)}"
              aria-label="${esc(t('dashboard.optionsFor', { widget: widgetLabel(w.id) }))}"
              title="${esc(t('dashboard.optionsFor', { widget: widgetLabel(w.id) }))}">
        <i data-lucide="sliders-horizontal" aria-hidden="true"></i>
      </button>`;
}
}

export function renderWidgetCustomizeControls(w: WidgetConfig, index = 0, total = 1, { phoneCustomize = false } = {}) {
  const isFirst = index === 0;
  const isLast = index === total - 1;
  const activeSize = nearestPreset(w.size);

  /* DIE GROESSE IST EIN BESCHRIFTETES SEGMENT (DW-P2-9). Vier Mini-Raster ohne
   * Text verlangten, die Form zu deuten; man las die Wahl erst am Tooltip.
   * Jetzt traegt jedes Segment den Namen der Groesse („Klein", „Breit",
   * „Hoch", „Quadrat"), die Massangabe liest nur der Screenreader mit - der
   * Name des Knopfs ist damit derselbe wie im Menue und in der Ansage, und
   * der sichtbare Text steht an seinem Anfang (WCAG 2.5.3). Die Wahl zeigt
   * die Kachel selbst; das Segment sagt nur, welche es ist. */
  const sizeButtons = WIDGET_SIZE_PRESETS.map((p) => {
    const active = p.value === activeSize;
    const { name, dims } = sizeLabelParts(t(p.labelKey));
    return `<button type="button" class="segmented__item${active ? ' is-active' : ''}"
              data-widget-size-preset="${p.value}" data-widget-id="${esc(w.id)}"
              aria-pressed="${active ? 'true' : 'false'}">${esc(name)}${dims ? `<span class="sr-only"> ${esc(dims)}</span>` : ''}</button>`;
  }).join('');

  // Die Leiste steht VOR der Ueberschrift der Kachel. Ohne eigenen Namen hoerte
  // man per Tab je Kachel denselben Griff und dieselben Groessen - welche Kachel
  // man anfasst, sagt erst die Gruppe.
  //
  // DER GRIFF STEHT AM ENDE (DW-P2-3), wie in jeder sortierbaren Zeile der App
  // (Schnellzugriffe #2152, Mitglieder, Navigation): erst was die Kachel IST
  // (Groesse, Optionen, Auge), dann woran man sie zieht. Er ist der Griff fuer
  // SortableJS (makeSortable in wireDashboardEditMode) - per Maus und per
  // Finger - und der Tastaturweg (Pfeil hoch/runter). Die Handlungen stehen
  // als EINE Gruppe hinter dem Segment: reicht die Breite nicht, bricht die
  // Gruppe als Ganzes in die zweite Zeile, statt den Griff allein zu lassen.
  const sizeGroupAriaLabel = esc(t('dashboard.customizeSizeFor', { widget: widgetLabel(w.id) }));
  return `
    <div class="widget-edit-controls" role="group" aria-label="${esc(widgetLabel(w.id))}" data-widget-controls>
      <span class="widget-edit-controls__caption" aria-hidden="true">${esc(widgetLabel(w.id))}</span>
      ${phoneCustomize ? '' : `<div class="widget-edit-controls__size segmented" role="group" aria-label="${sizeGroupAriaLabel}">
        ${sizeButtons}
      </div>`}
      <div class="widget-edit-controls__actions">
        <div class="widget-edit-controls__move">
          <button type="button" class="widget-edit-controls__move-btn" data-widget-move="up" data-widget-id="${esc(w.id)}"
                  ${isFirst ? 'disabled' : ''} aria-label="${t('dashboard.customizeMoveUp')}">
            <i data-lucide="chevron-up" aria-hidden="true"></i>
          </button>
          <button type="button" class="widget-edit-controls__move-btn" data-widget-move="down" data-widget-id="${esc(w.id)}"
                  ${isLast ? 'disabled' : ''} aria-label="${t('dashboard.customizeMoveDown')}">
            <i data-lucide="chevron-down" aria-hidden="true"></i>
          </button>
        </div>
        ${phoneCustomize ? '' : renderWidgetSizeMenu(w.id, activeSize)}
        ${(!phoneCustomize && widgetHasOptions(w.id)) ? renderWidgetOptionsButton(w) : ''}
        ${renderWidgetTileMenu(w, index, total, { phoneCustomize })}
        <button type="button" class="widget-edit-controls__hide" data-widget-hide="${esc(w.id)}" aria-label="${esc(t('dashboard.customizeHide', { widget: widgetLabel(w.id) }))}">
          <i data-lucide="eye-off" aria-hidden="true"></i>
        </button>
        <button type="button" class="widget-edit-controls__handle" data-widget-drag-handle
                aria-label="${t('dashboard.customizeReorderHandle')}" aria-keyshortcuts="ArrowUp ArrowDown">
          <i data-lucide="grip-vertical" aria-hidden="true"></i>
        </button>
      </div>
  </div>
  `;
}

/* DAS OPTIONEN-MENUE DER KACHEL, AN JEDER KACHEL (U7, WCAG 2.5.7). Am Zeiger
 * ordnete man eine Kachel nur per Ziehen am Griff oder per Pfeiltaste um -
 * Hoch und Runter stehen nur am Finger (DW-P2-3). Wer die Maus fuehrt, aber
 * nicht ziehen kann, hatte keinen Weg. Jetzt steht an jeder Kachel EIN Menue
 * mit "Nach vorn" und "Nach hinten" (ein Platz in der Lesereihenfolge, wie
 * Hoch/Runter) und, wo die Kachel welche hat, ihren Optionen - der Regler-Knopf,
 * der dafuer allein stand, ist sein Ausloeser (dieselbe Form wie das Menue am
 * Chip der Ablage, R22 D16). Am Rand ist der Eintrag gesperrt, nicht weg (Kanon
 * des Menues, layout.css: "nach oben" an der ersten Kategorie). Die Eintraege
 * entstehen erst beim Oeffnen (`defer`); `syncCustomizeControls` haelt ihre
 * Sperre auch im ungeoeffneten Menue richtig. */
/* AM FINGER IST DER OPTIONEN-KNOPF WIEDER EIN TIPP (U10, Ulas 2026-10-27).
 * Mit U7 oeffnete der Regler-Knopf ein Menue, und die Optionen standen dort
 * als dritter Eintrag: am Telefon zwei Tipps fuer die haeufigere Handlung,
 * damit am Zeiger "Nach vorn"/"Nach hinten" einen Ort haben. Am Finger
 * brauchen sie ihn nicht - dort stehen Hoch und Runter in der Leiste. Darum
 * zwei Ausloeser, und die Zeigerart entscheidet, welcher steht (dashboard.css):
 * am Finger dieser Knopf (nur an Kacheln mit Optionen), am Zeiger das Menue.
 * Derselbe Handler (`[data-widget-options]`), dieselbe Form, derselbe Name
 * wie der Eintrag im Menue. */
function renderWidgetOptionsButton(w: WidgetConfig) {
  if (!widgetHasOptions(w.id)) return '';
  return `<button type="button" class="widget-edit-controls__options widget-edit-controls__options--direct" data-widget-options="${esc(w.id)}"
            aria-label="${esc(t('dashboard.optionsFor', { widget: widgetLabel(w.id) }))}">
      <i data-lucide="sliders-horizontal" aria-hidden="true"></i>
    </button>`;
}

export function renderWidgetTileMenu(w: WidgetConfig, index = 0, total = 1, { phoneCustomize = false } = {}) {
  const label = widgetLabel(w.id);
  const hasOptions = !phoneCustomize && widgetHasOptions(w.id);
  const items = [
    { action: 'widget-move', icon: 'chevron-up', label: t('dashboard.customizeMoveForward'), disabled: index === 0,
      attrs: { 'data-widget-move': 'up', 'data-widget-id': w.id } },
    { action: 'widget-move', icon: 'chevron-down', label: t('dashboard.customizeMoveBack'), disabled: index === total - 1,
      attrs: { 'data-widget-move': 'down', 'data-widget-id': w.id } },
    ...(hasOptions ? [
      { separator: true },
      { action: 'widget-options', icon: 'sliders-horizontal', label: t('dashboard.optionsFor', { widget: label }), attrs: { 'data-widget-options': w.id } },
    ] : []),
  ];
  return `<div class="widget-edit-controls__menu">${popoverMenuHtml({
    id: `widget-tile-menu-${w.id}`,
    label: t('common.moreActionsNamed', { name: label }),
    icon: 'ellipsis',
    triggerClass: 'widget-edit-controls__options',
    defer: true,
    items,
  })}</div>`;
}

/* EIN GROESSEN-MENUE MIT NUR WIRKSAMEN GROESSEN (R9 M7, A7 P1-2).
 *
 * Unter 768px ist das Raster EINE Spalte (dashboard.css, `.dashboard__grid`),
 * und dort aendert die Breite einer Kachel nichts: 1x1 und 2x1 sehen gleich
 * aus, 1x2 und 2x2 auch. Die vier Groessenknoepfe boten mobil also zwei
 * Wahlen doppelt an und kosteten dafuer eine zweite Zeile je Kachel (114px
 * Bedienleiste). Dort steht deshalb dieses Menue: ein Knopf mit der aktuellen
 * Form, darin die zwei Hoehen bei gleicher Breite - die Breite bleibt, wie sie
 * am Desktop gewaehlt wurde, weil sie nur dort wirkt. Welche der beiden Formen
 * sichtbar ist, entscheidet dieselbe Grenze wie das Raster (dashboard.css).
 * Die Eintraege tragen `data-widget-size-preset` wie die Knoepfe und laufen
 * durch denselben Handler. */
export function renderWidgetSizeMenu(id: string, activeSize: string) {
  const width = activeSize.split('x')[0] === '2' ? '2' : '1';
  const panelId = `widget-size-menu-${id}`;
  const label = t('dashboard.customizeSizeFor', { widget: widgetLabel(id) });
  const items = WIDGET_SIZE_PRESETS.filter((p) => p.value.startsWith(`${width}x`)).map((p) => {
    const checked = p.value === activeSize;
    return `
        <button type="button" role="menuitemradio" aria-checked="${checked}" class="popover-menu__item widget-size-menu__item"
                data-widget-size-preset="${p.value}" data-widget-id="${esc(id)}">
          ${renderSizeMiniGrid(p.value)}
          <span>${esc(t(p.labelKey))}</span>
          <i data-lucide="check" class="icon-md popover-menu__item-trail popover-menu__item-check${checked ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>
        </button>`;
  }).join('');
  return `
      <div class="widget-edit-controls__size-menu">
        <button type="button" class="widget-edit-controls__size-trigger popover-menu__trigger" data-widget-size-menu="${esc(id)}"
                popovertarget="${esc(panelId)}" aria-haspopup="menu" aria-expanded="false"
                aria-label="${esc(label)}" title="${esc(label)}">
          ${renderSizeMiniGrid(activeSize)}
        </button>
        <div class="popover-menu" id="${esc(panelId)}" popover role="menu">${items}
        </div>
      </div>`;
}

// Wieder-Einblenden-Leiste: schließt die Einbahnstraße des Inline-Modus. Ein im
// Edit-Modus ausgeblendetes Widget landet als Chip hier und lässt sich mit einem
// Klick zurückholen — so ist der Inline-Editor allein vollständig (Zeigen +
// Verstecken + Größe + Reihenfolge) und das frühere zweite Editor-Modal entfällt.
export function renderHiddenWidgetsTray(cfg: WidgetConfig[], glanceHidden = false) {
  const hidden = cfg.filter((w) => !w.visible && allWidgetIds().includes(w.id) && isWidgetModuleEnabled(w.id));
  if (!hidden.length && !glanceHidden) return '';
  // Das Kopfband steht mit in dieser Leiste, obwohl es keine Rasterkachel ist:
  // ausgeblendet waere es sonst nur ueber „Zuruecksetzen" zurueckzuholen.
  const glanceChip = glanceHidden ? `
    <button type="button" class="widget-restore-chip" data-glance-show
            aria-label="${t('dashboard.customizeShow', { widget: t('dashboard.todayTitle') })}">
      <i data-lucide="sun" class="widget-restore-chip__icon" aria-hidden="true"></i>
      <span class="widget-restore-chip__label">${t('dashboard.todayTitle')}</span>
      <i data-lucide="plus" class="widget-restore-chip__add" aria-hidden="true"></i>
    </button>` : '';
  /* DIE OPTIONEN MUESSEN AUCH AM AUSGEBLENDETEN WIDGET ERREICHBAR SEIN (#814).
   * Aufgaben und Kalender sind ab Werk ausgeblendet - das Cockpit deckt ihre
   * vier Domaenen bereits ab -, und ihre Optionen wirken trotzdem auf die ganze
   * Seite: das Cockpit und das Kopfband sprechen ueber dieselben Aufgaben.
   * Ohne diesen Knopf muesste man die Kachel erst einblenden, um einzustellen,
   * was die Kachel gar nicht zeigt. Deshalb eine Gruppe statt eines Chips: ein
   * Knopf im Knopf waere kein gueltiges Markup.
   *
   * DIE OPTIONEN STEHEN AM CHIP, IN EINEM MENUE MIT WORT (R22 D16). Bis R21
   * stand neben vier der Chips ein freier Regler-Kreis ohne Wort - 17 Chips
   * und vier unbeschriftete Knoepfe, die keiner einem Chip zuordnete. Jetzt
   * ist der Chip ein geteilter Knopf: links „einblenden" mit einem Tipp wie
   * bisher, rechts am selben Pill ein Pfeil mit dem Menue „<Kachel>
   * einblenden" und „Optionen fuer <Kachel>". */
  const chips = glanceChip + hidden.map((w) => {
    const label = widgetLabel(w.id);
    const menu = widgetHasOptions(w.id) ? popoverMenuHtml({
      id: `widget-restore-menu-${w.id}`,
      label: t('common.moreActionsNamed', { name: label }),
      icon: 'chevron-down',
      triggerClass: 'widget-restore-chip__more',
      items: [
        { action: 'widget-show', icon: 'plus', label: t('dashboard.customizeShow', { widget: label }), attrs: { 'data-widget-show': w.id } },
        { action: 'widget-options', icon: 'sliders-horizontal', label: t('dashboard.optionsFor', { widget: label }), attrs: { 'data-widget-options': w.id } },
      ],
    }) : '';
    return `
    <div class="widget-restore-chip-group${menu ? ' widget-restore-chip-group--split' : ''}">
      <button type="button" class="widget-restore-chip" data-widget-show="${esc(w.id)}"
              aria-label="${esc(t('dashboard.customizeShow', { widget: label }))}">
        <i data-lucide="${widgetIcon(w.id)}" class="widget-restore-chip__icon" aria-hidden="true"></i>
        <span class="widget-restore-chip__label">${esc(label)}</span>
        <i data-lucide="plus" class="widget-restore-chip__add" aria-hidden="true"></i>
      </button>${menu}
    </div>`;
  }).join('');
  return `
    <section class="widget-restore" aria-label="${t('dashboard.customizeHiddenTitle')}">
      <h3 class="widget-restore__title">${t('dashboard.customizeHiddenTitle')}</h3>
      <div class="widget-restore__chips">${chips}</div>
    </section>
  `;
}

export function mergePhoneDisplayCfg(desktopCfg: WidgetConfig[], phoneCfg: WidgetConfig[]) {
  return phoneCfg.map((p) => {
    const desk = desktopCfg.find((w) => w.id === p.id);
    return desk ? { ...desk, visible: p.visible, order: p.order } : p;
  });
}
