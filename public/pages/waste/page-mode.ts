/**
 * The page mode (onboarding, loading, no active type), the FAB intent and the reload after a change.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { t } from '/i18n.js';
import { mountLoadError } from '/utils/empty-state.ts';
import { RELOAD_FAILED_TOAST_MS } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { findPageFab, setPageFabAction } from '/utils/fab.ts';
import { state, wasteState, wasteHooks } from './state.ts';
import { readOnly } from './common.ts';
import { loadData } from './data.ts';
import { renderUpcoming } from './views/upcoming.ts';
import { renderTypes } from './views/types.ts';
import { renderSources } from './views/sources.ts';
import type { WastePageState } from './types.ts';

// -------------------------------------------------------------------------
// EIN Leerzustand statt drei (Re-Critique 2026-09-28, P4)
// -------------------------------------------------------------------------

/**
 * Pure: steht die Seite im Onboarding? Nur ohne JEDE Abfallart - eine nur
 * archivierte muss wiederherstellbar bleiben, und das geht nur in der vollen
 * Ansicht mit ihrer Karte. Beim Laden steht das Skelett, bei einem Ladefehler
 * der Fehler; beides ist kein "noch nichts".
 */
export function isOnboarding(s: WastePageState) {
  return !s.loading && !s.error && s.types.length === 0;
}

/**
 * Pure: was die Seite im jeweiligen Zustand zeigt. Ohne Abfallart standen
 * drei "Noch nichts"-Bloecke untereinander (Abholungen, Abfallarten,
 * Quellen), der erste Weg lag mobil bei y683 unter dem Erinnerungs-Toast.
 * Abholungen und Quellen haben ohne Abfallart nichts zu sagen - sie kommen
 * mit den Daten. Einen Kopfknopf "Abfallart hinzufuegen" gibt es seit R23
 * nicht mehr (D14): nach der ersten steht sie im Menue, davor im FAB.
 */
export function sectionVisibility(s: WastePageState) {
  const onboarding = isOnboarding(s);
  return { upcoming: !onboarding, sources: !onboarding };
}

/**
 * Pure: was der FAB anlegt. Ohne aktive Abfallart laesst sich kein Termin
 * eintragen - der FAB hiess trotzdem "Abholung" und leitete per Toast in den
 * Abfallart-Dialog um (der Toast legte sich dabei ueber dessen Namensfeld).
 * Jetzt nennt er, was er tut.
 *
 * MIT ABFALLART LEGT ER DEN WIEDERKEHRENDEN TERMIN AN (Entscheidung R17, E2).
 * Bis R17 die Einzelabholung - die seltenste Handlung des Moduls als
 * Primaerknopf, waehrend der Termin, um den es geht ("jeden zweiten Freitag"),
 * nur im Drei-Punkte-Menue einer Abfallart stand. Die Einzelabholung steht
 * jetzt im Werkzeugmenue des Kopfs (renderPage()).
 */
export function fabIntent(s: WastePageState) {
  const hasActiveType = s.types.some((type) => !type.archived);
  return hasActiveType
    ? { creates: 'schedule', labelKey: 'waste.addSchedule', dockLabelKey: 'newLabel.wasteSchedule' }
    : { creates: 'type', labelKey: 'waste.addType', dockLabelKey: 'newLabel.wasteType' };
}

/**
 * Pure: welche Abfallart der Termin-Dialog vorschlaegt, wenn er vom
 * Primaerknopf kommt: die erste aktive OHNE Termin (dort fehlt er), sonst die
 * erste aktive.
 */
export function defaultScheduleType(types = state.types, schedules = state.schedules) {
  const active = types.filter((type) => !type.archived);
  return active.find((type) => !schedules.some((schedule) => schedule.type_id === type.id)) ?? active[0] ?? null;
}

/**
 * Pure: die Zustandsklassen der Seite. `--no-active-type` gilt, sobald der
 * Primaerknopf eine Abfallart anlegt statt eines Termins (fabIntent) - also
 * auch, wenn es Abfallarten gibt und ALLE archiviert sind. Das ist kein
 * Onboarding (die Karten muessen wiederherstellbar bleiben), aber eine
 * Einzelabholung hat auch dann nichts zu waehlen: der Menueeintrag "Abholung
 * hinzufuegen" oeffnete in dem Zustand den Abfallart-Dialog (#1775). waste.css
 * nimmt ihn unter dieser Klasse heraus.
 */
export function pageModeClasses(s: WastePageState) {
  return {
    // WAEHREND DES LADENS STEHT DIE SEITENSPALTE NICHT DA (R20, Re-Critique
    // 2026-10-17 a2 P2-3: CLS mobil 0,24-0,42). Ihr Skelett stand unter dem
    // der Abholungen und sprang nach dem Laden nach oben (Onboarding: die
    // Abholungen fallen weg) oder schrumpfte (mit Daten). Sie erscheint jetzt
    // mit ihrem Inhalt - Erscheinen verschiebt nichts (waste.css).
    'waste-page--loading': Boolean(s.loading),
    'waste-page--onboarding': isOnboarding(s),
    'waste-page--no-active-type': fabIntent(s).creates === 'type',
  };
}

/** Zieht Abschnitte, Kopfknopf und FAB auf den Zustand nach. */
export function applyPageMode() {
  const page = wasteState._container!.querySelector('.waste-page');
  for (const [name, on] of Object.entries(pageModeClasses(state))) page?.classList.toggle(name, on);
  const intent = fabIntent(state);
  const fab = findPageFab('waste-fab-new-pickup');
  if (fab) {
    setPageFabAction(fab, {
      label: t(intent.labelKey),
      dockLabel: t(intent.dockLabelKey),
      onClick: () => {
        if (readOnly()) return;
        if (fabIntent(state).creates === 'type') wasteHooks.openTypeModal();
        else wasteHooks.openScheduleModal(null);
      },
    });
  }
}

/** The load error with its retry, for a page that has nothing to show yet. */
export function showLoadError() {
  const host = wasteState._container!.querySelector<HTMLElement>('#waste-upcoming-list');
  if (host) mountLoadError(host, { title: t('waste.loadErrorTitle'), error: state.error, onRetry: () => reloadAndRender() });
}

/**
 * Loads again and draws. It never throws, so it says itself that a load failed: without data the
 * load error stays with its retry ("no pickups planned" would be a guess), with data the page
 * keeps what it shows and warns. `warn: false` after "no longer there": that toast has spoken.
 */
export async function reloadAndRender({ warn = true }: { warn?: boolean } = {}) {
  const { signal } = wasteState._pageController ?? {};
  const fresh = await loadData(signal);
  if (signal?.aborted) return;
  if (!fresh) {
    if (!state.loaded) showLoadError();
    else if (warn) showToast(t('common.savedReloadFailed'), 'warning', RELOAD_FAILED_TOAST_MS);
    return;
  }
  renderUpcoming();
  renderTypes();
  renderSources();
  applyPageMode();
}
