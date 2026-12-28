/**
 * Part of the calendar sheet (modules-calendar.ts): the holidays - place, layers, colours, fetching.
 *
 * The country, its regions and their groups come from the server one after the other; what is stored
 * stays valid until the source has answered (holiday-place.ts).
 */
import { html } from 'lit-html';
import { api } from '/api.js';
import { getLocale, t } from '/i18n.js';
import { dateTimeText } from '/utils/date-format.ts';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { colorPickerHtml, setColorPickerValue, wireColorPicker } from '/utils/color-picker.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { USER_COLORS } from '/utils/color.ts';
import { openModal } from '/components/modal/index.ts';
import { bindInstantSwitch, settingRowTemplate, settingSwitchRowTemplate } from '/settings/components.ts';
import { savePreferences, type HolidayExtraRegion, type Preferences } from '/settings/preferences-cache.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import {
  MAX_HOLIDAY_EXTRA_REGIONS,
  applyHolidaySubdivisionSelection,
  countrySchoolHolidaysAvailable,
  ensureHolidayLayerSelection,
  groupLookupAfterSubdivisions,
  hasHolidayRegion,
  holidayPlaceNeedsSync,
  holidayRegionLabel,
  isHolidayCountryResolved,
  isHolidayValueResolved,
  localizeHolidayCountries,
  pickNextHolidayRegionColor,
  resolveHolidayGroup,
  resolveHolidayLocation,
  runHolidayDiscovery,
  schoolHolidaysNeedRegion,
  shouldApplySubdivisionResponse,
  sortHolidayEntries,
  type HolidayEntry,
} from './holiday-place.ts';

type HolidayDiscoveryState = {
  countryReady: boolean;
  subdivisionReady: boolean;
  persistedCountry: string | null;
  persistedSubdivision: string | null;
  persistedGroup: string | null;
  groupReady: boolean;
};
type HolidayRequestState = { latestRequestId: number };
type HiddenElement = Pick<HTMLElement, 'hidden'>;
type SwitchControl = { checked: boolean; disabled: boolean };

function formatSyncTime(value: string | null | undefined): string {
  if (!value) return t('settings.holidayNeverSynced');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t('settings.holidayNeverSynced');
  return t('settings.holidayLastSync', {
    date: dateTimeText(date),
  });
}

/** Die Optionen einer Auswahl: "keine" (leer) voran, dann die Eintraege. */
function fillSelect(select: HTMLSelectElement, none: string, entries: HolidayEntry[] = [], selectedCode = '') {
  draw(select, html`<option value="">${none}</option>${entries.map((entry) => (
    html`<option value="${entry.isoCode}" ?selected=${entry.isoCode === selectedCode}>${entry.name}</option>`
  ))}`);
}

const placeSelect = ({ id, none }: { id: string; none: string }): Markup => html`<select class="form-input" id="${id}" disabled>
                <option value="">${none}</option>
              </select>`;

/** Die Farbe einer Ebene: die Zeile unter ihrem Schalter, sichtbar, solange die Ebene an ist. */
const colorRow = ({ id, label, value, shown }: { id: string; label: string; value: unknown; shown: boolean }): Markup => settingRowTemplate({
  label, labelId: `${id}-label`, stacked: true,
  id: `${id}-group`, hidden: !shown,
  control: foreign(colorPickerHtml({ id, value: value as string, labelledBy: `${id}-label` })),
});

