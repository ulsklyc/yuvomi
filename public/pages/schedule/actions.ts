/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { todayKey, addLocalDays } from '/shared/date.js';
import { confirmModal, refocusAfterRender } from '/components/modal.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { saveOverviewViewMode, scheduleMod, scheduleHooks } from './state.ts';
import { readOnly, canEditType, userName } from './access.ts';
import { deleteUnlessGone, scheduleErrorMessage, reportScheduleError } from './errors.ts';
import { PRESET_TEMPLATES, presetAlreadyThere, presetShortCode, shiftPresetLabel, pickShiftIcon } from './presets.ts';
import { overrideGroups, extraGroups } from './views/occurrences.ts';
import { setStatisticsRange } from './views/statistics.ts';
import { findScheduleEntry, openScheduleEntryDetailModal } from './entry-detail.ts';
import { openOverviewPeople } from './views/overview.ts';
import { openCustomFieldModal } from './dialogs/custom-field.ts';
import { openShiftTypeEditModal } from './dialogs/shift-type.ts';
import { openPatternEditModal } from './dialogs/pattern.ts';
import { openScheduleCreateModal } from './dialogs/create.ts';
import { openOverrideEditModal, openExtraGroupEditModal } from './dialogs/occurrence-edit.ts';
import { navigateToView, activateView } from './views/shell.ts';

// Jede `data-action` dieser Seite, die NICHT schreibt (reine Navigation/
// Ansicht). Eine Positivliste, damit eine spaeter ergaenzte Schreib-Aktion
// standardmaessig gesperrt ist statt standardmaessig offen - die
// Markup-Unterdrueckung (readOnly()-Abfragen in den render*-Funktionen) ist die
// erste Verteidigungslinie, dieser Wachposten in action() die zweite (ein
// veralteter oder per Devtools wiederbelebter Knopf findet denselben Riegel).
// Selbes Muster wie READ_SAFE_ACTIONS in public/pages/waste.js.
const READ_SAFE_ACTIONS = new Set([
  'print-statistics', 'statistics-range', 'overview-week', 'overview-view-mode',
  'overview-people', 'overview-open-day',
  'retry-statistics', 'retry-overview',
  // S-17: nur ein Lesevorgang (openScheduleEntryDetailModal ruft nie eine
  // schreibende API) - auch ein Nur-lesen-Mitglied darf einen Eintrag ansehen.
  'view-schedule-entry',
  // Reine Navigation zum Schichtarten-Tab (Leerzustand der Planung).
  'go-to-shift-types',
  // Oeffnet den Plan-Dialog; ohne Schreibrecht ist er eine Leseansicht ohne
  // Speichern (openPatternEditModal()), und savePatternEdit() prueft selbst.
  'edit-pattern',
]);

