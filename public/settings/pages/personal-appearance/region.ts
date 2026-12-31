/**
 * Module: appearance sheet, section "region"
 * Purpose: region, currency, zone and the date and time formats of the household: the section,
 *          its events and the line that offers the zone of the browser.
 * Dependencies: lit-html, /api.js, /settings/components.ts, /settings/preferences-cache.ts,
 *          /settings/currency.ts, /utils/region-presets.ts, ./common.ts, ./region-options.ts.
 */
import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { currencyName, currencyShortLabel } from '/components/currency-select.ts';
import { settingRowTemplate } from '/settings/components.ts';
import { persistCurrencySelection } from '/settings/currency.ts';
import { resetPreferencesCache, savePreferences } from '/settings/preferences-cache.ts';
import { setDisplayTimeZone } from '/shared/timezone.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { adoptZone, zoneHintEl, zoneMismatch } from '/utils/household-zone-hint.ts';
import { draw, type Markup } from '/utils/lit-draw.ts';
import { afterNextPaint } from '/utils/row-fill.ts';
import {
  CUSTOM_REGION,
  REGION_PRESETS,
  detectRegion,
  numberLocaleFor,
  resolveRegion,
  type RegionPrefs,
} from '/utils/region-presets.ts';
import { showToast } from '/utils/toast-show.ts';
import { clearError, safeStorageRemove, safeStorageSet, setHint, showError, type AppearancePreferences } from './common.ts';
import { refreshDataLanguageOptions } from './language.ts';
import {
  currencyHintText,
  currencyOptions,
  formatOptions,
  hintWithCurrent,
  regionHintText,
  regionOptions,
  timeZoneOptions,
  timezoneHintText,
} from './region-options.ts';

/**
 * Region, Währung, Datums- und Zeitformat bleiben eine Gruppe, obwohl sie sich
 * in der Berechtigung teilen: Region und Währung schreiben nur Admins, die
 * beiden Formate darf jedes Mitglied ändern (`server/routes/preferences.js:351`
 * dokumentiert das ausdrücklich). Zwei Gründe gegen eine Trennung:
 *
 * 1. Der Region-Select setzt die anderen drei Werte mit (`syncRegionSelect` /
 *    `detectRegion`) - auseinandergezogen reißt das #486 wieder auf.
 * 2. Die ganze Gruppe nach `admin` zu schieben nähme Mitgliedern genau das
 *    Formatändern, das die Route ihnen gewährt.
 *
 * Der Preis ist, dass ein "persönliches" Blatt vier haushaltweite Werte
 * schreibt. Das trägt die Copy (`regionAdminOnly`, `formatsHouseholdHint`),
 * nicht die Struktur (Critique 2026-07-27).
 */
