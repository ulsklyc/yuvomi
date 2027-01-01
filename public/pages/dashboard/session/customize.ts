/** The customize mode of the overview: patching the controls and wiring the edit mode. */
import type { OverviewSession, WireNoteCategoryOverflow } from './types.ts';
import type { WidgetConfig } from '../widgets.ts';
import { announceDashboard, arrangeChildren, captureTileRects, focusTarget, measureTileFlip, nearestScrollDelta, startTileFlip, syncCustomizeControls, tileBodyChanged, tileDrawKey, visibilityKey } from '../rebuild.ts';
import { applyRowFill, gridColumnCount, reorderWidgetConfig, seenGridColumns, setTileSpan, updateWidgetConfig } from '../tile-grid.ts';
import { attachSizeIndicators, mergePhoneDisplayCfg, renderHiddenWidgetsTray } from '../customize/controls.ts';
import { renderTodayCockpit } from '../today/cockpit.ts';
import { dashboardTileListed, dashboardTileRenderers, mountExtensionWidgets, renderWidgetBody, renderWidgetWrapper } from '../layout.ts';
import { familyManageHref } from '../tiles/family.ts';
import { widgetSizeClass } from '../customize/options-data.ts';
import { emptyHintHTML } from '/utils/empty-state.ts';
import { getNumberFormat, t } from '/i18n.js';
import { createPendingIcons, replaceProgramSheet } from '../today/program.ts';
import { isWidgetModuleEnabled, widgetLabel } from '../widgets.ts';
import { wireLinks } from '../links.ts';
import { wireRecipeThumbs } from '/utils/recipe-thumb.ts';
import { fitMetricLeads } from '/utils/metric-card.ts';
import { isExtensionWidget } from '/utils/extension-widgets.ts';
import { wireFastingWidget } from '../tiles/health.ts';
import { wireNoteCategoryOverflow } from '/utils/note-category-overflow.ts';
import { wireWeatherRefresh } from '../weather.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { WIDGET_SIZE_OPTIONS, WIDGET_SIZE_PRESETS } from '/utils/dashboard-widgets.ts';
import { openWidgetOptions } from '../dialogs/widget-options.ts';
import { html } from 'lit-html';
import { draw, elementsOf, foreign, isEmptyMarkup, sameMarkup } from '../markup.ts';

/** What the drop and move handlers read of a tile and its neighbours: an optional `dataset`, and the siblings. */
interface DatasetNode {
  dataset?: DOMStringMap;
  nextElementSibling: DatasetNode | null;
  previousElementSibling: DatasetNode | null;
}

/** makeSortable() as it behaves: the options its destructured parameter takes (the inferred type of the `= {}` default names only two of them). */
type MakeSortable = (
  listEl: HTMLElement,
  options: { handle?: string; draggable?: string; filter?: string; group?: string; sort?: boolean; rendererOwned?: boolean; onEnd: (evt: { item: HTMLElement }) => void },
) => Promise<{ destroy: () => void } | null>;

export function installCustomize(ses: OverviewSession): void {
  installTilePatch(ses);
  installEditMode(ses);
}

