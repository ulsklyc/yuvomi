/** Saving, cancelling and resetting the layout of the overview, and the household default. */
import type { ConfirmModal, OverviewSession } from './types.ts';
import type { WidgetConfig } from '../widgets.ts';
import { dashboardQuery, sameWidgetConfig } from '/utils/dashboard-widgets.ts';
import { api } from '/api.js';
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

/** The way back is built from the remembered preferences. After a save they have to be
 * the arrangement that was just stored, or leaving and returning within a minute draws
 * the one from before the save (#3701). */
function keepRememberedArrangement(ses: OverviewSession): void {
  const phone = ses.savedPhoneWidgetConfig;
  // weatherPrefs carries the whole preferences answer, not only the weather fields.
  ses.weatherPrefs = {
    ...(ses.weatherPrefs ?? {}),
    dashboard_widgets: ses.savedWidgetConfig.map((w) => ({ ...w })),
    dashboard_today_glance: ses.savedGlanceVisible,
    dashboard_follows_default: ses.followsDefault,
    dashboard_widgets_phone: phone ? phone.map(({ id, visible, order }) => ({ id, visible, order })) : null,
    dashboard_follows_phone_default: ses.followsPhoneDefault,
  } as OverviewSession['weatherPrefs'];
  ses.rememberOverview();
}

/** Reads the arrangement a page could not read, and loads what it needs. False: nothing was read. */
async function readArrangement(ses: OverviewSession): Promise<boolean> {
  const previousQuery = dashboardQuery(ses.widgetConfig);
  let prefs;
  try {
    const res = await api.get('/preferences');
    if (!res?.offlineSnapshot) prefs = res?.data;
  } catch { /* unten gesagt */ }
  if (ses.signal.aborted) return false;
  if (!prefs) {
    showToast(t('common.errorGeneric'), 'danger');
    return false;
  }
  ses.takeArrangement(prefs);
  ses.weatherPrefs = prefs;
  const shown = new Set([...ses.widgetConfig, ...(ses.phoneWidgetConfig ?? [])].filter((w) => w.visible).map((w) => w.id));
  if (shown.has('cycle')) await ses.ensureCycleSlice();
  if (shown.has('schedule')) await ses.ensureScheduleSlice();
  if (shown.has('waste')) await ses.ensureWasteSlice();
  await ses.reloadIfQueryChanged(previousQuery);
  // Erst jetzt: ein Druck waehrend des Nachladens ginge sonst sofort ins Anpassen,
  // das auf dem Telefon `widgetConfig` austauscht - und die Abfrage damit.
  ses.arrangementUnknown = false;
  return !ses.signal.aborted;
}

export function installConfig(ses: OverviewSession): void {

  // Ein Rueckgaengig, das nicht ankam, hat nichts geaendert: es gilt, was gespeichert ist (#3599).
  ses.showSavedArrangement = () => {
    ses.widgetConfig = ses.savedWidgetConfig.map((w) => ({ ...w }));
    ses.glanceVisible = ses.savedGlanceVisible;
  };

  // Vor dem Anpassen: blieb die Anordnung beim Laden aus, wird sie jetzt gelesen. Ohne
  // Antwort kein Anpassen - Speichern schriebe die Vorgabe ueber die eigene (#3599).
  // EIN Lesen fuer alle Druecke: ein zweiter wartet auf dasselbe und sagt einen
  // Fehler nicht noch einmal. Danach ist es frei, der naechste Druck liest neu.
  let reading: Promise<boolean> | null = null;
  ses.knowArrangement = async function knowArrangement() {
    if (!ses.arrangementUnknown) return true;
    reading ??= readArrangement(ses).finally(() => { reading = null; });
    return reading;
  };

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
      ses.savedGlanceVisible = ses.glanceVisible;
      // The phone save writes dashboard_today_glance, and a stored glance means
      // the account no longer follows the household default.
      ses.followsDefault = false;
      ses.widgetConfig = ses.desktopWidgetConfig.map((w) => ({ ...w }));
      ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
      ses.desktopWidgetConfig = null;
      ses.isCustomizing = false;
      keepRememberedArrangement(ses);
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
    keepRememberedArrangement(ses);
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
    // The memo was written before the reload replaced ses.data. Remember again
    // so the way back draws the results of the filter that was just saved.
    ses.rememberOverview();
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
            keepRememberedArrangement(ses);
            rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
            if (wasteOptionsBeforeUndo !== JSON.stringify(ses.widgetConfig.find((w) => w.id === 'waste')?.options ?? null)) ses.data.waste = undefined;
            if (ses.widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ses.ensureWasteSlice();
            await reloadAfterSave(() => ses.reloadIfQueryChanged(queryBeforeUndo));
            ses.rememberOverview();
          } catch {
            ses.showSavedArrangement();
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
    ses.savedGlanceVisible = ses.glanceVisible;
    // The phone reset writes dashboard_today_glance, same as a phone save.
    ses.followsDefault = false;
    if (ses.desktopWidgetConfig !== null) {
      ses.widgetConfig = ses.desktopWidgetConfig.map((w) => ({ ...w }));
      ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
      ses.desktopWidgetConfig = null;
    }
    keepRememberedArrangement(ses);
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
    keepRememberedArrangement(ses);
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
    ses.rememberOverview();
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
        keepRememberedArrangement(ses);
        rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
        if (wasteOptionsBeforeUndo !== JSON.stringify(ses.widgetConfig.find((w) => w.id === 'waste')?.options ?? null)) ses.data.waste = undefined;
        if (ses.widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ses.ensureWasteSlice();
        await reloadAfterSave(() => ses.reloadIfQueryChanged(queryBeforeUndo));
        ses.rememberOverview();
      } catch {
        ses.showSavedArrangement();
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
    keepRememberedArrangement(ses);
    rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
    ses.isCustomizing = false;
    // Wie beim Speichern: haben sich mit den Optionen die Parameter der Abfrage
    // geaendert, steht noch die alte Antwort da. Ohne den Abruf zeigte die
    // Kachel nach „Als Vorgabe fuer alle" weiter fuenf Termine, obwohl gerade
    // zwoelf veroeffentlicht wurden (#1680) - und „nur meine" weiter alle.
    await ses.reloadIfQueryChanged(previousQuery);
    ses.rememberOverview();
    ses.rebuildDashboard(ses.widgetConfig);
    showToast(t('dashboard.customizeSetDefaultDone'), 'success');
  };
}
