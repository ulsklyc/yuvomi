/**
 * Module: Settings - navigation, for the person who opens it
 * Purpose: which modules stand in my navigation, in which order, and which three stand below on the
 *          phone. Everything here is personal; what the household has is modules-active.ts.
 * Parts: modules-navigation/rows.ts (the rows as data), modules-navigation/view.ts (the templates)
 *
 * ONE STATE, ONE WAY TO DRAW IT: every change goes into `NavigationState` and `paint()` draws the
 * sheet from it. The rows keep their nodes, so the focus stays where it was, and what is saved is
 * always what is shown.
 */
import { html, render as drawInto } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { getPreferences, savePreferences, type Preferences } from '/settings/preferences-cache.ts';
import { bindDisclosure, createRetryState } from '/settings/components.ts';
import { setHiddenModules, setMobileNavOrder, setModuleOrder } from '/shell/modules.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { sortableSet } from '/utils/sortable.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';
import { normalizeMobileNavOrder } from '/shell/module-order.ts';
import {
  buildMobileNavigationPayload,
  buildOrderPayload,
  buildRows,
  hiddenModuleIds,
  mobileCandidates,
  mobilePlaces,
  moveRow,
  restoreHidden,
  setHidden,
  shownOrder,
  stepRow,
  type NavigationRow,
  type ThirdPartyModule,
} from './modules-navigation/rows.ts';
import { navigationSheet, type NavigationState } from './modules-navigation/view.ts';

/** Die Sortable-Instanzen des Blatts: frei bei jedem Neuaufbau. */
const navSortables = sortableSet();

const saveFailed = (error: unknown) => showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');

/**
 * Zeichnet das Blatt und haelt es am Leben, bis es neu geladen wird.
 *
 * @param savedOrder die gespeicherte Reihenfolge, auch mit dem, was hier keine Zeile hat (buildOrderPayload)
 */
