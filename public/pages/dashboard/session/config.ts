/** Saving, cancelling and resetting the layout of the overview, and the household default. */
import type { ConfirmModal, OverviewSession } from './types.ts';
import type { WidgetConfig } from '../widgets.ts';
import { dashboardQuery, sameWidgetConfig } from '/utils/dashboard-widgets.ts';
import { savePreferences } from '/settings/preferences-cache.ts';
import { buildDefaultWidgetConfig, normalizeDashboardConfigWithExtensions } from '/utils/extension-widgets.ts';
import { drawnSpanOf, onPhoneStage } from '../tile-grid.ts';
import { rememberLayoutHint } from '/utils/dashboard-layout-hint.ts';
import { mergePhoneDisplayCfg } from '../customize/controls.ts';
import { t } from '/i18n.js';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { confirmModal } from '/components/modal.js';
import { showToast } from '/utils/toast-show.ts';
import { customizeHasChanges } from '../customize/overview.ts';
import { childDefaultFor } from '../today/program.ts';
import { api } from '/api.js';

export function installConfig(ses: OverviewSession): void {

  ses.persistWidgetConfig = async function persistWidgetConfig(nextConfig) {
    const previousConfig = ses.savedWidgetConfig.map((w) => ({ ...w }));
    const previousQuery = dashboardQuery(ses.savedWidgetConfig);
    ses.widgetConfig = nextConfig.map((w) => ({ ...w }));
    const previousGlance = ses.savedGlanceVisible;

    // Telefon-Anpassen-Modus (#2109): phone arrangement speichern und Desktop-
    // Config wiederherstellen. Kein layoutHint (Query haengt vom Desktop ab).
    // Kacheln, die nur auf dem Telefon sichtbar sind, benoetigen ihren Slice.
    if (ses.desktopWidgetConfig !== null) {
      const phoneSlim = ses.widgetConfig.map(({ id, visible, order }) => ({ id, visible, order }));
      await savePreferences({ dashboard_widgets_phone: phoneSlim, dashboard_today_glance: ses.glanceVisible });
      ses.phoneWidgetConfig = normalizeDashboardConfigWithExtensions(phoneSlim);
      ses.savedPhoneWidgetConfig = ses.phoneWidgetConfig.map((w) => ({ ...w }));
      ses.followsPhoneDefault = false;
      ses.widgetConfig = ses.desktopWidgetConfig.map((w) => ({ ...w }));
      ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
      ses.desktopWidgetConfig = null;
      ses.isCustomizing = false;
      // Slices fuer Kacheln nachladen, die auf dem Telefon sichtbar sind, aber
      // auf dem Desktop nicht - sonst zeigen sie dauerhaft den Leer-Zustand.
      const phoneSaved = new Set(ses.phoneWidgetConfig.filter((w) => w.visible).map((w) => w.id));
      const desktopVisible = new Set(ses.widgetConfig.filter((w) => w.visible).map((w) => w.id));
      if (phoneSaved.has('cycle') && !desktopVisible.has('cycle')) await ses.ensureCycleSlice();
      if (phoneSaved.has('schedule') && !desktopVisible.has('schedule')) await ses.ensureScheduleSlice();
      if (phoneSaved.has('waste') && !desktopVisible.has('waste')) await ses.ensureWasteSlice();
      // Skelett-Vorhersage fuer den naechsten Kaltstart (#2109).
      if (onPhoneStage()) {
        rememberLayoutHint(
          mergePhoneDisplayCfg(ses.widgetConfig, ses.phoneWidgetConfig),
          dashboardQuery(ses.widgetConfig),
          drawnSpanOf,
        );
      }
      ses.rebuildDashboard(ses.widgetConfig);
      showToast(t('dashboard.customizeSaved'), 'success', 1500, null);
      return;
    }

    await savePreferences({ dashboard_widgets: ses.widgetConfig, dashboard_today_glance: ses.glanceVisible });
    ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
    ses.savedGlanceVisible = ses.glanceVisible;
    // Ab jetzt liegt ein eigener Stand vor - die Vorgabe des Haushalts erreicht
    // mich erst wieder, wenn ich ihn loesche.
    ses.followsDefault = false;
    rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
    ses.isCustomizing = false;
    // Wird die Zyklus-Kachel gerade erst eingeblendet, ihren owner-only Slice
    // nachladen — sonst zeigte sie fälschlich den Empty-State bis zum Reload.
    if (ses.widgetConfig.some((w) => w.id === 'cycle' && w.visible)) await ses.ensureCycleSlice();
    if (ses.widgetConfig.some((w) => w.id === 'schedule' && w.visible)) await ses.ensureScheduleSlice();
    // Waste's Typ-Option (#1063 Phase 10) reist nicht in dashboardQuery() mit
    // (der Slice ist ein eigenstaendiger Client-Fetch, siehe ensureWasteSlice) -
    // reloadIfQueryChanged() wuerde den alten, ungefilterten Stand also
    // stillschweigend behalten. Ein geaenderter Typ-Filter verwirft ihn
    // deshalb hier gezielt, statt bis zum naechsten vollen Seitenaufbau zu
    // warten (dieselbe Sofort-Zusage wie bei Kalender/Aufgaben-Optionen).
    const wasteOptionsChanged = JSON.stringify(previousConfig.find((w) => w.id === 'waste')?.options ?? null)
      !== JSON.stringify(ses.widgetConfig.find((w) => w.id === 'waste')?.options ?? null);
    if (wasteOptionsChanged) ses.data.waste = undefined;
    if (ses.widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ses.ensureWasteSlice();
    await ses.reloadIfQueryChanged(previousQuery);
    ses.rebuildDashboard(ses.widgetConfig);

    const changed = !sameWidgetConfig(previousConfig, ses.widgetConfig) || previousGlance !== ses.glanceVisible;
    const onUndo = changed
      ? async () => {
          const queryBeforeUndo = dashboardQuery(ses.widgetConfig);
          const wasteOptionsBeforeUndo = JSON.stringify(ses.widgetConfig.find((w) => w.id === 'waste')?.options ?? null);
          try {
            ses.widgetConfig = previousConfig.map((w) => ({ ...w }));
            ses.glanceVisible = previousGlance;
            await savePreferences({ dashboard_widgets: ses.widgetConfig, dashboard_today_glance: ses.glanceVisible });
            ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
            ses.savedGlanceVisible = ses.glanceVisible;
            rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
            if (wasteOptionsBeforeUndo !== JSON.stringify(ses.widgetConfig.find((w) => w.id === 'waste')?.options ?? null)) ses.data.waste = undefined;
            if (ses.widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ses.ensureWasteSlice();
            await reloadAfterSave(() => ses.reloadIfQueryChanged(queryBeforeUndo));
          } catch {
            // #3599: a failed undo must not leave the screen showing the
            // pre-undo arrangement as if it were restored - the server still
            // has the state from the save this undo was reverting. savedWidgetConfig/
            // savedGlanceVisible were never touched above (the PUT above threw before
            // reaching them), so they still hold that actually-stored state.
            ses.widgetConfig = ses.savedWidgetConfig.map((w) => ({ ...w }));
            ses.glanceVisible = ses.savedGlanceVisible;
            showToast(t('common.errorGeneric'), 'danger');
          }
          ses.isCustomizing = false;
          ses.rebuildDashboard(ses.widgetConfig);
        }
      : null;
    showToast(t('dashboard.customizeSaved'), 'success', onUndo ? 6000 : 1500, onUndo);
  };

  ses.saveDashboardConfig = async function saveDashboardConfig() {
    try {
      await ses.persistWidgetConfig(ses.widgetConfig);
    } catch {
      showToast(t('common.errorGeneric'), 'danger');
    }
  };

  /* #3599: a failed GET /preferences at load time (start.ts phase2) left the page
   * drawing the factory default while quietly treating it as the stored
   * arrangement - "Save" from Customize then overwrote the household's real
   * arrangement with nothing to undo back to. Entering Customize must read the
   * preferences again first when the initial load never actually confirmed
   * them, and must refuse to open the editor if that read fails too. */
  ses.ensurePreferencesForCustomize = async function ensurePreferencesForCustomize() {
    if (!ses.preferencesLoadFailed) return true;
    try {
      const res = await api.get('/preferences');
      if (!res?.data) throw new Error('preferences_unreadable');
      ses.widgetConfig = childDefaultFor(
        normalizeDashboardConfigWithExtensions(res.data?.dashboard_widgets ?? buildDefaultWidgetConfig()),
        ses.user,
        res.data?.dashboard_follows_default !== false,
      );
      ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
      ses.glanceVisible = res.data?.dashboard_today_glance !== false;
      ses.savedGlanceVisible = ses.glanceVisible;
      ses.followsDefault = res.data?.dashboard_follows_default !== false;
      ses.preferencesLoadFailed = false;
      return true;
    } catch {
      showToast(t('common.errorGeneric'), 'danger');
      return false;
    }
  };

  ses.cancelDashboardConfig = function cancelDashboardConfig() {
    ses.glanceVisible = ses.savedGlanceVisible;
    if (ses.desktopWidgetConfig !== null) {
      // Telefon-Anpassen-Modus: Desktop-Config wiederherstellen.
      ses.widgetConfig = ses.desktopWidgetConfig.map((w) => ({ ...w }));
      ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
      ses.desktopWidgetConfig = null;
    } else {
      ses.widgetConfig = ses.savedWidgetConfig.map((w) => ({ ...w }));
    }
    ses.isCustomizing = false;
    ses.rebuildDashboard(ses.widgetConfig);
  };

  // Telefon-Arrangement zuruecksetzen auf "wie Desktop" (#2109).
  ses.resetPhoneConfig = async function resetPhoneConfig() {
    const confirmed = await (confirmModal as ConfirmModal)(t('dashboard.customizePhoneResetConfirm'), {
      confirmLabel: t('dashboard.customizePhoneReset'),
    });
    if (!confirmed) return;
    try {
      await savePreferences({ dashboard_widgets_phone: null, dashboard_today_glance: ses.glanceVisible });
    } catch {
      showToast(t('common.errorGeneric'), 'danger');
      return;
    }
    ses.phoneWidgetConfig = null;
    ses.savedPhoneWidgetConfig = null;
    ses.followsPhoneDefault = true;
    if (ses.desktopWidgetConfig !== null) {
      ses.widgetConfig = ses.desktopWidgetConfig.map((w) => ({ ...w }));
      ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
      ses.desktopWidgetConfig = null;
    }
    // Skelett-Vorhersage zurueck auf Desktop (#2109).
    if (onPhoneStage()) rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
    ses.isCustomizing = false;
    ses.focusAfterRebuild = ['#dashboard-customize-btn'];
    ses.rebuildDashboard(ses.widgetConfig);
    showToast(t('dashboard.customizePhoneResetDone'), 'success', 1500, null);
  };

  ses.requestCancelDashboardConfig = async function requestCancelDashboardConfig() {
    if (customizeHasChanges({ widgetConfig: ses.widgetConfig, savedWidgetConfig: ses.savedWidgetConfig, glanceVisible: ses.glanceVisible, savedGlanceVisible: ses.savedGlanceVisible })) {
      const confirmed = await ses.confirmDiscardCustomize();
      if (!confirmed || !ses.isCustomizing) return;
    }
    ses.focusAfterRebuild = ['#dashboard-customize-btn'];
    ses.cancelDashboardConfig();
  };

  installHouseholdDefault(ses);
}

/** The way back to the household default, and its publication (#827). */
function installHouseholdDefault(ses: OverviewSession): void {
  /* „ZURÜCKSETZEN" HATTE SEIT #585 ZWEI PLAUSIBLE BEDEUTUNGEN und lieferte eine
   * dritte (Critique 2026-08-16). Solange die Anordnung dem Haushalt gehörte,
   * war „auf Standard" eindeutig. Seit sie der Person gehört, kann der Satz auch
   * „zurück zu dem, was die Familie hatte" oder „zurück zu meinem letzten Stand"
   * heißen - und keine der beiden trifft zu.
   *
   * SEIT #827 IST ES DER RÜCKWEG ZUR VORGABE, und zwar durch LÖSCHEN des
   * eigenen Standes, nicht durch Hineinladen der Vorgabe in den Editor. Der
   * Unterschied zeigt sich erst später: ein hineingeladenes und gespeichertes
   * Layout friert die heutige Vorgabe auf dem Konto ein, und die nächste
   * Änderung des Admins erreicht mich nie wieder. Deshalb schreibt diese
   * Funktion `null` und wartet nicht auf „Speichern" - sie IST das Speichern. */
  ses.resetDashboardConfig = async function resetDashboardConfig() {
    const confirmed = await (confirmModal as ConfirmModal)(t('dashboard.customizeResetConfirm'), {
      confirmLabel: t('dashboard.customizeReset'),
      detail: t('dashboard.customizeResetDetail'),
    });
    if (!confirmed) return;
    const previousConfig = ses.savedWidgetConfig.map((w) => ({ ...w }));
    const previousGlance = ses.savedGlanceVisible;
    const previousQuery = dashboardQuery(ses.savedWidgetConfig);
    try {
      const res = await savePreferences({ dashboard_widgets: null, dashboard_today_glance: null });
      ses.widgetConfig = childDefaultFor(
        normalizeDashboardConfigWithExtensions(res.data?.dashboard_widgets ?? buildDefaultWidgetConfig()),
        ses.user,
        true,
      );
      ses.glanceVisible = res.data?.dashboard_today_glance !== false;
    } catch {
      showToast(t('common.errorGeneric'), 'danger');
      return;
    }
    ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
    ses.savedGlanceVisible = ses.glanceVisible;
    ses.followsDefault = true;
    rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
    ses.isCustomizing = false;
    if (ses.widgetConfig.some((w) => w.id === 'cycle' && w.visible)) await ses.ensureCycleSlice();
    if (ses.widgetConfig.some((w) => w.id === 'schedule' && w.visible)) await ses.ensureScheduleSlice();
    // Siehe die Notiz an derselben Zeile in persistWidgetConfig() - der Reset
    // kann eine eigene Typ-Auswahl verwerfen, und dashboardQuery() traegt sie
    // nicht mit.
    const wasteOptionsChanged = JSON.stringify(previousConfig.find((w) => w.id === 'waste')?.options ?? null)
      !== JSON.stringify(ses.widgetConfig.find((w) => w.id === 'waste')?.options ?? null);
    if (wasteOptionsChanged) ses.data.waste = undefined;
    if (ses.widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ses.ensureWasteSlice();
    // Die Vorgabe kann andere Filter tragen als mein geloeschter Stand (#814).
    await ses.reloadIfQueryChanged(previousQuery);
    ses.rebuildDashboard(ses.widgetConfig);
    // Ein Zurücksetzen ist so umkehrbar wie jedes andere Speichern (#821):
    // der vorherige eigene Stand wird zurückgeschrieben, nicht nachgebaut.
    showToast(t('dashboard.customizeResetDone'), 'success', 6000, async () => {
      // Der Stand, fuer den die aktuell angezeigten Daten geholt wurden.
      const queryBeforeUndo = dashboardQuery(ses.widgetConfig);
      const wasteOptionsBeforeUndo = JSON.stringify(ses.widgetConfig.find((w) => w.id === 'waste')?.options ?? null);
      try {
        ses.widgetConfig = previousConfig.map((w) => ({ ...w }));
        ses.glanceVisible = previousGlance;
        await savePreferences({ dashboard_widgets: ses.widgetConfig, dashboard_today_glance: ses.glanceVisible });
        ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
        ses.savedGlanceVisible = ses.glanceVisible;
        ses.followsDefault = false;
        rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
        if (wasteOptionsBeforeUndo !== JSON.stringify(ses.widgetConfig.find((w) => w.id === 'waste')?.options ?? null)) ses.data.waste = undefined;
        if (ses.widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ses.ensureWasteSlice();
        await reloadAfterSave(() => ses.reloadIfQueryChanged(queryBeforeUndo));
      } catch {
        // #3599: same as the undo in persistWidgetConfig() above - a failed
        // undo must fall back to the actually-stored state, not the optimistic
        // pre-undo one. savedWidgetConfig/savedGlanceVisible still hold the
        // reset's own result, since the failed PUT above never overwrote them.
        ses.widgetConfig = ses.savedWidgetConfig.map((w) => ({ ...w }));
        ses.glanceVisible = ses.savedGlanceVisible;
        showToast(t('common.errorGeneric'), 'danger');
      }
      ses.isCustomizing = false;
      ses.rebuildDashboard(ses.widgetConfig);
    });
  };

  /* DIE VORGABE DES HAUSHALTS (#827) entsteht dort, wo man eine Übersicht
   * ohnehin einrichtet - im Anpassen-Modus. Ein zweites Arrangier-Werkzeug in
   * den Einstellungen wäre eine zweite Fassung derselben Oberfläche, und die
   * beiden liefen auseinander.
   *
   * WER DER VORGABE FOLGT, HÄNGT SICH MIT DEM VERÖFFENTLICHEN NICHT AB: für ihn
   * wird nichts Persönliches geschrieben. Ein Admin, der die Vorgabe setzt und
   * damit stillschweigend einen eigenen Stand bekäme, verlöre jede spätere
   * Änderung eines zweiten Admins - und würde es nicht merken. */
  ses.publishHouseholdDefault = async function publishHouseholdDefault() {
    const confirmed = await (confirmModal as ConfirmModal)(t('dashboard.customizeSetDefaultConfirm'), {
      confirmLabel: t('dashboard.customizeSetDefault'),
      detail: t('dashboard.customizeSetDefaultDetail'),
    });
    if (!confirmed) return;
    const previousQuery = dashboardQuery(ses.savedWidgetConfig);
    const payload: { dashboard_widgets_default: WidgetConfig[]; dashboard_today_glance_default: boolean; dashboard_widgets?: WidgetConfig[]; dashboard_today_glance?: boolean } = {
      dashboard_widgets_default: ses.widgetConfig,
      dashboard_today_glance_default: ses.glanceVisible,
    };
    if (!ses.followsDefault) {
      payload.dashboard_widgets = ses.widgetConfig;
      payload.dashboard_today_glance = ses.glanceVisible;
    }
    try {
      await savePreferences(payload);
    } catch {
      showToast(t('common.errorGeneric'), 'danger');
      return;
    }
    ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
    ses.savedGlanceVisible = ses.glanceVisible;
    rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
    ses.isCustomizing = false;
    // Wie beim Speichern: haben sich mit den Optionen die Parameter der Abfrage
    // geaendert, steht noch die alte Antwort da. Ohne den Abruf zeigte die
    // Kachel nach „Als Vorgabe fuer alle" weiter fuenf Termine, obwohl gerade
    // zwoelf veroeffentlicht wurden (#1680) - und „nur meine" weiter alle.
    await ses.reloadIfQueryChanged(previousQuery);
    ses.rebuildDashboard(ses.widgetConfig);
    showToast(t('dashboard.customizeSetDefaultDone'), 'success');
  };
}