export function holidaysSection(preferences: Preferences): Markup {
  return html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.sectionHolidays')}</h2>
      <div class="settings-card">
        <h3 class="settings-card__title">${t('settings.holidayTitle')}</h3>
        <p class="settings-card-description">${t('settings.holidayDescription')}</p>

        <form class="settings-form settings-form--compact" id="holidays-form" novalidate autocomplete="off">
          <!-- EIN FORMULAR-DIALEKT (R19, Einstellungen B7): Land, Region,
               Gruppe, die beiden Schalter und ihre Farben als Zeilen der
               Gruppe statt Auswahlen unter ihren Etiketten. -->
          <div class="row-carrier settings-group">
            ${settingRowTemplate({
              label: t('settings.holidayCountryLabel'), labelFor: 'holiday-country',
              control: placeSelect({ id: 'holiday-country', none: t('settings.holidayCountryPlaceholder') }),
              extra: html`<p class="form-hint" id="holiday-au-observance-hint" hidden>${t('settings.holidayAustraliaObservanceHint')}</p>`,
            })}
            ${settingRowTemplate({
              label: t('settings.holidaySubdivisionLabel'), labelFor: 'holiday-subdivision',
              control: placeSelect({ id: 'holiday-subdivision', none: t('settings.holidaySubdivisionNone') }),
            })}
            ${settingRowTemplate({
              label: t('settings.holidayGroupLabel'), labelFor: 'holiday-group',
              description: t('settings.holidayGroupHint'),
              id: 'holiday-group-group', hidden: true,
              control: placeSelect({ id: 'holiday-group', none: t('settings.holidayGroupNone') }),
            })}
            ${settingSwitchRowTemplate({
              label: t('settings.holidayPublicLabel'),
              checked: !!preferences.holiday_show_public,
              attrs: { id: 'holiday-show-public', 'data-instant-save': true },
            })}
            ${colorRow({
              id: 'holiday-public-color', label: t('settings.holidayPublicColor'),
              value: preferences.holiday_public_color, shown: !!preferences.holiday_show_public,
            })}
            ${settingSwitchRowTemplate({
              label: t('settings.holidaySchoolLabel'),
              checked: !!preferences.holiday_show_school,
              attrs: { id: 'holiday-show-school', 'data-instant-save': true },
              extra: html`<p class="form-hint" id="holiday-school-unavailable-hint" hidden>${t('settings.holidaySchoolUnavailable')}</p><p class="form-hint" id="holiday-school-region-hint" hidden>${t('settings.holidaySchoolRegionHint')}</p>`,
            })}
            ${colorRow({
              id: 'holiday-school-color', label: t('settings.holidaySchoolColor'),
              value: preferences.holiday_school_color, shown: !!preferences.holiday_show_school,
            })}
          </div>
          <div id="holidays-form-error" class="form-error" role="alert" hidden></div>
          <div class="settings-form-actions">
            <button type="submit" class="btn btn--primary">${t('settings.holidaySaveBtn')}</button>
          </div>
        </form>

        <div class="settings-sync-info">
          <span class="form-label" id="holiday-last-sync-label">
            ${formatSyncTime(preferences.holiday_last_sync)}
          </span>
          <button type="button" class="btn btn--secondary btn--sm" id="holiday-sync-btn">
            <i data-lucide="refresh-cw" aria-hidden="true"></i>
            ${t('settings.holidaySyncBtn')}
          </button>
        </div>
      </div>

      <div class="settings-card" id="holiday-extra-card">
        <h3 class="settings-card__title">${t('settings.holidayExtraTitle')}</h3>
        <p class="settings-card-description">${t('settings.holidayExtraDescription')}</p>
        <div id="holiday-extra-list"></div>
        <p class="form-hint" id="holiday-extra-hint" hidden></p>
        <div class="settings-form-actions">
          <button type="button" class="btn btn--secondary btn--sm" id="holiday-extra-add-btn" disabled>
            <i data-lucide="plus" aria-hidden="true"></i>
            ${t('settings.holidayExtraAddBtn')}
          </button>
        </div>
      </div>
    </section>`;
}

/**
 * #965: fuer ein Land ohne Schulferien-Quelle bleibt der Schalter ehrlich
 * ausgegraut statt eine Ebene anzubieten, die beim Sync nur leer bliebe.
 * Serverseitig bleibt der Sync selbst permissiv (ein gespeichertes
 * holiday_show_school=1 synchronisiert fuer so ein Land einfach nichts) -
 * diese Sperre ist reine UI-Ehrlichkeit, keine Validierung.
 *
 * DER HAKEN WIRD GEMERKT, NICHT NUR GELOESCHT (Review-Fund zu #965). Ein
 * gesperrter Schalter steht nicht im Speichern-Pfad (holidayPreferenceData):
 * gespeichert bleibt, was zuletzt gewaehlt war, und der Haken sagt nach dem
 * Entsperren dasselbe wie der Server. Ihn nur zu loeschen hatte die
 * Falle: ein Haushalt mit eingeschalteten Schulferien, der im Dropdown kurz
 * zu den USA und wieder zurueck blaettert, verlor die Ebene beim naechsten
 * Speichern, ohne den Schalter je beruehrt zu haben. Also: beim Sperren den
 * Stand merken und den Haken loeschen, beim Entsperren wiederherstellen -
 * ein bewusster Klick des Nutzers passiert nur im entsperrten Zustand und
 * bleibt damit unangetastet.
 *
 * The switch counts for every configured region (#3786): it stays usable as
 * long as one of them has school holidays. The hint speaks of the primary
 * country and stays with it.
 */
export function createSchoolAvailabilityUpdater({
  showSchool,
  schoolColorGroup,
  schoolUnavailableHint,
}: {
  showSchool: SwitchControl;
  schoolColorGroup: HiddenElement;
  schoolUnavailableHint: HiddenElement;
}) {
  let gemerkt: boolean | null = null;
  return (countries: HolidayEntry[], countryCode: string, extraCountries: string[] = []) => {
    const primaryAvailable = countrySchoolHolidaysAvailable(countries, countryCode);
    const available = primaryAvailable
      || extraCountries.some((code) => countrySchoolHolidaysAvailable(countries, code));
    showSchool.disabled = !available;
    schoolUnavailableHint.hidden = primaryAvailable;
    if (!available) {
      if (gemerkt === null) gemerkt = showSchool.checked;
      showSchool.checked = false;
      schoolColorGroup.hidden = true;
    } else if (gemerkt !== null) {
      showSchool.checked = gemerkt;
      schoolColorGroup.hidden = !gemerkt;
      gemerkt = null;
    }
    return available;
  };
}

export async function loadSubdivisions(
  select: HTMLSelectElement,
  countrySelect: { value: unknown },
  countryCode: string | string[] | null | undefined,
  selectedCode: string,
  requestState: HolidayRequestState,
) {
  const requestId = ++requestState.latestRequestId;
  const none = t('settings.holidaySubdivisionNone');
  fillSelect(select, none);
  select.disabled = true;
  if (!countryCode) return { selectedResolved: true };

  try {
    // `lang` ist die UI-Sprache: die Regionsnamen kommen vom Server, Intl kennt
    // sie nicht (#1723). Der Pfad bleibt als Literal am Aufruf stehen, damit
    // test:frontend-audit den Endpunkt dieses Blatts weiter sieht.
    const response = await api.get(`/preferences/holidays/subdivisions/${countryCode}?lang=${encodeURIComponent(getLocale())}`);
    if (!shouldApplySubdivisionResponse({
      requestId,
      latestRequestId: requestState.latestRequestId,
      requestedCountry: countryCode,
      currentCountry: countrySelect.value,
    })) {
      return null;
    }

    const subdivisions = Array.isArray(response?.data) ? response.data : [];
    fillSelect(select, none, sortHolidayEntries(subdivisions), selectedCode);
    select.disabled = subdivisions.length === 0;
    return {
      selectedResolved: isHolidayValueResolved(subdivisions, selectedCode),
    };
  } catch (error) {
    if (shouldApplySubdivisionResponse({
      requestId,
      latestRequestId: requestState.latestRequestId,
      requestedCountry: countryCode,
      currentCountry: countrySelect.value,
    })) {
      throw error;
    }
    return null;
  }
}

/**
 * Leert und verbirgt den Gruppen-Picker und ueberholt jede noch laufende
 * Gruppensuche. Beim Landwechsel SOFORT, nicht erst nach der Regionssuche:
 * sonst stuende waehrend einer langsamen Anfrage die Gruppe des alten Landes
 * sichtbar und gueltig neben dem neuen Land (Review zu PR #1186).
 * @returns {number} die neue Anfrage-Nummer
 */
function clearGroupPicker(select: HTMLSelectElement, groupContainer: HiddenElement, requestState: HolidayRequestState) {
  const requestId = ++requestState.latestRequestId;
  fillSelect(select, t('settings.holidayGroupNone'));
  select.disabled = true;
  groupContainer.hidden = true;
  return requestId;
}

/**
 * Schulferien-Gruppen einer Subdivision laden und den Picker nur einblenden,
 * wenn es mindestens zwei Regimes gibt (mehrsprachige Kantone, #434). Bei 0/1
 * Gruppe bleibt er verborgen, weil keine Mehrdeutigkeit besteht.
 * `countryLevel`: das Land fuehrt keine Subdivisionen, seine Gruppen haengen am
 * Land selbst (Belgien, D#1182) - dann wird ohne Subdivision gefragt.
 * @returns {Promise<boolean|null>} true = fuer diesen Ort bestaetigt (auch "keine
 *   Gruppe"), false = gescheitert, null = durch eine neuere Anfrage ueberholt.
 */
async function loadGroups(
  select: HTMLSelectElement,
  groupContainer: HiddenElement,
  countryCode: string | null | undefined,
  subdivisionCode: string | null | undefined,
  selectedCode: string,
  requestState: HolidayRequestState,
  { countryLevel = false }: { countryLevel?: boolean } = {},
) {
  const requestId = clearGroupPicker(select, groupContainer, requestState);

  if (!countryCode || (!subdivisionCode && !countryLevel)) return true;

  try {
    const response = subdivisionCode
      ? await api.get(`/preferences/holidays/groups/${countryCode}/${subdivisionCode}`)
      : await api.get(`/preferences/holidays/groups/${countryCode}`);
    // Zwischenzeitlich neu gewählt → verworfene Antwort ignorieren.
    if (requestId !== requestState.latestRequestId) return null;

    const groups = Array.isArray(response?.data) ? response.data : [];
    if (groups.length < 2) return true;

    const entries = groups.map((g: { code: string; name: string }) => ({ isoCode: g.code, name: g.name }));
    fillSelect(select, t('settings.holidayGroupNone'), entries, selectedCode);
    select.disabled = false;
    groupContainer.hidden = false;
    return true;
  } catch {
    // Gruppen sind optional – Picker bleibt verborgen. Gescheitert ist aber
    // nicht "keine Gruppe": resolveHolidayGroup() haelt die gespeicherte fest.
    return requestId === requestState.latestRequestId ? false : null;
  }
}

function holidayPreferenceData(container: HTMLElement, discoveryState: HolidayDiscoveryState) {
  const location = resolveHolidayLocation({
    countryReady: discoveryState.countryReady,
    subdivisionReady: discoveryState.subdivisionReady,
    selectedCountry: container.querySelector<HTMLSelectElement>('#holiday-country')?.value || '',
    selectedSubdivision: container.querySelector<HTMLSelectElement>('#holiday-subdivision')?.value || '',
    persistedCountry: discoveryState.persistedCountry,
    persistedSubdivision: discoveryState.persistedSubdivision,
  });

  const groupEl = container.querySelector<HTMLSelectElement>('#holiday-group');
  const showSchool = container.querySelector<HTMLInputElement>('#holiday-show-school');

  return {
    holiday_country: location.country,
    holiday_subdivision: location.subdivision,
    holiday_group: resolveHolidayGroup({
      groupReady: discoveryState.groupReady,
      pickerShown: container.querySelector<HTMLElement>('#holiday-group-group')?.hidden === false,
      selectedGroup: groupEl?.value || '',
      location,
      persistedCountry: discoveryState.persistedCountry,
      persistedSubdivision: discoveryState.persistedSubdivision,
      persistedGroup: discoveryState.persistedGroup,
    }),
    holiday_show_public: container.querySelector<HTMLInputElement>('#holiday-show-public')?.checked ?? false,
    // Locked is no choice: the empty box must not overwrite what is stored (#3786).
    ...(showSchool?.disabled ? {} : { holiday_show_school: showSchool?.checked ?? false }),
    holiday_public_color: container.querySelector<HTMLInputElement>('#holiday-public-color')!.value,
    holiday_school_color: container.querySelector<HTMLInputElement>('#holiday-school-color')!.value,
  };
}

/**
 * Feiertage/Schulferien anzeigen: jeder Schalter speichert nur seinen eigenen
 * Wert. Exportiert fuer test:settings-navigation (als Programm gemessen).
 */
export function bindHolidayLayerSwitches({
  showPublic, showSchool, publicColorGroup, schoolColorGroup, save = savePreferences, onSchoolRevert,
}: {
  showPublic: SwitchControl;
  showSchool: SwitchControl;
  publicColorGroup: HiddenElement;
  schoolColorGroup: HiddenElement;
  save?: (patch: Record<string, unknown>) => Promise<unknown>;
  onSchoolRevert?: () => void;
}) {
  bindInstantSwitch(showPublic as HTMLInputElement, {
    save: (on) => save({ holiday_show_public: on }),
    savedMessage: t('settings.holidaySaved'),
    onRevert: (on) => { publicColorGroup.hidden = !on; },
  });
  bindInstantSwitch(showSchool as HTMLInputElement, {
    save: (on) => save({ holiday_show_school: on }),
    savedMessage: t('settings.holidaySaved'),
    onRevert: (on) => { schoolColorGroup.hidden = !on; onSchoolRevert?.(); },
  });
}

function holidayNodes(container: HTMLElement) {
  const node = <T extends HTMLElement>(id: string) => container.querySelector<T>(`#${id}`)!;
  return {
    form: node<HTMLFormElement>('holidays-form'),
    countrySelect: node<HTMLSelectElement>('holiday-country'),
    subdivisionSelect: node<HTMLSelectElement>('holiday-subdivision'),
    groupSelect: node<HTMLSelectElement>('holiday-group'),
    groupGroup: node('holiday-group-group'),
    showPublic: node<HTMLInputElement>('holiday-show-public'),
    showSchool: node<HTMLInputElement>('holiday-show-school'),
    publicColorGroup: node('holiday-public-color-group'),
    schoolColorGroup: node('holiday-school-color-group'),
    schoolUnavailableHint: node('holiday-school-unavailable-hint'),
    schoolRegionHint: node('holiday-school-region-hint'),
    auObservanceHint: node('holiday-au-observance-hint'),
    syncButton: node<HTMLButtonElement>('holiday-sync-btn'),
    errorElement: node('holidays-form-error'),
  };
}

