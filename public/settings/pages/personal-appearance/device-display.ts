/**
 * Module: section "display on this device" of the sheet "this device"
 * Purpose: wall mode, night hours and screensaver, all kept on the device: rows and events.
 * Dependencies: lit-html, /settings/components.ts, /settings/night-hour-options.ts,
 *          /utils/wall-mode.ts, /utils/night-hours.ts, /utils/screensaver-idle.ts,
 *          /shell/navigation.ts.
 */
import { html, nothing } from 'lit-html';
import { formatTime, formatUnit, t } from '/i18n.js';
import { settingRowTemplate, settingSwitchRowTemplate } from '/settings/components.ts';
import { nightHourOptions } from '/settings/night-hour-options.ts';
import { navigate } from '/shell/navigation.ts';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { getNightHours, setNightHours } from '/utils/night-hours.ts';
import {
  SCREENSAVER_IDLE_STEPS,
  getScreensaverIdleSeconds,
  isScreensaverClockOn,
  isScreensaverCoverOn,
  isScreensaverNightOnly,
  isScreensaverZoomOn,
  setScreensaverClockOn,
  setScreensaverCoverOn,
  setScreensaverIdleSeconds,
  setScreensaverNightOnly,
  setScreensaverZoomOn,
} from '/utils/screensaver-idle.ts';
import { showToast } from '/utils/toast-show.ts';
import { isWallModeEnabled, setWallModeEnabled } from '/utils/wall-mode.ts';

// Minutes in the UI language (CLDR via formatUnit), so the steps need no plural
// keys of their own in every locale; only "never" is a word.
function screensaverIdleText(seconds: number): string {
  if (!seconds) return t('settings.screensaverIdleNever');
  return formatUnit(seconds / 60, 'minute', { unitDisplay: 'long' });
}

function screensaverIdleOptions(): Markup[] {
  const current = getScreensaverIdleSeconds();
  return SCREENSAVER_IDLE_STEPS.map((seconds) => html`
    <option value="${seconds}" ?selected=${seconds === current}>${screensaverIdleText(seconds)}</option>`);
}

/**
 * The night-only (#2590), clock, full-bleed (#1766) and zoom (#2126) switches. Device-local like the select
 * above; the screensaver reads them when it next starts, which is what the
 * toast says, since nothing on this page changes visibly.
 */
function bindScreensaverSwitch(toggle: HTMLInputElement | null, store: (on: boolean) => unknown): void {
  toggle?.addEventListener('change', () => {
    store(toggle.checked);
    showToast(t('settings.screensaverDeviceSaved'), 'success');
  });
}

/**
 * Device-local like wall mode: no server request, no preference. The
 * screensaver watches the attribute this sets, so the new delay applies without
 * a reload, and the toast confirms it like the wall-mode toggle above it.
 */
function bindScreensaverIdleSelect(select: HTMLSelectElement | null): void {
  select?.addEventListener('change', () => {
    const seconds = setScreensaverIdleSeconds(Number(select.value));
    showToast(t('settings.screensaverIdleSaved', { delay: screensaverIdleText(seconds) }), 'success');
  });
}

// A whole hour as the household writes its times ("22:00", "10:00 PM"). A
// bare "HH:MM" is wall time to formatTime, so no zone shifts the hour.
function nightHourText(hour: number): string {
  return formatTime(`${String(hour).padStart(2, '0')}:00`);
}

/**
 * Device-local like wall mode (#2234): no server request. Wall and
 * screensaver ask the stored hours each time they look - the wall on the next
 * route change and the clock's minute, the screensaver at every photo - so
 * nothing needs a reload. Each select disables the hour the other one holds, and the toast
 * names the window that now applies.
 */
function bindNightHoursSelects(fromSelect: HTMLSelectElement | null, untilSelect: HTMLSelectElement | null): void {
  if (!fromSelect || !untilSelect) return;
  const sync = () => {
    for (const [select, other] of [[fromSelect, untilSelect], [untilSelect, fromSelect]]) {
      for (const option of select.options) option.disabled = option.value === other.value;
    }
  };
  const onChange = () => {
    const hours = setNightHours(Number(fromSelect.value), Number(untilSelect.value));
    fromSelect.value = String(hours.from);
    untilSelect.value = String(hours.to);
    sync();
    showToast(
      t('settings.nightHoursSaved', { from: nightHourText(hours.from), until: nightHourText(hours.to) }),
      'success',
    );
  };
  fromSelect.addEventListener('change', onChange);
  untilSelect.addEventListener('change', onChange);
}