/** Following a gesture in place, and wiring what a freshly drawn tile needs. */
function installTilePatch(ses: OverviewSession): void {
  /* DIE GESTE AENDERT, WAS SIE AENDERT (DW-P2-1).
   *
   * Bis hierher baute jede Anpassen-Geste die ganze Uebersicht neu: Kopf,
   * Heute-Blatt, zweiundzwanzig Kacheln, alle Zeichen, alle Messungen - fuer
   * EINE geaenderte Kachel. Gemessen bei 4x CPU 120-240 ms je Tipp, davon bis
   * 170 ms erzwungenes Layout. Jetzt folgt die Flaeche dem neuen Stand an Ort
   * und Stelle:
   *   - Verschieben haengt die vorhandenen Kacheln um (arrangeChildren,
   *     `moveBefore` wo vorhanden - der gedrueckte Knopf behaelt den Fokus);
   *   - Groesse und Optionen tauschen die Klasse und zeichnen nur den Koerper
   *     dieser einen Kachel, wenn sein Markup sich ueberhaupt aendert;
   *   - Aus nimmt die Kachel heraus, Ein setzt sie an ihren Platz, und die
   *     Ablage bekommt bzw. verliert genau ihren Chip;
   *   - was von der Sichtbarkeit abhaengt, faellt mit: die Kennzahlreihe
   *     (sie schweigt fuer sichtbare Domaenen), das Heute-Blatt (Kein-Echo) und
   *     die Wetterzeile im Kopf - jeweils nur, wenn das neue Markup ein anderes ist.
   * Die Leisten folgen per syncCustomizeControls, die Nachbarn gleiten
   * (playTileFlip). Im Anpassen-Modus waechst nichts in den Zeilenrest
   * (applyRowFill), und der Layout-Hinweis lernt erst beim Speichern - dort
   * baut die Seite ohnehin neu, im Normalmodus.
   * `focus`: wohin der Fokus geht, wenn sein Knopf mit der Geste gegangen ist. */
  ses.patchCustomize = function patchCustomize({ focus = [] } = {}) {
    if (ses.signal.aborted || !ses.isCustomizing || ses.wallMode || ses.loadFailed) return;
    const shell = ses.container.querySelector<HTMLElement>('#dashboard-shell')!;
    const grid = shell?.querySelector<HTMLElement>('#dashboard-widget-grid');
    if (!grid) return;
    const before = captureTileRects(shell);
    // Geht der gedrueckte Knopf mit der Geste (Aus, Ein), wechselt der Fokus
    // VOR dem Umbau zum Nachfolger, wenn es ihn schon gibt (der Nachbar): ein
    // fokussiertes Element zu entfernen zwang den Browser mitten im Umbau zu
    // einer Stilrechnung der ganzen Flaeche (gemessen 4x CPU ~24 ms). Der
    // Nachbar ruecht an den Platz des gegangenen - die Ansicht bleibt stehen.
    const early = focus.length ? focusTarget(ses.container, focus) : null;
    if (early && early !== document.activeElement) early.focus({ preventScroll: true });
    const active = document.activeElement as (Element & HTMLOrSVGElement) | null;
    // Im Telefon-Anpassen-Modus: dieselbe merged cfg wie der erste Aufbau (#1115
    // Blocker: tileDrawKey sah sonst bei jeder Geste eine Aenderung weil
    // patchCustomize die bare phone-cfg las, der Aufbau aber die merged cfg).
    const phoneCustomize = ses.desktopWidgetConfig !== null;
    const cfg = phoneCustomize ? mergePhoneDisplayCfg(ses.desktopWidgetConfig, ses.widgetConfig) : ses.widgetConfig;
    // Kein Echo: das Heute-Blatt spricht fuer die Domaenen ohne Kachel - und
    // nur eine geaenderte Sichtbarkeit (oder Option) aendert, was es sagt.
    // Gezeichnet VOR dem ersten Schreiben: es liest die Breite seiner Buehne
    // (todayStage), und mitten im Umbau verlangte das eine Auslegung der
    // halbfertigen Flaeche.
    const visibility = visibilityKey(cfg, ses.glanceVisible);
    const visibilityChanged = visibility !== ses.drawnVisibility;
    ses.drawnVisibility = visibility;
    const cockpitHtml = visibilityChanged ? renderTodayCockpit(ses.data, cfg, true) : ses.drawnCockpit;
    const targetPermissions = ses.displayTarget?.permissions ?? null;
    const renderers = dashboardTileRenderers(cfg, ses.data, ses.weather, ses.currency, {
      visibleMealTypes: ses.visibleMealTypes, glanceHidden: !ses.glanceVisible, familyManage: familyManageHref(ses.user), targetPermissions,
    });
    const previous = new Map(ses.drawnTiles.map((w) => [w.id, w]));
    const present = new Map([...grid.querySelectorAll<HTMLElement>(':scope > .widget-wrapper[data-widget-id]')]
      .map((el) => [el.dataset.widgetId, el]));
    const listed: WidgetConfig[] = [];
    const nodes: HTMLElement[] = [];
    // Was neues Markup bekam - es braucht Zeichen und seine Verdrahtung.
    const fresh: Element[] = [];
    for (const w of cfg) {
      if (!dashboardTileListed(w, renderers, targetPermissions)) continue;
      const old = present.get(w.id);
      // Die Kennzahlreihe liest die Sichtbarkeit der anderen (renderMetricTiles).
      const redraw = !old || tileDrawKey(previous.get(w.id)) !== tileDrawKey(w) || (w.id === 'metrics' && visibilityChanged);
      const body = redraw ? renderWidgetBody(w, renderers) : ses.drawnBodies.get(w.id);
      if (isEmptyMarkup(body)) continue;
      listed.push(w);
      if (!old) {
        const [el] = elementsOf(renderWidgetWrapper(w, body!, { editing: true, phoneCustomize }));
        nodes.push(el);
        fresh.push(el);
      } else {
        if (redraw) {
          old.classList.remove(...[...old.classList].filter((name) => name.startsWith('widget-size--')));
          old.classList.add(widgetSizeClass(w.size));
          if (tileBodyChanged(w, body!, ses.drawnBodies.get(w.id))) {
            // Der Koerper bringt seine Hoehe mit (U1 b): andere Groesse, andere Zeilenzahl.
            setTileSpan(old, body!);
            for (const child of [...old.children]) if (!child.matches('[data-widget-controls]')) child.remove();
            old.append(...elementsOf(body!));
            fresh.push(old);
          }
        }
        nodes.push(old);
      }
      ses.drawnBodies.set(w.id, body!);
    }
    ses.drawnTiles = listed;
    arrangeChildren(grid, nodes);
    // Den Hinweis baut utils/empty-state.ts als String: fremdes Markup.
    if (!nodes.length) draw(grid, html`${foreign(emptyHintHTML(t('dashboard.allWidgetsHidden'), { icon: 'layout-dashboard' }))}`, 'afterbegin');
    nodes.forEach((el, index) => {
      const menu = syncCustomizeControls(el, listed[index], index, nodes.length);
      if (menu) fresh.push(menu);
    });

    // Die Ablage: genau der Chip, der kommt oder geht.
    const trayHtml = renderHiddenWidgetsTray(cfg, !ses.glanceVisible, { targetPermissions });
    const tray = shell.querySelector('.widget-restore');
    if (isEmptyMarkup(trayHtml)) {
      tray?.remove();
    } else if (!tray) {
      const [el] = elementsOf(trayHtml);
      grid.before(el);
      fresh.push(el);
    } else {
      const chipKey = (el: Element) => (el.matches('[data-glance-show]') ? '' : el.querySelector<HTMLElement>(':scope > [data-widget-show]')?.dataset.widgetShow);
      const list = tray.querySelector('.widget-restore__chips')!;
      const have = new Map([...list.children].map((el) => [chipKey(el), el]));
      const [next] = elementsOf(trayHtml);
      arrangeChildren(list, [...next.querySelector('.widget-restore__chips')!.children].map((el) => {
        const kept = have.get(chipKey(el));
        if (kept) return kept;
        fresh.push(el);
        return el;
      }));
    }

    // Ohne Nachmessen: die Buehne las das Blatt oben am sauberen Layout, und
    // eine Kachel aendert sie nicht; die Zeilenzahl am Telefon (measurePhoneProgram)
    // zaehlt im Anpassen-Modus nicht - dort ist das Blatt auf seinen Kopf
    // zusammengeklappt. Das Speichern baut ohnehin neu und misst.
    let sheet = null;
    if (!sameMarkup(cockpitHtml, ses.drawnCockpit)) {
      ses.drawnCockpit = cockpitHtml;
      replaceProgramSheet(shell, cockpitHtml);
      sheet = shell.querySelector<HTMLElement>('.today-cockpit');
      createPendingIcons(sheet);
    }
    // Die Wetterzeile im Kopf schweigt, solange die Karte im Raster steht.
    const weatherCardShown = cfg.some((w) => w.id === 'weather' && w.visible) && isWidgetModuleEnabled('weather', targetPermissions);
    shell.querySelector('.dashboard-overview__weather')?.classList.toggle('dashboard-overview__weather--card', weatherCardShown);

    for (const el of fresh) createPendingIcons(el);
    ses.wireFreshTiles(shell, fresh.filter((el): el is HTMLElement => el.matches('.widget-wrapper')));
    // DASSELBE RASTER WIE AUSSERHALB (DW-P2-9, WYSIWYG): neu gefuellt nach den
    // Spannen, die die Geste gesetzt hat - ohne Neuaufbau, und ohne Auslegung:
    // die Spaltenzahl ist die der letzten (sie aendert keine Geste).
    applyRowFill(grid, { editing: true, columns: seenGridColumns.get(grid) });
    // Ab hier wird gelesen, alles an EINER Auslegung des neuen Stands, und erst
    // danach geschrieben. Jede Animation und jeder Fokuswechsel vor einer
    // Lesung verlangte eine neue Stilrechnung der ganzen Flaeche (gemessen
    // 4x CPU 15-18 ms je Runde, bis zu drei Runden je Geste).
    // Das neue Blatt zuerst: seine Zeitleiste setzt ihre Fahne nach gemessener
    // Lage (placeTodayTimelineFlag) und schreibt nur an der Fahne.
    if (sheet) wireLinks(sheet, ses.refreshAfterSheet, { editing: true, user: ses.user, signal: ses.signal });
    // Ging der Knopf mit der Geste, geht der Fokus zum Nachfolger (`focus`).
    const successor = active?.isConnected ? null : focusTarget(ses.container, focus);
    const flip = measureTileFlip(shell, before);
    // Der Lueckenhinweis wird hier nur gelesen; geschrieben nach dem naechsten Bild.
    const hintPlan = ses.planGridHint(grid);
    // Der Nachfolger steht meist daneben: nur so weit scrollen, wie er es
    // braucht (wie `block: 'nearest'`) - `focus()` allein holte ihn in die
    // Mitte, und die ganze Seite sprang unter dem Finger weg.
    const scroller = successor ? shell.closest('.app-content') : null;
    const scrollBy = scroller ? nearestScrollDelta(successor!.getBoundingClientRect(), scroller.getBoundingClientRect()) : 0;
    // Schreiben. Blieb der Knopf, bleibt der Fokus dort (ohne moveBefore nahm
    // das Umhaengen ihn mit).
    if (active?.isConnected) {
      if (document.activeElement !== active && active !== document.body) active.focus({ preventScroll: true });
    } else {
      successor?.focus({ preventScroll: true });
      if (scrollBy) scroller!.scrollTop += scrollBy;
    }
    startTileFlip(flip);
    ses.applyGridHintAfterPaint(grid, hintPlan);
  };

  /** Was eine neu gezeichnete Kachel ausser Markup braucht (wie im Neuaufbau). */
  ses.wireFreshTiles = function wireFreshTiles(shell, wrappers) {
    if (!wrappers.length) return;
    const ids = new Set(wrappers.map((el) => el.dataset.widgetId));
    if (ses.isCustomizing) attachSizeIndicators(shell.querySelector('#dashboard-widget-grid'), ses.editWiring?.signal);
    for (const el of wrappers) {
      wireRecipeThumbs(el);
      fitMetricLeads(el);
      if (isExtensionWidget(el.dataset.widgetId)) void mountExtensionWidgets(el, ses.widgetConfig, ses.user);
    }
    if (ids.has('fasting')) {
      ses.disposeFastingClock();
      ses.disposeFastingClock = wireFastingWidget(ses.container, ses.refreshAfterSheet, ses.data.fasting, ses.signal, { editing: ses.isCustomizing });
    }
    if (ids.has('notes')) {
      ses.disposeNoteCategories();
      ses.disposeNoteCategories = (wireNoteCategoryOverflow as WireNoteCategoryOverflow)(
        shell,
        (count) => getNumberFormat().format(count),
        (count) => t('noteCategories.moreAction', { count }),
      );
    }
    if (ids.has('weather')) {
      wireWeatherRefresh(ses.container, (updatedWeather) => {
        ses.weather = updatedWeather;
        ses.rebuildDashboard(ses.widgetConfig);
      }, ses.signal);
    }
  };
}