/** Land, Region und Gruppe, wie sie gespeichert sind: jede Auswahl fuellt sich, sobald ihre Quelle geantwortet hat. */
async function restorePlace(country: string | null | undefined, {
  nodes: { countrySelect, subdivisionSelect, groupSelect, groupGroup },
  preferences, discoveryState, countriesData, subdivisionRequests, groupRequests, showDiscoveryError,
}: {
  nodes: ReturnType<typeof holidayNodes>;
  preferences: Preferences;
  discoveryState: HolidayDiscoveryState;
  countriesData: HolidayEntry[];
  subdivisionRequests: HolidayRequestState;
  groupRequests: HolidayRequestState;
  showDiscoveryError: (error: unknown) => void;
}) {
  const applyGroupResult = (result: boolean | null) => {
    if (result !== null) discoveryState.groupReady = result;
  };
  if (!country) {
    discoveryState.subdivisionReady = true;
    discoveryState.groupReady = true;
    return;
  }
  if (!discoveryState.countryReady) return;
  const subdivisionsResult = await runHolidayDiscovery(
    () => loadSubdivisions(
      subdivisionSelect,
      countrySelect,
      country,
      preferences.holiday_subdivision || '',
      subdivisionRequests,
    ),
    showDiscoveryError,
  );
  if (subdivisionsResult.ok && subdivisionsResult.value) {
    discoveryState.subdivisionReady = subdivisionsResult.value.selectedResolved;
  }
  // Hat der Nutzer waehrend der Regionssuche schon ein anderes Land gewaehlt,
  // gehoert der Gruppenzustand dessen Wechsel: keine Suche mehr fuer das
  // gespeicherte Land starten, sie wuerde die neuere ueberholen (Review zu PR #1186).
  const stillSavedCountry = countrySelect.value === country;
  if (stillSavedCountry && preferences.holiday_subdivision) {
    applyGroupResult(await loadGroups(
      groupSelect,
      groupGroup,
      country,
      preferences.holiday_subdivision,
      preferences.holiday_group || '',
      groupRequests,
    ));
  } else if (stillSavedCountry && subdivisionsResult.ok && subdivisionsResult.value && subdivisionSelect.options.length <= 1
    && countrySchoolHolidaysAvailable(countriesData, country)) {
    // Land ohne Subdivisionen (Belgien, D#1182): gespeicherte Gruppe am Land.
    applyGroupResult(await loadGroups(
      groupSelect,
      groupGroup,
      country,
      '',
      preferences.holiday_group || '',
      groupRequests,
      { countryLevel: true },
    ));
  } else if (stillSavedCountry && subdivisionsResult.ok && subdivisionsResult.value) {
    // Land mit Subdivisionen, keine gewaehlt: bestaetigt ohne Gruppe.
    discoveryState.groupReady = true;
  }
}