export function regionSection(preferences: AppearancePreferences, isAdmin: boolean): Markup {
  const activeRegion = resolveRegion(preferences as RegionPrefs);
  const customHidden = isAdmin && activeRegion !== CUSTOM_REGION;
  return html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.regionTitle')}</h2>
      ${isAdmin ? html`
      <div class="row-carrier settings-group">
        ${settingRowTemplate({
          label: t('settings.regionLabel'),
          labelFor: 'region-select',
          description: regionHintText(activeRegion),
          descriptionId: 'region-hint',
          extra: html`<div id="region-error" class="form-error" role="alert" hidden></div>`,
          control: html`<select class="form-input" id="region-select" aria-describedby="region-hint region-error">
            ${regionOptions(activeRegion)}
          </select>`,
        })}
        ${/* Die Waehrung stand bis #934 in der Formatkarte darunter, die
             ausgeblendet ist, solange eine Region-Voreinstellung genau passt.
             Das ergab eine Falle mit Ansage: sichtbar wurde das Feld erst, WENN
             man die Waehrung schon einmal geaendert hatte (dann passt kein
             Preset mehr und die Karte klappt auf) - wer sie suchte, fand sie
             also nie. Der Wegweiser aus den Modul-Optionen fuehrte genau
             dorthin, wo nichts zu sehen war.

             Sie steht jetzt hier, weil sie kein Format ist: Datum und Uhrzeit
             sagen, WIE ein Wert dasteht, und folgen dem Ort. Die Waehrung folgt
             dem Geld, und das ist nicht dasselbe - ein Haushalt kann sehr wohl
             deutsche Formate und ein Konto in Dollar haben. Die Region belegt
             sie weiterhin vor; das bleibt der bequeme Weg, nur nicht mehr der
             einzige. */ ''}
        ${settingRowTemplate({
          label: t('settings.currencyLabel'),
          labelFor: 'currency-select',
          description: currencyHintText(preferences.currency),
          descriptionId: 'currency-hint',
          extra: html`<div id="currency-error" class="form-error" role="alert" hidden></div>`,
          control: html`<select class="form-input" id="currency-select" aria-describedby="currency-hint currency-error">
            ${currencyOptions(preferences.currency)}
          </select>`,
        })}
        ${/* Eigene Zeile, nicht im Formatblock darunter: die Zeitzone ist
             keine Formatierung. Datum und Uhrzeit dort ändern nur, WIE ein Wert
             dasteht; die Zone ändert, WELCHER Tag "heute" ist, wann Erinnerungen
             auslösen und mit welcher Uhrzeit ein Termin bei Google ankommt.
             Die Zeile traegt den Namen des Feldes ("Zeitzone des Haushalts",
             der Suchtreffer); der Kartentitel "Zeitzone" darueber sagte
             dasselbe ein zweites Mal. */ ''}
        ${settingRowTemplate({
          label: t('settings.timezoneLabel'),
          labelFor: 'timezone-select',
          description: timezoneHintText(preferences.timezone, preferences.timezone_effective),
          descriptionId: 'timezone-hint',
          extra: html`<div id="timezone-error" class="form-error" role="alert" hidden></div>`,
          control: html`<select class="form-input" id="timezone-select" aria-describedby="timezone-hint timezone-error">
            ${timeZoneOptions(preferences.timezone, { short: true })}
          </select>`,
          id: 'timezone-card',
        })}
      </div>` : html`
      <div class="row-carrier settings-group">
        ${/* C4 (E9): die Waehrung aendern nur Admins, sehen sollen sie alle -
             sie steht an jedem Betrag im Budget. Dasselbe Muster wie die
             Zeitzone darunter und dieselbe Aufteilung wie die Auswahl der
             Admins: der Wert ist das Kurzlabel ("CHF", "GBP £"), der volle
             Name steht in der Sekundaerzeile (#2166). Keinen eigenen
             Hinweissatz: wer aendert, sagt der Fuss der Gruppe. */ ''}
        ${settingRowTemplate({
          label: t('settings.currencyLabel'),
          description: currencyName(preferences.currency!) ?? '',
          control: html`<span class="settings-setting-row__value">${currencyShortLabel(preferences.currency!)}</span>`,
        })}
        ${/* Dieselbe Aufteilung wie in der Auswahl der Admins: der Wert kurz,
             die gerade geltende Zone vorn im Hinweis. Eine gesetzte Zone steht
             selbst da - bis R21 hiess sie hier immer "Automatisch (...)", auch
             wenn ein Admin sie ausdruecklich gewaehlt hatte. */ ''}
        ${settingRowTemplate({
          label: t('settings.timezoneTitle'),
          description: hintWithCurrent(
            t('settings.timezoneAdminOnly'),
            preferences.timezone ? null : (preferences.timezone_effective || 'UTC'),
          ),
          control: html`<span class="settings-setting-row__value">${preferences.timezone ? preferences.timezone.replace(/_/g, ' ') : t('settings.timezoneAuto')}</span>`,
          id: 'timezone-card',
        })}
      </div>
      <p class="form-hint settings-group__footer">${t('settings.regionAdminOnly')}</p>`}
      <div class="row-carrier settings-group" id="custom-formats" ?hidden=${customHidden}>
        ${settingRowTemplate({
          label: t('settings.dateFormatLabel'),
          labelFor: 'date-format-select',
          extra: html`<div id="date-format-error" class="form-error" role="alert" hidden></div>`,
          control: html`<select class="form-input" id="date-format-select" aria-describedby="formats-household-hint date-format-error">
            ${formatOptions(preferences.date_format)}
          </select>`,
        })}
        ${settingRowTemplate({
          label: t('settings.timeFormatLabel'),
          labelFor: 'time-format-select',
          extra: html`<div id="time-format-error" class="form-error" role="alert" hidden></div>`,
          control: html`<select class="form-input" id="time-format-select" aria-describedby="formats-household-hint time-format-error">
            <option value="24h" ?selected=${preferences.time_format === '24h'}>${`24 ${t('settings.timeFormatHours')}`}</option>
            <option value="12h" ?selected=${preferences.time_format === '12h'}>AM/PM</option>
          </select>`,
        })}
      </div>
      <p class="form-hint settings-group__footer" id="formats-household-hint" ?hidden=${customHidden}>${t('settings.formatsHouseholdHint')}</p>
    </section>
  `;
}

function syncCurrencyHint(container: HTMLElement) {
  setHint(container, 'currency-hint', currencyHintText(container.querySelector<HTMLSelectElement>('#currency-select')?.value));
}

// Spiegelt die aktive Region als Formatier-Locale für Zahlen/Währung in den
// localStorage (getFormatLocale() in i18n.js liest ihn). Leert den Schlüssel bei
// "Benutzerdefiniert", damit die Zahlenformatierung auf die UI-Sprache zurückfällt.
export function applyNumberLocale({ region, currency, date_format, time_format }: RegionPrefs) {
  const numberLocale = numberLocaleFor({ region, currency, date_format, time_format });
  if (numberLocale) {
    safeStorageSet('yuvomi-number-locale', numberLocale);
  } else {
    safeStorageRemove('yuvomi-number-locale');
  }
}

// Liest den aktuellen Format-Zustand aus den vier Selects der Seite.
function readFormatState(container: HTMLElement) {
  return {
    region: container.querySelector<HTMLSelectElement>('#region-select')?.value,
    currency: container.querySelector<HTMLSelectElement>('#currency-select')?.value,
    date_format: container.querySelector<HTMLSelectElement>('#date-format-select')?.value,
    time_format: container.querySelector<HTMLSelectElement>('#time-format-select')?.value,
  };
}

/**
 * Blendet die Formatkarte passend zur aufgeloesten Region ein oder aus.
 *
 * Eine eigene Funktion, weil zwei verschiedene Wege hier hineinfuehren und nur
 * einer von beiden `detectRegion` benutzen darf: der Regionswechsel kennt die
 * gewaehlte Region und muss sie behalten (sonst springt der Select auf die
 * erste Region mit gleichem Format-Triple, #486), waehrend eine Aenderung an
 * einem Einzelfeld die Region erst herleiten muss.
 */
function applyCustomVisibility(container: HTMLElement, region: string): void {
  const customBlock = container.querySelector<HTMLElement>('#custom-formats');
  if (customBlock) customBlock.hidden = region !== CUSTOM_REGION;
  // Der Gruppenfuss steht unter dem Traeger, nicht in ihm - er geht mit.
  const customHint = container.querySelector<HTMLElement>('#formats-household-hint');
  if (customHint) customHint.hidden = region !== CUSTOM_REGION;
}

/**
 * Zieht den Region-Select den Einzelfeldern nach.
 *
 * @param {HTMLElement} container
 * @param {object} [opts]
 * @param {boolean} [opts.mayHide] Darf die Formatkarte dabei zugehen?
 *        `false` fuer Aenderungen, die AUS der Karte kommen: wer ein eigenes
 *        Format zusammenstellt, laeuft unterwegs durch Zwischenstaende, und
 *        einer davon trifft leicht zufaellig ein Preset. `EUR/mdy/24h` auf
 *        `EUR/dmy/12h` umzustellen geht ueber `EUR/dmy/24h` - also durch
 *        `de-DE`. Die Karte waere nach dem ersten Schritt verschwunden, mitsamt
 *        dem Feld, in dem der Fokus gerade stand.
 * @param {string} [opts.region] Erzwungene Region statt der hergeleiteten.
 */
function syncRegionSelect(container: HTMLElement, { mayHide = true, region = null }: { mayHide?: boolean; region?: string | null } = {}) {
  const regionSelect = container.querySelector<HTMLSelectElement>('#region-select');
  if (!regionSelect) return;
  regionSelect.value = region ?? detectRegion({
    currency: container.querySelector<HTMLSelectElement>('#currency-select')?.value,
    date_format: container.querySelector<HTMLSelectElement>('#date-format-select')?.value,
    time_format: container.querySelector<HTMLSelectElement>('#time-format-select')?.value,
  });
  setHint(container, 'region-hint', regionHintText(regionSelect.value));
  // Die Karte muss der Anzeige folgen. Seit die Waehrung ausserhalb von ihr
  // steht (#934), kann eine Aenderung die Region auf "Benutzerdefiniert"
  // schieben, ohne dass der Nutzer die Karte je gesehen hat - stuende sie dann
  // weiter auf `hidden`, behauptete der Select etwas, das die Seite nicht zeigt.
  if (mayHide || regionSelect.value === CUSTOM_REGION) {
    applyCustomVisibility(container, regionSelect.value);
  }
}

/**
 * Zieht Auswahl und Hinweiszeile der Haushaltszone einer frischen Antwort nach.
 * Zwei Wege fuehren hierher: der Wechsel in der Auswahl (PUT-Antwort) und das
 * "Uebernehmen" im Zonen-Hinweis - der setzte die Zone bis R21, waehrend die
 * Auswahl darunter weiter "Automatisch" zeigte.
 */
function refreshTimezone(container: HTMLElement, { timezone, timezone_effective: effective }: { timezone?: string | null; timezone_effective?: string | null } = {}): void {
  const select = container.querySelector('#timezone-select');
  if (select) {
    draw(select, timeZoneOptions(timezone ?? null));
  }
  setHint(container, 'timezone-hint', timezoneHintText(timezone ?? null, effective));
}

/**
 * Die Zeile zum Zonen-Hinweis (#1607) in der Zeitzonen-Karte: solange der
 * Haushalt keine Zone gewaehlt hat und der Browser in einer anderen steht, als
 * der Server dann rechnet. Dieselbe Zeile wie auf der Uebersicht, hier ohne
 * Wegklick - wer dort "So lassen" gesagt hat, findet die Handlung hier wieder.
 * Ein Mitglied sieht den Zustand, aber keinen Knopf: der Server beantwortete
 * ihn mit 403.
 */
export function mountTimezoneMismatch(container: HTMLElement, preferences: AppearancePreferences, isAdmin: boolean): void {
  const card = container.querySelector('#timezone-card');
  const mismatch = zoneMismatch(preferences);
  if (!card || !mismatch) return;
  const errorElement = container.querySelector<HTMLElement>('#timezone-error');
  card.appendChild(zoneHintEl({
    mismatch,
    t,
    onAdopt: isAdmin ? async () => {
      clearError(errorElement);
      // Schreiben ueber savePreferences(), damit der geteilte Cache der
      // Settings-Blaetter faellt; gelesen wird am Cache vorbei, sonst saehe
      // die Gegenprobe "hat inzwischen jemand entschieden?" nur den alten Stand.
      const result = await adoptZone(mismatch.browser, {
        api: { get: (path) => api.get(path), put: (_path, patch) => savePreferences(patch) },
      });
      resetPreferencesCache();
      // Gesetzt ist die Zone in beiden Faellen (uebernommen oder schon von
      // jemand anderem gewaehlt) - Auswahl und Hinweiszeile zeigen sie.
      if (result.timezone) refreshTimezone(container, { timezone: result.timezone, timezone_effective: result.timezone });
      if (result.adopted) showToast(t('settings.timezoneSaved'), 'success');
    } : undefined,
    onError: (error) => {
      if (errorElement) showError(errorElement, errorSentence(error, 'settings.preferenceSaveFailed'));
      else showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
    },
  }));
}

/**
 * THE 420 ZONES COME AFTER THE FIRST PICTURE (#2359): the closed select shows one of
 * them, and all of them cost a quarter of the frame that opens the sheet. Whoever
 * reaches for the select sooner (pointer, focus) gets them at once, so the opened list
 * and the letters typed into it always know every zone. The value stays as it stands.
 */
function fillTimezones(select: HTMLSelectElement): void {
  let filled = false;
  const fill = () => {
    if (filled) return;
    filled = true;
    draw(select, timeZoneOptions(select.value || null));
  };
  select.addEventListener('pointerdown', fill, { once: true });
  select.addEventListener('focus', fill, { once: true });
  afterNextPaint().then(fill);
}

function bindTimezone(container: HTMLElement): void {
  const timezoneSelect = container.querySelector<HTMLSelectElement>('#timezone-select')!;
  if (timezoneSelect) fillTimezones(timezoneSelect);
  timezoneSelect?.addEventListener('change', async () => {
    const errorElement = container.querySelector<HTMLElement>('#timezone-error');
    clearError(errorElement);
    timezoneSelect.disabled = true;
    try {
      const saved = await savePreferences({ timezone: timezoneSelect.value || null });
      // Neu beschriften statt nur zu speichern: die Hinweiszeile nennt die Zone,
      // die bei "Automatisch" GILT. Wer von einer gesetzten Zone auf Automatisch
      // zurückstellt, sieht sonst weiter den alten Rückfallwert. Genommen wird
      // die PUT-Antwort, nicht ein zweiter GET - beide Felder stehen dort, und
      // der Server hat sie gerade frisch aufgelöst.
      refreshTimezone(container, saved?.data);
      // Die Anzeige folgt der neuen Zone sofort - dasselbe Paar aus Spiegeln und
      // Neuzeichnen wie bei Datums- und Zeitformat. Ohne das Ereignis blieben die
      // bereits gezeichneten Uhrzeiten bis zum naechsten Seitenwechsel stehen.
      setDisplayTimeZone(saved?.data?.timezone ?? null);
      window.dispatchEvent(new CustomEvent('timezone-changed', {
        detail: { timezone: saved?.data?.timezone ?? null },
      }));
      showToast(t('settings.timezoneSaved'), 'success');
    } catch (error) {
      showError(errorElement, errorSentence(error, 'settings.preferenceSaveFailed'));
    } finally {
      if (timezoneSelect.isConnected) timezoneSelect.disabled = false;
    }
  });
}

function bindRegionSelect(container: HTMLElement): void {
  const regionSelect = container.querySelector<HTMLSelectElement>('#region-select')!;
  regionSelect?.addEventListener('change', async () => {
    // Der volle Name gehoert zur Auswahl, nicht zum Speichern: er folgt sofort.
    setHint(container, 'region-hint', regionHintText(regionSelect.value));
    if (regionSelect.value === CUSTOM_REGION) {
      applyCustomVisibility(container, CUSTOM_REGION);
      return;
    }
    const preset = REGION_PRESETS[regionSelect.value];
    if (!preset) return;
    const errorElement = container.querySelector<HTMLElement>('#region-error');
    clearError(errorElement);
    regionSelect.disabled = true;
    // Die Waehrung mitsperren: der Regionswechsel schreibt sie mit und setzt das
    // Feld nach der Antwort auf den Preset-Wert. Wer waehrenddessen eine andere
    // waehlt, hat je nach Reihenfolge der Antworten entweder seine Wahl serverseitig
    // verloren oder sieht die des Presets, obwohl gespeichert wurde, was er wollte.
    // Zwei unabhaengige PUTs auf dasselbe Feld sind kein Zustand, den eine
    // Fehlermeldung heilt - also erst gar nicht zulassen.
    const currencyDuringRegion = container.querySelector<HTMLSelectElement>('#currency-select');
    if (currencyDuringRegion) currencyDuringRegion.disabled = true;
    try {
      await savePreferences({
        currency: preset.currency,
        date_format: preset.date_format,
        time_format: preset.time_format,
        // Gewählte Region mitspeichern, sonst würde detectRegion() beim
        // nächsten Laden auf die erste Region mit gleichem Triple springen (#486).
        region: regionSelect.value,
      });
      const currencySelect = container.querySelector<HTMLSelectElement>('#currency-select');
      if (currencySelect) currencySelect.value = preset.currency;
      syncCurrencyHint(container);
      const dateSelect = container.querySelector<HTMLSelectElement>('#date-format-select');
      if (dateSelect) dateSelect.value = preset.date_format;
      const timeSelect = container.querySelector<HTMLSelectElement>('#time-format-select');
      if (timeSelect) timeSelect.value = preset.time_format;
      safeStorageSet('yuvomi-date-format', preset.date_format);
      safeStorageSet('yuvomi-time-format', preset.time_format);
      applyNumberLocale({
        region: regionSelect.value,
        currency: preset.currency,
        date_format: preset.date_format,
        time_format: preset.time_format,
      });
      window.dispatchEvent(new CustomEvent('date-format-changed', {
        detail: { dateFormat: preset.date_format },
      }));
      window.dispatchEvent(new CustomEvent('time-format-changed', {
        detail: { timeFormat: preset.time_format },
      }));
      applyCustomVisibility(container, regionSelect.value);
      // Scheitert das Nachladen, bleibt nur das Automatik-Label stale - kein
      // Grund, den erfolgreichen Regionswechsel als Fehler zu melden.
      await refreshDataLanguageOptions(container).catch(() => {});
      showToast(t('settings.regionSaved'), 'success');
    } catch (error) {
      showError(errorElement, errorSentence(error, 'settings.preferenceSaveFailed'));
    } finally {
      if (regionSelect.isConnected) regionSelect.disabled = false;
      if (currencyDuringRegion?.isConnected) currencyDuringRegion.disabled = false;
    }
  });
}

function bindCurrency(container: HTMLElement): void {
  const currencySelect = container.querySelector<HTMLSelectElement>('#currency-select')!;
  let persistedCurrency = currencySelect?.value;
  currencySelect?.addEventListener('change', async () => {
    if (currencySelect.disabled) return;
    // Der volle Name gehoert zur Auswahl, nicht zum Speichern: er folgt sofort.
    syncCurrencyHint(container);
    const errorElement = container.querySelector<HTMLElement>('#currency-error');
    clearError(errorElement);
    try {
      await persistCurrencySelection(
        currencySelect,
        persistedCurrency,
        () => savePreferences({ currency: currencySelect.value }),
      );
      persistedCurrency = currencySelect.value;
      // EINE WAEHRUNGSAENDERUNG DARF DIE REGION NICHT WECHSELN. `detectRegion`
      // liest die Waehrung als Unterscheidungsmerkmal mit, also traf ein
      // de-DE-Haushalt, der EUR auf CHF stellt, formal exakt `de-CH` - und
      // `applyNumberLocale` stellte daraufhin die Betraege von deutscher auf
      // Schweizer Gruppierung um (1.234,50 → 1'234.50). Das ist das Gegenteil
      // dessen, was dieses Feld verspricht: die Waehrung sollte sich UNABHAENGIG
      // vom regionalen Format aendern lassen (#934).
      //
      // Bestaetigen darf die Herleitung die Region also, wechseln nicht. Passt
      // sie nicht mehr, ist der Zustand ehrlicherweise "benutzerdefiniert" -
      // Datum und Uhrzeit bleiben dabei unangetastet.
      const regionBefore = container.querySelector<HTMLSelectElement>('#region-select')?.value;
      const derived = detectRegion({
        currency: currencySelect.value,
        date_format: container.querySelector<HTMLSelectElement>('#date-format-select')?.value,
        time_format: container.querySelector<HTMLSelectElement>('#time-format-select')?.value,
      });
      syncRegionSelect(container, { region: derived === regionBefore ? regionBefore : CUSTOM_REGION });
      applyNumberLocale(readFormatState(container));
      showToast(t('settings.currencySaved'), 'success');
    } catch (error) {
      syncCurrencyHint(container);
      showError(errorElement, errorSentence(error, 'settings.preferenceSaveFailed'));
    }
  });
}

function bindDateFormat(container: HTMLElement): void {
  const dateFormatSelect = container.querySelector<HTMLSelectElement>('#date-format-select')!;
  dateFormatSelect?.addEventListener('change', async () => {
    const errorElement = container.querySelector<HTMLElement>('#date-format-error');
    clearError(errorElement);
    dateFormatSelect.disabled = true;
    try {
      await savePreferences({ date_format: dateFormatSelect.value });
      safeStorageSet('yuvomi-date-format', dateFormatSelect.value);
      window.dispatchEvent(new CustomEvent('date-format-changed', {
        detail: { dateFormat: dateFormatSelect.value },
      }));
      syncRegionSelect(container, { mayHide: false });
      applyNumberLocale(readFormatState(container));
      showToast(t('settings.dateFormatSavedToast'), 'success');
    } catch (error) {
      showError(errorElement, errorSentence(error, 'settings.preferenceSaveFailed'));
    } finally {
      dateFormatSelect.disabled = false;
    }
  });
}

function bindTimeFormat(container: HTMLElement): void {
  const timeFormatSelect = container.querySelector<HTMLSelectElement>('#time-format-select')!;
  timeFormatSelect?.addEventListener('change', async () => {
    const errorElement = container.querySelector<HTMLElement>('#time-format-error');
    clearError(errorElement);
    timeFormatSelect.disabled = true;
    try {
      await savePreferences({ time_format: timeFormatSelect.value });
      safeStorageSet('yuvomi-time-format', timeFormatSelect.value);
      window.dispatchEvent(new CustomEvent('time-format-changed', {
        detail: { timeFormat: timeFormatSelect.value },
      }));
      syncRegionSelect(container, { mayHide: false });
      applyNumberLocale(readFormatState(container));
      showToast(t('settings.timeFormatSavedToast'), 'success');
    } catch (error) {
      showError(errorElement, errorSentence(error, 'settings.preferenceSaveFailed'));
    } finally {
      timeFormatSelect.disabled = false;
    }
  });
}

export function bindRegion(container: HTMLElement): void {
  bindTimezone(container);
  bindRegionSelect(container);
  bindCurrency(container);
  bindDateFormat(container);
  bindTimeFormat(container);
}