/**
 * WAND-MODUS UND BILDSCHIRMSCHONER IM BLATT "DIESES GERAET" (R19, Critique
 * 2026-10-16: "Geraete-Einstellungen buendeln"). Beide sind geraetelokal
 * (localStorage) und standen unter "Darstellung" zwischen Theme und Sprache,
 * waehrend "Dieses Geraet" nur die App-Installation trug. Der Abschnitt
 * `device-display` (registry.js, `props.part: 'device'`) rendert sie dort -
 * derselbe Baustein, dieselben Handler.
 */
function deviceDisplayRows({ screensaverOn = true, isAdmin = false }: { screensaverOn?: boolean; isAdmin?: boolean } = {}): Markup {
  return html`
        ${/* DER WAND-MODUS WOHNT HIER UND NICHT IM ANPASSEN-PANEL.
             Er ist wie Theme und Sprache GERÄTELOKAL (localStorage) - das
             Anpassen-Panel schreibt dagegen die haushaltweite Widget-Konfiguration
             auf den Server. Ein gerätelokaler Schalter dort wäre eine zweite
             Speicher-Semantik im selben Panel; und der Anpassen-Modus bearbeitet
             das Raster, während dieser Schalter eine Betriebsart wählt. */ ''}
        ${settingSwitchRowTemplate({
          label: t('settings.wallModeLabel'),
          checked: isWallModeEnabled(),
          icon: 'tablet',
          description: t('settings.wallModeHint'),
          descriptionId: 'wall-mode-hint',
          attrs: { id: 'wall-mode-toggle', 'aria-describedby': 'wall-mode-hint' },
        })}
        ${nightHoursRow()}
        ${/* Next to wall mode and for the same reason: device-local (#885). A
             photo frame and a kitchen tablet in one household want different
             delays, and a household value would reach every phone too. The
             Immich connection itself stays under Household -> Integrations.
             OHNE IMMICH KEINE OPTIONEN (R20, Re-Critique 2026-10-17 a5 P3):
             drei Schalter fuer etwas, das nie startet, standen aktiv da. Jetzt
             EINE Zeile, die sagt, was fehlt - fuer Admins mit dem Weg dorthin. */ ''}
        ${screensaverOn ? nothing : settingRowTemplate({
          label: t('settings.screensaverOffTitle'),
          description: t('settings.screensaverNeedsImmich'),
          descriptionId: 'screensaver-off-hint',
          control: isAdmin
            ? html`<a class="btn btn--secondary" id="screensaver-connect" href="/settings/admin/integrations" aria-describedby="screensaver-off-hint">${t('settings.screensaverConnectImmich')}</a>`
            : nothing,
          id: 'screensaver-off-row',
        })}
        ${!screensaverOn ? nothing : html`${settingRowTemplate({
          label: t('settings.screensaverIdleLabel'),
          labelFor: 'screensaver-idle-select',
          description: t('settings.screensaverIdleHint'),
          descriptionId: 'screensaver-idle-hint',
          control: html`<select class="form-input" id="screensaver-idle-select" aria-describedby="screensaver-idle-hint">
            ${screensaverIdleOptions()}
          </select>`,
        })}
        ${settingSwitchRowTemplate({
          label: t('settings.screensaverNightOnlyLabel'),
          checked: isScreensaverNightOnly(),
          icon: 'moon',
          description: t('settings.screensaverNightOnlyHint'),
          descriptionId: 'screensaver-night-only-hint',
          attrs: { id: 'screensaver-night-only-toggle', 'aria-describedby': 'screensaver-night-only-hint' },
        })}
        ${/* What the screensaver shows, on this device too (#1766). */ ''}
        ${settingSwitchRowTemplate({
          label: t('settings.screensaverClockLabel'),
          checked: isScreensaverClockOn(),
          icon: 'clock',
          description: t('settings.screensaverClockHint'),
          descriptionId: 'screensaver-clock-hint',
          attrs: { id: 'screensaver-clock-toggle', 'aria-describedby': 'screensaver-clock-hint' },
        })}
        ${settingSwitchRowTemplate({
          label: t('settings.screensaverCoverLabel'),
          checked: isScreensaverCoverOn(),
          icon: 'maximize',
          description: t('settings.screensaverCoverHint'),
          descriptionId: 'screensaver-cover-hint',
          attrs: { id: 'screensaver-cover-toggle', 'aria-describedby': 'screensaver-cover-hint' },
        })}
        ${settingSwitchRowTemplate({
          label: t('settings.screensaverZoomLabel'),
          checked: isScreensaverZoomOn(),
          icon: 'zoom-in',
          description: t('settings.screensaverZoomHint'),
          descriptionId: 'screensaver-zoom-hint',
          attrs: { id: 'screensaver-zoom-toggle', 'aria-describedby': 'screensaver-zoom-hint' },
        })}`}
`;
}