function showNavigation(container: HTMLElement, preferences: Preferences, rows: NavigationRow[], savedOrder: string[]) {
  const state: NavigationState = {
    rows,
    mobile: mobilePlaces(preferences.mobile_nav_order, rows),
    busyId: null,
    savingPlaces: false,
  };

  // lit fuehrt das Blatt an diesem Fragment, nicht am Behaelter: der gehoert der Shell, die ihn
  // vor dem naechsten Aufbau leert. Die Knoten ziehen einmal um, danach zeichnet lit an ihrem Ort.
  const root = document.createDocumentFragment();
  const moreButton = (orderId?: string) => container.querySelector<HTMLElement>(`[data-module-row-id="${orderId}"] .row-action--more`);
  /** Zeichnet; ein Umhaengen nimmt dem Knopf in der Zeile den Fokus, er bekommt ihn zurueck. */
  const paint = () => {
    const active = document.activeElement as HTMLElement | null;
    const rowId = active?.closest<HTMLElement>('[data-module-row-id]')?.dataset.moduleRowId;
    drawInto(navigationSheet(state, { hide, step, place }), root);
    if (!rowId || active === document.activeElement) return;
    // Das Mehr-Menue ist neu, wenn die Zeile an den Rand kam oder ihn verliess.
    (active!.isConnected ? active : moreButton(rowId))?.focus();
  };

  /* EIN SPEICHERN ZUR ZEIT, UND KEINES GEHT VERLOREN (#790). Sortieren und Ausblenden schicken
   * denselben Payload (`module_order` UND `hidden_modules`), also darf nicht beides gleichzeitig
   * laufen: wer nicht an der Reihe ist, wartet. `work` faengt seine Fehler selbst. */
  let saving: Promise<void> | null = null;
  const inTurn = async (work: () => Promise<void>) => {
    while (saving) await saving;
    saving = work().finally(() => { saving = null; });
    await saving;
  };

  /*
   * Die Plaetze, wie sie gespeichert sind - roh, nicht die fuer die Leiste aufgeloeste Fassung
   * (state.mobile): ein Favorit, der gerade abgeschaltet oder fehlerhaft ist, faellt in der Leiste
   * auf einen Ersatz, bliebe aber in Wahrheit weiter mein Favorit. `place()` darf diesen Ersatz nicht
   * an seiner Stelle festschreiben, nur weil ich einen ANDEREN Platz gewaehlt habe (#3860).
   */
  let storedPlaces = normalizeMobileNavOrder(preferences.mobile_nav_order || []);
  let chosen: { index: number; orderId: string } | null = null;
  const placesStored = (order: string[]) => {
    storedPlaces = order;
    setMobileNavOrder(order);
  };

  /**
   * Speichert Reihenfolge und Ausblendungen, wie sie dastehen. Die drei Plaetze fahren mit, wenn ein
   * Ausblenden sie verschoben hat: was die Leiste zeigt, ist, was gespeichert wird.
   */
  const save = async (withPlaces = false) => {
    const payload = {
      ...buildOrderPayload(shownOrder(state.rows), savedOrder),
      hidden_modules: hiddenModuleIds(state.rows),
      ...(withPlaces ? buildMobileNavigationPayload(state.mobile) : {}),
    };
    const saved = (await savePreferences(payload))?.data;
    setHiddenModules(saved?.hidden_modules ?? payload.hidden_modules);
    setModuleOrder(saved?.module_order ?? payload.module_order);
    if ('mobile_nav_order' in payload) placesStored(saved?.mobile_nav_order ?? payload.mobile_nav_order);
  };

  /**
   * Eine neue Reihenfolge zeigen und speichern (#2180) - EIN Weg fuer Griff (Ziehen und Pfeiltasten)
   * und Mehr-Menue. Waehrend gespeichert wird, entfaellt ein Zug. Scheitert das Speichern, steht
   * wieder die gespeicherte Folge da, ohne dass das Blatt neu gebaut wird.
   */
  const reorder = (next: NavigationRow[]) => {
    if (saving || next === state.rows) return;
    const before = state.rows;
    state.rows = next;
    paint();
    void inTurn(async () => {
      try {
        await save();
        showToast(t('settings.modulesOrderSaved'), 'success');
      } catch (error) {
        state.rows = before;
        paint();
        saveFailed(error);
      }
    });
  };

  function step(orderId: string, delta: number, fromMenu: boolean) {
    if (saving) return;
    reorder(stepRow(state.rows, orderId, delta));
    if (fromMenu) moreButton(orderId)?.focus();
  }

  /* EIN AUFRÄUM-KLICK, DER DIE UNTERE LEISTE UMSCHREIBT, SAGT ES (Critique 2026-08-16, P1).
   *
   * Wer den Kalender ausblendet, dessen drei Plätze rücken nach: `resolveMobileNavOrder` füllt aus
   * den Voreinstellungen auf, eine leere Position wäre schlechter. WAS DIE LEISTE ZEIGT, IST WAS
   * GESPEICHERT WIRD - einen versteckten Favoriten zu bewahren UND die sichtbare Anordnung zu
   * speichern geht mit drei Plätzen nicht (#790). Der Toast nennt den Platz, der sich verschoben hat.
   *
   * Der Schalter wird waehrend des Speicherns NICHT `disabled`: ein deaktiviertes Element gibt den
   * Fokus ab. `aria-busy` sagt der Hilfstechnik, dass geschrieben wird; ein zweiter Tipp geht zurueck.
   *
   * Scheitert das Speichern, geht der Stand zurueck wie beim Sortieren, ohne dass das Blatt neu gebaut
   * wird: wer inzwischen einen Platz gewaehlt hat, wartet mit seiner Wahl an DIESEM Blatt.
   */
  function hide(id: string, shown: boolean) {
    if (state.busyId) { paint(); return; }
    const before = state.mobile;
    const hiddenBefore = hiddenModuleIds(state.rows);
    setHidden(state.rows, id, !shown);
    state.mobile = mobilePlaces(state.mobile, state.rows);
    state.busyId = id;
    paint();
    const moved = [0, 1, 2].findIndex((index) => state.mobile[index] !== before[index]);
    void inTurn(async () => {
      try {
        await save(moved !== -1);
        state.busyId = null;
        paint();
        showToast(moved === -1 ? t('settings.modulesSaved') : t('settings.modulesHiddenSavedSlot', {
          position: moved + 1,
          module: state.rows.find((row) => row.orderId === state.mobile[moved])?.label ?? t('settings.mobileNavigationEmptyOption'),
        }), 'success');
      } catch (error) {
        restoreHidden(state.rows, hiddenBefore);
        state.mobile = mobilePlaces(storedPlaces.map((stored, slot) => (chosen?.index === slot ? chosen.orderId : stored)), state.rows);
        state.busyId = null;
        paint();
        saveFailed(error);
      }
    });
  }

  function place(index: number, orderId: string) {
    const previousId = state.mobile[index];
    const optimisticMobile = state.mobile.map((id, slot) => (slot === index ? orderId : id));
    // #790: a hide() in flight right now owns the next reconciliation of state.mobile (its own
    // catch, or its success leaving the bar as shown) - this choice must defer to whatever that
    // leaves behind, not race it with a second, independently-computed answer (#3860's own fix,
    // below, assumes nothing else touches storedPlaces/state.mobile between capture and save).
    const racing = saving !== null;
    state.mobile = optimisticMobile;
    state.savingPlaces = true;
    chosen = { index, orderId };
    paint();
    void inTurn(async () => {
      /*
       * Resolving for the bar compacts away a favourite that is currently unavailable (#3860):
       * `storedPlaces` (my real favourites) and `state.mobile` (what the bar shows) can then list
       * them at different slots, so overwriting `storedPlaces[index]` could drop the WRONG one.
       * What the chosen slot showed before is this change's true target: still one of my raw
       * favourites, overwrite it by its id, wherever it sits; stood in for one that fell out
       * (fewer of `storedPlaces` are available than the bar has slots for), overwrite that one
       * instead - it is the one this slot is actually standing in for.
       */
      let rawPlaces: string[];
      if (racing) {
        rawPlaces = state.mobile;
      } else {
        const available = new Set(mobileCandidates(state.rows).map((row) => row.orderId));
        const orphan = storedPlaces.includes(previousId) ? -1 : storedPlaces.findIndex((id) => !available.has(id));
        rawPlaces = storedPlaces.includes(previousId)
          ? storedPlaces.map((id) => (id === previousId ? orderId : id))
          // No raw entry stands in for this slot at all (fewer than three favourites are stored
          // yet, not because one is unavailable): nothing to overwrite, so keep the bar's other
          // two slots exactly as shown instead of just appending a fourth id onto storedPlaces.
          : orphan === -1 ? optimisticMobile : storedPlaces.map((id, slot) => (slot === orphan ? orderId : id));
      }
      const payload = buildMobileNavigationPayload(rawPlaces);
      try {
        const saved = (await savePreferences(payload))?.data?.mobile_nav_order ?? payload.mobile_nav_order;
        placesStored(saved);
        state.mobile = mobilePlaces(saved, state.rows);
        showToast(t('settings.mobileNavigationSaved'), 'success');
      } catch (error) {
        // A failed choice must not linger as the optimistic display (as hide()'s own failure
        // already doesn't, above): the next previousId this function captures reads state.mobile,
        // and a stale leftover there would hand that capture the WRONG place to replace.
        state.mobile = mobilePlaces(storedPlaces, state.rows);
        saveFailed(error);
      }
      state.savingPlaces = false;
      chosen = null;
      paint();
    });
  }

  paint();
  container.replaceChildren(root);

  const list = container.querySelector<HTMLElement>('#module-toggles')!;
  bindDisclosure(list, { triggerSelector: '[data-kitchen-expand]', panelSelector: '[data-kitchen-children]', id: 'kitchen-children-navigation' });
  // Die Mehr-Menues der Zeilen: Lage, Schliessen nach der Wahl, Pfeiltasten.
  installPopoverMenus(list);
  for (const group of list.querySelectorAll<HTMLElement>('[data-module-list]')) {
    const section = Number(group.closest<HTMLElement>('[data-module-section]')!.dataset.moduleSection);
    navSortables.add(group, {
      handle: '[data-module-handle]',
      draggable: '[data-module-order-id]',
      rendererOwned: true,
      onEnd: ({ oldIndex, newIndex }) => reorder(moveRow(state.rows, section, oldIndex, newIndex)),
    }).catch(() => { /* ohne SortableJS bleiben Pfeiltasten und Menue */ });
  }
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  const [preferencesResult, modulesResult] = await Promise.allSettled([
    getPreferences(),
    // Ein Mitglied bekommt die eingeschalteten Module, ein Admin auch die uebrigen samt Zustand.
    api.get(user?.role === 'admin' ? '/modules?admin=1' : '/modules'),
  ]);
  navSortables.clear();

  /* OHNE PRAEFERENZEN WIRD HIER NICHT GERENDERT (Codex-Review zu PR #790).
   *
   * Ein Blatt, das seinen Ausgangszustand nicht kennt, darf ihn nicht speichern: mit erfundenen
   * Vorgaben loeschte der erste Klick die uebrigen Ausblendungen und die gespeicherte Reihenfolge.
   * Es bietet einen zweiten Versuch an.
   *
   * Die Drittanbieter-Liste ist der andere Fall und bleibt tolerant: fehlt sie,
   * fehlen ein paar Zeilen, aber nichts wird falsch geschrieben - ihre Ids
   * ueberleben ueber die gespeicherte Reihenfolge. */
  if (preferencesResult.status !== 'fulfilled' || !preferencesResult.value) {
    draw(container, html`${createRetryState({
      message: loadErrorSentence((preferencesResult as PromiseRejectedResult).reason) ?? t('common.errorGeneric'),
      onRetry: () => render(container, { user }),
    })}`);
    return;
  }
  const preferences = preferencesResult.value;
  const thirdPartyModules: ThirdPartyModule[] = modulesResult.status === 'fulfilled' ? (modulesResult.value?.data ?? []) : [];
  const rows = buildRows(preferences, thirdPartyModules);
  /* Die gespeicherte Reihenfolge faehrt mit: ein Mitglied sieht Drittanbieter-Module,
   * die gerade ausgeschaltet oder defekt sind, hier nicht (`/modules` nennt sie ihm
   * nicht), und dasselbe gilt fuer alle, wenn die Liste nicht zu laden war. Ein
   * Speichern laesst sie an ihrem Platz. */
  showNavigation(container, preferences, rows, Array.isArray(preferences.module_order) ? preferences.module_order : []);
}