/** The edit mode: one listener for every control of the bars and the tray, the keyboard handle, dragging. */
function installEditMode(ses: OverviewSession): void {
  ses.wireDashboardEditMode = function wireDashboardEditMode() {
    ses.gridHintObserver?.disconnect();
    ses.gridHintObserver = null;
    ses.editWiring?.abort();
    ses.editWiring = null;
    if (!ses.isCustomizing) return;
    const shell = ses.container.querySelector<HTMLElement>('#dashboard-shell');
    const grid = ses.container.querySelector<HTMLElement>('#dashboard-widget-grid');
    if (!shell || !grid) return;
    ses.editWiring = new AbortController();
    const wired = { signal: ses.editWiring.signal };
    // Groessen-Menue (R9 M7): Position, Pfeiltasten, Schliessen - einmal an der
    // stabilen Seitenwurzel, idempotent ueber sein data-Attribut.
    installPopoverMenus(ses.container);

    ses.syncGridHint(grid);
    attachSizeIndicators(grid, ses.editWiring.signal);
    if (typeof ResizeObserver === 'function') {
      let columns = gridColumnCount(grid);
      ses.gridHintObserver = new ResizeObserver(() => {
        const next = gridColumnCount(grid);
        if (next === columns) return;
        columns = next;
        ses.syncGridHint(grid);
      });
      ses.gridHintObserver.observe(grid);
    }

    const resize = (btn: HTMLElement) => {
      const size = btn.dataset.widgetSizePreset;
      if (!(WIDGET_SIZE_OPTIONS as readonly (string | undefined)[]).includes(size)) return;
      // Aus dem Groessen-Menue (R9 M7): der Fokus gehoert danach dem Knopf,
      // der das Menue oeffnete - der Eintrag steht in einem geschlossenen
      // Panel und naehme ihn nicht an.
      const menu = btn.closest<HTMLElement>('.popover-menu');
      if (menu) {
        menu.hidePopover?.();
        grid.querySelector<HTMLElement>(`[popovertarget="${CSS.escape(menu.id)}"]`)?.focus();
      }
      ses.widgetConfig = updateWidgetConfig(ses.widgetConfig, btn.dataset.widgetId!, { size });
      // Der Fokus bleibt auf demselben Knopf (die Leiste wird nicht neu
      // gezeichnet), und der traegt jetzt aria-pressed - gesagt wird trotzdem,
      // was sich geaendert hat: die Kachel ist gewachsen, nicht der Knopf.
      ses.patchCustomize();
      const preset = WIDGET_SIZE_PRESETS.find((p) => p.value === size);
      announceDashboard(t('dashboard.customizeSizeDone', {
        widget: widgetLabel(btn.dataset.widgetId!),
        size: preset ? t(preset.labelKey) : size,
      }));
    };

    const editOptions = async (btn: HTMLElement) => {
      const id = btn.dataset.widgetOptions!;
      // Aus einem Menue (Kachel, Chip der Ablage): der Dialog gibt den Fokus
      // dem zurueck, der ihn beim Oeffnen hielt - das soll der Ausloeser sein,
      // nicht der Eintrag im geschlossenen Menue.
      const menu = btn.closest<HTMLElement>('.popover-menu');
      if (menu) {
        menu.hidePopover?.();
        shell.querySelector<HTMLElement>(`[popovertarget="${CSS.escape(menu.id)}"]`)?.focus({ preventScroll: true });
      }
      const current = ses.widgetConfig.find((w) => w.id === id)?.options ?? {};
      const next = await openWidgetOptions(id, current, { forDisplay: Boolean(ses.displayTarget) });
      if (next === null || ses.signal.aborted || !ses.isCustomizing) return;
      // Ein leeres Optionsobjekt wird zu „keine Optionen": so bleibt der
      // gespeicherte Stand identisch mit dem eines Layouts, das den Dialog
      // nie gesehen hat.
      ses.widgetConfig = updateWidgetConfig(ses.widgetConfig, id,
        Object.keys(next).length ? { options: next } : { options: undefined });
      ses.patchCustomize();
    };

    /* WER AUSBLENDET, VERLIERT SEINEN KNOPF - UND DARF DESHALB NICHT DEN FOKUS
     * VERLIEREN. Die Kachel geht samt Knopf, und der Fokus fiel bis hierher auf
     * <body> zurueck: wer per Tastatur drei Kacheln ausblenden wollte, stand
     * nach der ersten wieder am Seitenanfang. Er geht deshalb zum gleichen
     * Knopf der Nachbarkachel (so laesst sich eine Reihe nacheinander
     * abraeumen), und wo es keine gibt, zum Chip, der sie zurueckholt. Beim
     * Einblenden spiegelbildlich. */
    const neighbourIds = (el: Element | null, selector: string, attr: string) => {
      const next = el?.nextElementSibling?.closest(selector) ? el.nextElementSibling : null;
      const prev = el?.previousElementSibling?.closest(selector) ? el.previousElementSibling : null;
      return [next, prev].map((n) => n?.getAttribute(attr) ?? n?.querySelector(`[${attr}]`)?.getAttribute(attr))
        .filter(Boolean) as string[];
    };

    const hide = (btn: HTMLElement) => {
      const id = btn.dataset.widgetHide!;
      const wrapper = btn.closest('.widget-wrapper');
      const focus = [
        ...neighbourIds(wrapper, '.widget-wrapper', 'data-widget-id')
          .map((n) => `.widget-wrapper[data-widget-id="${CSS.escape(n)}"] [data-widget-hide]`),
        `[data-widget-show="${CSS.escape(id)}"]`,
      ];
      ses.widgetConfig = updateWidgetConfig(ses.widgetConfig, id, { visible: false });
      ses.patchCustomize({ focus });
      announceDashboard(t('dashboard.customizeHiddenDone', { widget: widgetLabel(id) }));
    };

    // Wieder-Einblenden aus der Ablage (ausserhalb des Rasters): der Gegenpart
    // zum Ausblenden, macht den Inline-Editor komplett.
    const show = (btn: HTMLElement) => {
      const id = btn.dataset.widgetShow!;
      const focus = [
        ...neighbourIds(btn.closest('.widget-restore-chip-group') ?? btn, '.widget-restore-chip-group, [data-glance-show]', 'data-widget-show')
          .map((n) => `[data-widget-show="${CSS.escape(n)}"]`),
        `.widget-wrapper[data-widget-id="${CSS.escape(id)}"] [data-widget-hide]`,
      ];
      ses.widgetConfig = updateWidgetConfig(ses.widgetConfig, id, { visible: true });
      ses.patchCustomize({ focus });
      announceDashboard(t('dashboard.customizeShownDone', { widget: widgetLabel(id) }));
    };

    // Kopfband: beide Knoepfe sitzen ausserhalb des Rasters (der eine im
    // Heute-Blatt, der andere in der Ablage).
    const glance = (visible: boolean) => {
      ses.glanceVisible = visible;
      ses.patchCustomize({ focus: [visible ? '[data-glance-hide]' : '[data-glance-show]'] });
      announceDashboard(t(visible ? 'dashboard.customizeShownDone' : 'dashboard.customizeHiddenDone', { widget: t('dashboard.todayTitle') }));
    };

    /* EIN WEG FUER JEDES UMORDNEN. Hoch/Runter (Finger, Screenreader), die
     * Pfeiltasten am Griff und das Ziehen (SortableJS, unten) legen eine Kachel
     * neben eine andere - ueber dasselbe reorderWidgetConfig und denselben
     * Patch (patchCustomize), nie ueber einen Neuaufbau. Gesagt wird der neue
     * Platz: wohin sie gerutscht ist, sieht nur, wer hinsieht. */
    const placeWidget = (id: string, targetId: string, placement: string) => {
      ses.widgetConfig = reorderWidgetConfig(ses.widgetConfig, id, targetId, placement);
      ses.patchCustomize();
      const order = [...grid.querySelectorAll<HTMLElement>(':scope > .widget-wrapper[data-widget-id]')]
        .map((w) => w.dataset.widgetId);
      announceDashboard(t('dashboard.customizeMovedTo', {
        widget: widgetLabel(id), position: order.indexOf(id) + 1, total: order.length,
      }));
    };

    const moveWidget = (id: string | undefined, dir: string | undefined) => {
      const wrapper = grid.querySelector(`.widget-wrapper[data-widget-id="${CSS.escape(id!)}"]`);
      const sibling: DatasetNode | null | undefined = dir === 'up' ? wrapper?.previousElementSibling : wrapper?.nextElementSibling;
      const siblingId = sibling?.dataset?.widgetId;
      if (!id || !siblingId) return false;
      placeWidget(id, siblingId, dir === 'up' ? 'before' : 'after');
      return true;
    };

    // Nach dem Ablegen steht die Kachel schon an ihrem Platz (SortableJS haengt
    // sie selbst um); der Stand folgt dem Platz, den sie im Raster hat.
    const dropWidget = (item: DatasetNode | null | undefined) => {
      const id = item?.dataset?.widgetId;
      const nextId = item?.nextElementSibling?.dataset?.widgetId;
      const prevId = item?.previousElementSibling?.dataset?.widgetId;
      if (!id || !(nextId || prevId)) return;
      placeWidget(id, (nextId || prevId)!, nextId ? 'before' : 'after');
    };

    const move = (btn: HTMLButtonElement) => {
      const id = btn.dataset.widgetId;
      const dir = btn.dataset.widgetMove;
      if (!moveWidget(id, dir)) return;
      // Am Rand ist der gedrueckte Knopf jetzt gesperrt: der Fokus geht zur
      // Gegenrichtung derselben Kachel (Tastatur-Kontinuitaet).
      if (!btn.disabled && document.activeElement === btn) return;
      const movedWrapper = grid.querySelector(`.widget-wrapper[data-widget-id="${CSS.escape(id!)}"]`);
      const sameDir = movedWrapper?.querySelector<HTMLElement>(`[data-widget-move="${dir}"]:not([disabled])`);
      const anyMove = movedWrapper?.querySelector<HTMLElement>('[data-widget-move]:not([disabled])');
      (sameDir ?? anyMove)?.focus();
    };

    // AUS DEM MENUE DER KACHEL (U7): das Menue schliesst, der Fokus bleibt an
    // seinem Ausloeser - der wandert mit der Kachel (arrangeChildren haengt
    // sie um und gibt den Fokus zurueck), wie der Griff bei den Pfeiltasten.
    // Gesagt wird der neue Platz wie bei Hoch/Runter (placeWidget).
    const moveFromMenu = (item: HTMLElement) => {
      const menu = item.closest<HTMLElement>('.popover-menu');
      menu?.hidePopover?.();
      const trigger = menu ? shell.querySelector<HTMLElement>(`[popovertarget="${CSS.escape(menu.id)}"]`) : null;
      trigger?.focus({ preventScroll: true });
      if (moveWidget(item.dataset.widgetId, item.dataset.widgetMove) && trigger && document.activeElement !== trigger) {
        trigger.focus({ preventScroll: true });
      }
    };

    // EIN Zuhoerer fuer alle Knoepfe der Leisten und der Ablage: die Knoepfe
    // kommen und gehen mit den Gesten, die Flaeche bleibt.
    shell.addEventListener('click', (event) => {
      const btn = (event.target as Element | null)?.closest?.<HTMLButtonElement>('[data-widget-move], [data-widget-size-preset], [data-widget-options], [data-widget-hide], [data-widget-show], [data-glance-hide], [data-glance-show]');
      if (!btn || !shell.contains(btn) || btn.disabled) return;
      if (btn.matches('.popover-menu [data-widget-move]')) moveFromMenu(btn);
      else if (btn.matches('[data-widget-move]')) move(btn);
      else if (btn.matches('[data-widget-size-preset]')) resize(btn);
      else if (btn.matches('[data-widget-options]')) void editOptions(btn);
      else if (btn.matches('[data-widget-hide]')) hide(btn);
      else if (btn.matches('[data-widget-show]')) show(btn);
      else glance(btn.matches('[data-glance-show]'));
    }, wired);

    // Tastatur: der Griff ist ein fokussierbarer Button - Pfeil hoch/runter
    // ordnet um. Schliesst die Inline-Reorder-Luecke fuer Tastatur-Nutzer, ohne die
    // schmale Edit-Leiste mit zusaetzlichen Buttons zu ueberladen.
    grid.addEventListener('keydown', (event) => {
      const handle = (event.target as Element | null)?.closest?.<HTMLElement>('[data-widget-drag-handle]');
      if (!handle) return;
      const dir = event.key === 'ArrowUp' ? 'up' : event.key === 'ArrowDown' ? 'down' : null;
      if (!dir) return;
      event.preventDefault();
      const id = handle.closest<HTMLElement>('.widget-wrapper[data-widget-id]')?.dataset.widgetId;
      if (moveWidget(id, dir) && document.activeElement !== handle) handle.focus({ preventScroll: true });
    }, wired);

    /* ZIEHEN NACH N3 (DW-P2-3). Bis hier zog die Uebersicht als einzige Stelle
     * der App per HTML5-Drag-and-Drop: die Quelle blieb als 45-%-Abbild stehen,
     * der Browser malte sein eigenes durchscheinendes Ziehbild, das Ziel war
     * eine 4-px-Linie, die Nachbarn standen still bis zum Loslassen - und per
     * Finger ging es gar nicht. Jetzt derselbe Baustein wie jede Liste
     * (utils/sortable.ts): Ziehen am Griff, per Maus und per Finger (Halten
     * 120 ms), der Platz ist der leere Schlitz `.sortable-ghost`, das Ziehbild
     * die Kachel selbst, deckend, und die Nachbarn weichen in --duration-sm.
     * Geladen erst hier: der Anpassen-Modus ist selten, der Startgraph der
     * Uebersicht bleibt ohne sortable.js. Scheitert das Laden, bleiben Hoch,
     * Runter und die Pfeiltasten. */
    const ownWiring = ses.editWiring;
    void import('/utils/sortable.ts')
      .then(({ makeSortable }) => (ownWiring.signal.aborted ? null : (makeSortable as MakeSortable)(grid, {
        handle: '[data-widget-drag-handle]',
        draggable: '.widget-wrapper[data-widget-id]',
        onEnd: (evt) => dropWidget(evt.item),
      })))
      .then((sortable) => {
        if (!sortable) return;
        if (ownWiring.signal.aborted || !grid.isConnected) { sortable.destroy(); return; }
        ownWiring.signal.addEventListener('abort', () => sortable.destroy(), { once: true });
      })
      .catch(() => { /* ohne SortableJS bleiben Hoch/Runter und die Pfeiltasten */ });
  };
}