/** Holt die Termine. Wahr, wenn alle da sind; eine Luecke steht hier, fuer beide Aufrufer (#3621). */
async function syncHolidays(container: ParentNode) {
  const response = await api.post('/preferences/holidays/sync', {});
  const lastSyncLabel = container.querySelector('#holiday-last-sync-label');
  if (lastSyncLabel && response?.data?.last_sync) {
    lastSyncLabel.textContent = formatSyncTime(response.data.last_sync);
  }
  const complete = response?.data?.incomplete !== true;
  if (!complete) showToast(t('settings.holidaySyncIncomplete'), 'warning');
  return complete;
}

/** Opens the dialog to add an extra holiday region beside the primary one (#3786). */
function openAddExtraRegionModal({
  countriesData,
  usedColors,
  existingRegions,
  onAdd,
}: {
  countriesData: HolidayEntry[];
  usedColors: string[];
  existingRegions: Array<{ country: string; subdivision: string | null; group: string | null }>;
  onAdd: (candidate: HolidayExtraRegion) => Promise<boolean>;
}) {
  const defaultColor = pickNextHolidayRegionColor(usedColors, USER_COLORS);
  const modalSubRequests = { latestRequestId: 0 };
  const modalGroupRequests = { latestRequestId: 0 };

  const handle = openModal({
    title: t('settings.holidayExtraAddTitle'),
    size: 'sm',
    mount: (body: HTMLElement) => {
      draw(body, html`
        <form class="settings-form" id="holiday-extra-form" novalidate>
          <div class="row-carrier settings-group">
            ${settingRowTemplate({
              label: t('settings.holidayCountryLabel'), labelFor: 'holiday-extra-country',
              control: html`<select class="form-input" id="holiday-extra-country">
                <option value="">${t('settings.holidayCountryPlaceholder')}</option>
                ${countriesData.map((entry) => html`<option value="${entry.isoCode}">${entry.name}</option>`)}
              </select>`,
            })}
            ${settingRowTemplate({
              label: t('settings.holidaySubdivisionLabel'), labelFor: 'holiday-extra-subdivision',
              control: placeSelect({ id: 'holiday-extra-subdivision', none: t('settings.holidaySubdivisionNone') }),
            })}
            ${settingRowTemplate({
              label: t('settings.holidayGroupLabel'), labelFor: 'holiday-extra-group',
              id: 'holiday-extra-group-wrap', hidden: true,
              control: placeSelect({ id: 'holiday-extra-group', none: t('settings.holidayGroupNone') }),
            })}
            ${settingRowTemplate({
              label: t('settings.holidayExtraColorLabel'), labelId: 'holiday-extra-new-color-label', stacked: true,
              control: foreign(colorPickerHtml({ id: 'holiday-extra-new-color', value: defaultColor, labelledBy: 'holiday-extra-new-color-label' })),
            })}
          </div>
          <div id="holiday-extra-form-error" class="form-error" role="alert" hidden></div>
          <div class="modal-panel__footer modal-panel__footer--plain">
            <button type="button" class="btn btn--secondary" id="holiday-extra-cancel">${t('common.cancel')}</button>
            <button type="submit" class="btn btn--primary" id="holiday-extra-submit">${t('settings.holidayExtraAddBtn')}</button>
          </div>
        </form>`);
    },
    onSave: (panel: HTMLElement, { signal }: { signal: AbortSignal }) => {
      wireColorPicker(panel);
      const modalForm = panel.querySelector<HTMLFormElement>('#holiday-extra-form');
      const modalCountry = panel.querySelector<HTMLSelectElement>('#holiday-extra-country');
      const modalSub = panel.querySelector<HTMLSelectElement>('#holiday-extra-subdivision');
      const modalGroup = panel.querySelector<HTMLSelectElement>('#holiday-extra-group');
      const modalGroupWrap = panel.querySelector<HTMLElement>('#holiday-extra-group-wrap');
      const modalError = panel.querySelector<HTMLElement>('#holiday-extra-form-error');
      const modalColor = panel.querySelector<HTMLInputElement>('#holiday-extra-new-color');
      const cancelBtn = panel.querySelector<HTMLButtonElement>('#holiday-extra-cancel');
      const submitBtn = panel.querySelector<HTMLButtonElement>('#holiday-extra-submit');

      cancelBtn?.addEventListener('click', () => { void handle.close(); });

      modalCountry?.addEventListener('change', async () => {
        if (!modalCountry || !modalSub || !modalGroup || !modalGroupWrap || !modalError) return;
        modalError.hidden = true;
        const code = modalCountry.value;
        clearGroupPicker(modalGroup, modalGroupWrap, modalGroupRequests);
        const result = await runHolidayDiscovery(
          () => loadSubdivisions(modalSub, modalCountry, code, '', modalSubRequests),
          (err) => {
            if (signal.aborted || !modalError) return;
            modalError.textContent = loadErrorSentence(err) ?? t('common.errorGeneric');
            modalError.hidden = false;
          },
        );
        if (signal.aborted) return;
        const lookup = groupLookupAfterSubdivisions({
          discovery: result,
          requestedCountry: code,
          currentCountry: modalCountry.value,
          subdivisionCount: modalSub.options.length - 1,
          schoolHolidaysAvailable: countrySchoolHolidaysAvailable(countriesData, code),
        });
        if (lookup) {
          await loadGroups(modalGroup, modalGroupWrap, code, modalSub.value, '', modalGroupRequests, lookup);
        }
      });

      modalSub?.addEventListener('change', async () => {
        if (!modalCountry || !modalSub || !modalGroup || !modalGroupWrap) return;
        await loadGroups(modalGroup, modalGroupWrap, modalCountry.value, modalSub.value, '', modalGroupRequests);
      });

      modalForm?.addEventListener('submit', async (submitEvent) => {
        submitEvent.preventDefault();
        if (signal.aborted || !modalCountry || !modalError || !submitBtn) return;
        modalError.hidden = true;
        const country = modalCountry.value;
        if (!country) {
          modalError.textContent = t('settings.holidayCountryRequired');
          modalError.hidden = false;
          modalCountry.focus();
          return;
        }
        const subdivision = modalSub?.value || null;
        const group = modalGroupWrap && !modalGroupWrap.hidden && modalGroup?.value ? modalGroup.value : null;
        const color = modalColor?.value || defaultColor;
        const candidate: HolidayExtraRegion = { country, subdivision, group, color };
        if (hasHolidayRegion(existingRegions, candidate)) {
          modalError.textContent = t('settings.holidayExtraDuplicate');
          modalError.hidden = false;
          return;
        }
        submitBtn.disabled = true;
        const ok = await onAdd(candidate);
        if (signal.aborted) return;
        submitBtn.disabled = false;
        if (ok) void handle.close({ force: true });
      });
    },
  });
}