/**
 * DIE NACHTSTUNDEN STEHEN UNTER DEM WAND-MODUS UND VOR DEM SCHONER (#2234,
 * #1901): sie gelten fuer beide, deshalb immer sichtbar - auch ohne Immich,
 * denn die Wand dunkelt trotzdem ab. Eine Zeile, zwei randlose Auswahlen im
 * zusammengesetzten Feld ("22:00 - 06:00"), die Gruppe heisst wie die Zeile.
 */
function nightHoursRow() {
  const { from, to } = getNightHours();
  return settingRowTemplate({
    label: t('settings.nightHoursLabel'),
    labelId: 'night-hours-label',
    description: t('settings.nightHoursHint'),
    descriptionId: 'night-hours-hint',
    control: html`<span class="form-composite" role="group" aria-labelledby="night-hours-label" aria-describedby="night-hours-hint">
      <select class="form-input" id="night-hours-from" aria-label="${t('settings.nightHoursFrom')}">${foreign(nightHourOptions(from, to))}</select>
      <span class="form-composite__sep" aria-hidden="true">-</span>
      <select class="form-input" id="night-hours-until" aria-label="${t('settings.nightHoursUntil')}">${foreign(nightHourOptions(to, from))}</select>
    </span>`,
    id: 'night-hours-row',
  });
}

export function renderDeviceDisplay(container: HTMLElement, options: { screensaverOn?: boolean; isAdmin?: boolean } = {}) {
  draw(container, html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.sectionDeviceDisplay')}</h2>
      <div class="row-carrier settings-group">${deviceDisplayRows(options)}</div>
      ${/* WAND AN ZWEI ORTEN, GEGENSEITIG VERWIESEN (R22, D13): der Modus
           dieses Geraets hier, das eigene Konto eines Wandtabletts unter
           "Wandtabletts" - das darf nur ein Admin anlegen. */ ''}
      ${options.isAdmin ? html`<p class="form-hint settings-group__footer" id="wall-displays">
        ${t('settings.wallDisplaysLinkHint')}
        <a href="/settings/admin/displays" id="wall-displays-link">${t('settings.pageDisplays')}</a>
      </p>` : nothing}
    </section>`);
  bindDeviceDisplay(container);
}

/** Wand-Modus und Bildschirmschoner verdrahten (Blatt "Dieses Geraet"). */
function bindDeviceDisplay(container: HTMLElement) {
  // Gerätelokal wie das Theme: kein Server-Request, keine Preference.
  // Wirksam wird er auf der Dashboard-Route - der Toast sagt das, statt den
  // Nutzer wortlos aus den Einstellungen zu werfen.
  const wallToggle = container.querySelector<HTMLInputElement>('#wall-mode-toggle');
  wallToggle?.addEventListener('change', () => {
    setWallModeEnabled(wallToggle.checked);
    showToast(
      wallToggle.checked
        ? t('settings.wallModeOn', { page: t('nav.dashboard') })
        : t('settings.wallModeOff'),
      'success',
    );
  });

  // Der Weg zu Immich bleibt in der App (wie die Links der Settings-Shell):
  // navigate() fragt den Verlassen-Schutz, ein harter Seitenwechsel nicht.
  container.querySelector<HTMLElement>('#screensaver-connect')?.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void navigate('/settings/admin/integrations');
  });

  bindNightHoursSelects(container.querySelector<HTMLSelectElement>('#night-hours-from'), container.querySelector<HTMLSelectElement>('#night-hours-until'));
  bindScreensaverIdleSelect(container.querySelector('#screensaver-idle-select'));
  bindScreensaverSwitch(container.querySelector('#screensaver-night-only-toggle'), setScreensaverNightOnly);
  bindScreensaverSwitch(container.querySelector('#screensaver-clock-toggle'), setScreensaverClockOn);
  bindScreensaverSwitch(container.querySelector('#screensaver-cover-toggle'), setScreensaverCoverOn);
  bindScreensaverSwitch(container.querySelector('#screensaver-zoom-toggle'), setScreensaverZoomOn);
}