export async function action(event: { currentTarget: HTMLElement }) {
  const button = event.currentTarget;
  if (readOnly() && !READ_SAFE_ACTIONS.has(button.dataset.action as string)) return;
  try {
    if (button.dataset.action === 'open-create') {
      openScheduleCreateModal(button.dataset.view || scheduleMod.activeView);
      return;
    }
    if (button.dataset.action === 'go-to-shift-types') {
      navigateToView('shifts');
      return;
    }
    if (button.dataset.action === 'view-schedule-entry') {
      const entry = findScheduleEntry(button.dataset.scheduleKey as string);
      if (entry) openScheduleEntryDetailModal(entry);
      return;
    }
    // `button.disabled` statt eines `state.types.length`-Torwaechters: der
    // alte Wachposten blockierte JEDE weitere Vorlage, sobald irgendein Typ
    // existierte - richtig, solange es nur eine Vorlage gab, falsch, sobald
    // ein Haushalt z.B. "Arbeit" fuer ein Mitglied und spaeter "Schule" fuer
    // ein anderes braucht. Ein bereits vorhandener Kurzcode wird stattdessen
    // je Preset uebersprungen, nicht der ganze Lauf verweigert - ein zweiter
    // Klick auf dieselbe Vorlage legt so nichts doppelt an. `finally` statt
    // nur dem Erfolgspfad: schlaegt ein Preset mitten in der Schleife fehl
    // (Netzwerk, doppelter Kurzcode einer eigenen Anlage), sollen die bereits
    // angelegten trotzdem sichtbar werden.
    if (button.dataset.action === 'quick-start-shifts') {
      (button as HTMLButtonElement).disabled = true;
      const template = PRESET_TEMPLATES[button.dataset.template as keyof typeof PRESET_TEMPLATES] ?? [];
      const existing = [...scheduleMod.state.types];
      let createdCount = 0;
      try {
        for (const preset of template) {
          // Schon da: presetAlreadyThere() - Code, Name oder Symbol und Farbe.
          if (presetAlreadyThere(preset, existing)) continue;
          const code = presetShortCode(preset);
          await api.post('/schedule/shift-types', {
            name: shiftPresetLabel(preset.key),
            short_code: code,
            start_time: preset.startTime,
            end_time: preset.endTime,
            color: preset.color,
            icon: preset.icon,
          });
          createdCount += 1;
        }
      } finally {
        await reloadAfterSave(() => scheduleHooks.reloadAfterWrite!());
        scheduleHooks.renderPage!();
      }
      // Zaehlend statt "Gespeichert." fuer beide Faelle (S-11): ein erneuter
      // Klick auf dieselbe Vorlage legt nichts mehr an (siehe Kommentar oben,
      // presetAlreadyThere() ueberspringt jede schon vorhandene Vorlage) - das war
      // vorher nicht vom Erfolgsfall zu unterscheiden.
      window.yuvomi?.showToast(
        createdCount > 0 ? t('schedule.quickStartCreated', { count: createdCount }) : t('schedule.quickStartNothingNew'),
        'success'
      );
      return;
    }
    if (button.dataset.action === 'pick-shift-icon') {
      await pickShiftIcon(button);
      return;
    }
    if (button.dataset.action === 'print-statistics') {
      window.print();
      return;
    }
    if (button.dataset.action === 'statistics-range') {
      // Zaehler und Zuruecksetzen stehen in setStatisticsRange() (Review zu #1099).
      setStatisticsRange(button.dataset.range as string);
      return;
    }
    // Wiederholen-CTA des Fehlerzustands (renderStatistics()/renderOverview()) -
    // laeuft ueber activateView(), denselben Weg wie ein Tab-Wechsel, damit
    // Ladezustand, Generationszaehler und Fehler-Rueckstellung an genau einer
    // Stelle bleiben statt hier verdoppelt zu werden.
    if (button.dataset.action === 'retry-statistics') {
      await activateView('statistics');
      return;
    }
    if (button.dataset.action === 'retry-overview') {
      await activateView('overview');
      return;
    }
    if (button.dataset.action === 'overview-week') {
      const step = scheduleMod.overview.viewMode === 'day' ? 1 : 7;
      const days = button.dataset.direction === 'prev' ? -step : button.dataset.direction === 'next' ? step : null;
      // Richtung des Schritts; "Heute" kommt von dort, wo heute liegt
      // (Tagesschluessel vergleichen sich als Text).
      const today = todayKey();
      const towards = days ? Math.sign(days) : (today === scheduleMod.overview.weekCursor ? 0 : (today < scheduleMod.overview.weekCursor ? -1 : 1));
      scheduleMod.overview = { ...scheduleMod.overview, weekCursor: days ? addLocalDays(scheduleMod.overview.weekCursor, days) : today };
      if (!days) scheduleMod.overviewAlignPending = true;
      // Der Stepper entsteht mit dem Neuaufbau neu: wer per Tastatur blaettert
      // (Pfeile oder Enter), behaelt den Fokus auf demselben Pfeil, statt auf
      // <body> zu fallen (Critique R21, Persona Alex).
      // Gefragt wird der FOKUSSIERTE Teil, nicht der ausgeloeste: die
      // Pfeiltasten (wirePeriodArrowKeys) loesen den anderen Pfeil aus, waehrend
      // der Fokus bleibt, wo er war - mit dem Ausloeser verglichen fiel er nach
      // Links auf "weiter" auf <body> (gemessen R24 S7b).
      const focused = document.activeElement?.closest?.('[data-action="overview-week"]') as HTMLElement | null | undefined;
      const keepFocus = focused && focused.dataset.direction !== 'today' ? focused.dataset.direction : null;
      await activateView('overview', { step: towards });
      if (keepFocus) scheduleMod.root?.querySelector<HTMLElement>(`[data-action="overview-week"][data-direction="${keepFocus}"]`)?.focus();
      return;
    }
    if (button.dataset.action === 'overview-people') {
      openOverviewPeople();
      return;
    }
    if (button.dataset.action === 'overview-open-day') {
      scheduleMod.overview = { ...scheduleMod.overview, viewMode: 'day', weekCursor: button.dataset.date as string };
      saveOverviewViewMode(scheduleMod.overview.viewMode);
      scheduleHooks.renderPage!();
      scheduleMod.root?.querySelector<HTMLElement>('[data-action="overview-view-mode"][data-mode="day"]')?.focus();
      return;
    }
    if (button.dataset.action === 'overview-view-mode') {
      // Das Segment entsteht im Kopf neu: der Fokus geht auf den neuen Knopf,
      // statt auf <body> zu fallen (R24 S7b).
      const hadFocus = document.activeElement === button;
      scheduleMod.overview = { ...scheduleMod.overview, viewMode: button.dataset.mode as string };
      saveOverviewViewMode(scheduleMod.overview.viewMode);
      scheduleHooks.renderPage!();
      if (hadFocus) scheduleMod.root?.querySelector<HTMLElement>(`[data-action="overview-view-mode"][data-mode="${scheduleMod.overview.viewMode}"]`)?.focus();
      return;
    }
    if (button.dataset.action === 'edit-shift-type') {
      const type = scheduleMod.state.types.find((item) => Number(item.id) === Number(button.dataset.id));
      if (type && canEditType(type)) openShiftTypeEditModal(type);
      return;
    }
    if (button.dataset.action === 'edit-pattern') {
      const pattern = scheduleMod.state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
      if (pattern) openPatternEditModal(pattern);
      return;
    }
    if (button.dataset.action === 'edit-override') {
      const group = overrideGroups().find((item) => item.from === button.dataset.from && Number(item.user_id) === Number(button.dataset.userId));
      if (group) openOverrideEditModal(group);
      return;
    }
    // Ob auf diesem Weg eine Rueckfrage geschlossen wurde. Das gemeinsame
    // `renderPage()` am Ende erreichen auch Zweige ohne Dialog - dort griffe
    // `refocusAfterRender()` auf den Merker eines frueheren zurueck (#1083).
    let gefragt = false;
    // Bisher die einzige Loeschung im Modul ohne Rueckfrage (S-01) - Muster,
    // Override-Bereich, Extra-Bereich und Eigenes Feld fragen alle schon nach,
    // ein Schichttyp verschwand mit einem Klick, ohne Undo. Derselbe
    // confirmModal-Aufbau wie 'delete-pattern' direkt unten.
    if (button.dataset.action === 'delete-shift') {
      const type = scheduleMod.state.types.find((item) => Number(item.id) === Number(button.dataset.id));
      const confirmed = await confirmModal(
        t('schedule.deleteShiftTypeTitle'),
        { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteShiftTypeDetail', { name: type?.name ?? '' }) },
      );
      if (!confirmed) return;
      gefragt = true;
      await deleteUnlessGone(`/schedule/shift-types/${button.dataset.id}`, 'schedule_shift_type_not_found');
    }
    if (button.dataset.action === 'open-create-custom-field') {
      openCustomFieldModal();
      return;
    }
    if (button.dataset.action === 'edit-custom-field') {
      const field = scheduleMod.state.customFields.find((item) => Number(item.id) === Number(button.dataset.id));
      if (field) openCustomFieldModal(field);
      return;
    }
    // Kaskadiert serverseitig ueber Zuordnung UND Werte (ON DELETE CASCADE,
    // Migration 189) - anders als ein Schichttyp (409, solange er noch
    // referenziert ist) ist das Loeschen eines Feldes eine bewusst
    // bestaetigte Aktion, deshalb die Rueckfrage hier statt eines
    // Server-Schutzes.
    if (button.dataset.action === 'delete-custom-field') {
      const field = scheduleMod.state.customFields.find((item) => Number(item.id) === Number(button.dataset.id));
      const affected = scheduleMod.state.types.filter((type) => (type.fields ?? []).some((f) => Number(f.id) === Number(button.dataset.id))).length;
      const confirmed = await confirmModal(
        t('schedule.deleteCustomFieldTitle', { name: field?.name ?? '' }),
        { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteCustomFieldDetail', { count: affected }) },
      );
      if (!confirmed) return;
      gefragt = true;
      await deleteUnlessGone(`/schedule/custom-fields/${button.dataset.id}`, 'schedule_custom_field_not_found');
    }
    // Ein Muster loeschen nimmt seine Zyklustage mit (ON DELETE CASCADE): eine
    // Achttage-Rotation ist mit einem Fingertipp weg, und es gibt keinen Weg
    // zurueck. Deshalb fragt genau DIESE Loeschung nach und nennt dabei, was
    // dranhaengt - die anderen beiden sind je eine Zeile und ohne Nachfrage.
    if (button.dataset.action === 'delete-pattern') {
      const pattern = scheduleMod.state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
      const confirmed = await confirmModal(
        t('schedule.deletePatternTitle', { name: pattern?.name ?? '' }),
        {
          danger: true,
          confirmLabel: t('schedule.delete'),
          detail: t('schedule.deletePatternDetail', { count: pattern?.cycle_length ?? 0 }),
        },
      );
      if (!confirmed) return;
      gefragt = true;
      await deleteUnlessGone(`/schedule/patterns/${button.dataset.id}`, 'schedule_pattern_not_found');
    }
    // Ein Bereich kann viele Tage tragen, darum fragt das Loeschen hier nach,
    // anders als ein Einzeltag frueher (der jetzt selbst eine Gruppe der
    // Groesse 1 ist und denselben Weg nimmt - eine Rueckfrage fuer einen Tag
    // ist kein Verlust, eine fehlende fuer vierzehn waere einer).
    if (button.dataset.action === 'delete-override-range') {
      const { from, to, userId } = button.dataset as { from: string; to: string; userId: string };
      const confirmed = await confirmModal(
        t('schedule.deleteOverrideRangeTitle'),
        { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteOverrideRangeDetail', { from: dateText(from), to: dateText(to), user: userName(userId) }) },
      );
      if (!confirmed) return;
      gefragt = true;
      await api.delete(`/schedule/overrides?user_id=${userId}&from=${from}&to=${to}`);
    }
    if (button.dataset.action === 'open-create-extra') {
      openScheduleCreateModal('patterns', { mode: 'add' });
      return;
    }
    if (button.dataset.action === 'open-create-override') {
      openScheduleCreateModal('patterns', { mode: 'replace' });
      return;
    }
    if (button.dataset.action === 'edit-extra-range') {
      const group = extraGroups().find((item) => item.ids.join(',') === button.dataset.ids);
      if (group) openExtraGroupEditModal(group);
      return;
    }
    // Dieselbe Begruendung wie 'delete-override-range': ein Bereich kann viele
    // Tage tragen, darum fragt das Loeschen hier nach - ein Extra-Tag ist
    // seitdem selbst nur eine Gruppe der Groesse 1 und nimmt denselben Weg.
    if (button.dataset.action === 'delete-extra-range') {
      const { from, to, userId } = button.dataset as { from: string; to: string; userId: string };
      const confirmed = await confirmModal(
        t('schedule.deleteOverrideRangeTitle'),
        { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteOverrideRangeDetail', { from: dateText(from), to: dateText(to), user: userName(userId) }) },
      );
      if (!confirmed) return;
      gefragt = true;
      try {
        for (const id of button.dataset.ids!.split(',')) {
          await deleteUnlessGone(`/schedule/extras/${id}`, 'schedule_extra_shift_not_found');
        }
      } catch (error) {
        // Extras haben kein Range-Delete-Endpoint - die Schleife loescht Zeile
        // fuer Zeile, und ein Fehlschlag in der Mitte hat bereits einige davon
        // entfernt, bevor der Fehler auftrat. Ohne Neuladen bliebe die alte
        // (jetzt falsche) Liste stehen und taeuschte vor, nichts sei passiert.
        await scheduleHooks.reloadAfterWrite!();
        scheduleHooks.renderPage!();
        refocusAfterRender();
        window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');
        return;
      }
    }
    await reloadAfterSave(() => scheduleHooks.reloadAfterWrite!());
    scheduleHooks.renderPage!();
    if (gefragt) refocusAfterRender();
    window.yuvomi?.showToast(button.dataset.action!.startsWith('delete') ? t('schedule.deleted') : t('schedule.saved'), 'success');
  } catch (error) {
    await reportScheduleError(error);
  }
}