/** Wires the additional-regions card below the primary holiday form (#3786). */
function bindExtraRegions({
  container,
  preferences,
  discoveryState,
  getCountries,
  onChange,
}: {
  container: HTMLElement;
  preferences: Preferences;
  discoveryState: HolidayDiscoveryState;
  getCountries: () => HolidayEntry[];
  onChange: () => void;
}) {
  let extraRegions: HolidayExtraRegion[] = Array.isArray(preferences.holiday_extra_regions)
    ? preferences.holiday_extra_regions.map((r) => ({ ...r }))
    : [];
  let savingExtra = false;
  // The colors on their way to the server, and the ones chosen meanwhile.
  let storingColors: HolidayExtraRegion[] | null = null;
  let nextColors: HolidayExtraRegion[] | null = null;
  const extraList = container.querySelector<HTMLElement>('#holiday-extra-list');
  const extraHint = container.querySelector<HTMLElement>('#holiday-extra-hint');
  const extraAddBtn = container.querySelector<HTMLButtonElement>('#holiday-extra-add-btn');

  const updateControls = () => {
    if (!extraAddBtn || !extraHint) return;
    const hasPrimary = Boolean(discoveryState.persistedCountry);
    const atLimit = extraRegions.length >= MAX_HOLIDAY_EXTRA_REGIONS;
    const ready = getCountries().length > 0;
    extraAddBtn.disabled = savingExtra || !ready || !hasPrimary || atLimit;
    if (!hasPrimary) {
      extraHint.textContent = t('settings.holidayExtraPrimaryRequired');
      extraHint.hidden = false;
    } else if (atLimit) {
      extraHint.textContent = t('settings.holidayExtraLimit', { max: MAX_HOLIDAY_EXTRA_REGIONS });
      extraHint.hidden = false;
    } else {
      extraHint.hidden = true;
    }
  };

  const render = () => {
    if (!extraList) return;
    const countries = getCountries();
    // Saving the form or the late list of countries draws while a color is on its way.
    const shown = nextColors ?? storingColors ?? extraRegions;
    if (shown.length === 0) {
      draw(extraList, html`<p class="settings-card-description holiday-extra-empty">${t('settings.holidayExtraEmpty')}</p>`);
    } else {
      draw(extraList, html`<div class="row-carrier settings-group holiday-extra-list">${shown.map((region, index) => {
        const label = holidayRegionLabel(region, countries);
        return html`<div class="settings-setting-row settings-setting-row--stacked holiday-extra-row" data-extra-index="${index}">
          <div class="holiday-extra-row__head">
            <span class="settings-setting-row__label" id="holiday-extra-color-${index}-label">${label}</span>
            ${foreign(rowActionHtml({
              icon: 'x',
              label: t('settings.holidayExtraRemove', { region: label }),
              attrs: { 'data-extra-remove': index, disabled: savingExtra },
            }))}
          </div>
          <div class="settings-setting-row__control">
            ${foreign(colorPickerHtml({
              id: `holiday-extra-color-${index}`,
              value: region.color,
              label: t('settings.holidayExtraColorAria', { region: label }),
            }))}
          </div>
        </div>`;
      })}</div>`);
      wireColorPicker(extraList);
      if (window.lucide) window.lucide.createIcons({ el: extraList });
    }
    updateControls();
  };

  const persist = async (next: HolidayExtraRegion[], { syncAfter = false } = {}) => {
    savingExtra = true;
    render();
    try {
      await savePreferences({ holiday_extra_regions: next });
      if (!container.isConnected) return false;
      extraRegions = next;
      onChange();
      showToast(t('settings.holidaySaved'), 'success');
      if (syncAfter) {
        try {
          await syncHolidays(container);
        } catch (error) {
          showToast(errorSentence(error, 'settings.holidaySyncError'), 'danger');
        }
      }
      return true;
    } catch (error) {
      if (container.isConnected) showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
      return false;
    } finally {
      savingExtra = false;
      if (container.isConnected) render();
    }
  };

  /**
   * Stores the colors without drawing the list again: the picker shows the choice
   * already, and fresh nodes would drop the focus after every arrow key (#4003). A color
   * chosen while a request is under way is stored right after it.
   */
  const saveColors = async (next: HolidayExtraRegion[]) => {
    nextColors = next;
    if (savingExtra) return;
    const setSaving = (on: boolean) => {
      savingExtra = on;
      extraList?.querySelectorAll<HTMLButtonElement>('[data-extra-remove]').forEach((btn) => { btn.disabled = on; });
      updateControls();
    };
    setSaving(true);
    try {
      while (nextColors) {
        storingColors = nextColors;
        nextColors = null;
        await savePreferences({ holiday_extra_regions: storingColors });
        extraRegions = storingColors;
      }
      // Only now: a color chosen just before the page was left is stored as well.
      if (!container.isConnected) return;
      onChange();
      showToast(t('settings.holidaySaved'), 'success');
    } catch (error) {
      nextColors = null;
      if (!container.isConnected) return;
      extraRegions.forEach((region, index) => setColorPickerValue(
        extraList?.querySelector(`[data-extra-index="${index}"] [data-color-picker]`), region.color,
      ));
      showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
    } finally {
      storingColors = null;
      setSaving(false);
    }
  };

  extraList?.addEventListener('change', (event) => {
    const input = (event.target as Element | null)?.closest<HTMLInputElement>('input[id^="holiday-extra-color-"]');
    if (!input || (savingExtra && !storingColors)) return;
    const index = Number(input.closest<HTMLElement>('[data-extra-index]')?.dataset.extraIndex);
    const latest = nextColors ?? storingColors ?? extraRegions;
    if (!Number.isInteger(index) || !latest[index]) return;
    if (input.value.toUpperCase() === latest[index].color.toUpperCase()) return;
    void saveColors(latest.map((r, i) => (i === index ? { ...r, color: input.value } : r)));
  });

  extraList?.addEventListener('click', async (event) => {
    const btn = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-extra-remove]');
    if (!btn || savingExtra) return;
    const index = Number(btn.dataset.extraRemove);
    if (!Number.isInteger(index) || !extraRegions[index]) return;
    const next = extraRegions.filter((_, i) => i !== index);
    await persist(next, { syncAfter: true });
    if (!container.isConnected) return;
    const focusTarget = extraList.querySelector<HTMLButtonElement>(`[data-extra-remove="${Math.min(index, next.length - 1)}"]`)
      ?? extraAddBtn;
    focusTarget?.focus();
  });

  extraAddBtn?.addEventListener('click', () => {
    const countries = getCountries();
    if (savingExtra || !countries.length || !discoveryState.persistedCountry) return;
    if (extraRegions.length >= MAX_HOLIDAY_EXTRA_REGIONS) return;
    openAddExtraRegionModal({
      countriesData: countries,
      usedColors: [
        container.querySelector<HTMLInputElement>('#holiday-public-color')?.value ?? preferences.holiday_public_color ?? '',
        container.querySelector<HTMLInputElement>('#holiday-school-color')?.value ?? preferences.holiday_school_color ?? '',
        ...extraRegions.map((r) => r.color),
      ],
      existingRegions: [
        { country: discoveryState.persistedCountry, subdivision: discoveryState.persistedSubdivision, group: discoveryState.persistedGroup },
        ...extraRegions,
      ],
      onAdd: (candidate) => (savingExtra ? Promise.resolve(false) : persist([...extraRegions, candidate], { syncAfter: true })),
    });
  });

  render();
  return { render, countryCodes: () => extraRegions.map((r) => r.country) };
}

export async function bindHolidays(container: HTMLElement, preferences: Preferences) {
  const nodes = holidayNodes(container);
  const {
    form, countrySelect, subdivisionSelect, groupSelect, groupGroup, showPublic, showSchool,
    publicColorGroup, schoolColorGroup, schoolUnavailableHint, schoolRegionHint, auObservanceHint, syncButton, errorElement,
  } = nodes;
  wireColorPicker(form);
  const subdivisionRequests = { latestRequestId: 0 };
  const groupRequests = { latestRequestId: 0 };
  let countriesData: HolidayEntry[] = [];

  // Merken-und-Wiederherstellen fuer den Schulferien-Schalter, siehe
  // createSchoolAvailabilityUpdater (Review-Fund zu #965).
  const updateSchoolAvailability = createSchoolAvailabilityUpdater({
    showSchool, schoolColorGroup, schoolUnavailableHint,
  });
  const applySchoolAvailability = (countryCode: string) => {
    updateSchoolAvailability(countriesData, countryCode, extra.countryCodes());
    // #965 Review-Fund: Australiens Liste zeigt bewusst die echten
    // Kalenderdaten - es gibt kein Bundesgesetz fuer Ersatztage, jeder
    // Bundesstaat regelt eigene (Begruendung beim AU-Regelsatz im Server).
    // Sichtbar wird das z. B. Weihnachten 2027 (Sa 25./So 26., waehrend die
    // Bundesstaaten Mo/Di als Ersatztage beobachten) - ohne diese eine Zeile
    // saehe das wie ein Rechenfehler aus, nicht wie eine Entscheidung.
    auObservanceHint.hidden = countryCode !== 'AU';
  };
  const discoveryState = {
    countryReady: false,
    subdivisionReady: false,
    persistedCountry: preferences.holiday_country || null,
    persistedSubdivision: preferences.holiday_subdivision || null,
    persistedGroup: preferences.holiday_group || null,
    // Gruppensuche fuer den aktuellen Ort bestaetigt? Siehe resolveHolidayGroup().
    groupReady: false,
  };
  const applyGroupResult = (result: boolean | null) => {
    if (result !== null) discoveryState.groupReady = result;
  };

  const showDiscoveryError = (error: unknown) => {
    errorElement.textContent = loadErrorSentence(error) ?? t('common.errorGeneric');
    errorElement.hidden = false;
  };

  const updateSyncState = () => {
    const location = resolveHolidayLocation({
      countryReady: discoveryState.countryReady,
      subdivisionReady: discoveryState.subdivisionReady,
      selectedCountry: countrySelect.value,
      selectedSubdivision: subdivisionSelect.value,
      persistedCountry: discoveryState.persistedCountry,
      persistedSubdivision: discoveryState.persistedSubdivision,
    });
    syncButton.disabled = !location.country;
    syncButton.title = location.country ? '' : t('settings.holidayCountryRequired');
    // #3575: solange eine Region (oder in Belgien eine Gemeinschaft) zur Wahl
    // steht und keine gewaehlt ist, fehlen deren Ferien - das sagt die Zeile.
    schoolRegionHint.hidden = !schoolHolidaysNeedRegion({
      // On for a further region only: the primary country has no school holidays to miss.
      showSchool: showSchool.checked && countrySchoolHolidaysAvailable(countriesData, countrySelect.value),
      placeReady: discoveryState.countryReady && discoveryState.subdivisionReady && discoveryState.groupReady,
      region: subdivisionSelect.value,
      regionCount: subdivisionSelect.options.length - 1,
      group: groupSelect.value,
      groupCount: groupSelect.options.length - 1,
    });
  };
  updateSyncState();

  countrySelect.addEventListener('change', async () => {
    errorElement.hidden = true;
    const countryCode = countrySelect.value;
    discoveryState.countryReady = true;
    discoveryState.subdivisionReady = false;
    discoveryState.groupReady = false;
    clearGroupPicker(groupSelect, groupGroup, groupRequests);
    updateSyncState();
    applySchoolAvailability(countryCode);
    const result = await runHolidayDiscovery(
      () => loadSubdivisions(
        subdivisionSelect,
        countrySelect,
        countryCode,
        '',
        subdivisionRequests,
      ),
      showDiscoveryError,
    );
    if (result.ok && result.value) {
      discoveryState.subdivisionReady = result.value.selectedResolved;
    }
    // Land gewechselt → Subdivision zurückgesetzt. Ein Land ohne Subdivisionen
    // bringt seine Gruppen selbst mit (D#1182).
    const lookup = groupLookupAfterSubdivisions({
      discovery: result,
      requestedCountry: countryCode,
      currentCountry: countrySelect.value,
      subdivisionCount: subdivisionSelect.options.length - 1,
      schoolHolidaysAvailable: countrySchoolHolidaysAvailable(countriesData, countryCode),
    });
    if (lookup) {
      applyGroupResult(await loadGroups(groupSelect, groupGroup, countryCode, subdivisionSelect.value, '', groupRequests, lookup));
    }
    updateSyncState();
  });

  subdivisionSelect.addEventListener('change', async () => {
    applyHolidaySubdivisionSelection(discoveryState);
    updateSyncState();
    // Subdivision gewechselt → passende Ferien-Gruppen neu laden, Auswahl zurück.
    discoveryState.groupReady = false;
    applyGroupResult(await loadGroups(groupSelect, groupGroup, countrySelect.value, subdivisionSelect.value, '', groupRequests));
    updateSyncState();
  });

  groupSelect.addEventListener('change', () => {
    updateSyncState();
  });

  showPublic.addEventListener('change', () => {
    publicColorGroup.hidden = !showPublic.checked;
  });
  showSchool.addEventListener('change', () => {
    schoolColorGroup.hidden = !showSchool.checked;
    updateSyncState();
  });
  // DIE EBENEN SCHALTEN SOFORT (R15 A7 P1-1): ein Schalter verspricht
  // sofortige Wirkung wie die Termindauer darueber; vorher warteten sie auf
  // "Speichern" und gingen beim Blattwechsel still verloren. Land, Region,
  // Gruppe und Farben bleiben im Formular - sie haengen aneinander.
  bindHolidayLayerSwitches({ showPublic, showSchool, publicColorGroup, schoolColorGroup, onSchoolRevert: updateSyncState });

  const extra = bindExtraRegions({
    container,
    preferences,
    discoveryState,
    getCountries: () => countriesData,
    onChange: () => {
      applySchoolAvailability(countrySelect.value);
      updateSyncState();
    },
  });

  /** Speichert das ganze Formular und merkt sich den Ort als gespeichert. Sagt, ob dessen Termine noch fehlen. */
  const saveHolidays = async () => {
    const data = holidayPreferenceData(container, discoveryState);
    const needsSync = holidayPlaceNeedsSync(data, discoveryState);
    await savePreferences(data);
    discoveryState.persistedCountry = data.holiday_country;
    discoveryState.persistedSubdivision = data.holiday_subdivision;
    discoveryState.persistedGroup = data.holiday_group;
    extra.render();
    return needsSync;
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorElement.hidden = true;
    let needsSync = false;
    try {
      needsSync = await saveHolidays();
      showToast(t('settings.holidaySaved'), 'success');
    } catch (error) {
      errorElement.textContent = errorSentence(error, 'settings.preferenceSaveFailed');
      errorElement.hidden = false;
      return;
    }
    if (!needsSync) return;
    // Gespeichert ist der Ort schon; scheitert der Abruf, holt ihn der naechste Lauf nach.
    try {
      await syncHolidays(container);
    } catch (error) {
      showToast(errorSentence(error, 'settings.holidaySyncError'), 'danger');
    }
  });

  syncButton.addEventListener('click', async () => {
    if (!holidayPreferenceData(container, discoveryState).holiday_country) {
      showToast(t('settings.holidayCountryRequired'), 'warning');
      return;
    }

    const layerSelection = ensureHolidayLayerSelection({
      showPublic: showPublic.checked,
      showSchool: showSchool.checked,
    });
    showPublic.checked = layerSelection.showPublic;
    showSchool.checked = layerSelection.showSchool;
    publicColorGroup.hidden = !layerSelection.showPublic;
    schoolColorGroup.hidden = !layerSelection.showSchool;

    syncButton.disabled = true;
    try {
      await saveHolidays();
      if (await syncHolidays(container)) showToast(t('settings.holidaySynced'), 'success');
    } catch (error) {
      showToast(errorSentence(error, 'settings.holidaySyncError'), 'danger');
    } finally {
      updateSyncState();
    }
  });

  const countriesResult = await runHolidayDiscovery(
    () => api.get('/preferences/holidays/countries'),
    showDiscoveryError,
  );
  if (!countriesResult.ok || !container.isConnected) return;

  const countries = localizeHolidayCountries(
    Array.isArray(countriesResult.value?.data) ? countriesResult.value.data : [],
  );
  countriesData = countries;
  fillSelect(countrySelect, t('settings.holidayCountryPlaceholder'), countries, preferences.holiday_country || '');
  countrySelect.disabled = false;
  discoveryState.countryReady = isHolidayCountryResolved(
    countries,
    preferences.holiday_country,
  );
  applySchoolAvailability(preferences.holiday_country || '');

  await restorePlace(preferences.holiday_country, {
    nodes, preferences, discoveryState, countriesData, subdivisionRequests, groupRequests, showDiscoveryError,
  });
  updateSyncState();
  extra.render();
}
